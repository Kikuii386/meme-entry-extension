// Runs inside a real Dexscreener page (bundled and evaluated by scripts/check-anchors.ts).
// Tries every strategy of every anchor in src/content/anchors.ts and reports what it found.
import {
  CHART_FRAME, CHART_GETTERS, CHART_METHODS, EXPORT_OPTIONS, WIDGET_GLOBALS, exportToBars, findChartApi, findChartFrame, type TvChart,
} from '../src/content/anchors';

export interface ProbeReport {
  frame: { strategy: string; found: boolean }[];
  frameUsed: string | null;
  frameSize: { width: number; height: number } | null;
  globals: { name: string; found: boolean }[];
  chartVia: string | null;
  getters: string[];
  methods: { name: string; found: boolean }[];
  export: { ok: boolean; bars?: number; resolution?: string; description?: string; error?: string };
  ourAgent: { top: boolean; frame: boolean };
  ourOverlay: boolean;
  overlayState: string | null;
}

async function probe(): Promise<ProbeReport> {
  const frame = CHART_FRAME.map((s) => ({ strategy: s.name, found: !!document.querySelector(s.selector) }));
  const fr = findChartFrame(document);
  let inner: Window | null = null;
  try {
    inner = fr?.el.contentWindow ?? null;
  } catch {
    inner = null;
  }
  const scope = (inner ?? window) as unknown as Record<string, unknown>;
  const globals = WIDGET_GLOBALS.map((g) => ({ name: g, found: !!scope[g] }));
  const api = findChartApi(inner) ?? findChartApi(window);
  const chart = api?.chart as (TvChart & Record<string, unknown>) | undefined;
  const methods = Object.values(CHART_METHODS).map((m) => ({ name: m, found: typeof chart?.[m] === 'function' }));
  let ex: ProbeReport['export'] = { ok: false, error: 'no chart' };
  if (chart?.exportData) {
    try {
      const d = await chart.exportData({ ...EXPORT_OPTIONS });
      const bars = exportToBars(d);
      ex = bars
        ? { ok: bars.length > 0, bars: bars.length, resolution: chart.resolution?.(), description: chart.symbolExt?.()?.description }
        : { ok: false, error: 'columns not found' };
    } catch (e) {
      ex = { ok: false, error: String(e) };
    }
  }
  const r = fr?.el.getBoundingClientRect();
  return {
    frame,
    frameUsed: fr?.via ?? null,
    frameSize: r ? { width: Math.round(r.width), height: Math.round(r.height) } : null,
    globals,
    chartVia: api?.via ?? null,
    getters: [...CHART_GETTERS],
    methods,
    export: ex,
    ourAgent: { top: !!(window as unknown as Record<string, unknown>).__memeEntryPageAgent, frame: !!scope.__memeEntryPageAgent },
    ourOverlay: !!document.querySelector('meme-entry-overlay'),
    overlayState: document.querySelector<HTMLElement>('meme-entry-overlay')?.dataset.state ?? null,
  };
}

(globalThis as unknown as { __anchorProbe: typeof probe }).__anchorProbe = probe;
