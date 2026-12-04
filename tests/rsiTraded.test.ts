// @vitest-environment happy-dom
// v0.8.0 (owner, 4 Dec): RSI like the chart. RSI(14) for the sale rule is computed on the bars with trades only
// (v > 0) — the bars the TradingView chart shows — and mapped back to their bar times; a filled bar (v = 0) carries
// the RSI of the last traded bar before it and is never a sale bar. Warm-up = 14 traded bars. One helper
// (rsiTraded) for every path that reads RSI: live exits, backtest, chart marks, card, Telegram.
// Evidence: research/rsi-compare-result.txt (116 pools, 254 trades) — filled bars pushed RSI over 80 on 707 bars
// where the chart's RSI did not; same median, average −1.6% vs −1.7%, 240 / 254 trades identical.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { computeArrows, heldMarks } from '../src/content/arrows';
import { BT_MAX_BARS, netReturn, runBacktest, stats, type Trade } from '../src/core/backtest';
import { sanitizeCandles } from '../src/core/candles';
import { exitEvents, exitStatus, isSellBar, rsiSellBars, simulateExits } from '../src/core/exits';
import { rsiArr, rsiTraded } from '../src/core/indicators';
import { ENTRY } from '../src/core/settings';
import { analyzeChart, daySignals } from '../src/core/strategy';
import type { Candle } from '../src/core/types';
import { BKK_T0, swingSeries } from './helpers';
import { loadFx } from './replay';

const B = 900;
const GAP = 12;

/**
 * 131 traded bars (+2 / −0.7 alternating from 100, last close 184.5), 12 slots without trades, then a +3 bar
 * (closes 187.5) and a forming bar. GeckoTerminal and the chart leave the 12 slots out; the extension fills them
 * (v = 0) before RSI. The chart's RSI on the +3 bar: 76.68 (shown as 77). RSI on the filled series: 80.77.
 */
function gapThenMove(): { raw: Candle[]; jump: number } {
  const closes = [100];
  for (let i = 0; i < 130; i++) closes.push(closes[closes.length - 1] + (i % 2 ? -0.7 : 2));
  const raw: Candle[] = closes.map((c, i) => ({ t: BKK_T0 + i * B, o: i ? closes[i - 1] : c, h: c + 0.1, l: Math.min(c, i ? closes[i - 1] : c) - 0.1, c, v: 50 }));
  const last = raw[raw.length - 1];
  const jump = last.t + (GAP + 1) * B;
  raw.push({ t: jump, o: last.c, h: last.c + 3.1, l: last.c, c: last.c + 3, v: 50 });
  raw.push({ t: jump + B, o: last.c + 3, h: last.c + 3.1, l: last.c + 2.9, c: last.c + 3, v: 50 });
  return { raw, jump };
}

describe('rsiTraded: RSI on the bars with trades only', () => {
  it('a gap of empty bars then a move → equal to RSI on the traded bars alone, at their bar times', () => {
    const { raw, jump } = gapThenMove();
    const cs = sanitizeCandles(raw, B).candles;
    expect(cs.filter((x) => x.v === 0)).toHaveLength(GAP);
    const r = rsiTraded(cs);
    const alone = rsiArr(raw.map((x) => x.c), 14);
    raw.forEach((x, k) => expect(r[cs.findIndex((y) => y.t === x.t)]).toBe(alone[k]));
    const j = cs.findIndex((x) => x.t === jump);
    expect(r[j]!.toFixed(2)).toBe('76.68');
    expect(rsiArr(cs.map((x) => x.c), 14)[j]!.toFixed(2)).toBe('80.77'); // the old way: over 80
  });

  it('a filled bar carries the RSI of the last traded bar before it', () => {
    const { raw } = gapThenMove();
    const cs = sanitizeCandles(raw, B).candles;
    const r = rsiTraded(cs);
    const first = cs.findIndex((x) => x.v === 0);
    for (let i = first; i < first + GAP; i++) expect(r[i]).toBe(r[first - 1]);
  });

  it('warm-up = 14 traded bars: the 15th traded bar has the first RSI, filled bars before it count for nothing', () => {
    const cs: Candle[] = [];
    let t = BKK_T0;
    for (let k = 0; k < 20; k++) {
      cs.push({ t, o: 1, h: 1, l: 1, c: 1 + k * 0.01, v: 5 });
      t += B;
      if (k % 3 === 0) { cs.push({ t, o: 1, h: 1, l: 1, c: 1 + k * 0.01, v: 0 }); t += B; } // a filled bar
    }
    const r = rsiTraded(cs);
    const traded = cs.map((x, i) => (x.v > 0 ? i : -1)).filter((i) => i >= 0);
    for (let k = 0; k < 14; k++) expect(r[traded[k]]).toBeNull();
    expect(r[traded[14]]).toBe(100);
  });

  it('no traded bars → no RSI; empty input → empty', () => {
    expect(rsiTraded([])).toEqual([]);
    expect(rsiTraded(Array.from({ length: 30 }, (_, i) => ({ c: 1 + i, v: 0 })))).toEqual(Array(30).fill(null));
  });
});

describe('a bar the chart shows at RSI 77 is not a sale bar', () => {
  const { raw, jump } = gapThenMove();
  const cs = sanitizeCandles(raw, B).candles;
  const j = cs.findIndex((x) => x.t === jump);
  const rsi = rsiTraded(cs);
  const held = { entry: 100, entryT: BKK_T0 + 60, soldT: [] as number[], soldPx: [] as number[] };

  it('live: exitStatus and exitEvents (card, Telegram) — no Sell 10% on that bar', () => {
    expect(isSellBar(cs[j], rsi[j], 100)).toBe(false);
    const st = exitStatus(cs, rsi, held, 0.5);
    expect(st.pending?.t === jump).toBe(false);
    expect(exitEvents(cs, rsi, held, 0.5).some((e) => e.t === jump)).toBe(false);
  });
  it('the card\'s "now" reads the chart\'s RSI', () => {
    const live = cs.slice(0, j + 2); // the jump bar is the last closed bar
    expect(exitStatus(live, rsiTraded(live), held, 0.5).rsiNow!.toFixed(0)).toBe('77');
  });
  it('backtest: no sale fill after that bar', () => {
    const bars = { o: cs.map((x) => x.o), c: cs.map((x) => x.c), v: cs.map((x) => x.v) };
    const sim = simulateExits(bars, rsi, j - GAP - 5, bars.o[j - GAP - 5], 0.5, cs.length - 2);
    expect(sim.legs.some((l) => l.reason === 'sell' && l.idx === j + 1)).toBe(false);
  });
  it('chart marks: no muted RSI mark and no held rule-sale mark at that bar', () => {
    expect(String(jump) in computeArrows(raw).s).toBe(false);
    expect(String(jump) in heldMarks(raw, held, 0.5).sales).toBe(false);
  });
});

describe('filled bars are never sale bars', () => {
  it('a pool with many empty slots: no sale bar, mark or fill on a bar without trades', () => {
    // swing series with every 3rd bar missing (no trades) and a 20-bar hole
    const raw = swingSeries(1600).filter((_, i) => i % 3 !== 1 && !(i > 900 && i < 920));
    const cs = sanitizeCandles(raw, B).candles;
    const rsi = rsiTraded(cs);
    const v = cs.map((x) => x.v);
    expect(v.filter((x) => x === 0).length).toBeGreaterThan(400);
    const bars = rsiSellBars(rsi, cs.length - 2, 0, v);
    expect(bars.length).toBeGreaterThan(5);
    for (const i of bars) expect(v[i]).toBeGreaterThan(0);
    for (const t of Object.keys(computeArrows(raw).s)) expect(cs.find((x) => x.t === Number(t))!.v).toBeGreaterThan(0);
    const held = { entry: 0.5, entryT: cs[200].t + 60, soldT: [] as number[], soldPx: [] as number[] };
    for (const e of exitEvents(cs, rsi, held, 0.5)) if (e.kind === 'sell1') expect(cs.find((x) => x.t === e.t)!.v).toBeGreaterThan(0);
  });
});

describe('one RSI path', () => {
  it('no file in src/ but indicators.ts calls rsiArr', () => {
    const files: string[] = [];
    const walk = (d: string) => { for (const f of readdirSync(d)) { const p = join(d, f); if (statSync(p).isDirectory()) walk(p); else if (p.endsWith('.ts')) files.push(p); } };
    walk(join(__dirname, '../src'));
    const users = files.filter((f) => !f.endsWith(join('core', 'indicators.ts')) && /\brsiArr\b/.test(readFileSync(f, 'utf8')));
    expect(users).toEqual([]);
  });
  it('the chart card\'s Sell 10% "now" (analyzeChart) = rsiTraded at the last closed bar', () => {
    const raw = swingSeries(1600).filter((_, i) => i % 3 !== 1);
    const a = analyzeChart(raw, { nowSec: raw[raw.length - 1].t + 60 });
    const cs = sanitizeCandles(raw, B).candles;
    expect(a.rsi).toBe(rsiTraded(cs)[cs.length - 2]);
  });
});

describe('the research result is reproducible (research/rsi-compare.ts, method B)', () => {
  // rsi-compare.ts method B on the six 30-day fixtures: RSI on the traded closes alone, null on filled bars;
  // sanitizeCandles → daySignals (thin 25%) → fill at the next open → simulateExits, cost 0.5%, stop −50%
  const ALL = ['fiona', 'index', 'ai', 'job', 'wif', 'toshi'] as const;
  const COST = 0.005;
  function methodB(raw: Candle[]): Trade[] {
    const cs = sanitizeCandles(raw, B, BT_MAX_BARS).candles;
    const c = cs.map((x) => x.c), v = cs.map((x) => x.v);
    const traded = cs.map((x, i) => (x.v > 0 ? i : -1)).filter((i) => i >= 0);
    const sub = rsiArr(traded.map((i) => c[i]), 14);
    const rsiB: (number | null)[] = cs.map(() => null);
    traded.forEach((i, k) => { rsiB[i] = sub[k]; });
    const bars = { o: cs.map((x) => x.o), c, v };
    const lastClosed = cs.length - 2;
    return daySignals(cs.map((x) => x.t), c, lastClosed, ENTRY, v).filter((i) => i + 1 <= lastClosed).map((i) => {
      const e = i + 1;
      const sim = simulateExits(bars, rsiB, e, bars.o[e], 0.5, lastClosed);
      return { signalIdx: i, entryIdx: e, exitIdx: sim.exitIdx, entryT: cs[e].t, exitT: cs[sim.exitIdx].t, entryPx: bars.o[e], sl: bars.o[e] / 2, ret: netReturn(bars.o[e], sim.legs, COST), exits: sim.legs, open: sim.open };
    });
  }
  it('runBacktest (rsiTraded) gives exactly the method-B trades on every fixture', () => {
    const all: Trade[] = [];
    for (const n of ALL) {
      const raw = loadFx(n).raw;
      const b = methodB(raw);
      const bt = runBacktest(raw, { tfSec: B, costPerLegFrac: COST, latencyBars: 0, stopFrac: 0.5, randomRuns: 1 }).results[0].trades;
      expect(bt.map((t) => [t.entryIdx, t.exits, t.ret])).toEqual(b.map((t) => [t.entryIdx, t.exits, t.ret]));
      all.push(...b);
    }
    const s = stats(all);
    // the fixture numbers printed by rsi-compare.ts (CANDLES=fixtures): B win 53%, median +1.3%, avg +1.4%
    expect([s.trades, (s.winRate * 100).toFixed(0), s.medianPct.toFixed(1), s.avgPct.toFixed(1)]).toEqual([32, '53', '1.3', '1.4']);
  });
});
