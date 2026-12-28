// Every Dexscreener / TradingView-specific selector and global name lives in this file (skill §7).
// Each anchor is an ordered list of strategies: the first one that works wins; when all fail the UI
// falls back to the badge (or skips drawing). `npm run check:anchors` opens a real pair page and
// reports which strategy of each anchor was found — run it before every release.
//
// A Dexscreener change can only move or hide the UI through this file; the verdict is computed in the
// background from API data (chart candles are unit-checked against the API price before use).

/** The page origin. The chart iframe is about:blank and inherits it; messages from anything else are ignored. */
export const PAGE_ORIGIN = 'https://dexscreener.com';

export interface FrameStrategy {
  name: string;
  selector: string;
}

/** The TradingView chart iframe on a pair page. */
export const CHART_FRAME: FrameStrategy[] = [
  // the widget names its iframe "tradingview_<random>" (id and name), src about:blank
  { name: 'iframe#tradingview_*', selector: 'iframe[id^="tradingview_"]' },
  { name: 'iframe[name=tradingview_*]', selector: 'iframe[name^="tradingview_"]' },
  // older embeds load the library from a URL containing "tradingview" or "charting_library"
  { name: 'iframe[src*=charting_library]', selector: 'iframe[src*="charting_library"], iframe[src*="tradingview"]' },
];

/** Globals that hold the TradingView widget, on the chart iframe's window (or the page's). */
export const WIDGET_GLOBALS = [
  'tradingViewApi', // Dexscreener today (inside the chart iframe)
  'TradingViewApi', // same object, other casing
  'tvWidget', // the Charting Library's documented example name
  'widget', // common in embeds
] as const;

/** Widget methods that return the chart API object. The result is accepted only if it has createShape. */
export const CHART_GETTERS = ['activeChart', 'chart'] as const;

/** Chart methods the overlay uses (checked by check:anchors). */
export const CHART_METHODS = {
  draw: 'createShape',
  remove: 'removeEntity',
  export: 'exportData',
  symbol: 'symbol',
  resolution: 'resolution',
  symbolInfo: 'symbolExt',
  onSymbol: 'onSymbolChanged',
  onInterval: 'onIntervalChanged',
  getRange: 'getVisibleRange',
  setRange: 'setVisibleRange',
  setResolution: 'setResolution',
} as const;

/** exportData options: bar time + the main series' OHLC (+ the Volume study the chart shows). */
export const EXPORT_OPTIONS = { includeTime: true, includeSeries: true, includeDisplayedValues: false } as const;
/** plot titles in exportData's schema */
export const EXPORT_PLOTS = { open: 'open', high: 'high', low: 'low', close: 'close', volume: /^volume$/i } as const;

/** Chart layout inside the iframe, px: right price scale, top toolbar, bottom time axis + range bar. */
export const LAYOUT = { priceScale: 72, toolbar: 44, bottom: 64, inset: 14, minWidth: 300, minHeight: 200 } as const;

/** How long to look for the chart before showing the fallback badge. */
export const FIND_TIMEOUT_MS = 10_000;

// ---------- lookups (pure — no page state kept here) ----------

export function findChartFrame(doc: Pick<Document, 'querySelector'>): { el: HTMLIFrameElement; via: string } | null {
  for (const s of CHART_FRAME) {
    try {
      const el = doc.querySelector(s.selector);
      if (el && el.tagName === 'IFRAME') return { el: el as HTMLIFrameElement, via: s.name };
    } catch {
      /* invalid selector in an old engine — try the next */
    }
  }
  return null;
}

/** The subset of the TradingView chart API the overlay calls. */
export interface TvChart {
  createShape(point: { time: number; price: number }, options: Record<string, unknown>): unknown;
  removeEntity(id: unknown): void;
  /** every drawing on the chart (ours and the user's) — used only to see whether our ids are still there */
  getAllShapes?(): { id: unknown; name?: string }[];
  exportData?(opts: Record<string, unknown>): Promise<{ schema: { type?: string; plotTitle?: string; sourceType?: string }[]; data: ArrayLike<number>[] }>;
  symbol?(): string;
  resolution?(): string;
  /** change the timeframe — only on the card's "Switch to 15m" click */
  setResolution?(res: string): Promise<unknown> | void;
  symbolExt?(): { description?: string } | null;
  /** the visible time range, unix seconds (the backtest's history read saves and restores it) */
  getVisibleRange?(): { from: number; to: number };
  setVisibleRange?(range: { from: number; to: number }, opts?: Record<string, unknown>): Promise<void> | void;
  onSymbolChanged?(): { subscribe(ctx: unknown, cb: () => void): void; unsubscribe?(ctx: unknown, cb: () => void): void };
  onIntervalChanged?(): { subscribe(ctx: unknown, cb: () => void): void; unsubscribe?(ctx: unknown, cb: () => void): void };
}

/** Look the chart up on a window. Call it fresh before every use: the object changes with symbol / interval. */
export function findChartApi(win: unknown): { chart: TvChart; via: string } | null {
  if (!win || typeof win !== 'object') return null;
  for (const g of WIDGET_GLOBALS) {
    let w: unknown;
    try {
      w = (win as Record<string, unknown>)[g];
    } catch {
      return null; // cross-origin window
    }
    if (!w || typeof w !== 'object') continue;
    for (const m of CHART_GETTERS) {
      try {
        const fn = (w as Record<string, unknown>)[m];
        if (typeof fn !== 'function') continue;
        const chart = (fn as () => unknown).call(w) as TvChart | null;
        if (chart && typeof chart.createShape === 'function' && typeof chart.removeEntity === 'function') {
          return { chart, via: `${g}.${m}()` };
        }
      } catch {
        /* widget not ready yet */
      }
    }
  }
  return null;
}

/** Map exportData's columns to [t, o, h, l, c, v] rows. null if a column is missing; `volume: false` = without that column, v = 0. */
export function exportToBars(d: { schema: { type?: string; plotTitle?: string; sourceType?: string }[]; data: ArrayLike<number>[] }, volume = true): number[][] | null {
  const sc = d.schema;
  const time = sc.findIndex((x) => x.type === 'time');
  const series = (t: string) => sc.findIndex((x) => x.sourceType === 'series' && x.plotTitle === t);
  const o = series(EXPORT_PLOTS.open), h = series(EXPORT_PLOTS.high), l = series(EXPORT_PLOTS.low), c = series(EXPORT_PLOTS.close);
  const v = sc.findIndex((x) => x.sourceType === 'study' && EXPORT_PLOTS.volume.test(x.plotTitle ?? ''));
  if ([time, o, h, l, c, ...(volume ? [v] : [])].some((i) => i < 0)) return null;
  const out: number[][] = [];
  for (const r of d.data) {
    const row = [r[time], r[o], r[h], r[l], r[c], volume ? r[v] : 0].map(Number);
    if (row.every(Number.isFinite)) out.push(row);
  }
  return out;
}
