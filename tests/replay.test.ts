// Audit (after v0.4.6): real 30-day GeckoTerminal fixtures replayed bar by bar the way the live code sees them,
// compared with runBacktest on the same bars, and the Dexscreener-chart path compared with the GT path.
// Fixtures: tests/fixtures/gt30d-*.json (raw 15m OHLCV with its gaps + the Dexscreener pair, 1 Dec 2026).
import { runBacktest } from '../src/core/backtest';
import { chartCandles } from '../src/background/backtest';
import { chart15m, computeArrows } from '../src/content/arrows';
import { sanitizeCandles } from '../src/core/candles';
import { candlesFromChart } from '../src/core/chartData';
import { rsiSellBars } from '../src/core/exits';
import { rsiArr } from '../src/core/indicators';
import { analyzeChart, daySignals } from '../src/core/strategy';
import type { DexPair } from '../src/core/types';
import { B, backtestLog, CFG, liveEntries, liveTrade, loadFx } from './replay';

const ALL = ['fiona', 'index', 'ai', 'job', 'wif', 'toshi'] as const;
const fxs = Object.fromEntries(ALL.map((n) => [n, loadFx(n)]));

describe('fixtures: what each pool is', () => {
  it('crash, thin, downtrend and three busy pools, 15m, oldest first after parsing', () => {
    for (const n of ALL) {
      const raw = fxs[n].raw;
      expect(raw.length).toBeGreaterThan(400);
      expect(raw.every((x, i) => i === 0 || x.t > raw[i - 1].t)).toBe(true);
      expect(raw.every((x) => x.t % B === 0)).toBe(true);
    }
    const now = (n: string) => { const r = fxs[n].raw; return analyzeChart(r.slice(-1000), { nowSec: r[r.length - 1].t + 60 }); };
    expect(now('index').thin).toBe(true); // > 25% of the last 288 bars without trades
    expect(now('toshi').thin).toBe(true);
    expect(now('job').thin).toBe(false);
  });
});

describe('replay: live entry alerts = backtest signal bars', () => {
  it.each(ALL)('%s: the same day signals', (n) => {
    const raw = fxs[n].raw;
    const bt = backtestLog(raw);
    const from = bt.bars[0].t + 300 * B;
    const live = liveEntries(raw, from, raw[raw.length - 1].t).map((x) => x.t);
    expect(live).toEqual(bt.trades.map((t) => t.signalT).filter((t) => t >= from));
  });
});

describe('replay: live exits = backtest exits (presses at the backtest fill prices)', () => {
  it.each(['fiona', 'job', 'wif', 'ai'] as const)('%s: same sale / Floor / Stop bars and the same floor', (n) => {
    const raw = fxs[n].raw;
    const bt = backtestLog(raw);
    const cs = bt.bars;
    const lastClosed = cs[cs.length - 2].t;
    for (const tr of bt.trades) {
      const fill = (t: number) => { const i = cs.findIndex((x) => x.t === t); return cs[i + 1]?.o ?? cs[i].c; };
      const live = liveTrade(raw, tr.entryT, tr.entryPx, fill, 100000);
      // a rule decided on the very last closed bar has no next open in the data: the backtest values it at the end
      const liveExits = live.exits.filter((e) => e.t < lastClosed);
      expect(liveExits).toEqual(tr.exits);
      expect(live.floor).toBe(tr.floor);
    }
  });
});

describe('replay through the live window (the newest 1000 raw bars) — no sales out of the RSI warm-up', () => {
  it.each(['fiona', 'job', 'wif'] as const)('%s: the same exits as the backtest, none seen days late', (n) => {
    const raw = fxs[n].raw;
    const bt = backtestLog(raw);
    const cs = bt.bars;
    const lastClosed = cs[cs.length - 2].t;
    for (const tr of bt.trades) {
      const fill = (t: number) => { const i = cs.findIndex((x) => x.t === t); return cs[i + 1]?.o ?? cs[i].c; };
      const live = liveTrade(raw, tr.entryT, tr.entryPx, fill, 1000);
      expect(live.exits.filter((e) => e.t < lastClosed)).toEqual(tr.exits);
      expect(live.late.filter((e) => e.seenAt! - e.t > 86400)).toEqual([]); // WIF 15 Nov: two sales appeared 12 days later
    }
  });
});

describe('replay: nothing is seen late when no one trades after a bar closes (gappy pools)', () => {
  it.each(ALL)('%s: entry alerts and exits come in the scan right after the bar closes', (n) => {
    const raw = fxs[n].raw;
    const bt = backtestLog(raw);
    const from = bt.bars[0].t + 300 * B;
    // AI before the fix: 3 entry alerts 31–91 min late, a sale 31 min late
    expect(liveEntries(raw, from, raw[raw.length - 1].t).filter((x) => x.seenAt - x.t > 2 * B)).toEqual([]);
    const cs = bt.bars;
    for (const tr of bt.trades) {
      const fill = (t: number) => { const i = cs.findIndex((x) => x.t === t); return cs[i + 1]?.o ?? cs[i].c; };
      expect(liveTrade(raw, tr.entryT, tr.entryPx, fill, 1000).late).toEqual([]);
    }
  });
});

describe('chart path (sanitised) = GeckoTerminal path on the same bars', () => {
  it.each(ALL)('%s: card verdict, arrows and backtest agree', (n) => {
    const { raw, pair } = fxs[n];
    const p = pair as unknown as DexPair;
    const supply = Number(p.marketCap) / Number(p.priceUsd);
    const mc = raw.map((x) => [x.t, x.o * supply, x.h * supply, x.l * supply, x.c * supply, x.v]); // Dexscreener's default: market cap
    const now = raw[raw.length - 1].t + 60;
    const gt = analyzeChart(raw.slice(-1000), { nowSec: now });
    const fc = candlesFromChart({ resolution: '15', bars: mc.slice(-1000), at: now * 1000 }, p, '15m');
    expect('candles' in fc).toBe(true);
    if (!('candles' in fc)) return;
    const ch = analyzeChart(fc.candles, { nowSec: now });
    expect([ch.entry, ch.thin, ch.todaySignal?.t]).toEqual([gt.entry, gt.thin, gt.todaySignal?.t]);
    // arrows from the chart's own bars vs the GT signals on the same window
    const s = sanitizeCandles(raw.slice(-1000), B).candles;
    const sig = daySignals(s.map((x) => x.t), s.map((x) => x.c), s.length - 2, undefined, s.map((x) => x.v)).map((i) => String(s[i].t));
    const sells = rsiSellBars(rsiArr(s.map((x) => x.c), 14), s.length - 2, 100, s.map((x) => x.v)).map((i) => String(s[i].t));
    const arrows = computeArrows(chart15m('15', mc.slice(-1000)) ?? []);
    expect(Object.keys(arrows.e)).toEqual(sig);
    expect(Object.keys(arrows.s)).toEqual(sells);
    // backtest on the chart's 30 days (when they cover ≥ 20 days)
    const h = chartCandles({ ok: true, resolution: '15', bars: mc, firstT: raw[0].t, lastT: raw[raw.length - 1].t, at: now * 1000 }, p, now);
    if ('miss' in h) {
      expect(h.miss).toBe('short'); // FIONA: 11 days of history → GeckoTerminal fallback
      return;
    }
    const a = runBacktest(raw, CFG).results[0], b = runBacktest(h.candles, { ...CFG, source: 'chart' }).results[0];
    expect(b.trades.map((t) => t.signalIdx)).toEqual(a.trades.map((t) => t.signalIdx));
    b.trades.forEach((t, i) => expect(t.ret).toBeCloseTo(a.trades[i].ret, 9)); // × supply ÷ supply: float noise only
  });
});
