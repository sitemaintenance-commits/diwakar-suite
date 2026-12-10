// node --test worker/   (npm run test:connect)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { signConnect, verifyConnect } from './signature.ts';
import { dayRemarks, fixed, inverterResults, siteDay, windowMinutes } from './calc.ts';
import { generationForm, parseGeneration, type SiteMaster, type Entry } from './generation.ts';
import { buildReport, reportKey } from './report.ts';
import { handleConnectForm, postDueReports, type ConnectEnv, type Deps } from './handler.ts';

const SECRET = 'whsec_test_daily_generation_0123456789';
const NOW = new Date('2026-12-09T05:31:12Z');            // 11:01 IST
const nowSec = Math.floor(NOW.getTime() / 1000);

function headers(sig: string, ts: number) {
  return new Headers({ 'x-connect-signature': sig, 'x-connect-timestamp': String(ts), 'content-type': 'application/json' });
}

// ---------------------------------------------------------------- signature
test('signature: a valid one passes', async () => {
  const body = JSON.stringify({ event: 'form.open', values: {} });
  assert.equal(await verifyConnect(body, headers(await signConnect(body, SECRET, nowSec), nowSec), SECRET, nowSec), true);
});

test('signature: a tampered body fails', async () => {
  const body = JSON.stringify({ event: 'form.open', values: {} });
  const sig = await signConnect(body, SECRET, nowSec);
  assert.equal(await verifyConnect(body.replace('open', 'submit'), headers(sig, nowSec), SECRET, nowSec), false);
});

test('signature: the wrong secret fails', async () => {
  const body = '{"event":"form.open"}';
  assert.equal(await verifyConnect(body, headers(await signConnect(body, 'another-secret', nowSec), nowSec), SECRET, nowSec), false);
});

test('signature: a stale timestamp fails (older than 5 minutes)', async () => {
  const body = '{"event":"form.open"}';
  const old = nowSec - 301;
  assert.equal(await verifyConnect(body, headers(await signConnect(body, SECRET, old), old), SECRET, nowSec), false);
  const recent = nowSec - 299;
  assert.equal(await verifyConnect(body, headers(await signConnect(body, SECRET, recent), recent), SECRET, nowSec), true);
});

test('signature: missing, malformed or unset secret fails', async () => {
  const body = '{}';
  assert.equal(await verifyConnect(body, headers('', nowSec), SECRET, nowSec), false);
  assert.equal(await verifyConnect(body, headers('v1=zz', nowSec), SECRET, nowSec), false);
  assert.equal(await verifyConnect(body, headers(await signConnect(body, SECRET, nowSec), nowSec), undefined, nowSec), false);
});

// ------------------------------------------------------------- calculations
test('site day: Bassi 17 Nov 2026 matches the sheet', () => {
  const k = siteDay(15680, 4418, 3300, 4.78);
  assert.equal(fixed(k.sy), '3.55');
  assert.equal(fixed(k.dcCuf), '14.79');
  assert.equal(fixed(k.acCuf), '19.80');
  assert.equal(fixed(k.pr!), '74.25');
  assert.equal(siteDay(15680, 4418, 3300, null).pr, null);   // Pending, never 0.00
});

test('inverters: gen/kW, best, gen % capped at 100 %, Need to Check below 85 %', () => {
  const r = inverterResults([
    { label: 'INV-01', kw: 368.16, kwh: 1301 },
    { label: 'INV-02', kw: 368.16, kwh: 1590 },
    { label: 'INV-03', kw: 352.82, kwh: 1104 },
    { label: 'INV-04', kw: 0, kwh: 100 },
  ]);
  assert.equal(fixed(r.best), fixed(1590 / 368.16));
  assert.equal(r.rows[1].pct, 1);
  assert.equal(fixed(r.rows[0].pct * 100, 1), '81.8');          // 3.534 ÷ 4.319
  assert.equal(r.rows[0].remark, 'Need to Check');              // below 85 %
  assert.equal(r.rows[2].remark, 'Need to Check');              // 3.129 ÷ 4.319 = 72.4 %
  assert.equal(r.rows[3].perKw, 0);                             // capacity 0 → 0
  assert.equal(r.total, 1301 + 1590 + 1104 + 100);
  assert.equal(r.needCheck, r.rows.filter((x) => x.pct < 0.85).length);
});

test('outages and remarks read like the sheet', () => {
  const ws = [{ kind: 'grid', from: '14:07', to: '14:25' }];
  assert.equal(windowMinutes(ws), 18);
  assert.equal(
    dayRemarks({ weather: 'Partly Cloudy', had_failure: true, failure_side: 'gss', failure_reason: 'Due to 33 kV supply outage from GSS side', windows: ws }),
    'OK, Partly Cloudy Weather, Grid Failure = 18 M (Due to 33 kV supply outage from GSS side)');
  assert.equal(dayRemarks({ weather: 'Clear Weather', had_failure: false }), 'OK, Clear Weather');
  assert.equal(dayRemarks({ weather: 'Rainy', had_failure: true, failure_side: 'plant', failure_reason: 'Fuse', windows: [{ from: '9:00', to: '9:30' }] }),
    'OK, Rainy Weather, Plant Trip = 30 M (Fuse)');
});

// ------------------------------------------------------------------ fixtures
const BASSI: SiteMaster = {
  id: '11111111-1111-4111-8111-111111111111', name: 'Bassi', district: 'Sikar', label: 'Bassi - Sikar',
  dc_kwp: 4418, ac_kw: 3300, tilt: 8,
  inverters: [
    { seq: 1, label: 'INV-01', kw: 368.16 }, { seq: 2, label: 'INV-02', kw: 368.16 }, { seq: 3, label: 'INV-03', kw: 352.82 },
  ],
  engineers: ['site.engineer@diwakarsolar.com'],
};
const SADAS_ID = '22222222-2222-4222-8222-222222222222';
const ENTRY: Entry = {
  generation_kwh: 3995, readings: [{ label: 'INV-01', kwh: 1301 }, { label: 'INV-02', kwh: 1590 }, { label: 'INV-03', kwh: 1104 }],
  windows: [{ kind: 'grid', from: '14:07', to: '14:25' }], weather: 'Clear Weather', had_failure: true, failure_side: 'gss',
  failure_reason: '33 kV supply outage from GSS side', remarks: null, source: 'field', insolation: null,
};

test('form.open: one number per inverter of the chosen site, a sum, and the saved entry as a notice', () => {
  const f = generationForm({ user: { id: 'u', name: 'Mukesh' }, sites: [{ id: BASSI.id, label: BASSI.label }], site: BASSI, entry: ENTRY },
    { date: '2026-12-09', site: BASSI.id }, '2026-12-09');
  const ids = f.fields.map((x) => (x as { id?: string }).id).filter(Boolean);
  assert.deepEqual(ids, ['date', 'site', 'inv_01', 'inv_02', 'inv_03', 'failure', 'outages', 'reason', 'weather', 'remarks']);
  const sum = f.fields.find((x) => (x as { type: string }).type === 'sum') as { of: string[] };
  assert.deepEqual(sum.of, ['inv_01', 'inv_02', 'inv_03']);
  const inv = f.fields.find((x) => (x as { id?: string }).id === 'inv_01') as Record<string, unknown>;
  assert.equal(inv.unit, 'kWh'); assert.equal(inv.min, 0); assert.equal(inv.required, true); assert.equal(inv.width, 'quarter');
  assert.equal(f.notice?.tone, 'warn');
  assert.match(f.notice!.text, /Bassi already has an entry for 09 Dec/);
  assert.deepEqual(f.values, {
    date: '2026-12-09', site: BASSI.id, inv_01: 1301, inv_02: 1590, inv_03: 1104, failure: 'grid',
    outages: [{ from: '14:07', to: '14:25' }], reason: '33 kV supply outage from GSS side', weather: 'Clear',
  });
  const outages = f.fields.find((x) => (x as { id?: string }).id === 'outages') as { showIf: unknown };
  assert.deepEqual(outages.showIf, { field: 'failure', equals: ['grid', 'plant'] });
});

test('form.open: before a site is chosen only date and site are asked', () => {
  const f = generationForm({ user: { id: 'u', name: 'M' }, sites: [{ id: BASSI.id, label: BASSI.label }, { id: SADAS_ID, label: 'Sadas - Chittorgarh' }] }, {}, '2026-12-09');
  assert.deepEqual(f.fields.map((x) => (x as { id?: string }).id), ['date', 'site']);
  const date = f.fields[0] as Record<string, unknown>;
  assert.equal(date.default, '2026-12-09'); assert.equal(date.refresh, true);
  assert.equal(f.notice, undefined);
});

test('form.submit validation: missing readings, too high, outage times and reason', () => {
  const bad = parseGeneration({ date: '2026-12-09', inv_01: 1301, inv_02: 99999, failure: 'grid', outages: [], weather: 'Clear' }, BASSI, '2026-12-09');
  assert.equal(bad.ok, false);
  if (!bad.ok) {
    assert.equal(bad.errors.inv_02, 'More than this inverter can make in a day');
    assert.equal(bad.errors.inv_03, 'Required');
    assert.ok(bad.errors.outages);
    assert.equal(bad.errors.reason, 'Say why');
  }
  const future = parseGeneration({ date: '2026-12-10' }, BASSI, '2026-12-09');
  assert.equal(!future.ok && future.errors.date, 'Not a future date');
  const good = parseGeneration({ date: '2026-12-09', inv_01: 1301, inv_02: 1590, inv_03: 1104, failure: 'plant',
    outages: [{ from: '09:00', to: '09:30' }], reason: 'Fuse burnt', weather: 'Cloudy' }, BASSI, '2026-12-09');
  assert.equal(good.ok, true);
  if (good.ok) {
    assert.deepEqual(good.payload.windows, [{ kind: 'plant', from: '09:00', to: '09:30' }]);
    assert.equal(good.payload.failure_side, 'plant');
    assert.equal(good.payload.weather, 'Fully Cloudy');       // the Suite's own word
  }
});

// ------------------------------------------------------------------- handler
interface Call { fn: string; args: Record<string, unknown> }
function fakeDeps(answers: Record<string, unknown | ((a: Record<string, unknown>) => unknown)>, fetched: { url: string; init: RequestInit }[] = []) {
  const calls: Call[] = [];
  const pending: Promise<unknown>[] = [];
  const deps: Deps = {
    rpc: async (fn, args) => {
      calls.push({ fn, args });
      const a = answers[fn];
      return typeof a === 'function' ? (a as (x: Record<string, unknown>) => unknown)(args) : a;
    },
    fetch: (async (url: string, init: RequestInit) => { fetched.push({ url, init }); return new Response('{}', { status: 200 }); }) as unknown as typeof fetch,
    waitUntil: (p) => { pending.push(p); },
    now: () => NOW,
  };
  return { deps, calls, pending, fetched };
}
const ENV: ConnectEnv = {
  SUPABASE_URL: 'https://x.supabase.co', SUPABASE_ANON_KEY: 'anon', SUITE_CONNECT_KEY: 'k'.repeat(40),
  CONNECT_FORM_SECRET_DAILY_GENERATION: SECRET, CONNECT_FORM_SECRET_INSOLATION: 'whsec_insolation_secret_0123456789',
  CONNECT_REPORT_WEBHOOK_URL: 'https://connect.example/api/hooks/abc', CONNECT_REPORT_WEBHOOK_SECRET: 'hook-secret',
};
async function signed(path: string, body: unknown, secret = SECRET, ts = nowSec) {
  const raw = JSON.stringify(body);
  return new Request(`https://suite.diwakarsolar.com${path}`, { method: 'POST', body: raw, headers: headers(await signConnect(raw, secret, ts), ts) });
}
const USER = { id: 'c1', email: 'technician@diwakarsolar.com', name: 'Mukesh Kumar Kajala' };

test('handler: a bad signature is refused with 401 before anything else', async () => {
  const { deps, calls } = fakeDeps({});
  const res = await handleConnectForm(await signed('/api/connect/forms/daily-generation', { event: 'form.open', user: USER }, 'wrong'), ENV, deps);
  assert.equal(res.status, 401);
  assert.equal(calls.length, 0);
  const stale = await handleConnectForm(await signed('/api/connect/forms/daily-generation', { event: 'form.open', user: USER }, SECRET, nowSec - 600), ENV, deps);
  assert.equal(stale.status, 401);
});

test('handler: an e-mail with no Suite user is refused', async () => {
  const { deps } = fakeDeps({ connect_generation_form: { user: null } });
  const res = await handleConnectForm(await signed('/api/connect/forms/daily-generation', { event: 'form.open', user: USER, values: {} }), ENV, deps);
  const body = await res.json() as { ok: boolean; message: string };
  assert.equal(res.status, 200);
  assert.equal(body.ok, false);
  assert.match(body.message, /does not match an active Diwakar Suite user/);
});

test('handler: form.open picks a technician\'s only site and shows its inverters', async () => {
  const { deps, calls } = fakeDeps({
    connect_generation_form: (a: Record<string, unknown>) => ({
      user: { id: 'u1', name: 'Mukesh' }, can_report: true, today: '2026-12-09',
      sites: [{ id: BASSI.id, label: BASSI.label }], site: a.p_site ? BASSI : null, entry: null,
    }),
  });
  const res = await handleConnectForm(await signed('/api/connect/forms/daily-generation', { event: 'form.open', user: USER, values: {} }), ENV, deps);
  const form = await res.json() as { fields: { id?: string }[]; values: Record<string, unknown> };
  assert.equal(calls[0].args.p_email, 'technician@diwakarsolar.com');
  assert.equal(calls[1].args.p_site, BASSI.id);
  assert.equal(form.values.site, BASSI.id);
  assert.ok(form.fields.some((f) => f.id === 'inv_03'));
});

test('handler: form.submit saves, replies with the card and mentions the engineer, then updates the report', async () => {
  const fetched: { url: string; init: RequestInit }[] = [];
  const day = { date: '2026-12-09', sites: [{ name: 'Bassi', label: 'Bassi - Sikar', dc_kwp: 4418, ac_kw: 3300, tilt: 8, entry: ENTRY, insolation: 4.78 }] };
  const { deps, calls, pending } = fakeDeps({
    connect_generation_form: { user: { id: 'u1', name: 'Mukesh' }, can_report: true, today: '2026-12-09', sites: [{ id: BASSI.id, label: BASSI.label }], site: BASSI, entry: null },
    connect_save_generation: { ok: true, site: BASSI, entry: ENTRY },
    connect_report_should_post: true,
    connect_report_day: day,
    connect_report_posted: null,
  }, fetched);
  const values = { date: '2026-12-09', site: BASSI.id, inv_01: 1301, inv_02: 1590, inv_03: 1104, failure: 'grid',
    outages: [{ from: '14:07', to: '14:25' }], reason: '33 kV supply outage from GSS side', weather: 'Clear' };
  const res = await handleConnectForm(await signed('/api/connect/forms/daily-generation', { event: 'form.submit', user: USER, values }), ENV, deps);
  const reply = await res.json() as { ok: boolean; text: string; card: { rows: string[][]; tones: Record<string, string>; summary: { label: string; value: string }[] }; mentions: string[] };
  assert.equal(reply.ok, true);
  assert.match(reply.text, /^Bassi · 09 Dec 2026 · 3,995 kWh · \d inverters? needs? checking$/);
  assert.deepEqual(reply.card.tones, { OK: 'good', 'Need to Check': 'bad' });
  assert.deepEqual(reply.card.rows[1], ['INV-02', '1,590', fixed(1590 / 368.16), '100.0%', 'OK']);
  assert.deepEqual(reply.card.summary.map((s) => s.label), ['Total', 'Best gen/kW', 'Need to check', 'Grid outage']);
  assert.equal(reply.card.summary[3].value, '14:07–14:25 (18 min)');
  assert.deepEqual(reply.mentions, ['site.engineer@diwakarsolar.com']);
  const saved = calls.find((c) => c.fn === 'connect_save_generation')!.args.p as Record<string, unknown>;
  assert.equal(saved.failure_side, 'gss'); assert.equal(saved.weather, 'Clear Weather');

  await Promise.all(pending);
  assert.equal(fetched.length, 1);
  assert.equal(fetched[0].url, ENV.CONNECT_REPORT_WEBHOOK_URL);
  assert.equal((fetched[0].init.headers as Record<string, string>).Authorization, 'Bearer hook-secret');
  const posted = JSON.parse(String(fetched[0].init.body));
  assert.equal(posted.key, 'daily-report-2026-12-09');
  assert.ok(calls.some((c) => c.fn === 'connect_report_posted' && c.args.p_date === '2026-12-09' && !c.args.p_error));
});

test('handler: a refusal from the database comes back as ok:false, nothing is posted', async () => {
  const fetched: { url: string; init: RequestInit }[] = [];
  const { deps, pending } = fakeDeps({
    connect_generation_form: { user: { id: 'u1', name: 'M' }, can_report: true, sites: [{ id: BASSI.id, label: BASSI.label }], site: BASSI },
    connect_save_generation: { ok: false, message: 'You are not assigned to this site.' },
  }, fetched);
  const values = { date: '2026-12-09', site: BASSI.id, inv_01: 1, inv_02: 1, inv_03: 1, failure: 'no', weather: 'Clear' };
  const res = await handleConnectForm(await signed('/api/connect/forms/daily-generation', { event: 'form.submit', user: USER, values }), ENV, deps);
  assert.deepEqual(await res.json(), { ok: false, message: 'You are not assigned to this site.' });
  await Promise.all(pending);
  assert.equal(fetched.length, 0);
});

test('handler: insolation form.open returns the saved readings for the date', async () => {
  const sites = [{ id: BASSI.id, name: 'Bassi', label: 'Bassi - Sikar', kwh_m2: 4.78 }, { id: SADAS_ID, name: 'Sadas', label: 'Sadas - Chittorgarh', kwh_m2: null }];
  const { deps } = fakeDeps({ connect_insolation_form: { user: { id: 'u', name: 'M' }, can_report: true, today: '2026-12-09', date: '2026-12-08', sites } });
  const res = await handleConnectForm(await signed('/api/connect/forms/insolation', { event: 'form.open', user: USER, values: { date: '2026-12-08' } }, ENV.CONNECT_FORM_SECRET_INSOLATION), ENV, deps);
  const form = await res.json() as { fields: Record<string, unknown>[]; values: Record<string, unknown> };
  assert.equal(form.values[`s_${BASSI.id}`], 4.78);
  assert.equal(form.values[`s_${SADAS_ID}`], undefined);
  const f = form.fields.find((x) => x.id === `s_${BASSI.id}`)!;
  assert.equal(f.max, 12); assert.equal(f.step, 0.01); assert.equal(f.width, 'quarter');
});

// -------------------------------------------------------------------- report
test('report: 13 columns, Pending for missing sites and for PR without insolation, never 0.00', () => {
  const r = buildReport({
    date: '2026-11-17',
    sites: [
      { name: 'Bassi', label: 'Bassi - Sikar', dc_kwp: 4418, ac_kw: 3300, tilt: 8, insolation: 4.78, entry: { ...ENTRY, generation_kwh: 15680, had_failure: false, windows: [] } },
      { name: 'Sadas', label: 'Sadas - Chittorgarh', dc_kwp: 2903, ac_kw: 2065, tilt: 22, insolation: null, entry: { ...ENTRY, generation_kwh: 9763, weather: 'Partly Cloudy' } },
      { name: 'Bhojusar', label: 'Bhojusar - Bikaner', dc_kwp: 3280, ac_kw: 2475, tilt: 22, insolation: null, entry: null },
    ],
  });
  assert.equal(r.key, reportKey('2026-11-17'));
  assert.equal(r.card.columns.length, 13);
  assert.deepEqual(r.card.rows[0], ['1', 'Bassi - Sikar', '4418', '3300', '15680.00', '8°', '3.55', '74.25', '4.78', '14.79', '19.80', '', 'OK, Clear Weather']);
  assert.equal(r.card.rows[1][7], 'Pending');
  assert.equal(r.card.rows[1][11], '14:07 – 14:25');
  assert.equal(r.card.rows[1][12], 'OK, Partly Cloudy Weather, Grid Failure = 18 M (33 kV supply outage from GSS side)');
  assert.deepEqual(r.card.rows[2], ['3', 'Bhojusar - Bikaner', '3280', '2475', 'Pending', '22°', 'Pending', 'Pending', 'Pending', 'Pending', 'Pending', '', '']);
  assert.ok(!r.card.rows.flat().includes('0.00'));
  assert.deepEqual(r.card.tones, { Pending: 'warn' });
  assert.equal(r.card.summary[0].value, '25,443 kWh');
  assert.equal(r.card.summary[1].value, '2 of 3');
  assert.equal(r.text, 'Daily Solar Generation Report (All Sites) · 17 November 2026, Tuesday');
});

test('scheduled job: posts each due day once, with its key, and records it', async () => {
  const fetched: { url: string; init: RequestInit }[] = [];
  const { deps, calls } = fakeDeps({
    connect_report_due: [{ date: '2026-12-08', dirty_at: null }, { date: '2026-12-08', dirty_at: '2026-12-09T05:00:00Z' }],
    connect_report_day: (a: Record<string, unknown>) => ({ date: a.p_date, sites: [] }),
    connect_report_posted: null,
  }, fetched);
  const posted = await postDueReports(ENV, deps);
  assert.deepEqual(posted, ['2026-12-08']);
  assert.equal(fetched.length, 1);
  assert.equal(JSON.parse(String(fetched[0].init.body)).key, 'daily-report-2026-12-08');
  assert.equal(calls.find((c) => c.fn === 'connect_report_posted')!.args.p_dirty_at, '2026-12-09T05:00:00Z');
});
