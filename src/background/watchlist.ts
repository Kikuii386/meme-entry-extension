// Watchlist: add / edit, background scans on chrome.alarms, notifications.
// MV3 rules (SPEC "Stability requirements"): every piece of progress lives in
// chrome.storage, every handler can run twice without double effects:
//  - bulk add keeps its pending inputs in storage and resumes after a worker restart
//  - adding is de-duplicated by pool id / token
//  - setup alerts are de-duplicated by `setup@candleTime` (stored before notifying)
//  - price alerts are cleared in the same write that queues the notification
//  - notification ids are derived from the alert, so a repeat replaces instead of duplicating

import { needsCanonical } from '../core/address';
import { fmtPrice } from '../core/format';
import { parseMany, parsePairLinks, type ParsedInput } from '../core/parse';
import { safetySummary } from '../core/safety';
import { DEFAULT_SETTINGS, type Settings } from '../core/settings';
import { analyzeChart, bkkDay, entryWarning, THIN_TEXT, TOO_DEEP_TEXT } from '../core/strategy';
import { fmtSignedPct, supplyOf, type DisplayUnit } from '../core/format';
import { closeSlot, liveSeries, withLivePrice } from '../core/candles';
import { atOrBelow, EXIT, exitStatus, isSellBar, liveWarmup, RSI_WARMUP_BARS, type PendingKind, type WarnKind } from '../core/exits';
import type { HoldState } from '../shared/messages';
import { rsiTraded } from '../core/indicators';
import {
  CANDLES_LINE, closedOutCard, entryCard, entryOpenCard, entryReachedCard, floorReachedCard, rsiReachedCard, safetyLine, stopReachedCard,
} from '../shared/alertText';
import { HELD_TEXT, heldTrade, toHeld, type UserTrade } from '../shared/trades';
import { cardAlert, type Alert } from './alerts';
import { emit, wasClaimed, wasSent } from './outbox';
import { checkBlind, pruneBlind, tellRules } from './sells';
import { openTrades, retargetTrade, setTradeTokens } from './trades';
import type { Priority } from './queue';
import type { Candle, DexPair } from '../core/types';
import type { PairRef } from '../shared/messages';
import {
  chartsPerCycle, joinItems, MAX_WL, normalizeItem, normalizeMeta, planCharts, splitItem, WATCH_PREFIX,
  type AlertLogEntry, type BulkProgress, type WatchDef, type WatchItem, type WlMeta,
} from '../shared/watch';
import { lookupCanonical } from './address';
import { frozenCopy } from './mirror';
import { fetchCandles, fetchPairs, isWholeHistory, pruneStoredCandles, requestCounts, storedCandles } from './api';
import type { Fresh } from './cache';
import { runSafety } from './analyze';
import { PUBLISH_EVERY_MS, SHARE_STALE_MS } from '../shared/share';
import { isScanner, publish, publishedAt } from './share';
import { flushNet } from './netstats';
import { logError } from './errlog';
import { errMsg, HttpError, isRetryable } from './http';
import { ALERT_LOG_MAX, KEYS, loadSettings, safeSet, syncSet } from './storage';

export const ALARM = 'wl-scan';

// ---------- storage with an async mutex (scan and UI edits interleave inside one worker) ----------

let chain: Promise<unknown> = Promise.resolve();
function locked<T>(fn: () => Promise<T>): Promise<T> {
  const run = chain.then(fn, fn);
  chain = run.catch(() => undefined);
  return run;
}

/**
 * What a scan cycle found out, not written yet (v0.8.8: it was 250 of the 342 writes per 15 min): one write at the end of
 * the cycle, or at once with a sell state, a signal or an edit. Read through getList / holdStates; if the worker dies
 * first, the next cycle works it out again from the stored candles.
 */
let laterState: Record<string, unknown> | null = null;
let laterHold: Record<string, HoldState> | null = null;

/** the list: what the user chose (sync, one key per coin) joined with this computer's scan state */
export async function getList(): Promise<WatchItem[]> {
  const all = { ...(await frozenCopy()), ...((await chrome.storage.sync.get(null)) as Record<string, unknown>) };
  const defs = Object.entries(all).filter(([k]) => k.startsWith(WATCH_PREFIX)).map(([, v]) => v);
  const st = laterState ?? (await chrome.storage.local.get(KEYS.watchState))[KEYS.watchState];
  return joinItems(defs, st && typeof st === 'object' ? (st as Record<string, unknown>) : {});
}
export async function getMeta(): Promise<WlMeta> {
  const r = await chrome.storage.local.get(KEYS.wlMeta);
  return normalizeMeta(r[KEYS.wlMeta]);
}
/** run `fn` on the list, then write back: changed coins to sync (by key), the scan state to local (`later`: with the cycle) */
function mutate<T>(fn: (list: WatchItem[]) => T, later: (out: T) => boolean = () => false): Promise<T> {
  return locked(async () => {
    const list = await getList();
    const before = new Map(list.map((w) => [w.id, JSON.stringify(splitItem(w).def)]));
    const out = fn(list);
    const set: Record<string, unknown> = {};
    const state: Record<string, unknown> = {};
    for (const w of list) {
      const { def, state: st } = splitItem(w);
      if (before.get(w.id) !== JSON.stringify(def)) set[`${WATCH_PREFIX}${w.id}`] = def;
      state[w.id] = st;
    }
    const gone = [...before.keys()].filter((id) => !list.some((w) => w.id === id)).map((id) => `${WATCH_PREFIX}${id}`);
    await syncSet(set);
    if (gone.length) await chrome.storage.sync.remove(gone);
    if (later(out)) {
      laterState = state;
      return out;
    }
    await safeSet({ [KEYS.watchState]: state });
    laterState = null;
    await syncAlarm(list.length);
    return out;
  });
}
/** restore: add backed-up coins (already de-duplicated by pair and capped by planRestore), scan state fresh */
export async function restoreWatch(defs: WatchDef[]): Promise<number> {
  const trades = await openTrades();
  return mutate((list) => {
    let n = 0;
    for (const d of defs) {
      if (heldTrade(trades, d)) continue; // held coins are not watched (v0.8.4)
      if (list.length >= MAX_WL) break;
      const k = `${d.chain}:${d.pair.toLowerCase()}`;
      if (list.some((w) => w.id === d.id || `${w.chain}:${w.pair.toLowerCase()}` === k)) continue;
      const w = normalizeItem({ ...d, status: 'รอสแกน', checked: null, sig: null });
      if (!w) continue;
      list.push(w);
      n++;
    }
    return n;
  });
}

function patchMeta(p: Partial<WlMeta> | ((m: WlMeta) => Partial<WlMeta>)): Promise<void> {
  return locked(async () => {
    const m = await getMeta();
    await safeSet({ [KEYS.wlMeta]: { ...m, ...(typeof p === 'function' ? p(m) : p) } });
  });
}
/** the end of a cycle: everything it kept back, in one write */
function writeCycle(p: Partial<WlMeta> | null): Promise<void> {
  return locked(async () => {
    const set = {
      ...(laterState ? { [KEYS.watchState]: laterState } : {}), ...(laterHold ? { [KEYS.holdState]: laterHold } : {}),
      ...(p ? { [KEYS.wlMeta]: { ...(await getMeta()), ...p } } : {}),
    };
    if (Object.keys(set).length) await safeSet(set);
    laterState = laterHold = null;
  });
}
const patchBulk = (fn: (b: BulkProgress) => BulkProgress) => patchMeta((m) => (m.bulk ? { bulk: fn(m.bulk) } : {}));

/**
 * Runs at every service-worker start: flags left "running" belong to a worker that was killed
 * (only one worker instance exists at a time), so clear them and resume unfinished work.
 */
export async function recoverAfterRestart(): Promise<void> {
  const m = await getMeta();
  if (m.scanning) await patchMeta({ scanning: false, scanStatus: 'สแกนรอบก่อนถูกขัดจังหวะ — จะสแกนใหม่รอบหน้า' });
  if (m.bulk?.pending.length) void processBulk();
  else if (m.bulk?.running) await patchBulk((b) => ({ ...b, running: false, current: '' }));
  await syncAlarm();
}

// ---------- canonical addresses (v0.8.2) ----------

const isEvmAddr = (a: string) => /^0x/i.test(a);

function retargetWatch(id: string, pair: string): Promise<void> {
  return mutate((list) => {
    const w = list.find((x) => x.id === id);
    if (w) w.pair = pair; // the id stays: nothing keyed by it moves
  });
}

/**
 * Migration (owner, 24 Dec): every stored trade and watched coin on a non-EVM chain whose address is all lower case is
 * looked up on Dexscreener and gets the canonical pairAddress (ids, presses and history stay). Returns how many changed.
 */
export async function repairAddresses(): Promise<number> {
  let n = 0;
  for (const t of await openTrades()) {
    if (!needsCanonical(t.chain, t.pair)) continue;
    const c = await lookupCanonical(t.chain, t.pair, 'high');
    if (c && c !== t.pair && (await retargetTrade(t.id, c))) n++;
  }
  for (const w of await getList()) {
    if (!needsCanonical(w.chain, w.pair)) continue;
    const c = await lookupCanonical(w.chain, w.pair, 'low');
    if (c && c !== w.pair) {
      await retargetWatch(w.id, c);
      n++;
    }
  }
  if (n) void logError('migration', `ที่อยู่ pool ตัวพิมพ์เล็ก → ที่อยู่จริงจาก Dexscreener ${n} รายการ`);
  return n;
}

/** candles of a pool, when they were read, and its (maybe repaired) address */
type PoolRead = Fresh<Candle[]> & { pair: string };

/**
 * Trades entered before v0.8.4 have no token address: looked up on Dexscreener (one batch per chain) until each has one.
 * `live`: pairs a scan has just read.
 */
export async function fillTradeTokens(live?: ReadonlyMap<string, DexPair>): Promise<void> {
  const missing = (await openTrades()).filter((t) => !t.token);
  if (!missing.length) return;
  const pairs = live ?? (await livePairs(missing));
  const found = new Map<string, string>();
  for (const t of missing) {
    const token = pairs.get(poolKey(t.chain, t.pair))?.baseToken.address;
    if (token) found.set(t.id, token);
  }
  await setTradeTokens(found);
}

/** a coin that is held does not belong in Watching (v0.8.4): removed, and noted in Diagnostics with when it was added */
export async function dropHeldWatching(): Promise<number> {
  const trades = await openTrades();
  if (!trades.length) return 0;
  const bad = (await getList()).filter((w) => heldTrade(trades, w));
  if (!bad.length) return 0;
  const ids = new Set(bad.map((w) => w.id));
  await mutate((list) => void list.splice(0, list.length, ...list.filter((w) => !ids.has(w.id))));
  for (const w of bad) void logError('watchlist', `Held coin found in Watching: ${w.name}`, `added ${new Date(w.addedAt).toISOString()} · ${w.id}`);
  return bad.length;
}

/** Entered: every watched pool of that token leaves Watching */
export function unwatchToken(c: { chain: string; pair: string; token?: string | null }): Promise<void> {
  return mutate((list) => void list.splice(0, list.length, ...list.filter((w) => !heldTrade([{ ...c, symbol: '', token: c.token ?? undefined }], w))));
}

/**
 * Candles for a stored pool. GeckoTerminal answers 404 for an address it does not know — a lower-cased Solana address
 * for one: look it up on Dexscreener once, store the canonical address (`fix`) and read again. EVM pools are never
 * looked up; an address Dexscreener does not change is not read twice.
 */
async function readCandles(
  chainId: string, pair: string, priority: Priority, fresh: boolean, fix: (canon: string) => Promise<unknown>, retry429 = true,
  need: { keep?: number; from?: number } = {},
): Promise<PoolRead> {
  try {
    return { ...(await fetchCandles(chainId, pair, '15m', priority, fresh, retry429, need)), pair };
  } catch (e) {
    if (!(e instanceof HttpError) || e.status !== 404 || isEvmAddr(pair)) throw e;
    const canon = await lookupCanonical(chainId, pair, priority);
    if (!canon || canon === pair) throw e;
    await fix(canon);
    return { ...(await fetchCandles(chainId, canon, '15m', priority, fresh, retry429, need)), pair: canon };
  }
}

// ---------- alarms ----------

export async function syncAlarm(count?: number, settings?: Settings): Promise<void> {
  // held trades are scanned too (their stop and sell rules), with or without a watchlist; only the scanner computer
  // ("Send from this computer") has the alarm (v0.8.3)
  const n = (await isScanner()) ? (count ?? (await getList()).length) + (await openTrades()).length : 0;
  if (!n) {
    await chrome.alarms.clear(ALARM);
    return;
  }
  const s = settings ?? (await loadSettings());
  const cur = await chrome.alarms.get(ALARM);
  if (!cur || cur.periodInMinutes !== s.scanIntervalMin) {
    await chrome.alarms.create(ALARM, { periodInMinutes: s.scanIntervalMin, delayInMinutes: cur ? s.scanIntervalMin : 0.1 });
  }
}

// ---------- notifications ----------

/** `key` identifies the alert (e.g. setup@candleTime); the same key → the same notification id. */
export function notificationId(ref: PairRef | undefined, key: string): string {
  const clean = (x: string) => x.replace(/\|/g, '/');
  return `wl|${ref ? `${clean(ref.chain)}|${clean(ref.pair)}` : '-|-'}|${clean(key)}`;
}

export async function notify(title: string, body: string, ref: PairRef | undefined, key: string): Promise<void> {
  try {
    await chrome.notifications.create(notificationId(ref, key), { type: 'basic', iconUrl: 'icons/icon128.png', title, message: body, priority: 2 });
  } catch (e) {
    void logError('notifications', e);
  }
  await locked(async () => {
    const r = await chrome.storage.local.get(KEYS.log);
    const log = (Array.isArray(r[KEYS.log]) ? r[KEYS.log] : []) as AlertLogEntry[];
    log.unshift({ at: Date.now(), title, body });
    await safeSet({ [KEYS.log]: log.slice(0, ALERT_LOG_MAX) });
  }).catch((e) => void logError('notifications', e));
}

export function onNotificationClick(id: string): void {
  const [kind, chainId, pair] = id.split('|');
  if (kind === 'wl' && chainId && pair && chainId !== '-') {
    void chrome.tabs.create({ url: `https://dexscreener.com/${encodeURIComponent(chainId)}/${encodeURIComponent(pair)}` });
  }
  void chrome.notifications.clear(id);
}

// ---------- add / edit ----------

function makeItem(pair: DexPair): WatchItem {
  const price = Number(pair.priceUsd);
  return {
    id: `${pair.chainId}:${pair.pairAddress}`,
    chain: pair.chainId,
    pair: pair.pairAddress,
    token: pair.baseToken.address,
    symbol: pair.baseToken.symbol,
    name: `${pair.baseToken.symbol}/${pair.quoteToken?.symbol ?? '?'}`,
    created: pair.pairCreatedAt ?? null,
    setup: true,
    last: Number.isFinite(price) && price > 0 ? price : null,
    ch24: pair.priceChange?.h24 ?? null,
    safe: null,
    safeNote: '',
    status: 'รอสแกน',
    hot: false,
    lastSetup: null,
    checked: null,
    addedAt: Date.now(),
    sig: null,
    buyBelow: null,
    deep: false,
    supply: supplyOf(pair),
    safeAt: Date.now(),
    entryCheck: null,
  };
}

type AddOutcome = { kind: 'added' | 'dup' | 'full' | 'held'; symbol: string };

const SAFETY_FAIL_STATUS = '❌ ไม่ผ่านความปลอดภัย — ไม่สแกนกราฟ';
/** the scan rechecks a coin whose safety is not known (not pass, not fail) at most this often (v0.7.3) */
export const SAFETY_RECHECK_MS = 6 * 3600_000;
/** safety rechecks in one cycle (two Dexscreener calls each) */
const SAFETY_PER_CYCLE = 10;

type SafetyPatch = Pick<WatchItem, 'safe' | 'safeNote' | 'safeAt'>;
/**
 * The six filters again for a watched coin (v0.7.3, owner 3 Dec — CASHCAT; every coin since v0.8.4): what was true at
 * Add need not be true now. A failed read keeps the old answer (still unknown) but counts as a check for the 6 h spacing.
 */
async function recheckSafety(w: WatchItem, settings: Settings): Promise<SafetyPatch> {
  const at = Date.now();
  try {
    const { safety } = await runSafety({ type: 'pair', chain: w.chain, addr: w.pair }, settings, 'low');
    return { ...safetySummary(safety), safeAt: at };
  } catch (e) {
    void logError('watchlist: safety recheck', e, w.symbol);
    return { safe: w.safe, safeNote: w.safeNote, safeAt: at };
  }
}
function applySafety(x: WatchItem, p: SafetyPatch): void {
  x.safe = p.safe;
  x.safeNote = p.safeNote;
  x.safeAt = p.safeAt;
  if (p.safe === 'fail') {
    x.status = SAFETY_FAIL_STATUS;
    x.hot = false;
    x.entryCheck = null;
    x.entryWarn = null;
  }
}

async function addOne(inp: ParsedInput, settings: Settings): Promise<AddOutcome> {
  const { ctx, safety } = await runSafety(inp, settings, 'low');
  const item = makeItem(ctx.pair);
  if (heldTrade(await openTrades(), item)) return { kind: 'held', symbol: item.symbol };
  Object.assign(item, safetySummary(safety));
  if (item.safe === 'fail') item.status = SAFETY_FAIL_STATUS;
  return mutate((list): AddOutcome => {
    if (list.some((w) => w.id === item.id || (item.token && w.token === item.token))) return { kind: 'dup', symbol: item.symbol };
    if (list.length >= MAX_WL) return { kind: 'full', symbol: item.symbol };
    list.push(item);
    return { kind: 'added', symbol: item.symbol };
  });
}

export type AddResult = { message: string; kind: 'added' | 'dup' | 'full' | 'held' };

export async function addRef(ref: PairRef): Promise<AddResult> {
  if (heldTrade(await openTrades(), ref)) return { message: HELD_TEXT, kind: 'held' };
  const list = await getList();
  if (list.some((w) => w.chain === ref.chain && w.pair.toLowerCase() === ref.pair.toLowerCase())) {
    return { message: 'อยู่ใน Watchlist แล้ว', kind: 'dup' };
  }
  if (list.length >= MAX_WL) return { message: `Watchlist เต็ม (${MAX_WL} เหรียญ) — ลบบางตัวก่อน`, kind: 'full' };
  const r = await addOne({ type: 'pair', chain: ref.chain, addr: ref.pair }, await loadSettings());
  const msg = { added: `⭐ เพิ่ม ${r.symbol} เข้า Watchlist แล้ว`, dup: `${r.symbol} อยู่ใน Watchlist แล้ว`, full: `Watchlist เต็ม (${MAX_WL} เหรียญ)`, held: HELD_TEXT }[r.kind];
  return { message: msg, kind: r.kind };
}

const short = (a: string) => a.slice(0, 6) + '…';

/** Queue a batch in storage and start working through it. */
export async function bulkAdd(text: string): Promise<{ queued: number }> {
  const inputs = parseMany(text);
  if (!inputs.length) throw new Error('ไม่พบ CA หรือลิงก์ที่ถูกต้อง');
  return queueInputs(inputs);
}

/** Watching: Dexscreener pair links only (v0.3 spec §8.5); anything else is handed back, never guessed. */
export async function addLinks(text: string): Promise<{ queued: number; rejected: string[]; held: number }> {
  const { refs: all, rejected } = parsePairLinks(text);
  // held coins are not watched (v0.8.4): the same pair, or the same token in another pool (one lookup per chain)
  const trades = all.length ? await openTrades() : [];
  const pairs = trades.length ? await livePairs(all) : new Map<string, DexPair>();
  const refs = all.filter((x) => !heldTrade(trades, { ...x, token: pairs.get(poolKey(x.chain, x.pair))?.baseToken.address }));
  const held = all.length - refs.length;
  if (!refs.length) return { queued: 0, rejected, held };
  const r = await queueInputs(refs.map((x) => ({ type: 'pair' as const, chain: x.chain, addr: x.pair })));
  return { ...r, rejected, held };
}

async function queueInputs(inputs: ParsedInput[]): Promise<{ queued: number }> {
  await locked(async () => {
    const m = await getMeta();
    if (m.bulk?.pending.length) throw new Error('กำลังเพิ่มชุดก่อนหน้าอยู่');
    const bulk: BulkProgress = { running: true, done: 0, total: inputs.length, added: 0, skipped: 0, failed: [], current: '', pending: inputs };
    await safeSet({ [KEYS.wlMeta]: { ...m, bulk } });
  });
  void processBulk();
  return { queued: inputs.length };
}

let bulkLoop = false;
/** Works through meta.bulk.pending one input at a time; safe to call again (or after a restart). */
export async function processBulk(): Promise<void> {
  if (bulkLoop) return;
  bulkLoop = true;
  let addedAny = false;
  try {
    const settings = await loadSettings();
    for (;;) {
      const b = (await getMeta()).bulk;
      const inp = b?.pending[0];
      if (!b || !inp) {
        if (b?.running) await patchBulk((x) => ({ ...x, running: false, current: '' }));
        break;
      }
      if ((await getList()).length >= MAX_WL) {
        await patchBulk((x) => ({ ...x, skipped: x.skipped + x.pending.length, done: x.total, pending: [], running: false, current: '' }));
        break;
      }
      await patchBulk((x) => ({ ...x, running: true, current: short(inp.addr) }));
      let kind: 'added' | 'skipped' | 'failed';
      try {
        kind = (await addOne(inp, settings)).kind === 'added' ? 'added' : 'skipped';
      } catch (e) {
        kind = 'failed';
        void logError('watchlist', e, `เพิ่ม ${inp.addr}`);
      }
      if (kind === 'added') addedAny = true;
      await patchBulk((x) => ({
        ...x,
        pending: x.pending[0]?.addr === inp.addr ? x.pending.slice(1) : x.pending,
        done: Math.min(x.total, x.done + 1),
        added: x.added + (kind === 'added' ? 1 : 0),
        skipped: x.skipped + (kind === 'skipped' ? 1 : 0),
        failed: kind === 'failed' ? [...x.failed, short(inp.addr)].slice(-50) : x.failed,
      }));
    }
  } catch (e) {
    void logError('watchlist', e, 'bulk add');
  } finally {
    bulkLoop = false;
  }
  if (addedAny && (await isScanner())) void scan(); // on another computer: the scanner reads the new coins in its next cycle
}

/** the only thing to change on a watched coin: whether its chart is scanned (no price targets, v0.4.8) */
export function updateItem(id: string, patch: Partial<Pick<WatchItem, 'setup'>>): Promise<void> {
  return mutate((list) => {
    const w = list.find((x) => x.id === id);
    if (!w) return;
    if (typeof patch.setup === 'boolean') w.setup = patch.setup;
  });
}
export const removeItem = (id: string) => mutate((list) => {
  const i = list.findIndex((x) => x.id === id);
  if (i >= 0) list.splice(i, 1);
});
export const clearList = () => mutate((list) => void list.splice(0, list.length));

// ---------- scan ----------

let scanning = false;
let scanStartedAt = 0;
/** the address migration runs at the first scan after a worker start and then at most once an hour */
const REPAIR_EVERY_MS = 3600_000;
let lastRepair = 0;
/** a replaced (stuck) scan must not clear the flag or the status of the one that replaced it */
let scanGen = 0;
let running: Promise<void> | null = null;

/** `fresh`: candles skip the cache for this run (Scan now) */
export function scan(opt: { fresh?: boolean } = {}): Promise<void> {
  if (scanning) return running ?? Promise.resolve(); // this worker is already scanning (a killed worker's flag is cleared at start-up)
  scanning = true;
  scanStartedAt = Date.now();
  const gen = ++scanGen;
  running = runScan(gen, !!opt.fresh);
  return running;
}

/** the scan alarm: only the scanner computer scans (v0.8.3); an alarm left over from an older version is removed */
export async function scheduledScan(): Promise<void> {
  if (await isScanner()) return scan();
  await syncAlarm();
}

const is429 = (e: unknown) => e instanceof HttpError && e.status === 429;
const poolKey = (chainId: string, pair: string) => `${chainId}:${pair.toLowerCase()}`;

/**
 * The GeckoTerminal reads of one cycle (v0.8.3): at most `left`, one per pool. A 429 pauses the host queue; the same
 * pool is asked once more after the pause, a second 429 ends the reads of this cycle. A pool that was not read stays
 * due (its stored candles are older than the last close), so the next cycle goes on with it, held trades first, and the
 * rules look back over every bar since: a close is judged late, never dropped. Two timeouts / server errors end the reads
 * of the cycle too (v0.8.8): the other held trades are judged on what is known instead of waiting for theirs.
 */
class CycleReads {
  private limited = 0;
  private outages = 0;
  private done = new Set<string>();
  constructor(private left: number) {}
  can(chainId: string, pair: string): boolean {
    return this.left > 0 && this.limited < 2 && this.outages < 2 && !this.done.has(poolKey(chainId, pair));
  }
  async read(chainId: string, pair: string, priority: Priority, fix: (canon: string) => Promise<unknown>, need: { keep?: number; from?: number }): Promise<PoolRead> {
    this.done.add(poolKey(chainId, pair));
    for (;;) {
      this.left--;
      try {
        return await readCandles(chainId, pair, priority, true, fix, false, need);
      } catch (e) {
        if (!is429(e) && isRetryable(e)) this.outages++;
        if (!is429(e) || ++this.limited >= 2) throw e;
      }
    }
  }
}

/** the bars an entry looks at: 288 before the first bar of the Bangkok day, the day itself, and room (v0.8.8) */
const WATCH_BARS = { keep: 288 + 96 + 36 };
/** a held trade: every bar since Entered, and RSI's warm-up before it */
const heldBars = (t: UserTrade) => ({ from: t.entryT / 1000 - RSI_WARMUP_BARS * 900 });

/** what a scan cycle hands to the parts that read pools */
interface Cycle {
  /** live Dexscreener pairs, by poolKey */
  live: Map<string, DexPair>;
  reads: CycleReads;
  /** Scan now: read every pool again, whatever is stored */
  force: boolean;
}
const livePrice = (cy: Cycle, chainId: string, pair: string): number | null => {
  const n = Number(cy.live.get(poolKey(chainId, pair))?.priceUsd);
  return Number.isFinite(n) && n > 0 ? n : null;
};

/** live prices of every held and watched pair: Dexscreener, ≤ 30 per call, one batch per chain */
async function livePairs(refs: readonly PairRef[]): Promise<Map<string, DexPair>> {
  const out = new Map<string, DexPair>();
  const byChain = new Map<string, Map<string, string>>();
  for (const r of refs) byChain.set(r.chain, (byChain.get(r.chain) ?? new Map<string, string>()).set(r.pair.toLowerCase(), r.pair));
  for (const [c, addrs] of byChain) {
    try {
      for (const p of (await fetchPairs(c, [...addrs.values()], 'mid')).value) out.set(poolKey(c, p.pairAddress), p);
    } catch {
      /* already logged by the API layer; prices for this chain stay as they were */
    }
  }
  return out;
}

/** a watched pool that keeps failing (not a 429) is asked at most this often per 15m close */
const FAILS_PER_CLOSE = 2;
/** a cycle at most this long before the 4 min are up publishes: the alarm is not to the second */
const PUBLISH_SLACK_MS = 30_000;
/** publish at the start of a cycle too when the last one is this old (long interval, long cycles): viewers call 8 min stale */
const PUBLISH_LATE_MS = SHARE_STALE_MS - 2 * 60_000;

/**
 * One cycle (v0.8.3). Live prices first; then every pool is judged from its candles — read from GeckoTerminal once after
 * each 15m close (held → Ready to buy → the longest unread), from what is stored in between. Between closes the live
 * price is held against Stop / Floor / RSI 80 / Buy below; when one looks reached, one fresh read decides.
 */
async function runScan(gen: number, force: boolean): Promise<void> {
  const mine = () => gen === scanGen;
  try {
    await patchMeta({ scanning: true, scanStartedAt, scanStatus: 'กำลังสแกน…' }); // the one write at the start: "Scanning…" in the panel
    const settings = await loadSettings();
    const scanner = await isScanner();
    const t0 = Date.now();
    const c0 = requestCounts();
    // what this cycle cost, for Diagnostics (owner, 24 Dec): time and requests by kind
    const cycle = (held: number, watched: number) => {
      const c = requestCounts();
      return { at: Date.now(), ms: Date.now() - t0, held, watched, requests: { candles: c.candles - c0.candles, candlesFull: c.candlesFull - c0.candlesFull, pairs: c.pairs - c0.pairs, tokens: c.tokens - c0.tokens } };
    };
    // the results for the other computers: once at the end of the cycle, and at once when a rule or a warning changed
    const share = async () => {
      if (!scanner || !mine()) return;
      await publish(await holdStates(), await getList(), Date.now());
    };
    /** ms since this computer last published; Infinity = never (read from sync: a new worker knows too) */
    const publishAge = async () => Date.now() - ((await publishedAt()) || -Infinity);
    if (Date.now() - lastRepair > REPAIR_EVERY_MS) {
      lastRepair = Date.now();
      await repairAddresses().catch((e) => void logError('scan', e, 'repair addresses'));
      await pruneStoredCandles().catch(() => undefined);
    }
    const live = await livePairs([...(await openTrades()), ...(await getList())]);
    await fillTradeTokens(live);
    await dropHeldWatching(); // e.g. entered on one computer while another one added it
    const list = await getList();
    const cy: Cycle = { live, reads: new CycleReads(chartsPerCycle(settings.scanIntervalMin)), force };
    await mutate((items) => {
      for (const w of items) {
        const p = cy.live.get(poolKey(w.chain, w.pair));
        const price = p && livePrice(cy, w.chain, w.pair);
        if (!p || !price) continue;
        w.last = price;
        w.ch24 = p.priceChange?.h24 ?? w.ch24;
        w.supply = supplyOf(p) ?? w.supply;
      }
    }, () => true);
    const age = await publishAge();
    if (age !== Infinity && age > PUBLISH_LATE_MS) await share();

    // 1) held trades, ahead of everything else
    const before = await holdStates();
    const held = await scanHoldings(settings, force, cy);
    if (rulesChanged(before, await holdStates())) await share();

    // 2) the six filters again, every coin at most every 6 h (v0.7.3; since v0.8.4 also the ones that passed or failed)
    let checks = 0;
    for (const w of list) {
      if (w.safeAt != null && Date.now() - w.safeAt < SAFETY_RECHECK_MS) continue;
      if (++checks > SAFETY_PER_CYCLE) break;
      const p = await recheckSafety(w, settings);
      Object.assign(w, p);
      await mutate((items) => {
        const x = items.find((i) => i.id === w.id);
        if (x) applySafety(x, p);
      }, () => true);
    }

    // 3) watched pairs: Ready to buy first, then the longest unread
    const now = new Map((await getList()).map((w) => [w.id, w])); // with this cycle's prices
    const queue = planCharts(list.map((w) => now.get(w.id) ?? w).filter((w) => w.setup && w.safe !== 'fail'), Infinity);
    let watched = 0;
    for (const w of queue) {
      const src = await watchedCandles(w, cy, settings);
      if (!src) continue; // not read this cycle: still due, the last result stays
      watched++;
      const res = await checkChart(w, cy.live.get(poolKey(w.chain, w.pair)), settings.stopPct / 100, settings.displayUnit, settings, force, src);
      const readAt = src.data?.at ?? Date.now();
      let changed = false;
      const fresh = await mutate((items): Alert[] => {
        const x = items.find((i) => i.id === w.id);
        if (!x) return [];
        const was = `${x.sig === 'entry'}|${x.entryWarn?.t ?? 0}`;
        if (res.safety) applySafety(x, res.safety);
        x.status = res.status;
        x.hot = res.hot;
        x.checked = readAt;
        x.sig = res.sig ?? 'incomplete';
        x.buyBelow = res.buyBelow ?? null;
        x.deep = res.deep ?? false;
        x.thin = res.thin ?? false;
        x.entryWarn = res.entryWarn ? { t: res.entryWarn.t, closeT: res.entryWarn.closeT } : null;
        x.entryCheck = res.entryCheck ?? null;
        changed = was !== `${x.sig === 'entry'}|${x.entryWarn?.t ?? 0}`;
        const out: Alert[] = [];
        if (res.setupKey && x.lastSetup !== res.setupKey && res.alert) {
          x.lastSetup = res.setupKey; // de-dupe: one Drop signal per Bangkok day
          out.push(res.alert);
        }
        out.push(...(res.closedOut ?? [])); // after the 🟩 card: the heads-up it confirms is edited
        // the forming bar reached Buy below: at most one warning per pair per Bangkok day (v0.7.0), only from a read of now
        if (src.fresh && settings.earlyEntry && res.entryWarn && res.warnAlert && x.entryWarnDay !== res.entryWarn.day) {
          x.entryWarnDay = res.entryWarn.day;
          out.push(res.warnAlert);
        }
        return out;
      }, (out) => !out.length && !changed);
      // looked up again right before sending (v0.8.4): entered meanwhile, here or on another computer → nothing goes out
      if (fresh.length && heldTrade(await openTrades(), w)) await dropHeldWatching();
      else for (const a of fresh) await emit(a);
      if (changed) await share();
    }
    await writeCycle(mine() ? { ...(held || list.length ? { lastCycle: cycle(held, watched), lastScan: Date.now() } : {}), scanning: false, scanStatus: '' } : null);
    // v0.8.9: a change was published the moment it happened; otherwise every 4 min
    if ((await publishAge()) >= PUBLISH_EVERY_MS - PUBLISH_SLACK_MS) await share();
  } catch (e) {
    void logError('scan', e);
    await writeCycle(mine() ? { scanning: false, scanStatus: `สแกนผิดพลาด: ${errMsg(e)}` } : null).catch(() => undefined);
  } finally {
    await flushNet();
    if (mine()) {
      scanning = false;
      running = null;
    }
  }
}

/** the candles a watched pair is judged on this cycle; null = due but not read (budget, 429): nothing to judge yet */
interface WatchSource {
  data: PoolRead | null;
  /** read from GeckoTerminal just now */
  fresh: boolean;
  error?: unknown;
}
async function watchedCandles(w: WatchItem, cy: Cycle, settings: Settings): Promise<WatchSource | null> {
  const stored = await storedCandles(w.chain, w.pair, '15m');
  const slot = closeSlot(Date.now());
  const due = cy.force || !stored || closeSlot(stored.at) < slot;
  if (!due) {
    const asIs: WatchSource = { data: { ...stored, pair: w.pair }, fresh: false };
    const px = livePrice(cy, w.chain, w.pair);
    if (px == null || !settings.earlyEntry) return asIs;
    const probe = entryWarning(withLivePrice(liveSeries(stored.value, 900, stored.at / 1000), 900, px, Date.now() / 1000));
    if (!probe || w.entryWarnDay === bkkDay(probe.t) || !cy.reads.can(w.chain, w.pair)) return asIs;
    // Buy below looks reached: one read decides (a failed one leaves what is stored)
    return cy.reads.read(w.chain, w.pair, 'low', (c) => retargetWatch(w.id, c), WATCH_BARS).then((data) => ({ data, fresh: true }), () => asIs);
  }
  if (!cy.reads.can(w.chain, w.pair)) return null;
  const key = poolKey(w.chain, w.pair);
  const fails = ((await chrome.storage.local.get(KEYS.readFails))[KEYS.readFails] ?? {}) as Record<string, [number, number]>;
  const tries = fails[key]?.[0] === slot ? fails[key][1] : 0;
  if (!cy.force && tries >= FAILS_PER_CLOSE) return null;
  try {
    return { data: await cy.reads.read(w.chain, w.pair, 'low', (c) => retargetWatch(w.id, c), WATCH_BARS), fresh: true };
  } catch (e) {
    if (is429(e)) return null;
    const keep = Object.fromEntries(Object.entries(fails).filter(([, v]) => v[0] === slot));
    await safeSet({ [KEYS.readFails]: { ...keep, [key]: [slot, tries + 1] } });
    return { data: null, fresh: false, error: e };
  }
}

/** what the last scan saw of the held trades */
export async function holdStates(): Promise<Record<string, HoldState>> {
  if (laterHold) return laterHold;
  const v = (await chrome.storage.local.get(KEYS.holdState))[KEYS.holdState];
  return v && typeof v === 'object' ? (v as Record<string, HoldState>) : {};
}
/** a rule became due / was done, or a warning came or went */
function rulesChanged(a: Record<string, HoldState>, b: Record<string, HoldState>): boolean {
  const sig = (s: HoldState | undefined) => `${s?.pending ?? ''}|${s?.warn?.kind ?? ''}|${s?.unreadable ?? ''}`;
  return [...new Set([...Object.keys(a), ...Object.keys(b)])].some((id) => sig(a[id]) !== sig(b[id]));
}

/** resolves when the running scan (if any) is done */
export const scanDone = (): Promise<void> => running ?? Promise.resolve();

const hhmm = (ms: number) => new Date(ms).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });

/**
 * Side panel "Scan now" (owner, 4 Dec, v0.7.5): recreate a missing alarm, then scan at once with fresh candles (held
 * trades first, as every scan). A scan already running longer than 3 × the scan interval is stuck: logged and
 * replaced; a younger one is left to finish (`started: false`).
 */
export async function scanNow(): Promise<{ started: boolean }> {
  const settings = await loadSettings();
  await syncAlarm(undefined, settings);
  if (!(await isScanner())) return { started: false }; // v0.8.9: a viewer reads live prices only (the panel does), no candles
  if (scanning) {
    if (Date.now() - scanStartedAt <= 3 * settings.scanIntervalMin * 60_000) return { started: false };
    void logError('scan', `scan stuck since ${hhmm(scanStartedAt)}`);
    scanning = false;
    running = null;
  }
  void scan({ fresh: true });
  return { started: true };
}

interface ChartCheck {
  status: string;
  hot: boolean;
  setupKey?: string;
  alert?: Alert;
  sig?: WatchItem['sig'];
  buyBelow?: number | null;
  /** fell more than 50% in 3 days (entry floor) */
  deep?: boolean;
  /** more than 25% of the last 288 bars had no trades (v0.4.6) */
  thin?: boolean;
  /** the forming bar reached Buy below (v0.7.0) and its "Entry reached" card */
  entryWarn?: { t: number; closeT: number; day: number } | null;
  warnAlert?: Alert;
  /** silent "No entry" for warned bars that closed above Buy below */
  /** warned bars that closed: their Entry reached is edited to ⚪ (v0.8.1) */
  closedOut?: Alert[];
  /** an Entry to look at first: safety still unknown / candle problems (v0.7.3) */
  entryCheck?: WatchItem['entryCheck'];
  /** the safety recheck made before an alert (v0.7.3) */
  safety?: SafetyPatch;
}

/** "Entry now" goes out at most this long after the signal bar closed (owner, 28 Dec: QUADRA, bar 00:15 sent at 09:21) */
const SIGNAL_FRESH_SEC = 30 * 60;

/** the act-now card a heads-up leads to (v0.8.1: one outcome per bar) */
const ACT_OF: Record<WarnKind, PendingKind> = { stop: 'stop', floor: 'sellAll', rsi: 'sell1' };

/**
 * Every held trade, every scan (v0.3 spec §7: each 15m bar, ahead of the watchlist, high priority): the stop,
 * sell-all and Sell 1/10 rules on GeckoTerminal 15m of the same pool, in two steps (v0.4.6):
 * Which act-now card goes out, and what is said when the pool cannot be read: sells.ts (v0.8.8).
 *  1. the forming bar reached the stop / floor / RSI 80 → a warning, once per bar (`pair|bar|stopWarn`…)
 *  2. its close: the rule holds → Stop Hit / Sell All / Sell 10% (`pair|bar|stop`…) and the warning is edited to
 *     ⚪ confirmed (`pair|bar|stopHeld`…); it does not → the warning is edited to ⚪ struck through, "Keep holding."
 *     (`pair|bar|stopOk`…) — v0.8.1, decided once per bar
 * RSI warnings only with Settings → Early RSI alerts. Returns how many trades it judged.
 * Inside a scan cycle (`cy`, v0.8.3) a pool is read once after each 15m close; between closes its stored candles are
 * judged again without a request (a press may have changed the trade), and a warning needs a read of now: made when the
 * live price reaches a level. A 429 leaves the stored candles and the pool due.
 */
export async function scanHoldings(settings: Settings, fresh = false, cy?: Cycle): Promise<number> {
  const trades = await openTrades();
  const stopFrac = settings.stopPct / 100;
  const holdState: Record<string, HoldState> = {};
  const prev = await holdStates();
  let n = 0;
  for (const t0 of trades) {
    let t = t0;
    const live = cy ? livePrice(cy, t0.chain, t0.pair) : null;
    try {
      const fix = (canon: string) => retargetTrade(t0.id, canon);
      const src = cy ? await heldCandles(t0, cy, settings, fix) : { data: await readCandles(t0.chain, t0.pair, 'mid', fresh, fix, true, heldBars(t0)), fresh: true };
      if (cy) await checkBlind(t0, src?.data.at ?? null, live, prev[t0.id], settings);
      if (!src) {
        if (prev[t0.id]) holdState[t0.id] = prev[t0.id]; // never read yet and no read now: nothing new to say
        continue;
      }
      const r = src.data;
      t = { ...t0, pair: r.pair };
      const { value, at } = r;
      n++;
      const warmup = liveWarmup(isWholeHistory(value));
      const cs = liveSeries(value, 900, at / 1000); // a newest bar that closed before the read is a closed bar
      if (cs.length < 2) continue;
      const rsi = rsiTraded(cs);
      const ref = { chain: t.chain, pair: t.pair };
      // what the popup's Holding tab shows: the pending rule and the price for "if closed now"
      const held = toHeld(t);
      const st = exitStatus(cs, rsi, held, stopFrac, { earlyRsi: settings.earlyRsi, warmup });
      const w = st.warning;
      holdState[t.id] = { pending: st.pending?.kind ?? null, warn: w ? { kind: w.kind, closeT: w.closeT } : null, price: live ?? cs[cs.length - 1].c, at: Date.now() };
      const vo = { name: t.symbol, chain: t.chain, supply: t.supply, unit: settings.displayUnit };
      // the act-now card: one per trade, what is due now (v0.8.8, sells.ts)
      await tellRules(t, { cs, rsi, st, warmup, dataAt: at, live }, settings);
      // a warned bar that closed (the last few closed bars, in case a scan was missed): its heads-up is edited to ⚪,
      // decided once per bar (v0.8.1) — its act-now card went out → "confirmed"; the rule did not hold → struck
      // through, "Keep holding." (`…Ok`, which also stops a later act-now for that bar)
      for (let j = Math.max(0, cs.length - 4); j <= cs.length - 2; j++) {
        const b = cs[j];
        const ruleHeld = {
          stop: atOrBelow(b.c, st.stopPx),
          floor: st.floor != null && atOrBelow(b.c, st.floor),
          rsi: isSellBar(b, rsi[j], t.entry),
        };
        const acted = async (k: WarnKind) => wasClaimed(`${t.pair}|${b.t}|${ACT_OF[k]}`);
        for (const k of ['stop', 'floor', 'rsi'] as const) {
          const warnKey = `${t.pair}|${b.t}|${k}Warn`;
          if (!(await wasSent(warnKey))) continue;
          const o = { ...vo, kind: k, barT: b.t, price: b.c, entry: t.entry, rsi: rsi[j] ?? NaN };
          if (await acted(k)) {
            await emit(cardAlert(`${t.pair}|${b.t}|${k}Held`, closedOutCard({ ...o, held: true }), ref, { replaces: warnKey, fallback: false, barCloseT: b.t + 900 }));
          } else if (!ruleHeld[k]) {
            // a stop / Sell All went out for the same bar: no "Keep holding." (a Sell 10% on it still means holding the rest)
            const otherRule = (await Promise.all((['stop', 'floor'] as const).filter((x) => x !== k).map(acted))).some(Boolean);
            await emit(cardAlert(`${t.pair}|${b.t}|${k}Ok`, closedOutCard({ ...o, held: false, otherRule }), ref, { replaces: warnKey, barCloseT: b.t + 900 }));
          }
        }
      }
      // the forming bar reached a rule: warn once per bar, from a read of now
      if (w && src.fresh) {
        const c = w.kind === 'stop'
          ? stopReachedCard({ ...vo, barT: w.t, closeT: w.closeT, price: w.price, entry: t.entry, stopFrac })
          : w.kind === 'floor'
            ? floorReachedCard({ ...vo, barT: w.t, closeT: w.closeT, price: w.price, entry: t.entry, floor: st.floor ?? t.entry })
            : rsiReachedCard({ ...vo, barT: w.t, closeT: w.closeT, price: w.price, entry: t.entry, rsi: w.rsi ?? EXIT.sellRsi });
        await emit(cardAlert(`${t.pair}|${w.t}|${w.kind}Warn`, c, ref, { button: true, track: true, barCloseT: w.closeT }));
      }
    } catch (e) {
      void logError('scan: holding', e, t.symbol);
      if (cy) await checkBlind(t, (await storedCandles(t.chain, t.pair, '15m'))?.at ?? null, live, prev[t.id], settings).catch((x) => void logError('scan: holding', x, t.symbol));
      // the pool cannot be read: the Holding card says so instead of showing "–" (v0.8.2)
      holdState[t.id] = { pending: null, warn: null, price: prev[t.id]?.price ?? 0, at: Date.now(), unreadable: true };
    }
  }
  if (cy) await pruneBlind(new Set(trades.map((t) => t.id)));
  // a sell state (due, warned, unreadable) is written at once, prices with the cycle
  if (cy && !rulesChanged(prev, holdState)) laterHold = holdState;
  else {
    laterHold = null;
    await safeSet({ [KEYS.holdState]: holdState });
  }
  return n;
}

/** the candles a held trade is judged on this cycle; null = nothing stored and no read possible (429) */
async function heldCandles(t: UserTrade, cy: Cycle, settings: Settings, fix: (canon: string) => Promise<unknown>): Promise<{ data: PoolRead; fresh: boolean } | null> {
  const stored = await storedCandles(t.chain, t.pair, '15m');
  const asIs = stored && { data: { ...stored, pair: t.pair }, fresh: false };
  const read = async () => ({ data: await cy.reads.read(t.chain, t.pair, 'mid', fix, heldBars(t)), fresh: true });
  if (cy.force || !stored || closeSlot(stored.at) < closeSlot(Date.now())) {
    if (!cy.reads.can(t.chain, t.pair)) return asIs;
    try {
      return await read();
    } catch (e) {
      if (is429(e)) return asIs;
      throw e;
    }
  }
  const px = livePrice(cy, t.chain, t.pair);
  if (px == null || !cy.reads.can(t.chain, t.pair)) return asIs;
  const probe = withLivePrice(liveSeries(stored.value, 900, stored.at / 1000), 900, px, Date.now() / 1000);
  const w = exitStatus(probe, rsiTraded(probe), toHeld(t), settings.stopPct / 100, { earlyRsi: settings.earlyRsi, warmup: liveWarmup(isWholeHistory(stored.value)) }).warning;
  if (!w || (await wasClaimed(`${t.pair}|${w.t}|${w.kind}Warn`))) return asIs;
  // a level looks reached: one read decides (a failed one leaves what is stored)
  return read().catch(() => asIs);
}

/**
 * Drop 15m on GeckoTerminal 15m of the same pool (v0.3 spec §2, §4). Notifies the day's signal once:
 * the first bar of the Asia/Bangkok day that met the condition, with its bar time.
 * Early entry warning (v0.7.0, two steps): the forming bar reached Buy below → "Entry reached" (`pair|bar|entryWarn`,
 * sent by the scan at most once per pair per Bangkok day, with Settings → Warn when price reaches Buy below); its
 * close: a signal → the Entry card above; closed above Buy below and a warning went out for it → a silent
 * "No entry" (`pair|bar|entryNo`).
 * Safety is rechecked right before an Entry / Entry reached alert would go out (v0.7.3, every coin v0.8.4); a fail → No trade
 * and no alert; still unknown → the Entry with "Safety: … unknown, check before buying" (row "Entry, check safety").
 * Candle problems: the same, with "Candles incomplete" ("Entry, check candles").
 */
export async function checkChart(
  w: WatchItem,
  pair?: DexPair,
  stopFrac = 0.5,
  unit: DisplayUnit = 'mcap',
  settings: Settings = DEFAULT_SETTINGS,
  fresh = false,
  /** inside a scan cycle: the candles the cycle already has (or why it has none) */
  src?: WatchSource,
): Promise<ChartCheck> {
  try {
    if (src?.error) throw src.error;
    const { value: cs, at } = src?.data ?? (await readCandles(w.chain, w.pair, 'low', fresh, (canon) => retargetWatch(w.id, canon), true, WATCH_BARS));
    if (!cs.length) return { status: '❔ ไม่มีแท่งเทียน', hot: false, sig: 'incomplete' };
    const ch = analyzeChart(cs, { dataAt: at / 1000 });
    if (ch.insufficient) return { status: `ข้อมูลไม่พอ (${ch.bars} แท่ง 15m)`, hot: false, sig: 'incomplete' };
    if (ch.stale) return { status: 'ไม่มีการเทรดช่วงหลัง', hot: false, sig: 'wait', buyBelow: ch.drop?.buyBelow ?? null };
    const d = ch.drop!;
    const sig = ch.todaySignal;
    const ew = ch.entryWarning ?? null;
    const key = sig ? `drop@${bkkDay(sig.t)}` : null;
    // an Entry / Entry reached alert is about to go out and the filters are not known yet: check them again first
    // "Entry now" only while the signal is news (v0.8.4); later: "Entry still open" when the last closed bar is still at
    // or below Buy below (and not too deep), else nothing goes out (the day's alert is not used up)
    const late = sig != null && Date.now() / 1000 - (sig.t + 900) > SIGNAL_FRESH_SEC;
    // one outcome per bar: a signal bar already closed out as "No entry" never gets the Entry now card
    const decidedNo = sig != null && (await wasClaimed(`${w.pair}|${sig.t}|entryNo`));
    const sendable = sig != null && !decidedNo && (!late || (d.hit && !ch.thin));
    const willAlert = (sendable && key != null && w.lastSetup !== key) || (ew != null && settings.earlyEntry && w.entryWarnDay !== bkkDay(ew.t));
    const safety = willAlert ? await recheckSafety(w, settings) : undefined;
    const safe = safety?.safe ?? w.safe;
    if (safe === 'fail') return { status: SAFETY_FAIL_STATUS, hot: false, sig: 'no-trade', safety };
    // filters still unknown or candle problems: still shown / notified, but never as a clean ✅ (fail-safe)
    const candlesBad = (ch.dataWarnings ?? []).length > 0;
    const checks = [safe !== 'pass' ? safetyLine(safety?.safeNote ?? w.safeNote) : '', candlesBad ? CANDLES_LINE : ''].filter(Boolean);
    const icon = checks.length ? '🟡' : '✅';
    const status = ch.entry
      ? `${icon} Drop 15m · 3d ${fmtSignedPct(d.ch3d)} · 24h ${fmtSignedPct(d.ch24h)}`
      : ch.thin ? `รอ — ${THIN_TEXT}` : d.tooDeep ? `รอ — ${TOO_DEEP_TEXT}` : `รอ — Buy below ≈ ${fmtPrice(d.buyBelow)}`;
    const state = {
      sig: (ch.entry ? 'entry' : 'wait') as WatchItem['sig'],
      entryCheck: (ch.entry && checks.length ? (safe !== 'pass' ? 'safety' : 'candles') : null) as WatchItem['entryCheck'],
      safety,
      buyBelow: d.buyBelow,
      deep: !ch.entry && d.tooDeep,
      thin: !ch.entry && !!ch.thin,
    };
    const name = pair ? `${pair.baseToken.symbol}/${pair.quoteToken?.symbol ?? '?'}` : w.symbol;
    const vo = { name, chain: w.chain, supply: supplyOf(pair) ?? w.supply, unit };
    const ref = { chain: w.chain, pair: w.pair };
    const warn = ew
      ? {
        entryWarn: { t: ew.t, closeT: ew.closeT, day: bkkDay(ew.t) },
        warnAlert: cardAlert(`${w.pair}|${ew.t}|entryWarn`, entryReachedCard({ ...vo, barT: ew.t, closeT: ew.closeT, price: ew.price, buyBelow: ew.buyBelow, ch3d: ew.ch3d, ch24h: ew.ch24h, checks }), ref, { button: true, track: true, barCloseT: ew.closeT }),
      }
      : { entryWarn: null };
    // a warned bar that closed: its Entry reached is edited to ⚪ (v0.8.1, once per bar) — the day's signal → confirmed
    // (the 🟩 Entry now card goes out on its own); closed above Buy below → struck through, "No entry." (`entryNo`)
    const closedOut: Alert[] = [];
    for (const b of ch.recent ?? []) {
      const warnKey = `${w.pair}|${b.t}|entryWarn`;
      if (!(await wasSent(warnKey))) continue;
      const o = { ...vo, kind: 'entry' as const, barT: b.t, price: b.close, entry: null };
      if (b.signal || (await wasClaimed(`${w.pair}|${b.t}|entry`))) {
        closedOut.push(cardAlert(`${w.pair}|${b.t}|entryHeld`, closedOutCard({ ...o, held: true }), ref, { replaces: warnKey, fallback: false, barCloseT: b.t + 900 }));
      } else if (b.buyBelow != null && b.close > b.buyBelow) {
        closedOut.push(cardAlert(`${w.pair}|${b.t}|entryNo`, closedOutCard({ ...o, held: false }), ref, { replaces: warnKey, barCloseT: b.t + 900 }));
      }
    }
    if (!sig || !key || !sendable) return { status, hot: !!ch.entry, ...state, ...warn, closedOut };
    return {
      status,
      hot: !!ch.entry,
      ...state,
      ...warn,
      closedOut,
      setupKey: key,
      alert: cardAlert(
        `${w.pair}|${sig.t}|entry`,
        late
          ? entryOpenCard({ ...vo, barT: sig.t, price: Number(pair?.priceUsd) > 0 ? Number(pair!.priceUsd) : ch.price!, ch3d: d.ch3d, ch24h: d.ch24h, buyBelow: d.buyBelow, stopFrac, checks })
          : entryCard({ ...vo, barT: sig.t, price: sig.close, ch3d: sig.ch3d, ch24h: sig.ch24h, buyBelow: sig.buyBelow, stopFrac, checks }),
        ref,
        { button: true, barCloseT: sig.t + 900 },
      ),
    };
  } catch (e) {
    return { status: e instanceof HttpError && e.status === 429 ? '❔ API กราฟเต็มโควต้า — รอรอบหน้า' : `❔ ดึงกราฟไม่ได้ (${errMsg(e)})`, hot: false, sig: 'incomplete' };
  }
}
