// Storage of the user's trades (v0.3 spec §8): one sync key per open trade (`trade:<id>`); closed trades
// in a full local history plus a short synced buffer (`rc:<id>`, ≤ 50) that every computer merges.
// Every press goes through here (one writer per computer, serialised), so two quick presses can't lose one.
// Two computers pressing at once: the last write wins (chrome.storage.sync).

import { logError } from './errlog';
import { frozenCopy } from './mirror';
import {
  fromCompact, mergeHistory, mergeOpenTrades, normalizeClosed, normalizeTrade, pressClosed, pressEdit, pressEditSold, pressEntered, pressSold, pressUndo, RECENT_MAX,
  RECENT_PREFIX, samePair, toCompact, type ClosedTrade, type PressResult, type UserTrade,
} from '../shared/trades';
import type { PairRef } from '../shared/messages';
import { KEYS, loadSettings, safeSet, syncSet } from './storage';

export const TRADE_PREFIX = 'trade:';
const area = () => chrome.storage.sync;

let chain: Promise<unknown> = Promise.resolve();
function locked<T>(fn: () => Promise<T>): Promise<T> {
  const run = chain.then(fn, fn);
  chain = run.catch(() => undefined);
  return run;
}

async function storedTrades(also: Record<string, unknown> | null = null): Promise<UserTrade[]> {
  const all = { ...also, ...((await area().get(null)) as Record<string, unknown>) };
  const out: UserTrade[] = [];
  for (const [k, v] of Object.entries(all)) {
    if (!k.startsWith(TRADE_PREFIX)) continue;
    const t = normalizeTrade(v);
    if (t && `${TRADE_PREFIX}${t.id}` === k) out.push(t);
  }
  return out.sort((a, b) => a.entryT - b.entryT);
}

/** the open trades, one per pair (two trades on one pair from two computers are shown merged — see mergeOpenTrades) */
export async function openTrades(): Promise<UserTrade[]> {
  return mergeOpenTrades(await storedTrades(await frozenCopy())).trades; // while sync is wiped, the copy too (v0.8.9)
}

/**
 * Two computers pressed Entered on the same pair within seconds (owner, 1 Dec): keep the first press, add the other
 * trade's Sold presses to it, remove the other trade, and note it in Diagnostics. Run when trades change in sync;
 * every computer computes the same result, so doing it twice is harmless.
 */
export function persistTradeMerges(): Promise<number> {
  return locked(async () => {
    const { merges } = mergeOpenTrades(await storedTrades());
    for (const m of merges) {
      await syncSet({ [`${TRADE_PREFIX}${m.keep.id}`]: m.keep });
      await area().remove(m.drop.map((t) => `${TRADE_PREFIX}${t.id}`));
      void logError('trades', `Two open trades on ${m.keep.symbol} (Entered on two computers): kept the first press`, `${m.drop.length} merged`);
    }
    return merges.length;
  });
}

/** v0.8.2: the pool address of an open trade replaced by the canonical one (id, presses and history stay) */
export function retargetTrade(id: string, pair: string): Promise<boolean> {
  return locked(async () => {
    const key = `${TRADE_PREFIX}${id}`;
    const t = normalizeTrade((await area().get(key))[key]);
    if (!t || t.pair === pair) return false;
    await syncSet({ [key]: { ...t, pair } });
    return true;
  });
}

/** v0.8.4: token addresses for trades entered before they were stored, by trade id */
export function setTradeTokens(tokens: ReadonlyMap<string, string>): Promise<void> {
  if (!tokens.size) return Promise.resolve();
  return locked(async () => {
    const set: Record<string, unknown> = {};
    for (const t of await storedTrades()) if (!t.token && tokens.has(t.id)) set[`${TRADE_PREFIX}${t.id}`] = { ...t, token: tokens.get(t.id) };
    await syncSet(set);
  });
}

export async function tradeFor(ref: PairRef): Promise<UserTrade | null> {
  return (await openTrades()).find((t) => samePair(t, ref.chain, ref.pair)) ?? null;
}

export async function closedTrades(): Promise<ClosedTrade[]> {
  const r = await chrome.storage.local.get(KEYS.history);
  const list = Array.isArray(r[KEYS.history]) ? (r[KEYS.history] as unknown[]) : [];
  return list.map(normalizeClosed).filter((x): x is ClosedTrade => !!x);
}

async function getTrade(id: string): Promise<UserTrade> {
  const key = `${TRADE_PREFIX}${id}`;
  const t = normalizeTrade((await area().get(key))[key]);
  if (!t) throw new Error('ไม่พบไม้นี้ — อาจถูกปิดจากเครื่องอื่นแล้ว');
  return t;
}

async function write(id: string, r: PressResult): Promise<UserTrade | null> {
  if ('error' in r) throw new Error(r.error);
  const key = `${TRADE_PREFIX}${id}`;
  if (r.trade) await syncSet({ [key]: r.trade });
  else await area().remove(key);
  return r.trade;
}

export type TradeAction =
  | { kind: 'enter'; ref: PairRef; symbol: string; entry: number; supply?: number | null; token?: string | null }
  | { kind: 'sold'; id: string; px: number }
  | { kind: 'edit'; id: string; entry: number }
  /** the price of the Sold press made at `t` (v0.8.5) */
  | { kind: 'editSold'; id: string; t: number; px: number }
  | { kind: 'undo'; id: string }
  /** `rewatch: false` = Watching is full and the user chose to drop the coin (v0.3 spec §8.5) */
  | { kind: 'close'; id: string; px: number; rewatch?: boolean };

export interface TradeOutcome {
  trade: UserTrade | null;
  closed?: ClosedTrade;
}

export function applyTrade(a: TradeAction, now = Date.now()): Promise<TradeOutcome> {
  return locked(async () => {
    switch (a.kind) {
      case 'enter': {
        if (await tradeFor(a.ref)) throw new Error('มีไม้ที่ถืออยู่ในเหรียญนี้แล้ว');
        const id = crypto.randomUUID();
        return { trade: await write(id, pressEntered({ id, chain: a.ref.chain, pair: a.ref.pair, symbol: a.symbol, entry: a.entry, at: now, supply: a.supply, token: a.token })) };
      }
      case 'sold':
        return { trade: await write(a.id, pressSold(await getTrade(a.id), a.px, now)) };
      case 'edit':
        return { trade: await write(a.id, pressEdit(await getTrade(a.id), a.entry)) };
      case 'editSold':
        return { trade: await write(a.id, pressEditSold(await getTrade(a.id), a.t, a.px)) };
      case 'undo':
        return { trade: await write(a.id, pressUndo(await getTrade(a.id))) };
      case 'close': {
        const t = await getTrade(a.id);
        const c = pressClosed(t, a.px, now, (await loadSettings()).costPerLegPct / 100);
        if ('error' in c) throw new Error(c.error);
        const hist = await closedTrades();
        if (!hist.some((x) => x.id === c.id)) hist.push(c);
        await safeSet({ [KEYS.history]: hist });
        await syncSet({ [`${RECENT_PREFIX}${c.id}`]: toCompact(c) });
        await trimRecent();
        await area().remove(`${TRADE_PREFIX}${t.id}`);
        return { trade: null, closed: c };
      }
    }
  });
}

/** the synced buffer of recently closed trades */
export async function recentClosed(): Promise<ClosedTrade[]> {
  const all = (await area().get(null)) as Record<string, unknown>;
  return Object.entries(all).filter(([k]) => k.startsWith(RECENT_PREFIX)).map(([, v]) => fromCompact(v)).filter((x): x is ClosedTrade => !!x);
}

/** keep the newest 50 (oldest drop out) */
export async function trimRecent(): Promise<void> {
  const list = (await recentClosed()).sort((a, b) => b.closedT - a.closedT);
  const drop = list.slice(RECENT_MAX).map((c) => `${RECENT_PREFIX}${c.id}`);
  if (drop.length) await area().remove(drop);
}

/** restore: closed trades from a backup into this computer's full history (by tradeId, no duplicates) */
export function addToHistory(list: ClosedTrade[]): Promise<number> {
  return locked(async () => {
    const hist = await closedTrades();
    const merged = mergeHistory(hist, list);
    if (merged.length !== hist.length) await safeSet({ [KEYS.history]: merged });
    return merged.length - hist.length;
  });
}

/** merge trades closed on other computers into this computer's full history (by tradeId) */
export function mergeRecentIntoHistory(): Promise<number> {
  return locked(async () => {
    const hist = await closedTrades();
    const merged = mergeHistory(hist, await recentClosed());
    if (merged.length !== hist.length) await safeSet({ [KEYS.history]: merged });
    return merged.length - hist.length;
  });
}

