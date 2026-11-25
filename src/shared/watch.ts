import type { ParsedInput } from '../core/parse';
import type { SafetyLevel } from '../core/safety';
import type { TfSetting } from '../core/types';

export const MAX_WL = 50;
/** GeckoTerminal spacing (keyless ~10 calls/min) */
export const GT_GAP_SEC = 6.5;

export interface WatchItem {
  id: string;
  chain: string;
  pair: string;
  token: string;
  symbol: string;
  created: number | null;
  tf: TfSetting;
  above: number | null;
  below: number | null;
  /** notify on new setups (and scan the chart at all) */
  setup: boolean;
  last: number | null;
  ch24: number | null;
  safe: SafetyLevel | null;
  safeNote: string;
  status: string;
  hot: boolean;
  /** `${setupName}@${candleTime}` of the last notified setup */
  lastSetup: string | null;
  checked: number | null;
  addedAt: number;
}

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
  scanStatus: string;
  bulk: BulkProgress | null;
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

const TF_SETTINGS: TfSetting[] = ['auto', '1m', '5m', '15m', '1h', '4h'];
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
    created: fin(r.created),
    tf: TF_SETTINGS.includes(r.tf as TfSetting) ? (r.tf as TfSetting) : 'auto',
    above: pos(r.above),
    below: pos(r.below),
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
  };
}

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

export const DEFAULT_META: WlMeta = { chartPtr: 0, lastScan: null, scanning: false, scanStatus: '', bulk: null };

export function normalizeMeta(x: unknown): WlMeta {
  const r = (x && typeof x === 'object' ? x : {}) as Record<string, unknown>;
  const b = r.bulk && typeof r.bulk === 'object' ? (r.bulk as Record<string, unknown>) : null;
  const n = (v: unknown) => Math.max(0, Math.floor(fin(v) ?? 0));
  return {
    chartPtr: n(r.chartPtr),
    lastScan: fin(r.lastScan),
    scanning: r.scanning === true,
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
  };
}
