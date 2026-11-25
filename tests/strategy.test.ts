import { parseGtOhlcv } from '../src/core/candles';
import { decide } from '../src/core/decide';
import { ladderPlan } from '../src/core/plan';
import { DEFAULT_STRATEGY, normalizeSettings } from '../src/core/settings';
import { analyzeChart, computeIndicators, evaluateBar, marketFlags } from '../src/core/strategy';
import type { CheckItem, DexPair } from '../src/core/types';
import { candlesFrom, fixture, pullbackSeries } from './helpers';

const opt = (nowSec: number) => ({ nowSec, costPerLegFrac: 0.015 });

describe('evaluateBar / analyzeChart', () => {
  it('detects the canonical pullback setup on the last closed bar', () => {
    const cs = pullbackSeries();
    const now = cs[cs.length - 1].t + 60;
    const a = analyzeChart(cs, '5m', opt(now));
    expect(a.signal!.conditions).toEqual({ trend: true, touch: true, lowVolPullback: true, green: true });
    expect(a.signal!.waits).toEqual([]);
    expect(a.setup).not.toBeNull();
    expect(a.barTime).toBe(cs[cs.length - 2].t);
    expect(a.plan!.sl).toBeLessThan(a.signal!.zoneLow);
  });

  it('needs 30 bars', () => {
    const a = analyzeChart(candlesFrom(Array(29).fill(1)), '5m', opt(0));
    expect(a.insufficient).toBe(true);
  });

  it('marks stale data (last bar older than max(4×TF, 30 min))', () => {
    const cs = pullbackSeries();
    const last = cs[cs.length - 1].t;
    expect(analyzeChart(cs, '5m', opt(last + 1700)).stale).toBe(false);
    expect(analyzeChart(cs, '5m', opt(last + 1900)).stale).toBe(true);
    expect(analyzeChart(cs, '1h', opt(last + 3 * 3600)).stale).toBe(false);
  });

  it('flags RSI > 80 and over-extension in a straight-up run', () => {
    const closes = Array.from({ length: 40 }, (_, i) => 1.04 ** i);
    const ind = computeIndicators(candlesFrom(closes));
    const s = evaluateBar(ind, 38);
    expect(s.waits.some((w) => w.startsWith('RSI'))).toBe(true);
    expect(s.waits.some((w) => w.includes('แท่งเขียว'))).toBe(true);
    expect(s.waits.some((w) => w.includes('EMA20'))).toBe(true);
    expect(s.entry).toBe(false);
  });

  it('flags a downtrend below EMA20 and VWAP', () => {
    const closes = Array.from({ length: 40 }, (_, i) => 0.98 ** i);
    const s = evaluateBar(computeIndicators(candlesFrom(closes)), 38);
    expect(s.waits).toContain('ราคาอยู่ใต้ EMA20 และ VWAP — ขาลง');
    expect(s.conditions.trend).toBe(false);
  });

  it('flags long upper wicks on 2 of 3 bars', () => {
    const cs = pullbackSeries();
    const i = cs.length - 2;
    for (const j of [i, i - 1]) cs[j].h = Math.max(cs[j].o, cs[j].c) * 1.1;
    const s = evaluateBar(computeIndicators(cs), i);
    expect(s.waits).toContain('ไส้บนยาวหลายแท่ง — มีแรงขายรออยู่');
  });

  it('runs on real GeckoTerminal data without NaN', () => {
    for (const [f, tf] of [['gt-ohlcv-bonk-1h.json', '1h'], ['gt-ohlcv-pumpswap-15m.json', '15m']] as const) {
      const cs = parseGtOhlcv(fixture(f));
      const a = analyzeChart(cs, tf, opt(cs[cs.length - 1].t + 60));
      expect(a.insufficient).toBeUndefined();
      expect(Number.isFinite(a.info!.e20!)).toBe(true);
      expect(Number.isFinite(a.plan!.sl)).toBe(true);
      expect(a.plan!.sl).toBeLessThan(a.plan!.entry);
    }
  });
});

describe('marketFlags', () => {
  it('flags +500% 24h and heavy selling', () => {
    const p = { priceChange: { h24: 650 }, txns: { h1: { buys: 10, sells: 20 } } } as unknown as DexPair;
    expect(marketFlags(p)).toHaveLength(2);
    expect(marketFlags({ txns: { h1: { buys: 5, sells: 10 } } } as unknown as DexPair)).toHaveLength(0); // < 20 txns
  });
});

describe('ladderPlan', () => {
  it('computes SL, cost-adjusted targets T1…T8, breakeven, moonbag and time stop', () => {
    const p = ladderPlan(1, 0.95, 0.02, 300, 0.015, DEFAULT_STRATEGY);
    expect(p.sl).toBeCloseTo(Math.min(0.95 * 0.99, 1 - 0.03)); // 0.9405
    expect(p.riskFrac).toBeCloseTo(0.0595);
    expect(p.roundTrip).toBeCloseTo(0.03);
    expect(p.netRiskFrac).toBeCloseTo(0.0895);
    expect(p.targets).toHaveLength(8);
    expect(p.targets[0].gainFrac).toBeCloseTo(0.03 + 1.5 * 0.0895);
    expect(p.targets[7].gainFrac).toBeCloseTo(0.03 + 25 * 0.0895);
    expect(p.targets.every((t, i) => i === 0 || t.price > p.targets[i - 1].price)).toBe(true);
    expect(p.breakeven).toBeCloseTo(1.03);
    expect(p.moonbagFrac).toBe(0.1);
    expect(p.timeStopBars).toBe(288);
    expect(p.slTooFar).toBe(false);
  });
  it('time stop is counted in bars of the timeframe', () => {
    expect(ladderPlan(1, 0.8, 0.05, 3600, 0.015, DEFAULT_STRATEGY).timeStopBars).toBe(24);
  });
  it('flags a far SL without moving it', () => {
    const p = ladderPlan(1, 0.5, 0.05, 300, 0.015, DEFAULT_STRATEGY);
    expect(p.sl).toBeCloseTo(0.495);
    expect(p.slTooFar).toBe(true);
    expect(p.maxSlFrac).toBe(0.3);
  });
  it('never returns an SL at or above entry', () => {
    const p = ladderPlan(1, 2, 0, 300, 0.015, DEFAULT_STRATEGY);
    expect(p.sl).toBeLessThan(1);
  });
});

describe('decide', () => {
  const pass: CheckItem[] = [{ label: 'a', status: 'pass', detail: '' }];
  const cs = pullbackSeries();
  const chart = analyzeChart(cs, '5m', opt(cs[cs.length - 1].t + 60));

  it('❌ overrides everything', () => {
    expect(decide([{ label: 'x', status: 'fail', detail: '' }], chart, 48, []).cls).toBe('no');
  });
  it('⏳ for pools under 2h even with a setup', () => {
    expect(decide(pass, chart, 1.5, []).cls).toBe('wait');
  });
  it('✅ with a clean setup, 🟡 with warnings', () => {
    expect(decide(pass, chart, 48, []).cls).toBe('go');
    expect(decide([...pass, { label: 'LP', status: 'unknown', detail: '' }], chart, 48, []).cls).toBe('caution');
  });
  it('⏳ when a market flag fires', () => {
    expect(decide(pass, chart, 48, ['flag']).cls).toBe('wait');
  });
  it('⏳ with no chart / stale chart', () => {
    expect(decide(pass, null, 48, []).cls).toBe('wait');
    expect(decide(pass, { ...chart, stale: true }, 48, []).title).toContain('ไม่มีการเทรด');
  });
});

describe('normalizeSettings', () => {
  it('fills defaults and clamps junk', () => {
    const s = normalizeSettings({ positionUsd: -5, costPerLegPct: -1, tf: 'weird', scanIntervalMin: 3, strategy: { trailAtrMult: '2' } });
    expect('positionUsd' in s).toBe(false); // dropped from old stored settings
    expect(s.costPerLegPct).toBe(0);
    expect(s.tf).toBe('auto');
    expect(s.scanIntervalMin).toBe(2);
    expect(s.strategy.trailAtrMult).toBe(2);
    expect(s.strategy.ladder).toEqual(DEFAULT_STRATEGY.ladder);
  });
});
