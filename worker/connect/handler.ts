// Diwakar Connect → Diwakar Suite. Connect POSTs form.open / form.submit to
// /api/connect/forms/<form>; every request is verified before anything
// else. The database functions (connect_*) do the saving and hold the site
// master; this file turns their answers into Connect's form and card format.
import { todayIST } from './calc.ts';
import { verifyConnect } from './signature.ts';
import { UUID, generationForm, generationReply, parseGeneration, type GenerationContext } from './generation.ts';
import { insolationForm, insolationReply, parseInsolation, type InsolationContext } from './insolation.ts';
import { buildReport, postReport, type ReportDay } from './report.ts';

export interface ConnectEnv {
  SUPABASE_URL?: string;
  SUPABASE_ANON_KEY?: string;
  /** The integration key whose SHA-256 is in public.integration_keys ('connect'). */
  SUITE_CONNECT_KEY?: string;
  CONNECT_FORM_SECRET_DAILY_GENERATION?: string;
  CONNECT_FORM_SECRET_INSOLATION?: string;
  CONNECT_REPORT_WEBHOOK_URL?: string;
  CONNECT_REPORT_WEBHOOK_SECRET?: string;
}

export type Rpc = (fn: string, args: Record<string, unknown>) => Promise<any>;
export interface Deps {
  rpc: Rpc;
  fetch: typeof fetch;
  waitUntil: (p: Promise<unknown>) => void;
  now?: () => Date;
}

/** Calls a connect_* database function with the public anon key and the integration key. */
export function makeRpc(env: ConnectEnv, fetchFn: typeof fetch = fetch): Rpc {
  return async (fn, args) => {
    if (!env.SUPABASE_URL || !env.SUPABASE_ANON_KEY || !env.SUITE_CONNECT_KEY) throw new Error('The Connect integration is not configured.');
    const res = await fetchFn(`${env.SUPABASE_URL.replace(/\/$/, '')}/rest/v1/rpc/${fn}`, {
      method: 'POST',
      headers: { apikey: env.SUPABASE_ANON_KEY, Authorization: `Bearer ${env.SUPABASE_ANON_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ p_key: env.SUITE_CONNECT_KEY, ...args }),
    });
    const text = await res.text();
    if (!res.ok) throw new Error(`${fn}: ${res.status} ${text.slice(0, 300)}`);
    return text ? JSON.parse(text) : null;
  };
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' } });

const NO_USER = 'Your Connect e-mail does not match an active Diwakar Suite user. Ask the administrator to link it.';
const NO_PERMISSION = 'Your Diwakar Suite login cannot record plant readings. Ask the administrator for Daily Entry access.';

const FORMS = {
  'daily-generation': 'CONNECT_FORM_SECRET_DAILY_GENERATION',
  insolation: 'CONNECT_FORM_SECRET_INSOLATION',
} as const;
type FormName = keyof typeof FORMS;

interface ConnectBody {
  event?: string;
  form?: { id?: string; name?: string };
  channel?: unknown;
  user?: { id?: string; email?: string; name?: string };
  values?: Record<string, unknown>;
  sentAt?: string;
}

export async function handleConnectForm(request: Request, env: ConnectEnv, deps: Deps): Promise<Response> {
  const url = new URL(request.url);
  const name = url.pathname.replace(/^\/api\/connect\/forms\//, '').replace(/\/$/, '') as FormName;
  if (!(name in FORMS)) return json({ ok: false, message: 'No such form.' }, 404);
  if (request.method !== 'POST') return json({ ok: false, message: 'Use POST.' }, 405);

  // Verify the raw body before parsing anything.
  const raw = await request.text();
  if (raw.length > 512 * 1024) return json({ ok: false, message: 'Too large.' }, 413);
  const secret = env[FORMS[name]];
  if (!(await verifyConnect(raw, request.headers, secret, (deps.now?.() ?? new Date()).getTime() / 1000))) {
    return json({ ok: false, message: 'The signature does not match: check the signing secret.' }, 401);
  }

  let body: ConnectBody;
  try {
    body = JSON.parse(raw);
  } catch {
    return json({ ok: false, message: 'The request is not JSON.' }, 400);
  }
  const event = body.event ?? request.headers.get('x-connect-event');
  if (event !== 'form.open' && event !== 'form.submit') return json({ ok: false, message: 'Unknown event.' }, 400);
  const email = (body.user?.email ?? '').trim().toLowerCase();
  if (!email) return json({ ok: false, message: NO_USER });
  const values = body.values && typeof body.values === 'object' ? body.values : {};

  try {
    return json(name === 'daily-generation'
      ? await dailyGeneration(event, email, values, env, deps)
      : await insolation(event, email, values, env, deps));
  } catch (e) {
    console.error(`connect ${name} ${event}`, e);
    return json({ ok: false, message: 'Diwakar Suite could not handle the form just now. Try again in a minute.' }, 500);
  }
}

// ---------------------------------------------------------- daily generation
async function dailyGeneration(event: string, email: string, values: Record<string, unknown>, env: ConnectEnv, deps: Deps) {
  const today = todayIST(deps.now?.());
  const date = typeof values.date === 'string' ? values.date : today;
  const site = typeof values.site === 'string' && UUID.test(values.site) ? values.site : null;
  const load = (s: string | null) =>
    deps.rpc('connect_generation_form', { p_email: email, p_date: /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : today, p_site: s }) as Promise<GenerationContext>;

  let ctx = await load(site);
  if (!ctx.user) return { ok: false, message: NO_USER };
  if (ctx.can_report === false) return { ok: false, message: NO_PERMISSION };
  // One site only (a technician at their plant): choose it for them.
  if (!ctx.site && ctx.sites?.length === 1) ctx = await load(ctx.sites[0].id);

  if (event === 'form.open') return generationForm(ctx, { ...values, ...(ctx.site ? { site: ctx.site.id } : {}) }, today);

  if (!ctx.site) return { ok: false, message: 'Choose the site.', errors: { site: 'Choose a site' } };
  const parsed = parseGeneration(values, ctx.site, today);
  if (!parsed.ok) return parsed;
  const saved = await deps.rpc('connect_save_generation', { p_email: email, p: parsed.payload });
  if (!saved?.ok) return { ok: false, message: saved?.message ?? 'The entry could not be saved.', ...(saved?.errors ? { errors: saved.errors } : {}) };
  deps.waitUntil(postReportIfDue(parsed.payload.date, env, deps));
  return generationReply(saved.site, saved.entry, parsed.payload.date);
}

// ---------------------------------------------------------------- insolation
async function insolation(event: string, email: string, values: Record<string, unknown>, env: ConnectEnv, deps: Deps) {
  const today = todayIST(deps.now?.());
  const date = typeof values.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(values.date) ? values.date : today;
  const ctx = await deps.rpc('connect_insolation_form', { p_email: email, p_date: date }) as InsolationContext;
  if (!ctx.user) return { ok: false, message: NO_USER };
  if (ctx.can_report === false) return { ok: false, message: NO_PERMISSION };

  if (event === 'form.open') return insolationForm(ctx, values, today);

  const parsed = parseInsolation(values, ctx.sites ?? [], today);
  if (!parsed.ok) return parsed;
  const saved = await deps.rpc('connect_save_insolation', { p_email: email, p_date: parsed.date, p_values: parsed.readings });
  if (!saved?.ok) return { ok: false, message: saved?.message ?? 'The readings could not be saved.', ...(saved?.errors ? { errors: saved.errors } : {}) };
  const after = await deps.rpc('connect_insolation_form', { p_email: email, p_date: parsed.date }) as InsolationContext;
  deps.waitUntil(postReportIfDue(parsed.date, env, deps));
  return insolationReply(after.sites ?? [], parsed.date);
}

// ------------------------------------------------------------- the report
const clock = (d: Date) => new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hour12: false }).format(d);

/** Builds and posts one day's report, and records the post (or the failure). */
export async function postReportFor(date: string, env: ConnectEnv, deps: Deps, dirtyAt: string | null = null) {
  if (!env.CONNECT_REPORT_WEBHOOK_URL || !env.CONNECT_REPORT_WEBHOOK_SECRET) return false;
  const day = await deps.rpc('connect_report_day', { p_date: date }) as ReportDay;
  try {
    await postReport(buildReport(day, clock(deps.now?.() ?? new Date())), env.CONNECT_REPORT_WEBHOOK_URL, env.CONNECT_REPORT_WEBHOOK_SECRET, deps.fetch);
    await deps.rpc('connect_report_posted', { p_date: date, p_dirty_at: dirtyAt });
    return true;
  } catch (e) {
    console.error('connect report', date, e);
    await deps.rpc('connect_report_posted', { p_date: date, p_dirty_at: dirtyAt, p_error: String(e) }).catch(() => {});
    return false;
  }
}

/** After a save: post again when the day was already posted or is now complete. */
async function postReportIfDue(date: string, env: ConnectEnv, deps: Deps) {
  try {
    if (!env.CONNECT_REPORT_WEBHOOK_URL) return;
    if (await deps.rpc('connect_report_should_post', { p_date: date })) await postReportFor(date, env, deps, new Date().toISOString());
  } catch (e) {
    console.error('connect report after save', date, e);
  }
}

/** The scheduled job: the 11:00 cut-off, complete days, and days changed since their last post. */
export async function postDueReports(env: ConnectEnv, deps: Deps) {
  if (!env.CONNECT_REPORT_WEBHOOK_URL || !env.SUITE_CONNECT_KEY) return [];
  const due = await deps.rpc('connect_report_due', {}) as { date: string; dirty_at: string | null }[];
  const byDate = new Map<string, string | null>();
  for (const d of due ?? []) {
    const prev = byDate.get(d.date);
    byDate.set(d.date, prev && d.dirty_at ? (prev > d.dirty_at ? prev : d.dirty_at) : prev ?? d.dirty_at);
  }
  const posted: string[] = [];
  for (const [date, dirtyAt] of byDate) if (await postReportFor(date, env, deps, dirtyAt)) posted.push(date);
  return posted;
}
