import type { FullResult, SafetyResult } from '../background/analyze';
import type { SavedBacktest } from './backtestView';
import type { TfKey, TfSetting } from '../core/types';

export interface PairRef {
  chain: string;
  pair: string;
}

/** content / popup → background */
export type Request =
  | { type: 'analyze:safety'; ref: PairRef }
  | { type: 'analyze:full'; ref: PairRef; tf?: TfKey }
  | { type: 'wl:add'; ref: PairRef }
  | { type: 'wl:bulkAdd'; text: string }
  | { type: 'wl:update'; id: string; patch: { above?: number | null; below?: number | null; setup?: boolean; tf?: TfSetting } }
  | { type: 'wl:remove'; id: string }
  | { type: 'wl:clear' }
  | { type: 'wl:scanNow' }
  | { type: 'backtest:run'; ref: PairRef; tf?: TfKey };

export type Response<T> = { ok: true; data: T } | { ok: false; error: string };

export type ResultOf<R extends Request['type']> =
  R extends 'analyze:safety' ? SafetyResult :
  R extends 'analyze:full' ? FullResult :
  R extends 'wl:add' ? { message: string } :
  R extends 'wl:bulkAdd' ? { queued: number } :
  R extends 'backtest:run' ? SavedBacktest :
  unknown;

export async function send<R extends Request>(req: R): Promise<ResultOf<R['type']>> {
  const res = (await chrome.runtime.sendMessage(req)) as Response<ResultOf<R['type']>> | undefined;
  if (!res) throw new Error('ไม่มีการตอบกลับจาก background');
  if (!res.ok) throw new Error(res.error);
  return res.data;
}
