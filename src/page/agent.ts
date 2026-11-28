// Page script (MAIN world, every Dexscreener frame): finds the TradingView chart, reads its candles
// and draws our lines on it. It only ever acts on the chart and on shapes it created itself.
//
// Routing: the content script posts requests to the top window. The top instance looks for the chart
//  1. on its own window, 2. on a same-origin chart iframe's window (Dexscreener: about:blank iframe),
//  3. otherwise it forwards the request into the chart iframe, where this same script answers.
// The chart iframe can be rewritten with document.open(), which drops window listeners: the listener
// is re-added every second (adding the same function twice is a no-op).

import {
  CHART_METHODS, EXPORT_OPTIONS, PAGE_ORIGIN, exportToBars, findChartApi, findChartFrame, type TvChart,
} from '../content/anchors';
import {
  CHANNEL, isPageMessage, type DrawResult, type PageEvent, type PageOp, type PageRequest, type PageResponse, type ProbeResult, type ShapeSpec,
} from '../shared/pageProtocol';

export const SHAPE_TIMEOUT_MS = 3000;
const CHANGE_CHECK_MS = 1500;

type Win = Window & typeof globalThis;

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('timeout')), ms);
    p.then((v) => { clearTimeout(t); resolve(v); }, (e: unknown) => { clearTimeout(t); reject(e instanceof Error ? e : new Error(String(e))); });
  });
}

export interface Agent {
  stop(): void;
  /** for tests */
  handle(req: PageOp): Promise<unknown>;
  ownIds(): unknown[];
}

interface Drawn {
  id: unknown;
  /** the spec it was drawn from — a change means remove + create this one shape */
  sig: string;
}

const sigOf = (s: ShapeSpec) => JSON.stringify([s.shape, s.time, s.price, s.text ?? '', s.overrides]);

export function createAgent(win: Win): Agent {
  const isTop = (() => {
    try {
      return win.top === win;
    } catch {
      return false;
    }
  })();
  /** the shapes we created (by key), and the chart they are on — we never touch any other entity */
  let ours: { chart: TvChart; byKey: Map<string, Drawn> } | null = null;
  let lastSymbol: string | null = null;
  let lastRes: string | null = null;
  let watched: TvChart | null = null;

  const locate = (): { chart: TvChart; via: string } | null => {
    const own = findChartApi(win);
    if (own) return { chart: own.chart, via: `window.${own.via}` };
    if (!isTop) return null;
    const fr = findChartFrame(win.document);
    if (!fr) return null;
    let inner: Window | null = null;
    try {
      inner = fr.el.contentWindow;
    } catch {
      inner = null;
    }
    const found = findChartApi(inner);
    return found ? { chart: found.chart, via: `${fr.via} > ${found.via}` } : null;
  };

  const post = (target: Window | null, msg: PageResponse | PageEvent | PageRequest) => {
    try {
      target?.postMessage(msg, PAGE_ORIGIN);
    } catch {
      /* frame gone */
    }
  };

  const read = (c: TvChart, m: 'symbol' | 'resolution'): string => {
    try {
      return String(c[m]?.() ?? '');
    } catch {
      return '';
    }
  };

  const removeIds = (chart: TvChart, ids: unknown[]) => {
    for (const id of ids) {
      try {
        chart.removeEntity(id);
      } catch {
        /* already gone (the user removed it, or the chart was rebuilt) */
      }
    }
  };

  /** remove every shape WE drew, by id — never removeAllShapes, never the user's drawings */
  const clear = (): void => {
    if (!ours) return;
    const ids = [...ours.byKey.values()].map((d) => d.id);
    removeIds(ours.chart, ids);
    // the chart object may have been replaced: try the current one too (ids are unique per chart)
    const cur = locate()?.chart;
    if (cur && cur !== ours.chart) removeIds(cur, ids);
    ours = null;
  };

  /**
   * Symbol changed → drop our drawings (they belong to the old coin). Interval changed → keep them:
   * the content script syncs again (signal arrows go away on a chart coarser than 15m and come back
   * unchanged from the cache). Either way the content script is told.
   */
  const checkChange = (): void => {
    const found = locate();
    if (!found) return;
    const sym = read(found.chart, 'symbol');
    const res = read(found.chart, 'resolution');
    const symChanged = lastSymbol !== null && sym !== lastSymbol;
    const resChanged = lastRes !== null && res !== lastRes;
    if (symChanged) clear();
    if (symChanged || resChanged) post(win.top ?? win, { ch: CHANNEL, kind: 'evt', type: 'chart-changed' });
    lastSymbol = sym;
    lastRes = res;
    if (watched !== found.chart) {
      watched = found.chart;
      for (const m of [CHART_METHODS.onSymbol, CHART_METHODS.onInterval] as const) {
        try {
          found.chart[m]?.().subscribe(null, () => setTimeout(checkChange, 0));
        } catch {
          /* optional API */
        }
      }
    }
  };

  async function exportBars(chart: TvChart) {
    if (typeof chart.exportData !== 'function') throw new Error('exportData unavailable');
    const d = await withTimeout(chart.exportData({ ...EXPORT_OPTIONS }), 5000);
    const bars = exportToBars(d);
    if (!bars) throw new Error('exportData columns not found');
    let description: string | undefined;
    try {
      description = chart.symbolExt?.()?.description;
    } catch {
      /* optional */
    }
    return { resolution: String(chart.resolution?.() ?? ''), bars, at: Date.now(), description };
  }

  /** ids of every drawing on the chart right now; null when the chart can't tell */
  const present = (chart: TvChart): Set<unknown> | null => {
    try {
      const all = chart.getAllShapes?.();
      return Array.isArray(all) ? new Set(all.map((x) => x.id)) : null;
    } catch {
      return null;
    }
  };

  /**
   * Diff against what we drew: keep identical shapes, remove ours that are no longer wanted, create
   * new or changed ones, and put back ours that vanished (e.g. the user pressed "Remove drawings").
   */
  async function sync(chart: TvChart, shapes: ShapeSpec[]): Promise<DrawResult> {
    if (ours && ours.chart !== chart) clear(); // a rebuilt chart: our old ids mean nothing there
    if (!ours) ours = { chart, byKey: new Map() };
    const mine = ours;
    const want = new Map(shapes.map((s) => [s.key, s]));
    const onChart = present(chart);
    let removed = 0, kept = 0, drawn = 0, failed = 0;
    let error: string | undefined;
    for (const [key, d] of [...mine.byKey]) {
      const s = want.get(key);
      const gone = onChart != null && !onChart.has(d.id);
      if (!s || gone || sigOf(s) !== d.sig) {
        if (!gone) removeIds(chart, [d.id]);
        mine.byKey.delete(key);
        if (!s) removed++;
      }
    }
    for (const [key, s] of want) {
      if (mine.byKey.has(key)) {
        kept++;
        continue;
      }
      try {
        const id = await withTimeout(Promise.resolve(chart.createShape({ time: s.time, price: s.price }, {
          shape: s.shape,
          text: s.text ?? '',
          lock: true,
          disableSelection: true,
          disableSave: true,
          disableUndo: true,
          zOrder: 'top',
          overrides: s.overrides,
        })), SHAPE_TIMEOUT_MS);
        if (id == null) throw new Error('createShape returned nothing');
        mine.byKey.set(key, { id, sig: sigOf(s) });
        drawn++;
      } catch (e) {
        failed++;
        error = e instanceof Error ? e.message : String(e);
      }
    }
    return { drawn, kept, removed, failed, error };
  }

  async function handle(req: PageOp): Promise<unknown> {
    const found = locate();
    if (req.op === 'probe') {
      return { found: !!found, via: found?.via, resolution: found ? String(found.chart.resolution?.() ?? '') : undefined } satisfies ProbeResult;
    }
    if (req.op === 'clear') {
      clear();
      return {};
    }
    if (!found) throw new Error('chart not found');
    lastSymbol ??= read(found.chart, 'symbol');
    lastRes ??= read(found.chart, 'resolution');
    if (req.op === 'export') return exportBars(found.chart);
    if (req.op === 'sync') return sync(found.chart, Array.isArray(req.shapes) ? req.shapes.filter((x) => x && typeof x.key === 'string') : []);
    throw new Error('unknown op');
  }

  const onMessage = (ev: MessageEvent): void => {
    const m: unknown = ev.data;
    if (!isPageMessage(m) || m.kind !== 'req') return;
    if (ev.origin !== PAGE_ORIGIN) return;
    // top: requests come from the content script on this window; inner frame: forwarded by the top instance
    const fromSelf = ev.source === win;
    const fromTop = !isTop && ev.source === win.top;
    if (!fromSelf && !fromTop) return;
    const reply = (r: Omit<PageResponse, 'ch' | 'kind' | 'id'>) => post(fromSelf ? win : win.top, { ch: CHANNEL, kind: 'res', id: m.id, ...r });
    if (isTop && !locate() && m.req.op !== 'clear') {
      // strategy 3: the chart lives in a frame we can't reach directly — let the script there answer
      const fr = findChartFrame(win.document);
      if (fr) {
        post(fr.el.contentWindow, m);
        return;
      }
    }
    handle(m.req).then(
      (data) => reply({ ok: true, data }),
      (e: unknown) => reply({ ok: false, error: e instanceof Error ? e.message : String(e) }),
    );
  };

  win.addEventListener('message', onMessage);
  const relisten = setInterval(() => win.addEventListener('message', onMessage), 1000);
  const watch = setInterval(checkChange, CHANGE_CHECK_MS);

  return {
    stop() {
      clearInterval(relisten);
      clearInterval(watch);
      win.removeEventListener('message', onMessage);
      clear();
    },
    handle,
    ownIds: () => (ours ? [...ours.byKey.values()].map((d) => d.id) : []),
  };
}
