// Backup to the owner's Google Sheet (v0.4.2): an Apps Script web app the owner deployed. Pure parts here —
// the URL check, the payload and the sheet tables, the hash that skips unchanged writes, the restore
// validation and merge. The writer and the restore live in src/background/backup.ts.
//
// Secrets: the backup key and the full URL are never logged or shown (same rule as the bot token); the
// payload never carries the bot token or the per-computer "Send from this computer" switch.

import { floorPrice, salesOf } from '../core/exits';
import { fmtSignedPct, fmtValue } from '../core/format';
import { normalizeSettings, type Settings } from '../core/settings';
import { BKK_OFFSET_SEC } from '../core/strategy';
import { DEFAULT_TOGGLES, type ArrowToggles } from '../content/arrows';
import { chainName, pairLink } from './alertText';
import { heldTrade, normalizeClosed, normalizeTrade, type ClosedTrade, type UserTrade } from './trades';
import { MAX_WL, normalizeItem, splitItem, type WatchDef } from './watch';

export const BACKUP_SCHEMA = 1;

/** https://script.google.com/macros/s/<deployment id>/exec, nothing else */
const URL_RE = /^https:\/\/script\.google\.com\/macros\/s\/[A-Za-z0-9_-]{10,200}\/exec$/;

/** the trimmed URL when it is an Apps Script web-app URL, null otherwise */
export function parseBackupUrl(input: string): string | null {
  const s = input.trim();
  return URL_RE.test(s) ? s : null;
}

/** "script.google.com/…/exec ••••x9Qa" — what the panel shows instead of the URL */
export const maskUrl = (url: string) => (url ? `script.google.com/…/exec ••••${url.slice(-9, -5)}` : '');

/** "••••••••ab12" — what the panel shows instead of the key */
export const maskKey = (key: string) => (key ? `••••••••${key.slice(-4)}` : '');

/** remove the key and the URL (and its deployment id) from any text before it is logged or shown */
export function scrubBackup(text: string, cfg: { url: string; key: string }): string {
  let out = text.replace(/macros\/s\/[A-Za-z0-9_-]+/g, 'macros/s/•••');
  for (const s of [cfg.url, cfg.key]) if (s) out = out.split(s).join('•••');
  return out;
}

export interface BackupConfig {
  url: string;
  key: string;
}
export function normalizeBackupConfig(x: unknown): BackupConfig {
  const r = (x && typeof x === 'object' ? x : {}) as Record<string, unknown>;
  const url = typeof r.url === 'string' ? parseBackupUrl(r.url) ?? '' : '';
  const key = typeof r.key === 'string' ? r.key.trim().slice(0, 200) : '';
  return { url, key };
}
export const backupReady = (c: BackupConfig) => !!c.url && !!c.key;

export interface BackupStatus {
  lastOkAt: number | null;
  lastError: string | null;
  lastErrorAt: number | null;
  /** hash of the last payload the sheet accepted (skip a write when nothing changed) */
  lastHash: string | null;
  /** what the last accepted (or restored) backup held — the guard against writing less data (v0.7.1) */
  lastCounts: BackupCounts | null;
  /** why automatic backups are paused (shown in Settings → Backup); null = not paused */
  paused: string | null;
}
export interface BackupCounts {
  trades: number;
  closed: number;
  watching: number;
}
export function normalizeBackupStatus(x: unknown): BackupStatus {
  const r = (x && typeof x === 'object' ? x : {}) as Record<string, unknown>;
  const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  const s = (v: unknown) => (typeof v === 'string' ? v : null);
  const c = (r.lastCounts && typeof r.lastCounts === 'object' ? r.lastCounts : null) as Record<string, unknown> | null;
  const k = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.floor(v) : 0);
  return {
    lastOkAt: n(r.lastOkAt), lastError: s(r.lastError), lastErrorAt: n(r.lastErrorAt), lastHash: s(r.lastHash),
    lastCounts: c ? { trades: k(c.trades), closed: k(c.closed), watching: k(c.watching) } : null,
    paused: s(r.paused),
  };
}

export const backupCounts = (b: Pick<Backup, 'trades' | 'closed' | 'watchlist'>): BackupCounts => ({ trades: b.trades.length, closed: b.closed.length, watching: b.watchlist.length });
const countTotal = (c: BackupCounts) => c.trades + c.closed + c.watching;
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
export const countsText = (c: BackupCounts) => `${plural(c.trades, 'trade', 'trades')}, ${c.closed} closed, ${c.watching} watching`;

/**
 * The guard (owner, 3 Dec — an automatic write sent 0 trades, 0 closed, 0 watching over a good backup on 2 Dec):
 * a backup is "smaller" when it is empty, or holds less than half of what the last accepted one held
 * (trades + closed + watching). More data is never blocked.
 */
export function shrinks(now: BackupCounts, last: BackupCounts | null): 'empty' | 'less' | null {
  if (countTotal(now) === 0) return 'empty';
  if (last && countTotal(now) < countTotal(last) / 2) return 'less';
  return null;
}
export const PAUSE_FRESH = 'Press Restore or Back up now first';
export const PAUSE_EMPTY = 'Backup paused: nothing to back up';
export const pauseLess = (last: BackupCounts, now: BackupCounts) =>
  `Backup paused: less data than the last backup (${countTotal(last)} → ${countTotal(now)}). Press Back up now to replace it.`;
export const replaceQuestion = (last: BackupCounts | null, now: BackupCounts) =>
  `Replace the backup${last ? ` (${countsText(last)})` : ''} with ${countsText(now)}?`;

// ---------- payload ----------

export interface Backup {
  schema: typeof BACKUP_SCHEMA;
  savedAt: number;
  appVersion: string;
  trades: UserTrade[];
  closed: ClosedTrade[];
  watchlist: WatchDef[];
  settings: Settings;
  arrowToggles: ArrowToggles;
  telegram: { chatId: string; threadId: number | null };
}

export interface BackupSource {
  trades: UserTrade[];
  closed: ClosedTrade[];
  watchlist: WatchDef[];
  settings: Settings;
  arrowToggles: ArrowToggles;
  /** only these two fields are read — the token stays on this side */
  telegram: { chatId: string; threadId: number | null };
}

export function buildBackup(src: BackupSource, savedAt: number, appVersion: string): Backup {
  return {
    schema: BACKUP_SCHEMA,
    savedAt,
    appVersion,
    trades: src.trades,
    closed: src.closed,
    watchlist: src.watchlist,
    settings: src.settings,
    arrowToggles: src.arrowToggles,
    telegram: { chatId: src.telegram.chatId, threadId: src.telegram.threadId },
  };
}

const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const bkk = (ms: number) => new Date(ms + BKK_OFFSET_SEC * 1000);
const p2 = (n: number) => String(n).padStart(2, '0');
/** "2026-11-30 14:20" in Asia/Bangkok (sorts as text in the sheet) */
export function bkkDateTime(ms: number): string {
  const d = bkk(ms);
  return `${d.getUTCFullYear()}-${p2(d.getUTCMonth() + 1)}-${p2(d.getUTCDate())} ${p2(d.getUTCHours())}:${p2(d.getUTCMinutes())}`;
}
/** "30 Nov 14:20" in Asia/Bangkok */
export function bkkShort(ms: number): string {
  const d = bkk(ms);
  return `${d.getUTCDate()} ${MON[d.getUTCMonth()]} ${p2(d.getUTCHours())}:${p2(d.getUTCMinutes())}`;
}

const name = (t: { symbol: string }) => t.symbol;
/** a price as the panel writes it ("0.000731") */
const fmtPrice = (px: number) => fmtValue(px, null, 'price');
const chainOf = (id: string) => {
  const n = chainName(id);
  return n === id ? id.slice(0, 1).toUpperCase() + id.slice(1) : n;
};

export type Tables = Record<'Holding' | 'Closed' | 'Watching', string[][]>;

/** the three sheets, header row first, Bangkok time, values as the panel shows them */
export function buildTables(b: Pick<Backup, 'trades' | 'closed' | 'watchlist'>): Tables {
  const holding = [
    ['Pair', 'Chain', 'Link', 'Entry', 'Entry MC', 'Entered', 'Sold', 'First sale', 'Floor', 'Sales'],
    ...b.trades.map((t) => [
      name(t),
      chainOf(t.chain),
      pairLink(t.chain, t.pair),
      fmtPrice(t.entry),
      t.supply ? fmtValue(t.entry, t.supply, 'mcap') : '',
      bkkDateTime(t.entryT),
      ((s) => `${s.n}/${s.of}`)(salesOf(t.entry, t.sold.map((x) => x.px))),
      t.sold.length ? fmtPrice(t.sold[0].px) : '',
      t.sold.length ? fmtPrice(floorPrice(t.entry, t.sold[0].px)) : '',
      t.sold.map((s) => `${bkkDateTime(s.t)} @ ${fmtPrice(s.px)}`).join('; '),
    ]),
  ];
  const closed = [
    ['Pair', 'Chain', 'Link', 'Entry', 'Closed', 'Result %'],
    ...[...b.closed].sort((x, y) => x.closedT - y.closedT).map((c) => [
      name(c), chainOf(c.chain), pairLink(c.chain, c.pair), fmtPrice(c.entry), bkkDateTime(c.closedT), fmtSignedPct(c.result),
    ]),
  ];
  const watching = [
    ['Pair', 'Chain', 'Link', 'Added'],
    ...b.watchlist.map((w) => [w.name, chainOf(w.chain), pairLink(w.chain, w.pair), w.addedAt ? bkkDateTime(w.addedAt) : '']),
  ];
  return { Holding: holding, Closed: closed, Watching: watching };
}

/** what is POSTed (as text/plain, so no preflight) */
export const requestBody = (key: string, backup: Backup) => ({ key, backup, tables: buildTables(backup) });

/** FNV-1a 64 over the backup without its time stamp: equal data → equal hash */
export function backupHash(b: Backup): string {
  const { savedAt: _s, ...rest } = b;
  const s = JSON.stringify(rest);
  let h1 = 0x811c9dc5, h2 = 0xcbf29ce4;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ c, 0x01000193 ^ 0x5bd1e995) >>> 0;
  }
  return `${h1.toString(16).padStart(8, '0')}${h2.toString(16).padStart(8, '0')}`;
}

// ---------- restore ----------

export type Parsed = { ok: true; backup: Backup } | { ok: false; error: string };

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/**
 * Strict check of what the sheet sent back (`{ ok, backup }` or the backup itself). Anything malformed is
 * rejected as a whole with the reason — nothing is half-restored.
 */
export function parseBackup(x: unknown): Parsed {
  const fail = (error: string): Parsed => ({ ok: false, error });
  if (!isObj(x)) return fail('The backup is not a JSON object');
  if (x.ok === false) return fail(typeof x.error === 'string' ? x.error.slice(0, 200) : 'The sheet said no');
  const b = isObj(x.backup) ? x.backup : x;
  if (b.schema !== BACKUP_SCHEMA) return fail(b.schema === undefined ? 'No backup found' : `Unknown backup schema ${String(b.schema).slice(0, 20)}`);
  if (typeof b.savedAt !== 'number' || !Number.isFinite(b.savedAt) || b.savedAt <= 0) return fail('savedAt is missing');
  for (const k of ['trades', 'closed', 'watchlist'] as const) if (!Array.isArray(b[k])) return fail(`${k} is not a list`);
  if (!isObj(b.settings)) return fail('settings is missing');
  if (!isObj(b.arrowToggles)) return fail('arrowToggles is missing');
  if (!isObj(b.telegram)) return fail('telegram is missing');

  const trades: UserTrade[] = [];
  for (const [i, v] of (b.trades as unknown[]).entries()) {
    const t = normalizeTrade(v);
    const soldIn = isObj(v) && Array.isArray(v.sold) ? v.sold.length : -1;
    if (!t || soldIn !== t.sold.length) return fail(`Trade ${i + 1} is malformed`);
    trades.push(t);
  }
  const closed: ClosedTrade[] = [];
  for (const [i, v] of (b.closed as unknown[]).entries()) {
    const c = normalizeClosed(v);
    const soldIn = isObj(v) && Array.isArray(v.sold) ? v.sold.length : -1;
    if (!c || soldIn !== c.sold.length) return fail(`Closed trade ${i + 1} is malformed`);
    closed.push(c);
  }
  const watchlist: WatchDef[] = [];
  for (const [i, v] of (b.watchlist as unknown[]).entries()) {
    const w = isObj(v) && typeof v.chain === 'string' && typeof v.pair === 'string' ? normalizeItem(v) : null;
    if (!w) return fail(`Watching ${i + 1} is malformed`);
    watchlist.push(splitItem(w).def);
  }
  const tg = b.telegram;
  const chatId = typeof tg.chatId === 'string' ? tg.chatId.trim() : null;
  const threadId = tg.threadId === null || tg.threadId === undefined ? null : tg.threadId;
  if (chatId === null || (threadId !== null && !(typeof threadId === 'number' && Number.isInteger(threadId) && threadId > 0))) return fail('telegram is malformed');

  const toggles = b.arrowToggles;
  const arrowToggles: ArrowToggles = { ...DEFAULT_TOGGLES };
  for (const k of Object.keys(DEFAULT_TOGGLES) as (keyof ArrowToggles)[]) {
    if (toggles[k] !== undefined && typeof toggles[k] !== 'boolean') return fail('arrowToggles is malformed');
    if (typeof toggles[k] === 'boolean') arrowToggles[k] = toggles[k] as boolean;
  }
  return {
    ok: true,
    backup: {
      schema: BACKUP_SCHEMA,
      savedAt: b.savedAt,
      appVersion: typeof b.appVersion === 'string' ? b.appVersion.slice(0, 20) : '?',
      trades,
      closed,
      watchlist,
      settings: normalizeSettings(b.settings),
      arrowToggles,
      telegram: { chatId, threadId: threadId as number | null },
    },
  };
}

/** "12 trades, 3 closed, 25 watching, saved 30 Nov 14:20" */
export function backupSummary(b: Pick<Backup, 'trades' | 'closed' | 'watchlist' | 'savedAt'>): string {
  const n = (k: number, one: string, many: string) => `${k} ${k === 1 ? one : many}`;
  return `${n(b.trades.length, 'trade', 'trades')}, ${b.closed.length} closed, ${b.watchlist.length} watching, saved ${bkkShort(b.savedAt)}`;
}

const pairKey = (x: { chain: string; pair: string }) => `${x.chain}:${x.pair.toLowerCase()}`;

export interface RestorePlan {
  trades: UserTrade[];
  closed: ClosedTrade[];
  watchlist: WatchDef[];
  /** watched coins left out because Watching would pass 50 */
  watchFull: number;
}

/**
 * Pure: what a restore adds. Trades and closed trades by id (existing ones are skipped; an open trade is
 * also skipped when the pair already has one — one trade per pair), Watching by pair (not the pairs held
 * as open trades, at most 50 in all).
 */
export function planRestore(
  cur: { trades: UserTrade[]; closed: ClosedTrade[]; watchlist: { chain: string; pair: string }[] },
  b: Pick<Backup, 'trades' | 'closed' | 'watchlist'>,
): RestorePlan {
  const ids = new Set([...cur.trades.map((t) => t.id), ...cur.closed.map((c) => c.id)]);
  const held = new Set(cur.trades.map(pairKey));
  const open: UserTrade[] = [...cur.trades];
  const trades: UserTrade[] = [];
  for (const t of b.trades) {
    if (ids.has(t.id) || held.has(pairKey(t))) continue;
    trades.push(t);
    open.push(t);
    ids.add(t.id);
    held.add(pairKey(t));
  }
  const closedIds = new Set(cur.closed.map((c) => c.id));
  const closed: ClosedTrade[] = [];
  for (const c of b.closed) {
    if (closedIds.has(c.id)) continue;
    closed.push(c);
    closedIds.add(c.id);
  }
  const watched = new Set(cur.watchlist.map(pairKey));
  const watchlist: WatchDef[] = [];
  let watchFull = 0;
  for (const w of b.watchlist) {
    const k = pairKey(w);
    if (watched.has(k) || heldTrade(open, w)) continue; // held: the pair, or its token in another pool (v0.8.4)
    if (cur.watchlist.length + watchlist.length >= MAX_WL) {
      watchFull++;
      continue;
    }
    watchlist.push(w);
    watched.add(k);
  }
  return { trades, closed, watchlist, watchFull };
}
