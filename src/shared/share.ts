// The scanner's results for the other computers (v0.8.3, owner 28 Dec). Only the computer with "Send from this computer"
// on scans; after each cycle it writes this to chrome.storage.sync and every other computer shows it. Compact arrays
// (sync allows 8 KB per item, 100 KB in all): `sh:meta` says who and when, `sh:0`, `sh:1`… hold the rows. Display data
// only — not in the backup, and no alert is ever made from it.

import { BUILD } from './build';
import type { HoldState } from './messages';
import type { WatchItem } from './watch';

export const SHARE_PREFIX = 'sh:';
export const SHARE_META = `${SHARE_PREFIX}meta`;
/** a shared result older than this is not trusted: "Last scan" in red, "Not checked since" on the Holding cards */
export const SHARE_STALE_MS = 8 * 60_000;
/** the scanner publishes this often when nothing changes (v0.8.9: Chromium refills 36 sync writes an hour) */
export const PUBLISH_EVERY_MS = 4 * 60_000;
/** bytes per item, with room under Chrome's 8192 (which counts the key too) */
const CHUNK_BYTES = 7600;
const NOTE_MAX = 80;

export interface ShareMeta {
  /** the publishing computer; null = it switched "Send from this computer" off */
  by: string | null;
  /** with `by: null`: who switched off */
  from?: string;
  at: number;
  /** number of row items */
  n: number;
  /** the scanner's version (v0.8.9); absent = before that */
  build?: string;
}

/** what a viewer shows of a watched coin */
export type SharedWatch = Pick<WatchItem, 'sig' | 'last' | 'buyBelow' | 'deep' | 'thin' | 'safe' | 'safeNote' | 'entryWarn' | 'entryCheck' | 'checked'>;
export interface Shared {
  meta: ShareMeta;
  holds: Record<string, HoldState>;
  watch: Record<string, SharedWatch>;
}

const PENDING = [null, 'sell1', 'sellAll', 'stop'] as const;
const WARN = [null, 'stop', 'floor', 'rsi'] as const;
const SIG = [null, 'entry', 'wait', 'no-trade', 'incomplete'] as const;
const SAFE = [null, 'pass', 'warn', 'fail'] as const;
const CHECK = [null, 'safety', 'candles'] as const;

const bytes = (v: unknown) => new TextEncoder().encode(JSON.stringify(v)).length;
const short = (n: number | null | undefined) => (n == null || !Number.isFinite(n) ? null : Number(n.toPrecision(10)));
const sec = (ms: number | null | undefined) => (ms == null ? null : Math.round(ms / 1000));

const holdRow = (id: string, s: HoldState) => [id, PENDING.indexOf(s.pending), WARN.indexOf(s.warn?.kind ?? null), s.warn?.closeT ?? 0, short(s.price) ?? 0, sec(s.at), s.unreadable ? 1 : 0];
const watchRow = (w: WatchItem) => [
  w.id, SIG.indexOf(w.sig), short(w.last), short(w.buyBelow), (w.deep ? 1 : 0) + (w.thin ? 2 : 0), SAFE.indexOf(w.safe as (typeof SAFE)[number]), w.safeNote.slice(0, NOTE_MAX),
  w.entryWarn?.t ?? 0, w.entryWarn?.closeT ?? 0, CHECK.indexOf(w.entryCheck ?? null), sec(w.checked),
];

/** the storage items of one publish */
export function encodeShare(by: string, at: number, holds: Record<string, HoldState>, list: readonly WatchItem[], build = BUILD): Record<string, unknown> {
  const chunks: { h: unknown[]; w: unknown[] }[] = [];
  let size = Infinity;
  const add = (k: 'h' | 'w', row: unknown[]) => {
    const b = bytes(row) + 1;
    if (size + b > CHUNK_BYTES) {
      chunks.push({ h: [], w: [] });
      size = 16;
    }
    chunks[chunks.length - 1][k].push(row);
    size += b;
  };
  for (const [id, s] of Object.entries(holds)) add('h', holdRow(id, s));
  for (const w of list) add('w', watchRow(w));
  const meta: ShareMeta = { by, at, n: chunks.length, ...(build === 'dev' ? {} : { build }) };
  return { ...Object.fromEntries(chunks.map((c, i) => [`${SHARE_PREFIX}${i}`, c])), [SHARE_META]: meta };
}

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

export function parseShareMeta(x: unknown): ShareMeta | null {
  const r = x && typeof x === 'object' ? (x as Record<string, unknown>) : null;
  const at = num(r?.at);
  if (!r || at == null || !(typeof r.by === 'string' || r.by === null)) return null;
  return { by: r.by, at, n: Math.min(64, Math.max(0, num(r.n) ?? 0)), ...(typeof r.from === 'string' ? { from: r.from } : {}), ...(typeof r.build === 'string' ? { build: r.build.slice(0, 20) } : {}) };
}

/** a snapshot of chrome.storage.sync → the shared result; null when there is none. Broken rows are skipped. */
export function decodeShare(all: Record<string, unknown>): Shared | null {
  const meta = parseShareMeta(all[SHARE_META]);
  if (!meta) return null;
  const out: Shared = { meta, holds: {}, watch: {} };
  for (let i = 0; i < meta.n; i++) {
    const c = all[`${SHARE_PREFIX}${i}`] as { h?: unknown; w?: unknown } | undefined;
    for (const r of Array.isArray(c?.h) ? c.h : []) {
      if (!Array.isArray(r) || typeof r[0] !== 'string') continue;
      const kind = WARN[num(r[2]) ?? 0];
      out.holds[r[0]] = {
        pending: PENDING[num(r[1]) ?? 0] ?? null, warn: kind ? { kind, closeT: num(r[3]) ?? 0 } : null,
        price: num(r[4]) ?? 0, at: (num(r[5]) ?? 0) * 1000, ...(r[6] === 1 ? { unreadable: true } : {}),
      };
    }
    for (const r of Array.isArray(c?.w) ? c.w : []) {
      if (!Array.isArray(r) || typeof r[0] !== 'string') continue;
      const flags = num(r[4]) ?? 0;
      const checked = num(r[10]);
      out.watch[r[0]] = {
        sig: SIG[num(r[1]) ?? 0] ?? null, last: num(r[2]), buyBelow: num(r[3]), deep: (flags & 1) > 0, thin: (flags & 2) > 0,
        safe: SAFE[num(r[5]) ?? 0] ?? null, safeNote: typeof r[6] === 'string' ? r[6] : '',
        entryWarn: num(r[7]) ? { t: num(r[7])!, closeT: num(r[8]) ?? 0 } : null, entryCheck: CHECK[num(r[9]) ?? 0] ?? null,
        checked: checked == null ? null : checked * 1000,
      };
    }
  }
  return out;
}

/** the scanner's state (due rule, warning / signal; no prices) of one trade or watched coin before and after a storage change (v0.8.8) */
export function sharedChange(changes: Record<string, { oldValue?: unknown; newValue?: unknown }>, ids: readonly unknown[]): boolean {
  const of = (side: 'oldValue' | 'newValue') => {
    for (const c of Object.values(changes)) {
      const v = c[side] as { h?: unknown[][]; w?: unknown[][] } | undefined;
      const h = v?.h?.find?.((r) => ids.includes(r[0])), w = v?.w?.find?.((r) => ids.includes(r[0]));
      if (h) return `${h[1]}|${h[2]}`;
      if (w) return `${w[1]}`;
    }
    return null;
  };
  const b = of('newValue');
  return b != null && of('oldValue') !== b;
}

/** is version `a` older than `b`; unknown = older */
export function olderThan(a: string | undefined, b: string): boolean {
  if (!a) return true;
  const x = a.split('.').map(Number), y = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) < (y[i] || 0);
  return false;
}

/** how this computer stands: what the side panel and Diagnostics say about it */
export interface ShareView {
  role: 'scanner' | 'viewer';
  /** no computer has "Send from this computer" on */
  none: boolean;
  /** another computer publishes too */
  clash: boolean;
  /** a viewer: the scanner's version when it is older than this one (v0.8.9) */
  oldScanner?: string;
}
