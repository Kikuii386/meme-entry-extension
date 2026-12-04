// Indicator series. Each returns an array aligned with the input; entries before
// the indicator is defined are null.

export type Series = (number | null)[];

export const mean = (a: number[]): number => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0);

/** EMA seeded with the SMA of the first p values. */
export function emaArr(src: number[], p: number): Series {
  const out: Series = new Array(src.length).fill(null);
  if (src.length < p) return out;
  let prev = mean(src.slice(0, p));
  out[p - 1] = prev;
  const k = 2 / (p + 1);
  for (let i = p; i < src.length; i++) {
    prev = src[i] * k + prev * (1 - k);
    out[i] = prev;
  }
  return out;
}

/** Wilder RSI on every value given. The rules read rsiTraded (RSI like the chart), never this directly. */
export function rsiArr(c: number[], p = 14): Series {
  const out: Series = new Array(c.length).fill(null);
  if (c.length <= p) return out;
  let g = 0;
  let l = 0;
  for (let i = 1; i <= p; i++) {
    const d = c[i] - c[i - 1];
    if (d > 0) g += d;
    else l -= d;
  }
  g /= p;
  l /= p;
  out[p] = l === 0 ? 100 : 100 - 100 / (1 + g / l);
  for (let i = p + 1; i < c.length; i++) {
    const d = c[i] - c[i - 1];
    g = (g * (p - 1) + Math.max(d, 0)) / p;
    l = (l * (p - 1) + Math.max(-d, 0)) / p;
    out[i] = l === 0 ? 100 : 100 - 100 / (1 + g / l);
  }
  return out;
}

/**
 * RSI(14) like the chart (owner, 4 Dec, v0.8.0) — the only RSI the rules read (sale rule, live and backtest, card,
 * Telegram, chart marks). Wilder RSI on the bars with trades only (v > 0), the bars the TradingView chart shows,
 * mapped back to their bar times. A filled bar (v = 0, a 15m slot without trades added by sanitizeCandles /
 * liveSeries) carries the RSI of the last traded bar before it; it is never a sale bar (isSellBar needs v > 0).
 * Warm-up = p traded bars: the first RSI is on the (p + 1)th traded bar.
 * Example: 131 traded bars, 12 empty slots, then a bar closing +3: chart RSI 77.05; on the filled series 81.05.
 */
export function rsiTraded(cs: readonly { c: number; v: number }[], p = 14): Series {
  const idx: number[] = [];
  cs.forEach((x, i) => {
    if (x.v > 0) idx.push(i);
  });
  const sub = rsiArr(idx.map((i) => cs[i].c), p);
  const out: Series = new Array(cs.length).fill(null);
  let k = 0;
  let last: number | null = null;
  for (let i = 0; i < cs.length; i++) {
    if (k < idx.length && idx[k] === i) last = sub[k++];
    out[i] = last;
  }
  return out;
}

/** Wilder ATR, seeded with the mean true range of the first p bars. */
export function atrArr(h: number[], l: number[], c: number[], p = 14): Series {
  const n = c.length;
  const out: Series = new Array(n).fill(null);
  if (n < p) return out;
  const tr = c.map((_, i) =>
    i === 0 ? h[0] - l[0] : Math.max(h[i] - l[i], Math.abs(h[i] - c[i - 1]), Math.abs(l[i] - c[i - 1])),
  );
  let prev = mean(tr.slice(0, p));
  out[p - 1] = prev;
  for (let i = p; i < n; i++) {
    prev = (prev * (p - 1) + tr[i]) / p;
    out[i] = prev;
  }
  return out;
}

/** VWAP accumulated from the first loaded bar (typical price). */
export function vwapArr(h: number[], l: number[], c: number[], v: number[]): number[] {
  let pv = 0;
  let vv = 0;
  return c.map((x, i) => {
    const tp = (h[i] + l[i] + x) / 3;
    pv += tp * v[i];
    vv += v[i];
    return vv > 0 ? pv / vv : tp;
  });
}
