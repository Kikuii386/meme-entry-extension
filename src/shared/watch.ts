import type { ParsedInput } from '../core/parse';
import type { SafetyLevel } from '../core/safety';
import { NEAR_BUY } from '../core/strategy';

export const MAX_WL = 50;
/** GeckoTerminal spacing (keyless ~10 calls/min) */
export const GT_GAP_SEC = 6.5;

export interface WatchItem {
  id: string;
  chain: string;
  pair: string;
  token: string;
  symbol: string;
  /** "BASE/QUOTE" as shown in the popup */
  name: string;
  created: number | null;
  /** notify on new setups (and scan the chart at all) */
  setup: boolean;
  last: number | null;
  ch24: number | null;
  safe: SafetyLevel | null;
  safeNote: string;
  status: string;
  hot: boolean;
  /** `drop@${bangkokDay}` of the last notified Drop signal (one per day) */
  lastSetup: string | null;
  checked: number | null;
  addedAt: number;
  /** what the last chart check found (v0.3 spec §8.5 sort) */
  sig: WatchSig;
  /** Buy below at the last check (USD) */
  buyBelow: number | null;
  /** the last check found it fell more than 50% in 3 days (entry floor) */
  deep: boolean;
  /** the last check found a thin pool: > 25% of the last 288 bars without trades (v0.4.6) */
  thin?: boolean;
  /** token supply at the last scan (market cap ÷ price), to show values as market cap */
  supply: number | null;
  /** the forming bar reached Buy below at the last check (v0.7.0): Watching shows "Reached, closes 12:15" until closeT */
  entryWarn?: { t: number; closeT: number } | null;
  /** Bangkok day of the last "Entry reached" warning (at most one per pair per day) */
  entryWarnDay?: number | null;
  /** ms when the safety filters were last checked (Add or recheck, v0.7.3) */
  safeAt?: number | null;
  /** an Entry that needs a look first (v0.7.3): safety still unknown, or candle problems */
  entryCheck?: EntryCheck;
}

export type EntryCheck = 'safety' | 'candles' | null;
export type WatchSig = 'entry' | 'wait' | 'no-trade' | 'incomplete' | null;
const SIGS: WatchSig[] = ['entry', 'wait', 'no-trade', 'incomplete'];

export interface BulkProgress {
  running: boolean;
  done: number;
  total: number;
  added: number;
  skipped: number;
  failed: string[];
  current: string;
  /** inputs not processed yet — kept in storage so a restarted service worker resumes the batch */
  pending: ParsedInput[];
}

export interface WlMeta {
  chartPtr: number;
  lastScan: number | null;
  scanning: boolean;
  /** ms when the running scan started (stuck check for Scan now, v0.7.5) */
  scanStartedAt: number | null;
  scanStatus: string;
  bulk: BulkProgress | null;
  /** the last finished scan cycle (v0.8.2, Diagnostics): when, how long, and the requests it made by kind */
  lastCycle: CycleStats | null;
}

export interface CycleStats {
  at: number;
  ms: number;
  /** held trades / watched pairs whose chart was read */
  held: number;
  watched: number;
  requests: { candles: number; candlesFull: number; pairs: number; tokens: number };
}

export interface AlertLogEntry {
  at: number;
  title: string;
  body: string;
}

/** charts one scan cycle can check: floor(interval / 6.5s) − 1 (SPEC §6) */
export function chartsPerCycle(intervalMin: number): number {
  return Math.max(1, Math.floor((intervalMin * 60) / GT_GAP_SEC) - 1);
}

export function chartCycleInfo(listLen: number, eligible: number, intervalMin: number): string {
  if (!listLen) return '';
  const per = chartsPerCycle(intervalMin);
  const cycles = Math.max(1, Math.ceil(eligible / per));
  return `${listLen}/${MAX_WL} เหรียญ · ราคาอัปเดตทุก ${intervalMin} นาที · กราฟเช็ครอบละ ~${per} เหรียญ → แต่ละเหรียญถูกเช็คกราฟทุก ~${cycles * intervalMin} นาที (${eligible} เหรียญที่เปิด 🔔)`;
}

// ---------- normalisation (storage may hold old-schema or corrupted values) ----------

const fin = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const pos = (v: unknown): number | null => {
  const n = fin(v);
  return n != null && n > 0 ? n : null;
};
const s = (v: unknown, d = ''): string => (typeof v === 'string' ? v : d);

/** A stored watch item → a valid WatchItem, or null when it can't be identified. */
export function normalizeItem(x: unknown): WatchItem | null {
  if (!x || typeof x !== 'object') return null;
  const r = x as Record<string, unknown>;
  const chain = s(r.chain), pair = s(r.pair);
  if (!chain || !pair) return null;
  const safe = r.safe === 'pass' || r.safe === 'warn' || r.safe === 'fail' ? r.safe : null;
  return {
    id: s(r.id) || `${chain}:${pair}`,
    chain,
    pair,
    token: s(r.token),
    symbol: s(r.symbol, '?') || '?',
    name: s(r.name) || s(r.symbol, '?') || '?',
    created: fin(r.created),
    setup: typeof r.setup === 'boolean' ? r.setup : true,
    last: pos(r.last),
    ch24: fin(r.ch24),
    safe,
    safeNote: s(r.safeNote),
    status: s(r.status),
    hot: r.hot === true,
    lastSetup: typeof r.lastSetup === 'string' ? r.lastSetup : null,
    checked: fin(r.checked),
    addedAt: fin(r.addedAt) ?? 0,
    sig: SIGS.includes(r.sig as WatchSig) ? (r.sig as WatchSig) : null,
    buyBelow: pos(r.buyBelow),
    deep: r.deep === true,
    thin: r.thin === true,
    supply: pos(r.supply),
    entryWarn: warnOf(r.entryWarn),
    entryWarnDay: fin(r.entryWarnDay),
    safeAt: fin(r.safeAt),
    entryCheck: r.entryCheck === 'safety' || r.entryCheck === 'candles' ? r.entryCheck : null,
  };
}

const warnOf = (x: unknown): { t: number; closeT: number } | null => {
  const r = (x && typeof x === 'object' ? x : {}) as Record<string, unknown>;
  const t = pos(r.t), closeT = pos(r.closeT);
  return t && closeT ? { t, closeT } : null;
};

/** Normalise, drop unidentifiable items, de-duplicate by id and cap at MAX_WL. */
export function normalizeList(x: unknown): WatchItem[] {
  if (!Array.isArray(x)) return [];
  const seen = new Set<string>();
  const out: WatchItem[] = [];
  for (const raw of x) {
    const w = normalizeItem(raw);
    if (!w || seen.has(w.id)) continue;
    seen.add(w.id);
    out.push(w);
    if (out.length >= MAX_WL) break;
  }
  return out;
}

const isInput = (x: unknown): x is ParsedInput => {
  const r = x as Record<string, unknown> | null;
  return !!r && typeof r.addr === 'string' && (r.type === 'token' || (r.type === 'pair' && typeof r.chain === 'string'));
};

export const DEFAULT_META: WlMeta = { chartPtr: 0, lastScan: null, scanning: false, scanStartedAt: null, scanStatus: '', bulk: null, lastCycle: null };

export function normalizeMeta(x: unknown): WlMeta {
  const r = (x && typeof x === 'object' ? x : {}) as Record<string, unknown>;
  const b = r.bulk && typeof r.bulk === 'object' ? (r.bulk as Record<string, unknown>) : null;
  const n = (v: unknown) => Math.max(0, Math.floor(fin(v) ?? 0));
  return {
    chartPtr: n(r.chartPtr),
    lastScan: fin(r.lastScan),
    scanning: r.scanning === true,
    scanStartedAt: fin(r.scanStartedAt),
    scanStatus: s(r.scanStatus),
    bulk: b
      ? {
        running: b.running === true,
        done: n(b.done),
        total: n(b.total),
        added: n(b.added),
        skipped: n(b.skipped),
        failed: Array.isArray(b.failed) ? b.failed.filter((f): f is string => typeof f === 'string').slice(0, 50) : [],
        current: s(b.current),
        pending: Array.isArray(b.pending) ? b.pending.filter(isInput) : [],
      }
      : null,
    lastCycle: normalizeCycle(r.lastCycle),
  };
}

function normalizeCycle(x: unknown): CycleStats | null {
  if (!x || typeof x !== 'object') return null;
  const r = x as Record<string, unknown>;
  const q = (r.requests && typeof r.requests === 'object' ? r.requests : {}) as Record<string, unknown>;
  const at = fin(r.at);
  if (at == null) return null;
  const n = (v: unknown) => Math.max(0, Math.floor(fin(v) ?? 0));
  return { at, ms: n(r.ms), held: n(r.held), watched: n(r.watched), requests: { candles: n(q.candles), candlesFull: n(q.candlesFull), pairs: n(q.pairs), tokens: n(q.tokens) } };
}

/** a Waiting coin that must fall at most 5% to Buy below, or an Entry: "Ready to buy" (read every cycle) */
export function isReadyToBuy(w: WatchItem): boolean {
  if (w.sig === 'entry') return true;
  return w.sig === 'wait' && !w.deep && !w.thin && !!w.buyBelow && !!w.last && w.buyBelow / w.last - 1 >= -NEAR_BUY - 1e-12;
}

/** no watched pair goes unread longer than this while the budget allows (owner, 24 Dec) */
export const WATCH_MAX_AGE_MS = 15 * 60_000;

/**
 * Which watched pairs get a chart read this cycle (v0.8.2): Ready to buy first (every cycle), then the longest unread
 * — never read first. With the interval and budget of a normal cycle every pair comes round well inside 15 min.
 */
export function planCharts(queue: readonly WatchItem[], budget: number, _now: number = Date.now()): WatchItem[] {
  if (budget <= 0) return [];
  const age = (w: WatchItem) => w.checked ?? 0;
  const byAge = (a: WatchItem, b: WatchItem) => age(a) - age(b);
  const ready = queue.filter(isReadyToBuy).sort(byAge);
  const rest = queue.filter((w) => !isReadyToBuy(w)).sort(byAge);
  return [...ready, ...rest].slice(0, budget);
}

// ---------- sync split (v0.3 spec §8) ----------
// What the user chose (the coin, alert levels, the switch) syncs, one key per coin (`w:<id>`, sync allows
// 8 KB per key). What the scan writes every cycle (price, status…) stays on this computer.

export const WATCH_PREFIX = 'w:';
export type WatchDef = Pick<WatchItem, 'id' | 'chain' | 'pair' | 'token' | 'symbol' | 'name' | 'created' | 'setup' | 'addedAt'>;
export type WatchState = Pick<WatchItem, 'last' | 'ch24' | 'safe' | 'safeNote' | 'status' | 'hot' | 'lastSetup' | 'checked' | 'sig' | 'buyBelow' | 'deep' | 'thin' | 'supply' | 'entryWarn' | 'entryWarnDay' | 'safeAt' | 'entryCheck'>;

export function splitItem(w: WatchItem): { def: WatchDef; state: WatchState } {
  const { id, chain, pair, token, symbol, name, created, setup, addedAt, last, ch24, safe, safeNote, status, hot, lastSetup, checked, sig, buyBelow, deep, thin, supply, entryWarn, entryWarnDay, safeAt, entryCheck } = w;
  return {
    def: { id, chain, pair, token, symbol, name, created, setup, addedAt },
    state: { last, ch24, safe, safeNote, status, hot, lastSetup, checked, sig, buyBelow, deep, thin, supply, entryWarn, entryWarnDay, safeAt, entryCheck },
  };
}

/** defs from sync + scan state from this computer → the list, oldest first, de-duplicated, ≤ 50 */
export function joinItems(defs: unknown[], states: Record<string, unknown>): WatchItem[] {
  const items = defs.map((d) => {
    const id = (d && typeof d === 'object' ? String((d as Record<string, unknown>).id ?? '') : '');
    const st = (states[id] && typeof states[id] === 'object' ? states[id] : {}) as Record<string, unknown>;
    return normalizeItem({ ...st, ...(d as Record<string, unknown>) });
  }).filter((x): x is WatchItem => !!x);
  items.sort((a, b) => a.addedAt - b.addedAt);
  return normalizeList(items);
}
