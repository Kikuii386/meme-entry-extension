// @vitest-environment happy-dom
// v0.8.2 (owner, 24 Dec): the scan took 10–15 min instead of 2. Each pool keeps its last candles (chrome.storage.local,
// the worker is killed between scans) and a cycle fetches only the newest bars (limit 30); a full 1000-bar fetch only
// when there is nothing stored, it is older than 1 day, or the stored bars do not reach the new ones (a gap). Held
// trades are read first; watched pairs by need: Ready to buy every cycle, then the longest unread, none older than 15 min.
import { liveSeries } from '../src/core/candles';
import { analyzeChart } from '../src/core/strategy';
import { planCharts } from '../src/shared/watch';
import type { WatchItem } from '../src/shared/watch';
import { installChromeMock } from './chromeMock';
import { gtBody, liveCandles } from './world';

const POOL = 'HAUVBmNthCFmG9SRXMvZ1GAXNpU955hkPdSAsC2cx4C8';
const gt = { urls: [] as string[], series: [] as ReturnType<typeof liveCandles> };
const limitOf = (u: string) => Number(new URL(u).searchParams.get('limit'));

function serve() {
  gt.urls = [];
  globalThis.fetch = vi.fn(async (u: string) => {
    gt.urls.push(u);
    return new Response(JSON.stringify(gtBody(gt.series.slice(-limitOf(u)))), { status: 200 });
  }) as unknown as typeof fetch;
}
/** drive the per-host queue gap (6.5 s) without waiting for it */
async function run<T>(p: Promise<T>): Promise<T> {
  let done = false;
  void p.then(() => (done = true), () => (done = true));
  for (let k = 0; k < 300 && !done; k++) await vi.advanceTimersByTimeAsync(1_000);
  return p;
}
const append = (n: number) => {
  const last = gt.series[gt.series.length - 1];
  for (let i = 1; i <= n; i++) gt.series.push({ t: last.t + i * 900, o: last.c, h: last.c * 1.02, l: last.c * 0.99, c: last.c * (1 + 0.003 * i), v: 40 });
};

describe('incremental candles', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    vi.setSystemTime(new Date());
    gt.series = liveCandles(null).slice(-1000);
    installChromeMock();
    serve();
  });
  afterEach(() => vi.useRealTimers());

  it('the first read is a full page; the next one asks for the newest bars only and equals a full read', async () => {
    const api = await import('../src/background/api');
    const a = await run(api.fetchCandles('solana', POOL, '15m', 'low'));
    expect(gt.urls.map(limitOf)).toEqual([1000]);
    expect(a.value).toEqual(gt.series);
    vi.setSystemTime(Date.now() + 3 * 60_000);
    append(1); // a new bar; the old forming bar is replaced by the server's version
    gt.series[gt.series.length - 2] = { ...gt.series[gt.series.length - 2], c: gt.series[gt.series.length - 2].c * 1.01 };
    api.cache.clear();
    const b = await run(api.fetchCandles('solana', POOL, '15m', 'low'));
    expect(gt.urls.map(limitOf)).toEqual([1000, 30]);
    expect(b.value).toEqual(gt.series.slice(-1000));
    const nowSec = Date.now() / 1000;
    expect(analyzeChart(b.value, { dataAt: nowSec })).toEqual(analyzeChart(gt.series, { dataAt: nowSec }));
    expect(liveSeries(b.value, 900, nowSec)).toEqual(liveSeries(gt.series, 900, nowSec));
  });

  it('the stored bars survive a service worker restart (no memory cache needed)', async () => {
    let api = await import('../src/background/api');
    await run(api.fetchCandles('solana', POOL, '15m', 'low'));
    vi.resetModules();
    vi.setSystemTime(Date.now() + 2 * 60_000);
    api = await import('../src/background/api');
    await run(api.fetchCandles('solana', POOL, '15m', 'low'));
    expect(gt.urls.map(limitOf)).toEqual([1000, 30]);
  });

  it('a full page again when what is stored is older than 1 day', async () => {
    const api = await import('../src/background/api');
    await run(api.fetchCandles('solana', POOL, '15m', 'low'));
    vi.setSystemTime(Date.now() + 25 * 3600_000);
    gt.series = liveCandles(null).slice(-1000).map((c) => ({ ...c, t: c.t + 25 * 3600 })); // the server moved on with the clock
    api.cache.clear();
    await run(api.fetchCandles('solana', POOL, '15m', 'low'));
    expect(gt.urls.map(limitOf)).toEqual([1000, 1000]);
  });

  it('a full page again when the stored bars do not reach the new ones (a gap of more than 30 bars)', async () => {
    const api = await import('../src/background/api');
    await run(api.fetchCandles('solana', POOL, '15m', 'low'));
    vi.setSystemTime(Date.now() + 40 * 900_000);
    append(40);
    api.cache.clear();
    const r = await run(api.fetchCandles('solana', POOL, '15m', 'low'));
    expect(gt.urls.map(limitOf)).toEqual([1000, 1000]);
    expect(r.value).toEqual(gt.series.slice(-1000));
  });

  it('Scan now (fresh) skips the memory cache but is still incremental', async () => {
    const api = await import('../src/background/api');
    await run(api.fetchCandles('solana', POOL, '15m', 'low'));
    await run(api.fetchCandles('solana', POOL, '15m', 'low', true));
    expect(gt.urls.map(limitOf)).toEqual([1000, 30]);
  });

  it('counts the requests by kind', async () => {
    const api = await import('../src/background/api');
    const before = api.requestCounts();
    await run(api.fetchCandles('solana', POOL, '15m', 'low'));
    const after = api.requestCounts();
    expect(after.candles - before.candles).toBe(1);
    expect(after.candlesFull - before.candlesFull).toBe(1);
  });
});

const W = (id: string, o: Partial<WatchItem> = {}): WatchItem => ({
  id, chain: 'solana', pair: id, token: id, symbol: id, name: id, created: null, setup: true, last: 1, ch24: 0, safe: 'pass', safeNote: '', status: '',
  hot: false, lastSetup: null, checked: null, addedAt: 0, sig: 'wait', buyBelow: 0.5, deep: false, supply: null, ...o,
});
const NOW = 10_000_000;
const MIN = 60_000;

describe('planCharts: which watched pairs get a read this cycle', () => {
  it('Ready to buy (an Entry, or within 5% of Buy below) every cycle, before everything else', () => {
    const list = [
      W('far', { checked: NOW - 20 * MIN }),
      W('near', { checked: NOW - 1 * MIN, last: 0.52 }), // 4% above Buy below
      W('entry', { checked: NOW - 1 * MIN, sig: 'entry' }),
      W('tooFar', { checked: NOW - 30 * MIN, last: 0.6 }),
    ];
    expect(planCharts(list, 2, NOW).map((w) => w.id)).toEqual(['near', 'entry']);
    expect(planCharts(list, 3, NOW).map((w) => w.id)).toEqual(['near', 'entry', 'tooFar']); // then the longest unread
  });
  it('the rest by age: never read first, then the longest unread; no pair older than 15 min is left out while the budget allows', () => {
    const list = [W('a', { checked: NOW - 3 * MIN }), W('b', { checked: null }), W('c', { checked: NOW - 14 * MIN }), W('d', { checked: NOW - 16 * MIN })];
    expect(planCharts(list, 3, NOW).map((w) => w.id)).toEqual(['b', 'd', 'c']);
    expect(planCharts(list, 10, NOW).map((w) => w.id)).toEqual(['b', 'd', 'c', 'a']);
  });
  it('a budget of 0 reads nothing; an eligible-only queue (setup off or No trade) is the caller\'s filter', () => {
    expect(planCharts([W('a')], 0, NOW)).toEqual([]);
  });
});

describe('a scan cycle (background)', () => {
  beforeEach(() => vi.resetModules());
  afterEach(() => vi.useRealTimers());

  it('held trades are read before watched pairs, and the cycle time and requests are stored for Diagnostics', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    vi.setSystemTime(new Date());
    const env = installChromeMock();
    const { cleanPair } = await import('./world');
    const HELD = 'HeLdPaIr1111111111111111111111111111111111';
    const series = liveCandles(null);
    const order: string[] = [];
    globalThis.fetch = vi.fn(async (u: string) => {
      const res = (b: unknown) => new Response(JSON.stringify(b), { status: 200 });
      if (u.includes('api.dexscreener.com')) return res({ pairs: [cleanPair()] });
      order.push(u.includes(HELD) ? 'held' : 'watched');
      return res(gtBody(series.slice(-limitOf(u))));
    }) as unknown as typeof fetch;
    const wl = await import('../src/background/watchlist');
    await run(wl.addRef({ chain: 'solana', pair: POOL }));
    env.sync['trade:u1'] = { id: 'u1', chain: 'solana', pair: HELD, symbol: 'H/SOL', entry: 0.002, entryT: Date.now() - 3600_000, sold: [], undo: null };
    (await import('../src/background/api')).cache.clear(); // the Add above filled the 30 s price cache
    await run(wl.scan());
    expect(order).toEqual(['held', 'watched']);
    const m = await wl.getMeta();
    expect(m.lastCycle?.requests.candles).toBe(2);
    expect(m.lastCycle?.requests.pairs).toBeGreaterThanOrEqual(1);
    expect(m.lastCycle?.ms).toBeGreaterThanOrEqual(0);
    expect(m.lastCycle!.at).toBeLessThanOrEqual(Date.now());
  }, 30_000);
});

describe('Diagnostics: last cycle', () => {
  it('a line with the time and the requests by kind', async () => {
    const { diagText } = await import('../src/shared/diag');
    const d = { version: '0.8.2', schemaVersion: 3, userAgent: 'Edg/1', settings: {}, watchlist: { count: 1, byChain: { solana: 1 }, unsafe: 0 },
      meta: { lastCycle: { at: Date.UTC(2026, 11, 24, 10, 0), ms: 95_000, held: 8, watched: 9, requests: { candles: 17, candlesFull: 2, pairs: 2, tokens: 0 } } },
      queues: {}, cacheEntries: 0, errors: [] };
    expect(diagText(d)).toContain('last cycle: 95 s · held 8 · watched 9 · requests: candles 17 (full 2), pairs 2, tokens 0');
    expect(diagText({ ...d, meta: {} })).toContain('last cycle: -');
  });
});
