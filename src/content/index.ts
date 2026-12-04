import { normalizeSettings, type Settings } from '../core/settings';
import { parsePairPath } from '../core/parse';
import { supplyOf } from '../core/format';
import type { FullResult } from '../background/analyze';
import { reportError, send, type PairRef } from '../shared/messages';
import { toHeld } from '../shared/trades';
import { HISTORY_BRIDGE_MS, type DrawResult, type HistoryRequest, type HistoryResult, type ShapeSpec } from '../shared/pageProtocol';
import { FIND_TIMEOUT_MS, findChartFrame } from './anchors';
import { PageBridge } from './bridge';
import { claimInstance, contextAlive } from './guard';
import {
  arrowShapes, cacheKey, chart15m, computeArrows, DEFAULT_TOGGLES, emptyCache, heldMarks, mergeArrows, scaleHeld, normalizeCache, normalizeToggles, sameCache, TOGGLES_KEY,
  type ArrowCache, type ArrowToggles,
} from './arrows';
import { chartShapes, errorModel, tableModel, type Action, type State } from './model';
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
/** the chart's last export (its own bars, in its unit) — signal arrows and press times use these */
let lastPayload: { resolution: string; bars: number[][] } | null = null;
/** Entry signals / Sell signals / Closed trades switches (chrome.storage.sync, all coins) */
let toggles: ArrowToggles = DEFAULT_TOGGLES;
const logged = new Set<string>();

const bridge = new PageBridge();
const overlay = new Overlay({ onAction: (a, v) => void act(a, v), onToggle: (k) => void toggle(k) });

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

async function loadCache(key: string): Promise<ArrowCache> {
  try {
    return normalizeCache((await chrome.storage.local.get(key))[key]);
  } catch {
    return emptyCache();
  }
}

/** pair + chart unit our drawings belong to; a change clears all of ours (v0.3 spec §6 rule 5) */
let drawnScope: string | null = null;

/** remove every shape we drew (by our own ids) */
function clearOurs(): void {
  drawnScope = null;
  void bridge.call({ op: 'clear' }, 1000).catch(() => undefined);
}

/**
 * Everything we draw, as one keyed set the page script diffs against what is on the chart
 * (v0.3 spec §6): lines for the state, the user's trades, and the switched-on signal arrows from
 * the cache (rule 4). Our shapes are removed only by their own ids; the user's drawings are never touched.
 */
async function draw(full: FullResult, state: State): Promise<void> {
  const unit = full.chartScale?.unit ?? null;
  const pairAddr = full.ctx.pair.pairAddress;
  const scope = unit ? `${pairAddr.toLowerCase()}|${unit}` : null;
  if (scope !== drawnScope) {
    await bridge.call({ op: 'clear' }, 2000).catch(() => undefined);
    drawnScope = scope;
  }
  if (!unit || !settings.overlay.draw) {
    const wanted = settings.overlay.draw && (state === 'entry' || state === 'holding' || state === 'wait');
    overlay.set({ drawIssue: wanted && !unit ? 'chart unit unknown' : null });
    return;
  }
  const bars = lastPayload?.bars ?? [];
  const barTimes = bars.map((b) => b[0]);
  let arrows: ShapeSpec[] = [];
  const cs15 = lastPayload ? chart15m(lastPayload.resolution, bars) : null; // null: chart coarser than 15m → no signal arrows
  if (cs15 && cs15.length > 1) {
    const key = cacheKey(pairAddr, unit);
    const cache = await loadCache(key);
    const merged = mergeArrows(cache, computeArrows(cs15), Date.now() / 1000);
    if (!sameCache(cache, merged)) await chrome.storage.local.set({ [key]: merged }).catch(() => undefined);
    // the held trade's rule sales, in the chart unit, recomputed every draw (kind 2, v0.7.4)
    const f = full.chartScale?.factor;
    const t = full.trade;
    const held = t && f && f > 0 ? heldMarks(cs15, scaleHeld(toHeld(t), f), full.stopFrac) : null;
    arrows = arrowShapes(merged, toggles, { from: cs15[0].t, to: cs15[cs15.length - 2].t }, held);
  }
  const shapes = [
    ...chartShapes(full, state, settings.overlay, { barTimes, showClosed: toggles.closed, closedHere: full.closedHere }),
    ...arrows,
  ];
  try {
    const r = await bridge.call<DrawResult>({ op: 'sync', shapes }, (shapes.length + 2) * 3000);
    overlay.set({ drawIssue: r.failed ? (r.error ?? 'draw failed') : null });
  } catch (e) {
    overlay.set({ drawIssue: e instanceof Error ? e.message : String(e) });
  }
}

/** a switch in the expanded card: arrows appear / go away at once; the choice applies to every coin */
async function toggle(kind: keyof ArrowToggles): Promise<void> {
  toggles = { ...toggles, [kind]: !toggles[kind] };
  overlay.set({ toggles });
  const { full, model } = overlay.state;
  if (full && model) void draw(full, model.state);
  try {
    await chrome.storage.sync.set({ [TOGGLES_KEY]: toggles });
  } catch (e) {
    reportError('content: toggles', e);
  }
}

async function load(ref: PairRef, opts: { chartWaitMs?: number } = {}): Promise<void> {
  const my = ++seq;
  loading = true;
  reloadAfter = false;
  const fresh = !sameRef(ref, shown);
  if (fresh) {
    overlay.set({ model: null, full: null, expanded: false, drawIssue: null, backtest: null, note: null, fallback: false, editing: null });
    clearOurs();
  }
  try {
    // first load of a pair: wait up to ~10 s for the chart; refreshes don't wait
    const { anchor, payload } = await readChart(my, Date.now() + (fresh ? FIND_TIMEOUT_MS : (opts.chartWaitMs ?? 0)));
    if (my !== seq) return;
    const p = payload as { resolution?: unknown; bars?: unknown } | undefined;
    lastPayload = typeof p?.resolution === 'string' && Array.isArray(p.bars) ? { resolution: p.resolution, bars: p.bars as number[][] } : null;
    overlay.set({ anchor, fallback: !anchor || overlay.state.fallback });
    if (!anchor) logOnce('chart-not-found', 'chart iframe not found — showing the badge');
    else if (payload === undefined) logOnce('chart-api-not-found', 'chart API / exportData not available — candles from GeckoTerminal');
    const full = await send({ type: 'analyze:full', ref, chart: payload });
    if (my !== seq) return;
    shown = ref;
    const model = tableModel(full);
    overlay.set({ model, full });
    await draw(full, model.state);
  } catch (e) {
    if (!contextAlive()) return stop();
    if (my === seq) {
      shown = ref;
      overlay.set({ model: errorModel(), full: null, note: null });
      clearOurs();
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
    }
  } catch (e) {
    if (sameRef(ref, current)) overlay.set({ backtest: { error: e instanceof Error ? e.message : String(e) } });
  }
}

/**
 * The background's backtest asks for the chart's history (v0.4.5). Answered only for the pair this tab
 * shows; the page script zooms out, reads and puts the view back. Any failure → the backtest uses GeckoTerminal.
 */
function onHistory(req: HistoryRequest, reply: (r: HistoryResult) => void): void {
  const ref = current;
  if (!ref || !sameRef(ref, { chain: req.chain, pair: req.pair }) || !findChartFrame(document)) {
    reply({ ok: false, reason: 'no-chart' });
    return;
  }
  bridge.call<HistoryResult>({ op: 'history' }, HISTORY_BRIDGE_MS).then(
    (r) => reply(r && typeof r === 'object' && 'ok' in r ? r : { ok: false, reason: 'empty' }),
    () => reply({ ok: false, reason: 'no-chart' }),
  );
}

const ACTION_FAILED: Record<Action, string> = {
  watch: 'Watch failed', unwatch: 'Unwatch failed', entered: 'Entered failed', sold: 'Sold failed', closed: 'Closed failed', closeDrop: 'Closed failed',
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
      const pr = full?.ctx.pair;
      const name = pr ? `${pr.baseToken.symbol}/${pr.quoteToken?.symbol ?? '?'}` : '?';
      await send({ type: 'trade:act', action: { kind: 'enter', ref, symbol: name, entry: value, supply: supplyOf(pr) } });
    } else if (a === 'edit') {
      if (!value || !id) return;
      await send({ type: 'trade:act', action: { kind: 'edit', id, entry: value } });
    } else if (!id) {
      return;
    } else if (a === 'undo') {
      await send({ type: 'trade:act', action: { kind: 'undo', id } });
    } else {
      if (!px) return;
      await send({ type: 'trade:act', action: a === 'sold' ? { kind: 'sold', id, px } : { kind: 'close', id, px, rewatch: a !== 'closeDrop' } });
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
    clearOurs();
    return;
  }
  void load(ref);
}

async function loadSettings(): Promise<void> {
  try {
    settings = normalizeSettings((await chrome.storage.sync.get('settings')).settings);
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
  try {
    toggles = normalizeToggles((await chrome.storage.sync.get(TOGGLES_KEY))[TOGGLES_KEY]);
    overlay.set({ toggles });
  } catch {
    /* defaults: all off */
  }
  bridge.onChartChanged(() => {
    // symbol / interval changed on the chart: our drawings are already gone; analyse again once the
    // chart has its new bars (or right after the running load)
    if (!current) return;
    if (loading) reloadAfter = true;
    else setTimeout(() => current && void load(current, { chartWaitMs: 3000 }), 800);
  });
  chrome.runtime.onMessage.addListener((msg: unknown, sender, sendResponse) => {
    const m = msg as Partial<HistoryRequest> | null;
    if (stopped || sender.id !== chrome.runtime.id || m?.type !== 'chart:history' || typeof m.chain !== 'string' || typeof m.pair !== 'string') return;
    onHistory(m as HistoryRequest, sendResponse);
    return true; // async answer
  });
  checkUrl();
  timers.push(setInterval(checkUrl, 800));
  window.addEventListener('popstate', checkUrl);
  // Navigation API (Chrome 102+) fires on SPA route changes; polling stays as the fallback
  const nav = (window as unknown as { navigation?: EventTarget }).navigation;
  nav?.addEventListener?.('navigatesuccess', () => setTimeout(checkUrl, 0));
  // settings (costs, strategy, overlay) affect the verdict, the plan and the drawings → re-run
  chrome.storage.onChanged.addListener((changes, area) => {
    if (stopped) return;
    if (area === 'sync' && changes[TOGGLES_KEY]) {
      toggles = normalizeToggles(changes[TOGGLES_KEY].newValue);
      overlay.set({ toggles });
      const { full, model } = overlay.state;
      if (full && model) void draw(full, model.state);
    }
    if (area === 'sync' && changes.settings) void loadSettings().then(() => current && load(current));
    // a press or Watch / Unwatch on another computer (or the popup): the open card follows
    else if (area === 'sync' && current && !loading && Object.keys(changes).some((k) => /^(trade|w|rc):/.test(k))) void load(current);
  });
  timers.push(setInterval(() => {
    if (current && document.visibilityState === 'visible' && !loading) void load(current);
  }, REFRESH_MS));
}

init().catch((e) => reportError('content: init', e));
