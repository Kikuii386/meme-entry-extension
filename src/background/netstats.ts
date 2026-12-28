// How many requests go out, by host (v0.8.3, Diagnostics): the last 15 minutes and today's 429s. Only the host name is
// counted — never a path (the Telegram and backup URLs carry secrets). Collected in memory, written in batches.

import type { NetStats } from '../shared/diag';
import { bkkDay } from '../core/strategy';

const KEY = 'netStats';
export const NET_WINDOW_MS = 15 * 60_000;
/** the worker lives 30 s after its last event; a scan writes them with its own results (v0.8.8) */
const FLUSH_MS = 25_000;

interface Saved {
  /** [minute since the epoch, host, requests] */
  m: [number, string, number][];
  day: number;
  /** HTTP 429 answers of that Bangkok day, by host */
  r: Record<string, number>;
}
let buf: { at: number; host: string; limited: boolean }[] = [];
let timer: ReturnType<typeof setTimeout> | null = null;
let chain: Promise<unknown> = Promise.resolve();

export function countRequest(host: string, limited = false): void {
  buf.push({ at: Date.now(), host, limited });
  timer ??= setTimeout(() => void flushNet(), FLUSH_MS);
}

const today = (ms: number) => bkkDay(Math.floor(ms / 1000));

async function read(): Promise<Saved> {
  const v = (await chrome.storage.local.get(KEY))[KEY] as Partial<Saved> | undefined;
  return { m: Array.isArray(v?.m) ? v.m : [], day: typeof v?.day === 'number' ? v.day : 0, r: v?.r && typeof v.r === 'object' ? v.r : {} };
}

/** write what was counted; never throws */
export function flushNet(now = Date.now()): Promise<void> {
  if (timer) clearTimeout(timer);
  timer = null;
  const take = buf;
  buf = [];
  if (!take.length || typeof chrome === 'undefined' || !chrome.storage?.local) return Promise.resolve();
  const run = chain.then(async () => {
    const s = await read();
    const by = new Map(s.m.filter(([min]) => min * 60_000 > now - NET_WINDOW_MS - 60_000).map(([min, h, n]) => [`${min}|${h}`, n]));
    const day = today(now);
    const r = s.day === day ? { ...s.r } : {};
    for (const x of take) {
      if (x.limited) {
        if (today(x.at) === day) r[x.host] = (r[x.host] ?? 0) + 1;
        continue;
      }
      const k = `${Math.floor(x.at / 60_000)}|${x.host}`;
      by.set(k, (by.get(k) ?? 0) + 1);
    }
    const m = [...by].map(([k, n]): Saved['m'][number] => [Number(k.split('|')[0]), k.slice(k.indexOf('|') + 1), n]);
    await chrome.storage.local.set({ [KEY]: { m, day, r } });
  }).catch(() => undefined);
  chain = run;
  return run;
}

export async function netStats(now = Date.now()): Promise<NetStats> {
  await flushNet(now);
  const s = await read();
  const last15: Record<string, number> = {};
  for (const [min, h, n] of s.m) if (min * 60_000 > now - NET_WINDOW_MS) last15[h] = (last15[h] ?? 0) + n;
  return { last15, today429: s.day === today(now) ? s.r : {} };
}
