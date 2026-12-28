// The user's own trades (v0.3 spec §5). The extension cannot see real orders: a trade exists because
// `Entered` was pressed, and changes only by `Sold 1/10`, `Edit entry`, `Edit` of a sale, `Undo` and `Closed`.
// Pure functions here; storage lives in src/background/trades.ts.

import { netReturn } from '../core/backtest';
import { COST_PCT } from '../core/settings';
import { EXIT, salesOf, type HeldTrade } from '../core/exits';

export interface SoldPress {
  /** ms epoch of the press */
  t: number;
  /** USD price at the press */
  px: number;
}

/** one step back (v0.3 spec §5: Undo = the last press, once) */
export type UndoStep = { kind: 'entered' } | { kind: 'sold' } | { kind: 'edit'; entry: number } | { kind: 'editSold'; t: number; px: number };

export interface UserTrade {
  /** uuid made at `Entered` (de-duplicates across computers) */
  id: string;
  chain: string;
  pair: string;
  symbol: string;
  /** USD price */
  entry: number;
  /** ms epoch of the `Entered` press */
  entryT: number;
  sold: SoldPress[];
  undo: UndoStep | null;
  /** token supply at Entered (market cap ÷ price) — only to show values as market cap */
  supply?: number;
  /** token address (v0.8.4): no entry alert for the same token in another pool; older trades get it looked up once */
  token?: string;
}

export interface ClosedTrade {
  id: string;
  chain: string;
  pair: string;
  symbol: string;
  entry: number;
  entryT: number;
  sold: SoldPress[];
  closedT: number;
  closePx: number;
  /** net result as a fraction (owner, 28 Nov: same formula as the backtest) */
  result: number;
}

/**
 * Net result of a trade (owner, 28 Nov): each `Sold 1/10` press = one part at its price, every other
 * part (the moonbag included) at `markPx`, `cost` (a fraction) on each leg — the backtest's formula.
 * v0.5.1: `cost` is the "Trading cost per buy or sell" setting / 100, the same as the backtest.
 * With `markPx` = the current price this is "the result if closed now".
 */
export function tradeResult(entry: number, sold: readonly SoldPress[], markPx: number, cost: number): number {
  const part = 1 / EXIT.parts;
  const n = Math.min(EXIT.parts, sold.length);
  const legs = [...sold.slice(0, n).map((s) => ({ px: s.px, frac: part })), { px: markPx, frac: (EXIT.parts - n) * part }];
  return netReturn(entry, legs, cost);
}

export const toHeld = (t: UserTrade): HeldTrade => ({
  entry: t.entry,
  entryT: t.entryT / 1000,
  soldT: t.sold.map((s) => s.t / 1000),
  soldPx: t.sold.map((s) => s.px),
  ...(t.sold.length ? { firstSalePx: t.sold[0].px } : {}),
});

export const samePair = (t: { chain: string; pair: string }, chain: string, pair: string) =>
  t.chain === chain && t.pair.toLowerCase() === pair.toLowerCase();

/** is this coin held: the same pair, or the same token in another pool of the chain (v0.8.4) */
export function heldTrade(
  trades: readonly Pick<UserTrade, 'chain' | 'pair' | 'token' | 'symbol'>[], c: { chain: string; pair?: string; token?: string | null },
): Pick<UserTrade, 'chain' | 'pair' | 'token' | 'symbol'> | null {
  const same = (a?: string | null, b?: string | null) => !!a && !!b && a.toLowerCase() === b.toLowerCase();
  return trades.find((t) => t.chain === c.chain && (same(t.pair, c.pair) || same(t.token, c.token))) ?? null;
}
export const HELD_TEXT = 'Already in Holding';

/** the silent "Sold n/9" (or n/10) confirmation key: with the press time, so Undo then Sold again is confirmed again (owner, 1 Dec) */
export const soldAlertKey = (t: { pair: string; id: string }, n: number, at: number) => `${t.pair}|${t.id}|sold${n}|${at}`;

/**
 * One open trade per pair (owner, 1 Dec). Two computers pressing Entered within seconds both write a trade before
 * sync shows them the other one: the earlier press is kept (entry, time, id) and the later trade's Sold presses
 * are added to it (by press time, at most 10). Pure: `merges` says what to write and what to remove.
 */
export function mergeOpenTrades(list: readonly UserTrade[]): { trades: UserTrade[]; merges: { keep: UserTrade; drop: UserTrade[] }[] } {
  const groups = new Map<string, UserTrade[]>();
  for (const t of list) {
    const k = `${t.chain}|${t.pair.toLowerCase()}`;
    groups.set(k, [...(groups.get(k) ?? []), t]);
  }
  const trades: UserTrade[] = [];
  const merges: { keep: UserTrade; drop: UserTrade[] }[] = [];
  for (const g of groups.values()) {
    const sorted = g.slice().sort((a, b) => a.entryT - b.entryT || (a.id < b.id ? -1 : 1));
    const [first, ...rest] = sorted;
    if (!rest.length) {
      trades.push(first);
      continue;
    }
    const byT = new Map<number, SoldPress>();
    for (const t of sorted) for (const s of t.sold) if (!byT.has(s.t)) byT.set(s.t, s);
    const sold = [...byT.values()].sort((a, b) => a.t - b.t).slice(0, EXIT.parts);
    const keep = { ...first, sold, undo: sold.length === first.sold.length ? first.undo : null };
    trades.push(keep);
    merges.push({ keep, drop: rest });
  }
  return { trades: trades.sort((a, b) => a.entryT - b.entryT), merges };
}

const pos = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null);
const str = (v: unknown) => (typeof v === 'string' ? v : '');

function normSold(v: unknown): SoldPress[] {
  if (!Array.isArray(v)) return [];
  const out: SoldPress[] = [];
  for (const x of v) {
    const r = (x && typeof x === 'object' ? x : {}) as Record<string, unknown>;
    const t = pos(r.t), px = pos(r.px);
    if (t && px) out.push({ t, px });
  }
  return out.slice(0, EXIT.parts);
}

function normUndo(v: unknown): UndoStep | null {
  const r = (v && typeof v === 'object' ? v : null) as Record<string, unknown> | null;
  if (!r) return null;
  if (r.kind === 'entered' || r.kind === 'sold') return { kind: r.kind };
  if (r.kind === 'edit' && pos(r.entry)) return { kind: 'edit', entry: pos(r.entry)! };
  if (r.kind === 'editSold' && pos(r.t) && pos(r.px)) return { kind: 'editSold', t: pos(r.t)!, px: pos(r.px)! };
  return null;
}

/** A stored trade → a valid one, or null when it can't be used. */
export function normalizeTrade(x: unknown): UserTrade | null {
  const r = (x && typeof x === 'object' ? x : null) as Record<string, unknown> | null;
  if (!r) return null;
  const id = str(r.id), chain = str(r.chain), pair = str(r.pair);
  const entry = pos(r.entry), entryT = pos(r.entryT);
  if (!id || !chain || !pair || !entry || !entryT) return null;
  const supply = pos(r.supply), token = str(r.token);
  return { id, chain, pair, symbol: str(r.symbol) || '?', entry, entryT, sold: normSold(r.sold), undo: normUndo(r.undo), ...(supply ? { supply } : {}), ...(token ? { token } : {}) };
}

export function normalizeClosed(x: unknown): ClosedTrade | null {
  const t = normalizeTrade(x);
  const r = x as Record<string, unknown>;
  const closedT = pos(r?.closedT), closePx = pos(r?.closePx);
  if (!t || !closedT || !closePx) return null;
  const { undo: _u, ...rest } = t;
  // a closed trade keeps the result it stored (v0.5.1: no recompute); only a record without one gets the default cost
  const result = typeof r.result === 'number' && Number.isFinite(r.result) ? r.result : tradeResult(t.entry, t.sold, closePx, COST_PCT.def / 100);
  return { ...rest, closedT, closePx, result };
}

// ---------- presses (pure; each returns the new trade, or an error message) ----------

export type PressResult = { trade: UserTrade | null } | { error: string };

export function pressEntered(p: { id: string; chain: string; pair: string; symbol: string; entry: number; at: number; supply?: number | null; token?: string | null }): PressResult {
  if (!pos(p.entry)) return { error: 'Entry price' };
  const supply = pos(p.supply);
  return { trade: { id: p.id, chain: p.chain, pair: p.pair, symbol: p.symbol, entry: p.entry, entryT: p.at, sold: [], undo: { kind: 'entered' }, ...(supply ? { supply } : {}), ...(p.token ? { token: p.token } : {}) } };
}

export function pressSold(t: UserTrade, px: number, at: number): PressResult {
  // 10 parts for sale while the capital is short, 9 once it is back (v0.6.0)
  const s = salesOf(t.entry, t.sold.map((x) => x.px));
  if (s.n >= s.of) return { error: `Sold ${s.n}/${s.of}` };
  if (!pos(px)) return { error: 'Price' };
  return { trade: { ...t, sold: [...t.sold, { t: at, px }], undo: { kind: 'sold' } } };
}

export function pressEdit(t: UserTrade, entry: number): PressResult {
  if (!pos(entry)) return { error: 'Entry price' };
  return { trade: { ...t, entry, undo: { kind: 'edit', entry: t.entry } } };
}

/** the price of one Sold press corrected (v0.8.5); found by its press time, which stays */
export function pressEditSold(t: UserTrade, soldT: number, px: number): PressResult {
  if (!pos(px)) return { error: 'Price' };
  const old = t.sold.find((s) => s.t === soldT);
  if (!old) return { error: 'Sale not found' };
  if (old.px === px) return { trade: t };
  return { trade: { ...t, sold: t.sold.map((s) => (s === old ? { ...s, px } : s)), undo: { kind: 'editSold', t: soldT, px: old.px } } };
}

/** Undo the last press once; undoing `Entered` removes the trade (trade: null). */
export function pressUndo(t: UserTrade): PressResult {
  const u = t.undo;
  if (!u) return { error: 'Nothing to undo' };
  if (u.kind === 'entered') return { trade: null };
  if (u.kind === 'sold') return { trade: { ...t, sold: t.sold.slice(0, -1), undo: null } };
  if (u.kind === 'editSold') return { trade: { ...t, sold: t.sold.map((s) => (s.t === u.t ? { ...s, px: u.px } : s)), undo: null } };
  return { trade: { ...t, entry: u.entry, undo: null } };
}

/** `cost` = the "Trading cost per buy or sell" setting / 100 at the moment of the press; the result is stored */
export function pressClosed(t: UserTrade, px: number, at: number, cost: number): ClosedTrade | { error: string } {
  if (!pos(px)) return { error: 'Price' };
  const { undo: _u, ...rest } = t;
  return { ...rest, closedT: at, closePx: px, result: tradeResult(t.entry, t.sold, px, cost) };
}

// ---------- recently closed buffer in sync (v0.3 spec §8) ----------
// Closing puts a short copy in sync (`rc:<id>`, at most 50, oldest dropped); every computer merges the
// buffer into its own full history (by tradeId). No import / export.

export const RECENT_PREFIX = 'rc:';
export const RECENT_MAX = 50;

/** short form for sync (8 KB per key, 100 KB in all) */
export function toCompact(c: ClosedTrade): Record<string, unknown> {
  return { i: c.id, c: c.chain, p: c.pair, s: c.symbol, e: c.entry, et: c.entryT, so: c.sold.map((x) => [x.t, x.px]), ct: c.closedT, cp: c.closePx, r: c.result };
}

export function fromCompact(x: unknown): ClosedTrade | null {
  const r = (x && typeof x === 'object' ? x : {}) as Record<string, unknown>;
  const sold = Array.isArray(r.so) ? r.so.map((v) => (Array.isArray(v) ? { t: v[0], px: v[1] } : null)) : [];
  return normalizeClosed({ id: r.i, chain: r.c, pair: r.p, symbol: r.s, entry: r.e, entryT: r.et, sold, closedT: r.ct, closePx: r.cp, result: r.r });
}

/** Pure: the local history with every buffered trade it does not have yet, oldest first. */
export function mergeHistory(history: ClosedTrade[], buffer: ClosedTrade[]): ClosedTrade[] {
  const ids = new Set(history.map((c) => c.id));
  const out = [...history];
  for (const c of buffer) if (!ids.has(c.id)) {
    out.push(c);
    ids.add(c.id);
  }
  return out.sort((a, b) => a.closedT - b.closedT);
}
