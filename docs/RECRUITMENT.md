# Recruitment from the HR mailbox

Resumes e-mailed to **hr_admin@diwakarsolar.com** become candidates on
**HR → Recruitment** automatically:

1. A Google Apps Script inside the mailbox (`integrations/gmail-recruitment/Code.gs`)
   looks at new e-mail every 10 minutes.
2. For an e-mail with an attachment (PDF, Word, image), it asks the Suite
   (`POST https://suite.diwakarsolar.com/api/recruitment/intake`). The Suite's
   worker uses Gemini to tell a **resume / CV** from other attachments
   (invoices, quotations, certificates…) and reads the CV: name, phone,
   experience, current company, education, skills…
3. For a new candidate, the script **replies once in the thread** with the
   Candidate Information Form (the same text HR used to send by hand).
4. When the candidate **replies with the form filled in**, Gemini reads the
   answers (CTC, in-hand salary, expected CTC, notice period, locations…) and
   fills the same row. The form's answers win over the CV; the CV fills blanks.
5. The CV is saved in the mailbox's Google Drive, folder **Suite – Candidate CVs**,
   viewable by anyone at diwakarsolar.com with the link ("Open CV" in the Suite).

HR sees every candidate like a sheet, changes the status (New CV → Form sent →
Form received → Shortlisted / Interview / On hold / Rejected / Hired), corrects
details, writes notes, and exports Excel.

Nothing is read twice, charged twice or answered twice: every e-mail is logged
once, and a candidate (one e-mail address) is sent the form only once. E-mails
without attachments from people who are not candidates are never sent to the
Suite or the AI.

## Setting it up (once)

**1. Database.** Apply `supabase/migrations/20261212000002_recruitment.sql`
(SQL Editor or `npx supabase db push`). It uses the Suite integration key
already set up for Diwakar Connect (`SUITE_CONNECT_KEY`, see docs/CONNECT.md).

**2. Cloudflare worker secrets** (Workers & Pages → diwakar-suite → Settings →
Variables and Secrets → type **Secret**):

| Name | Value |
| --- | --- |
| `RECRUITMENT_INTAKE_SECRET` | a random string of 32+ characters you make up |
| `GEMINI_API_KEY` | the same Google AI key the Suite's Tender AI uses |
| `SUITE_CONNECT_KEY` | already set for Connect (the integration key) |

Optional plain variable `GEMINI_MODEL` (default `gemini-flash-latest`).

**3. The script in the HR mailbox.** Signed in to Google as hr_admin@diwakarsolar.com:

1. Open https://script.google.com → **New project**, name it *Suite Recruitment*.
2. Replace the editor's contents with `integrations/gmail-recruitment/Code.gs`, save.
3. **Project Settings** (gear) → **Script Properties** → Add `INTAKE_SECRET` =
   the same value as `RECRUITMENT_INTAKE_SECRET`.
4. Back in the editor choose the function **setup** → **Run**. Google asks to
   allow access to Gmail, Drive and external requests: allow (it is your own
   script running as your own account).
5. Done: it runs every 10 minutes. The first run looks back 3 days.

To stop it: script editor → Triggers (clock icon) → delete the trigger.

## Costs and limits

- Gemini: a few paise per CV or reply (Flash model).
- Up to 15 e-mails are read per 10-minute run (about 2,000 a day).
- Attachments over 15 MB and old binary .doc files are kept by name only;
  the candidate still gets the form, and HR opens the CV in Gmail.
