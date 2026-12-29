// land-reminders — emails the land rent and lease reminders.
//
// The daily job in the database (app.send_land_reminders, 9:00 am IST)
// writes every reminder to land_reminder_log: in-app ones are delivered at
// once (the bell), email ones wait with status 'queued'. This function sends
// the queued emails through the company Gmail account (the same SMTP
// account as send-document) and marks each one sent, or failed after 5
// tries, so the delivery history shows what went out.
//
// Who may run it:
//   * the scheduler (pg_cron + pg_net), with header x-sync-secret = SYNC_SECRET
//   * a signed-in user with Land Reminders CREATE ("Send queued emails now")
//
// Secrets: SMTP_USER, SMTP_PASS, MAIL_NAME (optional), SYNC_SECRET,
// SUPABASE_SERVICE_ROLE_KEY (provided by Supabase). APP_URL (optional, for
// the link in the email; default https://suite.diwakarsolar.com).
import { createClient } from 'npm:@supabase/supabase-js@2';
import nodemailer from 'npm:nodemailer@6.9.16';
import { corsHeaders, json } from '../_shared/cors.ts';

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!;
const ANON_KEY = Deno.env.get('SUPABASE_ANON_KEY')!;
const SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const SYNC_SECRET = Deno.env.get('SYNC_SECRET') ?? '';
const SMTP_USER = (Deno.env.get('SMTP_USER') ?? '').trim();
const SMTP_PASS = (Deno.env.get('SMTP_PASS') ?? '').replace(/\s+/g, '');
const MAIL_NAME = (Deno.env.get('MAIL_NAME') ?? 'Diwakar Solar').replace(/["<>]/g, '');
const APP_URL = (Deno.env.get('APP_URL') ?? 'https://suite.diwakarsolar.com').replace(/\/+$/, '');

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const COLOR: Record<string, string> = { normal: '#2563eb', medium: '#ca8a04', high: '#ea580c', critical: '#dc2626' };

type Row = { id: string; kind: string; lease_id: string | null; priority: string; title: string; body: string | null; email: string | null };

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders(req) });
  if (req.method !== 'POST') return json(req, { error: 'Method not allowed' }, 405);

  const secret = req.headers.get('x-sync-secret') ?? '';
  if (!(SYNC_SECRET && secret === SYNC_SECRET)) {
    const authHeader = req.headers.get('Authorization');
    if (!authHeader?.startsWith('Bearer ')) return json(req, { error: 'Not signed in.' }, 401);
    const caller = createClient(SUPABASE_URL, ANON_KEY, {
      global: { headers: { Authorization: authHeader } },
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { data: u, error } = await caller.auth.getUser();
    if (error || !u.user) return json(req, { error: 'Session expired. Please sign in again.' }, 401);
    const { data: can } = await caller.rpc('has_permission', { p_module: 'land.reminders', p_action: 'create' });
    if (!can) return json(req, { error: 'You do not have permission to send reminders.' }, 403);
  }
  if (!SMTP_USER || !SMTP_PASS) {
    return json(req, { error: 'Email is not set up (SMTP_USER / SMTP_PASS). In-app reminders still work.', code: 'not_configured' }, 503);
  }

  const admin = createClient(SUPABASE_URL, SERVICE_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
  const { data, error } = await admin.rpc('land_email_queue', { p_limit: 100 });
  if (error) return json(req, { error: error.message }, 500);
  const rows = (data ?? []) as Row[];
  if (!rows.length) return json(req, { sent: 0, failed: 0 });

  const transport = nodemailer.createTransport({
    host: 'smtp.gmail.com', port: 465, secure: true, pool: true, maxConnections: 2,
    auth: { user: SMTP_USER, pass: SMTP_PASS },
    connectionTimeout: 20000, greetingTimeout: 20000, socketTimeout: 60000,
  });
  let sent = 0, failed = 0;
  try {
    for (const r of rows) {
      if (!r.email) { await admin.rpc('land_email_done', { p_id: r.id, p_ok: false, p_error: 'No email address' }); failed++; continue; }
      const link = `${APP_URL}${r.kind === 'rent' ? '/land/rent' : '/land/leases'}${r.lease_id ? `?lease=${r.lease_id}` : ''}`;
      const color = COLOR[r.priority] ?? COLOR.normal;
      const html = `<div style="font-family:Inter,Segoe UI,Arial,sans-serif;max-width:560px">
  <div style="border-left:4px solid ${color};padding:12px 16px;background:#f8fafc">
    <div style="font-size:12px;color:${color};text-transform:uppercase;font-weight:600">${esc(r.priority)} priority · Land Management</div>
    <div style="font-size:16px;font-weight:600;margin-top:4px">${esc(r.title)}</div>
    <div style="font-size:14px;color:#334155;margin-top:6px">${esc(r.body ?? '')}</div>
  </div>
  <p style="margin-top:16px"><a href="${esc(link)}" style="background:#f97316;color:#fff;padding:8px 14px;border-radius:6px;text-decoration:none">Open in Diwakar Suite</a></p>
  <p style="font-size:12px;color:#94a3b8">Sent automatically by Diwakar Solar Management Suite. Reminders stop once the rent is paid in full.</p>
</div>`;
      try {
        await transport.sendMail({
          from: { name: MAIL_NAME, address: SMTP_USER }, to: r.email,
          subject: `${r.priority === 'critical' ? '[Overdue] ' : ''}${r.title}`,
          text: `${r.title}\n\n${r.body ?? ''}\n\nOpen: ${link}`, html,
        });
        await admin.rpc('land_email_done', { p_id: r.id, p_ok: true });
        sent++;
      } catch (e) {
        await admin.rpc('land_email_done', { p_id: r.id, p_ok: false, p_error: e instanceof Error ? e.message : String(e) });
        failed++;
      }
    }
  } finally {
    transport.close();
  }
  return json(req, { sent, failed });
});
