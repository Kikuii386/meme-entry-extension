import { parseGtOhlcv } from '../src/core/candles';
import { decide } from '../src/core/decide';
import { ladderPlan } from '../src/core/plan';
import { DEFAULT_STRATEGY, ENTRY, normalizeSettings } from '../src/core/settings';
import { analyzeChart, bkkClock, bkkDay, bkkDayStart, daySignals, dropAt, MIN_BARS } from '../src/core/strategy';
import type { CheckItem } from '../src/core/types';
import { BKK_T0, candlesFrom, dropSeries, fixture, STEP15 } from './helpers';

const nowAfter = (cs: { t: number }[]) => ({ nowSec: cs[cs.length - 1].t + 60 });

describe('Drop 15m condition (v0.3 spec §2)', () => {
  it('parameters: 0.87 vs 288 bars back, 0.91 vs 96 bars back', () => {
    expect(ENTRY).toEqual({ drop3d: 0.87, drop24h: 0.91, bars3d: 288, bars24h: 96 });
  });
  it('needs 288 bars before the bar', () => {
    const c = Array(300).fill(1);
    expect(dropAt(c, 287)).toBeNull();
    expect(dropAt(c, 288)).not.toBeNull();
  });
  it('both conditions must hold', () => {
    const c = Array(400).fill(1);
    c[399] = 0.85; // −15% vs both
    expect(dropAt(c, 399)!.hit).toBe(true);
    const c2 = Array(400).fill(1);
    for (let i = 300; i < 400; i++) c2[i] = 0.86; // −14% vs 3 days, but 0% vs 24h
    expect(dropAt(c2, 399)!.hit).toBe(false);
    const c3 = Array(400).fill(0.9);
    for (let i = 0; i < 150; i++) c3[i] = 0.95; // −5% vs 3 days only
    c3[399] = 0.8; // −11% vs 24h, −15.8% vs 3 days → hit
    expect(dropAt(c3, 399)!.hit).toBe(true);
  });
  it('reports 3d / 24h changes and Buy below = min(c[−288] × 0.87, c[−96] × 0.91)', () => {
    const c = Array(400).fill(1);
    for (let i = 399 - 96; i < 400; i++) c[i] = 0.9;
    const d = dropAt(c, 399)!;
    expect(d.ch3d).toBeCloseTo(-0.1, 12);
    expect(d.ch24h).toBeCloseTo(0, 12);
    expect(d.buyBelow).toBeCloseTo(Math.min(0.87, 0.9 * 0.91), 12);
  });
});

describe('daySignals: one per Asia/Bangkok day', () => {
  it('Bangkok day / clock helpers (UTC+7, no DST)', () => {
    expect(bkkClock(BKK_T0)).toBe('00:00');
    expect(bkkClock(BKK_T0 + 14 * 3600 + 15 * 60)).toBe('14:15');
    expect(bkkDayStart(bkkDay(BKK_T0 + 5000))).toBe(BKK_T0);
    expect(new Date(BKK_T0 * 1000).toISOString()).toBe('2023-11-14T17:00:00.000Z'); // 00:00 in Bangkok
  });
  it('the first bar of the day that meets the condition; later bars that day do not count', () => {
    const cs = dropSeries({ n: 450 });
    for (let i = 398; i < 450; i++) cs[i] = { ...cs[i], c: 0.8, o: 0.8, l: 0.79, h: 0.81 };
    const sig = daySignals(cs.map((x) => x.t), cs.map((x) => x.c));
    expect(sig).toEqual([398]);
  });
  it('a new Bangkok day gives a new signal even if the drop never ended', () => {
    const n = 4 * 96 + 120; // into day 5
    const closes = Array.from({ length: n }, (_, i) => (i < 4 * 96 + 50 ? 1 : 0.8));
    const cs = candlesFrom(closes, { step: STEP15, t0: BKK_T0 });
    const sig = daySignals(cs.map((x) => x.t), cs.map((x) => x.c));
    // day 4 (bars 384–479): first hit at 434; day 5 starts at 480 (00:00) and still meets the condition
    expect(sig).toEqual([434, 480]);
    expect(bkkClock(cs[480].t)).toBe('00:00');
  });
  it('crossing Bangkok midnight, not UTC midnight: 23:45 and 00:00 are different days', () => {
    const n = 4 * 96 + 20;
    const closes = Array.from({ length: n }, () => 1);
    const at2345 = 4 * 96 - 1; // last bar of day 3
    for (let i = at2345; i < n; i++) closes[i] = 0.8;
    const cs = candlesFrom(closes, { step: STEP15, t0: BKK_T0 });
    expect(bkkClock(cs[at2345].t)).toBe('23:45');
    const sig = daySignals(cs.map((x) => x.t), cs.map((x) => x.c));
    expect(sig).toEqual([at2345, at2345 + 1]);
  });
  it('a day whose 00:00 bar is missing from the data (starts mid-day) does not count', () => {
    const cs = dropSeries({ n: 450, t0: BKK_T0 + 3600 }); // data starts at 01:00
    const sig = daySignals(cs.map((x) => x.t), cs.map((x) => x.c));
    expect(sig).toEqual([448]); // the drop's day has its 00:00 bar (index 380) and 288 bars before it, so it counts
    const short = dropSeries({ n: 300, t0: BKK_T0 + 3 * 3600 });
    // the only candidate day has no 288 bars before its 00:00 bar
    expect(daySignals(short.map((x) => x.t), short.map((x) => x.c))).toEqual([]);
  });
  it('lastIdx stops at the last closed bar', () => {
    const cs = dropSeries();
    expect(daySignals(cs.map((x) => x.t), cs.map((x) => x.c), cs.length - 3)).toEqual([]);
  });
});

describe('analyzeChart (15m)', () => {
  it('Entry when the last closed bar meets the condition', () => {
    const cs = dropSeries();
    const a = analyzeChart(cs, nowAfter(cs));
    expect(a.entry).toBe(true);
    expect(a.barTime).toBe(cs[cs.length - 2].t);
    expect(a.price).toBe(cs[cs.length - 1].c);
    expect(a.todaySignal).toEqual({ t: cs[cs.length - 2].t, idx: cs.length - 2 });
  });
  it('Wait without a drop; Buy below shown', () => {
    const cs = dropSeries({ drop: null });
    const a = analyzeChart(cs, nowAfter(cs));
    expect(a.entry).toBe(false);
    expect(a.todaySignal).toBeNull();
    expect(a.drop!.buyBelow).toBeGreaterThan(0);
  });
  it(`needs ${MIN_BARS} bars (3 days + the closed and the forming bar)`, () => {
    expect(MIN_BARS).toBe(290);
    const cs = dropSeries({ n: 289 });
    expect(analyzeChart(cs, nowAfter(cs)).insufficient).toBe(true);
    const ok = dropSeries({ n: 290 });
    expect(analyzeChart(ok, nowAfter(ok)).insufficient).toBeUndefined();
  });
  it('marks stale data (last bar older than 1 hour on 15m)', () => {
    const cs = dropSeries();
    const last = cs[cs.length - 1].t;
    expect(analyzeChart(cs, { nowSec: last + 3500 }).stale).toBe(false);
    expect(analyzeChart(cs, { nowSec: last + 3700 }).stale).toBe(true);
  });
  it('runs on real GeckoTerminal 15m data without NaN', () => {
    const cs = parseGtOhlcv(fixture('gt-ohlcv-pumpswap-15m.json'));
    const a = analyzeChart(cs, nowAfter(cs));
    expect(a.insufficient).toBeUndefined();
    expect(Number.isFinite(a.drop!.buyBelow)).toBe(true);
    expect(Number.isFinite(a.drop!.ch3d)).toBe(true);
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
  const cs = dropSeries();
  const chart = analyzeChart(cs, nowAfter(cs));
  const wait = analyzeChart(dropSeries({ drop: null }), nowAfter(cs));

  it('❌ overrides everything', () => {
    expect(decide([{ label: 'x', status: 'fail', detail: '' }], chart).cls).toBe('no');
  });
  it('✅ on a Drop with clean data, 🟡 with unknown data', () => {
    expect(decide(pass, chart).cls).toBe('go');
    expect(decide([...pass, { label: 'Quote', status: 'unknown', detail: '' }], chart).cls).toBe('caution');
  });
  it('⏳ without a drop, with no chart, insufficient or stale chart', () => {
    expect(decide(pass, wait).cls).toBe('wait');
    expect(decide(pass, null).cls).toBe('wait');
    expect(decide(pass, { ...chart, stale: true }).title).toContain('ไม่มีการเทรด');
    expect(decide(pass, { insufficient: true, bars: 100 }).cls).toBe('wait');
  });
});

describe('normalizeSettings', () => {
  it('fills defaults and clamps junk', () => {
    const s = normalizeSettings({ positionUsd: -5, costPerLegPct: -1, tf: '5m', scanIntervalMin: 3, strategy: { trailAtrMult: '2' } });
    expect('positionUsd' in s).toBe(false); // dropped from old stored settings
    expect(s.costPerLegPct).toBe(0);
    expect('tf' in s).toBe(false); // v0.3: always 15m, an old TF choice is dropped
    expect(s.scanIntervalMin).toBe(2);
    expect(s.strategy.trailAtrMult).toBe(2);
    expect(s.strategy.ladder).toEqual(DEFAULT_STRATEGY.ladder);
  });
});
