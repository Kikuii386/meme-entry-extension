// Publishing and reading the scanner's results (v0.8.3) — see shared/share.ts for the format.
// "The scanner" = the computer with "Send from this computer" on (chrome.storage.local, never synced).

import type { HoldState } from '../shared/messages';
import { decodeShare, encodeShare, olderThan, parseShareMeta, SHARE_META, SHARE_PREFIX, SHARE_STALE_MS, type Shared, type ShareView } from '../shared/share';
import type { WatchItem } from '../shared/watch';
import { BUILD } from '../shared/build';
import { logError } from './errlog';
import { KEYS, safeSet, syncSet } from './storage';
import { sendsFromHere } from './telegram';

export const isScanner = sendsFromHere;

let idOnce: Promise<string> | null = null;
/** this computer's id: random, kept in storage.local, only used to tell two scanners apart */
export function deviceId(): Promise<string> {
  idOnce ??= (async () => {
    const v = (await chrome.storage.local.get(KEYS.deviceId))[KEYS.deviceId];
    if (typeof v === 'string' && v) return v;
    const id = crypto.randomUUID();
    await safeSet({ [KEYS.deviceId]: id });
    return id;
  })();
  return idOnce;
}

/** the other computer that published last, as this one saw it (local) */
interface Other {
  by: string;
  at: number;
}
async function other(): Promise<Other | null> {
  const v = (await chrome.storage.local.get(KEYS.otherScanner))[KEYS.otherScanner] as Other | undefined;
  return v && typeof v.by === 'string' && typeof v.at === 'number' ? v : null;
}

/** every value `sh:meta` takes passes here (storage change, and once before our own publish overwrites it) */
export async function noteShareMeta(v: unknown): Promise<void> {
  const m = parseShareMeta(v);
  if (!m) return;
  if (m.by === null) {
    if (m.from && (await other())?.by === m.from) await chrome.storage.local.remove(KEYS.otherScanner);
  } else if (m.by !== (await deviceId())) {
    await safeSet({ [KEYS.otherScanner]: { by: m.by, at: m.at } });
  }
}

/** when this computer's result in sync was published; 0 = it has none there (none yet, or another computer's) */
export async function publishedAt(): Promise<number> {
  const m = parseShareMeta((await chrome.storage.sync.get(SHARE_META))[SHARE_META]);
  return m && m.by === (await deviceId()) ? m.at : 0;
}

/** Write the results for the other computers. Never throws: a full or throttled sync only means they wait for the next one. */
export async function publish(holds: Record<string, HoldState>, list: readonly WatchItem[], at = Date.now()): Promise<void> {
  try {
    const have = await chrome.storage.sync.get(SHARE_META);
    await noteShareMeta(have[SHARE_META]);
    await syncSet(encodeShare(await deviceId(), at, holds, list));
  } catch (e) {
    void logError('share', e);
  }
}

/** "Send from this computer" was switched off here: the others learn at once that nobody scans (unless another one does) */
export async function release(): Promise<void> {
  const me = await deviceId();
  const m = parseShareMeta((await chrome.storage.sync.get(SHARE_META))[SHARE_META]);
  if (m && m.by !== null && m.by !== me) return;
  await syncSet({ [SHARE_META]: { by: null, from: me, at: m?.at ?? 0, n: m?.n ?? 0 } }).catch((e) => void logError('share', e));
}

export async function readShare(): Promise<Shared | null> {
  const keys = Object.fromEntries(Object.entries((await chrome.storage.sync.get(null)) as Record<string, unknown>).filter(([k]) => k.startsWith(SHARE_PREFIX)));
  return decodeShare(keys);
}

export async function shareView(shared: Shared | null, now = Date.now()): Promise<ShareView> {
  const scanner = await isScanner();
  const o = scanner ? await other() : null;
  const none = !scanner && (!shared || shared.meta.by === null);
  const behind = !scanner && !none && BUILD !== 'dev' && olderThan(shared!.meta.build, BUILD);
  return { role: scanner ? 'scanner' : 'viewer', none, clash: !!o && now - o.at < SHARE_STALE_MS, ...(behind ? { oldScanner: shared!.meta.build ?? 'before 0.8.9' } : {}) };
}
