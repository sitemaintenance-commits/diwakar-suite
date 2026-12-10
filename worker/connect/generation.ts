// The daily generation form: what Connect shows (form.open), how its
// answers are checked and saved (form.submit), and the card it posts.
import {
  CONNECT_WEATHER, TIME, dayMonth, fixed, inr, inverterResults, isIsoDate, kwh, pct1, shortDate,
  weatherFromSuite, weatherToSuite, windowMinutes, windowsText, type Window,
} from './calc.ts';

export interface SiteInverter { seq: number; label: string; kw: number }
export interface SiteMaster {
  id: string; name: string; district: string | null; label: string;
  dc_kwp: number; ac_kw: number; tilt: number | null;
  inverters: SiteInverter[]; engineers: string[];
}
export interface Entry {
  generation_kwh: number; readings: { label: string; kwh: number }[]; windows: Window[];
  weather: string | null; had_failure: boolean | null; failure_side: string | null;
  failure_reason: string | null; remarks: string | null; source: string | null; insolation: number | null;
}
export interface GenerationContext {
  user: { id: string; name: string } | null;
  can_report?: boolean;
  today?: string;
  sites?: { id: string; label: string }[];
  site?: SiteMaster | null;
  entry?: Entry | null;
}

type Values = Record<string, unknown>;
export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const invId = (seq: number) => `inv_${String(seq).padStart(2, '0')}`;
const FAILURE_SIDE: Record<string, 'gss' | 'plant'> = { grid: 'gss', plant: 'plant' };

/** Site label for the form: "Bassi – Sikar". */
const siteLabel = (s: { label: string }) => s.label.replace(' - ', ' – ');

/** form.open: the fields, any notice, and the saved answers to correct. */
export function generationForm(ctx: GenerationContext, values: Values, today: string) {
  const date = isIsoDate(values.date) ? values.date : today;
  const site = ctx.site ?? null;
  const fields: unknown[] = [
    { type: 'date', id: 'date', label: 'Date', required: true, refresh: true, default: today, max: today, width: 'half' },
    {
      type: 'select', id: 'site', label: 'Site', required: true, refresh: true, width: 'half',
      placeholder: 'Choose the site', options: (ctx.sites ?? []).map((s) => ({ value: s.id, label: siteLabel(s) })),
      ...(site ? {} : { help: 'Choose the site to see its inverters.' }),
    },
  ];
  const out: Values = { date, ...(site ? { site: site.id } : {}) };
  let notice: { tone: string; text: string } | undefined;

  if (site) {
    const ids = site.inverters.map((i) => invId(i.seq));
    fields.push({ type: 'section', label: 'Inverter readings (kWh)', help: `${site.inverters.length} inverters · ${inr(site.dc_kwp)} kWp DC` });
    for (const inv of site.inverters) {
      fields.push({
        type: 'number', id: invId(inv.seq), label: inv.label, unit: 'kWh', min: 0, step: 0.01, required: true, width: 'quarter',
        ...(inv.kw > 0 ? { max: Math.round(inv.kw * 24) } : {}),
      });
    }
    fields.push({ type: 'sum', label: 'Total generation', of: ids, unit: 'kWh', decimals: 2 });
    fields.push(
      { type: 'choice', id: 'failure', label: 'Any grid / plant failure today?', required: true,
        options: [{ value: 'no', label: 'No' }, { value: 'grid', label: 'Grid failure' }, { value: 'plant', label: 'Plant failure' }] },
      { type: 'timeranges', id: 'outages', label: 'Outage times', required: true, max: 12,
        showIf: { field: 'failure', equals: ['grid', 'plant'] } },
      { type: 'textarea', id: 'reason', label: 'Reason', required: true, maxLength: 500,
        placeholder: 'e.g. 33 kV supply outage from GSS side', showIf: { field: 'failure', equals: ['grid', 'plant'] } },
      { type: 'select', id: 'weather', label: 'Weather', required: true, width: 'half',
        options: CONNECT_WEATHER.map((w) => ({ value: w, label: w })) },
      { type: 'textarea', id: 'remarks', label: 'Remarks', maxLength: 2000 },
    );

    const e = ctx.entry;
    if (e) {
      notice = {
        tone: 'warn',
        text: `${site.name} already has an entry for ${dayMonth(date)}${e.source === 'sheet' ? ' (from the Google Form)' : ''}: sending again replaces it.`,
      };
      for (const inv of site.inverters) {
        const r = e.readings.find((x) => x.label === inv.label);
        if (r && Number.isFinite(Number(r.kwh))) out[invId(inv.seq)] = Number(r.kwh);
      }
      const failure = e.had_failure ? (e.failure_side === 'plant' ? 'plant' : 'grid') : 'no';
      out.failure = failure;
      if (failure !== 'no') {
        out.outages = (e.windows ?? []).filter((w) => TIME.test(w.from) && TIME.test(w.to)).map((w) => ({ from: w.from.padStart(5, '0'), to: w.to.padStart(5, '0') }));
        if (e.failure_reason) out.reason = e.failure_reason;
      }
      const w = weatherFromSuite(e.weather);
      if (w) out.weather = w;
      if (e.remarks) out.remarks = e.remarks;
    }
  }

  return {
    title: 'Daily generation form',
    description: site ? `${siteLabel(site)} · one entry per site per day.` : 'One entry per site per day.',
    submitLabel: 'Save entry',
    ...(notice ? { notice } : {}),
    fields,
    values: out,
  };
}

export interface GenerationPayload {
  site_id: string; date: string; readings: { label: string; kwh: number }[];
  had_failure: boolean; failure_side: 'gss' | 'plant' | null; windows: Window[];
  reason: string | null; weather: string; remarks: string | null;
}

const num = (v: unknown) => (v === null || v === undefined || v === '' ? null : Number(v));
const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');

/** form.submit: checks the answers again. Errors are keyed by field id. */
export function parseGeneration(values: Values, site: SiteMaster, today: string):
  { ok: true; payload: GenerationPayload } | { ok: false; message: string; errors: Record<string, string> } {
  const errors: Record<string, string> = {};
  const date = values.date;
  if (!isIsoDate(date)) errors.date = 'Choose the date';
  else if (date > today) errors.date = 'Not a future date';

  const readings: { label: string; kwh: number }[] = [];
  for (const inv of site.inverters) {
    const id = invId(inv.seq);
    const v = num(values[id]);
    if (v === null) errors[id] = 'Required';
    else if (!Number.isFinite(v) || v < 0) errors[id] = 'A number, 0 or more';
    else if (inv.kw > 0 && v > inv.kw * 24) errors[id] = 'More than this inverter can make in a day';
    else readings.push({ label: inv.label, kwh: Math.round(v * 1000) / 1000 });
  }

  const failure = str(values.failure);
  if (!['no', 'grid', 'plant'].includes(failure)) errors.failure = 'Choose No, Grid failure or Plant failure';
  const hadFailure = failure === 'grid' || failure === 'plant';
  const windows: Window[] = [];
  let reason: string | null = null;
  if (hadFailure) {
    const ranges = Array.isArray(values.outages) ? values.outages : [];
    if (!ranges.length) errors.outages = 'Add the outage times';
    else if (ranges.length > 12) errors.outages = 'Up to 12 outages';
    for (const r of ranges as { from?: unknown; to?: unknown }[]) {
      const from = str(r?.from); const to = str(r?.to);
      if (!TIME.test(from) || !TIME.test(to)) { errors.outages = 'Each outage needs a start and an end time'; break; }
      if (windowMinutes([{ from, to }]) <= 0) { errors.outages = 'An outage must end after it starts'; break; }
      windows.push({ kind: failure === 'plant' ? 'plant' : 'grid', from, to });
    }
    reason = str(values.reason) || null;
    if (!reason) errors.reason = 'Say why';
    else if (reason.length > 500) errors.reason = 'Up to 500 characters';
  }

  const weather = str(values.weather);
  if (!CONNECT_WEATHER.includes(weather)) errors.weather = 'Choose the weather';
  const remarks = str(values.remarks) || null;
  if (remarks && remarks.length > 2000) errors.remarks = 'Up to 2000 characters';

  const ids = Object.keys(errors);
  if (ids.length) {
    const first = ids[0];
    const label = site.inverters.find((i) => invId(i.seq) === first)?.label ?? first;
    return { ok: false, message: ids.length === 1 ? `${label}: ${errors[first]}` : 'Some answers need fixing.', errors };
  }
  return {
    ok: true,
    payload: {
      site_id: site.id, date: date as string, readings, had_failure: hadFailure,
      failure_side: hadFailure ? FAILURE_SIDE[failure] : null, windows, reason,
      weather: weatherToSuite(weather), remarks,
    },
  };
}

/** form.submit accepted: the post and its table card. */
export function generationReply(site: SiteMaster, entry: Entry, date: string) {
  const res = inverterResults(site.inverters.map((inv) => ({
    label: inv.label, kw: Number(inv.kw) || 0,
    kwh: Number(entry.readings.find((r) => r.label === inv.label)?.kwh ?? 0) || 0,
  })));
  const total = Number(entry.generation_kwh) || res.total;
  const windows = entry.had_failure ? entry.windows ?? [] : [];
  const minutes = windowMinutes(windows);
  const outageLabel = entry.failure_side === 'plant' ? 'Plant outage' : 'Grid outage';
  const outage = entry.had_failure && windows.length ? `${windowsText(windows)} (${minutes} min)` : 'None';
  const check = res.needCheck ? `${res.needCheck} inverter${res.needCheck === 1 ? '' : 's'} need${res.needCheck === 1 ? 's' : ''} checking` : 'all inverters OK';

  return {
    ok: true as const,
    text: `${site.name} · ${shortDate(date)} · ${kwh(total)} kWh · ${check}`,
    card: {
      type: 'table',
      title: `${site.label.replace(' - ', ' – ')} · ${shortDate(date)}`,
      subtitle: `${fixed(site.dc_kwp / 1000)} MWp · ${site.inverters.length} inverters`,
      summary: [
        { label: 'Total', value: `${kwh(total)} kWh` },
        { label: 'Best gen/kW', value: fixed(res.best) },
        { label: 'Need to check', value: String(res.needCheck) },
        { label: entry.had_failure ? outageLabel : 'Grid outage', value: outage },
      ],
      columns: [
        { header: 'Inverter' }, { header: 'kWh', align: 'right' }, { header: 'Gen / kW', align: 'right' },
        { header: 'Gen %', align: 'right' }, { header: 'Remarks', align: 'center' },
      ],
      rows: res.rows.map((r) => [r.label, kwh(r.kwh), fixed(r.perKw), pct1(r.pct), r.remark]),
      tones: { OK: 'good', 'Need to Check': 'bad' },
      footer: [
        entry.weather ? `Weather: ${entry.weather.replace(/ Weather$/, '')}` : null,
        entry.had_failure && entry.failure_reason ? `Reason: ${entry.failure_reason}` : null,
        entry.remarks ? `Remarks: ${entry.remarks}` : null,
      ].filter(Boolean).join(' · ') || undefined,
    },
    mentions: res.needCheck ? site.engineers.slice(0, 20) : [],
    message: `Saved: ${site.name} ${dayMonth(date)}, ${check}`,
  };
}
