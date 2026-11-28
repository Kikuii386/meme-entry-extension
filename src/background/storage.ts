// chrome.storage.local access for the service worker:
//  - SCHEMA_VERSION + stepwise migrations (pure planMigration, applied by runMigrations)
//  - safeSet: on "quota exceeded", prune logs / the saved backtest and retry once
// Everything important lives here, never only in memory (MV3 workers are killed at will).

import { normalizeSettings, type Settings } from '../core/settings';
import { ERROR_LOG_MAX } from '../shared/diag';
import { normalizeList, normalizeMeta } from '../shared/watch';
import { logError } from './errlog';

export const SCHEMA_VERSION = 2;

export const KEYS = {
  schema: 'schemaVersion',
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
  /** alerts already sent: key → ms (kept 7 days) */
  alertSent: 'alertSent',
  /** last Telegram send result, for diagnostics (no token) */
  tgStatus: 'telegramStatus',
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

/** signal-arrow caches (`arrows:<pair>:<unit>`, written by the content script) of pairs not seen for 30 days */
export async function pruneArrowCaches(nowSec = Date.now() / 1000): Promise<number> {
  const all = (await chrome.storage.local.get(null)) as Record<string, unknown>;
  const cutoff = nowSec - 30 * 86400;
  const old = Object.entries(all).filter(([k, v]) => {
    if (!k.startsWith('arrows:')) return false;
    const c = (v && typeof v === 'object' ? v : {}) as { e?: Record<string, number>; s?: Record<string, number> };
    const times = [...Object.keys(c.e ?? {}), ...Object.keys(c.s ?? {})].map(Number).filter(Number.isFinite);
    return !times.length || Math.max(...times) < cutoff;
  }).map(([k]) => k);
  if (old.length) await chrome.storage.local.remove(old);
  return old.length;
}

export async function loadSettings(): Promise<Settings> {
  const r = await chrome.storage.local.get(KEYS.settings);
  return normalizeSettings(r[KEYS.settings]);
}

// ---------- migrations ----------

export interface MigrationPlan {
  from: number;
  to: number;
  set: Record<string, unknown>;
  remove: string[];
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

const STEPS: Record<number, (d: Record<string, unknown>, plan: MigrationPlan) => void> = { 1: v1to2 };

/**
 * Pure: what to write to bring `data` (a full storage snapshot) to SCHEMA_VERSION.
 * Returns null when nothing is needed, or { error } for data from a newer version (left untouched).
 * Data without a version is v1 (everything before the stability milestone); an empty store is fresh.
 */
export function planMigration(data: Record<string, unknown>): MigrationPlan | null | { error: string } {
  const stored = data[KEYS.schema];
  const from = typeof stored === 'number' && Number.isInteger(stored) ? stored : Object.keys(data).length ? 1 : SCHEMA_VERSION;
  if (from > SCHEMA_VERSION) return { error: `ข้อมูลมาจากเวอร์ชันใหม่กว่า (schema ${from} > ${SCHEMA_VERSION}) — ไม่แตะข้อมูล` };
  const plan: MigrationPlan = { from, to: SCHEMA_VERSION, set: {}, remove: [], notes: [] };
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
  if (plan.remove.length) await chrome.storage.local.remove(plan.remove);
  await safeSet(plan.set);
  if (plan.from !== plan.to) {
    void logError('migration', `อัปเกรดข้อมูล schema ${plan.from} → ${plan.to}${plan.notes.length ? ' · ' + plan.notes.join(' · ') : ''}`);
  }
  return plan;
}
