export function fmtPrice(p: unknown): string {
  const n = Number(p);
  if (!Number.isFinite(n) || n <= 0) return '–';
  if (n < 1e-10) return '$' + n.toPrecision(4); // e.g. $1.234e-12 — fixed decimals would round to zero
  if (n >= 1e9) return '$' + n.toPrecision(4);
  const dec = n >= 1 ? 4 : Math.min(14, Math.ceil(-Math.log10(n)) + 3);
  return '$' + n.toFixed(dec);
}

const compact = new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 2 });
export function fmtUsd(n: unknown): string {
  if (n == null || n === '') return '–';
  const x = Number(n);
  if (!Number.isFinite(x)) return '–';
  return (x < 0 ? '-$' : '$') + compact.format(Math.abs(x));
}

/** pct is already in percent units (e.g. 12.3 → "+12.3%") */
export function fmtPct(pct: number | null | undefined, digits = 1): string {
  if (pct == null || !Number.isFinite(pct)) return '–';
  return `${pct >= 0 ? '+' : ''}${pct.toFixed(digits)}%`;
}

export function ageText(h: number): string {
  if (!Number.isFinite(h)) return '–';
  if (h < 1) return Math.round(h * 60) + ' นาที';
  if (h < 48) return h.toFixed(1) + ' ชม.';
  return Math.floor(h / 24) + ' วัน';
}

/** HTML-escape. The UI builds DOM with textContent, but anything that must go
 *  through innerHTML (or a notification body rendered as HTML) uses this. */
export function esc(s: unknown): string {
  return String(s ?? '').replace(
    /[&<>"']/g,
    (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]!,
  );
}

/** Only allow http(s) URLs coming from APIs into href/src. */
export function safeUrl(u: unknown): string | null {
  if (typeof u !== 'string') return null;
  try {
    const url = new URL(u);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.href : null;
  } catch {
    return null;
  }
}

/**
 * Price for the card and the alerts, 3 significant digits, no "$" — as in the v0.3 spec examples
 * (0.000731, 0.000366). Halves round up (0.0003655 → 0.000366) despite binary floats.
 */
export function fmtNum(p: unknown): string {
  const n = Number(p);
  if (!Number.isFinite(n) || n <= 0) return '–';
  const x = n * (1 + 1e-12);
  if (n < 1e-10 || n >= 1e9) return x.toPrecision(3);
  if (n >= 100) return x.toFixed(0);
  if (n >= 1) return x.toPrecision(3);
  return x.toFixed(Math.ceil(-Math.log10(n)) + 2);
}

/** Signed percent from a fraction with a real minus sign (U+2212): 0.051 → "+5.1%", −0.034 → "−3.4%". */
export function fmtSignedPct(frac: number | null | undefined, digits = 1): string {
  if (frac == null || !Number.isFinite(frac)) return '–';
  const v = +(frac * 100).toFixed(digits);
  if (v === 0) return `${(0).toFixed(digits)}%`;
  return `${v > 0 ? '+' : '−'}${Math.abs(v).toFixed(digits)}%`;
}

/** Whole-number signed percent for compact lists: 0.12 → "+12%". */
export function fmtSignedPct0(frac: number): string {
  return fmtSignedPct(frac, Math.abs(frac) < 0.1 ? 1 : 0);
}

/** "12s" / "4m" / "2.1h" */
export function ageShort(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.round(s / 60)}m`;
  return `${+(s / 3600).toFixed(1)}h`;
}

/** how the card, the popup and the alerts show values (v0.3: market cap by default) */
export type DisplayUnit = 'mcap' | 'price';

/** token supply = market cap (or FDV) ÷ USD price; null when Dexscreener lacks either */
export function supplyOf(pair: { marketCap?: number; fdv?: number; priceUsd?: string | number } | null | undefined): number | null {
  const px = Number(pair?.priceUsd);
  const mc = Number(pair?.marketCap) > 0 ? Number(pair?.marketCap) : Number(pair?.fdv);
  return px > 0 && mc > 0 && Number.isFinite(mc / px) ? mc / px : null;
}

/**
 * A price shown in the chosen unit: 'mcap' → market cap at that price ($1.24M), 'price' → fmtNum.
 * Values are kept as USD prices; without a supply the price is shown as before.
 */
export function fmtValue(price: number | null | undefined, supply: number | null | undefined, unit: DisplayUnit): string {
  const p = Number(price);
  if (unit === 'mcap' && supply != null && supply > 0 && p > 0) return fmtUsd(p * supply);
  return fmtNum(p);
}

/** the value to put in an input box: 1.24M for market cap (no "$"), the price otherwise */
export function inputValue(price: number, supply: number | null | undefined, unit: DisplayUnit): string {
  if (unit === 'mcap' && supply != null && supply > 0 && price > 0) return fmtUsd(price * supply).replace(/^\$/, '');
  return price > 0 ? String(+price.toPrecision(6)) : '';
}

/** "1.24M", "$850K", "2.1b", "1,240,000" → number; NaN when it isn't one */
export function parseCompact(text: string): number {
  const m = text.trim().replace(/[$,\s]/g, '').match(/^(\d*\.?\d+(?:e-?\d+)?)([kmb])?$/i);
  if (!m) return NaN;
  const mult = { k: 1e3, m: 1e6, b: 1e9 }[(m[2] ?? '').toLowerCase() as 'k' | 'm' | 'b'] ?? 1;
  return Number(m[1]) * mult;
}
