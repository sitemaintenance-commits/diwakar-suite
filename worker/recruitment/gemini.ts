// Gemini reads one e-mail from the HR mailbox: is a resume / CV attached,
// what does it say, and -- for a candidate's reply -- what did they fill in
// the Candidate Information Form. Answers as JSON in a fixed shape.

export const CV_FIELDS = [
  'name', 'email', 'phone', 'position_applied', 'total_experience', 'solar_om_experience', 'current_company',
  'current_position', 'current_location', 'hometown', 'education', 'skills', 'summary',
] as const;
export const FORM_FIELDS = [
  'name', 'total_experience', 'position_applied', 'solar_om_experience', 'current_company', 'current_location',
  'currently_working', 'current_position', 'current_department', 'notice_period', 'current_ctc', 'current_in_hand',
  'expected_ctc', 'education', 'hometown', 'preferred_location', 'contact_no', 'email',
] as const;

export interface Attachment { name: string; mime: string; size?: number; data?: string; text?: string }
export interface MailForAi { from_email: string; from_name?: string; subject?: string; body?: string; attachments: Attachment[] }
export interface MailReading {
  has_resume: boolean;
  resume_file: string | null;
  answered_form: boolean;
  cv: Partial<Record<(typeof CV_FIELDS)[number], string | null>>;
  form: Partial<Record<(typeof FORM_FIELDS)[number], string | null>>;
}

const str = { type: 'STRING', nullable: true };
const obj = (fields: readonly string[]) => ({ type: 'OBJECT', properties: Object.fromEntries(fields.map((f) => [f, str])) });
export const SCHEMA = {
  type: 'OBJECT',
  properties: {
    has_resume: { type: 'BOOLEAN' },
    resume_file: str,
    answered_form: { type: 'BOOLEAN' },
    cv: obj(CV_FIELDS),
    form: obj(FORM_FIELDS),
  },
  required: ['has_resume', 'answered_form', 'cv', 'form'],
};

export const PROMPT = `You read one e-mail that arrived in the HR mailbox of Diwakar Renewable & Infra Pvt. Ltd., a solar EPC and O&M company in Rajasthan, India.

1. has_resume: true only if an attachment (or the e-mail itself) is a job applicant's resume / CV / bio-data. Invoices, quotations, certificates alone, ID cards, offer letters, brochures and reports are NOT resumes. resume_file: the attachment's file name.
2. cv: if there is a resume, copy from it: name, email, phone (with country code if written), position_applied (the job they want, from the CV or the e-mail subject/body), total_experience (e.g. "4 years 6 months"), solar_om_experience (experience in solar plant O&M, if stated), current_company, current_position, current_location, hometown, education (highest qualification, institute, year), skills (comma separated, at most 12), summary (one plain sentence about the candidate).
3. form: our "Candidate Information Form" asks: Name, Total Overall Experience, Position Applied for, Total Experience in Solar Ground-Mounted O&M, Current Company Name, Current Location, Currently Working (Yes/No), Current Position, Current Department, Notice Period, Current CTC, Current Monthly In-Hand Salary, Expected CTC, Highest Qualification (put it in education: qualification, branch, institute, year as written), Hometown / Permanent Address, Preferred Job Location, Contact No, Email Id. If the e-mail body contains the candidate's answers to it, put them in form (current_ctc, current_in_hand, expected_ctc exactly as written, e.g. "3.6 LPA" or "₹25,000"; currently_working "Yes"/"No"). answered_form: true if at least three questions are answered. The body may still contain our blank form quoted below the reply: ignore questions left empty.

Rules: copy only what is written, never guess or invent; use null for anything not given. Keep values short.`;

const MAX_TEXT = 30_000;

/** The request body for generateContent. PDFs and images go inline; Word files go as their extracted text. */
export function buildRequest(mail: MailForAi) {
  const parts: Record<string, unknown>[] = [{ text: PROMPT }];
  parts.push({ text: `From: ${mail.from_name ? `${mail.from_name} ` : ''}<${mail.from_email}>\nSubject: ${mail.subject ?? ''}\n\nBody:\n${(mail.body ?? '').slice(0, MAX_TEXT)}` });
  for (const a of mail.attachments) {
    if (a.data && (a.mime === 'application/pdf' || a.mime.startsWith('image/'))) {
      parts.push({ text: `Attachment: ${a.name}` });
      parts.push({ inline_data: { mime_type: a.mime, data: a.data } });
    } else if (a.text) {
      parts.push({ text: `Attachment: ${a.name} (text)\n${a.text.slice(0, MAX_TEXT)}` });
    } else {
      parts.push({ text: `Attachment: ${a.name} (${a.mime}; contents not readable)` });
    }
  }
  return {
    contents: [{ role: 'user', parts }],
    generationConfig: { responseMimeType: 'application/json', responseSchema: SCHEMA, temperature: 0 },
  };
}

/** Calls Gemini, with one retry on another model when the first is busy or out of quota. */
export async function readMail(mail: MailForAi, apiKey: string, models: string[], fetchFn: typeof fetch = fetch): Promise<MailReading> {
  let lastError = '';
  for (const model of models) {
    const res = await fetchFn(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
      body: JSON.stringify(buildRequest(mail)),
    });
    if (res.status === 429 || res.status === 503 || res.status === 500 || res.status === 404) {
      lastError = `${model}: ${res.status} ${(await res.text()).slice(0, 200)}`;
      continue;
    }
    if (!res.ok) throw new Error(`Gemini ${model}: ${res.status} ${(await res.text()).slice(0, 300)}`);
    const body = await res.json() as { candidates?: { content?: { parts?: { text?: string }[] } }[] };
    const text = body.candidates?.[0]?.content?.parts?.map((p) => p.text ?? '').join('') ?? '';
    return normalise(JSON.parse(text || '{}'));
  }
  throw new Error(`Gemini is not available just now (${lastError}).`);
}

const clean = (v: unknown) => {
  if (v === null || v === undefined) return null;
  const s = String(v).trim();
  return s && !/^(n\/?a|nil|none|null|-+|not (mentioned|available|specified))$/i.test(s) ? s.slice(0, 500) : null;
};

export function normalise(r: Record<string, unknown>): MailReading {
  const pick = (o: unknown, fields: readonly string[]) => {
    const out: Record<string, string | null> = {};
    for (const f of fields) {
      const v = clean((o as Record<string, unknown> | undefined)?.[f]);
      if (v) out[f] = v;
    }
    return out;
  };
  const form = pick(r.form, FORM_FIELDS);
  return {
    has_resume: r.has_resume === true,
    resume_file: clean(r.resume_file),
    answered_form: r.answered_form === true && Object.keys(form).length >= 3,
    cv: pick(r.cv, CV_FIELDS),
    form,
  };
}
