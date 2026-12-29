# Land Management

The land under every plant: land parcels, landowners, lease agreements, the
papers, the rent schedule and payments, with automatic reminders.

Sidebar: **Land Management**, with these pages:

| Page | Route | Module |
|---|---|---|
| Dashboard | `/land` | `land.dashboard` |
| All Land Records | `/land/records` | `land.records` |
| Plant land file (tabs: Overview, Land Details, Landowners, Lease Agreements, Documents, Rent & Payments, Reminders, Activity History) | `/land/plant/:siteId` | `land.records` |
| Landowners | `/land/owners` | `land.owners` |
| Lease Agreements | `/land/leases` | `land.leases` |
| Document Register | `/land/documents` | `land.documents` |
| Rent Management (Upcoming, Due soon, Due today, Overdue, All outstanding, Full schedule, Payment history, Awaiting approval) | `/land/rent` | `land.rent` |
| Rent Calendar | `/land/calendar` | `land.calendar` |
| Reminders & Notifications | `/land/reminders` | `land.reminders` |
| Reports (Excel and PDF) | `/land/reports` | `land.reports` |
| Settings | `/land/settings` | `land.settings` |
| *(not in the menu)* Full bank and ID numbers, ID proof, bank papers | | `land.sensitive` |

Migration: `supabase/migrations/20261229000001_land_management.sql`.

## How it works

- **Plant → land → landowner → lease.** A plant (`sites`) can have several land
  parcels and several landowners. A lease links one parcel and one landowner,
  with start and expiry dates, the rent per period, the frequency (monthly,
  quarterly, half-yearly, yearly, or every N months) and the annual escalation:
  X % every N years, from an effective date that defaults to one year after the
  start.
- **Rent schedule.** The database builds `land_rent_installments` from the lease:
  one row per period, with its due date and its escalated amount. It never
  schedules past the lease expiry. An open-ended lease is scheduled two years
  ahead, and the daily job extends it. Changing the lease rebuilds the unpaid
  installments; paid ones are never changed.
- **Payments.**
  - A payment is recorded against an installment (the oldest unpaid by default).
  - A larger amount is split over the following installments.
  - Partial payments are allowed; the status shows *Partially paid*, plus
    *Overdue* once past the due date.
  - Future dates are refused, as are amounts above everything due on the lease.
  - Corrections are kept in the audit log. A wrong entry is *voided* with a
    reason: it stays in the history, struck through.
  - Optional approval: turn on *Rent payments need approval* in Settings. New
    and corrected payments then wait for Management or Finance to approve them.
- **Status colours.**
  - Paid: green
  - Upcoming: blue
  - Due soon: yellow (within 30 days by default; set in Settings)
  - Due today: orange
  - Overdue: red
  - Partially paid: purple
- **Lease renewal.** *Renew* closes the lease on the day the new one starts,
  marks it *Renewed*, and creates the new lease (revised rent, new agreement
  number) linked to it. Upload the new deed on the new lease. The daily job marks
  leases past their expiry as *Expired*.
- **Documents.**
  - Stored in the Suite's document store (Cloudflare R2, private).
  - Allowed files: PDF, JPG, JPEG, PNG and DOCX, up to 25 MB each, several per
    category.
  - Built-in categories: Lease Deed, Mauka Muwana, Surveyor's Report, Landowner
    ID Proof, Bank Details, Cancelled Cheque, Ownership, Khasra/Khatauni,
    Map/Site Plan, NOC/Permission, Rent Receipt, Other. Custom categories are
    added in Settings.
  - *Replace* uploads a new version and keeps the old one ("Show old versions").
  - *Valid until* marks papers that expire.
  - The papers required on every active lease are chosen in Settings; missing
    ones show on the dashboard and in *Missing papers*.
- **Bank and ID details.**
  - The full ID number and bank account number are encrypted (pgcrypto) in
    `app.land_owner_secrets`, a table no client can read.
  - Lists show only the last 4 digits.
  - *Show full numbers* needs **Land Sensitive Data VIEW**, and every view is
    written to the audit log (`land.secret_viewed`).
  - ID proof, bank papers and cancelled cheques are stored under the
    `land.sensitive` module. People without that permission cannot list or open
    them, through the page, the API or a file link. They do see that the papers
    are filed.
  - The encryption key is generated on first migration into `app.land_secret`.
    To keep it in Supabase Vault instead, create a Vault secret named
    `land_data_key` before the first landowner is saved. **Never change the key
    after numbers are saved**, or they can no longer be read.

## Roles

| Role | Access |
|---|---|
| Super Admin | Everything |
| Admin | Everything (incl. settings and sensitive data) |
| Management | View everything, reports, approve payments |
| O&M Manager (Plant Manager) | Own plants: view; add/edit land and documents |
| Accountant | Rent: record and correct payments; view and edit bank/ID details; reports |
| Finance | Rent incl. approve; view bank/ID details; reports |
| **Legal** (new) | Land, landowners, leases and documents incl. ID papers; reports |
| **Land Viewer** (new) | Read-only; no bank or ID details |

Everything is plant-scoped: a person sees only the plants assigned to them,
unless they have *All sites*. Adjust any role in *Administration → Roles*.
Each page and button follows the same permissions as the database. A direct URL,
an API call or an export without the permission is refused.

## Reminders

Every morning at **9:00 am IST**, pg_cron runs job `land-reminders`, i.e.
`app.send_land_reminders()`. It runs whether or not anyone is signed in.

| When | Title | Priority |
|---|---|---|
| 30 days before the due date | Upcoming rent | Normal |
| 15 days before | Rent reminder | Medium |
| 7 days before | Urgent rent reminder | High |
| On the due date | Rent due today | High |
| 1 day after | Overdue rent alert | Critical |
| Every 7 days after that | Outstanding rent | Critical |
| 180, 90, 60, 30, 7 days before, and on the lease expiry | Lease expires in N days | Normal → High |

- All the days are set in Settings.
- Reminders stop once an installment is paid in full and continue on part
  payment. The next installment is already scheduled.
- `land_reminder_log` has a unique key per installment, step, person and channel,
  so the same reminder is never sent twice.
- **Recipients** (set in Settings):
  - people holding the chosen roles who can reach the plant (default Admin,
    Accountant, O&M Manager);
  - named people;
  - the lease's responsible person;
  - Super Admins.
- **Channels:**
  - In-app: the bell, a desktop pop-up, and the Land & Rent card on the company
    dashboard.
  - Email.
- *Reminders & Notifications* shows every reminder: when, to whom, channel and
  delivery status. A reminder can also be sent by hand from any unpaid
  installment (bell icon).

### Email setup (required for email reminders)

Emails go out through the company Gmail account, the same one *Send document*
uses, via the Edge Function `land-reminders`. It is deployed by the
*Deploy Edge Functions* workflow.

1. Supabase → Edge Functions → Secrets. These should already exist:
   - `SMTP_USER`: the Gmail address
   - `SMTP_PASS`: its 16-letter App Password
   - `MAIL_NAME` (optional)
   - `SYNC_SECRET`: the same secret the sheet-sync scheduler uses

   Optional: `APP_URL` (default `https://suite.diwakarsolar.com`).
2. Create the email schedule **once** in Supabase → SQL Editor. Paste your
   SYNC_SECRET value where shown. Do it in the SQL editor only; never in chat or
   a screenshot.

   ```sql
   select cron.schedule('land-reminder-emails', '40 3-15 * * *', $$
     select net.http_post(
       url := 'https://mqcnyqvaaiqrzpfvbjbr.supabase.co/functions/v1/land-reminders',
       headers := jsonb_build_object('Content-Type', 'application/json', 'x-sync-secret', '<SYNC_SECRET>'),
       body := '{}'::jsonb);
   $$);
   ```

   This sends queued emails at 9:10 am IST and retries every hour until 9:10 pm.
   A failed email is retried up to 5 times, then marked *Failed* with the error.
3. *Send queued emails now* on the Reminders page sends them at once. It needs
   Land Reminders CREATE.

If SMTP is not set up, in-app reminders still work, and emails stay *Queued*.

**WhatsApp** is not integrated. Adding it needs a WhatsApp Business API provider
(e.g. Meta Cloud API, Gupshup, Interakt), an approved message template and its
API key. The reminder log already has a channel column for it.

## Reports

Reports → choose a report, then filter by plant, landowner, financial year
(April–March) or date range, lease status and payment status. Each report
downloads as Excel or PDF. Every export is recorded in the audit log and needs
Land Reports EXPORT.

The reports:

- Plant-wise land
- Landowner-wise rent
- Rent statement (monthly or annual, via the dates or the financial year)
- Upcoming dues
- Overdue rent
- Payment history
- Outstanding balances
- Lease expiry
- Missing documents
- Document register

Full ID and account numbers never appear in reports.

## Tests

`npm run test:db`, section *Land Management*, covers:

- several parcels and landowners per plant;
- the schedule: escalation, custom periods, nothing past expiry, open-ended
  leases;
- plant scoping and role permissions;
- encryption, masking and the reveal log;
- document access and file types, including restricted papers through file
  links;
- missing papers;
- every reminder step and its priority, dedup, and stopping on full payment;
- partial, split, future-dated and excess payments;
- corrections in the audit log, approval, voiding, manual reminders;
- lease expiry reminders, renewal and auto-expiry;
- the dashboard card and the activity history.
