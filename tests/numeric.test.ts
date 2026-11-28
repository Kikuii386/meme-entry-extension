// Numeric robustness: NaN / Infinity / division by zero / tiny prices / gaps in candles.
import { rng, runBacktest } from '../src/core/backtest';
import { MAX_GAP_RATIO, sanitizeCandles } from '../src/core/candles';
import { decide } from '../src/core/decide';
import { fmtPrice } from '../src/core/format';
import { ladderPlan } from '../src/core/plan';
import { DEFAULT_STRATEGY } from '../src/core/settings';
import { analyzeChart } from '../src/core/strategy';
import type { Candle } from '../src/core/types';
import { candlesFrom, dropSeries } from './helpers';

const allFinite = (o: unknown, path = ''): string[] => {
  if (typeof o === 'number') return Number.isFinite(o) ? [] : [path];
  if (o && typeof o === 'object') return Object.entries(o).flatMap(([k, v]) => allFinite(v, `${path}.${k}`));
  return [];
};

describe('sanitizeCandles', () => {
  const ok = (t: number, c = 1): Candle => ({ t, o: c, h: c * 1.01, l: c * 0.99, c, v: 10 });

  it('drops non-finite, ≤ 0 and negative-volume bars; repairs high/low', () => {
    const { candles, quality } = sanitizeCandles([
      ok(0), { ...ok(300), c: NaN }, { ...ok(600), o: 0 }, { ...ok(900), v: -1 }, { ...ok(1200), h: Infinity },
      { t: 1500, o: 2, h: 1, l: 3, c: 2.5, v: 1 }, // high below low
    ], 300);
    expect(quality.dropped).toBe(4);
    const fixed = candles.find((x) => x.t === 1500)!;
    expect(fixed.h).toBe(3);
    expect(fixed.l).toBe(1);
  });
  it('sorts, keeps the last of duplicate timestamps', () => {
    const { candles, quality } = sanitizeCandles([ok(600, 3), ok(0, 1), ok(300, 2), ok(300, 2.5)], 300);
    expect(candles.map((x) => x.c)).toEqual([1, 2.5, 3]);
    expect(quality.dropped).toBe(1);
  });
  it('fills missing intervals with flat zero-volume bars at the previous close', () => {
    const { candles, quality } = sanitizeCandles([ok(0, 1), ok(1200, 2)], 300);
    expect(candles.map((x) => x.t)).toEqual([0, 300, 600, 900, 1200]);
    expect(candles[1]).toEqual({ t: 300, o: 1, h: 1, l: 1, c: 1, v: 0 });
    expect(quality.filled).toBe(3);
    expect(quality.gapRatio).toBeCloseTo(3 / 5);
  });
  it('caps the series length (a long-dead coin cannot explode memory)', () => {
    const { candles } = sanitizeCandles([ok(0), ok(300 * 100_000)], 300);
    expect(candles.length).toBeLessThanOrEqual(2000);
  });
});

describe('analyzeChart / plan never produce NaN', () => {
  it('tiny prices (1e-12)', () => {
    const cs = dropSeries().map((x) => ({ ...x, o: x.o * 1e-12, h: x.h * 1e-12, l: x.l * 1e-12, c: x.c * 1e-12 }));
    const a = analyzeChart(cs, { nowSec: cs[cs.length - 1].t + 60 });
    expect(a.entry).toBe(true);
    expect(allFinite(a.drop)).toEqual([]);
    expect(fmtPrice(a.drop!.buyBelow)).toMatch(/^\$\d\.\d{3}e-13$/);
  });
  it('flat prices and zero volume', () => {
    const cs = candlesFrom(Array(300).fill(0.5), { vol: 0, step: 900 }).map((x) => ({ ...x, h: 0.5, l: 0.5 }));
    const a = analyzeChart(cs, { nowSec: cs[cs.length - 1].t + 60 });
    expect(allFinite(a.drop)).toEqual([]);
    expect(a.entry).toBe(false);
  });
  it('ladderPlan guards: NaN ATR / zone fall back; a bad entry is refused', () => {
    expect(allFinite(ladderPlan(1, NaN, NaN, 300, 0.015, DEFAULT_STRATEGY))).toEqual([]);
    expect(allFinite(ladderPlan(1, -5, Infinity, 0, 0.015, DEFAULT_STRATEGY))).toEqual([]);
    expect(() => ladderPlan(0, 1, 0.1, 300, 0.015, DEFAULT_STRATEGY)).toThrow(RangeError);
    expect(() => ladderPlan(NaN, 1, 0.1, 300, 0.015, DEFAULT_STRATEGY)).toThrow(RangeError);
  });
  it('gappy candles are filled, flagged, and keep the verdict from ✅', () => {
    const cs = dropSeries();
    const gappy = cs.filter((_, i) => i >= cs.length - 8 || i % 5 > 1); // ~40% of the history missing
    const a = analyzeChart(gappy, { nowSec: cs[cs.length - 1].t + 60 });
    expect(a.quality!.gapRatio).toBeGreaterThan(MAX_GAP_RATIO);
    expect(a.dataWarnings!.join()).toContain('ขาดช่วง');
    expect(decide([{ label: 'ok', status: 'pass', detail: '' }], a).cls).not.toBe('go');
  });
  it('garbage-only input → "insufficient", not a crash', () => {
    const bad = Array.from({ length: 50 }, (_, i) => ({ t: i * 900, o: NaN, h: NaN, l: NaN, c: NaN, v: NaN }));
    expect(analyzeChart(bad)).toMatchObject({ insufficient: true, bars: 0 });
  });
});

describe('fuzz: corrupted candles never throw and never yield NaN', () => {
  it('200 random series (seeded)', () => {
    const r = rng(2024);
    let planned = 0;
    for (let k = 0; k < 200; k++) {
      let p = 10 ** (-12 + r() * 14);
      const cs: Candle[] = [];
      for (let i = 0; i < 320 + Math.floor(r() * 300); i++) {
        if (r() < 0.15) continue; // gap
        p *= 1 + (r() - 0.5) * 0.2;
        const c: Candle = { t: i * 300, o: p, h: p * (1 + r() * 0.05), l: p * (1 - r() * 0.05), c: p * (1 + (r() - 0.5) * 0.05), v: r() < 0.1 ? 0 : r() * 1000 };
        const roll = r();
        if (roll < 0.02) c.c = NaN;
        else if (roll < 0.03) c.o = 0;
        else if (roll < 0.04) c.v = -5;
        else if (roll < 0.05) c.h = c.l / 2;
        else if (roll < 0.06) c.t = cs.length ? cs[cs.length - 1].t : 0; // duplicate time
        cs.push(c);
      }
      const a = analyzeChart(cs.map((x) => ({ ...x, t: x.t * 3 })), { nowSec: 900 * 400 });
      if (a.drop) planned++;
      expect(allFinite(a.drop)).toEqual([]);
      const bt = runBacktest(cs, { tfSec: 300, costPerLegFrac: 0.015, latencyBars: 0, strategy: DEFAULT_STRATEGY, randomRuns: 5, seed: k });
      for (const res of bt.results) expect(allFinite(res.stats)).toEqual([]);
    }
    expect(planned).toBeGreaterThan(190); // the fuzz really exercises the plan, not just "insufficient"
  });
});

describe('fmtPrice', () => {
  it('never prints a rounded-to-zero or NaN price', () => {
    expect(fmtPrice(1.234e-12)).toBe('$1.234e-12');
    expect(fmtPrice(2.5e-9)).toMatch(/^\$0\.00000000250/);
    expect(fmtPrice(NaN)).toBe('–');
    expect(fmtPrice(-1)).toBe('–');
    expect(fmtPrice(Infinity)).toBe('–');
    expect(fmtPrice(3e12)).toBe('$3.000e+12');
  });
});
