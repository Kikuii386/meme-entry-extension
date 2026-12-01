// Exits (v0.3 spec §3, as the owner means them — v0.4.6). A trade = 10 parts: 9 are sold by the rules,
// 1 (the moonbag) is never sold by any rule. Every exit is decided at the 15m close:
//   Sell 10%    a closed bar with RSI(14, Wilder) ≥ 80, close > entry and real trades (v > 0) — one sale per
//               such bar, at most 9 (RSI is computed on the filled series; a filled bar is never the signal)
//   Floor       at least one part sold and a closed bar ≤ floor → sell what is left of the 9
//               floor = entry + (first sale − entry) / 2 — half of the first gain, never below entry;
//               set once at the first sale and never moved by later sales (owner, 30 Nov)
//   Stop        a closed bar with close ≤ entry × (1 − stop) → Stop Hit (a wick below that closes above is not a stop)
// No fixed targets, no R, no ATR trail, no time stop, no moonbag stop.
//
// First sale price: live = the price of the first `Sold 10%` press; backtest = the fill of the first sale
// (the open of the bar after the first RSI bar). Backtest: every exit fills at the NEXT bar's open.
// Example: entry 1.00, stop −50% → stop 0.50. A bar wicks to 0.40 and closes 0.60 → holding. A bar closes
// 0.50 → Stop Hit, the backtest sells at the next open. RSI 80 on a bar closing 1.70 → Sell 10%, filled at the
// next open 1.60 → floor 1.30; a later close 1.31 keeps holding, a close 1.30 → Sell All at the next open.
// RSI 85 on a bar closing 0.95 (≤ entry) → no sale.
//
// Warnings (live only, from the forming bar, v0.4.6): its low ≤ stop → "Stop reached"; after a sale, its low
// ≤ floor → "Floor reached"; RSI of the forming bar ≥ 80 with the price above entry → "RSI 80 reached"
// (off by default). The close then confirms (Stop Hit / Sell All / Sell 10%) or not.
//
// Live (owner, 28 Nov): the extension cannot see real trades — the trade state comes only from button
// presses. `Sell 10%` stays pending until `Sold 10%` is pressed (several RSI bars before a press still
// show one `Sell 10%`); `Sell All` / `Stop Hit` stay until `Closed`. "Sold ≥ 1" counts presses.

import type { Series } from './indicators';
import type { Candle } from './types';

export const EXIT = {
  /** RSI(14) at or above this on a closed bar (close above entry, real trades) = sell one part */
  sellRsi: 80,
  /** parts sold by the rules; the 10th is the moonbag */
  maxSells: 9,
  parts: 10,
} as const;
/** Sell signals are not drawn in the first bars of the data (RSI warm-up, v0.3 spec §6) */
export const RSI_WARMUP_BARS = 100;
/**
 * Sale bars to skip at the start of live data (audit, 1 Dec): when the data is a cut window of a longer history
 * (GeckoTerminal's newest 1000 bars, or the part of the chart that is loaded), RSI at its start is computed from
 * the wrong starting point — as the window slides past an old entry, old bars could turn into "new" sales days
 * later (WIF fixture: two sales 12 days late). Data that starts at the pool's first bar needs no warm-up.
 */
export const liveWarmup = (fromPoolStart: boolean) => (fromPoolStart ? 0 : RSI_WARMUP_BARS);
const BAR = 900;

export const stopPrice = (entry: number, stopFrac: number) => entry * (1 - stopFrac);

/** Floor after the first sale: half of the first gain, never below entry (a first sale at or below entry, or no price → entry) */
/**
 * Float noise only (audit, 1 Dec): a close shown as exactly the floor / stop, or an RSI that is 80 on paper, must
 * count — e.g. floor 0.000731 + (0.001169 − 0.000731) / 2 is 0.0009499999999999999 in floats, and RSI with
 * gains 56 / losses 14 comes out 79.99999999999999. Same idea as the entry thresholds (strategy.ts).
 */
const PX_EPS = 1e-12;
const RSI_EPS = 1e-9;
/** price at or below a level (floor, stop) */
export const atOrBelow = (px: number, level: number) => px <= level * (1 + PX_EPS);
/** price above a level (entry) by more than float noise */
const above = (px: number, level: number) => px > level * (1 + PX_EPS);

/** a sale bar: RSI ≥ 80, real trades, and (when an entry is given) close above it */
export const isSellBar = (x: Pick<Candle, 'c' | 'v'>, r: number | null | undefined, entry?: number): boolean =>
  r != null && r >= EXIT.sellRsi - RSI_EPS && x.v > 0 && (entry == null || above(x.c, entry));

export const floorPrice = (entry: number, firstSalePx: number | null | undefined): number =>
  firstSalePx != null && Number.isFinite(firstSalePx) && firstSalePx > entry ? entry + (firstSalePx - entry) / 2 : entry;

/** What the user has pressed for one trade. Times are unix seconds. */
export interface HeldTrade {
  entry: number;
  /** time of the `Entered` press */
  entryT: number;
  /** times of the `Sold 10%` presses (≤ 9) */
  soldT: number[];
  /** price at the first `Sold 10%` press — sets the floor */
  firstSalePx?: number;
}

export type PendingKind = 'sell1' | 'sellAll' | 'stop';
export type WarnKind = 'stop' | 'floor' | 'rsi';
/** the forming bar reached a rule; its close decides */
export interface ExitWarning {
  kind: WarnKind;
  /** open time of the forming bar */
  t: number;
  /** when it closes (unix s) */
  closeT: number;
  /** price now (close of the forming bar) */
  price: number;
  rsi?: number;
}
/** the warning line: "Stop reached, closes 18:30" (card, side panel) and the alert title */
export const WARN_WORD: Record<WarnKind, string> = { stop: 'Stop reached', floor: 'Floor reached', rsi: 'RSI 80 reached' };

export interface ExitStatus {
  stopPx: number;
  /** floorPrice(entry, first sale), shown once at least one part was sold */
  floor: number | null;
  /** what the rules say to do now; null = keep holding */
  pending: { kind: PendingKind; t: number; rsi?: number } | null;
  /** RSI of the last closed bar */
  rsiNow: number | null;
  sold: number;
  /** the forming bar reached the stop / floor / RSI 80 (null when a rule is already due for it) */
  warning: ExitWarning | null;
}

/**
 * The rules applied to a held trade on 15m candles (oldest first; the last one is still forming).
 * Priority when several apply: Stop Hit, then Sell All, then Sell 10% (stops before sales). After 9 sales nothing
 * is due any more: Stop Hit and Sell All sell what is left of the 9 parts, and the moonbag is never sold.
 * `earlyRsi` = also warn when the forming bar's RSI reaches 80 (Settings → Early RSI alerts).
 */
export function exitStatus(
  cs: readonly Candle[], rsi: Series, t: HeldTrade, stopFrac: number, o: { earlyRsi?: boolean; warmup?: number } = {},
): ExitStatus {
  const n = cs.length;
  const sold = Math.min(EXIT.maxSells, t.soldT.length);
  const stopPx = stopPrice(t.entry, stopFrac);
  const lastClosed = n - 2;
  const lastPress = Math.max(t.entryT, ...t.soldT);
  let pending: ExitStatus['pending'] = null;
  // 9/9 sold: only the moonbag is left, and no rule sells it — nothing is ever due (like the backtest)
  const st = sold < EXIT.maxSells ? firstStop(cs, t, stopPx) : null;
  if (st != null) pending = { kind: 'stop', t: st };
  if (!pending && sold < EXIT.maxSells) {
    const fl = firstFloorHit(cs, t);
    if (fl != null) pending = { kind: 'sellAll', t: fl };
  }
  if (!pending && sold < EXIT.maxSells) {
    // Sell 10%: a bar that closed after the last press with RSI ≥ 80, above entry, with trades — not inside the
    // RSI warm-up when the data is a cut window (see `warmup`)
    for (let j = o.warmup ?? 0; j <= lastClosed; j++) {
      if (cs[j].t + BAR > lastPress && isSellBar(cs[j], rsi[j], t.entry)) {
        pending = { kind: 'sell1', t: cs[j].t, rsi: rsi[j]! };
        break;
      }
    }
  }
  const r = lastClosed >= 0 ? rsi[lastClosed] : null;
  const floor = sold ? floorPrice(t.entry, t.firstSalePx) : null;
  return { stopPx, floor, pending, rsiNow: r ?? null, sold, warning: formingWarning(cs, rsi, t, stopPx, floor, pending, o.earlyRsi === true, o.warmup ?? 0) };
}

/**
 * The forming bar against the rules (live warnings): low ≤ stop, then (after a sale) low ≤ floor, then
 * (when switched on) RSI ≥ 80 with the price above entry. Nothing once the stop or Sell All is already due.
 */
function formingWarning(
  cs: readonly Candle[], rsi: Series, t: HeldTrade, stopPx: number, floor: number | null, pending: ExitStatus['pending'], earlyRsi: boolean,
  warmup: number,
): ExitWarning | null {
  const n = cs.length;
  if (!n || t.soldT.length >= EXIT.maxSells) return null; // only the moonbag is left
  const f = cs[n - 1];
  if (f.t + BAR <= t.entryT) return null;
  const base = { t: f.t, closeT: f.t + BAR, price: f.c };
  if (pending?.kind === 'stop') return null;
  if (atOrBelow(f.l, stopPx)) return { kind: 'stop', ...base };
  if (pending?.kind === 'sellAll') return null;
  if (floor != null && t.soldT.length && f.t + BAR > t.soldT[0] && atOrBelow(f.l, floor)) return { kind: 'floor', ...base };
  const r = rsi[n - 1];
  if (earlyRsi && n - 1 >= warmup && t.soldT.length < EXIT.maxSells && isSellBar(f, r, t.entry)) return { kind: 'rsi', ...base, rsi: r! };
  return null;
}

/** Stop: the first bar that closed after the entry press at or below the stop (closed bars only) */
function firstStop(cs: readonly Candle[], t: HeldTrade, stopPx: number): number | null {
  for (let j = 0; j <= cs.length - 2; j++) if (cs[j].t + BAR > t.entryT && atOrBelow(cs[j].c, stopPx)) return cs[j].t;
  return null;
}

/** Floor: the first bar that closed after the first sale at or below the floor (null before any sale) */
function firstFloorHit(cs: readonly Candle[], t: HeldTrade): number | null {
  if (!t.soldT.length) return null;
  const firstSold = t.soldT[0];
  const floor = floorPrice(t.entry, t.firstSalePx);
  for (let j = 0; j <= cs.length - 2; j++) if (cs[j].t + BAR > firstSold && atOrBelow(cs[j].c, floor)) return cs[j].t;
  return null;
}

/**
 * Every closed bar (index) with RSI ≥ 80, skipping the warm-up at the start of the data. With volumes `v`,
 * bars without trades are left out (no entry here, so no "above entry" check).
 */
export function rsiSellBars(rsi: Series, lastClosed: number, warmup = RSI_WARMUP_BARS, v?: readonly number[]): number[] {
  const out: number[] = [];
  for (let j = warmup; j <= lastClosed && j < rsi.length; j++) {
    const r = rsi[j];
    if (r != null && r >= EXIT.sellRsi - RSI_EPS && (!v || v[j] > 0)) out.push(j);
  }
  return out;
}

// ---------- backtest ----------

export type ExitReason = 'sell' | 'sellAll' | 'stop' | 'gap' | 'eod' | 'moonbag';
export interface Leg {
  idx: number;
  px: number;
  /** share of the position (one part = 0.1) */
  frac: number;
  reason: ExitReason;
}

/**
 * One trade bought at the open of bar `entryIdx` (backtest honesty, CLAUDE.md; v0.4.6):
 *  - every exit is decided at a bar's close and fills at the NEXT bar's open: Stop (close ≤ stop), then
 *    Sell All (after a sale, close ≤ floor), then Sell 10% (RSI ≥ 80, close > entry, real trades)
 *  - a gap fills at that open whatever it is (no fill at the stop price)
 *  - the floor is set from the first sale's fill and never moves
 *  - the 9 parts still unsold when the data ends, and the moonbag, are valued at the last closed bar's close
 */
export function simulateExits(
  bars: { o: number[]; c: number[]; v?: number[] },
  rsi: Series,
  entryIdx: number,
  entryPx: number,
  stopFrac: number,
  lastClosed: number,
): { legs: Leg[]; exitIdx: number; open: boolean } {
  const { o, c, v } = bars;
  const part = 1 / EXIT.parts;
  const stop = stopPrice(entryPx, stopFrac);
  const legs: Leg[] = [];
  let left: number = EXIT.maxSells;
  let next: 'sell' | 'all' | 'stop' | null = null;
  let floor: number | null = null;
  let j = entryIdx;
  let exitIdx = lastClosed;
  for (; j <= lastClosed && left > 0; j++) {
    // what the previous close decided fills at this open
    if (next === 'stop' || next === 'all') {
      legs.push({ idx: j, px: o[j], frac: left * part, reason: next === 'stop' ? 'stop' : 'sellAll' });
      left = 0;
      exitIdx = j;
      break;
    }
    if (next === 'sell') {
      legs.push({ idx: j, px: o[j], frac: part, reason: 'sell' });
      left--;
      floor ??= floorPrice(entryPx, o[j]);
      if (!left) {
        exitIdx = j;
        break;
      }
    }
    next = null;
    // at the close
    if (atOrBelow(c[j], stop)) next = 'stop';
    else if (floor != null && atOrBelow(c[j], floor)) next = 'all';
    else if (isSellBar({ c: c[j], v: v ? v[j] : 1 }, rsi[j], entryPx)) next = 'sell';
  }
  const open = left > 0;
  if (open) legs.push({ idx: lastClosed, px: c[lastClosed], frac: left * part, reason: 'eod' });
  legs.push({ idx: lastClosed, px: c[lastClosed], frac: part, reason: 'moonbag' });
  return { legs, exitIdx: open ? lastClosed : exitIdx, open };
}

// ---------- alerts for a held trade (v0.3 spec §7) ----------

export interface ExitEvent {
  kind: PendingKind;
  /** bar open time (unix s) */
  t: number;
  rsi?: number;
}

/**
 * Every rule hit since the trade was entered, one per closed bar: each sale bar (RSI ≥ 80, close > entry,
 * real trades; while fewer than 9 presses), the first close ≤ floor after a sale, the first close ≤ stop. Sell 10% bars from
 * the stop or Sell All bar on are left out (the rest is sold by then). Alerts de-duplicate these by bar time.
 */
export function exitEvents(cs: readonly Candle[], rsi: Series, t: HeldTrade, stopFrac: number, warmup = 0): ExitEvent[] {
  const out: ExitEvent[] = [];
  if (t.soldT.length >= EXIT.maxSells) return out; // 9/9 sold: only the moonbag is left
  const st = firstStop(cs, t, stopPrice(t.entry, stopFrac));
  const fl = firstFloorHit(cs, t);
  if (st != null) out.push({ kind: 'stop', t: st });
  if (fl != null) out.push({ kind: 'sellAll', t: fl });
  const end = Math.min(st ?? Infinity, fl ?? Infinity);
  if (t.soldT.length < EXIT.maxSells) {
    for (let j = warmup; j <= cs.length - 2; j++) {
      const r = rsi[j];
      // the stop / Sell All bar itself is not also a sale (same priority as exitStatus and the backtest)
      if (cs[j].t + BAR > t.entryT && cs[j].t < end && isSellBar(cs[j], r, t.entry)) out.push({ kind: 'sell1', t: cs[j].t, rsi: r! });
    }
  }
  return out.sort((a, b) => a.t - b.t);
}
