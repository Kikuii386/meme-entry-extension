// Signal arrows on the chart (v0.3 spec §6) and the rules that keep them in place:
//  1. closed bars only
//  2. tied to the bar's open time, taken from the chart's own bars (no guessed time offset)
//  3. no simulation that carries a position: a day's entry depends only on that day and the 3 days before
//  4. arrows already produced are cached per pair + chart unit + bar time + kind and never recomputed;
//     more bars only add new arrows
//  5. drawn as a diff (src/page/agent.ts): nothing is cleared and redrawn on an update
// Ratios (−13% / −9%) and RSI do not depend on the unit, so the chart's own values (price or market
// cap) are used as they are, and the arrow prices are already in the chart's unit.

import { aggregate, resolutionSec } from '../core/chartData';
import { sanitizeCandles } from '../core/candles';
import { RSI_WARMUP_BARS, rsiSellBars } from '../core/exits';
import { rsiArr } from '../core/indicators';
import { ENTRY, STRATEGY_TF_SEC } from '../core/settings';
import { daySignals } from '../core/strategy';
import type { Candle } from '../core/types';
import type { ShapeSpec } from '../shared/pageProtocol';
import { TOKENS } from './tokens';

export type ArrowKind = 'e' | 's';
/** bar open time (unix s) → price in the chart unit */
export interface ArrowCache {
  e: Record<string, number>;
  s: Record<string, number>;
}
export interface ArrowToggles {
  /** Entry signals */
  entry: boolean;
  /** Sell signals */
  sell: boolean;
  /** the user's closed trades */
  closed: boolean;
}
/** all off by default (v0.3 spec §6) */
export const DEFAULT_TOGGLES: ArrowToggles = { entry: false, sell: false, closed: false };
export const TOGGLES_KEY = 'arrowToggles';
/** cached arrows older than this are dropped (v0.3 spec §8) */
export const ARROW_CACHE_DAYS = 30;

export const cacheKey = (pair: string, unit: string) => `arrows:${pair.toLowerCase()}:${unit}`;
export const emptyCache = (): ArrowCache => ({ e: {}, s: {} });

export function normalizeToggles(x: unknown): ArrowToggles {
  const r = (x && typeof x === 'object' ? x : {}) as Partial<ArrowToggles>;
  return { entry: r.entry === true, sell: r.sell === true, closed: r.closed === true };
}

export function normalizeCache(x: unknown): ArrowCache {
  const r = (x && typeof x === 'object' ? x : {}) as Partial<ArrowCache>;
  const clean = (m: unknown) => {
    const out: Record<string, number> = {};
    if (m && typeof m === 'object') for (const [k, v] of Object.entries(m)) if (/^\d+$/.test(k) && typeof v === 'number' && Number.isFinite(v) && v > 0) out[k] = v;
    return out;
  };
  return { e: clean(r.e), s: clean(r.s) };
}

/** The chart's bars as 15m candles in the chart unit, or null when the chart is coarser than 15m (no signal arrows then). */
export function chart15m(resolution: string, bars: readonly number[][]): Candle[] | null {
  const sec = resolutionSec(resolution);
  if (!sec || sec > STRATEGY_TF_SEC || STRATEGY_TF_SEC % sec !== 0) return null;
  const raw: Candle[] = [];
  for (const [t, o, h, l, c, v] of bars) if ([t, o, h, l, c].every((x) => Number.isFinite(x) && x > 0)) raw.push({ t, o, h, l, c, v: Number.isFinite(v) ? v : 0 });
  raw.sort((a, b) => a.t - b.t);
  return aggregate(raw, sec, STRATEGY_TF_SEC);
}

/**
 * Arrows the current bars give: day signals (Drop 15m) at the bar low, RSI ≥ 80 bars at the bar high. Closed
 * bars only. Missing bars are filled first (no trades, like the background does), so RSI and the thin-pool
 * rule see the same series; a bar without trades or in a thin stretch gets no arrow (v0.4.6).
 */
export function computeArrows(raw: readonly Candle[]): ArrowCache {
  const out = emptyCache();
  const { candles: cs } = sanitizeCandles(raw, STRATEGY_TF_SEC, Math.max(2000, raw.length * 2));
  const lastClosed = cs.length - 2;
  if (lastClosed < 0) return out;
  const t = cs.map((x) => x.t), c = cs.map((x) => x.c), v = cs.map((x) => x.v);
  for (const i of daySignals(t, c, lastClosed, ENTRY, v)) out.e[String(t[i])] = cs[i].l;
  for (const i of rsiSellBars(rsiArr(c, 14), lastClosed, RSI_WARMUP_BARS, v)) out.s[String(t[i])] = cs[i].h;
  return out;
}

/** Rule 4: cached arrows stay exactly as they are; only bar times not seen yet are added. Old ones are pruned. */
export function mergeArrows(cache: ArrowCache, fresh: ArrowCache, nowSec: number): ArrowCache {
  const cutoff = nowSec - ARROW_CACHE_DAYS * 86400;
  const out = emptyCache();
  for (const kind of ['e', 's'] as const) {
    for (const [k, v] of Object.entries(cache[kind])) if (Number(k) >= cutoff) out[kind][k] = v;
    for (const [k, v] of Object.entries(fresh[kind])) if (Number(k) >= cutoff && !(k in out[kind])) out[kind][k] = v;
  }
  return out;
}

export const sameCache = (a: ArrowCache, b: ArrowCache) =>
  (['e', 's'] as const).every((k) => Object.keys(a[k]).length === Object.keys(b[k]).length && Object.entries(a[k]).every(([t, v]) => b[k][t] === v));

/**
 * Shapes for the switched-on arrows, limited to the bar range the chart has loaded (keys are stable:
 * `e:<time>` / `s:<time>`). Nothing at all on a chart coarser than 15m.
 */
export function arrowShapes(cache: ArrowCache, toggles: ArrowToggles, range: { from: number; to: number } | null): ShapeSpec[] {
  if (!range) return [];
  const out: ShapeSpec[] = [];
  const inRange = (t: number) => t >= range.from && t <= range.to;
  if (toggles.entry) {
    for (const [k, px] of Object.entries(cache.e)) {
      const t = Number(k);
      if (inRange(t)) out.push({ key: `e:${k}`, shape: 'arrow_up', time: t, price: px, overrides: { arrowColor: TOKENS.up, color: TOKENS.up, showLabel: false } });
    }
  }
  if (toggles.sell) {
    for (const [k, px] of Object.entries(cache.s)) {
      const t = Number(k);
      if (inRange(t)) out.push({ key: `s:${k}`, shape: 'arrow_down', time: t, price: px, overrides: { arrowColor: TOKENS.wait, color: TOKENS.wait, showLabel: false } });
    }
  }
  return out.sort((a, b) => a.time - b.time || a.key.localeCompare(b.key));
}

/** Open time of the chart bar that contains `tSec` (the chart's own bars; never a guessed offset). */
export function barAt(times: readonly number[], tSec: number): number | null {
  if (!times.length || tSec < times[0]) return null;
  let lo = 0, hi = times.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (times[mid] <= tSec) lo = mid;
    else hi = mid - 1;
  }
  return times[lo];
}
