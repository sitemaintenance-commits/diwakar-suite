# Diwakar Connect ↔ Diwakar Suite

Technicians fill the **daily generation** form (and the **insolation** form)
inside Diwakar Connect, the company chat, instead of the Google Form. Connect
only shows the form and posts the result. The Suite stores every entry and
does every calculation. The contract is `docs/CHANNEL-FORMS.md` in the Connect
repository.

| What | Where |
| --- | --- |
| Daily generation form | `POST https://suite.diwakarsolar.com/api/connect/forms/daily-generation` |
| Insolation form | `POST https://suite.diwakarsolar.com/api/connect/forms/insolation` |
| All-sites daily report | posted by the Suite to Connect's incoming webhook, key `daily-report-YYYY-MM-DD` |

The `diwakar-suite.diwakar-mediagroup.workers.dev` address works too.

## How it works

```
Connect ──POST /api/connect/forms/…──▶ Cloudflare worker (worker/)
                                         1. checks X-Connect-Signature (HMAC-SHA256, 5-minute window)
                                         2. calls connect_* database functions (anon key + integration key)
                                         3. answers with the form, or { ok, text, card, mentions, message }
Every 5 minutes (cron) ─▶ worker ─▶ connect_report_due ─▶ POST <webhook> { text, key, card }
```

- **Saving** goes through the same `save_field_entry` as the Suite's Daily
  Entry page, **run as the member** (matched by e-mail), so their site access
  and Daily Entry permissions apply. One entry per site per day; sending
  again replaces it, and it supersedes the Google Sheet's version of that day.
- **Insolation** is kept per site per day (`daily_insolation`) and copied to
  the day's generation record, which is what PR uses everywhere in the Suite.
- **The report** is posted at **11:00 IST** for **yesterday** with whatever
  is in (missing plants and PR without insolation show `Pending`); earlier
  if all 12 plants and their insolation are in; and again, with the same key,
  every time an entry for that day is saved: from Connect, the Daily Entry
  page or the Google Sheet sync. Connect updates the same card.
- **No service key in Cloudflare.** The worker uses the public anon key plus
  an integration key; the database keeps only its SHA-256 and lets that key
  use the `connect_*` functions and nothing else.
- The Google Sheet sync keeps running unchanged.

## Calculations

Per inverter: gen/kW = kWh ÷ inverter capacity (the site master's DC kWp per
inverter); best = highest gen/kW at that site that day; gen % = min(gen/kW ÷
best, 1); **Need to Check** below 85 %. Site total = sum.

Per site per day: S.Y = gen ÷ DC kWp; PR = S.Y ÷ insolation × 100;
DC CUF = gen ÷ (DC × 24) × 100; AC CUF = gen ÷ (AC × 24) × 100.
Bassi, 17 Nov 2026: 15,680 kWh → S.Y 3.55, DC CUF 14.79, AC CUF 19.80,
PR 74.25 with insolation 4.78.

## Setting it up

1. **Database:** apply `supabase/migrations/20261210000001_connect_channel_forms.sql`
   (`npx supabase db push`, or paste it in the SQL Editor).
2. **Make an integration key:** any random string of 32+ characters
   (e.g. a password manager's generator). Save its SHA-256 in the database
   (SQL Editor, replace the text in quotes):

   ```sql
   insert into public.integration_keys (name, key_sha256)
   values ('connect', encode(sha256(convert_to('PASTE-THE-KEY-HERE', 'UTF8')), 'hex'))
   on conflict (name) do update set key_sha256 = excluded.key_sha256, updated_at = now();
   ```
3. **In Connect** (team owner or administrator):
   - the technicians' channel ⋯ → **Forms** → *Daily generation*, address
     `https://suite.diwakarsolar.com/api/connect/forms/daily-generation` →
     **Add form**; copy its **Signing secret**.
   - the insolation channel ⋯ → **Forms** → *Daily insolation*, address
     `https://suite.diwakarsolar.com/api/connect/forms/insolation`; copy its secret.
   - the report channel ⋯ → **Incoming webhooks** → *Diwakar Suite*; copy its
     address and secret.
   - optional server setting: `APP_FORMS_ALLOWED_HOSTS=suite.diwakarsolar.com`.
4. **In Cloudflare:** Workers & Pages → **diwakar-suite** → Settings →
   **Variables and Secrets** → add each as type **Secret**:

   | Name | Value |
   | --- | --- |
   | `CONNECT_FORM_SECRET_DAILY_GENERATION` | the daily generation form's signing secret |
   | `CONNECT_FORM_SECRET_INSOLATION` | the insolation form's signing secret |
   | `CONNECT_REPORT_WEBHOOK_URL` | the incoming webhook's address |
   | `CONNECT_REPORT_WEBHOOK_SECRET` | the incoming webhook's secret |
   | `SUITE_CONNECT_KEY` | the integration key from step 2 (the key itself, not its hash) |

   `SUPABASE_URL` and `SUPABASE_ANON_KEY` are public and already in `wrangler.toml`.
5. In Connect, click **Test the form**. Every technician's Connect e-mail must
   be the e-mail of their Suite login, and the login must be assigned to the plant.

## Tests

```bash
npm run test:connect     # signature, calculations, form open/submit, report post
npm run test:db          # the connect_* functions against the real migrations
npm run typecheck:worker
```
