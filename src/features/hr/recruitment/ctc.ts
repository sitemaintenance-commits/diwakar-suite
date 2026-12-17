// Candidates write their CTC as they like: "4 LPA", "4.5 lakh", "₹25,000",
// "35k per month", "3,60,000 p.a.", "4.5". These turn it into rupees a year,
// for sorting; null when it cannot be read (sorted last).

/** Rupees per year, or null. A range ("4-5 LPA") counts by its lower end. */
export function ctcPerYear(text: string | null | undefined): number | null {
  if (!text) return null;
  const t = text.toLowerCase().replace(/,/g, '').replace(/\s+/g, ' ');
  if (/negotiable|as per|company norms|^\s*(n\/?a|nil|-+)\s*$/.test(t) && !/\d/.test(t)) return null;
  const m = t.match(/(\d+(?:\.\d+)?)\s*(lpa|lakhs?|lacs?|lac|l\b|cr(?:ore)?s?\b|k\b|thousand)?/);
  if (!m) return null;
  const num = Number(m[1]);
  const unit = m[2] ?? '';
  const monthly = /(per\s*month|\/\s*month|\bp\.?\s*m\b|\bpm\b|monthly|\/\s*m\b|per mon|in[-\s]?hand)/.test(t)
    && !/(lpa|p\.?\s*a\b|per\s*annum|annum|yearly|per\s*year|\/\s*year)/.test(t);
  let n = /^(lpa|lakhs?|lacs?|lac|l)$/.test(unit) ? num * 100_000
    : /^cr/.test(unit) ? num * 10_000_000
    : unit === 'k' || unit === 'thousand' ? num * 1_000
    : !monthly && num < 100 ? num * 100_000             // "4.5" on its own: lakhs a year
    : num;
  // A month's pay: said so, or too small to be a year's ("25000", "35k").
  if (monthly || n < 100_000) n *= 12;
  return n > 0 && n < 1e9 ? Math.round(n) : null;
}
