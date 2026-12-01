import { dayBars, DROP_BEST, netReturn, rng, runBacktest, stats, type BtConfig, type Trade } from '../src/core/backtest';
import { bkkDay, bkkDayStart } from '../src/core/strategy';
import { summaryRows } from '../src/shared/backtestView';
import { parseGtOhlcv } from '../src/core/candles';
import { bar, fixture, lastClose, scenario, swingSeries } from './helpers';

const cfg = (over: Partial<BtConfig> = {}): BtConfig => ({
  tfSec: 900, costPerLegFrac: 0.015, latencyBars: 0, stopFrac: 0.5, randomRuns: 50, seed: 1, ...over,
});


describe('cost math', () => {
  it('round trip at the same price loses ~2 legs of cost', () => {
    expect(netReturn(1, [{ px: 1, frac: 1 }], 0.015)).toBeCloseTo(0.985 / 1.015 - 1);
  });
  it('uses only the fixed cost per leg and says size slippage is not included', () => {
    const r = runBacktest(swingSeries(), cfg({ costPerLegFrac: 0.02 }));
    expect(r.legCostPct).toBeCloseTo(2);
    expect(r.warnings.join(' ')).toContain('ยังไม่รวม slippage ตามขนาดไม้');
  });
});

describe('execution on a scripted Drop signal', () => {
  const E = lastClose() * 1.001;

  it('fills entry at the next open; a close below the stop sells at the NEXT open, gap included (v0.4.6)', () => {
    const cs = scenario([bar(E, E * 1.01, E * 0.99, E), bar(E * 0.4, E * 0.42, E * 0.35, E * 0.4), bar(E * 0.38, E * 0.39, E * 0.3, E * 0.35)]);
    const t = runBacktest(cs, cfg()).results[0].trades[0];
    expect(t.entryPx).toBe(E);
    expect(t.exits[0]).toMatchObject({ idx: t.entryIdx + 2, px: E * 0.38, reason: 'stop' });
    expect(t.exits.reduce((a, x) => a + x.frac, 0)).toBeCloseTo(1);
  });

  it('a wick below the stop that closes above is not a stop; a close at the stop is (filled at the next open)', () => {
    const wick = scenario([bar(E, E * 1.01, E * 0.99, E), bar(E, E, E * 0.45, E * 0.9), bar(E * 0.9, E * 0.9, E * 0.88, E * 0.9)]);
    expect(runBacktest(wick, cfg()).results[0].trades[0].exits[0].reason).toBe('eod');
    const close = scenario([bar(E, E * 1.01, E * 0.99, E), bar(E, E, E * 0.45, E * 0.5), bar(E * 0.52, E * 0.55, E * 0.5, E * 0.52)]);
    const t = runBacktest(close, cfg()).results[0].trades[0];
    expect(t.exits[0]).toMatchObject({ reason: 'stop', px: E * 0.52 });
    expect(t.sl).toBeCloseTo(E * 0.5);
  });

  it('a strong run sells parts on RSI > 80 closes and keeps the moonbag to the end', () => {
    const up = Array.from({ length: 30 }, (_, k) => { const p = E * 1.06 ** (k + 1); return bar(p / 1.06, p * 1.01, p / 1.07, p); });
    const t = runBacktest(scenario([bar(E, E * 1.01, E * 0.99, E), ...up]), cfg()).results[0].trades[0];
    expect(t.exits.filter((x) => x.reason === 'sell').length).toBeGreaterThan(0);
    expect(t.exits.at(-1)).toMatchObject({ reason: 'moonbag' });
    expect(t.ret).toBeGreaterThan(0);
  });

  it('respects latency bars', () => {
    const cs = scenario([bar(E, E, E, E), bar(E * 1.02, E * 1.02, E * 1.02, E * 1.02), bar(E, E, E, E)]);
    const t = runBacktest(cs, cfg({ latencyBars: 1 })).results[0].trades[0];
    expect(t.entryIdx - t.signalIdx).toBe(2);
    expect(t.entryPx).toBeCloseTo(E * 1.02);
  });
});

describe('stats', () => {
  const tr = (ret: number) => ({ ret }) as Trade;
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

describe('runBacktest', () => {
  it('produces finite stats and a deterministic random baseline', () => {
    for (const cs of [parseGtOhlcv(fixture('gt-ohlcv-pumpswap-15m.json')), swingSeries()]) {
      const a = runBacktest(cs, cfg());
      const b = runBacktest(cs, cfg());
      expect(a.results).toHaveLength(1);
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
  it('one trade per Bangkok day, each independent of the others', () => {
    const ts = runBacktest(swingSeries(), cfg()).results[0].trades;
    expect(ts.length).toBeGreaterThan(1);
    const days = ts.map((t) => Math.floor((t.entryT - 900 + 25200) / 86400));
    expect(new Set(days).size).toBe(ts.length);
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

describe('v0.3 summary and baseline (spec §9)', () => {
  const tr = (ret: number) => ({ ret }) as Trade;
  it('mean without the 5 best trades; null with 5 or fewer', () => {
    const s = stats([0.5, 0.4, 0.3, 0.2, 0.1, -0.1, -0.2].map(tr));
    expect(s.avgEx5Pct).toBeCloseTo(-15, 9); // only −10% and −20% are left
    expect(stats([0.1, 0.2, 0.3, 0.4, 0.5].map(tr)).avgEx5Pct).toBeNull();
    expect(DROP_BEST).toBe(5);
  });
  it('baseline: one random bar on every day that could have had a signal, same exits, reproducible', () => {
    const cs = swingSeries();
    const t = cs.map((x) => x.t);
    const days = dayBars(t, cs.length - 2);
    for (const [a, b] of days) {
      expect(t[a]).toBe(bkkDayStart(bkkDay(t[a]))); // starts at 00:00 Bangkok
      expect(bkkDay(t[b])).toBe(bkkDay(t[a]));
      expect(a).toBeGreaterThanOrEqual(288);
    }
    const r1 = runBacktest(cs, cfg({ randomRuns: 30 }));
    const r2 = runBacktest(cs, cfg({ randomRuns: 30 }));
    expect(r1.random).toEqual(r2.random);
    expect(r1.random!.runs).toBe(30);
  });
  it('the popup summary has the spec rows, in order', () => {
    const r = runBacktest(swingSeries(), cfg({ randomRuns: 20 }));
    expect(r.results[0].stats.trades).toBeLessThan(20);
    expect(summaryRows(r).map((x) => x[0])).toEqual(['Trades', 'Average', 'Median', 'Winners', 'Profit / loss', 'Baseline', 'Baseline beats it']); // < 20 trades: no "Without best 5"
    expect(summaryRows(r)[0][2]).toBe('wait'); // fewer than 30 trades
    const at = (n: number) => summaryRows({ ...r, results: [{ ...r.results[0], stats: { ...r.results[0].stats, trades: n, avgEx5Pct: 1.5 } }] }).map((x) => x[0]);
    expect(at(19)).not.toContain('Without best 5');
    expect(at(20)).toContain('Without best 5');
  });
});

