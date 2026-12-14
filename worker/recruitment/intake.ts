// POST /api/recruitment/intake -- called by the Google Apps Script inside
// the HR mailbox (integrations/gmail-recruitment/Code.gs).
//
//   { action: 'check', message_id, from_email, has_attachments }
//       → { need: 'full' | 'skip' }   (cheap: no AI, no e-mail contents)
//   { action: 'message', message: { id, thread_id, from_email, from_name, subject, date, body, attachments[] } }
//       → { kind, candidate_id, send_form, reply? }   reply = the form to send, once per candidate
//   { action: 'form_sent', candidate_id } → { ok: true }
//   { action: 'cv_link', candidate_id, url, file_name } → { ok: true }   (the CV saved in Google Drive)
//
// Authorization: Bearer <RECRUITMENT_INTAKE_SECRET>.
import { readMail, type Attachment, type MailForAi, type MailReading } from './gemini.ts';
import { readMailPlain } from './plain.ts';
import { FORM_HTML, FORM_TEXT } from './form.ts';

export interface RecruitmentEnv {
  SUPABASE_URL?: string;
  SUPABASE_ANON_KEY?: string;
  SUITE_CONNECT_KEY?: string;
  RECRUITMENT_INTAKE_SECRET?: string;
  GEMINI_API_KEY?: string;
  GEMINI_MODEL?: string;
}
type Rpc = (fn: string, args: Record<string, unknown>) => Promise<any>;
export interface RecruitmentDeps { rpc: Rpc; read?: typeof readMail; fetch?: typeof fetch }

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' } });

/** Constant-time comparison (both sides hashed first, so lengths match). */
async function sameSecret(given: string, expected: string) {
  const enc = new TextEncoder();
  const [a, b] = await Promise.all([given, expected].map((s) => crypto.subtle.digest('SHA-256', enc.encode(s))));
  const x = new Uint8Array(a); const y = new Uint8Array(b);
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i];
  return diff === 0;
}

const RESUME_FILE = /\.(pdf|docx?|rtf|txt|jpe?g|png)$/i;
const isEmail = (v: unknown): v is string => typeof v === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v.trim());

export async function handleRecruitment(request: Request, env: RecruitmentEnv, deps: RecruitmentDeps): Promise<Response> {
  if (request.method !== 'POST') return json({ ok: false, message: 'Use POST.' }, 405);
  const auth = (request.headers.get('authorization') ?? '').replace(/^Bearer\s+/i, '');
  if (!env.RECRUITMENT_INTAKE_SECRET || !auth || !(await sameSecret(auth, env.RECRUITMENT_INTAKE_SECRET))) {
    return json({ ok: false, message: 'Not allowed.' }, 401);
  }
  let body: Record<string, unknown>;
  try {
    body = await request.json() as Record<string, unknown>;
  } catch {
    return json({ ok: false, message: 'The request is not JSON.' }, 400);
  }

  try {
    switch (body.action) {
      case 'check': return json(await check(body, deps));
      case 'message': return json(await message(body.message as Record<string, unknown>, env, deps));
      case 'form_sent': {
        if (typeof body.candidate_id !== 'string') return json({ ok: false, message: 'candidate_id is required.' }, 400);
        await deps.rpc('recruitment_form_sent', { p_candidate: body.candidate_id });
        return json({ ok: true });
      }
      case 'cv_link': {
        if (typeof body.candidate_id !== 'string' || typeof body.url !== 'string') return json({ ok: false, message: 'candidate_id and url are required.' }, 400);
        await deps.rpc('recruitment_cv_link', { p_candidate: body.candidate_id, p_url: body.url, p_file_name: typeof body.file_name === 'string' ? body.file_name : null });
        return json({ ok: true });
      }
      default: return json({ ok: false, message: 'Unknown action.' }, 400);
    }
  } catch (e) {
    console.error('recruitment intake', e);
    return json({ ok: false, message: String(e instanceof Error ? e.message : e).slice(0, 300) }, 500);
  }
}

/** Whether the script should send the whole e-mail: a CV may be attached, or the sender is a candidate. */
async function check(body: Record<string, unknown>, deps: RecruitmentDeps) {
  if (typeof body.message_id !== 'string' || !isEmail(body.from_email)) return { need: 'skip' };
  const found = await deps.rpc('recruitment_lookup', { p_message_id: body.message_id, p_email: body.from_email.trim() });
  if (found?.seen) return { need: 'skip', reason: 'seen' };
  if (found?.candidate?.form_sent_at) return { need: 'full', reason: 'candidate' };
  return { need: body.has_attachments ? 'full' : 'skip' };
}

async function message(m: Record<string, unknown> | undefined, env: RecruitmentEnv, deps: RecruitmentDeps) {
  if (!m || typeof m.id !== 'string' || !isEmail(m.from_email)) return { ok: false, message: 'id and from_email are required.' };
  const email = m.from_email.trim().toLowerCase();
  const found = await deps.rpc('recruitment_lookup', { p_message_id: m.id, p_email: email });
  if (found?.seen) return { ok: true, kind: 'duplicate', send_form: false };
  const candidate = found?.candidate as { id: string; form_sent_at: string | null } | null;

  const attachments = (Array.isArray(m.attachments) ? m.attachments : [])
    .filter((a: Attachment) => a && typeof a.name === 'string' && RESUME_FILE.test(a.name)) as Attachment[];
  const isReply = Boolean(candidate?.form_sent_at);
  if (!attachments.length && !isReply) {
    await save(deps, m, email, 'ignored', {}, {}, null, 'no CV attachment');
    return { ok: true, kind: 'ignored', send_form: false };
  }
  const mail: MailForAi = {
    from_email: email, from_name: typeof m.from_name === 'string' ? m.from_name : undefined,
    subject: typeof m.subject === 'string' ? m.subject : '', body: typeof m.body === 'string' ? m.body : '', attachments,
  };
  // Gemini (free key) when set; plain text matching without a key, or when
  // the free quota is used up or Gemini is down -- the e-mail is never lost.
  let reading: MailReading;
  let readBy = 'ai';
  if (env.GEMINI_API_KEY) {
    const models = [env.GEMINI_MODEL || 'gemini-flash-latest', 'gemini-flash-lite-latest'].filter((x, i, a) => a.indexOf(x) === i);
    try {
      reading = await (deps.read ?? readMail)(mail, env.GEMINI_API_KEY, models, deps.fetch);
    } catch (e) {
      console.warn('recruitment: AI not available, reading by text matching', e);
      reading = readMailPlain(mail, isReply);
      readBy = 'text';
    }
  } else {
    reading = readMailPlain(mail, isReply);
    readBy = 'text';
  }

  const kind = isReply && reading.answered_form ? 'reply' : reading.has_resume ? 'resume' : isReply ? 'reply' : 'ignored';
  const cvFile = reading.has_resume ? attachments.find((a) => a.name === reading.resume_file) ?? attachments[0] : null;
  const saved = await save(deps, m, email, kind, reading.has_resume ? reading.cv : {}, kind === 'reply' ? reading.form : {},
    cvFile, [kind === 'ignored' ? 'attachments are not a resume' : null,
      readBy === 'text' ? 'read without AI (text matching): please check the details' : null].filter(Boolean).join('; ') || null);

  return {
    ok: true,
    kind: saved?.kind ?? kind,
    candidate_id: saved?.candidate_id ?? null,
    send_form: Boolean(saved?.send_form),
    resume_file: cvFile?.name ?? null,
    read_by: readBy,
    ...(saved?.send_form ? { reply: { text: FORM_TEXT, html: FORM_HTML } } : {}),
  };
}

async function save(deps: RecruitmentDeps, m: Record<string, unknown>, email: string, kind: string,
  cv: Record<string, unknown>, form: Record<string, unknown>, cvFile: Attachment | null, note: string | null) {
  const attachments = (Array.isArray(m.attachments) ? m.attachments : []).map((a: Attachment & { url?: string }) => ({ name: a?.name, mime: a?.mime, size: a?.size ?? null, url: a?.url ?? null }));
  return deps.rpc('recruitment_save', {
    p: {
      message_id: m.id, thread_id: m.thread_id ?? null, email, received_at: m.date ?? null, subject: m.subject ?? null, kind,
      attachments, cv, form, note,
      cv_file_name: cvFile?.name ?? null,
      cv_url: (cvFile as (Attachment & { url?: string }) | null)?.url ?? null,
    },
  });
}
