// @vitest-environment happy-dom
// v0.4.5: the backtest reads ~30 days of 15m bars from the chart in the open tab, else GeckoTerminal pages.
import { createAgent } from '../src/page/agent';
import { HISTORY, type HistoryResult } from '../src/shared/pageProtocol';
import type { SavedBacktest } from '../src/shared/backtestView';
import type { Candle } from '../src/core/types';
import { candleSource, runLabel, SET_15M_NOTE } from '../src/sidepanel/model';
import { backtestView } from '../src/sidepanel/pages/backtest';
import { S } from '../src/sidepanel/store';
import { installChromeMock } from './chromeMock';
import { candlesFrom, STEP15 } from './helpers';
import { cleanPair, PAIR } from './world';

const DAY = 86400;

/** exportData's shape: time, the series' OHLC and the Volume study */
const exportOf = (bars: number[][]) => ({
  schema: [
    { type: 'time' },
    ...['open', 'high', 'low', 'close'].map((t) => ({ type: 'value', sourceType: 'series', plotTitle: t })),
    { type: 'value', sourceType: 'study', plotTitle: 'Volume' },
  ],
  data: bars,
});

/** `days` of 15m candles around 1.0 ending with the current (forming) bar */
function chartBars(days: number, nowSec = Math.floor(Date.now() / 1000)): Candle[] {
  const n = Math.round(days * 96);
  const end = Math.floor(nowSec / STEP15) * STEP15;
  return candlesFrom(Array.from({ length: n }, (_, i) => 1 + 0.2 * Math.sin(i / 50)), { step: STEP15, t0: end - (n - 1) * STEP15 });
}
const rows = (cs: Candle[]) => cs.map((c) => [c.t, c.o, c.h, c.l, c.c, c.v]);

// ---------------------------------------------------------------- page agent

function rangeChart(exp: (call: number) => Promise<unknown>, res = '15') {
  let call = 0;
  const c = {
    res,
    range: { from: 111, to: 222 },
    sets: [] as { from: number; to: number }[],
    createShape: vi.fn(),
    removeEntity: vi.fn(),
    symbol: () => 'X/SOL',
    resolution: () => c.res,
    getVisibleRange: () => ({ ...c.range }),
    setVisibleRange: vi.fn(async (r: { from: number; to: number }) => { c.sets.push(r); c.range = { ...r }; }),
    exportData: vi.fn((_opts?: unknown) => exp(++call)),
  };
  return c;
}

function agentOn(chart: unknown) {
  Object.assign(window, { tradingViewApi: { activeChart: () => chart } });
  return createAgent(window as Window & typeof globalThis);
}

/** run a promise while moving fake time on */
async function drive<T>(p: Promise<T>, stepMs = 100, max = 2000): Promise<T> {
  let done = false;
  p.then(() => { done = true; }, () => { done = true; });
  for (let k = 0; k < max && !done; k++) await vi.advanceTimersByTimeAsync(stepMs);
  return p;
}

describe('page agent: history op', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    vi.useRealTimers();
    delete (window as unknown as Record<string, unknown>).tradingViewApi;
  });

  it('zooms to the last 31 days, polls until the first bar reaches that far, then restores the visible range', async () => {
    const all = rows(chartBars(32));
    // the chart loads more history on every poll: the last 10 days, 20, then all 32
    const chart = rangeChart(async (k) => exportOf(all.slice(-Math.min(all.length, k * 960))));
    const agent = agentOn(chart);
    const r = (await drive(agent.handle({ op: 'history' }) as Promise<HistoryResult>)) as Extract<HistoryResult, { ok: true }>;
    expect(r.ok).toBe(true);
    const now = Math.floor(Date.now() / 1000);
    expect(chart.sets[0].to - chart.sets[0].from).toBe(HISTORY.days * DAY);
    expect(Math.abs(chart.sets[0].to - now)).toBeLessThan(30);
    expect(r.firstT).toBeLessThanOrEqual(chart.sets[0].from);
    expect(r.bars.length).toBe(all.length);
    expect(r.lastT).toBe(all[all.length - 1][0]);
    expect(chart.exportData).toHaveBeenCalledTimes(4);
    expect((chart.exportData.mock.calls[0] as unknown[])[0]).toMatchObject({ includeTime: true, includeSeries: true });
    expect(chart.sets.at(-1)).toEqual({ from: 111, to: 222 }); // the user's view is back
    expect(chart.range).toEqual({ from: 111, to: 222 });
    agent.stop();
  });

  it('stops when the bar count stops growing for 1.5 s (pool younger than 31 days)', async () => {
    const all = rows(chartBars(12));
    const chart = rangeChart(async () => exportOf(all));
    const agent = agentOn(chart);
    const t0 = Date.now();
    const r = (await drive(agent.handle({ op: 'history' }) as Promise<HistoryResult>)) as Extract<HistoryResult, { ok: true }>;
    expect(r.ok && r.bars.length).toBe(all.length);
    expect(Date.now() - t0).toBeGreaterThanOrEqual(HISTORY.stallMs);
    expect(Date.now() - t0).toBeLessThan(HISTORY.maxMs);
    expect(chart.range).toEqual({ from: 111, to: 222 });
    agent.stop();
  });

  it('timeout: exportData never answers → gives up after 8 s and still restores the range', async () => {
    const chart = rangeChart(() => new Promise(() => {}));
    const agent = agentOn(chart);
    const t0 = Date.now();
    const r = await drive(agent.handle({ op: 'history' }) as Promise<HistoryResult>);
    expect(r).toEqual({ ok: false, reason: 'empty' });
    expect(Date.now() - t0).toBeGreaterThanOrEqual(HISTORY.maxMs);
    expect(Date.now() - t0).toBeLessThan(HISTORY.maxMs + 3000);
    expect(chart.sets.at(-1)).toEqual({ from: 111, to: 222 });
    agent.stop();
  });

  it('errors: setVisibleRange / exportData throw → still restores the range', async () => {
    const chart = rangeChart(async () => { throw new Error('boom'); });
    let first = true;
    chart.setVisibleRange.mockImplementation(async (r: { from: number; to: number }) => {
      chart.sets.push(r);
      if (first) { first = false; throw new Error('range too big'); }
      chart.range = { ...r };
    });
    const agent = agentOn(chart);
    const r = await drive(agent.handle({ op: 'history' }) as Promise<HistoryResult>);
    expect(r).toEqual({ ok: false, reason: 'empty' });
    expect(chart.sets.at(-1)).toEqual({ from: 111, to: 222 });
    agent.stop();
  });

  it('chart not on 15m → { ok: false, reason: interval }; the range and interval are not touched', async () => {
    const chart = rangeChart(async () => exportOf([]), '60');
    const agent = agentOn(chart);
    expect(await agent.handle({ op: 'history' })).toEqual({ ok: false, reason: 'interval' });
    expect(chart.setVisibleRange).not.toHaveBeenCalled();
    expect(chart.exportData).not.toHaveBeenCalled();
    expect(chart.res).toBe('60');
    agent.stop();
  });

  it('no range API → unsupported (nothing changed)', async () => {
    const chart = rangeChart(async () => exportOf([])) as Partial<ReturnType<typeof rangeChart>>;
    delete chart.setVisibleRange;
    const agent = agentOn(chart);
    expect(await agent.handle({ op: 'history' })).toEqual({ ok: false, reason: 'unsupported' });
    agent.stop();
  });
});

// ---------------------------------------------------------------- background

/** a pair whose USD price matches the chart bars' last close (so the unit is price-usd) */
function pairFor(cs: Candle[], ageDays = 40) {
  const last = cs[cs.length - 1].c;
  return { ...cleanPair(), priceUsd: String(last), priceNative: String(last * 0.005), marketCap: 400_000, fdv: 400_000, pairCreatedAt: Date.now() - ageDays * DAY * 1000 };
}

interface Net {
  pair: Record<string, unknown>;
  /** all GeckoTerminal candles, oldest first */
  gt: Candle[];
  /** status for the n-th GeckoTerminal call (1-based) */
  gtStatus?: (n: number) => number;
  /** overlap one bar between pages (the API's before_timestamp is inclusive here) */
  overlap?: boolean;
}

function serveNet(net: Net) {
  const gtUrls: string[] = [];
  globalThis.fetch = vi.fn(async (u: string) => {
    const res = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
    if (u.includes('api.dexscreener.com')) return res({ schemaVersion: '1.0.0', pairs: [net.pair] });
    if (u.includes('geckoterminal')) {
      gtUrls.push(u);
      const st = net.gtStatus?.(gtUrls.length);
      if (st && st !== 200) return res({}, st);
      const before = Number(new URL(u).searchParams.get('before_timestamp') ?? Infinity);
      const limit = Number(new URL(u).searchParams.get('limit'));
      const page = net.gt.filter((c) => (net.overlap ? c.t <= before : c.t < before)).slice(-limit);
      return res({ data: { attributes: { ohlcv_list: page.slice().reverse().map((x) => [x.t, x.o, x.h, x.l, x.c, x.v]) } } });
    }
    return res({}, 404);
  }) as unknown as typeof fetch;
  return gtUrls;
}

/** chrome.tabs: one Dexscreener tab on the pair, answering the history request with `answer` */
function tabWith(answer: HistoryResult | (() => Promise<unknown>), url = `https://dexscreener.com/solana/${PAIR.toLowerCase()}`) {
  const asked: unknown[] = [];
  const progress: { step: string; page?: number; miss?: string }[] = [];
  Object.assign(chrome.tabs, {
    query: async () => [{ id: 5, url, active: true }, { id: 6, url: 'https://dexscreener.com/solana/other', active: false }],
    sendMessage: async (id: number, m: unknown) => {
      asked.push({ id, m });
      return typeof answer === 'function' ? answer() : answer;
    },
  });
  (chrome.runtime as unknown as { sendMessage: (m: { type: string }) => Promise<unknown> }).sendMessage = async (m) => {
    if (m.type === 'bt:progress') progress.push(m as never);
    return undefined;
  };
  return { asked, progress };
}

const okHistory = (cs: Candle[]): HistoryResult => ({ ok: true, resolution: '15', bars: rows(cs), firstT: cs[0].t, lastT: cs[cs.length - 1].t, at: Date.now() });

async function load() {
  vi.resetModules();
  return import('../src/background/backtest');
}

describe('background backtest: chart first, GeckoTerminal paging as the fallback', () => {
  beforeEach(() => {
    installChromeMock();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
  });
  afterEach(() => vi.useRealTimers());

  it('chart covers ≥ 20 days → its bars, no GeckoTerminal call; source chart', async () => {
    const cs = chartBars(30);
    const gtUrls = serveNet({ pair: pairFor(cs), gt: [] });
    const { asked, progress } = tabWith(okHistory(cs));
    const { backtestPair } = await load();
    const r = await drive(backtestPair({ chain: 'solana', pair: PAIR }), 500);
    expect(r.source).toBe('chart');
    expect(r.chartMiss).toBeUndefined();
    expect(gtUrls).toEqual([]);
    expect(asked).toEqual([{ id: 5, m: { type: 'chart:history', chain: 'solana', pair: PAIR } }]);
    expect(r.report.bars).toBeGreaterThan(2800); // ~30 days kept (not cut to 2000)
    expect(progress.map((p) => p.step)).toEqual(['chart', 'run']);
    expect(r.report.warnings.join(' ')).toContain('กราฟ Dexscreener');
  });

  it('chart not on 15m → GeckoTerminal pages, chartMiss interval, progress page 1 of 3 …', async () => {
    const gt = chartBars(40);
    const gtUrls = serveNet({ pair: pairFor(gt), gt });
    const { progress } = tabWith({ ok: false, reason: 'interval' });
    const { backtestPair } = await load();
    const r = await drive(backtestPair({ chain: 'solana', pair: PAIR }), 1000);
    expect(r.source).toBe('geckoterminal');
    expect(r.chartMiss).toBe('interval');
    expect(gtUrls.length).toBe(3);
    expect(gtUrls[0]).toContain('limit=1000');
    expect(gtUrls[0]).not.toContain('before_timestamp');
    expect(gtUrls[1]).toContain(`before_timestamp=${gt[gt.length - 1000].t}`);
    expect(r.report.bars).toBe(3000);
    expect(progress.map((p) => [p.step, p.page, p.miss])).toEqual([
      ['chart', undefined, undefined], ['candles', 1, 'interval'], ['candles', 2, 'interval'], ['candles', 3, 'interval'], ['run', undefined, 'interval'],
    ]);
  });

  it('chart covers < 20 days → fallback (short)', async () => {
    const cs = chartBars(15);
    const gtUrls = serveNet({ pair: pairFor(cs), gt: cs });
    tabWith(okHistory(cs));
    const { backtestPair } = await load();
    const r = await drive(backtestPair({ chain: 'solana', pair: PAIR }), 1000);
    expect(r.source).toBe('geckoterminal');
    expect(r.chartMiss).toBe('short');
    expect(gtUrls.length).toBe(2); // 1000 + 440: a short page ends it
  });

  it('no tab on this pair / the tab never answers within 10 s → fallback', async () => {
    const cs = chartBars(12);
    serveNet({ pair: pairFor(cs), gt: cs });
    tabWith(okHistory(cs), 'https://dexscreener.com/solana/somethingelse');
    let m = await load();
    let r = await drive(m.backtestPair({ chain: 'solana', pair: PAIR }), 1000);
    expect([r.source, r.chartMiss]).toEqual(['geckoterminal', 'no-chart']);

    installChromeMock();
    serveNet({ pair: pairFor(cs), gt: cs });
    const { asked } = tabWith(() => new Promise(() => {}));
    m = await load();
    r = await drive(m.backtestPair({ chain: 'solana', pair: PAIR }), 1000);
    expect(asked.length).toBe(1);
    expect([r.source, r.chartMiss]).toEqual(['geckoterminal', 'no-chart']);
  });

  it('chart in another unit than the API price → fallback (unit)', async () => {
    const cs = chartBars(25);
    serveNet({ pair: { ...pairFor(cs), priceUsd: '50', priceNative: '0.2' }, gt: cs });
    tabWith(okHistory(cs));
    const { backtestPair } = await load();
    const r = await drive(backtestPair({ chain: 'solana', pair: PAIR }), 1000);
    expect([r.source, r.chartMiss]).toEqual(['geckoterminal', 'unit']);
  });

  it('pool younger than 3 days → "Pool is younger than 3 days, nothing to test yet", nothing fetched', async () => {
    const cs = chartBars(2);
    const gtUrls = serveNet({ pair: pairFor(cs, 2), gt: cs });
    const { asked } = tabWith(okHistory(cs));
    const { backtestPair, YOUNG_POOL } = await load();
    await expect(drive(backtestPair({ chain: 'solana', pair: PAIR }), 500)).rejects.toThrow(YOUNG_POOL);
    expect(YOUNG_POOL).toBe('Pool is younger than 3 days, nothing to test yet');
    expect(asked).toEqual([]);
    expect(gtUrls).toEqual([]);
  });
});

describe('fetchCandleHistory: GeckoTerminal paging', () => {
  beforeEach(() => {
    installChromeMock();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
  });
  afterEach(() => vi.useRealTimers());
  const api = async () => {
    vi.resetModules();
    return import('../src/background/api');
  };

  it('stops after 3 pages; de-duplicates the bar shared by two pages; oldest first', async () => {
    const gt = chartBars(40);
    const urls = serveNet({ pair: {}, gt, overlap: true });
    const { fetchCandleHistory } = await api();
    const r = await drive(fetchCandleHistory('solana', 'POOL1', '15m', 3, 'high'), 1000);
    expect(urls.length).toBe(3);
    expect(r.value.length).toBe(2998); // 3 × 1000 with 2 shared bars
    expect(new Set(r.value.map((c) => c.t)).size).toBe(r.value.length);
    expect(r.value.every((c, i) => i === 0 || c.t - r.value[i - 1].t === STEP15)).toBe(true);
    expect(r.value[r.value.length - 1].t).toBe(gt[gt.length - 1].t);
  });

  it('stops on a short page', async () => {
    const gt = chartBars(12); // 1152 bars → 1000 + 152
    const urls = serveNet({ pair: {}, gt });
    const { fetchCandleHistory } = await api();
    const r = await drive(fetchCandleHistory('solana', 'POOL2', '15m', 3, 'high'), 1000);
    expect(urls.length).toBe(2);
    expect(r.value.length).toBe(gt.length);
  });

  it('stops at the pool creation', async () => {
    const gt = chartBars(40);
    const urls = serveNet({ pair: {}, gt });
    const { fetchCandleHistory } = await api();
    const created = gt[gt.length - 1000].t + 10; // the first page already reaches back past the creation
    const r = await drive(fetchCandleHistory('solana', 'POOL3', '15m', 3, 'high', { createdAtSec: created }), 1000);
    expect(urls.length).toBe(1);
    expect(r.value.length).toBe(1000);
  });

  it('429 on a later page keeps the pages already fetched (≥ MIN_BARS); 429 on the first page fails', async () => {
    const gt = chartBars(40);
    let urls = serveNet({ pair: {}, gt, gtStatus: (n) => (n >= 2 ? 429 : 200) });
    let m = await api();
    const r = await drive(m.fetchCandleHistory('solana', 'POOL4', '15m', 3, 'high'), 5000, 4000);
    expect(r.value.length).toBe(1000);
    expect(urls.length).toBeGreaterThan(1); // page 2 retried, then given up

    urls = serveNet({ pair: {}, gt, gtStatus: () => 429 });
    m = await api();
    await expect(drive(m.fetchCandleHistory('solana', 'POOL5', '15m', 3, 'high'), 5000, 4000)).rejects.toThrow(/429/);
  });

  it('own cache key: the 1000-bar fetchCandles is a separate entry', async () => {
    const gt = chartBars(40);
    const urls = serveNet({ pair: {}, gt });
    const m = await api();
    await drive(m.fetchCandleHistory('solana', 'POOL6', '15m', 3, 'high'), 1000);
    const one = await drive(m.fetchCandles('solana', 'POOL6', '15m', 'high'), 1000);
    expect(urls.length).toBe(4);
    expect(one.value.length).toBe(1000);
  });
});

// ---------------------------------------------------------------- side panel

describe('side panel: source on the pair card, progress on the button, 15m note', () => {
  const saved = (source?: 'chart' | 'geckoterminal', chartMiss?: string) => ({
    at: Date.now(), symbol: 'FLOAT', chain: 'solana', pair: 'PAIRAAAA', tfKey: '15m', latencyBars: 0, source, chartMiss,
    report: {
      bars: 2880, from: 0, to: 1, tfSec: 900, legCostPct: 1.5, verdict: '', warnings: [], random: null,
      results: [{ key: 'drop', short: '', name: '', trades: [], stats: { trades: 0, avgPct: 0, medianPct: 0, winRate: 0, avgEx5Pct: null, profitFactor: null, maxDDPct: 0, totalPct: 0 } }],
    },
  }) as unknown as SavedBacktest;
  beforeEach(() => {
    installChromeMock();
    S.pair = { chain: 'solana', pair: 'PAIRAAAA' };
    S.pairName = 'FLOAT/SOL';
    S.btRunning = false;
    S.btProgress = null;
    S.btError = '';
  });

  it('pair card names the source', () => {
    S.backtest = saved('chart');
    const v = backtestView({ refresh() {} });
    expect(v.root.querySelector('.pc-meta')!.textContent).toBe('Solana  30 days of 15m candles, from the chart');
    S.backtest = saved('geckoterminal');
    v.update();
    expect(v.root.querySelector('.pc-meta')!.textContent).toBe('Solana  30 days of 15m candles, from GeckoTerminal');
    expect(candleSource(saved('chart'))).toBe('30 days of 15m candles, from the chart');
  });

  it('button: Reading the chart → Loading candles 1 of 3 … → Running backtest', () => {
    expect(runLabel(null)).toBe('Reading the chart');
    expect(runLabel({ step: 'chart' })).toBe('Reading the chart');
    expect(runLabel({ step: 'candles', page: 2, pages: 3 })).toBe('Loading candles 2 of 3');
    expect(runLabel({ step: 'run' })).toBe('Running backtest');
    S.backtest = null;
    S.btRunning = true;
    const v = backtestView({ refresh() {} });
    const btn = () => v.root.querySelector('button.fill')!.textContent;
    expect(btn()).toBe('Reading the chart');
    S.btProgress = { type: 'bt:progress', chain: 'solana', pair: 'PAIRAAAA', step: 'candles', page: 1, pages: 3, miss: 'interval' };
    v.update();
    expect(btn()).toBe('Loading candles 1 of 3');
    expect((v.root.querySelector('.bt-tip') as HTMLElement).hidden).toBe(false);
  });

  it('chart not on 15m → muted note; chart used or another miss → no note', () => {
    S.backtest = saved('geckoterminal', 'interval');
    const v = backtestView({ refresh() {} });
    const tip = v.root.querySelector('.bt-tip') as HTMLElement;
    expect(tip.textContent).toBe(SET_15M_NOTE);
    expect(SET_15M_NOTE).toBe('Set the chart to 15m for a faster test');
    expect(tip.className).toBe('note bt-tip'); // .note = muted
    expect(tip.hidden).toBe(false);
    S.backtest = saved('geckoterminal', 'short');
    v.update();
    expect(tip.hidden).toBe(true);
    S.backtest = saved('chart');
    v.update();
    expect(tip.hidden).toBe(true);
  });
});
