// The insolation form: one optional reading (kWh/m²) per plant for a day.
// Opening it on a date shows the readings already saved, so it doubles as
// the correction screen.
import { fixed, isIsoDate, shortDate } from './calc.ts';

export interface InsolationContext {
  user: { id: string; name: string } | null;
  can_report?: boolean;
  today?: string;
  date?: string;
  sites?: { id: string; name: string; label: string; kwh_m2: number | null }[];
}

type Values = Record<string, unknown>;
export const insId = (siteId: string) => `s_${siteId}`;

export function insolationForm(ctx: InsolationContext, values: Values, today: string) {
  const date = isIsoDate(values.date) ? values.date : today;
  const sites = ctx.sites ?? [];
  const out: Values = { date };
  for (const s of sites) if (s.kwh_m2 != null) out[insId(s.id)] = Number(s.kwh_m2);
  const saved = sites.filter((s) => s.kwh_m2 != null).length;
  return {
    title: 'Daily insolation',
    description: 'One reading per site for the day, in kWh/m².',
    submitLabel: 'Save readings',
    ...(saved ? { notice: { tone: 'warn', text: `${saved} of ${sites.length} sites already have a reading for ${shortDate(date)}: sending again replaces them.` } } : {}),
    fields: [
      { type: 'date', id: 'date', label: 'Date', required: true, refresh: true, default: today, max: today, width: 'half' },
      { type: 'section', label: 'Insolation (kWh/m²)', help: "Leave a site blank if its pyranometer reading isn't available." },
      ...sites.map((s) => ({ type: 'number', id: insId(s.id), label: s.name, min: 0, max: 12, step: 0.01, unit: 'kWh/m²', width: 'quarter' })),
    ],
    values: out,
  };
}

/** form.submit: { date, values: { siteId: number | null } } or field errors. */
export function parseInsolation(values: Values, sites: { id: string; name: string }[], today: string):
  { ok: true; date: string; readings: Record<string, number | null> } | { ok: false; message: string; errors: Record<string, string> } {
  const errors: Record<string, string> = {};
  const date = values.date;
  if (!isIsoDate(date)) errors.date = 'Choose the date';
  else if (date > today) errors.date = 'Not a future date';
  const readings: Record<string, number | null> = {};
  for (const s of sites) {
    const raw = values[insId(s.id)];
    if (raw === undefined) continue;                // not sent: leave as it is
    if (raw === null || raw === '') { readings[s.id] = null; continue; }
    const v = Number(raw);
    if (!Number.isFinite(v) || v < 0 || v > 12) errors[insId(s.id)] = 'A number from 0 to 12';
    else readings[s.id] = Math.round(v * 100) / 100;
  }
  const ids = Object.keys(errors);
  if (ids.length) return { ok: false, message: ids.length === 1 ? `${sites.find((s) => insId(s.id) === ids[0])?.name ?? ids[0]}: ${errors[ids[0]]}` : 'Some readings need fixing.', errors };
  return { ok: true, date: date as string, readings };
}

export function insolationReply(sites: InsolationContext['sites'] & object, date: string) {
  const withReading = sites.filter((s) => s.kwh_m2 != null);
  return {
    ok: true as const,
    text: `Insolation · ${shortDate(date)} · ${withReading.length} of ${sites.length} sites`,
    card: {
      type: 'table',
      title: `Insolation · ${shortDate(date)}`,
      subtitle: 'kWh/m²',
      summary: [{ label: 'Sites in', value: `${withReading.length} of ${sites.length}` }],
      columns: [{ header: 'Site' }, { header: 'Insolation', align: 'right' }],
      rows: sites.map((s) => [s.label, s.kwh_m2 != null ? fixed(Number(s.kwh_m2)) : 'Pending']),
      tones: { Pending: 'warn' },
    },
    message: `Saved: insolation for ${shortDate(date)}, ${withReading.length} of ${sites.length} sites`,
  };
}
