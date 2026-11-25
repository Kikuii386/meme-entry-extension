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

export function createAgent(win: Win): Agent {
  const isTop = (() => {
    try {
      return win.top === win;
    } catch {
      return false;
    }
  })();
  /** ids of the shapes we created, and the chart they are on */
  let ours: { chart: TvChart; ids: unknown[] } | null = null;
  let lastKey: string | null = null;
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

  const keyOf = (c: TvChart): string => {
    try {
      return `${c.symbol?.() ?? ''}|${c.resolution?.() ?? ''}`;
    } catch {
      return '';
    }
  };

  const clear = (): void => {
    if (!ours) return;
    for (const id of ours.ids) {
      try {
        ours.chart.removeEntity(id);
      } catch {
        /* already gone with the old chart */
      }
    }
    // the chart object may have been replaced: try the current one too (ids are unique per chart)
    const cur = locate()?.chart;
    if (cur && cur !== ours.chart) {
      for (const id of ours.ids) {
        try {
          cur.removeEntity(id);
        } catch {
          /* not on this chart */
        }
      }
    }
    ours = null;
  };

  /** symbol / interval changed (or the chart was rebuilt): drop our drawings and tell the content script */
  const checkChange = (): void => {
    const found = locate();
    if (!found) return;
    const key = keyOf(found.chart);
    if (lastKey !== null && key !== lastKey) {
      clear();
      post(win.top ?? win, { ch: CHANNEL, kind: 'evt', type: 'chart-changed' });
    }
    lastKey = key;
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

  async function draw(chart: TvChart, shapes: ShapeSpec[]): Promise<DrawResult> {
    clear();
    const ids: unknown[] = [];
    ours = { chart, ids };
    let failed = 0;
    let error: string | undefined;
    for (const s of shapes) {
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
        ids.push(id);
      } catch (e) {
        failed++;
        error = e instanceof Error ? e.message : String(e);
      }
    }
    return { drawn: ids.length, failed, error };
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
    lastKey ??= keyOf(found.chart);
    if (req.op === 'export') return exportBars(found.chart);
    if (req.op === 'draw') return draw(found.chart, Array.isArray(req.shapes) ? req.shapes : []);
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
    ownIds: () => ours?.ids.slice() ?? [],
  };
}
