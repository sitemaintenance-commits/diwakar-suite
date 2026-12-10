// The all-sites daily generation report, posted to Connect's incoming
// webhook with key "daily-report-YYYY-MM-DD": the first post adds the card,
// every later post with the same key updates it in place.
import { dayRemarks, fixed, inr, longDate, plain, siteDay, weekday, windowsText } from './calc.ts';
import type { Entry } from './generation.ts';

export interface ReportSite {
  name: string; label: string; dc_kwp: number; ac_kw: number; tilt: number | null;
  entry: Entry | null; insolation: number | null;
}
export interface ReportDay { date: string; sites: ReportSite[] }

const PENDING = 'Pending';
export const reportKey = (date: string) => `daily-report-${date}`;

export function buildReport(day: ReportDay, updatedAt?: string) {
  const { date, sites } = day;
  let total = 0;
  let sitesIn = 0;
  let insIn = 0;
  const rows = sites.map((s, i) => {
    const dc = Number(s.dc_kwp) || 0;
    const ac = Number(s.ac_kw) || 0;
    const ins = s.insolation != null ? Number(s.insolation) : null;
    if (ins != null) insIn++;
    const tilt = s.tilt != null ? `${plain(Number(s.tilt))}°` : '';
    const inso = ins != null ? fixed(ins) : PENDING;
    if (!s.entry) {
      return [String(i + 1), s.label, plain(dc), plain(ac), PENDING, tilt, PENDING, PENDING, inso, PENDING, PENDING, '', ''];
    }
    const gen = Number(s.entry.generation_kwh) || 0;
    total += gen;
    sitesIn++;
    const k = siteDay(gen, dc, ac, ins);
    const windows = s.entry.had_failure ? s.entry.windows ?? [] : [];
    return [
      String(i + 1), s.label, plain(dc), plain(ac), fixed(gen), tilt, fixed(k.sy),
      k.pr == null ? PENDING : fixed(k.pr), inso, fixed(k.dcCuf), fixed(k.acCuf),
      windowsText(windows, ' – '), dayRemarks({ ...s.entry, windows }),
    ];
  });

  const title = 'Daily Solar Generation Report (All Sites)';
  return {
    text: `${title} · ${longDate(date)}, ${weekday(date)}`,
    key: reportKey(date),
    card: {
      type: 'table',
      title,
      subtitle: `${longDate(date)} · ${weekday(date)}`,
      summary: [
        { label: 'Total', value: `${inr(total)} kWh` },
        { label: 'Sites in', value: `${sitesIn} of ${sites.length}` },
        { label: 'Insolation', value: `${insIn} of ${sites.length}` },
      ],
      columns: [
        { header: 'S.No', align: 'center' }, { header: 'Site name' }, { header: 'DC (kWp)', align: 'right' },
        { header: 'AC (kW)', align: 'right' }, { header: 'Actual gen. (kWh)', align: 'right' }, { header: 'Tilt', align: 'center' },
        { header: 'S.Y (units/kWp)', align: 'right' }, { header: 'PR (%)', align: 'right' }, { header: 'Inso.', align: 'right' },
        { header: 'DC CUF (%)', align: 'right' }, { header: 'AC CUF (%)', align: 'right' },
        { header: 'Grid outage (time)', align: 'center' }, { header: 'Remarks' },
      ],
      rows,
      tones: { [PENDING]: 'warn' },
      footer: `From Diwakar Suite${updatedAt ? ` · updated ${updatedAt}` : ''} · Insolation from #Insolation`,
    },
  };
}

/** Posts (or updates) the report card. Throws with Connect's answer when it is refused. */
export async function postReport(report: ReturnType<typeof buildReport>, url: string, secret: string, fetchFn: typeof fetch = fetch) {
  const res = await fetchFn(url, {
    method: 'POST',
    headers: { Authorization: `Bearer ${secret}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(report),
  });
  if (!res.ok) throw new Error(`Connect answered ${res.status}: ${(await res.text()).slice(0, 300)}`);
}
