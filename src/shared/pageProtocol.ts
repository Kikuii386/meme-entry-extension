// Messages between the content script (isolated world) and the page script (MAIN world, src/page).
// They travel by window.postMessage on the Dexscreener origin; both sides check the channel tag,
// the origin and the shape before acting.

export const CHANNEL = 'meme-entry/chart-v1';

export interface ShapeSpec {
  /** stable id of this drawing (e.g. `e:<barTime>`, `line:stop`) — the agent draws only what changed */
  key: string;
  shape: 'arrow_up' | 'arrow_down' | 'horizontal_line';
  /** bar time, unix seconds */
  time: number;
  /** in the chart's unit (price or market cap, USD or quote) */
  price: number;
  text?: string;
  overrides: Record<string, string | number | boolean>;
}

export type PageOp =
  | { op: 'probe' }
  | { op: 'export' }
  /** ~31 days of the chart's 15m bars for the backtest (v0.4.5): zoom out, read, put the view back */
  | { op: 'history' }
  /** put the chart on 15m: only from the card's "Switch to 15m" click (v0.8.7) */
  | { op: 'resolution'; to: '15' }
  | { op: 'sync'; shapes: ShapeSpec[] }
  | { op: 'clear' };

export interface ProbeResult {
  found: boolean;
  via?: string;
  resolution?: string;
}

/** answer to 'history': the chart's bars, or why there are none (the backtest then uses GeckoTerminal) */
export type HistoryResult =
  | { ok: true; resolution: string; bars: number[][]; firstT: number; lastT: number; at: number; description?: string }
  | { ok: false; reason: HistoryMiss };
/** interval: chart not on 15m · unsupported: no range API · empty: no bars · no-chart: no chart / page script on this tab for that pair */
export type HistoryMiss = 'interval' | 'unsupported' | 'empty' | 'no-chart';

/** background → content script of a Dexscreener tab: read the chart's history for this pair */
export interface HistoryRequest {
  type: 'chart:history';
  chain: string;
  pair: string;
}
/** the page script's history read can take up to 8 s plus restoring the range */
export const HISTORY_BRIDGE_MS = 9500;

/** how far back the history op zooms, and its polling limits */
export const HISTORY = { days: 31, pollMs: 300, stallMs: 1500, maxMs: 8000, exportMs: 2000 } as const;

export interface DrawResult {
  /** shapes created in this sync (new, changed, or put back after the user removed them) */
  drawn: number;
  /** shapes already on the chart and left alone */
  kept: number;
  /** our shapes no longer wanted, removed by id */
  removed: number;
  failed: number;
  error?: string;
}

export interface PageRequest {
  ch: typeof CHANNEL;
  kind: 'req';
  id: string;
  req: PageOp;
}
export interface PageResponse {
  ch: typeof CHANNEL;
  kind: 'res';
  id: string;
  ok: boolean;
  data?: unknown;
  error?: string;
}
export interface PageEvent {
  ch: typeof CHANNEL;
  kind: 'evt';
  type: 'chart-changed';
}
export type PageMessage = PageRequest | PageResponse | PageEvent;

export function isPageMessage(x: unknown): x is PageMessage {
  if (!x || typeof x !== 'object') return false;
  const m = x as Partial<PageMessage>;
  return m.ch === CHANNEL && (m.kind === 'req' || m.kind === 'res' || m.kind === 'evt');
}
