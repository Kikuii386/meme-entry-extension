// Storage of the user's trades: one key per open trade (`trade:<id>`), closed trades in one list.
// Every press goes through here (one writer, serialised), so two quick presses can't lose one.

import {
  normalizeClosed, normalizeTrade, pressClosed, pressEdit, pressEntered, pressSold, pressUndo, samePair,
  type ClosedTrade, type PressResult, type UserTrade,
} from '../shared/trades';
import type { PairRef } from '../shared/messages';
import { KEYS, safeSet } from './storage';

export const TRADE_PREFIX = 'trade:';
const area = () => chrome.storage.local;

let chain: Promise<unknown> = Promise.resolve();
function locked<T>(fn: () => Promise<T>): Promise<T> {
  const run = chain.then(fn, fn);
  chain = run.catch(() => undefined);
  return run;
}

export async function openTrades(): Promise<UserTrade[]> {
  const all = (await area().get(null)) as Record<string, unknown>;
  const out: UserTrade[] = [];
  for (const [k, v] of Object.entries(all)) {
    if (!k.startsWith(TRADE_PREFIX)) continue;
    const t = normalizeTrade(v);
    if (t && `${TRADE_PREFIX}${t.id}` === k) out.push(t);
  }
  return out.sort((a, b) => a.entryT - b.entryT);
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
  if (r.trade) await safeSet({ [key]: r.trade });
  else await area().remove(key);
  return r.trade;
}

export type TradeAction =
  | { kind: 'enter'; ref: PairRef; symbol: string; entry: number }
  | { kind: 'sold'; id: string; px: number }
  | { kind: 'edit'; id: string; entry: number }
  | { kind: 'undo'; id: string }
  | { kind: 'close'; id: string; px: number };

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
        return { trade: await write(id, pressEntered({ id, chain: a.ref.chain, pair: a.ref.pair, symbol: a.symbol, entry: a.entry, at: now })) };
      }
      case 'sold':
        return { trade: await write(a.id, pressSold(await getTrade(a.id), a.px, now)) };
      case 'edit':
        return { trade: await write(a.id, pressEdit(await getTrade(a.id), a.entry)) };
      case 'undo':
        return { trade: await write(a.id, pressUndo(await getTrade(a.id))) };
      case 'close': {
        const t = await getTrade(a.id);
        const c = pressClosed(t, a.px, now);
        if ('error' in c) throw new Error(c.error);
        const hist = await closedTrades();
        if (!hist.some((x) => x.id === c.id)) hist.push(c);
        await safeSet({ [KEYS.history]: hist });
        await area().remove(`${TRADE_PREFIX}${t.id}`);
        return { trade: null, closed: c };
      }
    }
  });
}
