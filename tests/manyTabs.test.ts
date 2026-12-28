// @vitest-environment node
// v0.8.8 part B (owner, 28 Dec): many Dexscreener tabs, one shown. Every tab here is its own window with the two real
// scripts (content + page, bundled as the build does) and a chart; the background is played by the test. What is counted is
// what Chrome would do for the tab: running timers, messages to the background, storage events delivered.
import { build } from 'esbuild';
import { Window } from 'happy-dom';
import type { FullResult } from '../src/background/analyze';
import { encodeShare } from '../src/shared/share';
import type { HoldState } from '../src/shared/messages';
import { installChromeMock, type ChromeEnv } from './chromeMock';
import { analyze, liveCandles, world } from './world';

const NOW = Date.UTC(2026, 11, 28, 1, 52); // 08:52 Bangkok
const addr = (i: number) => `Pair${String(i).padStart(3, '0')}thCFmG9SRXMvZ1GAXNpU955hkPdSAsC2cx`;
const code = { content: '', page: '' };
let env: ChromeEnv;
let good: FullResult;
let tabs: Tab[] = [];

class Tab {
  win: Window;
  timers = new Set<unknown>();
  sent: { type: string; quick?: unknown; ref?: { pair: string } }[] = [];
  events = 0;
  exports = 0;
  draws = 0;
  vis: 'visible' | 'hidden';
  symbol = 'A';
  close: number;
  private subs: (() => void)[] = [];
  trade: FullResult['trade'] = null;
  constructor(i: number, vis: 'visible' | 'hidden', readonly hasChart = true, extra: Record<string, unknown> = {}) {
    this.vis = vis;
    this.close = liveCandles().at(-1)!.c;
    this.win = new Window({ url: `https://dexscreener.com/solana/${addr(i)}`, width: 1200, height: 800 });
    const d = this.win.document;
    Object.defineProperty(d, 'visibilityState', { configurable: true, get: () => this.vis });
    const fr = Object.assign(d.createElement('iframe'), { id: 'tradingview_1' });
    fr.getBoundingClientRect = () => ({ top: 50, left: 0, right: 900, bottom: 700, width: 900, height: 650, x: 0, y: 50 }) as never;
    if (hasChart) d.body.append(fr);
    let id = 0;
    const event = () => ({ subscribe: (_: unknown, f: () => void) => this.subs.push(f) });
    const chart = {
      createShape: () => { this.draws++; return `s${++id}`; }, removeEntity: () => undefined, symbol: () => this.symbol, resolution: () => '15',
      onSymbolChanged: event, onIntervalChanged: event,
      exportData: async () => {
        this.exports++;
        const col = (t: string) => ({ sourceType: 'series', plotTitle: t });
        const bars = liveCandles().slice(-200).map((c) => [c.t, c.o, c.h, c.l, c.c, c.v]);
        bars.at(-1)![4] = this.close;
        return { schema: [{ type: 'time' }, col('open'), col('high'), col('low'), col('close'), { sourceType: 'study', plotTitle: 'Volume' }], data: bars };
      },
    };
    if (hasChart) Object.assign(this.win, { tradingViewApi: { activeChart: () => chart } });
    // postMessage as Chrome delivers it to the same window
    Object.assign(this.win, {
      postMessage: (data: unknown) => void Promise.resolve().then(() => {
        const ev = new this.win.Event('message');
        Object.assign(ev, { data: JSON.parse(JSON.stringify(data)), origin: 'https://dexscreener.com', source: this.win });
        this.win.dispatchEvent(ev);
      }),
      ...extra,
    });
    this.run(code.page);
    this.run(code.content);
    tabs.push(this);
  }
  private run(js: string): void {
    const { timers } = this;
    const once = (f: () => void, ms?: number) => { const t = setTimeout(() => { timers.delete(t); f(); }, ms); timers.add(t); return t; };
    const every = (f: () => void, ms?: number) => { const t = setInterval(f, ms); timers.add(t); return t; };
    const drop = (t: never) => { timers.delete(t); clearTimeout(t); };
    Object.assign(this.win, { setTimeout: once, setInterval: every, clearTimeout: drop, clearInterval: drop });
    const heard = new Map<unknown, never>();
    const real = globalThis.chrome;
    const area = (a: 'sync' | 'local') => ({
      ...real.storage[a],
      onChanged: {
        addListener: (f: (c: unknown) => void) => {
          if (!heard.has(f)) heard.set(f, ((c: unknown) => { this.events++; f(c); }) as never);
          real.storage[a].onChanged.addListener(heard.get(f)!);
        },
        removeListener: (f: unknown) => { if (heard.has(f)) real.storage[a].onChanged.removeListener(heard.get(f)!); },
      },
    });
    const chrome = {
      storage: { sync: area('sync'), local: area('local'), onChanged: { addListener: (f: never) => real.storage.onChanged.addListener(((...x: [never, never]) => { this.events++; (f as (...y: unknown[]) => void)(...x); }) as never) } },
      runtime: { ...real.runtime, onMessage: { addListener() {} }, sendMessage: (m: Tab['sent'][number]) => { this.sent.push(m); return Promise.resolve({ ok: true, data: this.answer(m) }); } },
    };
    const w = this.win as unknown as Record<string, unknown>;
    const names = ['window', 'document', 'location', 'chrome', 'setTimeout', 'setInterval', 'clearTimeout', 'clearInterval', 'Element', 'HTMLElement', 'Node', 'Event', 'ResizeObserver', 'MutationObserver', 'getComputedStyle', 'requestAnimationFrame'];
    // eslint-disable-next-line no-new-func -- our own bundle, once per window
    new Function(...names, js)(...names.map((n) => (n === 'window' ? this.win : n === 'chrome' ? chrome : typeof w[n] === 'function' && /^[a-z]/.test(n) && !/Timeout|Interval/.test(n) ? (w[n] as () => void).bind(w) : w[n])));
  }
  private answer(m: Tab['sent'][number]): unknown {
    if (m.type !== 'analyze:full') return null;
    const r = { ...good, trade: this.trade };
    return JSON.parse(JSON.stringify(m.quick ? { ...r, chart: null, exit: null, waiting: true } : r));
  }
  set(v: 'visible' | 'hidden'): void {
    this.vis = v;
    this.win.document.dispatchEvent(new this.win.Event('visibilitychange'));
  }
  go(i: number): void { this.win.happyDOM.setURL(`https://dexscreener.com/solana/${addr(i)}`); }
  /** the chart shows another symbol; `tell`: its own event says so */
  switchTo(symbol: string, tell = true): void { this.symbol = symbol; if (tell) this.subs.forEach((f) => f()); }
  zero(): void { this.sent = []; this.events = this.exports = this.draws = 0; }
  analyses(): string[] { return this.sent.filter((m) => m.type === 'analyze:full').map((m) => m.ref!.pair); }
  shown(): boolean { return !!this.win.document.querySelector('meme-entry-overlay'); }
}
const tick = (ms = 0) => vi.advanceTimersByTimeAsync(ms);
const ID = 'trade-1';
const hold = (p: Partial<HoldState> = {}): HoldState => ({ pending: null, warn: null, price: 1, at: Date.now(), ...p });
/** what the scanner publishes after a cycle */
const publish = (h: HoldState, n: number) => chrome.storage.sync.set(encodeShare('dev', NOW + n, { [ID]: h }, []));

beforeAll(async () => {
  const r = await build({ entryPoints: { content: 'src/content/index.ts', page: 'src/page/index.ts' }, bundle: true, format: 'iife', target: 'chrome116', write: false, outdir: 'x', logLevel: 'silent' });
  for (const f of r.outputFiles) code[f.path.endsWith('page.js') ? 'page' : 'content'] = f.text;
});
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
  vi.setSystemTime(NOW);
  const cs = liveCandles();
  const w = world();
  w.pair.priceUsd = String(cs.at(-1)!.c);
  good = (await analyze({ ...w, candles: cs }, { resolution: '15', bars: cs.map((c) => [c.t, c.o, c.h, c.l, c.c, c.v]) })).r;
  vi.setSystemTime(NOW);
  env = installChromeMock();
});
afterEach(() => { tabs = []; vi.clearAllTimers(); vi.useRealTimers(); vi.restoreAllMocks(); });

describe('20 tabs, one shown', () => {
  it('19 hidden: no timers, no requests, no storage events; shown again: the card and chart changes work', async () => {
    const [front, ...back] = Array.from({ length: 20 }, (_, i) => new Tab(i, i ? 'hidden' : 'visible'));
    await tick(20_000);
    expect(front.shown()).toBe(true);
    expect(back.map((t) => t.sent.map((m) => m.type))).toEqual(back.map(() => ['pair:preload'])); // once (v0.8.6)
    tabs.forEach((t) => t.zero());
    for (let n = 0; n < 8; n++) { // 16 minutes of scan cycles
      await publish(hold({ price: 1 + n }), n);
      await chrome.storage.local.set({ watchState: { n }, watchlistMeta: { n } });
      await tick(120_000);
    }
    expect(back.map((t) => [t.timers.size, t.sent.length, t.events, t.exports])).toEqual(back.map(() => [0, 0, 0, 0]));
    expect(front.timers.size).toBe(2); // the content script's look and the page script's
    front.set('hidden');
    await tick();
    expect(front.timers.size).toBe(0);
    const t = back[6];
    t.set('visible');
    await tick(300);
    expect(t.shown()).toBe(true);
    expect(t.analyses()).toContain(addr(7));
    await tick(5_000);
    t.zero();
    t.switchTo('B');
    await tick(1_000);
    expect(t.analyses()).toEqual([addr(7)]);
    t.zero();
    t.switchTo('C', false); // a chart that says nothing: the look every 5 s
    await tick(6_000);
    expect(t.analyses()).toEqual([addr(7)]);
  });

  it('shown, loaded, hidden in the middle of a load: nothing runs on; what changed meanwhile is loaded when shown', async () => {
    const t = new Tab(1, 'visible');
    await tick(3_000);
    t.set('hidden');
    await tick(1_000);
    t.zero();
    await publish(hold({ warn: { kind: 'stop', closeT: 1 } }), 1);
    await tick(10_000);
    t.set('visible');
    await tick(500);
    expect(t.analyses()).toEqual([]); // 11 s old, nothing of its own changed
    t.set('hidden');
    await tick();
    await chrome.storage.sync.set({ [`trade:${ID}`]: { a: 1 } });
    await tick(1_000);
    expect(t.events).toBe(0);
    t.set('visible');
    await tick(500);
    expect(t.analyses()).toEqual([addr(1)]);
    t.zero();
    t.switchTo('B'); // starts a load in 0.8 s
    t.set('hidden');
    await tick(5_000);
    expect(t.analyses()).toEqual([]);
    expect(t.timers.size).toBe(0);
    t.set('visible');
    await tick(1_000);
    expect(t.analyses()).toEqual([addr(1)]);
  });
});

describe('a tab that is shown', () => {
  it('another pair without a page load is noticed: by the Navigation API at once, without it within 5 s', async () => {
    const nav = new EventTarget();
    const a = new Tab(1, 'visible', true, { navigation: nav }), b = new Tab(2, 'visible');
    await tick(3_000);
    tabs.forEach((t) => t.zero());
    a.go(11);
    nav.dispatchEvent(new Event('navigatesuccess'));
    await tick(100);
    expect(new Set(a.analyses())).toEqual(new Set([addr(11)]));
    b.go(12);
    await tick(5_100);
    expect(new Set(b.analyses())).toEqual(new Set([addr(12)]));
  });
  it('changed while hidden to another pair: that one is loaded when shown', async () => {
    const t = new Tab(1, 'visible');
    await tick(3_000);
    t.set('hidden');
    t.go(5);
    await tick(10_000);
    t.zero();
    t.set('visible');
    await tick(500);
    expect(new Set(t.analyses())).toEqual(new Set([addr(5)]));
  });
  it('no new bar and no new price → no analysis and nothing drawn; a new price or a new 15m close → both', async () => {
    const t = new Tab(1, 'visible');
    await tick(3_000);
    t.zero();
    await tick(4 * 60_000); // 08:52 → 08:56
    expect(t.exports).toBeGreaterThanOrEqual(3);
    expect([t.analyses(), t.draws]).toEqual([[], 0]);
    t.close *= 1.01;
    await tick(65_000);
    expect(t.analyses()).toEqual([addr(1)]);
    t.zero();
    await tick(4 * 60_000); // over 09:00
    expect(t.analyses()).toEqual([addr(1)]);
  });
  it("the scanner's results: only its own coin's state counts, and that at once", async () => {
    const t = new Tab(1, 'visible');
    t.trade = { id: ID, chain: 'solana', pair: addr(1), symbol: 'P/SOL', entry: 0.001, entryT: NOW - 3600_000, sold: [], undo: null };
    await publish(hold(), 0);
    await tick(3_000);
    t.zero();
    await publish(hold({ price: 2 }), 1);
    await chrome.storage.sync.set(encodeShare('dev', NOW + 2, { [ID]: hold({ price: 3 }), other: hold({ warn: { kind: 'stop', closeT: 9 } }) }, []));
    await tick(100);
    expect(t.analyses()).toEqual([]);
    await publish(hold({ warn: { kind: 'stop', closeT: 9 } }), 3);
    await tick(100);
    expect(t.analyses()).toEqual([addr(1)]);
    expect(env.heard().all).toBe(0);
  });
  it('a page without a chart: the page script stops looking after 15 s', async () => {
    const t = new Tab(1, 'visible', false);
    await tick(14_000);
    const early = t.timers.size;
    await tick(10_000);
    expect(early).toBeGreaterThan(t.timers.size);
    expect(t.timers.size).toBe(1); // the content script's look
  });
});
