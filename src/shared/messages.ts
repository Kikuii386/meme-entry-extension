import { answeredBuild } from './build';
import type { FullResult, SafetyResult } from '../background/analyze';
import type { StoredCard } from '../background/stored';
import type { SavedBacktest } from './backtestView';
import type { DiagInfo, SlowLoad } from './diag';
import type { ShareView } from './share';
import type { WatchItem } from './watch';
import type { UserTrade } from './trades';
import type { TradeAction, TradeOutcome } from '../background/trades';
import type { BackupResult, BackupView, RestoreOutcome } from '../background/backup';

/** what the popup sees of the Telegram setup (the token only masked) */
export interface TelegramView {
  token: string;
  chatId: string;
  /** forum topic, null = the main chat */
  threadId: number | null;
  ready: boolean;
  sendFromHere: boolean;
  status: { lastOkAt: number | null; lastError: string | null; lastErrorAt: number | null };
}

/** what the scan last saw for an open trade */
export interface HoldState {
  pending: 'sell1' | 'sellAll' | 'stop' | null;
  /** the forming bar reached the stop / floor / RSI 80 (v0.4.6); shown until `closeT` (unix s) */
  warn?: { kind: 'stop' | 'floor' | 'rsi'; closeT: number } | null;
  /** last price (USD) */
  price: number;
  at: number;
  /** the pool could not be read by the last scan (v0.8.2) */
  unreadable?: boolean;
}

/** everything the popup shows */
export interface PopupState {
  holdings: { trade: UserTrade; state: HoldState | null }[];
  list: WatchItem[];
  lastScan: number | null;
  /** a scan is running (footer "Scanning…", v0.7.5) */
  scanning?: boolean;
  /** sell alerts Telegram has not taken yet, and why (v0.8.8) */
  unsent?: { n: number; reason: string } | null;
  /** v0.8.9: sync was wiped (since then), the copy is not back yet */
  wiped?: { at: number } | null;
  /** v0.8.3: does this computer scan, does any, do two */
  share?: ShareView;
}

/** a price read now (v0.8.9), by liveKey */
export interface LivePrice {
  price: number;
  ch24: number | null;
}
export const liveKey = (chain: string, pair: string) => `${chain}:${pair.toLowerCase()}`;

export interface PairRef {
  chain: string;
  pair: string;
}

/** content / popup → background */
export type Request =
  | { type: 'analyze:safety'; ref: PairRef }
  /** `quick` (v0.8.4: the card shows it while the rest is on its way): true = without candles, 'pair' = after the first Dexscreener answer (v0.8.6) */
  | { type: 'analyze:full'; ref: PairRef; chart?: unknown; quick?: boolean | 'pair' }
  /** what is stored about a pair, no request made (v0.8.6) */
  | { type: 'card:stored'; ref: PairRef }
  /** a hidden tab: read the Dexscreener part ahead (v0.8.6) */
  | { type: 'pair:preload'; ref: PairRef }
  | { type: 'wl:add'; ref: PairRef }
  | { type: 'wl:list' }
  | { type: 'pop:state' }
  | { type: 'wl:addLinks'; text: string }
  | { type: 'trade:act'; action: TradeAction }
  /** the pair's USD price now, never cached (v0.8.5) */
  | { type: 'pair:price'; ref: PairRef }
  | { type: 'tg:get' }
  | { type: 'tg:save'; token?: string; chatId?: string; sendFromHere?: boolean }
  | { type: 'tg:test' }
  | { type: 'tg:samples' }
  | { type: 'backup:get' }
  | { type: 'backup:save'; url?: string; key?: string }
  | { type: 'backup:now'; confirm?: boolean }
  | { type: 'backup:preview' }
  | { type: 'backup:restore'; savedAt: number }
  | { type: 'wl:bulkAdd'; text: string }
  | { type: 'wl:update'; id: string; patch: { setup?: boolean } }
  | { type: 'wl:remove'; id: string }
  | { type: 'wl:clear' }
  | { type: 'wl:scanNow' }
  /** a viewer's side panel: live price and 24h change of held and watched pairs (v0.8.9) */
  | { type: 'live:prices' }
  /** a viewer: write this computer's copy of the synced data back (v0.8.9) */
  | { type: 'wipe:putBack' }
  | { type: 'backtest:run'; ref: PairRef; save?: boolean }
  | { type: 'diag:get' }
  | { type: 'diag:clear' }
  /** a card load over 10 s (v0.8.7) */
  | { type: 'diag:slow'; load: SlowLoad }
  | { type: 'diag:log'; source: string; message: string; detail?: string };

/** background → side panel while a backtest runs (v0.4.5): reading the chart, GeckoTerminal page k of n, running */
export interface BtProgress {
  type: 'bt:progress';
  chain: string;
  pair: string;
  step: 'chart' | 'candles' | 'run';
  page?: number;
  pages?: number;
  /** why the chart was not used (the panel shows a note for 'interval') */
  miss?: string;
}

/** `build`: the background's (v0.8.9) */
export type Response<T> = ({ ok: true; data: T } | { ok: false; error: string }) & { build?: string };

export type ResultOf<R extends Request['type']> =
  R extends 'analyze:safety' ? SafetyResult :
  R extends 'analyze:full' ? FullResult :
  R extends 'wl:add' ? { message: string; kind: 'added' | 'dup' | 'full' | 'held' } :
  R extends 'wl:list' ? WatchItem[] :
  R extends 'pop:state' ? PopupState :
  R extends 'wl:addLinks' ? { queued: number; rejected: string[]; held: number } :
  R extends 'wl:bulkAdd' ? { queued: number } :
  R extends 'backtest:run' ? SavedBacktest :
  R extends 'trade:act' ? TradeOutcome :
  R extends 'pair:price' ? number | null :
  R extends 'live:prices' ? Record<string, LivePrice> :
  R extends 'card:stored' ? StoredCard | null :
  R extends 'tg:get' | 'tg:save' | 'tg:test' | 'tg:samples' ? TelegramView :
  R extends 'backup:get' | 'backup:save' ? BackupView :
  R extends 'backup:now' ? BackupResult & { view: BackupView } :
  R extends 'backup:preview' ? { savedAt: number; summary: string } :
  R extends 'backup:restore' ? RestoreOutcome :
  R extends 'diag:get' ? DiagInfo :
  unknown;

export async function send<R extends Request>(req: R): Promise<ResultOf<R['type']>> {
  let res: Response<ResultOf<R['type']>> | undefined;
  try {
    res = (await chrome.runtime.sendMessage(req)) as Response<ResultOf<R['type']>> | undefined;
  } catch (e) {
    if (chrome.runtime?.id) answeredBuild(undefined); // a reloaded extension's own pages are torn down instead
    throw e;
  }
  answeredBuild(res?.build);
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
