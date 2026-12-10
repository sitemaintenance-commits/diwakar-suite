// The daily generation maths, as the technicians' Google Sheet script did it
// (calculateValues / createDailyGenerationReport), with the fixed values
// taken from the Suite's site master instead of sheet positions.

export const NEED_CHECK_BELOW = 0.85;

export interface InverterReading { label: string; kw: number; kwh: number }
export interface InverterResult extends InverterReading { perKw: number; pct: number; remark: 'OK' | 'Need to Check' }

/**
 * Per inverter: generation per kW = kWh ÷ capacity (0 if either is 0);
 * best = the highest per kW at the site that day; generation % =
 * min(per kW ÷ best, 1); "Need to Check" below 85 %. Site total = sum.
 */
export function inverterResults(readings: InverterReading[]) {
  const perKw = readings.map((r) => (r.kw > 0 && r.kwh > 0 ? r.kwh / r.kw : 0));
  const best = Math.max(0, ...perKw);
  const rows: InverterResult[] = readings.map((r, i) => {
    const pct = best > 0 ? Math.min(perKw[i] / best, 1) : 0;
    return { ...r, perKw: perKw[i], pct, remark: pct < NEED_CHECK_BELOW ? 'Need to Check' : 'OK' };
  });
  return {
    rows,
    best,
    total: readings.reduce((s, r) => s + (r.kwh > 0 ? r.kwh : 0), 0),
    needCheck: rows.filter((r) => r.remark === 'Need to Check').length,
  };
}

/**
 * Per site per day: S.Y = gen ÷ DC kWp; PR = S.Y ÷ insolation × 100 (null
 * without insolation); DC CUF = gen ÷ (DC × 24) × 100; AC CUF = gen ÷ (AC × 24) × 100.
 */
export function siteDay(genKwh: number, dcKwp: number, acKw: number, insolation: number | null | undefined) {
  const sy = dcKwp > 0 ? genKwh / dcKwp : 0;
  return {
    sy,
    pr: insolation != null && insolation > 0 && dcKwp > 0 ? (sy / insolation) * 100 : null,
    dcCuf: dcKwp > 0 ? (genKwh / (dcKwp * 24)) * 100 : 0,
    acCuf: acKw > 0 ? (genKwh / (acKw * 24)) * 100 : 0,
  };
}

// ------------------------------------------------------------- outages
export interface Window { kind?: string | null; from: string; to: string }

export const TIME = /^([01]?\d|2[0-3]):[0-5]\d$/;
const mins = (t: string) => Number(t.split(':')[0]) * 60 + Number(t.split(':')[1]);
const hhmm = (t: string) => t.padStart(5, '0');

export function windowMinutes(ws: Window[]) {
  return ws.reduce((s, w) => (TIME.test(w.from) && TIME.test(w.to) ? s + Math.max(mins(w.to) - mins(w.from), 0) : s), 0);
}

/** "14:07–14:25, 15:10–15:20" (separator as given). */
export function windowsText(ws: Window[], sep = '–') {
  return ws.filter((w) => TIME.test(w.from) && TIME.test(w.to)).map((w) => `${hhmm(w.from)}${sep}${hhmm(w.to)}`).join(', ');
}

// ------------------------------------------------------------- weather
/** What the Connect form offers. */
export const CONNECT_WEATHER = ['Clear', 'Lightly Cloudy', 'Partly Cloudy', 'Cloudy', 'Rainy'];
/** Stored in the Suite's own words where they mean the same. */
const TO_SUITE: Record<string, string> = { Clear: 'Clear Weather', Cloudy: 'Fully Cloudy' };
const FROM_SUITE: Record<string, string> = { 'Clear Weather': 'Clear', 'Fully Cloudy': 'Cloudy', 'Light Rain': 'Rainy', 'Heavy Rain': 'Rainy' };
export const weatherToSuite = (w: string) => TO_SUITE[w] ?? w;
export const weatherFromSuite = (w: string | null | undefined) => {
  if (!w) return undefined;
  const v = FROM_SUITE[w] ?? w;
  return CONNECT_WEATHER.includes(v) ? v : undefined;
};
/** "Clear Weather", "Partly Cloudy Weather". */
export const weatherPhrase = (w: string) => (/weather$/i.test(w) ? w : `${w} Weather`);

/** "OK, Partly Cloudy Weather, Grid Failure = 18 M (Due to 33 kV supply outage from GSS side)". */
export function dayRemarks(e: { weather?: string | null; had_failure?: boolean | null; failure_side?: string | null; failure_reason?: string | null; windows?: Window[] | null }) {
  const parts = ['OK'];
  if (e.weather) parts.push(weatherPhrase(e.weather));
  if (e.had_failure) {
    const m = windowMinutes(e.windows ?? []);
    const what = e.failure_side === 'plant' ? 'Plant Trip' : 'Grid Failure';
    parts.push(`${what} = ${m} M${e.failure_reason ? ` (${e.failure_reason})` : ''}`);
  }
  return parts.join(', ');
}

// ---------------------------------------------------------- formatting
const inFmt = (d: number) => new Intl.NumberFormat('en-IN', { minimumFractionDigits: d, maximumFractionDigits: d });
/** Indian grouping: 1,40,512. */
export const inr = (n: number, decimals = 0) => inFmt(decimals).format(n);
/** Up to two decimals, Indian grouping, no trailing zeros: 1,301 or 1,301.5. */
export const kwh = (n: number) => new Intl.NumberFormat('en-IN', { maximumFractionDigits: 2 }).format(n);
export const fixed = (n: number, d = 2) => n.toFixed(d);
/** 2903 or 2903.5 (no grouping, the sheet's style for capacities). */
export const plain = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(2));
export const pct1 = (x: number) => `${(x * 100).toFixed(1)}%`;

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const MONTHS_LONG = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const parts = (iso: string) => iso.split('-').map(Number) as [number, number, number];
/** "09 Dec 2026". */
export const shortDate = (iso: string) => { const [y, m, d] = parts(iso); return `${String(d).padStart(2, '0')} ${MONTHS[m - 1]} ${y}`; };
/** "09 Dec". */
export const dayMonth = (iso: string) => shortDate(iso).slice(0, 6);
/** "09 December 2026". */
export const longDate = (iso: string) => { const [y, m, d] = parts(iso); return `${String(d).padStart(2, '0')} ${MONTHS_LONG[m - 1]} ${y}`; };
export const weekday = (iso: string) => { const [y, m, d] = parts(iso); return DAYS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()]; };

/** Today's date in India, "YYYY-MM-DD". */
export const todayIST = (now = new Date()) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(now);
export const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
export const isIsoDate = (v: unknown): v is string => typeof v === 'string' && ISO_DATE.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`));
