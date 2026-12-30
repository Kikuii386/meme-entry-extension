// A local copy of what is synced (v0.8.9, owner 30 Dec). "Remove" on one computer deletes chrome.storage.sync on all of
// them: the held trades, the watchlist, the Telegram token and the backup key. So every computer keeps a copy of the
// synced keys (all but the scanner's sh:*) in chrome.storage.local.
//  - additions and edits are copied after 5 s; removals only after 60 s without a wipe
//  - a wipe = sync removes settings, telegram, arrowToggles or backup (the app never does). The copy is frozen, and the
//    scanner goes on from it (held trades, settings, Telegram), so no sell alert is missed
//  - 30 s after the last deletion the scanner writes the copy back; a viewer can do it by hand. An empty copy (a new
//    install) never writes anything
// The copy holds the bot token: it is never logged and never part of Diagnostics.

import { SHARE_PREFIX } from '../shared/share';
import { logError } from './errlog';
import { KEYS, safeSet } from './storage';
import { sendsFromHere } from './telegram';

export const MIRROR_ALARM = 'mirror';
export const COPY_DELAY_MS = 5_000;
export const REMOVE_AFTER_MS = 60_000;
export const RESTORE_AFTER_MS = 30_000;
/** a failed write back is tried again this much later */
const RETRY_MS = 60_000;

/** what only a wipe removes */
// named here, not from KEYS: storage.ts reads the copy, so the two import each other
const SENTINELS: readonly string[] = ['settings', 'telegram', 'arrowToggles', 'backup'];
/** what must be back before the copy is trusted again: a wipe is over when these are */
const needed = (k: string) => SENTINELS.includes(k) || k.startsWith('trade:');

interface Mirror {
  data: Record<string, unknown>;
  /** key → when sync first lacked it */
  removed: Record<string, number>;
  /** a wipe: since when; `last` = the last deletion */
  frozen?: { at: number; last: number };
}

let chain: Promise<unknown> = Promise.resolve();
function locked<T>(fn: () => Promise<T>): Promise<T> {
  const run = chain.then(fn, fn);
  chain = run.catch(() => undefined);
  return run;
}

async function load(): Promise<Mirror> {
  const v = (await chrome.storage.local.get(KEYS.mirror))[KEYS.mirror] as Partial<Mirror> | undefined;
  return { data: v?.data ?? {}, removed: v?.removed ?? {}, ...(v?.frozen ? { frozen: v.frozen } : {}) };
}
async function synced(): Promise<Record<string, unknown>> {
  const all = (await chrome.storage.sync.get(null)) as Record<string, unknown>;
  return Object.fromEntries(Object.entries(all).filter(([k]) => !k.startsWith(SHARE_PREFIX)));
}

/** what the trade and settings readers add while sync is wiped: the copy, else null */
export function frozenCopy(): Promise<Record<string, unknown> | null> {
  return chain.then(async () => {
    const m = await load();
    return m.frozen ? m.data : null;
  });
}
/** every trade the copy holds: one of these coming back is not a new `Entered` */
export function copiedTradeKeys(): Promise<Set<string>> {
  return chain.then(async () => new Set(Object.keys((await load()).data).filter((k) => k.startsWith('trade:'))));
}
export async function wipedAt(): Promise<number | null> {
  return (await load()).frozen?.at ?? null;
}

export interface Restored {
  at: number;
  trades: number;
}

/**
 * Bring the copy and sync together. Returns the wipe that just ended (this computer is told once), else null.
 * `byHand`: the "Put back" button writes the copy now, on any computer.
 */
export function reconcile(o: { byHand?: boolean; now?: number } = {}): Promise<Restored | null> {
  return locked(async () => {
    const now = o.now ?? Date.now();
    const sync = await synced();
    const m = await load();
    const was = JSON.stringify(m);
    const gone = Object.keys(m.data).filter((k) => !(k in sync));
    if (!m.frozen && gone.some((k) => SENTINELS.includes(k))) {
      m.frozen = { at: now, last: now };
      m.removed = {};
    }
    let ended: Restored | null = null;
    let retryAt = 0;
    if (m.frozen) {
      for (const k of gone) if (m.removed[k] === undefined) { m.removed[k] = now; m.frozen.last = now; }
      let back = !gone.some(needed);
      if (!back && (o.byHand || ((await sendsFromHere()) && now - m.frozen.last >= RESTORE_AFTER_MS))) {
        try {
          await chrome.storage.sync.set(Object.fromEntries(gone.map((k) => [k, m.data[k]])));
          back = true;
        } catch (e) {
          void logError('sync guard', e instanceof Error ? e.message : String(e));
          retryAt = now + RETRY_MS;
        }
      }
      if (back) {
        ended = { at: m.frozen.at, trades: Object.keys(m.data).filter((k) => k.startsWith('trade:')).length };
        delete m.frozen;
        m.removed = {};
      }
    } else {
      Object.assign(m.data, sync);
      for (const k of Object.keys(m.removed)) if (k in sync) delete m.removed[k];
      for (const k of gone) {
        m.removed[k] ??= now;
        if (now - m.removed[k] >= REMOVE_AFTER_MS) { delete m.data[k]; delete m.removed[k]; }
      }
    }
    if (JSON.stringify(m) !== was) await safeSet({ [KEYS.mirror]: m });
    const next = m.frozen
      ? ((await sendsFromHere()) ? Math.max(m.frozen.last + RESTORE_AFTER_MS, retryAt) : 0)
      : Math.min(...Object.values(m.removed).map((t) => t + REMOVE_AFTER_MS));
    if (next > 0 && Number.isFinite(next)) await chrome.alarms.create(MIRROR_ALARM, { when: Math.max(next, now + 1000) });
    else await chrome.alarms.clear(MIRROR_ALARM);
    return ended;
  });
}
