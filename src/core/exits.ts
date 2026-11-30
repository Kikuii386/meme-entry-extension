// Exits (v0.3 spec §3). A trade = 10 parts: 9 are sold by the rules, 1 (the moonbag) is never sold by any rule.
//   Sell 10%    a closed 15m bar with RSI(14, Wilder) > 80 — every such bar is one sale, at most 9
//   Floor       at least one part sold and a closed 15m bar ≤ floor → sell what is left of the 9
//               floor = entry + (first sale price − entry) / 2 — half of the first gain, never below
//               entry; set once at the first sale and never moved by later sales (owner, 30 Nov)
//   Stop        price touches ≤ entry × (1 − stop) — the bar's low, no need to wait for the close
// No fixed targets, no R, no ATR trail, no time stop, no moonbag stop.
//
// First sale price: live = the price at the first `Sold 10%` press; backtest = the close of the first
// RSI > 80 bar (the bar that gave the signal). Example: entry 1.00, first sale 1.60 → floor 1.30;
// a later close 1.31 keeps holding, a close 1.30 → Sell All.
//
// Live (owner, 28 Nov): the extension cannot see real trades — the trade state comes only from button
// presses. `Sell 10%` stays pending until `Sold 10%` is pressed (several RSI bars before a press still
// show one `Sell 10%`); `Sell All` / `Stop Hit` stay until `Closed`. "Sold ≥ 1" counts presses.

import type { Series } from './indicators';
import type { Candle } from './types';

export const EXIT = {
  /** RSI(14) above this on a closed bar = sell one part */
  sellRsi: 80,
  /** parts sold by the rules; the 10th is the moonbag */
  maxSells: 9,
  parts: 10,
} as const;
/** Sell signals are not drawn in the first bars of the data (RSI warm-up, v0.3 spec §6) */
export const RSI_WARMUP_BARS = 100;
const BAR = 900;

export const stopPrice = (entry: number, stopFrac: number) => entry * (1 - stopFrac);

/** Floor after the first sale: half of the first gain, never below entry (a first sale at or below entry, or no price → entry) */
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
export interface ExitStatus {
  stopPx: number;
  /** floorPrice(entry, first sale), shown once at least one part was sold */
  floor: number | null;
  /** what the rules say to do now; null = keep holding */
  pending: { kind: PendingKind; t: number; rsi?: number } | null;
  /** RSI of the last closed bar */
  rsiNow: number | null;
  sold: number;
}

/**
 * The rules applied to a held trade on 15m candles (oldest first; the last one is still forming).
 * Priority when several apply: Stop Hit, then Sell All, then Sell 10% (stops before sales).
 */
export function exitStatus(cs: readonly Candle[], rsi: Series, t: HeldTrade, stopFrac: number): ExitStatus {
  const n = cs.length;
  const sold = Math.min(EXIT.maxSells, t.soldT.length);
  const stopPx = stopPrice(t.entry, stopFrac);
  const lastClosed = n - 2;
  const lastPress = Math.max(t.entryT, ...t.soldT);
  let pending: ExitStatus['pending'] = null;
  const st = firstStop(cs, t, stopPx);
  if (st != null) pending = { kind: 'stop', t: st };
  if (!pending) {
    const fl = firstFloorHit(cs, t);
    if (fl != null) pending = { kind: 'sellAll', t: fl };
  }
  if (!pending && sold < EXIT.maxSells) {
    // Sell 10%: a bar that closed after the last press with RSI > 80
    for (let j = 0; j <= lastClosed; j++) {
      const r = rsi[j];
      if (cs[j].t + BAR > lastPress && r != null && r > EXIT.sellRsi) {
        pending = { kind: 'sell1', t: cs[j].t, rsi: r };
        break;
      }
    }
  }
  const r = lastClosed >= 0 ? rsi[lastClosed] : null;
  return { stopPx, floor: sold ? floorPrice(t.entry, t.firstSalePx) : null, pending, rsiNow: r ?? null, sold };
}

/** Stop: the first bar since the entry bar whose low touches the stop, the forming one included */
function firstStop(cs: readonly Candle[], t: HeldTrade, stopPx: number): number | null {
  const entryBar = Math.floor(t.entryT / BAR) * BAR;
  for (const x of cs) if (x.t >= entryBar && x.l <= stopPx) return x.t;
  return null;
}

/** Floor: the first bar that closed after the first sale at or below the floor (null before any sale) */
function firstFloorHit(cs: readonly Candle[], t: HeldTrade): number | null {
  if (!t.soldT.length) return null;
  const firstSold = t.soldT[0];
  const floor = floorPrice(t.entry, t.firstSalePx);
  for (let j = 0; j <= cs.length - 2; j++) if (cs[j].t + BAR > firstSold && cs[j].c <= floor) return cs[j].t;
  return null;
}

/** Every closed bar (index) with RSI > 80, skipping the warm-up at the start of the data. */
export function rsiSellBars(rsi: Series, lastClosed: number, warmup = RSI_WARMUP_BARS): number[] {
  const out: number[] = [];
  for (let j = warmup; j <= lastClosed && j < rsi.length; j++) {
    const r = rsi[j];
    if (r != null && r > EXIT.sellRsi) out.push(j);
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
 * One trade bought at the open of bar `entryIdx` (backtest honesty, CLAUDE.md):
 *  - signals on a closed bar (RSI > 80, close ≤ floor after a sale) fill at the next bar's open
 *  - the floor is set from the close of the first RSI > 80 bar (the first sale's signal) and never moves
 *  - the stop is checked intrabar on the low before anything at that bar's close; a gap through it fills at the open
 *  - the 9 parts still unsold when the data ends, and the moonbag, are valued at the last closed bar's close
 */
export function simulateExits(
  bars: { o: number[]; l: number[]; c: number[] },
  rsi: Series,
  entryIdx: number,
  entryPx: number,
  stopFrac: number,
  lastClosed: number,
): { legs: Leg[]; exitIdx: number; open: boolean } {
  const { o, l, c } = bars;
  const part = 1 / EXIT.parts;
  const stop = stopPrice(entryPx, stopFrac);
  const legs: Leg[] = [];
  let left: number = EXIT.maxSells;
  let sold = 0;
  let sellNext = false;
  let allNext = false;
  let floor: number | null = null;
  let j = entryIdx;
  let exitIdx = lastClosed;
  for (; j <= lastClosed && left > 0; j++) {
    // what the previous close decided fills at this open
    if (allNext) {
      legs.push({ idx: j, px: o[j], frac: left * part, reason: 'sellAll' });
      left = 0;
      exitIdx = j;
      break;
    }
    if (sellNext) {
      legs.push({ idx: j, px: o[j], frac: part, reason: 'sell' });
      left--;
      sold++;
      sellNext = false;
      if (!left) {
        exitIdx = j;
        break;
      }
    }
    if (o[j] <= stop) {
      legs.push({ idx: j, px: o[j], frac: left * part, reason: 'gap' });
      left = 0;
      exitIdx = j;
      break;
    }
    if (l[j] <= stop) {
      legs.push({ idx: j, px: stop, frac: left * part, reason: 'stop' });
      left = 0;
      exitIdx = j;
      break;
    }
    // at the close
    if (sold >= 1 && floor != null && c[j] <= floor) allNext = true;
    else {
      const r = rsi[j];
      if (r != null && r > EXIT.sellRsi) {
        sellNext = true;
        floor ??= floorPrice(entryPx, c[j]);
      }
    }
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
 * Every rule hit since the trade was entered, one per bar: each closed RSI > 80 bar (while fewer than
 * 9 presses), the first close ≤ floor after a sale, the first touch of the stop. Sell 10% bars after a
 * stop or a sell-all are left out (the rest is sold by then). Alerts de-duplicate these by bar time.
 */
export function exitEvents(cs: readonly Candle[], rsi: Series, t: HeldTrade, stopFrac: number): ExitEvent[] {
  const out: ExitEvent[] = [];
  const st = firstStop(cs, t, stopPrice(t.entry, stopFrac));
  const fl = firstFloorHit(cs, t);
  if (st != null) out.push({ kind: 'stop', t: st });
  if (fl != null) out.push({ kind: 'sellAll', t: fl });
  const end = Math.min(st ?? Infinity, fl ?? Infinity);
  if (t.soldT.length < EXIT.maxSells) {
    for (let j = 0; j <= cs.length - 2; j++) {
      const r = rsi[j];
      if (cs[j].t + BAR > t.entryT && cs[j].t <= end && r != null && r > EXIT.sellRsi) out.push({ kind: 'sell1', t: cs[j].t, rsi: r });
    }
  }
  return out.sort((a, b) => a.t - b.t);
}
