// Reads an e-mail from the HR mailbox WITHOUT AI: plain text matching.
// Used when no Gemini key is set, or when the free Gemini quota is used up.
//
// - Form replies: the answers are read line by line ("Current CTC: 3.2 LPA").
// - CVs: a Word / text CV is searched for phone, e-mail and experience; a PDF
//   or photo cannot be read here, so only the sender's name and e-mail, and
//   the job from the subject, are filled. HR opens the CV for the rest.
// - Resume or not: decided from the file name, the subject and the body.
import { CV_FIELDS, FORM_FIELDS, type MailForAi, type MailReading } from './gemini.ts';

type FormField = (typeof FORM_FIELDS)[number];
type CvField = (typeof CV_FIELDS)[number];

/** The form's questions (as HR sends them, and as candidates often retype them). */
const FORM_LABELS: [RegExp, FormField][] = [
  [/^total\s+(overall\s+)?(work\s+)?exp(erience)?\b(?!.*solar)/i, 'total_experience'],
  [/^(total\s+)?exp(erience)?\s+in\s+solar|solar.*o\s*&?\s*m\s+exp|^solar\s+exp/i, 'solar_om_experience'],
  [/^(position|post)\s+(applied|apply)/i, 'position_applied'],
  [/^current(ly)?\s+working/i, 'currently_working'],
  [/^current\s+company/i, 'current_company'],
  [/^current\s+location/i, 'current_location'],
  [/^current\s+(position|designation)/i, 'current_position'],
  [/^current\s+department/i, 'current_department'],
  [/^notice\s+period/i, 'notice_period'],
  [/^current\s+(monthly\s+)?in[-\s]?hand|^(monthly\s+)?in[-\s]?hand/i, 'current_in_hand'],
  [/^current\s+ctc|^present\s+ctc/i, 'current_ctc'],
  [/^expected\s+(ctc|salary)/i, 'expected_ctc'],
  [/^(highest\s+)?(educational\s+|education\s+)?(qualification|education)\b(?!\s+details\s*$)/i, 'education'],
  [/^(hometown|home\s+town|permanent\s+address)/i, 'hometown'],
  [/^preferred\s+(job\s+)?location/i, 'preferred_location'],
  [/^(contact|mobile|phone)(\s+no\.?|\s+number)?/i, 'contact_no'],
  [/^e-?mail(\s+id)?/i, 'email'],
  [/^(full\s+)?name\b/i, 'name'],
];

/** Lines of the form that are headings, not questions. */
const HEADINGS = /^(diwakar renewable|please share|candidate information form|general details|for solar technician|current employment details|compensation details|education details\s*$|personal details|thanks|hr team)/i;

const tidy = (s: string) => s.replace(/^[\s*•\-–:|]+/, '').replace(/[\s*|]+$/, '').trim();
const BLANK = /^(n\/?a|nil|none|null|-+|_+|\.+)$/i;

function labelOf(line: string): { field: FormField; rest: string } | null {
  const l = tidy(line).replace(/^\d+[.)]\s*/, '');
  for (const [re, field] of FORM_LABELS) {
    const m = l.match(re);
    if (!m) continue;
    // The answer follows the question, after a colon, dash or tab -- or on the next line.
    const after = l.slice(m.index! + m[0].length);
    // A colon wins ("Ground-Mounted O&M: 2 yrs"); else "=", a tab, or a spaced dash.
    const sep = after.match(/^[^:]*:\s*(.*)$/) ?? after.match(/^[^=\t]*[=\t]\s*(.*)$/) ?? after.match(/^.*?\s[-–]\s*(.*)$/);
    return { field, rest: sep ? tidy(sep[1]) : '' };
  }
  return null;
}

/** "Name: Ravi Kumar\nCurrent CTC: 3.2 LPA" → { name, current_ctc } */
export function readForm(body: string): Partial<Record<FormField, string>> {
  const lines = body.split(/\r?\n/).map((l) => l.trim());
  const out: Partial<Record<FormField, string>> = {};
  for (let i = 0; i < lines.length; i++) {
    if (!lines[i] || HEADINGS.test(tidy(lines[i]))) continue;
    const hit = labelOf(lines[i]);
    if (!hit || out[hit.field]) continue;
    let value = hit.rest;
    if (!value) {
      // Answer on the next non-empty line, if that line is not itself a question or heading.
      const next = lines.slice(i + 1).find((l) => l);
      if (next && !labelOf(next) && !HEADINGS.test(tidy(next))) value = tidy(next);
    }
    if (value && !BLANK.test(value)) out[hit.field] = value.slice(0, 300);
  }
  return out;
}

const NOT_RESUME_FILE = /(invoice|quotation|quote|bill|receipt|statement|purchase|\bpo\b|order|offer|appointment|certificate|aadhaa?r|pan\s?card|brochure|report|catalog|datasheet|drawing|ledger|payment)/i;
const RESUME_FILE = /(resume|résumé|\bcv\b|c\.v|bio-?\s?data|curriculum|profile|applicat)/i;
const JOB_WORDS = /(resume|résumé|\bcv\b|bio-?\s?data|curriculum vitae|apply|applying|application|job|vacancy|opening|post of|position|candidature|fresher|experienced|hiring|career)/i;
const CV_WORDS = /\b(education(al)?|qualification|experience|skills?|objective|declaration|date of birth|d\.o\.b|father'?s name|languages known|work history|employment|projects?)\b/gi;

const PHONE = /(?:\+?91[\s-]?)?[6-9]\d{4}[\s-]?\d{5}\b/;
const EMAIL = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i;
const EXPERIENCE = /(\d{1,2}(?:\.\d)?\+?)\s*(?:years?|yrs?)(?:\s*(?:and\s*)?(\d{1,2})\s*months?)?/i;

/** The job from a subject like "Application for the post of Solar Technician". */
function jobFromSubject(subject: string) {
  const m = subject.match(/(?:for|post of|position of|as)\s+(?:the\s+)?(?:post\s+of\s+|position\s+of\s+)?(?:an?\s+)?([A-Za-z][A-Za-z &/().-]{2,60})/i);
  return m ? tidy(m[1]).replace(/\s+(job|post|position|vacancy)$/i, '') : null;
}

export function readMailPlain(mail: MailForAi, expectingForm: boolean): MailReading {
  const subject = mail.subject ?? '';
  const body = mail.body ?? '';
  const form = expectingForm ? readForm(body) : {};
  const answered = Object.keys(form).length >= 3;

  // Resume or not: the likeliest attachment by name, then by its words.
  const files = mail.attachments.filter((a) => !NOT_RESUME_FILE.test(a.name));
  const score = (a: (typeof files)[number]) =>
    (RESUME_FILE.test(a.name) ? 3 : 0) + Math.min(3, (a.text?.match(CV_WORDS) ?? []).length);
  const best = [...files].sort((a, b) => score(b) - score(a))[0];
  const jobMail = JOB_WORDS.test(subject) || JOB_WORDS.test(body.slice(0, 2000));
  const hasResume = Boolean(best) && (score(best!) >= 2 || jobMail);

  const cv: Partial<Record<CvField, string>> = {};
  if (hasResume) {
    const text = [best!.text ?? '', body].join('\n');
    if (mail.from_name && !EMAIL.test(mail.from_name)) cv.name = mail.from_name.trim();
    cv.email = (best!.text?.match(EMAIL)?.[0] ?? mail.from_email).toLowerCase();
    const phone = text.match(PHONE)?.[0];
    if (phone) cv.phone = phone.replace(/\s+/g, ' ').trim();
    const exp = (best!.text ?? '').match(EXPERIENCE) ?? body.match(EXPERIENCE);
    if (exp) cv.total_experience = `${exp[1]} years${exp[2] ? ` ${exp[2]} months` : ''}`;
    const job = jobFromSubject(subject);
    if (job) cv.position_applied = job;
  }

  return {
    has_resume: hasResume,
    resume_file: hasResume ? best!.name : null,
    answered_form: answered,
    cv,
    form: answered ? form : {},
  };
}
