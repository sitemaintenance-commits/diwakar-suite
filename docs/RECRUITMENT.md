# Recruitment from the HR mailbox

Resumes e-mailed to **hr_admin@diwakarsolar.com** become candidates on
**HR → Recruitment** automatically:

1. A Google Apps Script inside the mailbox (`integrations/gmail-recruitment/Code.gs`)
   looks at new e-mail every 10 minutes.
2. For an e-mail with an attachment (PDF, Word, image), it asks the Suite
   (`POST https://suite.diwakarsolar.com/api/recruitment/intake`). The Suite's
   worker uses Gemini (a free key, see below) to tell a **resume / CV** from other attachments
   (invoices, quotations, certificates…) and reads the CV: name, phone,
   experience, current company, education, skills…
3. For a new candidate, the script **replies once in the thread** with the
   Candidate Information Form (the same text HR used to send by hand).
4. When the candidate **replies with the form filled in**, Gemini reads the
   answers (CTC, in-hand salary, expected CTC, notice period, locations…) and
   fills the same row. The form's answers win over the CV; the CV fills blanks.
5. The CV is saved in the mailbox's Google Drive, folder **Suite – Candidate CVs**,
   viewable by anyone at diwakarsolar.com with the link ("Open CV" in the Suite).

Every candidate gets an **ATS score** (0–100) for their role, worked out by
the database from what was read: skills & keywords 40, experience 30,
education 20, solar experience 10. The role is recognised from "position
applied for" (or HR picks it on the candidate). HR edits the roles — how each
is recognised, its keywords, minimum years, qualifications, whether solar
experience counts — under **Roles & scoring**; every score follows at once.
The form also asks for the **highest qualification** (the Education column).

HR sees every candidate like a sheet, changes the status (New CV → Form sent →
Form received → Shortlisted / Interview / On hold / Rejected / Hired), corrects
details, writes notes, and exports Excel.

Nothing is read twice, charged twice or answered twice: every e-mail is logged
once, and a candidate (one e-mail address) is sent the form only once. E-mails
without attachments from people who are not candidates are never sent to the
Suite or the AI.

## Setting it up (once)

**1. Database.** Apply `supabase/migrations/20261212000002_recruitment.sql`
and then `20261214000001_recruitment_ats_education.sql`
(SQL Editor or `npx supabase db push`). It uses the Suite integration key
already set up for Diwakar Connect (`SUITE_CONNECT_KEY`, see docs/CONNECT.md).

**2. Cloudflare worker secrets** (Workers & Pages → diwakar-suite → Settings →
Variables and Secrets → type **Secret**):

| Name | Value |
| --- | --- |
| `RECRUITMENT_INTAKE_SECRET` | a random string of 32+ characters you make up |
| `GEMINI_API_KEY` | optional: a **free** Gemini key (below). Leave it out to use text matching only |
| `SUITE_CONNECT_KEY` | already set for Connect (the integration key) |

Optional plain variable `GEMINI_MODEL` (default `gemini-flash-latest`; on a
busy or used-up free quota it tries `gemini-flash-lite-latest`).

**The free Gemini key.** Do *not* reuse the Tender AI key: that project has
billing on, so every call there is charged. Make a separate one:

1. Open https://aistudio.google.com/apikey, signed in to a Google account.
2. **Create API key** → **Create API key in new project**.
3. Do **not** set up billing on that project. Without billing Google only
   allows the free tier: never charged; when the day's free requests are used
   up it answers "quota exceeded" until the next day.
4. Copy the key into the worker secret `GEMINI_API_KEY`.

Note: on the free tier Google may use what is sent (CVs and replies) to
improve its products. If that is not acceptable, leave `GEMINI_API_KEY` out
and the Suite reads everything by text matching.

**Without AI (text matching).** Used when there is no key, and automatically
whenever Gemini answers with an error or quota exceeded, so no e-mail is
lost. It reads the form replies line by line (`Current CTC: 3.6 LPA`), takes
the name, e-mail and job (from the subject) of a CV, and the phone and
experience from a Word CV. It cannot read inside PDFs or photos, so HR opens
those CVs with **Open CV**. An e-mail read this way has the note
"read without AI" in the candidate's e-mail list.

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

- Gemini free key: no charge. Free daily limits are set by Google and change
  from time to time; for a few dozen CVs a day they are normally enough, and
  past them the text matching takes over.
- Up to 15 e-mails are read per 10-minute run (about 2,000 a day).
- Attachments over 15 MB and old binary .doc files are kept by name only;
  the candidate still gets the form, and HR opens the CV in Gmail.
