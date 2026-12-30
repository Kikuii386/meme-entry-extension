import { normalizeSettings, type Settings } from '../core/settings';
import { parsePairPath } from '../core/parse';
import { supplyOf } from '../core/format';
import type { FullResult } from '../background/analyze';
import { onOld } from '../shared/build';
import { reportError, send, type PairRef } from '../shared/messages';
import { sharedChange } from '../shared/share';
import { chartPriceNow, chartTf, DEX_SILENT, parseChartPayload, type ChartIssue } from '../core/chartData';
import { HELD_TEXT, toHeld } from '../shared/trades';
import { HISTORY_BRIDGE_MS, type DrawResult, type HistoryRequest, type HistoryResult } from '../shared/pageProtocol';
import { FIND_TIMEOUT_MS, findChartFrame } from './anchors';
import { PageBridge } from './bridge';
import { claimInstance, contextAlive } from './guard';
import {
  chartMarks, DEFAULT_TOGGLES, scaleHeld, normalizeToggles, TOGGLES_KEY,
  type ArrowToggles,
} from './arrows';
import { chartShapes, errorModel, loadingModel, pressNote, tableModel, type Action, type State } from './model';
import { HOST_TAG, Overlay } from './overlay';

// Content script rules (SPEC §8–9, skill §7):
//  - Dexscreener's DOM is touched only through src/content/anchors.ts (find the chart iframe)
//  - the overlay lives in a closed Shadow DOM; there is no floating panel
//  - the verdict comes from the background; this script only places the table and asks the page
//    script (src/page) to read the chart's candles and draw our lines
//  - SPA navigation: Navigation API events; a visible tab also looks every 5 s
//  - a hidden tab does nothing: no timer, no storage event (v0.8.8). What it missed is looked up when it is shown
//  - one overlay only: a second copy of this script does nothing, and a copy whose extension was
//    reloaded (context gone) tears itself down

const REFRESH_MS = 60_000;
/** "Loading…" stays at most this long, then what is known or the reason (v0.8.7) */
const LOADING_MAX_MS = 15_000;
/** a refresh waits this long for a chart that does not answer (the card stays as it is meanwhile) */
const REFRESH_CHART_MS = 3_000;
/** a load of this long or more is noted in Diagnostics */
const SLOW_MS = 10_000;
/** a visible tab's one timer: the URL, a chart that could not be read, the refresh */
const BEAT_MS = 5_000;
/** a Sold / Closed press, or the Entered box, waits this long for a price of now (v0.8.5) */
const PRESS_PRICE_MS = 3_000;
const NOTE_MS = 60_000;

let current: PairRef | null = null;
let shown: PairRef | null = null;
/** the pair the card on screen belongs to (from "Loading…" on) */
let carded: PairRef | null = null;
/** when the card's data last loaded completely (ms); 0 = never for this pair */
let loadedAt = 0;
/**
 * How much the card on screen knows (v0.8.6): 0 nothing · 1 the pair (first Dexscreener answer) · 2 the filters ·
 * 3 the chart, or stored data · 4 everything. A lesser answer never replaces a better one, except stored data.
 */
let level = 0;
/** the pair this tab asked to preload while hidden (once) */
let preloaded: PairRef | null = null;
/** when the last load started (ms), and what the chart said at the last complete one: nothing new = nothing to do */
let triedAt = 0;
let lastData = '';
/** something changed while the tab was hidden: load when it is shown again */
let dirty = false;
let seq = 0;
let loading = false;
/** the chart changed while a load was running → load again when it ends */
let reloadAfter = false;
let settings: Settings = normalizeSettings(undefined);
/** the chart's last export (its own bars, in its unit) — signal arrows and press times use these */
let lastPayload: { resolution: string; bars: number[][]; noVolume?: boolean } | null = null;
/** what the last load read from the chart (readable or not): something else there = load again */
let lastRead = '';
let limit: ReturnType<typeof setTimeout> | undefined;
/** Entry signals / Sell signals / Closed trades switches (chrome.storage.sync, all coins) */
let toggles: ArrowToggles = DEFAULT_TOGGLES;
const logged = new Set<string>();

const bridge = new PageBridge();
const overlay = new Overlay({ onAction: (a, v, soldT) => void act(a, v, soldT), onEnter: enterPrice, onToggle: (k) => void toggle(k) });

function logOnce(key: string, message: string): void {
  if (logged.has(key)) return;
  logged.add(key);
  reportError(key, new Error(message));
}

let stopped = false;
let beat: ReturnType<typeof setInterval> | undefined;

/** Extension reloaded / uninstalled: stop everything, remove the overlay and our drawings. */
function stop(): void {
  if (stopped) return;
  stopped = true;
  clearInterval(beat);
  chrome.storage?.sync?.onChanged.removeListener(onSync);
  clearTimeout(limit);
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
        const payload = await bridge.call<{ bars?: unknown[] }>({ op: 'export' }, Math.min(5000, Math.max(1500, deadline - Date.now())));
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
  const unit = settings.overlay.draw ? full.chartScale?.unit ?? null : null; // switched off: our lines go too
  const pairAddr = full.ctx.pair.pairAddress;
  const scope = unit ? `${pairAddr.toLowerCase()}|${unit}` : null;
  if (scope !== drawnScope) {
    await bridge.call({ op: 'clear' }, 2000).catch(() => undefined);
    drawnScope = scope;
  }
  if (!unit) {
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
  const arrows = chartMarks(lastPayload?.noVolume ? null : lastPayload, toggles, held);
  // what was known earlier (v0.8.7) draws only the user's own trade, never a Buy below / Buy now
  const shapes = [
    ...chartShapes(full, full.stored && state !== 'holding' ? 'incomplete' : state, settings.overlay, { barTimes, showClosed: toggles.closed, closedHere: full.closedHere }),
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

/** show an answer on the way to the complete one, unless the card already knows more */
function place(my: number, q: FullResult, at: number, from: number | null = null): void {
  if (my !== seq || at < level || (at === level && !overlay.state.full?.stored)) return;
  level = at;
  overlay.set({ model: tableModel(q), full: q, dataFrom: from });
}

/** what matters here of chrome.storage.sync; the scanner's sh:* results change every cycle and do not */
let syncSig = '';
async function readSync(): Promise<string> {
  const all = await chrome.storage.sync.get(null);
  settings = normalizeSettings(all.settings);
  toggles = normalizeToggles(all[TOGGLES_KEY]);
  return JSON.stringify(Object.entries(all).filter(([k]) => k === 'settings' || k === TOGGLES_KEY || OURS.test(k)).sort());
}
const OURS = /^(trade|w|rc):/;

/** settings (costs, stop, overlay) affect the plan and the drawings → load again; a press or Watch elsewhere: the card follows */
function onSync(changes: Record<string, chrome.storage.StorageChange>): void {
  if (stopped) return;
  if (changes[TOGGLES_KEY]) {
    toggles = normalizeToggles(changes[TOGGLES_KEY].newValue);
    overlay.set({ toggles });
    const { full, model } = overlay.state;
    if (full && model) void draw(full, model.state);
  }
  if (changes.settings) {
    settings = normalizeSettings(changes.settings.newValue);
    overlay.set({ opacity: settings.overlay.opacity });
    if (current) void load(current);
  } else if (current && Object.keys(changes).some((k) => OURS.test(k))) void reload(current); // a running load starts over, its requests are shared
  else if (current && sharedChange(changes, [overlay.state.full?.trade?.id, overlay.state.full?.watchId])) void load(current);
}

/** visible: one timer and the synced changes */
function wake(): void {
  beat ??= setInterval(onBeat, BEAT_MS);
  chrome.storage.sync.onChanged.addListener(onSync);
}
function onBeat(): void {
  checkUrl();
  if (stopped || !current || loading) return;
  if (Date.now() - triedAt >= REFRESH_MS) void load(current, { chartWaitMs: REFRESH_CHART_MS, refresh: true });
  else void pollChart();
}
/** hidden: a running load is dropped (it starts again when the tab is shown) */
async function rest(): Promise<void> {
  clearInterval(beat);
  clearTimeout(limit);
  beat = limit = undefined;
  if (loading) {
    seq++;
    loading = false;
    dirty = true;
  }
  const sig = await readSync();
  if (visible()) return;
  syncSig = sig;
  chrome.storage.sync.onChanged.removeListener(onSync);
}

/** the tab is shown: load what it missed, or refresh data older than a minute (v0.8.4) */
async function onVisible(): Promise<void> {
  if (stopped) return;
  if (!contextAlive()) return stop();
  if (!visible()) return rest();
  wake();
  const sig = await readSync();
  if (sig !== syncSig) dirty = true;
  syncSig = sig;
  overlay.set({ opacity: settings.overlay.opacity, toggles });
  checkUrl();
  if (stopped || !visible() || !current || loading) return;
  if (dirty || Date.now() - loadedAt > REFRESH_MS) void load(current, { chartWaitMs: REFRESH_CHART_MS });
}

/** what an export says about the chart: timeframe, Volume, how many bars from when */
function readOf(p: unknown): { sig: string; tf: string | null; bars: number; data: string } {
  const x = p as { resolution?: unknown; bars?: unknown[][]; noVolume?: boolean } | undefined;
  if (!x || !Array.isArray(x.bars) || !x.bars.length) return { sig: '', tf: null, bars: 0, data: '' };
  const res = String(x.resolution);
  return { sig: [res, !!x.noVolume, x.bars.length, x.bars[0]?.[0]].join('|'), tf: chartTf(res), bars: x.bars.length, data: [res, !!x.noVolume, x.bars.at(-1)![0], x.bars.at(-1)![4], Math.floor(Date.now() / 900_000)].join('|') };
}

/** 15 s after a card appeared without its complete answer: what is known, and that Dexscreener is what is missing */
function giveUp(ref: PairRef): void {
  if (stopped || level === 4 || !sameRef(ref, carded)) return;
  const known = overlay.state.full;
  const full = known && { ...known, issue: DEX_SILENT };
  overlay.set({ full, model: full ? tableModel(full) : errorModel() });
}

const dexIssue = (e: unknown): ChartIssue =>
  (/ไม่พบเหรียญนี้/.test(String(e)) ? { ...DEX_SILENT, text: 'Pair not found on Dexscreener' } : DEX_SILENT);

let polling = false;
/** The chart could not be read: once it can, or shows something else (Volume on, more bars), the card follows by itself. */
async function pollChart(): Promise<void> {
  const issue = overlay.state.full?.issue;
  if (stopped || polling || loading || !current || !visible() || !issue || issue.kind === 'dex') return;
  const ref = current;
  polling = true;
  try {
    const { sig } = readOf(await bridge.call({ op: 'export' }, 1500));
    if (sig && sig !== lastRead && sameRef(ref, current) && !loading) void load(ref);
  } catch {
    /* still not there */
  } finally {
    polling = false;
  }
}

/**
 * Analyse the pair and show it. A hidden tab only asks for the Dexscreener part to be read ahead, once (v0.8.6); it loads
 * when it is shown. A new pair's card appears at once: what is stored ("Data from 13:50", no request), then the first
 * Dexscreener answer ("Safety checking"), the filters, and the complete analysis on the chart's own candles. GeckoTerminal
 * is never asked (v0.8.7): a chart that cannot be read is a reason on the card (`issue`), at the latest after 15 s.
 * `refresh`: the minute's look at a complete card — the same last bar and price as last time = nothing to do (v0.8.8).
 * A refresh Dexscreener does not answer keeps the last card, lines and arrows, marked "Data from 08:52" (v0.8.4).
 */
async function load(ref: PairRef, opts: { chartWaitMs?: number; refresh?: boolean } = {}): Promise<void> {
  const my = ++seq;
  loading = false;
  reloadAfter = false;
  if (!sameRef(ref, carded)) {
    carded = ref;
    level = 0;
    loadedAt = 0;
    lastPayload = null;
    lastRead = '';
    clearTimeout(limit);
    limit = undefined;
    const anchor = findChartFrame(document)?.el ?? null;
    overlay.set({
      model: visible() ? loadingModel() : null, full: null, expanded: false, drawIssue: null, backtest: null, note: null, editing: null, dataFrom: null,
      anchor, fallback: true, // no chart yet: the one-line badge until there is one
    });
    clearOurs();
  }
  if (!visible()) {
    dirty = true;
    if (!sameRef(ref, preloaded)) {
      preloaded = ref;
      void send({ type: 'pair:preload', ref }).catch(() => undefined);
    }
    return;
  }
  dirty = false;
  loading = true;
  triedAt = Date.now();
  if (!overlay.state.model) overlay.set({ model: loadingModel() });
  if (level < 4) limit ??= setTimeout(() => giveUp(ref), LOADING_MAX_MS);
  const t0 = Date.now();
  let chartMs = 0;
  let read = readOf(undefined);
  const noteSlow = () => {
    const ms = Date.now() - t0;
    if (ms < SLOW_MS) return;
    void send({ type: 'diag:slow', load: { at: Date.now(), step: chartMs * 2 >= ms ? 'chart' : 'dexscreener', ms, tf: read.tf, bars: read.bars } }).catch(() => undefined);
  };
  // what stays when this load fails: a complete card, or stored data
  const keep = () => (level === 4 || overlay.state.full?.stored ? overlay.state.full : null);
  const markOld = () => overlay.set({ dataFrom: overlay.state.dataFrom ?? (loadedAt || null) });
  let filters = false;
  if (level < 4) {
    const quiet = () => undefined; // the complete answer reports what went wrong
    void send({ type: 'card:stored', ref }).then((s) => s && place(my, s.full, s.at != null ? 3 : 1, s.at), quiet);
    void send({ type: 'analyze:full', ref, quick: 'pair' }).then((q) => place(my, q, 1), quiet);
    void send({ type: 'analyze:full', ref, quick: true }).then((q) => {
      filters = true;
      place(my, q, q.waiting ? 2 : 3.5); // not waiting = a filter failed: No trade, whatever the chart says
    }, quiet);
  }
  try {
    // first load of a pair: wait up to ~10 s for the chart; refreshes don't wait
    const { anchor, payload } = await readChart(my, Date.now() + (sameRef(ref, shown) ? (opts.chartWaitMs ?? 0) : FIND_TIMEOUT_MS));
    if (my !== seq) return;
    chartMs = Date.now() - t0;
    read = readOf(payload);
    lastRead = read.sig;
    if (opts.refresh && level === 4 && read.data && read.data === lastData) {
      loadedAt = Date.now();
      return;
    }
    const p = payload as { resolution?: unknown; bars?: unknown; noVolume?: boolean } | undefined;
    overlay.set({ anchor });
    if (!anchor) logOnce('chart-not-found', 'chart iframe not found — showing the badge');
    else if (payload === undefined) logOnce('chart-api-not-found', 'chart API / exportData not available');
    // the filters are slow: the chart's own candles meanwhile, an Entry only as "Checking safety"
    if (level < 4 && payload !== undefined && !filters) {
      void send({ type: 'analyze:full', ref, chart: payload, quick: 'pair' }).then((q) => place(my, q, q.chart ? 3 : 1), () => undefined);
    }
    const full = await send({ type: 'analyze:full', ref, chart: payload });
    if (my !== seq) return;
    shown = ref;
    noteSlow();
    if (typeof p?.resolution === 'string' && Array.isArray(p.bars)) lastPayload = { resolution: p.resolution, bars: p.bars as number[][], noVolume: p.noVolume };
    // not readable just now: a held trade's lines stay as they are, on the last bars and unit
    else if (full.trade) full.chartScale ??= overlay.state.full?.chartScale ?? null;
    const model = tableModel(full);
    loadedAt = Date.now();
    level = 4;
    lastData = full.issue ? '' : read.data;
    overlay.set({ model, full, dataFrom: full.from ?? null });
    await draw(full, model.state);
  } catch (e) {
    if (!contextAlive()) return stop();
    if (my === seq) {
      shown = ref;
      noteSlow();
      lastData = '';
      const kept = keep();
      if (kept) {
        const full = { ...kept, issue: dexIssue(e) };
        overlay.set({ full, model: tableModel(full) });
        markOld();
      } else {
        level = 0;
        overlay.set({ model: errorModel(dexIssue(e)), full: null, note: null });
        clearOurs();
      }
      reportError('content: load', e);
    }
  } finally {
    if (my === seq) {
      loading = false;
      if (reloadAfter && current) setTimeout(() => current && void load(current, { chartWaitMs: REFRESH_CHART_MS }), 800);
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
  edit: 'Edit failed', editSold: 'Edit failed', undo: 'Undo failed', backtest: 'Backtest failed', switch15: 'Switch failed', retry: 'Retry failed',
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
 * The price a Sold / Closed press records, and the Entered box offers (v0.8.5; owner: USELESS sold at MC $82M was recorded as $77.25M from the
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
/** the Entered box is open: the price of now for it, or null */
async function enterPrice(): Promise<number | null> {
  const ref = current, full = overlay.state.full;
  const px = ref && full ? await pressPrice(ref, full) : null;
  return sameRef(ref, current) ? px : null;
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
    if (a === 'switch15') {
      await bridge.call({ op: 'resolution', to: '15' }); // the chart says when it changed (onChartChanged), the 5 s look else
      return;
    }
    if (a === 'retry') {
      note('Retrying');
      await load(ref, { chartWaitMs: FIND_TIMEOUT_MS });
      if (sameRef(ref, current)) note(null);
      return;
    }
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
  if (sameRef(ref, current)) await reload(ref);
}

/** the trade or Watching changed: an unfinished card starts over, so what is stored (the new trade) shows at once (v0.8.7) */
function reload(ref: PairRef): Promise<void> {
  if (level < 4) level = 0;
  return load(ref);
}

const sameRef = (a: PairRef | null, b: PairRef | null) =>
  !!a && !!b && a.chain === b.chain && a.pair.toLowerCase() === b.pair.toLowerCase();

/** Dexscreener is a SPA: is this another pair now? (Navigation API events, and every 5 s) */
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

async function init(): Promise<void> {
  if (!claimInstance(window as unknown as Record<string, unknown>, () => !stopped && contextAlive())) return;
  // overlays left by an earlier (now dead) copy of the extension, and the old floating panel
  for (const el of document.querySelectorAll(`${HOST_TAG}, meme-entry-panel`)) el.remove();
  syncSig = await readSync().catch(() => ''); // defaults
  onOld(() => overlay.set({})); // the card says it, and stops saying it (v0.8.9)
  overlay.set({ opacity: settings.overlay.opacity, toggles });
  bridge.onChartChanged(() => {
    // symbol / interval changed on the chart: our drawings are already gone; analyse again once the
    // chart has its new bars (or right after the running load)
    if (!current) return;
    if (!visible()) dirty = true;
    else if (loading) reloadAfter = true;
    else setTimeout(() => current && void load(current, { chartWaitMs: REFRESH_CHART_MS }), 800);
  });
  chrome.runtime.onMessage.addListener((msg: unknown, sender, sendResponse) => {
    const m = msg as Partial<HistoryRequest> | null;
    if (stopped || sender.id !== chrome.runtime.id || m?.type !== 'chart:history' || typeof m.chain !== 'string' || typeof m.pair !== 'string') return;
    onHistory(m as HistoryRequest, sendResponse);
    return true; // async answer
  });
  checkUrl();
  window.addEventListener('popstate', checkUrl);
  // Navigation API (Chrome 102+) fires on SPA route changes
  const nav = (window as unknown as { navigation?: EventTarget }).navigation;
  for (const e of ['navigatesuccess', 'currententrychange']) nav?.addEventListener?.(e, checkUrl);
  document.addEventListener('visibilitychange', onVisible);
  if (visible()) wake();
}

init().catch((e) => reportError('content: init', e));
