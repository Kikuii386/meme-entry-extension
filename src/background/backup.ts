// Backup writer and restore (v0.4.2) — the owner's Apps Script web app, POSTed as text/plain.
//  - automatic only on the computer with "Send from this computer" on (one writer); "Back up now" anywhere
//  - 30 s after a change to trades, closed trades, Watching, settings, arrow switches or the Telegram chat /
//    topic (one alarm, re-armed by every change), plus once a day; skipped when the data hash equals the
//    last one the sheet accepted
//  - a failed write keeps everything as it is, shows the error and tries again on the next change / day
//  - restore: GET <url>?key=<key>, strict schema check, the user confirms, then a merge (never a wipe)
// The key and the full URL are never logged or shown; errors are scrubbed of both.

import { normalizeToggles, TOGGLES_KEY } from '../content/arrows';
import { normalizeSettings } from '../core/settings';
import {
  backupHash, backupReady, backupSummary, buildBackup, maskKey, maskUrl, normalizeBackupConfig, normalizeBackupStatus,
  parseBackup, parseBackupUrl, planRestore, requestBody, scrubBackup, type Backup, type BackupConfig, type BackupStatus,
} from '../shared/backup';
import { RECENT_PREFIX, soldAlertKey, toCompact } from '../shared/trades';
import { splitItem } from '../shared/watch';
import { logError } from './errlog';
import { errMsg, getJSON, postText, withRetry } from './http';
import { queues } from './api';
import { KEYS, safeSet, syncSet } from './storage';
import { loadTelegram, normalizeTelegram, sendsFromHere } from './telegram';
import { addToHistory, closedTrades, openTrades, recentClosed, TRADE_PREFIX, trimRecent } from './trades';
import { quietOldAlerts } from './alerts';
import { WATCH_PREFIX } from '../shared/watch';
import { getList, restoreWatch } from './watchlist';

export const BACKUP_SOON = 'backup-soon';
export const BACKUP_DAILY = 'backup-daily';
export const BACKUP_DELAY_MS = 30_000;
/** older than this → the panel shows the status in ochre */
export const BACKUP_STALE_MS = 7 * 86400_000;

const queue = queues.backup;

export async function loadBackupConfig(): Promise<BackupConfig> {
  return normalizeBackupConfig((await chrome.storage.sync.get(KEYS.backup))[KEYS.backup]);
}

export async function backupStatus(): Promise<BackupStatus> {
  return normalizeBackupStatus((await chrome.storage.local.get(KEYS.backupStatus))[KEYS.backupStatus]);
}

async function setStatus(p: Partial<BackupStatus>): Promise<void> {
  await safeSet({ [KEYS.backupStatus]: { ...(await backupStatus()), ...p } });
}

/** everything the backup carries, read from storage now */
export async function currentBackup(now = Date.now()): Promise<Backup> {
  const sync = await chrome.storage.sync.get([KEYS.settings, TOGGLES_KEY]);
  const tg = await loadTelegram();
  return buildBackup({
    trades: await openTrades(),
    closed: await recentClosed(),
    watchlist: (await getList()).map((w) => splitItem(w).def),
    settings: normalizeSettings(sync[KEYS.settings]),
    arrowToggles: normalizeToggles(sync[TOGGLES_KEY]),
    telegram: { chatId: tg.chatId, threadId: tg.threadId },
  }, now, chrome.runtime.getManifest().version);
}

export interface BackupResult {
  /** 'skipped' = automatic write with nothing new since the last one */
  outcome: 'written' | 'skipped' | 'not-set' | 'not-sender';
}

/**
 * One write. `manual` (Back up now) always writes, on any computer; automatic writes only happen on the
 * sending computer and only when the data changed. Throws a scrubbed error when the sheet refused.
 */
export async function runBackup(manual: boolean, now = Date.now()): Promise<BackupResult> {
  const cfg = await loadBackupConfig();
  if (!backupReady(cfg)) {
    if (manual) throw new Error('Set the backup URL and key first');
    return { outcome: 'not-set' };
  }
  if (!manual && !(await sendsFromHere())) return { outcome: 'not-sender' };
  const backup = await currentBackup(now);
  const hash = backupHash(backup);
  const st = await backupStatus();
  if (!manual && st.lastHash === hash) return { outcome: 'skipped' };
  try {
    const res = await withRetry(() => queue.run(() => postText(cfg.url, requestBody(cfg.key, backup)), manual ? 'high' : 'low'));
    const r = (res && typeof res === 'object' ? res : {}) as Record<string, unknown>;
    if (r.ok !== true) throw new Error(typeof r.error === 'string' && r.error ? `Sheet: ${r.error.slice(0, 160)}` : 'The sheet did not answer ok');
    await setStatus({ lastOkAt: now, lastHash: hash });
    return { outcome: 'written' };
  } catch (e) {
    const msg = scrubBackup(errMsg(e), cfg);
    await setStatus({ lastError: msg, lastErrorAt: now }).catch(() => undefined);
    void logError('Backup', msg);
    throw new Error(msg);
  }
}

/** automatic write from an alarm: errors are already stored in the status and the log */
export function autoBackup(): Promise<void> {
  return runBackup(false).then(() => undefined, () => undefined);
}

// ---------- scheduling ----------

type Change = { oldValue?: unknown; newValue?: unknown };

/** Pure: does this storage change touch what the backup carries? */
export function touchesBackup(changes: Record<string, Change>, area: string): boolean {
  for (const [k, ch] of Object.entries(changes)) {
    if (area === 'sync') {
      if (k.startsWith(TRADE_PREFIX) || k.startsWith(RECENT_PREFIX) || k.startsWith(WATCH_PREFIX)) return true;
      if (k === KEYS.settings || k === TOGGLES_KEY || k === KEYS.backup) return true;
      if (k === KEYS.telegram) {
        // the token alone is not in the backup
        const a = normalizeTelegram(ch.oldValue), b = normalizeTelegram(ch.newValue);
        if (a.chatId !== b.chatId || a.threadId !== b.threadId) return true;
      }
    }
    if (area === 'local' && k === KEYS.history) return true;
  }
  return false;
}

/** (re)arm the 30-second alarm: several changes in a row → one write */
export async function scheduleBackup(now = Date.now()): Promise<void> {
  await chrome.alarms.create(BACKUP_SOON, { when: now + BACKUP_DELAY_MS });
}

export async function ensureDailyBackup(): Promise<void> {
  if (!(await chrome.alarms.get(BACKUP_DAILY))) await chrome.alarms.create(BACKUP_DAILY, { periodInMinutes: 24 * 60, delayInMinutes: 60 });
}

// ---------- what the panel sees ----------

export interface BackupView {
  set: boolean;
  /** masked, never the full URL / key */
  url: string;
  key: string;
  status: { lastOkAt: number | null; lastError: string | null; lastErrorAt: number | null };
  /** last good write older than 7 days */
  stale: boolean;
  /** the data changed since the last good write */
  changed: boolean;
}

export async function backupView(now = Date.now()): Promise<BackupView> {
  const cfg = await loadBackupConfig();
  const st = await backupStatus();
  const changed = st.lastOkAt != null && st.lastHash !== backupHash(await currentBackup(now));
  return {
    set: backupReady(cfg),
    url: maskUrl(cfg.url),
    key: maskKey(cfg.key),
    status: { lastOkAt: st.lastOkAt, lastError: st.lastError, lastErrorAt: st.lastErrorAt },
    stale: st.lastOkAt != null && now - st.lastOkAt > BACKUP_STALE_MS,
    changed,
  };
}

/** Settings → Backup URL / Backup key. '' clears; a URL that is not an Apps Script web app is refused. */
export async function saveBackupConfig(p: { url?: string; key?: string }): Promise<void> {
  const cur = await loadBackupConfig();
  let url = cur.url;
  if (p.url != null) {
    const raw = p.url.trim();
    const ok = raw ? parseBackupUrl(raw) : '';
    if (ok === null) throw new Error('Paste the web app URL: https://script.google.com/macros/s/…/exec');
    url = ok;
  }
  const key = p.key != null ? p.key.trim().slice(0, 200) : cur.key;
  await syncSet({ [KEYS.backup]: { url, key } });
}

// ---------- restore ----------

async function fetchBackup(): Promise<Backup> {
  const cfg = await loadBackupConfig();
  if (!backupReady(cfg)) throw new Error('Set the backup URL and key first');
  let raw: unknown;
  try {
    raw = await withRetry(() => queue.run(() => getJSON(`${cfg.url}?key=${encodeURIComponent(cfg.key)}`), 'high'));
  } catch (e) {
    throw new Error(scrubBackup(errMsg(e), cfg));
  }
  const p = parseBackup(raw);
  if (!p.ok) throw new Error(scrubBackup(p.error, cfg));
  return p.backup;
}

/** step 1: read and check the backup, change nothing; the panel asks the user with this summary */
export async function previewRestore(): Promise<{ savedAt: number; summary: string }> {
  const b = await fetchBackup();
  return { savedAt: b.savedAt, summary: backupSummary(b) };
}

export interface RestoreOutcome {
  trades: number;
  closed: number;
  watching: number;
  watchFull: number;
  /** the bot token is not in the backup: ask for it again */
  tokenMissing: boolean;
}

/**
 * step 2 (after the user confirmed): read the backup again — it must be the one they saw (same savedAt) —
 * and merge it: trades / closed by id, Watching by pair (≤ 50); settings, switches, chat id / topic replaced.
 */
export async function applyRestore(savedAt: number, now = Date.now()): Promise<RestoreOutcome> {
  const b = await fetchBackup();
  if (b.savedAt !== savedAt) throw new Error('The backup changed since you looked — try Restore again');
  const plan = planRestore({ trades: await openTrades(), closed: await closedTrades(), watchlist: await getList() }, b);

  // restored trades are not new presses: no Entered / Sold / Closed alerts for them
  const r = (await chrome.storage.local.get(KEYS.alertSent))[KEYS.alertSent];
  const sent = { ...(r && typeof r === 'object' ? (r as Record<string, number>) : {}) };
  for (const t of plan.trades) {
    sent[`${t.pair}|${t.id}|entered`] = now;
    t.sold.forEach((s, i) => { sent[soldAlertKey(t, i + 1, s.t)] = now; });
  }
  for (const c of plan.closed) sent[`${c.pair}|${c.id}|closed`] = now;
  await safeSet({ [KEYS.alertSent]: sent });
  // the restored trades' rule alerts from days ago: marked as sent, not sent (owner, 1 Dec)
  await quietOldAlerts(now);

  if (plan.trades.length) await syncSet(Object.fromEntries(plan.trades.map((t) => [`${TRADE_PREFIX}${t.id}`, t])));
  if (plan.closed.length) {
    await addToHistory(plan.closed);
    await syncSet(Object.fromEntries(plan.closed.map((c) => [`${RECENT_PREFIX}${c.id}`, toCompact(c)])));
    await trimRecent();
  }
  if (plan.watchlist.length) await restoreWatch(plan.watchlist);

  const tg = await loadTelegram();
  await syncSet({
    [KEYS.settings]: b.settings,
    [TOGGLES_KEY]: b.arrowToggles,
    [KEYS.telegram]: normalizeTelegram({ token: tg.token, chatId: b.telegram.chatId, threadId: b.telegram.threadId }),
  });
  return { trades: plan.trades.length, closed: plan.closed.length, watching: plan.watchlist.length, watchFull: plan.watchFull, tokenMissing: !tg.token };
}
