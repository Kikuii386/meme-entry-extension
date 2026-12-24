import type { CycleStats } from './watch';

// Shared shapes for the local error log and the diagnostics copy (popup).

export const ERROR_LOG_MAX = 100;

export interface ErrorEntry {
  /** first time seen */
  at: number;
  /** last time seen (repeats are merged) */
  last: number;
  source: string;
  message: string;
  detail?: string;
  count: number;
}

export interface DiagInfo {
  version: string;
  schemaVersion: number | null;
  userAgent: string;
  settings: unknown;
  watchlist: { count: number; byChain: Record<string, number>; unsafe: number };
  meta: unknown;
  queues: Record<string, { pending: number; waitMs: number }>;
  cacheEntries: number;
  /** Telegram setup and last send — never the token */
  telegram?: { chatId: string; ready: boolean; sendFromHere: boolean; status: { lastOkAt: number | null; lastError: string | null; lastErrorAt: number | null } };
  /** Backup set / not set and the last result — never the key or the URL */
  backup?: { set: boolean; lastOkAt: number | null; lastError: string | null };
  errors: ErrorEntry[];
}

export type Browser = 'Chrome' | 'Edge' | 'other';

/** the browser from the user agent: Edge says "Edg/", Opera "OPR/" (other), Chrome (and Brave) "Chrome/" */
export function browserName(ua: string): Browser {
  if (/\bEdg(e|A|iOS)?\//.test(ua)) return 'Edge';
  if (/\b(OPR|Opera|YaBrowser|Vivaldi|SamsungBrowser)\//.test(ua)) return 'other';
  if (/\b(Chrome|Chromium)\//.test(ua)) return 'Chrome';
  return 'other';
}

/** the last scan cycle (v0.8.2): how long it took and the requests it made, by kind */
function cycleLine(meta: unknown): string {
  const c = (meta as { lastCycle?: CycleStats | null } | null)?.lastCycle;
  if (!c) return 'last cycle: -';
  const r = c.requests;
  return `last cycle: ${Math.round(c.ms / 1000)} s · held ${c.held} · watched ${c.watched} · requests: candles ${r.candles} (full ${r.candlesFull}), pairs ${r.pairs}, tokens ${r.tokens}`;
}

/** Plain-text diagnostics the user can paste into a chat/issue. Contains no wallet or personal data. */
export function diagText(d: DiagInfo, now = Date.now()): string {
  const iso = (t: number) => new Date(t).toISOString();
  const lines = [
    `Dexie Entry ${d.version} · schema ${d.schemaVersion ?? '?'} · ${iso(now)}`,
    `browser: ${browserName(d.userAgent)}`,
    `UA: ${d.userAgent}`,
    `settings: ${JSON.stringify(d.settings)}`,
    `watchlist: ${d.watchlist.count} (${Object.entries(d.watchlist.byChain).map(([c, n]) => `${c} ${n}`).join(', ') || '-'}) · ❌ ${d.watchlist.unsafe}`,
    `meta: ${JSON.stringify(d.meta)}`,
    cycleLine(d.meta),
    `queues: ${Object.entries(d.queues).map(([k, q]) => `${k} pending=${q.pending} wait=${q.waitMs}ms`).join(' · ')} · cache=${d.cacheEntries}`,
    `telegram: ${d.telegram ? `ready=${d.telegram.ready} fromHere=${d.telegram.sendFromHere} lastOk=${d.telegram.status.lastOkAt ? iso(d.telegram.status.lastOkAt) : '-'} lastError=${d.telegram.status.lastError ?? '-'}` : '-'}`,
    `backup: ${d.backup ? `set=${d.backup.set} lastOk=${d.backup.lastOkAt ? iso(d.backup.lastOkAt) : '-'} lastError=${d.backup.lastError ?? '-'}` : '-'}`,
    `errors (${d.errors.length}):`,
    ...d.errors.map((e) => `- ${iso(e.last)} [${e.source}] ${e.message}${e.count > 1 ? ` ×${e.count} (ตั้งแต่ ${iso(e.at)})` : ''}${e.detail ? ` · ${e.detail}` : ''}`),
  ];
  return lines.join('\n');
}
