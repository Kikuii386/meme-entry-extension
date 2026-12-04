// Exits (v0.3 spec §3, as the owner means them — v0.4.6, capital back v0.5.0, ten parts v0.6.0). A trade = 10 parts.
// While the capital is not back all 10 are for sale; once it is back, 9 — the last 10% is kept. Every exit is decided
// at the 15m close:
//   Sell 10%    a closed bar with RSI(14, Wilder) ≥ 80, close > entry and real trades (v > 0) — one sale per
//               such bar, every part (the 10th too) is sold this way. RSI like the chart (v0.8.0): rsiTraded, on
//               the bars with trades only — a filled bar (no trades) is never the signal and never moves RSI
//   Floor       at least one part sold and a closed bar ≤ floor → Sell All
//               floor = entry + (first sale − entry) / 2 — half of the first gain, never below entry;
//               set once at the first sale and never moved by later sales (owner, 30 Nov)
//   Stop        a closed bar with close ≤ entry × (1 − stop) → Stop Hit (a wick below that closes above is not a stop)
// No fixed targets, no R, no ATR trail, no time stop, no moonbag stop.
//
// Capital back (owner, 2 Dec): capitalBack = Σ over every sale of 0.1 × sale price / entry, the exit being decided
// included (its parts valued at the close of its signal bar).
//   Sales (v0.6.0): while capitalBack < 1 there are 10 parts to sell ("Sold n/10"); once capitalBack ≥ 1 there are 9
//     ("Sold n/9") and the last 10% is kept — it has no exit rule and stays until the owner presses Closed.
//     capitalBack only grows, so the switch happens once. 9 sales with the capital short → the 10th part waits for
//     the next Sell 10% (no Sell All from a sale). The Sell 10% that brings the capital back (valued at its close)
//     is already counted out of 9.
//   Sell All / Stop Hit: capitalBack ≥ 1 → sell the rest of the 9 parts and keep the last 10%; else sell everything.
// Example: entry 1.00, first sale 1.09 → floor 1.045; a close of 1.04 → capital back 0.109 + 8 × 0.104 = 0.94 →
// sell everything. Five sales at 2.00 (= 1.00 back) → a later floor or stop keeps the last 10%. Nine sales at 1.05
// (0.945) → a 10th RSI bar closing 1.05 sells the last part. Sales at 1.70: the 6th brings 1.02 → 9 sales, keep 10%.
//
// First sale price: live = the price of the first `Sold 10%` press; backtest = the fill of the first sale
// (the open of the bar after the first RSI bar). Live sale prices = the Sold press prices; backtest = the fills.
// Backtest: every exit fills at the NEXT bar's open; the last 10%, when sold by Sell All / Stop, at the same fill.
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
  /** parts sold by the rules once the capital is back (the 10th is kept); while it is short all `parts` are sold */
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
  /** times of the `Sold 10%` presses (≤ 10) */
  soldT: number[];
  /** price at the first `Sold 10%` press — sets the floor */
  firstSalePx?: number;
  /** prices of the `Sold 10%` presses, in order — capital back (v0.5.0) */
  soldPx?: number[];
}

/** capital back is checked against 1 with float noise only (Σ of tenths) */
const CAP_EPS = 1e-9;
/**
 * Capital back (owner, 2 Dec): Σ over every sale of 0.1 × sale price / entry, plus `extraParts` more parts valued at
 * `extraPx` (the exit being decided, at its signal bar's close). 1 = the money put in is back.
 */
export function capitalBack(entry: number, salePxs: readonly number[], extraParts = 0, extraPx = 0): number {
  if (!(entry > 0)) return 0;
  const part = 1 / EXIT.parts;
  let sum = 0;
  for (const px of salePxs) if (px > 0 && Number.isFinite(px)) sum += (part * px) / entry;
  return extraParts > 0 && extraPx > 0 ? sum + (extraParts * part * extraPx) / entry : sum;
}
/** the last 10% is kept only when the capital is back */
export const keepsLast = (capital: number) => capital >= 1 - CAP_EPS;
/**
 * How many parts the rules sell (owner, 2 Dec, v0.6.0): 10 while the capital is short, 9 once it is back (the last
 * 10% is kept). After a 10th sale everything is sold: 10.
 */
export const partsToSell = (sold: number, capital: number): number => (sold < EXIT.parts && keepsLast(capital) ? EXIT.maxSells : EXIT.parts);
/** "Sold n/of" from the sale prices (presses or fills): of = 10 while the capital is short, 9 once it is back */
export function salesOf(entry: number, salePxs: readonly number[]): { n: number; of: number; capital: number } {
  const px = salePxs.slice(0, EXIT.parts);
  const capital = capitalBack(entry, px);
  return { n: px.length, of: partsToSell(px.length, capital), capital };
}
/** the press prices of a held trade (older data without them: unknown → the entry, i.e. no gain) */
const pressPrices = (t: HeldTrade) => t.soldPx ?? t.soldT.map((_, i) => (i === 0 && t.firstSalePx ? t.firstSalePx : t.entry));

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
  /** what the rules say to do now; null = keep holding (see ExitEvent for keepLast / capital / of) */
  pending: Omit<ExitEvent, 'kind'> & { kind: PendingKind } | null;
  /** capital back from the Sold presses so far (0 before any sale) */
  capital: number;
  /** RSI of the last closed bar */
  rsiNow: number | null;
  sold: number;
  /** parts the rules sell: 10 while the capital is short, 9 once it is back ("Sold n/of") */
  of: number;
  /** the forming bar reached the stop / floor / RSI 80 (null when a rule is already due for it) */
  warning: ExitWarning | null;
}

/**
 * The rules applied to a held trade on 15m candles (oldest first; the last one is still forming).
 * Priority when several apply: Stop Hit, then Sell All, then Sell 10% (stops before sales). Stop Hit and Sell All
 * keep the last 10% only when the capital is back. Once every part for sale is sold (9 with the capital back, else 10)
 * nothing is ever due again.
 * `earlyRsi` = also warn when the forming bar's RSI reaches 80 (Settings → Early RSI alerts).
 */
export function exitStatus(
  cs: readonly Candle[], rsi: Series, t: HeldTrade, stopFrac: number, o: { earlyRsi?: boolean; warmup?: number } = {},
): ExitStatus {
  const n = cs.length;
  const stopPx = stopPrice(t.entry, stopFrac);
  const lastClosed = n - 2;
  const lastPress = Math.max(t.entryT, ...t.soldT);
  const px = pressPrices(t).slice(0, EXIT.parts);
  const { n: sold, of, capital } = salesOf(t.entry, px);
  const done = sold >= of;
  let pending: ExitStatus['pending'] = null;
  if (!done) {
    const st = firstStop(cs, t, stopPx);
    if (st != null) pending = closing('stop', st, t, px, cs);
    if (!pending) {
      const fl = firstFloorHit(cs, t);
      if (fl != null) pending = closing('sellAll', fl, t, px, cs);
    }
    if (!pending) {
      // Sell 10%: a bar that closed after the last press with RSI ≥ 80, above entry, with trades — not inside the
      // RSI warm-up when the data is a cut window (see `warmup`)
      for (let j = o.warmup ?? 0; j <= lastClosed; j++) {
        if (cs[j].t + BAR > lastPress && isSellBar(cs[j], rsi[j], t.entry)) {
          pending = saleAt(j, cs, rsi, t, px, sold);
          break;
        }
      }
    }
  }
  const r = lastClosed >= 0 ? rsi[lastClosed] : null;
  const floor = sold ? floorPrice(t.entry, t.firstSalePx) : null;
  return {
    stopPx, floor, pending, capital, rsiNow: r ?? null, sold, of,
    warning: done ? null : formingWarning(cs, rsi, t, stopPx, floor, pending, o.earlyRsi === true, o.warmup ?? 0),
  };
}

/**
 * Stop Hit / Sell All (floor) at bar `barT`: keep the last 10% only when the capital is back with the rest of the 9
 * parts valued at that close (9 parts already sold with the capital short → nothing more to value: sell everything)
 */
function closing(kind: 'stop' | 'sellAll', barT: number, t: HeldTrade, px: readonly number[], cs: readonly Candle[]): ExitEvent {
  const close = cs.find((x) => x.t === barT)?.c ?? 0;
  const capital = capitalBack(t.entry, px, Math.max(0, EXIT.maxSells - px.length), close);
  return { kind, t: barT, keepLast: keepsLast(capital), capital };
}

/** a sale bar after `pressesBefore` presses: Sell 10%, counted out of 9 when this sale (at its close) brings the capital back */
function saleAt(j: number, cs: readonly Candle[], rsi: Series, t: HeldTrade, px: readonly number[], pressesBefore: number): ExitEvent {
  const capital = capitalBack(t.entry, px.slice(0, pressesBefore), 1, cs[j].c);
  return { kind: 'sell1', t: cs[j].t, rsi: rsi[j]!, of: partsToSell(pressesBefore + 1, capital) };
}

/**
 * The forming bar against the rules (live warnings): low ≤ stop, then (after a sale) low ≤ floor, then
 * (when switched on) RSI ≥ 80 with the price above entry. Nothing once the stop or Sell All is already due, and
 * nothing once every part for sale is sold (the caller checks).
 */
function formingWarning(
  cs: readonly Candle[], rsi: Series, t: HeldTrade, stopPx: number, floor: number | null, pending: ExitStatus['pending'], earlyRsi: boolean,
  warmup: number,
): ExitWarning | null {
  const n = cs.length;
  if (!n) return null;
  const f = cs[n - 1];
  if (f.t + BAR <= t.entryT) return null;
  const base = { t: f.t, closeT: f.t + BAR, price: f.c };
  if (pending?.kind === 'stop') return null;
  if (atOrBelow(f.l, stopPx)) return { kind: 'stop', ...base };
  if (pending?.kind === 'sellAll') return null;
  if (floor != null && t.soldT.length && f.t + BAR > t.soldT[0] && atOrBelow(f.l, floor)) return { kind: 'floor', ...base };
  const r = rsi[n - 1];
  if (earlyRsi && n - 1 >= warmup && isSellBar(f, r, t.entry)) return { kind: 'rsi', ...base, rsi: r! };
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
 * One trade bought at the open of bar `entryIdx` (backtest honesty, CLAUDE.md; v0.4.6, capital back v0.5.0, ten parts v0.6.0):
 *  - every exit is decided at a bar's close and fills at the NEXT bar's open: Stop (close ≤ stop), then
 *    Sell All (after a sale, close ≤ floor), then Sell 10% (RSI ≥ 80, close > entry, real trades)
 *  - sales: 10 parts while the capital (from the fills) is short, 9 once it is back — then the last 10% is kept
 *  - Stop / Sell All keep the last 10% only when the capital is back (sales at their fills + the rest of the 9 parts
 *    at the decision bar's close); else the last 10% is sold at the same fill
 *  - a gap fills at that open whatever it is (no fill at the stop price)
 *  - the floor is set from the first sale's fill and never moves
 *  - the parts still held when the data ends (the last 10% included) are valued at the last closed bar's close
 * Legs: the last 10% is its own 'moonbag' leg (kept → at the end; not kept → at the exit fill) unless it was sold
 * as the 10th sale, or alone by a Stop / Sell All after 9 sales (then it carries that reason).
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
  const fills: number[] = [];
  let next: { kind: 'sell' | 'all' | 'stop'; keep: boolean } | null = null;
  let floor: number | null = null;
  let done: { idx: number; kept: boolean } | null = null;
  for (let j = entryIdx; j <= lastClosed && !done; j++) {
    // what the previous close decided fills at this open
    if (next && next.kind !== 'sell') {
      const reason = next.kind === 'stop' ? 'stop' : 'sellAll';
      const rest = EXIT.maxSells - fills.length; // of the 9 parts
      if (rest > 0) {
        legs.push({ idx: j, px: o[j], frac: rest * part, reason });
        if (!next.keep) legs.push({ idx: j, px: o[j], frac: part, reason: 'moonbag' });
      } else legs.push({ idx: j, px: o[j], frac: part, reason }); // 9 sold, capital short: the last part alone
      done = { idx: j, kept: rest > 0 && next.keep };
      break;
    }
    if (next?.kind === 'sell') {
      legs.push({ idx: j, px: o[j], frac: part, reason: 'sell' });
      fills.push(o[j]);
      floor ??= floorPrice(entryPx, o[j]);
      const s = salesOf(entryPx, fills);
      if (s.n >= s.of) {
        done = { idx: j, kept: s.n < EXIT.parts };
        break;
      }
    }
    next = null;
    // at the close: the parts this exit would sell (of the 9) are valued here
    const capAll = capitalBack(entryPx, fills, Math.max(0, EXIT.maxSells - fills.length), c[j]);
    if (atOrBelow(c[j], stop)) next = { kind: 'stop', keep: keepsLast(capAll) };
    else if (floor != null && atOrBelow(c[j], floor)) next = { kind: 'all', keep: keepsLast(capAll) };
    else if (isSellBar({ c: c[j], v: v ? v[j] : 1 }, rsi[j], entryPx)) next = { kind: 'sell', keep: true };
  }
  const end = { idx: lastClosed, px: c[lastClosed] };
  if (!done) {
    // still open: the rest at the last close (the last part as the moonbag while it is not yet for sale alone)
    const rest = EXIT.maxSells - fills.length;
    if (rest > 0) legs.push({ ...end, frac: rest * part, reason: 'eod' }, { ...end, frac: part, reason: 'moonbag' });
    else legs.push({ ...end, frac: part, reason: 'eod' });
    return { legs, exitIdx: lastClosed, open: true };
  }
  if (done.kept) legs.push({ ...end, frac: part, reason: 'moonbag' });
  return { legs, exitIdx: done.idx, open: false };
}

// ---------- alerts for a held trade (v0.3 spec §7) ----------

export interface ExitEvent {
  kind: PendingKind;
  /** bar open time (unix s) */
  t: number;
  rsi?: number;
  /** Stop Hit / Sell All: keep the last 10% (capital back ≥ 1) or sell everything */
  keepLast?: boolean;
  /** capital back with this exit (Stop Hit / Sell All) */
  capital?: number;
  /** Sell 10%: the parts for sale with this sale counted (10 while the capital is short, 9 once it is back) */
  of?: number;
}

/**
 * Every rule hit since the trade was entered, one per closed bar: each sale bar (RSI ≥ 80, close > entry, real trades),
 * the first close ≤ floor after a sale, the first close ≤ stop. Nothing once every part for sale is sold (9 with the
 * capital back, else 10). Alerts de-duplicate these by bar time.
 */
export function exitEvents(cs: readonly Candle[], rsi: Series, t: HeldTrade, stopFrac: number, warmup = 0): ExitEvent[] {
  const px = pressPrices(t).slice(0, EXIT.parts);
  const sold = salesOf(t.entry, px);
  if (sold.n >= sold.of) return [];
  const out: ExitEvent[] = [];
  const st = firstStop(cs, t, stopPrice(t.entry, stopFrac));
  const fl = firstFloorHit(cs, t);
  const end = Math.min(st ?? Infinity, fl ?? Infinity);
  for (let j = warmup; j <= cs.length - 2; j++) {
    // the stop / Sell All bar itself is not also a sale (same priority as exitStatus and the backtest)
    if (!(cs[j].t + BAR > t.entryT && cs[j].t < end && isSellBar(cs[j], rsi[j], t.entry))) continue;
    const before = t.soldT.filter((s) => s < cs[j].t + BAR).length;
    out.push(saleAt(j, cs, rsi, t, px, before));
  }
  if (st != null && st <= end) out.push(closing('stop', st, t, px, cs));
  if (fl != null && fl <= end && fl !== st) out.push(closing('sellAll', fl, t, px, cs));
  return out.sort((a, b) => a.t - b.t);
}
