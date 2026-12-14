// node --test worker/recruitment/recruitment.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { handleRecruitment, type RecruitmentEnv } from './intake.ts';
import { buildRequest, normalise, type MailReading } from './gemini.ts';
import { FORM_HTML, FORM_TEXT } from './form.ts';

const ENV: RecruitmentEnv = { RECRUITMENT_INTAKE_SECRET: 'intake-secret-0123456789abcdef', GEMINI_API_KEY: 'g', SUITE_CONNECT_KEY: 'k' };
const req = (body: unknown, secret = ENV.RECRUITMENT_INTAKE_SECRET) =>
  new Request('https://suite.diwakarsolar.com/api/recruitment/intake', {
    method: 'POST', body: JSON.stringify(body), headers: { Authorization: `Bearer ${secret}`, 'Content-Type': 'application/json' },
  });

function deps(answers: Record<string, unknown>, reading?: MailReading) {
  const calls: { fn: string; args: Record<string, unknown> }[] = [];
  let aiCalls = 0;
  return {
    calls,
    ai: () => aiCalls,
    d: {
      rpc: async (fn: string, args: Record<string, unknown>) => { calls.push({ fn, args }); const a = answers[fn]; return typeof a === 'function' ? a(args) : a; },
      read: async () => { aiCalls++; return reading!; },
    },
  };
}
const NEW = { seen: false, candidate: null };
const PDF = { name: 'Ravi_Kumar_Resume.pdf', mime: 'application/pdf', size: 1000, data: 'JVBERi0x' };
const MSG = { id: 'm1', thread_id: 't1', from_email: 'Ravi@Example.com', from_name: 'Ravi Kumar', subject: 'Application for Solar Technician', date: '2026-12-12T05:00:00Z', body: 'Please find my CV', attachments: [PDF] };
const CV_READING: MailReading = { has_resume: true, resume_file: PDF.name, answered_form: false, cv: { name: 'Ravi Kumar', phone: '+91 98290 00000', total_experience: '4 years' }, form: {} };

test('a wrong or missing secret is refused', async () => {
  const { d, calls } = deps({});
  assert.equal((await handleRecruitment(req({ action: 'check' }, 'wrong'), ENV, d)).status, 401);
  assert.equal((await handleRecruitment(req({ action: 'check' }), { ...ENV, RECRUITMENT_INTAKE_SECRET: '' }, d)).status, 401);
  assert.equal(calls.length, 0);
});

test('check: an e-mail with an attachment is wanted, one without is not, a seen one never', async () => {
  const { d } = deps({ recruitment_lookup: NEW });
  assert.deepEqual(await (await handleRecruitment(req({ action: 'check', message_id: 'm1', from_email: 'a@b.com', has_attachments: true }), ENV, d)).json(), { need: 'full' });
  assert.deepEqual(await (await handleRecruitment(req({ action: 'check', message_id: 'm1', from_email: 'a@b.com', has_attachments: false }), ENV, d)).json(), { need: 'skip' });
  const seen = deps({ recruitment_lookup: { seen: true, candidate: null } });
  assert.equal((await (await handleRecruitment(req({ action: 'check', message_id: 'm1', from_email: 'a@b.com', has_attachments: true }), ENV, seen.d)).json()).need, 'skip');
});

test('check: a candidate who was sent the form is always wanted (their reply has no attachment)', async () => {
  const { d } = deps({ recruitment_lookup: { seen: false, candidate: { id: 'c1', form_sent_at: '2026-12-10T10:00:00Z' } } });
  const r = await (await handleRecruitment(req({ action: 'check', message_id: 'm2', from_email: 'ravi@example.com', has_attachments: false }), ENV, d)).json();
  assert.equal(r.need, 'full');
});

test('a new CV: read by AI, saved as a resume, and the form is sent once', async () => {
  const { d, calls } = deps({ recruitment_lookup: NEW, recruitment_save: { candidate_id: 'c1', send_form: true, kind: 'resume' } }, CV_READING);
  const r = await (await handleRecruitment(req({ action: 'message', message: MSG }), ENV, d)).json();
  assert.equal(r.kind, 'resume'); assert.equal(r.send_form, true); assert.equal(r.candidate_id, 'c1');
  assert.equal(r.resume_file, PDF.name);
  assert.equal(r.reply.text, FORM_TEXT);
  const saved = calls.find((c) => c.fn === 'recruitment_save')!.args.p as Record<string, unknown>;
  assert.equal(saved.email, 'ravi@example.com');
  assert.equal(saved.kind, 'resume');
  assert.deepEqual(saved.cv, CV_READING.cv);
  assert.equal(saved.cv_file_name, PDF.name);
  assert.equal(JSON.stringify(saved).includes('JVBERi0x'), false);    // the file itself is not stored
});

test('not a resume (e.g. an invoice): logged as ignored, no form', async () => {
  const { d, calls } = deps({ recruitment_lookup: NEW, recruitment_save: { candidate_id: null, send_form: false, kind: 'ignored' } },
    { has_resume: false, resume_file: null, answered_form: false, cv: {}, form: {} });
  const r = await (await handleRecruitment(req({ action: 'message', message: { ...MSG, attachments: [{ ...PDF, name: 'Invoice_123.pdf' }] } }), ENV, d)).json();
  assert.equal(r.kind, 'ignored'); assert.equal(r.send_form, false); assert.equal(r.reply, undefined);
  assert.equal((calls.find((c) => c.fn === 'recruitment_save')!.args.p as Record<string, unknown>).kind, 'ignored');
});

test('no attachment and not a candidate: no AI call at all', async () => {
  const x = deps({ recruitment_lookup: NEW, recruitment_save: { candidate_id: null, send_form: false, kind: 'ignored' } }, CV_READING);
  const r = await (await handleRecruitment(req({ action: 'message', message: { ...MSG, attachments: [] } }), ENV, x.d)).json();
  assert.equal(r.kind, 'ignored');
  assert.equal(x.ai(), 0);
});

test('the candidate replies with the form: saved as their answers, no second form', async () => {
  const reading: MailReading = { has_resume: false, resume_file: null, answered_form: true, cv: {},
    form: { name: 'Ravi Kumar', current_ctc: '3.2 LPA', expected_ctc: '4 LPA', notice_period: '15 days' } };
  const { d, calls } = deps({ recruitment_lookup: { seen: false, candidate: { id: 'c1', form_sent_at: '2026-12-10T10:00:00Z' } },
    recruitment_save: { candidate_id: 'c1', send_form: false, kind: 'reply' } }, reading);
  const r = await (await handleRecruitment(req({ action: 'message', message: { ...MSG, id: 'm2', attachments: [], body: 'Name: Ravi Kumar\nCurrent CTC: 3.2 LPA' } }), ENV, d)).json();
  assert.equal(r.kind, 'reply'); assert.equal(r.send_form, false);
  const saved = calls.find((c) => c.fn === 'recruitment_save')!.args.p as Record<string, unknown>;
  assert.deepEqual(saved.form, reading.form);
});

test('form_sent and cv_link are passed on', async () => {
  const { d, calls } = deps({ recruitment_form_sent: null, recruitment_cv_link: null });
  await handleRecruitment(req({ action: 'form_sent', candidate_id: 'c1' }), ENV, d);
  await handleRecruitment(req({ action: 'cv_link', candidate_id: 'c1', url: 'https://drive.google.com/file/d/x/view', file_name: 'cv.pdf' }), ENV, d);
  assert.deepEqual(calls.map((c) => c.fn), ['recruitment_form_sent', 'recruitment_cv_link']);
});

test('the AI request: PDFs inline, Word as text, JSON answer in a fixed shape', () => {
  const body = buildRequest({ from_email: 'a@b.com', subject: 'CV', body: 'hi', attachments: [PDF, { name: 'cv.docx', mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', text: 'Ravi Kumar\nElectrician' }] });
  const parts = body.contents[0].parts as Record<string, unknown>[];
  assert.ok(parts.some((p) => (p.inline_data as { mime_type?: string } | undefined)?.mime_type === 'application/pdf'));
  assert.ok(parts.some((p) => typeof p.text === 'string' && p.text.includes('Electrician')));
  assert.equal(body.generationConfig.responseMimeType, 'application/json');
});

test('AI answers are cleaned: "N/A" dropped, the form counts as answered only with 3+ answers', () => {
  const r = normalise({ has_resume: true, cv: { name: ' Ravi ', phone: 'N/A' }, answered_form: true, form: { name: 'Ravi', current_ctc: 'nil' } });
  assert.deepEqual(r.cv, { name: 'Ravi' });
  assert.equal(r.answered_form, false);
});

test('the form text is the one HR sends', () => {
  assert.match(FORM_TEXT, /^Diwakar Renewable & Infra Pvt\. Ltd\.\n\nPlease share the following details for further processing:/);
  for (const q of ['Name:', 'Highest Qualification (ITI / Diploma / Degree, Branch, Year of Passing):', 'Total Experience in Solar Ground-Mounted O&M:', 'Currently Working (Yes/No):', 'Current Monthly In-Hand Salary:', 'Hometown / Permanent Address:', 'Email Id:']) {
    assert.ok(FORM_TEXT.includes(q), q);
  }
  assert.match(FORM_HTML, /<b>Thanks &amp; Regards,<\/b>/);
});

// ---------------------------------------------------------------- without AI
import { readForm, readMailPlain } from './plain.ts';

test('no Gemini key: a CV is still saved (text matching) and the form is sent', async () => {
  const { d, calls, ai } = deps({ recruitment_lookup: NEW, recruitment_save: { candidate_id: 'c1', send_form: true, kind: 'resume' } }, CV_READING);
  const r = await (await handleRecruitment(req({ action: 'message', message: MSG }), { ...ENV, GEMINI_API_KEY: '' }, d)).json();
  assert.equal(ai(), 0);
  assert.equal(r.kind, 'resume'); assert.equal(r.send_form, true); assert.equal(r.read_by, 'text');
  const saved = calls.find((c) => c.fn === 'recruitment_save')!.args.p as Record<string, any>;
  assert.equal(saved.cv.name, 'Ravi Kumar');
  assert.equal(saved.cv.email, 'ravi@example.com');
  assert.equal(saved.cv.position_applied, 'Solar Technician');
  assert.match(saved.note, /without AI/);
});

test('free Gemini quota used up: falls back to text matching, nothing is lost', async () => {
  const x = deps({ recruitment_lookup: { seen: false, candidate: { id: 'c1', form_sent_at: '2026-12-10T10:00:00Z' } },
    recruitment_save: { candidate_id: 'c1', send_form: false, kind: 'reply' } });
  x.d.read = async () => { throw new Error('Gemini is not available just now (429 quota).'); };
  const body = 'Name: Ravi Kumar\nCurrent CTC: 3.2 LPA\nExpected CTC: 4 LPA\nNotice Period: 15 days';
  const r = await (await handleRecruitment(req({ action: 'message', message: { ...MSG, id: 'm2', attachments: [], body } }), ENV, x.d)).json();
  assert.equal(r.kind, 'reply'); assert.equal(r.read_by, 'text');
  const saved = x.calls.find((c) => c.fn === 'recruitment_save')!.args.p as Record<string, any>;
  assert.deepEqual(saved.form, { name: 'Ravi Kumar', current_ctc: '3.2 LPA', expected_ctc: '4 LPA', notice_period: '15 days' });
});

test('text matching reads the filled Candidate Information Form, blanks and headings skipped', () => {
  const body = [
    'Candidate Information Form', '', 'Name: Sunil Meena', 'Total Overall Experience: 5 years',
    'Position Applied for: Solar Technician', 'Total Experience in Solar Ground-Mounted O&M: 3 years',
    'Current Company Name: ABC Solar Pvt Ltd', 'Current Location: Bikaner', 'Currently Working (Yes/No): Yes',
    'Current Position:', 'Current Department: N/A', 'Notice Period - 30 days', 'Current CTC: 3.6 LPA',
    'Current Monthly In-Hand Salary: ₹26,000', 'Expected CTC:', '4.5 LPA', '', 'Education Details', '',
    'Highest Qualification (ITI / Diploma / Degree, Branch, Year of Passing): ITI Electrician, 2017', 'Hometown / Permanent Address: Jaipur',
    'Preferred Job Location: Rajasthan', 'Contact No: 98290 12345', 'Email Id: sunil@example.com',
  ].join('\n');
  assert.deepEqual(readForm(body), {
    name: 'Sunil Meena', total_experience: '5 years', position_applied: 'Solar Technician', solar_om_experience: '3 years',
    current_company: 'ABC Solar Pvt Ltd', current_location: 'Bikaner', currently_working: 'Yes', notice_period: '30 days',
    current_ctc: '3.6 LPA', current_in_hand: '₹26,000', expected_ctc: '4.5 LPA', education: 'ITI Electrician, 2017', hometown: 'Jaipur',
    preferred_location: 'Rajasthan', contact_no: '98290 12345', email: 'sunil@example.com',
  });
});

test('text matching tells a CV from an invoice, and reads a Word CV', () => {
  const invoice = readMailPlain({ from_email: 'a@vendor.com', subject: 'Invoice for December', body: 'Please find attached', attachments: [{ name: 'Invoice_123.pdf', mime: 'application/pdf' }] }, false);
  assert.equal(invoice.has_resume, false);
  const word = readMailPlain({ from_email: 'ravi@example.com', from_name: 'Ravi Kumar', subject: 'Hello', body: '',
    attachments: [{ name: 'Ravi.docx', mime: 'application/msword', text: 'Ravi Kumar\nMobile: +91 98290 00000\nExperience: 4 years 6 months in solar O&M\nEducation: ITI Electrician\nSkills: inverters' }] }, false);
  assert.equal(word.has_resume, true);
  assert.equal(word.cv.phone, '+91 98290 00000');
  assert.equal(word.cv.total_experience, '4 years 6 months');
  const reply = readMailPlain({ from_email: 'ravi@example.com', body: 'Thanks, will share soon', attachments: [] }, true);
  assert.equal(reply.answered_form, false);
});
