# Files in Cloudflare R2, Supabase on the free plan

The Suite's files (profile photos, every uploaded document, tender-analysis
PDFs) can live in a **Cloudflare R2** bucket in place of Supabase Storage.
Supabase keeps the database, logins and Edge Functions, which fit its free
plan; R2 holds the files (free up to 10 GB, no charge for downloads).

## How it works

- The bucket **diwakar-suite-files** is connected to the Suite's worker
  (binding `FILES` in `wrangler.toml`). Files are kept as
  `<bucket>/<path>`, e.g. `documents/crm.tenders/<id>/<uuid>-NIT.pdf`, the
  same paths as in Supabase Storage, so no database record changes.
- The app and the Edge Functions call `/api/files/*` on the worker with the
  signed-in user's token. Before every read, upload or delete the worker
  asks the database **as that user** `public.file_access(...)`, which holds
  exactly the rules of the storage policies (migration
  `20261216000001_file_access.sql`). Nobody gets a file they could not get
  before.
- Links that open a file in a tab or are sent by "Share link" are signed by
  the worker (`FILES_SIGNING_KEY`) and expire (5 minutes for opening, 7 days
  at most for a shared link).
- One setting switches the app: build variable `VITE_FILE_STORAGE=r2`. The
  Edge Functions switch with their secret `FILE_STORAGE=r2`. Until then
  everything keeps using Supabase Storage.

## Moving over (once)

**1. Cloudflare: turn on R2 and make the bucket.**
Cloudflare dashboard → **R2 Object Storage** (Cloudflare may ask for a card
to turn R2 on; the free allowance is 10 GB stored, 1 million uploads and
10 million reads a month) → **Create bucket** → name exactly
`diwakar-suite-files`, location Automatic → Create. Leave it private (no
public access, no custom domain).

**2. Worker secret.** Workers & Pages → diwakar-suite → Settings →
Variables and Secrets → Add → type **Secret**: `FILES_SIGNING_KEY` = a new
random string of 32+ characters.

**3. Database.** Supabase → SQL Editor → run
`supabase/migrations/20261216000001_file_access.sql`.

**4. Deploy.** Merge the change into `main`. The worker now has `/api/files`
and the bucket, but the app still uses Supabase Storage.
*The bucket from step 1 must exist first, or the deploy fails.*

**5. R2 API token (for copying).** R2 → **Manage API tokens** → Create
API token → *Object Read & Write*, apply to the bucket diwakar-suite-files →
Create. Note the **Access Key ID**, the **Secret Access Key** and the
**Account ID** (shown on the R2 overview page).

**6. GitHub secrets.** github.com → the repository → Settings → Secrets and
variables → Actions → New repository secret, one each:

| Name | Value |
| --- | --- |
| `SUPABASE_URL` | `https://mqcnyqvaaiqrzpfvbjbr.supabase.co` |
| `SUPABASE_SERVICE_ROLE_KEY` | Supabase → Settings → API Keys → `service_role` (secret) |
| `R2_ACCOUNT_ID` | from step 5 |
| `R2_ACCESS_KEY_ID` | from step 5 |
| `R2_SECRET_ACCESS_KEY` | from step 5 |
| `SUPABASE_ACCESS_TOKEN` | supabase.com → your avatar → Account preferences → Access Tokens → Generate |
| `SUPABASE_DB_URL` | Supabase → **Connect** → *Session pooler* connection string, with the database password in place of `[YOUR-PASSWORD]` |

**7. Copy the files.** GitHub → **Actions** → *Copy files to R2* → Run
workflow with *dry run* ticked: the log ends with how many files and MB it
would copy. Run it again with *dry run* unticked. It never deletes anything
in Supabase and skips what R2 already has.

**8. Switch.**
- Cloudflare → diwakar-suite → Settings → **Build** → Variables and
  secrets → add `VITE_FILE_STORAGE` = `r2` → then Deployments → **Retry
  deployment** (or push any change) so the app is rebuilt with it.
- Supabase → Edge Functions → **Secrets** → add `FILE_STORAGE` = `r2` and
  `SUITE_FILES_URL` = `https://suite.diwakarsolar.com`.
- GitHub → Actions → *Deploy Edge Functions* → Run workflow (sends the new
  function code that knows R2).

**9. Copy again.** Run *Copy files to R2* once more (not dry run): it picks
up any file uploaded between step 7 and the switch.

**10. Check.** In the Suite: open a document, download one, upload a new
one, change your profile photo, run a tender analysis, send a document by
e-mail. Cloudflare → R2 → diwakar-suite-files shows the new files.

**11. Backups.** GitHub → Actions → *Database backup* → Run workflow once and
check that `backups/db/diwakar-suite-<date>.sql.gz` appears in the bucket. It
then runs every night at 02:07 IST. In R2 → the bucket → Settings →
**Object lifecycle rules**, add a rule: prefix `backups/db/`, delete after
30 days.

**12. Supabase free plan.** After a week or two of everything working:
- Supabase → Reports → Database: the database must stay under **500 MB**.
- Supabase → Storage: the old files can then be deleted (the free plan
  allows 1 GB of storage; you no longer need them, R2 has the copies).
- Organization → Billing → change the plan to **Free**.

## Free plan: what to know

| | Supabase free | Note |
| --- | --- | --- |
| Database | 500 MB | Reports → Database shows the size |
| Monthly active users | 50,000 | far above the company's needs |
| Edge Functions | 500,000 calls a month | |
| Data out | 5 GB a month | files now come from R2, so this is only the app's data |
| Backups | **none** | the nightly *Database backup* action replaces them |
| Pausing | after **7 days with no use** | any sign-in keeps it awake; a paused project is restored from the dashboard |

## Going back

Remove `VITE_FILE_STORAGE` and the `FILE_STORAGE` secret and redeploy: the
Suite uses Supabase Storage again (files uploaded to R2 in between would
have to be copied back).
