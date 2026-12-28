// Candles read from the Dexscreener chart itself (TradingView exportData), checked before use.
//
// The page is not trusted: the payload is validated, its unit is worked out against the API price
// (Dexscreener charts default to Market Cap, and can show USD or the quote token), and anything that
// does not fit is refused with the reason (ChartIssue): the card says it, the backtest asks GeckoTerminal.
// Safety checks never use chart data.

import { MIN_BARS } from './strategy';
import { TFS } from './chains';
import type { Candle, DexPair, TfKey } from './types';
import { arr, bool, num, obj, opt, parse, str, tuple, type Schema } from './validate';

/** what the page script sends */
export interface ChartPayload {
  /** TradingView resolution ("15", "60", "1D"…) */
  resolution: string;
  /** [t (unix s), o, h, l, c, v] in the chart's unit */
  bars: number[][];
  /** ms epoch when the page read the chart */
  at: number;
  description?: string;
  /** the chart shows no Volume: `v` is 0 in every bar and means nothing */
  noVolume?: boolean;
}

export const chartPayloadSchema: Schema<ChartPayload> = obj({
  resolution: str,
  bars: arr(tuple(num, 6)),
  at: num,
  description: opt(str),
  noVolume: opt(bool),
});

export const MAX_CHART_BARS = 5000;
/** fewer bars than this (after aggregation) cannot be judged */
export const MIN_CHART_BARS = MIN_BARS;

export function parseChartPayload(x: unknown): ChartPayload {
  const p = parse('chart', chartPayloadSchema, x);
  if (p.bars.length > MAX_CHART_BARS) p.bars = p.bars.slice(-MAX_CHART_BARS);
  return p;
}

/** TradingView resolution string → seconds ("15" = 15 min, "60", "240", "1D", "1S"…). null if unknown. */
export function resolutionSec(res: string): number | null {
  const m = /^(\d*)([SDWM]?)$/i.exec(res.trim());
  if (!m || (m[1] === '' && m[2] === '')) return null;
  const n = m[1] === '' ? 1 : Number(m[1]);
  if (!(n > 0)) return null;
  const unit = m[2].toUpperCase();
  const mult = unit === 'S' ? 1 : unit === 'D' ? 86400 : unit === 'W' ? 604800 : unit === 'M' ? 2592000 : 60;
  return n * mult;
}

/** 3600 → "1h", 86400 → "1D", 900 → "15m" (for "Chart TF 1h") */
export function tfLabel(sec: number): string {
  if (sec % 86400 === 0) return `${sec / 86400}D`;
  if (sec % 3600 === 0) return `${sec / 3600}h`;
  if (sec % 60 === 0) return `${sec / 60}m`;
  return `${sec}s`;
}

/** as the chart's own toolbar says it: "D", "W", "1h", "5m" */
export function chartTf(res: string): string {
  const sec = resolutionSec(res);
  if (!sec) return res || '?';
  return sec === 86400 ? 'D' : sec === 604800 ? 'W' : sec === 2592000 ? 'M' : tfLabel(sec);
}

/** why the card has no candles of its own (v0.8.7), as the card says it */
export interface ChartIssue {
  kind: 'tf' | 'volume' | 'bars' | 'unit' | 'not-loaded' | 'dex';
  text: string;
  /** the button that helps, if any */
  act?: 'switch15' | 'retry';
}
export const NOT_LOADED: ChartIssue = { kind: 'not-loaded', text: 'Chart not loaded', act: 'retry' };
export const DEX_SILENT: ChartIssue = { kind: 'dex', text: 'Dexscreener not answering', act: 'retry' };

export function tfFromResolution(res: string): TfKey | null {
  const sec = resolutionSec(res);
  return (Object.keys(TFS) as TfKey[]).find((k) => TFS[k].sec === sec) ?? null;
}

export type ChartUnit = 'price-usd' | 'price-native' | 'mcap-usd' | 'mcap-native';
/** chart value = USD price × factor */
export interface ChartScale {
  unit: ChartUnit;
  factor: number;
}

/** the chart may be off from the API price by this much (API data is up to 30 s old) */
export const UNIT_TOLERANCE = 0.2;

/**
 * Which unit the chart shows, from its last close vs the API price. null when no candidate fits,
 * or two different ones do (then neither the candles nor the drawings can be trusted).
 */
export function detectScale(lastClose: number, pair: Pick<DexPair, 'priceUsd' | 'priceNative' | 'marketCap' | 'fdv'>): ChartScale | null {
  const usd = Number(pair.priceUsd);
  if (!(usd > 0) || !(lastClose > 0) || !Number.isFinite(lastClose)) return null;
  const native = Number(pair.priceNative);
  const toNative = native > 0 ? native / usd : NaN;
  const cands: ChartScale[] = [{ unit: 'price-usd', factor: 1 }];
  if (toNative > 0) cands.push({ unit: 'price-native', factor: toNative });
  for (const mc of [pair.marketCap, pair.fdv]) {
    if (!(Number(mc) > 0)) continue;
    const supply = Number(mc) / usd;
    cands.push({ unit: 'mcap-usd', factor: supply });
    if (toNative > 0) cands.push({ unit: 'mcap-native', factor: supply * toNative });
  }
  const limit = Math.log(1 + UNIT_TOLERANCE);
  const fits = cands
    .map((c) => ({ c, d: Math.abs(Math.log(lastClose / usd / c.factor)) }))
    .filter((x) => x.d <= limit)
    .sort((a, b) => a.d - b.d);
  if (!fits.length) return null;
  const best = fits[0].c;
  // e.g. a USDC pair: USD and native are the same scale — fine; truly different scales both fitting — not
  if (fits.some((x) => Math.abs(Math.log(x.c.factor / best.factor)) > Math.log(1.05))) return null;
  return best;
}

/**
 * The price on the chart right now in USD (v0.8.5), for a Sold / Closed press: the close of the bar that is forming.
 * null = not to be trusted for a press: no bar for now (no trade yet, or a stalled feed), the unit does not fit, or the
 * chart is in SOL / ETH (the rate of the last analysis may be old). `known` = the scale the last analysis found.
 */
export function chartPriceNow(p: ChartPayload, pair: Parameters<typeof detectScale>[1], nowSec: number, known?: ChartScale | null): number | null {
  const res = resolutionSec(p.resolution);
  const last = p.bars[p.bars.length - 1];
  if (!res || !last || last[0] + res <= nowSec) return null;
  const s = detectScale(last[4], pair);
  if (!s || (s.unit !== 'price-usd' && s.unit !== 'mcap-usd')) return null;
  const px = last[4] / (known?.unit === s.unit ? known.factor : s.factor);
  return px > 0 && Number.isFinite(px) ? px : null;
}

/** Merge bars into a coarser timeframe (UTC-aligned buckets). Drops a first bucket that is incomplete. */
export function aggregate(cs: readonly Candle[], fromSec: number, toSec: number): Candle[] {
  if (toSec === fromSec) return cs.slice();
  const out: Candle[] = [];
  const counts: number[] = [];
  for (const c of cs) {
    const t = Math.floor(c.t / toSec) * toSec;
    const last = out[out.length - 1];
    if (last && last.t === t) {
      last.h = Math.max(last.h, c.h);
      last.l = Math.min(last.l, c.l);
      last.c = c.c;
      last.v += c.v;
      counts[counts.length - 1]++;
    } else {
      out.push({ ...c, t });
      counts.push(1);
    }
  }
  if (out.length && counts[0] < toSec / fromSec && cs[0].t > out[0].t) out.shift();
  return out;
}

export type ChartCandles =
  | { candles: Candle[]; scale: ChartScale; fromTf: string }
  | { issue: ChartIssue };

/**
 * Candles for timeframe `tf` in USD price, from the chart payload — or why they can't be used.
 * Uses the chart's bars as they are when its timeframe matches, aggregates finer bars, and refuses
 * coarser or unknown ones.
 */
export function candlesFromChart(p: ChartPayload, pair: Pick<DexPair, 'priceUsd' | 'priceNative' | 'marketCap' | 'fdv'>, tf: TfKey): ChartCandles {
  const resSec = resolutionSec(p.resolution);
  const want = TFS[tf].sec;
  if (!resSec || resSec > want || want % resSec !== 0) return { issue: { kind: 'tf', text: `Chart is on ${chartTf(p.resolution)}`, act: 'switch15' } };
  if (!p.bars.length) return { issue: NOT_LOADED };
  if (p.noVolume) return { issue: { kind: 'volume', text: 'Turn on Volume' } };
  const last = p.bars[p.bars.length - 1];
  const scale = detectScale(last[4], pair);
  if (!scale) return { issue: { kind: 'unit', text: 'Chart unit unknown', act: 'retry' } };
  const raw: Candle[] = p.bars.map(([t, o, h, l, c, v]) => ({
    t, o: o / scale.factor, h: h / scale.factor, l: l / scale.factor, c: c / scale.factor, v,
  }));
  const candles = aggregate(raw, resSec, want);
  // bars without trades are not on the chart but count (they are filled in before anything is computed)
  const n = candles.length ? Math.round((candles[candles.length - 1].t - candles[0].t) / want) + 1 : 0;
  // a finer chart loads 300 of its own bars, which are fewer 15m ones: 15m itself has enough
  if (n < MIN_CHART_BARS) return { issue: { kind: 'bars', text: `Chart has ${n} bars, needs ${MIN_CHART_BARS}`, ...(resSec !== want ? { act: 'switch15' as const } : {}) } };
  return { candles, scale, fromTf: p.resolution };
}
