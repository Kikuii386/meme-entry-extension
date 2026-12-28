// What a held trade's owner is told (v0.8.8, owner, audit 28 Dec). The rules are core/exits.ts; here only: which card.
//  - one card per trade, the rule that is due now: Stop, then Sell all, then Sell 10%. The bars before it that nobody was
//    told about (the sender slept, Telegram was down) are decided without a card
//  - Sell 10% is due only while the last closed bar is a sale bar and Sold was not pressed after it; bars that are not due
//    any more → one line "Missed Sell 10% at 13:00–15:45"
//  - Stop / Sell all still due 15 min after the last card → a reminder, 3 at most (Settings, on)
//  - no candles since a close → Stop and Floor against the live price the scan has; no price either for 30 min → "Can't check"

import { closeSlot } from '../core/candles';
import { atOrBelow, exitEvents, floorPrice, stopPrice, type ExitEvent, type ExitStatus } from '../core/exits';
import type { Series } from '../core/indicators';
import type { Settings } from '../core/settings';
import type { Candle } from '../core/types';
import { blindCard, cantCheckCard, checkAgainCard, REMINDERS } from '../shared/alertText';
import type { HoldState } from '../shared/messages';
import { toHeld, type UserTrade } from '../shared/trades';
import { cardAlert, quietBefore } from './alerts';
import { emit, isClaimed, tellSell, told } from './outbox';
import { dueAt, sellAlert, type SellInfo } from './sellCard';
import { KEYS, safeSet } from './storage';

/** a card this long after its rule was due says so (scans run every 1–5 min) */
const LATE_SEC = 10 * 60;
export const REMIND_MS = 15 * 60_000;
const BAR = 900;
const OK_OF = { stop: 'stopOk', sellAll: 'floorOk', sell1: 'rsiOk' } as const;

interface Judged {
  cs: readonly Candle[];
  rsi: Series;
  st: ExitStatus;
  warmup: number;
  /** ms: when the candles were read */
  dataAt: number;
  /** the live price, when the scan has one */
  live: number | null;
}

export async function tellRules(t: UserTrade, j: Judged, settings: Settings): Promise<void> {
  const { cs, st } = j;
  const now = Date.now();
  const stopFrac = settings.stopPct / 100;
  const held = toHeld(t);
  const state = await told();
  const keyOf = (e: { t: number; kind: ExitEvent['kind'] }) => `${t.pair}|${e.t}|${e.kind}`;
  // one outcome per bar (v0.8.1): a warned bar closed out as "did not hold" never gets the act-now card
  const blocked = (e: ExitEvent) => isClaimed(state, `${t.pair}|${e.t}|${OK_OF[e.kind]}`);
  const quiet = (await quietBefore()) ?? -Infinity;
  const all = exitEvents(cs, j.rsi, held, stopFrac, j.warmup).filter((e) => !(keyOf(e) in state.sent) && !blocked(e));
  const open = all.filter((e) => (e.t + BAR) * 1000 >= quiet);
  const decided = all.filter((e) => !open.includes(e)).map(keyOf); // old news after a restore / a new install
  const last = cs[cs.length - 2].t;
  const slot = closeSlot(now);
  const info = (e: ExitEvent, first: number, o: Partial<SellInfo> = {}): SellInfo => {
    const late = now / 1000 - dueAt(first) > LATE_SEC;
    const close = cs.find((x) => x.t === e.t)?.c ?? cs[cs.length - 1].c;
    return {
      id: t.id, kind: e.kind, t: e.t, first, slot, sold: t.sold.length, covers: open.map(keyOf).filter((k) => k !== keyOf(e)),
      price: (late || o.remind ? j.live : null) ?? close, ...(late ? { late } : {}), rsi: e.rsi, of: e.of, keepLast: e.keepLast, ...o,
    };
  };
  const tell = (s: SellInfo) => tellSell(t.id, { a: sellAlert(t, s, stopFrac, settings.displayUnit), sell: s }, decided);

  const p = st.pending as ExitEvent | null;
  const act = open.filter((e) => e.kind !== 'sell1');
  // the stop was hit after a Sell all that is still not done: that is news too
  if (!act.length && p?.kind === 'stop' && !(keyOf(p) in state.sent) && !blocked(p) && (p.t + BAR) * 1000 >= quiet) act.push(p);
  if (act.length) {
    // Stop before Sell all, whichever closed first
    const e = p && p.kind !== 'sell1' && !blocked(p) ? p : act[act.length - 1];
    return tell(info(e, e.t));
  }
  if (p && p.kind !== 'sell1') {
    decided.push(...open.map(keyOf)); // sale bars before a stop that was told
    const d = state.box.due[t.id];
    const waits = Object.values(state.box.items).find((x) => x.sell?.id === t.id && x.sell.remind);
    const n = waits?.sell!.remind ?? (d && d.n < REMINDERS && now - d.at >= REMIND_MS ? d.n + 1 : 0);
    return settings.remindSell && n ? tell(info(p, p.t, { remind: n })) : tellSell(t.id, null, decided);
  }
  const press = Math.max(held.entryT, ...held.soldT);
  const due = open.filter((e) => e.t + BAR > press);
  if (!p || !due.length) return tellSell(t.id, null, [...decided, ...open.map(keyOf)]);
  if (closeSlot(j.dataAt) !== slot) return; // candles from before the last close cannot say what is due now
  const end = due[due.length - 1];
  if (end.t !== last) return tell({ ...info(end, due[0].t, { covers: open.map(keyOf) }), kind: 'missed' });
  let k = due.length - 1;
  while (k > 0 && due[k].t - due[k - 1].t === BAR) k--; // since when it is due without a break
  return tell(info(end, due[k].t));
}

// ---------- no candles ----------

/** heads-up at the latest this long after a close nobody could read */
export const BLIND_SEC = 5 * 60;
const BLIND_AGAIN_MS = 15 * 60_000;
export const CANT_CHECK_MS = 30 * 60_000;

/** what is known about a held pool that cannot be read (chrome.storage.local, only while that is so) */
interface Blind {
  /** first close (unix s) without candles, for a pool that was never read */
  since?: number;
  /** ms: neither candles nor a price since then; `told` = said so */
  none?: number;
  told?: boolean;
  /** ms: last heads-up from the live price, by level */
  stop?: number;
  floor?: number;
}

export async function checkBlind(t: UserTrade, readAt: number | null, live: number | null, prev: HoldState | undefined, settings: Settings): Promise<void> {
  const all = ((await chrome.storage.local.get(KEYS.blind))[KEYS.blind] ?? {}) as Record<string, Blind>;
  const was = all[t.id];
  const b: Blind = { ...was };
  const now = Date.now();
  const slot = closeSlot(now);
  if (readAt == null) b.since ??= slot * BAR;
  /** the first close the candles do not cover */
  const missed = readAt == null ? b.since! : (closeSlot(readAt) + 1) * BAR;
  // the last scan before the 5 min are over decides
  const stale = (readAt == null || closeSlot(readAt) < slot) && now / 1000 - missed >= Math.max(120, BLIND_SEC - settings.scanIntervalMin * 60);
  const name = t.symbol, ref = { chain: t.chain, pair: t.pair };
  if (!stale && readAt != null) delete b.since;
  if (stale && live == null) {
    b.none ??= now;
    if (!b.told && now - b.none >= CANT_CHECK_MS) {
      b.told = true;
      await emit(cardAlert(`${t.pair}|${b.none}|cantCheck`, cantCheckCard({ name, since: b.none }), ref, { button: true }));
    }
  } else if (b.none) {
    if (b.told) await emit(cardAlert(`${t.pair}|${b.none}|canCheck`, checkAgainCard({ name }), ref, { silent: true }));
    delete b.none;
    delete b.told;
  }
  if (stale && live != null && prev?.pending !== 'stop') {
    const stopPx = stopPrice(t.entry, settings.stopPct / 100);
    const floor = t.sold.length && prev?.pending !== 'sellAll' ? floorPrice(t.entry, t.sold[0].px) : null;
    const kind = atOrBelow(live, stopPx) ? 'stop' : floor != null && atOrBelow(live, floor) ? 'floor' : null;
    if (kind && now - (b[kind] ?? 0) >= BLIND_AGAIN_MS) {
      b[kind] = now;
      const c = blindCard({ name, chain: t.chain, supply: t.supply, unit: settings.displayUnit, kind, at: now, price: live, entry: t.entry, level: kind === 'stop' ? stopPx : floor! });
      const closeT = (Math.floor(now / 1000 / BAR) + 1) * BAR;
      await emit({ ...cardAlert(`${t.pair}|${now}|${kind}Blind`, c, ref, { button: true, barCloseT: closeT }), track: true });
    }
  }
  if (!stale) for (const k of ['stop', 'floor'] as const) if (now - (b[k] ?? 0) >= BLIND_AGAIN_MS) delete b[k];
  if (JSON.stringify(b) === JSON.stringify(was ?? {})) return;
  const { [t.id]: _old, ...rest } = all;
  await safeSet({ [KEYS.blind]: Object.keys(b).length ? { ...rest, [t.id]: b } : rest });
}
/** trades that are gone take their notes with them */
export async function pruneBlind(ids: ReadonlySet<string>): Promise<void> {
  const all = ((await chrome.storage.local.get(KEYS.blind))[KEYS.blind] ?? {}) as Record<string, Blind>;
  const keep = Object.fromEntries(Object.entries(all).filter(([id]) => ids.has(id)));
  if (Object.keys(keep).length !== Object.keys(all).length) await safeSet({ [KEYS.blind]: keep });
}
