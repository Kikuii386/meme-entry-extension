// @vitest-environment happy-dom
// v0.8.4 (owner, 28 Dec), the content script with many Dexscreener tabs: a hidden tab asks for nothing; the card appears
// at once ("Loading…"), shows what is known while the candles are on their way, and a failed refresh keeps the last card,
// lines and arrows of the pair with "Data from hh:mm" — whose price Sold / Closed never record.
import type { FullResult } from '../src/background/analyze';
import { NOT_LOADED } from '../src/core/chartData';
import { installChromeMock } from './chromeMock';
import { analyze, liveCandles, PAIR, world } from './world';

type Msg = { type: string; quick?: boolean; ref?: { pair: string }; action?: { kind: string; px?: number; t?: number } };
const h = vi.hoisted(() => ({ ops: [] as { op: string; shapes?: unknown[] }[], bars: null as unknown, changed: [] as (() => void)[] }));
vi.mock('../src/content/bridge', () => ({
  PageBridge: class {
    call(req: { op: string; shapes?: unknown[] }) {
      h.ops.push(req);
      if (req.op === 'export') return h.bars ? Promise.resolve(h.bars) : Promise.reject(new Error('no chart'));
      return Promise.resolve({ drawn: 0, failed: 0 });
    }
    onChartChanged(f: () => void) { h.changed.push(f); }
    destroy() {}
  },
}));

let vis: 'visible' | 'hidden' = 'visible';
let sent: Msg[] = [];
let answer: (m: Msg) => Promise<unknown>;
let good: FullResult;
const NOW = Date.UTC(2026, 11, 28, 1, 52); // 08:52 Bangkok

function tab(pair: string) {
  (window as unknown as { happyDOM: { setURL(u: string): void } }).happyDOM.setURL(`https://dexscreener.com/solana/${pair}`);
  delete (window as unknown as Record<string, unknown>).__memeEntryContent;
  vi.resetModules();
  return import('../src/content/index');
}
const show = (v: typeof vis) => { vis = v; document.dispatchEvent(new Event('visibilitychange')); };
const host = () => document.querySelector('meme-entry-overlay');
const text = () => host()?.shadowRoot?.querySelector('.root')?.textContent ?? '';
const button = (label: string) => [...(host()?.shadowRoot?.querySelectorAll('button') ?? [])].find((b) => b.textContent === label)!;
const tick = (ms = 50) => vi.advanceTimersByTimeAsync(ms);
const analyses = () => sent.filter((m) => m.type === 'analyze:full');
const held = (r: FullResult): FullResult => ({ ...r, trade: { id: 'u1', chain: 'solana', pair: PAIR, symbol: 'P/SOL', entry: 0.001, entryT: NOW - 3600_000, sold: [], undo: null } });

/** a page left behind: its script no longer hears the document */
const heard: EventListener[] = [];
const leave = () => heard.splice(0).forEach((f) => document.removeEventListener('visibilitychange', f));

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
  vi.setSystemTime(NOW);
  const cs = liveCandles();
  const chart = { resolution: '15', bars: cs.map((c) => [c.t, c.o, c.h, c.l, c.c, c.v]) };
  const w = world();
  w.pair.priceUsd = String(cs[cs.length - 1].c);
  good = (await analyze({ ...w, candles: cs }, chart)).r;
  vi.setSystemTime(NOW); // the analysis above moved the clock
  installChromeMock();
  document.body.replaceChildren(Object.assign(document.createElement('iframe'), { id: 'tradingview_1' }));
  document.querySelectorAll('meme-entry-overlay').forEach((e) => e.remove());
  document.querySelector('iframe')!.getBoundingClientRect = () => ({ top: 50, left: 0, right: 900, bottom: 700, width: 900, height: 650, x: 0, y: 50, toJSON() {} }) as DOMRect;
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => vis });
  const attach = Element.prototype.attachShadow;
  vi.spyOn(Element.prototype, 'attachShadow').mockImplementation(function (this: Element) { return attach.call(this, { mode: 'open' }); });
  const listen = document.addEventListener.bind(document);
  vi.spyOn(document, 'addEventListener').mockImplementation((t: string, f: unknown, o?: unknown) => {
    if (t === 'visibilitychange') heard.push(f as EventListener);
    listen(t, f as EventListener, o as boolean);
  });
  vis = 'visible';
  sent = [];
  h.ops.length = 0;
  h.bars = { resolution: '15', bars: liveCandles().slice(-200).map((c) => [c.t, c.o, c.h, c.l, c.c, c.v]) };
  answer = async (m) => (m.type === 'analyze:full' ? (m.quick ? { ...good, chart: null, exit: null, waiting: true } : good) : null);
  (chrome.runtime as unknown as { sendMessage: unknown }).sendMessage = (m: Msg) => {
    if (m.type !== 'diag:log') sent.push(m);
    return answer(m).then((data) => ({ ok: true, data }), (e: Error) => ({ ok: false, error: e.message }));
  };
});
afterEach(() => {
  leave();
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('hidden tabs', () => {
  it('10 tabs, 1 visible → requests for 1 pair', async () => {
    for (let i = 0; i < 9; i++) {
      vis = 'hidden';
      await tab(`Hidden${i}${PAIR.slice(7)}`);
      await tick();
      await chrome.storage.sync.set({ 'trade:x': { n: i } });
      await tick();
      vi.clearAllTimers(); // one window plays every tab: the hidden one stops watching the URL
    }
    expect(analyses()).toEqual([]);
    // each asks once for its Dexscreener part to be read ahead (v0.8.6), whatever changes meanwhile
    expect(sent.map((m) => m.type)).toEqual(Array.from({ length: 9 }, () => 'pair:preload'));
    vis = 'visible';
    await tab(PAIR);
    await tick(1000);
    expect(new Set(analyses().map((m) => m.ref!.pair))).toEqual(new Set([PAIR]));
  });
  it('loads when it becomes visible; on return only when the data is older than 60 s or something changed', async () => {
    vis = 'hidden';
    await tab(PAIR);
    await tick(120_000);
    expect(sent.map((m) => m.type)).toEqual(['pair:preload']);
    expect(host()).toBeNull();
    show('visible');
    await tick();
    expect(analyses().length).toBeGreaterThan(0);
    expect(text()).toContain('Drop 15m');
    sent = [];
    show('hidden');
    await tick(20_000);
    show('visible');
    await tick();
    expect(sent).toEqual([]);
    show('hidden');
    await tick(61_000);
    expect(sent).toEqual([]);
    show('visible');
    await tick();
    expect(analyses()).toHaveLength(1);
    sent = [];
    show('hidden');
    await chrome.storage.sync.set({ 'trade:x': { a: 1 } });
    await tick();
    expect(sent).toEqual([]);
    show('visible');
    await tick();
    expect(analyses()).toHaveLength(1);
  });
});

describe('the card appears at once', () => {
  it('Loading… → what is known, "Candles waiting" → after 15 s the reason (v0.8.7) → complete when the answer comes', async () => {
    h.bars = null;
    let quick!: () => void, full!: () => void;
    answer = (m) => new Promise((r) => { if (m.quick) quick = () => r({ ...good, chart: null, exit: null, waiting: true }); else full = () => r(good); });
    await tab(PAIR);
    await tick(0);
    expect(text()).toBe('Loading…');
    expect((host() as HTMLElement).dataset.state).toBe('loading');
    quick();
    await tick();
    expect(text()).toContain('Candleswaiting');
    expect(text()).toContain('SafetyPassed');
    await tick(14_800);
    expect(text()).toContain('Candleswaiting');
    await tick(200);
    expect(text()).toContain('Dexscreener not answeringRetry');
    expect(text()).not.toMatch(/Loading|waiting/);
    full();
    await tick();
    expect(text()).toContain('Drop 15m');
    expect(text()).not.toContain('waiting');
  });
  it('a held trade shows its entry and stop while waiting, no rule', async () => {
    answer = (m) => (m.quick ? Promise.resolve({ ...held(good), chart: null, exit: null, waiting: true }) : new Promise(() => {}));
    await tab(PAIR);
    await tick();
    expect(text()).toContain('HoldingSold 0/10');
    expect(text()).toContain('Stop');
    expect(text()).toContain('Candleswaiting');
    expect(text()).not.toMatch(/Sell All|Stop Hit/);
  });
});

describe('a failed refresh', () => {
  const drawOps = () => h.ops.filter((o) => o.op === 'clear' || o.op === 'sync');
  it.each([
    ['the background fails', async (): Promise<unknown> => { throw new Error('HTTP 500'); }],
    ['the chart is not readable', async (): Promise<unknown> => ({ ...held(good), chartScale: null, issue: NOT_LOADED, stored: true, from: NOW })], // what withLastKnown answers (v0.8.7)
  ])('%s: card, lines and arrows stay, "Data from 08:52"; Sold and Closed are refused', async (_n, fail) => {
    answer = async (m) => (m.type === 'analyze:full' ? held(good) : null);
    await tab(PAIR);
    await tick(1000);
    const before = text();
    const shapes = JSON.stringify(drawOps().filter((o) => o.op === 'sync').at(-1)!.shapes);
    expect(JSON.parse(shapes).length).toBeGreaterThan(0);
    h.ops.length = 0;
    h.bars = null;
    answer = async (m) => (m.type === 'analyze:full' ? fail() : null);
    await tick(65_000);
    expect(text().startsWith(before.slice(0, before.indexOf('Sold 10%')))).toBe(true);
    expect(text()).toContain('Data from 08:52');
    expect(host()!.shadowRoot!.querySelector('tr:last-child td.wait')?.textContent).toBe('Data from 08:52');
    expect(button('Retry')).toBeTruthy();
    expect(drawOps().some((o) => o.op === 'clear')).toBe(false);
    for (const o of drawOps()) expect(JSON.stringify(o.shapes)).toBe(shapes);
    sent = [];
    for (const b of ['Sold 10%', 'Closed']) {
      button(b).click();
      await tick();
    }
    expect(sent.filter((m) => m.type === 'trade:act')).toEqual([]);
    expect(text()).toContain('Price not loaded yet, try again');
    // the next good answer clears it
    h.bars = { resolution: '15', bars: liveCandles().slice(-200).map((c) => [c.t, c.o, c.h, c.l, c.c, c.v]) };
    answer = async (m) => (m.type === 'analyze:full' ? held(good) : null);
    await tick(61_000);
    expect(text()).not.toContain('Data from');
  });
  it('a press made elsewhere still shows on the kept card', async () => {
    answer = async (m) => (m.type === 'analyze:full' ? held(good) : null);
    await tab(PAIR);
    await tick(1000);
    const sold = { ...held(good) };
    sold.trade = { ...sold.trade!, sold: [{ t: NOW, px: 0.002 }] };
    h.bars = null;
    answer = async (m) => (m.type === 'analyze:full' ? { ...sold, chart: null, exit: null, chartScale: null, issue: NOT_LOADED, stored: true, from: NOW, scan: { price: 0.002 } } : null);
    await chrome.storage.sync.set({ 'trade:u1': sold.trade });
    await tick();
    expect(text()).toContain('Sold 1/10');
    expect(text()).toContain('Data from');
  });
});

// v0.8.5 (owner: USELESS/SOL, 15 Dec): Sold pressed at MC ~$82M was recorded as $77.25M, the price of the card's last analysis.
describe('a Sold / Closed press records the price of now', () => {
  const acts = () => sent.filter((m) => m.type === 'trade:act').map((m) => m.action!);
  const bars = (close: number, t = Math.floor(Date.now() / 900_000) * 900) => ({ resolution: '15', at: Date.now(), bars: [[t - 900, close, close, close, close, 1], [t, close, close, close, close, 1]] });
  /** the held card is loaded, then the price moves; the background answers the press like the real one */
  async function pressed(label: string, o: { chart: unknown; dex: () => Promise<number | null> }) {
    const base = held(good);
    base.trade!.supply = 1e9;
    base.trade!.entry = old();
    answer = async (m) => (m.type === 'analyze:full' ? base : null);
    await tab(PAIR);
    await tick(1000);
    sent = [];
    h.bars = o.chart;
    answer = async (m) => {
      if (m.type === 'pair:price') return o.dex();
      const a = m.action;
      if (a?.kind === 'sold') return { trade: { ...base.trade, sold: [{ t: Date.now(), px: a.px }] } };
      if (a?.kind === 'close') return { trade: null, closed: { ...base.trade, closedT: Date.now(), closePx: a.px, result: 0 } };
      return m.type === 'analyze:full' ? base : null;
    };
    button(label).click();
  }
  const old = () => good.chart!.price!;

  it("the chart's newest close, not the old analysis; the note says what was recorded", async () => {
    const now = old() * 1.06; // $77.25M → $81.9M
    await pressed('Sold 10%', { chart: bars(now), dex: async () => 9 });
    await tick();
    expect(acts()).toHaveLength(1);
    expect(acts()[0].px).toBeCloseTo(now, 12);
    expect(text()).toMatch(/Sold 1\/10 at MC \$[\d.]+[KMB]?/);
    await tick(61_000);
    expect(text()).not.toContain('Sold 1/10 at');
  });
  it('no chart, or its newest bar is not for now → the pair read from Dexscreener now', async () => {
    const fresh = old() * 1.5;
    await pressed('Closed', { chart: bars(old(), Math.floor(NOW / 900_000) * 900 - 1800), dex: async () => fresh });
    await tick();
    expect(acts()).toMatchObject([{ kind: 'close', px: fresh }]);
    expect(text()).toContain('Closed at MC');
  });
  it('no price within 3 s → no press; a late answer records nothing', async () => {
    let late!: (v: number) => void;
    await pressed('Sold 10%', { chart: null, dex: () => new Promise((r) => (late = r)) });
    await tick(2_500);
    expect(text()).toContain('Reading the price');
    button('Sold 10%').click(); // a second click meanwhile is not a second sale
    await tick(600);
    expect(text()).toContain('Price not loaded yet, try again');
    late(1);
    await tick();
    expect(acts()).toEqual([]);
    expect(sent.filter((m) => m.type === 'pair:price')).toHaveLength(1);
  });
  it('two quick clicks → one sale', async () => {
    await pressed('Sold 10%', { chart: bars(old()), dex: async () => old() });
    button('Sold 10%').click();
    await tick();
    expect(acts()).toHaveLength(1);
  });
  it('a sale can be edited in the open card: its price, found by its press time', async () => {
    const base = held(good);
    base.trade = { ...base.trade!, supply: 1e9, entry: 0.05, sold: [{ t: NOW - 60_000, px: 0.07725 }, { t: NOW - 30_000, px: 0.09 }] };
    answer = async (m) => (m.type === 'analyze:full' ? base : m.action?.kind === 'editSold' ? { trade: { ...base.trade, sold: [{ t: NOW - 60_000, px: m.action.px }, base.trade!.sold[1]] } } : null);
    await tab(PAIR);
    await tick(1000);
    (host()!.shadowRoot!.querySelector('.tbl') as HTMLElement).click();
    button('Edit').click(); // the first sale's row
    const box = host()!.shadowRoot!.querySelector('input')!;
    expect(box.value).toBe('77.25M');
    expect(box.getAttribute('aria-label')).toBe('Sold 1 MC');
    box.value = '81.9M';
    button('Confirm').click();
    await tick();
    expect(acts()).toEqual([{ kind: 'editSold', id: 'u1', t: NOW - 60_000, px: 0.0819 }]);
    expect(text()).toContain('Sold 1/10 at MC $81.9M');
  });
});
