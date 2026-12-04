// Signal arrows on the chart (v0.3 spec §6) and the rules that keep them in place:
//  1. closed bars only
//  2. tied to the bar's open time, taken from the chart's own bars (no guessed time offset)
//  3. no simulation that carries a position: a day's entry depends only on that day and the 3 days before
//  4. recomputed from the chart's current 15m bars on every draw (v0.7.5, owner 4 Dec): the old permanent cache kept
//     marks computed once from other data (GeckoTerminal before the chart loaded, older rules) forever. No chart bars
//     → no marks; never from GeckoTerminal bars.
//  5. drawn as a diff (src/page/agent.ts): nothing is cleared and redrawn on an update
// Sale marks, three kinds (owner, 4 Dec, v0.7.4):
//  1. not held: RSI ≥ 80 bars with trades, muted, behind the Sell switch
//  2. held: the bars the held trade's exit rules said "Sell 10%" (exitEvents, the same as the card and Telegram), wait
//     color, always shown
//  3. the owner's presses (pressArrows in model.ts, --text since v0.7.5), always shown
//  On a held pair kind 1 stops at the entry bar.
// Ratios (−13% / −9%) and RSI do not depend on the unit, so the chart's own values (price or market
// cap) are used as they are, and the arrow prices are already in the chart's unit.

import { aggregate, resolutionSec } from '../core/chartData';
import { sanitizeCandles } from '../core/candles';
import { exitEvents, RSI_WARMUP_BARS, rsiSellBars, type HeldTrade } from '../core/exits';
import { rsiArr } from '../core/indicators';
import { ENTRY, STRATEGY_TF_SEC } from '../core/settings';
import { daySignals } from '../core/strategy';
import type { Candle } from '../core/types';
import type { ShapeSpec } from '../shared/pageProtocol';
import { TOKENS } from './tokens';

export type ArrowKind = 'e' | 's';
/** signal marks of the current bars: bar open time (unix s) → price in the chart unit */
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
export const emptyCache = (): ArrowCache => ({ e: {}, s: {} });

export function normalizeToggles(x: unknown): ArrowToggles {
  const r = (x && typeof x === 'object' ? x : {}) as Partial<ArrowToggles>;
  return { entry: r.entry === true, sell: r.sell === true, closed: r.closed === true };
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

/** the held trade's rule sales: bar open time → bar high (chart unit), and the entry bar (kind 1 stops there) */
export interface HeldMarks {
  from: number;
  sales: Record<string, number>;
}

/**
 * Kind 2: the "Sell 10%" bars of a held trade — `exitEvents` on the same 15m series as the arrows (RSI ≥ 80, trades,
 * close above entry, after the entry press, before a Stop Hit / Sell All, none once /9 or /10 is sold). `t` is in the
 * chart's unit (entry and sale prices × the chart factor); RSI and the bar times do not depend on the unit.
 */
export function heldMarks(raw: readonly Candle[], t: HeldTrade, stopFrac: number): HeldMarks {
  const { candles: cs } = sanitizeCandles(raw, STRATEGY_TF_SEC, Math.max(2000, raw.length * 2));
  const sales: Record<string, number> = {};
  const from = barAt(cs.map((x) => x.t), t.entryT) ?? t.entryT;
  if (cs.length < 2) return { from, sales };
  const rsi = rsiArr(cs.map((x) => x.c), 14);
  for (const ev of exitEvents(cs, rsi, t, stopFrac, RSI_WARMUP_BARS)) {
    const bar = ev.kind === 'sell1' ? cs.find((x) => x.t === ev.t) : undefined;
    if (bar) sales[String(ev.t)] = bar.h;
  }
  return { from, sales };
}

/** a held trade's prices in the chart unit (× the chart factor); times stay as they are */
export const scaleHeld = (t: HeldTrade, f: number): HeldTrade => ({
  ...t,
  entry: t.entry * f,
  ...(t.soldPx ? { soldPx: t.soldPx.map((p) => p * f) } : {}),
  ...(t.firstSalePx != null ? { firstSalePx: t.firstSalePx * f } : {}),
});

/**
 * Shapes for the switched-on arrows and the held trade's rule sales, limited to the bar range the chart has loaded
 * (keys are stable: `e:<time>` / `s:<time>` / `r:<time>`). Nothing at all on a chart coarser than 15m.
 */
export function arrowShapes(marks: ArrowCache, toggles: ArrowToggles, range: { from: number; to: number } | null, held: HeldMarks | null = null): ShapeSpec[] {
  if (!range) return [];
  const out: ShapeSpec[] = [];
  const inRange = (t: number) => t >= range.from && t <= range.to;
  if (toggles.entry) {
    for (const [k, px] of Object.entries(marks.e)) {
      const t = Number(k);
      if (inRange(t)) out.push({ key: `e:${k}`, shape: 'arrow_up', time: t, price: px, overrides: { arrowColor: TOKENS.up, color: TOKENS.up, showLabel: false } });
    }
  }
  if (toggles.sell) {
    for (const [k, px] of Object.entries(marks.s)) {
      const t = Number(k);
      // held pair: from the entry bar on only the trade's own marks (kinds 2 and 3)
      if (inRange(t) && !(held && t >= held.from)) out.push({ key: `s:${k}`, shape: 'arrow_down', time: t, price: px, overrides: { arrowColor: TOKENS.muted, color: TOKENS.muted, showLabel: false } });
    }
  }
  for (const [k, px] of Object.entries(held?.sales ?? {})) {
    const t = Number(k);
    if (inRange(t)) out.push({ key: `r:${k}`, shape: 'arrow_down', time: t, price: px, overrides: { arrowColor: TOKENS.wait, color: TOKENS.wait, showLabel: false } });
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

/**
 * Every mark to draw, from the chart's own bars of this draw only (v0.7.5): signal marks behind their switches and the
 * held trade's rule sales (`held.trade` in the chart unit). No bars or a chart coarser than 15m → nothing.
 */
export function chartMarks(
  payload: { resolution: string; bars: readonly number[][] } | null,
  toggles: ArrowToggles,
  held: { trade: HeldTrade; stopFrac: number } | null = null,
): ShapeSpec[] {
  const cs = payload ? chart15m(payload.resolution, payload.bars) : null;
  if (!cs || cs.length < 2) return [];
  const own = held ? heldMarks(cs, held.trade, held.stopFrac) : null;
  return arrowShapes(computeArrows(cs), toggles, { from: cs[0].t, to: cs[cs.length - 2].t }, own);
}
