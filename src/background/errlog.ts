// Local error log: the last 100 errors, kept in chrome.storage.local only.
// Nothing here is ever sent off the machine — the popup's diagnostics tab reads it
// and the user can copy it by hand.

import { ERROR_LOG_MAX, type ErrorEntry } from '../shared/diag';

const KEY = 'errorLog';
/** identical consecutive errors within this window are counted, not repeated */
const MERGE_MS = 10 * 60_000;

let chain: Promise<unknown> = Promise.resolve();

const text = (e: unknown): string => {
  if (e instanceof Error) return `${e.name && e.name !== 'Error' ? e.name + ': ' : ''}${e.message}`;
  return typeof e === 'string' ? e : JSON.stringify(e) ?? String(e);
};

/** Pure: add an entry to a log (newest first), merging repeats and capping the length. */
export function appendError(log: ErrorEntry[], source: string, message: string, detail: string | undefined, now: number): ErrorEntry[] {
  const msg = message.slice(0, 500);
  const top = log[0];
  if (top && top.source === source && top.message === msg && now - top.last < MERGE_MS) {
    return [{ ...top, count: top.count + 1, last: now, detail: detail ?? top.detail }, ...log.slice(1)];
  }
  return [{ at: now, last: now, source, message: msg, detail: detail?.slice(0, 300), count: 1 }, ...log].slice(0, ERROR_LOG_MAX);
}

/** Never throws — logging must not be able to break the caller. */
export function logError(source: string, e: unknown, detail?: string): Promise<void> {
  const message = text(e);
  try {
    console.warn(`[meme-entry] ${source}: ${message}`, detail ?? '');
  } catch {
    /* no console */
  }
  if (typeof chrome === 'undefined' || !chrome.storage?.local) return Promise.resolve();
  const run = chain.then(async () => {
    try {
      const r = await chrome.storage.local.get(KEY);
      const log = Array.isArray(r[KEY]) ? (r[KEY] as ErrorEntry[]) : [];
      const next = appendError(log, source, message, detail, Date.now());
      try {
        await chrome.storage.local.set({ [KEY]: next });
      } catch {
        await chrome.storage.local.set({ [KEY]: next.slice(0, 20) }); // storage full: keep the newest few
      }
    } catch {
      /* storage unavailable — console only */
    }
  });
  chain = run;
  return run;
}

export async function clearErrors(): Promise<void> {
  await chrome.storage.local.set({ [KEY]: [] });
}
