import type { FullResult, SafetyResult } from '../background/analyze';
import type { SavedBacktest } from './backtestView';
import type { DiagInfo } from './diag';
import type { TradeAction, TradeOutcome } from '../background/trades';

export interface PairRef {
  chain: string;
  pair: string;
}

/** content / popup → background */
export type Request =
  | { type: 'analyze:safety'; ref: PairRef }
  | { type: 'analyze:full'; ref: PairRef; chart?: unknown }
  | { type: 'wl:add'; ref: PairRef }
  | { type: 'trade:act'; action: TradeAction }
  | { type: 'wl:bulkAdd'; text: string }
  | { type: 'wl:update'; id: string; patch: { above?: number | null; below?: number | null; setup?: boolean } }
  | { type: 'wl:remove'; id: string }
  | { type: 'wl:clear' }
  | { type: 'wl:scanNow' }
  | { type: 'backtest:run'; ref: PairRef; save?: boolean }
  | { type: 'diag:get' }
  | { type: 'diag:clear' }
  | { type: 'diag:log'; source: string; message: string; detail?: string };

export type Response<T> = { ok: true; data: T } | { ok: false; error: string };

export type ResultOf<R extends Request['type']> =
  R extends 'analyze:safety' ? SafetyResult :
  R extends 'analyze:full' ? FullResult :
  R extends 'wl:add' ? { message: string; kind: 'added' | 'dup' | 'full' } :
  R extends 'wl:bulkAdd' ? { queued: number } :
  R extends 'backtest:run' ? SavedBacktest :
  R extends 'trade:act' ? TradeOutcome :
  R extends 'diag:get' ? DiagInfo :
  unknown;

export async function send<R extends Request>(req: R): Promise<ResultOf<R['type']>> {
  const res = (await chrome.runtime.sendMessage(req)) as Response<ResultOf<R['type']>> | undefined;
  if (!res) throw new Error('ไม่มีการตอบกลับจาก background');
  if (!res.ok) throw new Error(res.error);
  return res.data;
}

/** Report an error from the content script / popup to the local error log (best effort, never throws). */
export function reportError(source: string, e: unknown, detail?: string): void {
  try {
    const message = e instanceof Error ? e.message : String(e);
    void chrome.runtime.sendMessage({ type: 'diag:log', source, message, detail }).catch(() => undefined);
  } catch {
    /* extension context gone */
  }
}
