import { normalizeSettings, type Settings } from '../core/settings';
import { parsePairPath } from '../core/parse';
import type { FullResult } from '../background/analyze';
import { reportError, send, type PairRef } from '../shared/messages';
import type { DrawResult } from '../shared/pageProtocol';
import { FIND_TIMEOUT_MS, findChartFrame } from './anchors';
import { PageBridge } from './bridge';
import { claimInstance, contextAlive } from './guard';
import { tfFromResolution } from '../core/chartData';
import type { SavedBacktest } from '../shared/backtestView';
import { chartShapes, errorModel, pastTradeShapes, tableModel, type Action, type State } from './model';
import { HOST_TAG, Overlay } from './overlay';

// Content script rules (SPEC §8–9, skill §7):
//  - Dexscreener's DOM is touched only through src/content/anchors.ts (find the chart iframe)
//  - the overlay lives in a closed Shadow DOM; there is no floating panel
//  - the verdict comes from the background; this script only places the table and asks the page
//    script (src/page) to read the chart's candles and draw our lines
//  - SPA navigation: Navigation API events + URL polling as the fallback
//  - one overlay only: a second copy of this script does nothing, and a copy whose extension was
//    reloaded (context gone) tears itself down

const REFRESH_MS = 60_000;

let current: PairRef | null = null;
let shown: PairRef | null = null;
let seq = 0;
let loading = false;
/** the chart changed while a load was running → load again when it ends */
let reloadAfter = false;
let settings: Settings = normalizeSettings(undefined);
/** timeframe the chart shows (from the last export), for the past-trade markers */
let chartTf: string | null = null;
/** backtest behind the past-trade markers, per pair + TF (run once in the background) */
let past: { key: string; saved: SavedBacktest } | null = null;
const logged = new Set<string>();

const bridge = new PageBridge();
const overlay = new Overlay({ onAction: (a, v) => void act(a, v) });

function logOnce(key: string, message: string): void {
  if (logged.has(key)) return;
  logged.add(key);
  reportError(key, new Error(message));
}

let stopped = false;
const timers: ReturnType<typeof setInterval>[] = [];

/** Extension reloaded / uninstalled: stop everything, remove the overlay and our drawings. */
function stop(): void {
  if (stopped) return;
  stopped = true;
  timers.forEach(clearInterval);
  window.removeEventListener('popstate', checkUrl);
  overlay.destroy();
  bridge.call({ op: 'clear' }, 1000).catch(() => undefined).finally(() => bridge.destroy());
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Find the chart iframe and read its candles, retrying until the deadline (the chart loads after the page). */
async function readChart(my: number, deadline: number): Promise<{ anchor: HTMLIFrameElement | null; payload?: unknown }> {
  let anchor: HTMLIFrameElement | null = null;
  for (;;) {
    anchor = findChartFrame(document)?.el ?? null;
    if (anchor) {
      try {
        const payload = await bridge.call<{ bars?: unknown[] }>({ op: 'export' }, 5000);
        // right after a symbol / interval change the chart can still be empty — keep trying
        if (Array.isArray(payload?.bars) && payload.bars.length > 0) return { anchor, payload };
      } catch {
        /* chart not ready yet */
      }
    }
    if (my !== seq || Date.now() >= deadline) return { anchor };
    await sleep(500);
  }
}

const pastKey = (ref: PairRef, tf: string) => `${ref.chain}|${ref.pair.toLowerCase()}|${tf}`;

/** the backtest for the past-trade markers: reuse it for this pair + TF, otherwise run one (not saved for the popup) */
async function pastBacktest(ref: PairRef, full: FullResult): Promise<SavedBacktest | null> {
  if (!settings.overlay.pastTrades || !chartTf || chartTf !== full.tfKey) return null;
  const key = pastKey(ref, full.tfKey);
  if (past?.key === key) return past.saved;
  try {
    const saved = await send({ type: 'backtest:run', ref, save: false });
    past = { key, saved };
    return saved;
  } catch {
    return null; // markers are optional; the table never depends on them
  }
}

async function draw(full: FullResult, state: State, ref?: PairRef): Promise<void> {
  const cached = ref && past?.key === pastKey(ref, full.tfKey) ? past.saved : null;
  await drawShapes(full, state, cached);
  // first time on this pair + TF: draw the lines now, add the markers once the backtest is back
  if (ref && !cached && settings.overlay.pastTrades) {
    const saved = await pastBacktest(ref, full);
    if (saved && sameRef(ref, current) && overlay.state.full === full) await drawShapes(full, state, saved);
  }
}

async function drawShapes(full: FullResult, state: State, saved: SavedBacktest | null): Promise<void> {
  const shapes = [
    ...chartShapes(full, state, settings.overlay),
    ...pastTradeShapes(saved, chartTf, full.chartScale?.factor, settings.overlay),
  ];
  if (!shapes.length) {
    const wanted = settings.overlay.draw && state === 'entry';
    overlay.set({ drawIssue: wanted && !full.chartScale ? 'chart unit unknown' : null });
    await bridge.call({ op: 'clear' }, 2000).catch(() => undefined);
    return;
  }
  try {
    const r = await bridge.call<DrawResult>({ op: 'draw', shapes }, shapes.length * 3000 + 2000);
    overlay.set({ drawIssue: r.failed ? (r.error ?? 'draw failed') : null });
  } catch (e) {
    overlay.set({ drawIssue: e instanceof Error ? e.message : String(e) });
  }
}

async function load(ref: PairRef, opts: { chartWaitMs?: number } = {}): Promise<void> {
  const my = ++seq;
  loading = true;
  reloadAfter = false;
  const fresh = !sameRef(ref, shown);
  if (fresh) {
    overlay.set({ model: null, full: null, expanded: false, drawIssue: null, backtest: null, note: null, fallback: false, editing: null });
    void bridge.call({ op: 'clear' }, 1000).catch(() => undefined);
  }
  try {
    // first load of a pair: wait up to ~10 s for the chart; refreshes don't wait
    const { anchor, payload } = await readChart(my, Date.now() + (fresh ? FIND_TIMEOUT_MS : (opts.chartWaitMs ?? 0)));
    if (my !== seq) return;
    const res = (payload as { resolution?: unknown } | undefined)?.resolution;
    chartTf = typeof res === 'string' ? tfFromResolution(res) : null;
    overlay.set({ anchor, fallback: !anchor || overlay.state.fallback });
    if (!anchor) logOnce('chart-not-found', 'chart iframe not found — showing the badge');
    else if (payload === undefined) logOnce('chart-api-not-found', 'chart API / exportData not available — candles from GeckoTerminal');
    const full = await send({ type: 'analyze:full', ref, chart: payload });
    if (my !== seq) return;
    shown = ref;
    const model = tableModel(full);
    overlay.set({ model, full });
    await draw(full, model.state, ref);
  } catch (e) {
    if (!contextAlive()) return stop();
    if (my === seq) {
      shown = ref;
      overlay.set({ model: errorModel(), full: null, note: null });
      void bridge.call({ op: 'clear' }, 1000).catch(() => undefined);
      reportError('content: load', e);
    }
  } finally {
    if (my === seq) {
      loading = false;
      if (reloadAfter && current) setTimeout(() => current && void load(current, { chartWaitMs: 3000 }), 800);
    }
  }
}

async function backtest(): Promise<void> {
  if (!current) return;
  const ref = current;
  overlay.set({ backtest: 'running' });
  try {
    const saved = await send({ type: 'backtest:run', ref });
    if (sameRef(ref, current)) {
      overlay.set({ backtest: saved });
      past = { key: pastKey(ref, saved.tfKey), saved }; // the markers follow the backtest the user just ran
      if (overlay.state.full && overlay.state.model) void draw(overlay.state.full, overlay.state.model.state, ref);
    }
  } catch (e) {
    if (sameRef(ref, current)) overlay.set({ backtest: { error: e instanceof Error ? e.message : String(e) } });
  }
}

const ACTION_FAILED: Record<Action, string> = {
  watch: 'Watch failed', unwatch: 'Unwatch failed', entered: 'Entered failed', sold: 'Sold failed', closed: 'Closed failed',
  edit: 'Edit failed', undo: 'Undo failed', backtest: 'Backtest failed',
};

/**
 * A card button (v0.3 spec §5). The trade state comes only from these presses; the price recorded
 * for Sold / Closed is the card's current price. Every press re-runs the analysis so the card follows.
 */
async function act(a: Action, value?: number): Promise<void> {
  if (!current) return;
  const ref = current;
  const full = overlay.state.full;
  if (a === 'backtest') return backtest();
  try {
    const px = full?.chart?.price;
    const id = full?.trade?.id;
    if (a === 'watch') {
      const r = await send({ type: 'wl:add', ref });
      overlay.set({ note: r.kind === 'full' ? 'Watchlist full' : null });
    } else if (a === 'unwatch') {
      if (full?.watchId) await send({ type: 'wl:remove', id: full.watchId });
    } else if (a === 'entered') {
      if (!value) return;
      await send({ type: 'trade:act', action: { kind: 'enter', ref, symbol: full?.ctx.pair.baseToken.symbol ?? '?', entry: value } });
    } else if (a === 'edit') {
      if (!value || !id) return;
      await send({ type: 'trade:act', action: { kind: 'edit', id, entry: value } });
    } else if (!id) {
      return;
    } else if (a === 'undo') {
      await send({ type: 'trade:act', action: { kind: 'undo', id } });
    } else {
      if (!px) return;
      await send({ type: 'trade:act', action: a === 'sold' ? { kind: 'sold', id, px } : { kind: 'close', id, px } });
    }
  } catch (e) {
    if (sameRef(ref, current)) overlay.set({ note: ACTION_FAILED[a] });
    reportError(`content: ${a}`, e);
    return;
  }
  if (sameRef(ref, current)) await load(ref);
}

const sameRef = (a: PairRef | null, b: PairRef | null) =>
  !!a && !!b && a.chain === b.chain && a.pair.toLowerCase() === b.pair.toLowerCase();

/** Dexscreener is a SPA: poll the URL instead of relying on page events (isolated world can't hook history). */
function checkUrl(): void {
  if (stopped) return;
  if (!contextAlive()) return stop();
  // the chart iframe is rebuilt on some navigations: re-attach the table to the new one
  if (overlay.state.anchor && !overlay.state.anchor.isConnected) overlay.set({ anchor: findChartFrame(document)?.el ?? null });
  const ref = parsePairPath(location.pathname);
  if (sameRef(ref, current) || (!ref && !current)) return;
  current = ref;
  if (!ref) {
    seq++;
    shown = null;
    overlay.set({ model: null, full: null, anchor: null });
    void bridge.call({ op: 'clear' }, 1000).catch(() => undefined);
    return;
  }
  void load(ref);
}

async function loadSettings(): Promise<void> {
  try {
    settings = normalizeSettings((await chrome.storage.local.get('settings')).settings);
    overlay.set({ opacity: settings.overlay.opacity });
  } catch {
    /* defaults */
  }
}

async function init(): Promise<void> {
  if (!claimInstance(window as unknown as Record<string, unknown>, () => !stopped && contextAlive())) return;
  // overlays left by an earlier (now dead) copy of the extension, and the old floating panel
  for (const el of document.querySelectorAll(`${HOST_TAG}, meme-entry-panel`)) el.remove();
  await loadSettings();
  bridge.onChartChanged(() => {
    // symbol / interval changed on the chart: our drawings are already gone; analyse again once the
    // chart has its new bars (or right after the running load)
    if (!current) return;
    if (loading) reloadAfter = true;
    else setTimeout(() => current && void load(current, { chartWaitMs: 3000 }), 800);
  });
  checkUrl();
  timers.push(setInterval(checkUrl, 800));
  window.addEventListener('popstate', checkUrl);
  // Navigation API (Chrome 102+) fires on SPA route changes; polling stays as the fallback
  const nav = (window as unknown as { navigation?: EventTarget }).navigation;
  nav?.addEventListener?.('navigatesuccess', () => setTimeout(checkUrl, 0));
  // settings (costs, strategy, overlay) affect the verdict, the plan and the drawings → re-run
  chrome.storage.onChanged.addListener((changes, area) => {
    if (stopped || area !== 'local' || !changes.settings) return;
    past = null; // strategy / cost settings change the backtest behind the markers
    void loadSettings().then(() => current && load(current));
  });
  timers.push(setInterval(() => {
    if (current && document.visibilityState === 'visible' && !loading) void load(current);
  }, REFRESH_MS));
}

init().catch((e) => reportError('content: init', e));
