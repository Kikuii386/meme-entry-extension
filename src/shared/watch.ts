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
