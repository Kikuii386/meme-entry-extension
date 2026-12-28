// Page script (MAIN world, every Dexscreener frame): finds the TradingView chart, reads its candles
// and draws our lines on it. It only ever acts on the chart and on shapes it created itself.
//
// Routing: the content script posts requests to the top window. The top instance looks for the chart
//  1. on its own window, 2. on a same-origin chart iframe's window (Dexscreener: about:blank iframe),
//  3. otherwise it forwards the request into the chart iframe, where this same script answers.
// The chart iframe can be rewritten with document.open(), which drops window listeners: the listener
// is re-added at every look (adding the same function twice is a no-op).
//
// Timers (v0.8.8): the chart's own symbol / interval events tell of a change; a look every 5 s is the fallback. None in a
// hidden tab, none in a frame whose chart the top window reaches itself, none after 15 s without a chart (until asked).

import {
  CHART_METHODS, EXPORT_OPTIONS, PAGE_ORIGIN, exportToBars, findChartApi, findChartFrame, type TvChart,
} from '../content/anchors';
import {
  CHANNEL, HISTORY, isPageMessage, type DrawResult, type HistoryResult, type PageEvent, type PageOp, type PageRequest, type PageResponse,
  type ProbeResult, type ShapeSpec,
} from '../shared/pageProtocol';

export const SHAPE_TIMEOUT_MS = 3000;
export const LOOK_MS = 5000;
const GIVE_UP_MS = 15_000;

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
  const checkChange = (found = locate()): void => {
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
          found.chart[m]?.().subscribe(null, () => setTimeout(() => checkChange(), 0));
        } catch {
          /* optional API */
        }
      }
    }
  };

  async function exportBars(chart: TvChart, timeoutMs = 5000) {
    if (typeof chart.exportData !== 'function') throw new Error('exportData unavailable');
    const d = await withTimeout(chart.exportData({ ...EXPORT_OPTIONS }), timeoutMs);
    const full = exportToBars(d);
    const bars = full ?? exportToBars(d, false); // Volume switched off on the chart: the bars are still the price
    if (!bars) throw new Error('exportData columns not found');
    let description: string | undefined;
    try {
      description = chart.symbolExt?.()?.description;
    } catch {
      /* optional */
    }
    return { resolution: String(chart.resolution?.() ?? ''), bars, at: Date.now(), description, ...(full ? {} : { noVolume: true }) };
  }

  const sleep = (ms: number) => new Promise<void>((r) => win.setTimeout(r, ms));

  /**
   * The backtest's history read (v0.4.5): only on a 15m chart. Zoom the visible range out to the last
   * 31 days so the chart loads those bars, poll exportData until the first bar reaches that far back
   * (or, once bars came back, the count stops growing for 1.5 s, or 8 s pass), then put the user's range back — always, also
   * on error. The interval, symbol, drawings and studies are never touched.
   */
  async function history(chart: TvChart): Promise<HistoryResult> {
    if (read(chart, 'resolution') !== '15') return { ok: false, reason: 'interval' };
    if (typeof chart.getVisibleRange !== 'function' || typeof chart.setVisibleRange !== 'function' || typeof chart.exportData !== 'function') {
      return { ok: false, reason: 'unsupported' };
    }
    let saved: { from: number; to: number };
    try {
      saved = chart.getVisibleRange();
    } catch {
      return { ok: false, reason: 'unsupported' };
    }
    if (!saved || !Number.isFinite(saved.from) || !Number.isFinite(saved.to)) return { ok: false, reason: 'unsupported' };
    const start = Date.now();
    const to = Math.floor(start / 1000);
    const from = to - HISTORY.days * 86400;
    let got: Awaited<ReturnType<typeof exportBars>> | null = null;
    try {
      try {
        await withTimeout(Promise.resolve(chart.setVisibleRange({ from, to })), HISTORY.maxMs);
      } catch {
        /* the chart may still load what it can — keep reading */
      }
      let count = -1;
      let grewAt = Date.now();
      for (;;) {
        try {
          const r = await exportBars(chart, HISTORY.exportMs);
          if (r.noVolume) throw new Error('no volume'); // the backtest needs it
          if (r.bars.length > count) {
            count = r.bars.length;
            grewAt = Date.now();
          }
          got = r;
          if (r.bars.length && r.bars[0][0] <= from) break;
        } catch {
          /* keep the last good read */
        }
        const t = Date.now();
        // the stall rule counts only once bars came back; before that keep trying until 8 s
        if ((got && t - grewAt >= HISTORY.stallMs) || t - start >= HISTORY.maxMs) break;
        await sleep(HISTORY.pollMs);
      }
    } finally {
      try {
        await withTimeout(Promise.resolve(chart.setVisibleRange({ from: saved.from, to: saved.to })), 2000);
      } catch {
        /* nothing more we can do */
      }
    }
    if (!got || !got.bars.length) return { ok: false, reason: 'empty' };
    return {
      ok: true, resolution: got.resolution, bars: got.bars, firstT: got.bars[0][0], lastT: got.bars[got.bars.length - 1][0], at: got.at,
      description: got.description,
    };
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
    wake();
    if (req.op === 'export') return exportBars(found.chart);
    if (req.op === 'resolution') {
      if (typeof found.chart.setResolution !== 'function') throw new Error('setResolution unavailable');
      void found.chart.setResolution(req.to);
      return {};
    }
    if (req.op === 'history') return history(found.chart); // `found` is looked up fresh for every request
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

  /** the top window reads this frame's chart by itself: only answer when asked */
  const led = (() => {
    try {
      return !isTop && !!win.top?.document;
    } catch {
      return false; // another origin
    }
  })();
  let timer: ReturnType<typeof setInterval> | undefined;
  let since = 0;
  const rest = (): void => {
    clearInterval(timer);
    timer = undefined;
  };
  const listen = (): void => {
    win.addEventListener('message', onMessage);
    win.document.addEventListener('visibilitychange', onShow);
  };
  const look = (): void => {
    listen();
    const found = locate();
    if (found) {
      since = Date.now();
      checkChange(found);
    } else if (Date.now() - since >= GIVE_UP_MS) rest();
  };
  function wake(): void {
    if (timer || led || win.document.visibilityState === 'hidden') return;
    since = Date.now();
    timer = setInterval(look, LOOK_MS);
    look();
  }
  function onShow(): void {
    if (win.document.visibilityState === 'hidden') rest();
    else wake();
  }
  listen();
  wake();

  return {
    stop() {
      rest();
      win.removeEventListener('message', onMessage);
      win.document.removeEventListener('visibilitychange', onShow);
      clear();
    },
    handle,
    ownIds: () => (ours ? [...ours.byKey.values()].map((d) => d.id) : []),
  };
}
