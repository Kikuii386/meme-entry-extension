import { extendToRead, sanitizeCandles, type CandleQuality } from './candles';
import { atrArr, emaArr, rsiTraded, vwapArr, type Series } from './indicators';
import { ENTRY, STRATEGY_TF_SEC, type EntryParams } from './settings';
import type { Candle } from './types';

// Entry: Drop 15m (v0.3 spec §2). Closed 15m bars only; c[i] = close of bar i.
//   c[i] ≤ c[i − 288] × 0.87   (more than 13% below 3 days ago)
//   c[i] ≤ c[i − 96]  × 0.91   (more than 9% below 24 hours ago)
//   c[i] ≥ c[i − 288] × 0.50   (entry floor: not more than 50% below 3 days ago — owner, 30 Nov;
//                               backtest: 3-day drop > 50% → 44% hit the stop, median trade −29%)
//   fill = open of the next bar
// Example: 3 days ago 1.00, 24h ago 0.95 → Buy below = min(0.87, 0.8645) = 0.8645; a close of 0.80
// is a signal, 0.50 is still a signal (exactly 50% below), 0.4999 is not (too deep → Wait).
// A bar that is too deep does not use up the day: a later bar that is back above the floor and still
// meets 13% / 9% is the day's signal.
// Only a bar with real trades (v > 0; bars filled where the API had none have v = 0) can be the signal bar.
// Thin pool (v0.4.6): more than 25% of the 288 bars ending at the bar had no trades → no entry anywhere
// (card Wait "Thin trading", arrows, alerts, Watching, backtest). Example: 80 of the last 288 bars
// filled (27.8%) → no Entry even when 13% / 9% hold.
// One signal per coin per calendar day in Asia/Bangkok (UTC+7, no DST): the first bar of the day
// that meets the condition. The daily limit applies to alerts, signal arrows and the backtest;
// the card shows Entry whenever the last closed bar meets the condition (owner, 28 Nov).
//
// Early entry warning (owner, 3 Dec, v0.7.0 — two steps, like the exit warnings): the FORMING bar f is judged as if
// it were the signal bar. Buy below at f = min(c[f − 288] × 0.87, c[f − 96] × 0.91); warn when f.low ≤ Buy below,
// f had trades, f.close ≥ c[f − 288] × 0.50 (not too deep), the pool is not thin as of f and the Bangkok day has no
// signal yet. The close of f decides: a signal → the Entry alert as always; none → a silent "No entry".
// Example: 3 days ago 1.00, 24h ago 0.95 → Buy below 0.8645. The 12:00 bar trades down to 0.86 and is at 0.88 now
// → "Entry reached, decides at the 12:15 close". It closes 0.87 → No entry; it closes 0.86 → Entry (fill at the
// 12:15 open).

/** bars needed before the last closed bar can be judged: 288 back + that bar + the forming one */
export const MIN_BARS = ENTRY.bars3d + 2;

export const BKK_OFFSET_SEC = 7 * 3600;
const DAY = 86400;
/** Asia/Bangkok calendar day number of a unix time (seconds) */
export const bkkDay = (t: number) => Math.floor((t + BKK_OFFSET_SEC) / DAY);
/** unix time of 00:00 Asia/Bangkok of that day number */
export const bkkDayStart = (day: number) => day * DAY - BKK_OFFSET_SEC;
/** "HH:MM" in Asia/Bangkok */
export function bkkClock(t: number): string {
  const s = (((t + BKK_OFFSET_SEC) % DAY) + DAY) % DAY;
  const hh = Math.floor(s / 3600), mm = Math.floor((s % 3600) / 60);
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
}

export interface Indicators {
  t: number[];
  o: number[];
  h: number[];
  l: number[];
  c: number[];
  v: number[];
  e9: Series;
  e20: Series;
  vw: number[];
  rsi: Series;
  atr: Series;
}

export function computeIndicators(cs: Candle[]): Indicators {
  const t = cs.map((x) => x.t), o = cs.map((x) => x.o), h = cs.map((x) => x.h);
  const l = cs.map((x) => x.l), c = cs.map((x) => x.c), v = cs.map((x) => x.v);
  return { t, o, h, l, c, v, e9: emaArr(c, 9), e20: emaArr(c, 20), vw: vwapArr(h, l, c, v), rsi: rsiTraded(cs), atr: atrArr(h, l, c, 14) };
}

export interface DropCheck {
  hit: boolean;
  /** c[i] / c[i − 288] − 1 */
  ch3d: number;
  /** c[i] / c[i − 96] − 1 */
  ch24h: number;
  /** min(c[i − 288] × 0.87, c[i − 96] × 0.91) — approximate, moves every bar */
  buyBelow: number;
  /** c[i] < c[i − 288] × 0.50: fell more than 50% in 3 days — no entry */
  tooDeep: boolean;
}

/** thin pool: more than `maxShare` of the last `bars` 15m bars had no trades (v0.4.6) */
export const THIN = { bars: 288, maxShare: 0.25 } as const;
/** Watching "Ready to buy": Waiting coins that must fall at most 5% to reach Buy below (owner, 3 Dec; v0.7.2; no setting) */
export const NEAR_BUY = 0.05;
/** the Wait reason for a thin pool */
export const THIN_TEXT = 'Thin trading';

/** share of bars without trades (v ≤ 0, filled bars included) among the `w` bars ending at bar i */
export function noTradeShare(v: readonly number[], i: number, w: number = THIN.bars): number {
  const a = Math.max(0, i - w + 1);
  if (i < 0 || i >= v.length) return 0;
  let k = 0;
  for (let j = a; j <= i; j++) if (!(v[j] > 0)) k++;
  return k / (i - a + 1);
}
/** more than 25% of the 288 bars ending at bar i had no trades */
export const isThin = (v: readonly number[], i: number) => noTradeShare(v, i) > THIN.maxShare;
/** bar i may be a signal bar (entry or RSI sale): it had real trades and the pool is not thin there */
export const canSignal = (v: readonly number[] | undefined, i: number) => !v || (v[i] > 0 && !isThin(v, i));

/** the Wait reason when the price fell through the entry floor: "3d drop > 50%" */
export const TOO_DEEP_TEXT = `3d drop > ${Math.round((1 - ENTRY.floor3d) * 100)}%`;

/** float noise only: 13.00% below must count as "≤ 13% below" */
const EPS = 1e-12;

/** The Drop condition on bar i; null when bar i has fewer than 288 bars before it. */
export function dropAt(c: readonly number[], i: number, p: EntryParams = ENTRY): DropCheck | null {
  if (i < p.bars3d || i >= c.length) return null;
  const ref3d = c[i - p.bars3d], ref24 = c[i - p.bars24h], x = c[i];
  if (!(ref3d > 0) || !(ref24 > 0) || !(x > 0)) return null;
  const lim3d = ref3d * p.drop3d, lim24 = ref24 * p.drop24h;
  const tooDeep = x < ref3d * p.floor3d * (1 - EPS);
  return {
    hit: x <= lim3d * (1 + EPS) && x <= lim24 * (1 + EPS) && !tooDeep,
    ch3d: x / ref3d - 1,
    ch24h: x / ref24 - 1,
    buyBelow: Math.min(lim3d, lim24),
    tooDeep,
  };
}

/**
 * Signal bars, one per Asia/Bangkok day: the first bar of the day where the Drop condition holds.
 * A day counts only when the data has its 00:00 bar (does not start mid-day) and 288 bars before
 * that bar — otherwise an earlier bar of the same day could have been the signal.
 * `lastIdx` = last bar that may be used (the last closed bar). With volumes `v`, a bar without trades or in a
 * thin stretch is never the signal (it does not use up the day either).
 */
export function daySignals(
  t: readonly number[], c: readonly number[], lastIdx = c.length - 1, p: EntryParams = ENTRY, v?: readonly number[],
): number[] {
  const out: number[] = [];
  let day = NaN;
  let dayOk = false;
  let done = false;
  for (let i = 0; i <= lastIdx && i < c.length; i++) {
    const d = bkkDay(t[i]);
    if (d !== day) {
      day = d;
      done = false;
      dayOk = t[i] === bkkDayStart(d) && i >= p.bars3d;
    }
    if (!dayOk || done) continue;
    if (dropAt(c, i, p)?.hit && canSignal(v, i)) {
      out.push(i);
      done = true;
    }
  }
  return out;
}

/** the forming bar reached Buy below (v0.7.0): its close at `closeT` decides */
export interface EntryWarning {
  /** open time of the forming bar */
  t: number;
  closeT: number;
  /** price now (close of the forming bar) */
  price: number;
  /** Buy below as if the forming bar were the signal bar */
  buyBelow: number;
  ch3d: number;
  ch24h: number;
}

/** the Bangkok day of bar i can have a signal: the data has its 00:00 bar with 288 bars before it (as daySignals) */
function dayCanSignal(t: readonly number[], i: number, p: EntryParams = ENTRY): boolean {
  const start = bkkDayStart(bkkDay(t[i]));
  const k = i - Math.round((t[i] - start) / STRATEGY_TF_SEC);
  return k >= p.bars3d && t[k] === start;
}

/**
 * Early entry warning (owner, 3 Dec): the forming bar (the last candle) judged as if it were the signal bar —
 * low ≤ its Buy below, real trades, not too deep, not thin, and no signal yet that Bangkok day. Null otherwise.
 */
export function entryWarning(cs: readonly Candle[], p: EntryParams = ENTRY): EntryWarning | null {
  const f = cs.length - 1;
  if (f < p.bars3d) return null;
  const t = cs.map((x) => x.t), c = cs.map((x) => x.c), v = cs.map((x) => x.v);
  const d = dropAt(c, f, p);
  const bar = cs[f];
  if (!d || d.tooDeep || !(bar.v > 0) || isThin(v, f) || !dayCanSignal(t, f, p)) return null;
  if (!(bar.l <= d.buyBelow * (1 + EPS))) return null;
  const sigs = daySignals(t, c, f - 1, p, v);
  const last = sigs[sigs.length - 1];
  if (last != null && bkkDay(t[last]) === bkkDay(t[f])) return null;
  return { t: bar.t, closeT: bar.t + STRATEGY_TF_SEC, price: bar.c, buyBelow: d.buyBelow, ch3d: d.ch3d, ch24h: d.ch24h };
}

export interface ChartAnalysis {
  insufficient?: true;
  bars: number;
  /** what sanitizeCandles had to fix */
  quality?: CandleQuality;
  /** data-quality problems that keep the verdict from Entry (❔) */
  dataWarnings?: string[];
  stale?: boolean;
  staleMin?: number;
  /** open time of the last closed bar */
  barTime?: number;
  /** last price (close of the forming bar) */
  price?: number;
  /** low of the last closed bar (signal arrow) */
  barLow?: number;
  /** the Drop condition on the last closed bar */
  drop?: DropCheck;
  /** the last closed bar meets the condition, had trades and the pool is not thin → Entry */
  entry?: boolean;
  /** more than 25% of the last 288 bars had no trades (v0.4.6) → Wait "Thin trading" */
  thin?: boolean;
  /** share of the last 288 bars without trades */
  noTradeShare?: number;
  /** RSI(14, Wilder) of the last closed bar */
  rsi?: number | null;
  /** today's signal bar (Asia/Bangkok day of the last closed bar), if there was one */
  todaySignal?: { t: number; idx: number; close: number; ch3d: number; ch24h: number; buyBelow: number } | null;
  /** the forming bar reached Buy below (v0.7.0) */
  entryWarning?: EntryWarning | null;
  /** the last 3 closed bars: close, Buy below, and whether it was its day's signal bar (the "No entry" check) */
  recent?: { t: number; close: number; buyBelow: number | null; signal: boolean }[];
}

export interface AnalyzeOptions {
  nowSec?: number;
  /** when the candles were read (unix s): a newest bar that had closed by then is a closed bar (extendToRead) */
  dataAt?: number | null;
}

/** Live analysis on 15m candles: decide on the last CLOSED bar (n − 2); the last bar is still forming. */
export function analyzeChart(raw: Candle[], opt: AnalyzeOptions = {}): ChartAnalysis {
  const tfSec = STRATEGY_TF_SEC;
  const { candles: clean, quality } = sanitizeCandles(raw, tfSec);
  const lastReal = clean[clean.length - 1];
  const cs = extendToRead(clean, tfSec, opt.dataAt);
  const n = cs.length;
  if (clean.length < MIN_BARS) return { insufficient: true, bars: clean.length, quality }; // real history, not the added flat bars
  const nowSec = opt.nowSec ?? Date.now() / 1000;
  // no-trade bars are judged by the thin-pool rule below (Wait), not as missing data
  const dataWarnings: string[] = [];
  const t = cs.map((x) => x.t), c = cs.map((x) => x.c), v = cs.map((x) => x.v);
  const i = n - 2;
  const drop = dropAt(c, i)!;
  const thin = isThin(v, i);
  const sigs = daySignals(t, c, i, ENTRY, v);
  const last = sigs[sigs.length - 1];
  const sd = last != null && bkkDay(t[last]) === bkkDay(t[i]) ? dropAt(c, last) : null;
  const todaySignal = sd && last != null ? { t: t[last], idx: last, close: c[last], ch3d: sd.ch3d, ch24h: sd.ch24h, buyBelow: sd.buyBelow } : null;
  return {
    bars: n,
    quality,
    dataWarnings,
    // no trade for a while: judged from the last real bar, not the flat bars added up to the read time
    staleMin: Math.round((nowSec - lastReal.t) / 60),
    stale: nowSec - lastReal.t > Math.max(4 * tfSec, 1800),
    barTime: t[i],
    price: c[n - 1],
    barLow: cs[i].l,
    drop,
    entry: drop.hit && canSignal(v, i),
    thin,
    noTradeShare: noTradeShare(v, i),
    rsi: rsiTraded(cs)[i],
    todaySignal,
    entryWarning: entryWarning(cs),
    recent: [i - 2, i - 1, i].filter((j) => j >= 0).map((j) => ({ t: t[j], close: c[j], buyBelow: dropAt(c, j)?.buyBelow ?? null, signal: sigs.includes(j) })),
  };
}
