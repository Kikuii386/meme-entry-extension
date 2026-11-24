import { legCost, netReturn, rng, runBacktest, stats, type BtConfig, type Trade } from '../src/core/backtest';
import { parseGtOhlcv } from '../src/core/candles';
import { DEFAULT_STRATEGY } from '../src/core/settings';
import type { Candle } from '../src/core/types';
import { fixture, pullbackSeries } from './helpers';

const cfg = (over: Partial<BtConfig> = {}): BtConfig => ({
  tfSec: 300, costPerLegFrac: 0.015, positionUsd: 50, liquidityUsd: 0, latencyBars: 0,
  strategy: DEFAULT_STRATEGY, randomRuns: 50, seed: 1, ...over,
});

/** pullback setup at index n−2 of pullbackSeries(), followed by scripted bars */
function scenario(after: Omit<Candle, 't'>[]): Candle[] {
  const base = pullbackSeries();
  base.pop(); // drop the forming bar; the entry bar is the first scripted one
  const t0 = base[base.length - 1].t;
  const out = [...base, ...after.map((b, k) => ({ ...b, t: t0 + (k + 1) * 300 }))];
  out.push({ ...out[out.length - 1], t: out[out.length - 1].t + 300 }); // trailing "forming" bar
  return out;
}
const lastClose = () => { const b = pullbackSeries(); return b[b.length - 2].c; };
const bar = (o: number, h: number, l: number, c: number): Omit<Candle, 't'> => ({ o, h, l, c, v: 100 });

describe('cost math', () => {
  it('round trip at the same price loses ~2 legs of cost', () => {
    expect(netReturn(1, [{ px: 1, frac: 1 }], 0.015)).toBeCloseTo(0.985 / 1.015 - 1);
  });
  it('adds price impact from size vs liquidity', () => {
    expect(legCost({ costPerLegFrac: 0.015, positionUsd: 100, liquidityUsd: 20_000 }).total).toBeCloseTo(0.025);
    expect(legCost({ costPerLegFrac: 0.015, positionUsd: 100, liquidityUsd: 0 }).impact).toBe(0);
  });
});

describe('ladder execution', () => {
  const E = lastClose() * 1.001;

  it('fills entry at the next open and gaps through the stop at the open price', () => {
    const cs = scenario([bar(E, E * 1.01, E * 0.99, E), bar(E * 0.7, E * 0.72, E * 0.65, E * 0.7)]);
    const r = runBacktest(cs, cfg());
    const t = r.results[0].trades[0];
    expect(t.entryPx).toBe(E);
    expect(t.exits).toEqual([{ idx: t.entryIdx + 1, px: E * 0.7, frac: 1, reason: 'gap' }]);
  });

  it('stops at the stop price when touched intrabar', () => {
    const cs = scenario([bar(E, E * 1.01, E * 0.99, E), bar(E, E, E * 0.5, E * 0.9)]);
    const t = runBacktest(cs, cfg()).results[0].trades[0];
    expect(t.exits[0].reason).toBe('stop');
    expect(t.exits[0].px).toBeCloseTo(t.sl);
    expect(t.r).toBeCloseTo(-1, 1); // a full stop ≈ −1R (cost-inclusive)
  });

  it('takes stage 1, moves the stop to breakeven, then stage 2 and trails the rest', () => {
    const cs = scenario([
      bar(E, E * 1.01, E * 0.995, E * 1.005),
      bar(E * 1.005, E * 1.25, E * 1.0, E * 1.2), // stage 1
      bar(E * 1.2, E * 1.35, E * 1.15, E * 1.33), // stage 2 (+30%)
      bar(E * 1.33, E * 1.6, E * 1.3, E * 1.58),
      bar(E * 1.58, E * 1.59, E * 0.9, E * 0.95), // dump → trail stop
    ]);
    const t = runBacktest(cs, cfg()).results[0].trades[0];
    expect(t.exits.map((x) => x.reason)).toEqual(['stage1', 'stage2', 'trail']);
    expect(t.exits[2].px).toBeGreaterThan(E * 1.03); // trail above breakeven
    expect(t.ret).toBeGreaterThan(0);
  });

  it('exits on the time stop when stage 1 is not reached', () => {
    const flat = Array.from({ length: 300 }, () => bar(E, E * 1.005, E * 0.995, E));
    const t = runBacktest(scenario(flat), cfg()).results[0].trades[0];
    expect(t.exits[0].reason).toBe('time');
    expect(t.exitIdx - t.entryIdx + 1).toBe(288); // 24h of 5m bars
  });

  it('respects latency bars', () => {
    const cs = scenario([bar(E, E, E, E), bar(E * 1.02, E * 1.02, E * 1.02, E * 1.02), bar(E, E, E, E)]);
    const t = runBacktest(cs, cfg({ latencyBars: 1 })).results[0].trades[0];
    expect(t.entryIdx - t.signalIdx).toBe(2);
    expect(t.entryPx).toBeCloseTo(E * 1.02);
  });
});

describe('stats', () => {
  const tr = (ret: number) => ({ ret, r: ret * 10 }) as Trade;
  it('computes mean, median, win rate, profit factor and drawdown', () => {
    const s = stats([tr(0.1), tr(-0.05), tr(-0.05), tr(0.2)]);
    expect(s.avgPct).toBeCloseTo(5);
    expect(s.medianPct).toBeCloseTo(2.5);
    expect(s.winRate).toBe(0.5);
    expect(s.profitFactor).toBeCloseTo(3);
    expect(s.maxDDPct).toBeCloseTo(10);
  });
  it('handles no trades / no losses', () => {
    expect(stats([]).trades).toBe(0);
    expect(stats([tr(0.1)]).profitFactor).toBeNull();
  });
});

describe('runBacktest on real data', () => {
  it('produces finite stats for every strategy and a deterministic random baseline', () => {
    for (const f of ['gt-ohlcv-bonk-1h.json', 'gt-ohlcv-pumpswap-15m.json']) {
      const cs = parseGtOhlcv(fixture(f));
      const a = runBacktest(cs, cfg({ tfSec: 3600, liquidityUsd: 150_000 }));
      const b = runBacktest(cs, cfg({ tfSec: 3600, liquidityUsd: 150_000 }));
      expect(a.results).toHaveLength(3);
      for (const r of a.results) {
        expect(Number.isFinite(r.stats.avgPct)).toBe(true);
        for (const t of r.trades) {
          expect(t.exits.reduce((s, x) => s + x.frac, 0)).toBeCloseTo(1);
          expect(t.exitIdx).toBeGreaterThanOrEqual(t.entryIdx);
        }
      }
      expect(a.random).toEqual(b.random);
      expect(a.warnings.join(' ')).toContain('survivorship');
    }
  });
  it('trades never overlap', () => {
    const cs = parseGtOhlcv(fixture('gt-ohlcv-pumpswap-15m.json'));
    const ts = runBacktest(cs, cfg({ tfSec: 900 })).results[0].trades;
    for (let k = 1; k < ts.length; k++) expect(ts[k].signalIdx).toBeGreaterThan(ts[k - 1].exitIdx);
  });
});

it('rng is deterministic and in [0,1)', () => {
  const a = rng(7), b = rng(7);
  for (let k = 0; k < 5; k++) {
    const x = a();
    expect(x).toBe(b());
    expect(x).toBeGreaterThanOrEqual(0);
    expect(x).toBeLessThan(1);
  }
});
