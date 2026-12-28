import { normalizeSettings, type Settings } from '../core/settings';
import { parsePairPath } from '../core/parse';
import { supplyOf } from '../core/format';
import type { FullResult } from '../background/analyze';
import { reportError, send, type PairRef } from '../shared/messages';
import { chartPriceNow, parseChartPayload } from '../core/chartData';
import { HELD_TEXT, toHeld } from '../shared/trades';
import { HISTORY_BRIDGE_MS, type DrawResult, type HistoryRequest, type HistoryResult } from '../shared/pageProtocol';
import { FIND_TIMEOUT_MS, findChartFrame } from './anchors';
import { PageBridge } from './bridge';
import { claimInstance, contextAlive } from './guard';
import {
  chartMarks, DEFAULT_TOGGLES, scaleHeld, normalizeToggles, TOGGLES_KEY,
  type ArrowToggles,
} from './arrows';
import { chartShapes, errorModel, keepLast, loadingModel, pressNote, tableModel, type Action, type State } from './model';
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
/** a Sold / Closed press waits this long for a price of now (v0.8.5) */
const PRESS_PRICE_MS = 3_000;
const NOTE_MS = 60_000;

let current: PairRef | null = null;
let shown: PairRef | null = null;
/** the pair the card on screen belongs to (from "Loading…" on) */
let carded: PairRef | null = null;
/** when the card's data last loaded completely (ms); 0 = never for this pair */
let loadedAt = 0;
/** something changed while the tab was hidden: load when it is shown again */
let dirty = false;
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
const overlay = new Overlay({ onAction: (a, v, soldT) => void act(a, v, soldT), onToggle: (k) => void toggle(k) });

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
  document.removeEventListener('visibilitychange', onVisible);
  bridge.call({ op: 'clear' }, 1000).catch(() => undefined).finally(() => bridge.destroy());
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Find the chart iframe and read its candles, retrying until the deadline (the chart loads after the page). */
async function readChart(my: number, deadline: number): Promise<{ anchor: HTMLIFrameElement | null; payload?: unknown }> {
  let anchor: HTMLIFrameElement | null = null;
  for (;;) {
    anchor = findChartFrame(document)?.el ?? null;
    if (my === seq && anchor && overlay.state.anchor !== anchor) overlay.set({ anchor }); // the card moves into the chart as soon as there is one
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

/** pair + chart unit our drawings belong to; a change clears all of ours (v0.3 spec §6 rule 5) */
let drawnScope: string | null = null;

/** remove every shape we drew (by our own ids) */
function clearOurs(): void {
  drawnScope = null;
  void bridge.call({ op: 'clear' }, 1000).catch(() => undefined);
}

/**
 * Everything we draw, as one keyed set the page script diffs against what is on the chart
 * (v0.3 spec §6): lines for the state, the user's trades, and the marks recomputed from the chart's current bars
 * (v0.7.5). Our shapes are removed only by their own ids; the user's drawings are never touched.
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
  // marks from the chart's own bars of this draw only (v0.7.5); the held trade's prices in the chart unit
  const f = full.chartScale?.factor;
  const t = full.trade;
  const held = t && f && f > 0 ? { trade: scaleHeld(toHeld(t), f), stopFrac: full.stopFrac } : null;
  const arrows = chartMarks(lastPayload, toggles, held);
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

const visible = () => document.visibilityState === 'visible';

/** the tab is shown again: load what it missed, or refresh data older than a minute (v0.8.4) */
function onVisible(): void {
  if (stopped || !visible() || !current || loading) return;
  if (dirty || Date.now() - loadedAt > REFRESH_MS) void load(current);
}

/**
 * Analyse the pair and show it. v0.8.4: a hidden tab does nothing (it loads when it is shown); a new pair's card appears
 * at once as "Loading…", then with what is known without candles ("Candles waiting"), then complete — it never waits for
 * GeckoTerminal; a refresh that fails keeps the last card, lines and arrows, marked "Data from 08:52".
 */
async function load(ref: PairRef, opts: { chartWaitMs?: number } = {}): Promise<void> {
  const my = ++seq;
  loading = false;
  reloadAfter = false;
  if (!sameRef(ref, carded)) {
    carded = ref;
    loadedAt = 0;
    lastPayload = null;
    const anchor = findChartFrame(document)?.el ?? null;
    overlay.set({
      model: visible() ? loadingModel() : null, full: null, expanded: false, drawIssue: null, backtest: null, note: null, editing: null, dataFrom: null,
      anchor, fallback: true, // no chart yet: the one-line badge until there is one
    });
    clearOurs();
  }
  if (!visible()) {
    dirty = true;
    return;
  }
  dirty = false;
  loading = true;
  if (!overlay.state.model) overlay.set({ model: loadingModel() });
  const complete = () => overlay.state.full && !overlay.state.full.waiting;
  if (!complete()) {
    void send({ type: 'analyze:full', ref, quick: true }).then((q) => {
      if (my === seq && !complete()) overlay.set({ model: tableModel(q), full: q });
    }, () => undefined); // the complete answer reports what went wrong
  }
  try {
    // first load of a pair: wait up to ~10 s for the chart; refreshes don't wait
    const { anchor, payload } = await readChart(my, Date.now() + (sameRef(ref, shown) ? (opts.chartWaitMs ?? 0) : FIND_TIMEOUT_MS));
    if (my !== seq) return;
    const p = payload as { resolution?: unknown; bars?: unknown } | undefined;
    overlay.set({ anchor });
    if (!anchor) logOnce('chart-not-found', 'chart iframe not found — showing the badge');
    else if (payload === undefined) logOnce('chart-api-not-found', 'chart API / exportData not available — candles from GeckoTerminal');
    const full = await send({ type: 'analyze:full', ref, chart: payload });
    if (my !== seq) return;
    shown = ref;
    const kept = keepLast(complete() ? overlay.state.full : null, full);
    if (kept) {
      overlay.set({ model: tableModel(kept), full: kept, dataFrom: overlay.state.dataFrom ?? loadedAt });
      await draw(kept, tableModel(kept).state); // from the chart's last bars
      return;
    }
    lastPayload = typeof p?.resolution === 'string' && Array.isArray(p.bars) ? { resolution: p.resolution, bars: p.bars as number[][] } : null;
    const model = tableModel(full);
    loadedAt = Date.now();
    overlay.set({ model, full, dataFrom: null });
    await draw(full, model.state);
  } catch (e) {
    if (!contextAlive()) return stop();
    if (my === seq) {
      shown = ref;
      if (complete()) overlay.set({ dataFrom: overlay.state.dataFrom ?? loadedAt });
      else {
        overlay.set({ model: errorModel(), full: null, note: null });
        clearOurs();
      }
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
  edit: 'Edit failed', editSold: 'Edit failed', undo: 'Undo failed', backtest: 'Backtest failed',
};

/** a note goes away by itself: it is about the press just made */
let noteTimer: ReturnType<typeof setTimeout> | undefined;
function note(text: string | null): void {
  clearTimeout(noteTimer);
  overlay.set({ note: text });
  if (text) noteTimer = setTimeout(() => overlay.set({ note: null }), NOTE_MS);
}

const within = <T>(p: Promise<T>, ms: number): Promise<T | null> => Promise.race([p.catch(() => null), sleep(Math.max(0, ms)).then(() => null)]);

/**
 * The price a Sold / Closed press records (v0.8.5; owner: USELESS sold at MC $82M was recorded as $77.25M from the
 * card's last analysis): the chart's forming bar, else the pair read from Dexscreener now. Both are asked at once.
 * Nothing within 3 s → null, no press. Never the cached analysis.
 */
async function pressPrice(ref: PairRef, full: FullResult): Promise<number | null> {
  const end = Date.now() + PRESS_PRICE_MS;
  const pair = full.ctx.pair;
  const dex = within(send({ type: 'pair:price', ref: { chain: pair.chainId, pair: pair.pairAddress } }), PRESS_PRICE_MS);
  const raw = overlay.state.anchor ? await within(bridge.call({ op: 'export' }, PRESS_PRICE_MS), PRESS_PRICE_MS / 2) : null;
  if (raw && sameRef(ref, current)) { // moved to another coin meanwhile: the chart is not this pair's any more
    try {
      const px = chartPriceNow(parseChartPayload(raw), pair, Date.now() / 1000, full.chartScale);
      if (px) return px;
    } catch (e) {
      reportError('content: press price', e);
    }
  }
  return within(dex, end - Date.now());
}
/** one Sold / Closed at a time: a second click while the price is being read is not a second sale */
let pressing = false;

/**
 * A card button (v0.3 spec §5). The trade state comes only from these presses; the price recorded for Sold / Closed is
 * read at the press (pressPrice). Every press re-runs the analysis so the card follows.
 */
async function act(a: Action, value?: number, soldT?: number): Promise<void> {
  if (!current) return;
  const ref = current;
  const full = overlay.state.full;
  if (a === 'backtest') return backtest();
  if (pressing) return;
  const press = a === 'sold' || a === 'closed' || a === 'closeDrop';
  pressing = press;
  note(null);
  try {
    const id = full?.trade?.id;
    if (a === 'watch') {
      const r = await send({ type: 'wl:add', ref });
      note(r.kind === 'full' ? 'Watchlist full' : r.kind === 'held' ? HELD_TEXT : null);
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
    } else if (a === 'editSold') {
      if (!value || !soldT) return;
      const out = await send({ type: 'trade:act', action: { kind: 'editSold', id, t: soldT, px: value } });
      if (full && sameRef(ref, current)) note(pressNote(full, out, (out.trade?.sold.findIndex((x) => x.t === soldT) ?? -1) + 1));
    } else if (a === 'undo') {
      await send({ type: 'trade:act', action: { kind: 'undo', id } });
    } else {
      note('Reading the price');
      const px = full ? await pressPrice(ref, full) : null;
      if (!px) {
        if (sameRef(ref, current)) note('Price not loaded yet, try again');
        return;
      }
      const out = await send({ type: 'trade:act', action: a === 'sold' ? { kind: 'sold', id, px } : { kind: 'close', id, px, rewatch: a !== 'closeDrop' } });
      if (full && sameRef(ref, current)) note(pressNote(full, out));
    }
  } catch (e) {
    if (sameRef(ref, current)) note(ACTION_FAILED[a]);
    reportError(`content: ${a}`, e);
    return;
  } finally {
    if (press) pressing = false;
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
    shown = carded = null;
    loading = false;
    overlay.set({ model: null, full: null, anchor: null, dataFrom: null });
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
    // (a running load may wait for GeckoTerminal: start over, its requests are shared)
    else if (area === 'sync' && current && Object.keys(changes).some((k) => /^(trade|w|rc):/.test(k))) void load(current);
  });
  timers.push(setInterval(() => {
    if (current && visible() && !loading) void load(current);
  }, REFRESH_MS));
  document.addEventListener('visibilitychange', onVisible);
}

init().catch((e) => reportError('content: init', e));
