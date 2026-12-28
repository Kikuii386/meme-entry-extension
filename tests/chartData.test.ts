// Candles read from the Dexscreener chart (TradingView exportData): mapping, unit check, aggregation,
// and the reason whenever the chart's data can't be used.
import { exportToBars } from '../src/content/anchors';
import {
  aggregate, candlesFromChart, detectScale, parseChartPayload, resolutionSec, tfFromResolution, type ChartPayload,
} from '../src/core/chartData';
import { fixture } from './helpers';
import { analyze, liveCandles, world } from './world';

const bonk = fixture('tv-export-bonk.json');
const bonkPayload = (): ChartPayload => ({ resolution: bonk.resolution, bars: exportToBars(bonk)!, at: Date.now() });

describe('exportData → bars', () => {
  it('maps the real Dexscreener export by plot title (time, OHLC of the series, the Volume study)', () => {
    const bars = exportToBars(bonk)!;
    expect(bars).toHaveLength(300);
    expect(bars[0]).toEqual(bonk.data[0].slice(0, 6));
    expect(bars.every((b) => b.length === 6 && b.every(Number.isFinite))).toBe(true);
  });

  it('a missing column → null; without Volume the bars are still the price when asked so (v0.8.7)', () => {
    const noVol = { ...bonk, schema: bonk.schema.filter((s: { plotTitle?: string }) => s.plotTitle !== 'Volume') };
    expect(exportToBars(noVol)).toBeNull();
    expect(exportToBars(noVol, false)![0]).toEqual([...bonk.data[0].slice(0, 5), 0]);
  });

  it('the payload from the page is validated', () => {
    expect(() => parseChartPayload({ resolution: '15', bars: [[1, 2, 3, 4, 5, 'x']], at: 1 })).toThrow(/chart/);
    expect(() => parseChartPayload({ resolution: '15', bars: [[1, 2, 3]], at: 1 })).toThrow();
    expect(() => parseChartPayload(null)).toThrow();
    expect(parseChartPayload(bonkPayload()).bars).toHaveLength(300);
  });
});

describe('resolution', () => {
  it.each([['1', 60], ['15', 900], ['60', 3600], ['240', 14400], ['1D', 86400], ['D', 86400], ['1S', 1], ['x', null], ['', null]])('%s → %s s', (r, s) => {
    expect(resolutionSec(r)).toBe(s);
  });
  it('maps to the strategy timeframes', () => {
    expect(tfFromResolution('5')).toBe('5m');
    expect(tfFromResolution('240')).toBe('4h');
    expect(tfFromResolution('30')).toBeNull();
  });
});

describe('chart unit (Dexscreener defaults to Market Cap)', () => {
  const pair = bonk.pair;
  const usd = Number(pair.priceUsd);
  const toSol = Number(pair.priceNative) / usd;

  it('the real export is Market Cap in USD', () => {
    const last = bonk.data[bonk.data.length - 1][4];
    expect(detectScale(last, pair)?.unit).toBe('mcap-usd');
  });
  it('price in USD, price in SOL, market cap in SOL', () => {
    expect(detectScale(usd * 1.03, pair)?.unit).toBe('price-usd');
    expect(detectScale(Number(pair.priceNative), pair)?.unit).toBe('price-native');
    expect(detectScale((pair.marketCap / usd) * usd * toSol, pair)?.unit).toBe('mcap-native');
  });
  it('a value that fits no unit → null (no chart candles, no drawings)', () => {
    expect(detectScale(5, pair)).toBeNull();
    expect(detectScale(usd * 2, pair)).toBeNull();
    expect(detectScale(NaN, pair)).toBeNull();
    expect(detectScale(1, { priceUsd: undefined })).toBeNull();
  });
  it('a USDC pair (USD and native are the same scale) is fine', () => {
    expect(detectScale(1.01, { priceUsd: '1', priceNative: '1' })?.factor).toBeCloseTo(1, 6);
  });
});

describe('aggregation', () => {
  const five = Array.from({ length: 12 }, (_, i) => ({ t: 900 * 10 + 300 * (i + 1), o: i, h: i + 0.5, l: i - 0.5, c: i + 0.2, v: 1 }));
  it('5m → 15m: UTC-aligned buckets; an incomplete first bucket is dropped', () => {
    const agg = aggregate(five, 300, 900);
    expect(agg[0].t % 900).toBe(0);
    expect(agg[0]).toEqual({ t: 900 * 11, o: 2, h: 4.5, l: 1.5, c: 4.2, v: 3 });
    expect(agg).toHaveLength(4); // first bucket (2 of 3 bars) dropped; the last one is the forming bar
  });
  it('same TF → copy', () => {
    expect(aggregate(five, 300, 300)).toEqual(five);
  });
});

describe('candlesFromChart', () => {
  it('uses the chart as it is when the TF matches, converted to USD price', () => {
    const r = candlesFromChart(bonkPayload(), bonk.pair, '15m');
    if (!('candles' in r)) throw new Error(r.issue.text);
    expect(r.scale.unit).toBe('mcap-usd');
    expect(r.candles).toHaveLength(300);
    expect(r.candles[299].c).toBeCloseTo(Number(bonk.pair.priceUsd), 7);
  });
  it('aggregates a finer chart (5m → 15m)', () => {
    const p = bonkPayload();
    // each 15m bar as three 5m bars
    const bars5 = p.bars.flatMap(([t, o, h, l, c, v]) => [[t, o, h, l, o, v / 3], [t + 300, o, h, l, c, v / 3], [t + 600, c, c, c, c, v / 3]]);
    const r = candlesFromChart({ ...p, resolution: '5', bars: bars5 }, bonk.pair, '15m');
    if (!('candles' in r)) throw new Error(r.issue.text);
    expect(r.candles).toHaveLength(300);
    expect(r.candles.every((c) => c.t % 900 === 0)).toBe(true);
    expect(r.fromTf).toBe('5');
  });
  it('refuses a coarser chart, too few bars, or an unknown unit', () => {
    const issue = (p: Partial<ChartPayload>, pair = bonk.pair) => {
      const r = candlesFromChart({ ...bonkPayload(), ...p }, pair, '15m');
      return 'issue' in r ? [r.issue.text, r.issue.act] : null;
    };
    expect(issue({ resolution: '60' })).toEqual(['Chart is on 1h', 'switch15']);
    expect(issue({ resolution: '10' })).toEqual(['Chart is on 10m', 'switch15']); // does not divide 15m
    expect(issue({ resolution: '1D', noVolume: true })).toEqual(['Chart is on D', 'switch15']);
    expect(issue({ resolution: '1W' })).toEqual(['Chart is on W', 'switch15']);
    expect(issue({ bars: bonkPayload().bars.slice(-120) })).toEqual(['Chart has 120 bars, needs 290', undefined]);
    // 300 bars of 5m are 100 of 15m; a pool with few trades has fewer bars, the empty ones count
    const five = bonkPayload().bars.map((b, i) => [900 * 2_000_000 + i * 300, ...b.slice(1)]);
    expect(issue({ resolution: '5', bars: five })).toEqual(['Chart has 100 bars, needs 290', 'switch15']);
    expect(issue({ bars: bonkPayload().bars.filter((_, i) => i === 0 || i % 3 === 2) })).toBeNull();
    expect(issue({ noVolume: true })).toEqual(['Turn on Volume', undefined]);
    expect(issue({ bars: [] })).toEqual(['Chart not loaded', 'retry']);
    expect(issue({}, { ...bonk.pair, marketCap: 1, fdv: 1 })).toEqual(['Chart unit unknown', 'retry']);
  });
});

describe('analysis with chart candles (background)', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
  });
  afterEach(() => vi.useRealTimers());

  /** the clean world's Drop signal as a 15m chart (×mult, e.g. Market Cap) */
  const chartOf = (w: ReturnType<typeof world>, mult: number) => {
    const cs = liveCandles();
    return {
      resolution: '15',
      at: Date.now(),
      bars: cs.map((c) => [c.t, c.o * mult, c.h * mult, c.l * mult, c.c * mult, c.v]),
      w,
    };
  };

  it('chart candles that fit the API price are used — no GeckoTerminal call', async () => {
    const w = world();
    const last = liveCandles().at(-1)!.c;
    w.pair.priceUsd = String(last);
    const supply = Number(w.pair.marketCap) / last;
    const { bars, resolution, at } = chartOf(w, supply);
    const { r, calls } = await analyze(w, { resolution, bars, at });
    expect(r.candleSource).toBe('chart');
    expect(r.chartScale?.unit).toBe('mcap-usd');
    expect(calls.some((u) => u.includes('geckoterminal'))).toBe(false);
    expect(r.verdict.cls).toBe('go');
  });

  it('chart candles in an unknown unit → the reason, no verdict, and still no GeckoTerminal call (v0.8.7)', async () => {
    const w = world();
    const { bars, resolution, at } = chartOf(w, 1234.5);
    const { r, calls } = await analyze(w, { resolution, bars, at });
    expect(r).toMatchObject({ candleSource: null, chart: null, chartScale: null, issue: { text: 'Chart unit unknown' } });
    expect(r.verdict.cls).not.toBe('go');
    expect(calls.some((u) => u.includes('geckoterminal'))).toBe(false);
  });
});
