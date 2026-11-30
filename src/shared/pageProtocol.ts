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
  | { op: 'sync'; shapes: ShapeSpec[] }
  | { op: 'clear' };

export interface ProbeResult {
  found: boolean;
  via?: string;
  resolution?: string;
}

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
