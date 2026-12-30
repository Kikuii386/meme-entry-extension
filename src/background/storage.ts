// Storage for the service worker (v0.3 spec §8):
//  - chrome.storage.sync (same Google account, every computer): settings, Telegram setup, the watchlist
//    (one key per coin), open trades (one key per trade), the recently-closed buffer, the arrow switches
//  - chrome.storage.local (this computer): scan state, full trade history, "send from this computer",
//    arrow cache, alert keys, logs
//  - SCHEMA_VERSION + stepwise migrations (pure planMigration, applied by runMigrations)
//  - safeSet: on "quota exceeded", prune logs / the saved backtest and retry once; syncSet writes only
//    keys whose value changed (sync allows 120 writes / min, 8 KB per key, 100 KB in all)
// Everything important lives here, never only in memory (MV3 workers are killed at will).

import { SHARE_PREFIX } from '../shared/share';
import { COST_PCT, normalizeSettings, type Settings } from '../core/settings';
import { ERROR_LOG_MAX } from '../shared/diag';
import { normalizeList, normalizeMeta, splitItem, WATCH_PREFIX } from '../shared/watch';
import { normalizeTrade, soldAlertKey } from '../shared/trades';
import { logError } from './errlog';
import { frozenCopy } from './mirror';

export const SCHEMA_VERSION = 3;

export const KEYS = {
  schema: 'schemaVersion',
  /** local scan state of the watchlist (price, status…), by item id */
  watchState: 'watchState',
  settings: 'settings',
  watchlist: 'watchlist',
  wlMeta: 'watchlistMeta',
  backtest: 'lastBacktest',
  log: 'alertLog',
  errors: 'errorLog',
  /** closed trades (v0.3 spec §8: full history stays on this computer) */
  history: 'tradeHistory',
  /** Telegram bot token + chat id — never logged, never in diagnostics */
  telegram: 'telegram',
  /** this computer sends the alerts (v0.3 spec §7: storage.local, never synced) */
  sendFromHere: 'sendFromHere',
  /** alerts already sent: key → ms (kept 14 days) */
  alertSent: 'alertSent',
  /** v0.8.8: alerts Telegram has not accepted yet, and the sell cards it did (reminders) — outbox.ts */
  outbox: 'outbox',
  /** v0.8.8: held pools without fresh candles: what was said about them (sells.ts) */
  blind: 'blind',
  /** rule alerts whose bar closed > 1 h before this (ms) are not sent: set on restore / install / Send switched on */
  alertQuietFrom: 'alertQuietFrom',
  /** heads-up alert key → its Telegram message (chat, topic, id), so the bar's close can edit it (local, 14 days) */
  tgMessages: 'telegramMessages',
  /** last Telegram send result, for diagnostics (no token) */
  tgStatus: 'telegramStatus',
  /** per open trade: the pending rule and the last price, from the scan (popup Holding tab) */
  holdState: 'holdState',
  /** v0.8.3: this computer's random id, and the other computer that published scan results last (local) */
  deviceId: 'deviceId',
  otherScanner: 'otherScanner',
  /** v0.8.3: failed candle reads of watched pools for the current 15m close: pool → [close, tries] (local) */
  readFails: 'readFails',
  /** backup web app URL + key (sync) — never logged, never in diagnostics */
  backup: 'backup',
  /** last backup result and the hash of what the sheet accepted (local) */
  backupStatus: 'backupStatus',
  /** v0.8.9: the local copy of the synced keys (mirror.ts) — holds the bot token, never logged */
  mirror: 'mirror',
} as const;

export const ALERT_LOG_MAX = 100;

export class StorageFullError extends Error {
  constructor() {
    super('พื้นที่เก็บข้อมูลของ extension เต็ม — ลบเหรียญใน Watchlist หรือล้าง log ในแท็บวินิจฉัย');
    this.name = 'StorageFullError';
  }
}

const isQuota = (e: unknown) => /quota/i.test(e instanceof Error ? e.message : String(e));

/** Free space: shorten the logs and drop the saved backtest (it can be re-run). */
export async function pruneForSpace(): Promise<void> {
  const r = await chrome.storage.local.get([KEYS.log, KEYS.errors]);
  const cut = (v: unknown) => (Array.isArray(v) ? v.slice(0, 20) : []);
  await chrome.storage.local.remove(KEYS.backtest);
  // the stored candles (gtc:…) are only a saving of requests: the next read is a full page
  const stored = Object.keys((await chrome.storage.local.get(null)) as Record<string, unknown>).filter((k) => k.startsWith('gtc:'));
  if (stored.length) await chrome.storage.local.remove(stored);
  await chrome.storage.local.set({ [KEYS.log]: cut(r[KEYS.log]), [KEYS.errors]: cut(r[KEYS.errors]) });
}

export async function safeSet(items: Record<string, unknown>): Promise<void> {
  try {
    await chrome.storage.local.set(items);
    return;
  } catch (e) {
    if (!isQuota(e)) throw e;
  }
  await pruneForSpace().catch(() => undefined);
  try {
    await chrome.storage.local.set(items);
    void logError('storage', 'พื้นที่ใกล้เต็ม — ตัด log และลบผล backtest ที่เก็บไว้แล้ว');
  } catch (e) {
    if (!isQuota(e)) throw e;
    const err = new StorageFullError();
    void logError('storage', err);
    throw err;
  }
}

/**
 * The old signal-arrow caches (`arrows:<pair>:<unit>`, written by the content script up to v0.7.4): marks are recomputed
 * from the chart on every draw since v0.7.5, so every stored one goes (nothing writes them any more).
 */
export async function clearArrowCaches(): Promise<number> {
  const all = (await chrome.storage.local.get(null)) as Record<string, unknown>;
  const old = Object.keys(all).filter((k) => k.startsWith('arrows:'));
  if (old.length) await chrome.storage.local.remove(old);
  return old.length;
}

/** keys that live in chrome.storage.sync (exact keys and prefixes) */
export const SYNC_KEYS = [KEYS.settings, KEYS.telegram, 'arrowToggles', KEYS.backup] as const;
export const SYNC_PREFIXES = [WATCH_PREFIX, 'trade:', 'rc:', SHARE_PREFIX] as const;
export const isSyncKey = (k: string) => (SYNC_KEYS as readonly string[]).includes(k) || SYNC_PREFIXES.some((p) => k.startsWith(p));

export class SyncFullError extends Error {
  constructor(detail: string) {
    super(`ซิงค์ข้ามเครื่องเต็ม/เขียนถี่เกิน (${detail}) — ลองใหม่อีกครั้ง หรือลบเหรียญใน Watching`);
    this.name = 'SyncFullError';
  }
}

/** Write to sync only what changed; quota / rate errors become a clear error (and a local log entry). */
export async function syncSet(items: Record<string, unknown>): Promise<void> {
  const keys = Object.keys(items);
  if (!keys.length) return;
  const cur = await chrome.storage.sync.get(keys);
  const changed: Record<string, unknown> = {};
  for (const k of keys) if (JSON.stringify(cur[k]) !== JSON.stringify(items[k])) changed[k] = items[k];
  if (!Object.keys(changed).length) return;
  try {
    await chrome.storage.sync.set(changed);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    if (!/quota|MAX_WRITE|QUOTA_BYTES/i.test(msg)) throw e;
    const err = new SyncFullError(msg.slice(0, 80));
    void logError('storage sync', err);
    throw err;
  }
}

/** sync flag: the old default trading cost 1.5% was moved to 0.5% (by any computer, once) */
export const COST_DEFAULT_FLAG = 'costDefault05';

/**
 * Owner, 2 Dec: the default trading cost per buy or sell is 0.5% (was 1.5%). Installs that still hold the old default
 * 1.5 never chose it → 0.5, once. The flag lives in sync so a computer updated later never undoes a 1.5 the owner
 * picked on purpose afterwards. Returns true when the value was changed.
 */
export async function migrateCostDefault(): Promise<boolean> {
  const r = await chrome.storage.sync.get([KEYS.settings, COST_DEFAULT_FLAG]);
  if (r[COST_DEFAULT_FLAG] === true) return false;
  const cur = r[KEYS.settings] as Record<string, unknown> | undefined;
  const change = !!cur && typeof cur === 'object' && cur.costPerLegPct === 1.5;
  if (change) await syncSet({ [KEYS.settings]: normalizeSettings({ ...cur, costPerLegPct: COST_PCT.def }) });
  await syncSet({ [COST_DEFAULT_FLAG]: true });
  return change;
}

export async function loadSettings(): Promise<Settings> {
  const r = await chrome.storage.sync.get(KEYS.settings);
  return normalizeSettings(r[KEYS.settings] ?? (await frozenCopy())?.[KEYS.settings]);
}

// ---------- migrations ----------

export interface MigrationPlan {
  from: number;
  to: number;
  set: Record<string, unknown>;
  remove: string[];
  /** written to chrome.storage.sync — merged with what another computer may already have put there */
  syncSet: Record<string, unknown>;
  notes: string[];
}

/** v1 → v2: drop position size, normalise every stored structure, start the error log. */
function v1to2(d: Record<string, unknown>, plan: MigrationPlan): void {
  if (d[KEYS.settings] !== undefined) {
    plan.set[KEYS.settings] = normalizeSettings(d[KEYS.settings]); // drops the old position-size field
  }
  if (d[KEYS.watchlist] !== undefined) {
    const before = Array.isArray(d[KEYS.watchlist]) ? (d[KEYS.watchlist] as unknown[]).length : 0;
    const list = normalizeList(d[KEYS.watchlist]);
    plan.set[KEYS.watchlist] = list;
    if (list.length !== before) plan.notes.push(`watchlist: ตัดรายการที่เสีย/ซ้ำ ${before - list.length} รายการ`);
  }
  if (d[KEYS.wlMeta] !== undefined) plan.set[KEYS.wlMeta] = normalizeMeta(d[KEYS.wlMeta]);
  const bt = d[KEYS.backtest] as Record<string, unknown> | undefined;
  if (bt !== undefined) {
    if (bt && typeof bt === 'object' && bt.report && typeof bt.report === 'object') {
      const { positionUsd: _p, liquidityUsd: _l, ...rest } = bt;
      plan.set[KEYS.backtest] = rest;
    } else {
      plan.remove.push(KEYS.backtest);
    }
  }
  if (d[KEYS.log] !== undefined) {
    plan.set[KEYS.log] = Array.isArray(d[KEYS.log]) ? (d[KEYS.log] as unknown[]).slice(0, ALERT_LOG_MAX) : [];
  }
  plan.set[KEYS.errors] = Array.isArray(d[KEYS.errors]) ? (d[KEYS.errors] as unknown[]).slice(0, ERROR_LOG_MAX) : [];
}

/**
 * v2 → v3 (v0.3 spec §8): settings, Telegram setup, the watchlist (split into one sync key per coin + local
 * scan state) and open trades move from local to sync; the local copies are removed.
 */
function v2to3(d: Record<string, unknown>, plan: MigrationPlan): void {
  // anything an earlier step meant to write locally moves on with it
  const move = (k: string) => {
    plan.remove.push(k);
    delete plan.set[k];
  };
  if (d[KEYS.settings] !== undefined) {
    plan.syncSet[KEYS.settings] = normalizeSettings(d[KEYS.settings]);
    move(KEYS.settings);
  }
  if (d[KEYS.telegram] !== undefined) {
    plan.syncSet[KEYS.telegram] = d[KEYS.telegram];
    move(KEYS.telegram);
  }
  if (d[KEYS.watchlist] !== undefined) {
    const list = normalizeList(d[KEYS.watchlist]);
    const state: Record<string, unknown> = {};
    for (const w of list) {
      const { def, state: st } = splitItem(w);
      plan.syncSet[`${WATCH_PREFIX}${w.id}`] = def;
      state[w.id] = st;
    }
    move(KEYS.watchlist);
    plan.set[KEYS.watchState] = state;
    if (list.length) plan.notes.push(`watchlist ${list.length} เหรียญ → ซิงค์`);
  }
  for (const [k, v] of Object.entries(d)) {
    if (!k.startsWith('trade:')) continue;
    const t = normalizeTrade(v);
    if (t) plan.syncSet[k] = t;
    move(k);
  }
}

const STEPS: Record<number, (d: Record<string, unknown>, plan: MigrationPlan) => void> = { 1: v1to2, 2: v2to3 };

/**
 * Pure: what to write to bring `data` (a full storage snapshot) to SCHEMA_VERSION.
 * Returns null when nothing is needed, or { error } for data from a newer version (left untouched).
 * Data without a version is v1 (everything before the stability milestone); an empty store is fresh.
 */
export function planMigration(data: Record<string, unknown>): MigrationPlan | null | { error: string } {
  const stored = data[KEYS.schema];
  const from = typeof stored === 'number' && Number.isInteger(stored) ? stored : Object.keys(data).length ? 1 : SCHEMA_VERSION;
  if (from > SCHEMA_VERSION) return { error: `ข้อมูลมาจากเวอร์ชันใหม่กว่า (schema ${from} > ${SCHEMA_VERSION}) — ไม่แตะข้อมูล` };
  const plan: MigrationPlan = { from, to: SCHEMA_VERSION, set: {}, remove: [], syncSet: {}, notes: [] };
  if (from === SCHEMA_VERSION) {
    if (stored === SCHEMA_VERSION) return null;
    plan.set[KEYS.schema] = SCHEMA_VERSION; // fresh install: just stamp the version
    return plan;
  }
  let snap = { ...data };
  for (let v = from; v < SCHEMA_VERSION; v++) {
    const step = STEPS[v];
    if (!step) return { error: `ไม่มี migration จาก schema ${v}` };
    step(snap, plan);
    snap = { ...snap, ...plan.set };
    for (const k of plan.remove) delete snap[k];
  }
  plan.set[KEYS.schema] = SCHEMA_VERSION;
  return plan;
}

/** Idempotent: a second run finds the current version and does nothing. */
export async function runMigrations(): Promise<MigrationPlan | null> {
  const data = (await chrome.storage.local.get(null)) as Record<string, unknown>;
  const plan = planMigration(data);
  if (!plan) return null;
  if ('error' in plan) {
    void logError('migration', plan.error);
    return null;
  }
  // trades moved to sync must not come back as "Entered" / "Sold" alerts: mark them as already sent
  const now = Date.now();
  const sent = ((await chrome.storage.local.get(KEYS.alertSent))[KEYS.alertSent] ?? {}) as Record<string, number>;
  for (const v of Object.values(plan.syncSet)) {
    const t = normalizeTrade(v);
    if (!t) continue;
    sent[`${t.pair}|${t.id}|entered`] = now;
    t.sold.forEach((s, i) => { sent[soldAlertKey(t, i + 1, s.t)] = now; });
  }
  plan.set[KEYS.alertSent] = sent;
  // sync first: a value another computer already put there wins (it is newer than this local copy)
  const keys = Object.keys(plan.syncSet);
  if (keys.length) {
    const have = await chrome.storage.sync.get(keys);
    const fresh = Object.fromEntries(Object.entries(plan.syncSet).filter(([k]) => have[k] === undefined));
    await syncSet(fresh);
  }
  if (plan.remove.length) await chrome.storage.local.remove(plan.remove);
  await safeSet(plan.set);
  if (plan.from !== plan.to) {
    void logError('migration', `อัปเกรดข้อมูล schema ${plan.from} → ${plan.to}${plan.notes.length ? ' · ' + plan.notes.join(' · ') : ''}`);
  }
  return plan;
}
