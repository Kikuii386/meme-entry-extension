// @vitest-environment happy-dom
// Locks the agreed rules (v0.3: docs/v0.3-spec.md §10). If one of these fails, the behaviour changed —
// update the spec together with the test, never the test alone.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { FullResult } from '../src/background/analyze';
import { ACTION_LABEL, expandedRows, PENDING, tableModel, VERDICT } from '../src/content/model';
import { TOGGLE_ROWS } from '../src/content/overlay';
import { MIN_TRADES, netReturn, runBacktest, type BtConfig } from '../src/core/backtest';
import { decide } from '../src/core/decide';
import { EXIT, exitEvents, exitStatus, floorPrice, isSellBar, liveWarmup, salesOf, simulateExits, WARN_WORD } from '../src/core/exits';
import { rsiArr, rsiTraded } from '../src/core/indicators';
import { pickPool } from '../src/core/pool';
import { safetyChecks } from '../src/core/safety';
import { DEFAULT_SETTINGS, ENTRY, normalizeSettings, STOP_PCT } from '../src/core/settings';
import { analyzeChart, bkkClock, daySignals, dropAt, THIN_TEXT } from '../src/core/strategy';
import type { CheckItem, DexPair, PoolContext } from '../src/core/types';
import { toHeld } from '../src/shared/trades';
import { settingsView } from '../src/sidepanel/pages/settings';
import { BKK_T0, candlesFrom, dropSeries, fixture, swingSeries } from './helpers';

const COST = 0.015; // 1.5% per leg
const cfg = (over: Partial<BtConfig> = {}): BtConfig => ({
  tfSec: 900, costPerLegFrac: COST, latencyBars: 0, stopFrac: 0.5, randomRuns: 50, seed: 1, ...over,
});

// ---------- exits (v0.3 spec §3; every exit at the 15m close, fills at the next open — v0.4.6) ----------

/** bars from [open, low, close] triples (all with trades unless `v` is given); RSI given per bar */
const mk = (rows: [number, number, number][], v?: number[]) => ({ o: rows.map((r) => r[0]), l: rows.map((r) => r[1]), c: rows.map((r) => r[2]), ...(v ? { v } : {}) });
const flat = (n: number, px = 1): [number, number, number][] => Array.from({ length: n }, () => [px, px * 0.99, px]);
/** closes rising 1% a bar above the entry (1.00) */
const rising = (n: number): [number, number, number][] => Array.from({ length: n }, (_, i) => [1 + i * 0.01, 0.99, 1 + i * 0.01]);
const sim = (rows: [number, number, number][], rsi: (number | null)[], stopFrac = 0.5, v?: number[]) =>
  simulateExits(mk(rows, v), rsi, 0, rows[0][0], stopFrac, rows.length - 1);
const kinds = (legs: { reason: string }[]) => legs.map((x) => x.reason);
const total = (legs: { frac: number }[]) => legs.reduce((a, x) => a + x.frac, 0);

describe('rule: exit constants', () => {
  it('RSI(14) ≥ 80 sells one part of ten: all 10 while the capital is short, 9 once it is back (the 10th is kept)', () => {
    expect(EXIT).toEqual({ sellRsi: 80, maxSells: 9, parts: 10 });
  });
  it('stop is −50% by default, settable 10–90%; nothing else about exits is a setting', () => {
    expect(STOP_PCT).toEqual({ def: 50, min: 10, max: 90 });
    expect(DEFAULT_SETTINGS.stopPct).toBe(50);
    expect(normalizeSettings({ stopPct: 5 }).stopPct).toBe(10);
    expect(normalizeSettings({ stopPct: 95 }).stopPct).toBe(90);
    expect(normalizeSettings({ stopPct: 'x' }).stopPct).toBe(50);
    const keys = Object.keys(normalizeSettings({ strategy: { ladder: [], trailAtrMult: 3 }, tf: '5m' }));
    expect(keys.sort()).toEqual(['chromeNotify', 'costPerLegPct', 'displayUnit', 'earlyEntry', 'earlyRsi', 'latencyBars', 'overlay', 'remindSell', 'scanIntervalMin', 'stopPct', 'theme']);
  });
});

describe('rule: RSI(14) for the sale rule = RSI like the chart, on the bars with trades only (owner, 4 Dec, v0.8.0)', () => {
  // 131 traded bars (+2 / −0.7 from 100, last close 184.5), 12 empty 15m slots, then a bar closing 187.5:
  // chart RSI 76.68 (shown 77) → no sale; on the filled series (before v0.8.0) the same bar read 80.77 and sold
  const closes = [100];
  for (let i = 0; i < 130; i++) closes.push(closes[closes.length - 1] + (i % 2 ? -0.7 : 2));
  const up = closes[130] + 3;
  const B = 900;
  const traded = [...closes, up, up].map((c, i) => ({ t: BKK_T0 + (i <= 130 ? i : i + 12) * B, o: c, h: c, l: c, c, v: 10 }));
  const filled: { t: number; o: number; h: number; l: number; c: number; v: number }[] = [];
  for (const x of traded) {
    const p = filled[filled.length - 1];
    if (p) for (let t = p.t + B; t < x.t; t += B) filled.push({ ...p, t, v: 0 });
    filled.push(x);
  }
  const j = 131 + 12;
  it('a gap then a move: RSI = RSI of the traded closes alone; filled bars carry the last traded RSI', () => {
    const r = rsiTraded(filled);
    expect(filled[j].c).toBe(up);
    expect(r[j]).toBe(rsiArr(traded.map((x) => x.c), 14)[131]);
    expect(r[j]!.toFixed(2)).toBe('76.68');
    expect(rsiArr(filled.map((x) => x.c), 14)[j]!.toFixed(2)).toBe('80.77');
    for (let i = j - 12; i < j; i++) expect([filled[i].v, r[i]]).toEqual([0, r[j - 13]]);
  });
  it('entry 100: the bar closing 187.5 at chart RSI 77 is not a sale (live and backtest)', () => {
    const r = rsiTraded(filled);
    expect(exitEvents(filled, r, { entry: 100, entryT: BKK_T0 + 60, soldT: [] }, 0.5).some((e) => e.t === filled[j].t)).toBe(false);
    const bars = { o: filled.map((x) => x.o), c: filled.map((x) => x.c), v: filled.map((x) => x.v) };
    expect(simulateExits(bars, r, j - 1, closes[130], 0.5, filled.length - 2).legs.some((l) => l.reason === 'sell')).toBe(false);
  });
});

describe('rule: Sell 1/10 on a closed bar with RSI ≥ 80 above entry, at most 9 (backtest)', () => {
  it('each sale bar is one sale, filled at the next open; the 10th RSI bar sells nothing (capital back: the last 10% is kept)', () => {
    // closes rising 20% a bar: nine sales bring back far more than the capital (v0.5.0: the last 10% is kept)
    const rows: [number, number, number][] = Array.from({ length: 14 }, (_, i) => [1 + i * 0.2, 0.99, 1 + i * 0.2]);
    const rsi = [null, ...Array(12).fill(85), 50];
    const t = sim(rows, rsi);
    const sells = t.legs.filter((x) => x.reason === 'sell');
    expect(sells).toHaveLength(9);
    expect(sells.map((x) => x.idx)).toEqual([2, 3, 4, 5, 6, 7, 8, 9, 10]); // RSI bar k → open of bar k + 1
    expect(sells[0].px).toBe(rows[2][0]);
    expect(sells.every((x) => Math.abs(x.frac - 0.1) < 1e-12)).toBe(true);
    expect(t.open).toBe(false);
  });
  it('RSI exactly 80 above entry sells; 79.99 does not', () => {
    const t = sim(rising(6), [null, 79.99, 80, 50, 50, 50]);
    expect(t.legs.filter((x) => x.reason === 'sell').map((x) => x.idx)).toEqual([3]);
  });
  it('RSI 85 at or below entry does not sell', () => {
    const t = sim([[1, 0.99, 1], [1, 0.9, 0.95], [0.95, 0.94, 1.0], [1.0, 0.99, 0.98], [0.98, 0.97, 0.98]], [null, 85, 85, 90, null]);
    expect(kinds(t.legs)).toEqual(['eod', 'moonbag']); // closes 0.95, 1.00 (= entry), 0.98: none above entry
  });
  it('frozen RSI on filled bars gives no sell (a bar without trades is never the signal)', () => {
    // bars 2–4 are filled (no trades): flat at the last close, RSI stays where it was
    const rows: [number, number, number][] = [[1, 0.99, 1], [1, 0.99, 1.2], [1.2, 1.2, 1.2], [1.2, 1.2, 1.2], [1.2, 1.2, 1.2], [1.2, 1.19, 1.2]];
    const t = sim(rows, [null, 79, 85, 85, 85, 70], 0.5, [5, 5, 0, 0, 0, 5]);
    expect(kinds(t.legs)).toEqual(['eod', 'moonbag']);
    expect(sim(rows, [null, 79, 85, 85, 85, 70]).legs.filter((x) => x.reason === 'sell').length).toBeGreaterThan(0); // the same bars with trades would sell
  });
  it('one moonbag leg of 1/10 unless the 10th part was sold by a sale (v0.6.0); positions add up to 100%', () => {
    const cases = [
      sim(Array.from({ length: 14 }, (_, i): [number, number, number] => [1 + i * 0.2, 0.99, 1 + i * 0.2]), [null, ...Array(13).fill(90)]), // nine sales, capital back
      sim([[1, 0.99, 1], [1, 0.4, 0.45], [0.45, 0.4, 0.42]], [null, null, null]), // stop
      sim([[1, 0.99, 1], [1, 0.99, 1.1], [1.1, 0.98, 0.99], [0.99, 0.98, 0.99], [1, 1, 1]], [null, 85, null, null, null]), // floor
      sim(flat(5), [null, null, null, null, null]), // nothing
    ];
    for (const t of cases) {
      const last = t.legs.at(-1)!;
      expect(last.reason).toBe('moonbag');
      expect(last.frac).toBeCloseTo(0.1, 12);
      expect(t.legs.filter((x) => x.reason === 'moonbag')).toHaveLength(1);
      expect(total(t.legs)).toBeCloseTo(1, 12);
    }
  });
});

describe('rule: the last 10% is kept only when the capital is back (owner, 2 Dec)', () => {
  it('floor exit after a first sale at +9% sells everything; with the capital back it keeps the last 10%', () => {
    // sale filled at 1.09 → floor 1.045; close 1.04 → 0.109 + 8 × 0.104 = 0.94 < 1
    const short = sim([[1, 0.99, 1], [1, 0.99, 1.1], [1.09, 1.0, 1.04], [1.03, 1.0, 1.03], [1.03, 1.0, 1.03]], [null, 85, null, null, null]);
    expect(kinds(short.legs)).toEqual(['sell', 'sellAll', 'moonbag']);
    expect(short.legs[2].idx).toBe(3); // the last 10% at the Sell All fill, not at the end
    // the same with a first sale at 3.0: 0.3 + 8 × 0.1 × 1.9 > 1 → the last 10% kept to the end
    const back = sim([[1, 0.99, 1], [1, 0.99, 3.1], [3.0, 1.9, 1.9], [1.9, 1.8, 1.9], [1.9, 1.8, 1.9]], [null, 85, null, null, null]);
    expect(kinds(back.legs)).toEqual(['sell', 'sellAll', 'moonbag']);
    expect(back.legs[2].idx).toBe(4);
  });
});

describe('rule: sales count out of 10 until the capital is back (owner, 2 Dec, v0.6.0)', () => {
  const B = 900;
  const T0 = 1_699_981_200;
  const at = (closes: number[]) => closes.map((c, i) => ({ t: T0 + i * B, o: c, h: c, l: c, c, v: 1 }));
  const pressed = (px: number[], when = T0 + B + 60) => ({ entry: 1, entryT: T0 + 30, soldT: px.map(() => when), soldPx: px, firstSalePx: px[0] });
  const hot = (n: number, bars: number[], r = 85) => Array.from({ length: n }, (_, i) => (bars.includes(i) ? r : 50));

  it('backtest: 9 small sales (+5%) leave the capital short (0.945) → a 10th at RSI 80 sells the last part too', () => {
    const rows: [number, number, number][] = [[1, 0.99, 1], ...Array.from({ length: 12 }, (): [number, number, number] => [1.05, 1.04, 1.05])];
    const t = sim(rows, [null, ...Array(9).fill(85), 80, null, null]);
    expect(kinds(t.legs)).toEqual(Array(10).fill('sell')); // no Sell All, no moonbag
    expect(t.legs.map((l) => l.idx)).toEqual([2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
    expect(total(t.legs)).toBeCloseTo(1, 12);
    expect([t.open, t.exitIdx]).toEqual([false, 11]);
    // without a 10th RSI bar the last part is still for sale at the end (still open)
    const wait = sim(rows, [null, ...Array(9).fill(85), null, null, null]);
    expect(kinds(wait.legs)).toEqual([...Array(9).fill('sell'), 'eod']);
    expect(wait.open).toBe(true);
  });
  it('backtest: capital back at the 6th sale (6 × 0.17 = 1.02) → 9 sales, the last 10% kept to the end', () => {
    const rows: [number, number, number][] = [[1, 0.99, 1], ...Array.from({ length: 13 }, (): [number, number, number] => [1.7, 1.6, 1.7])];
    const t = sim(rows, [null, ...Array(12).fill(85), null]);
    expect(kinds(t.legs)).toEqual([...Array(9).fill('sell'), 'moonbag']);
    expect(t.legs.at(-1)).toMatchObject({ idx: 13, px: 1.7, frac: 0.1 });
    expect(t.open).toBe(false);
  });
  it('live: the counter is /10 while the capital is short and /9 once it is back, and never goes back', () => {
    expect(salesOf(1, [])).toEqual({ n: 0, of: 10, capital: 0 });
    expect(salesOf(1, Array(5).fill(1.7))).toMatchObject({ n: 5, of: 10 }); // 0.85
    expect(salesOf(1, Array(6).fill(1.7))).toMatchObject({ n: 6, of: 9 }); // 1.02
    expect(salesOf(1, Array(9).fill(1.05))).toMatchObject({ n: 9, of: 10 }); // 0.945
    expect(salesOf(1, [...Array(9).fill(1.05), 1.05])).toMatchObject({ n: 10, of: 10 }); // all sold
    expect(salesOf(1, [...Array(9).fill(1.05), 2])).toMatchObject({ n: 10, of: 10 }); // back at the 10th: everything is sold anyway
  });
  it('live: 9 presses with the capital short → no Sell All; the 10th part waits for the next Sell 10% (RSI ≥ 80, close > entry)', () => {
    const nine = pressed(Array(9).fill(1.05)); // pressed during bar 1, capital back 0.945
    const quiet = exitStatus(at([1, 1.05, 1.05, 1.05, 1.05]), hot(5, []), nine, 0.5);
    expect([quiet.pending, quiet.sold, quiet.of]).toEqual([null, 9, 10]);
    expect(exitEvents(at([1, 1.05, 1.05, 1.05, 1.05]), hot(5, []), nine, 0.5)).toEqual([]);
    const cs = at([1, 1.05, 1.05, 1.06, 1.06]);
    const s = exitStatus(cs, hot(5, [3], 80), nine, 0.5);
    expect(s.pending).toMatchObject({ kind: 'sell1', t: cs[3].t, rsi: 80, of: 10 });
    expect(exitEvents(cs, hot(5, [3], 80), nine, 0.5).map((e) => [e.kind, e.t])).toEqual([['sell1', cs[3].t]]);
    // the stop still applies to that part and sells it (capital short)
    expect(exitStatus(at([1, 1.05, 0.5, 0.5]), hot(4, []), nine, 0.5).pending).toMatchObject({ kind: 'stop', keepLast: false });
    // 10 presses: nothing is ever due again
    const ten = pressed(Array(10).fill(1.05));
    expect(exitStatus(at([1, 1.05, 0.5, 0.5]), hot(4, [2]), ten, 0.5)).toMatchObject({ pending: null, warning: null, sold: 10, of: 10 });
  });
  it('live: the Sell 10% that brings the capital back counts out of 9 (with the sale being decided)', () => {
    const cs = at([1, 1.7, 1.7, 1.7]);
    const five = pressed(Array(5).fill(1.7)); // 0.85; the next sale at a 1.7 close → 1.02
    expect(exitStatus(cs, hot(4, [2]), five, 0.5).pending).toMatchObject({ kind: 'sell1', of: 9 });
    expect(exitStatus(at([1, 1.05, 1.05, 1.05]), hot(4, [2]), pressed(Array(5).fill(1.05)), 0.5).pending).toMatchObject({ kind: 'sell1', of: 10 });
  });
});

describe('rule: floor = half of the first gain, never below entry (owner, 30 Nov)', () => {
  it('entry 1.0, first sale 1.6 → floor 1.3; a first sale at or below entry → floor = entry', () => {
    expect(floorPrice(1, 1.6)).toBeCloseTo(1.3, 12);
    expect(floorPrice(1, 1)).toBe(1);
    expect(floorPrice(1, 0.9)).toBe(1);
    expect(floorPrice(1, undefined)).toBe(1);
    expect(floorPrice(1, NaN)).toBe(1);
  });
  it('backtest: the floor uses the first sale FILL (next open) and never moves; close 1.31 holds, 1.30 → Sell All at the next open', () => {
    const rows: [number, number, number][] = [
      [1, 0.99, 1], // entry at this open
      [1, 0.99, 1.7], // RSI 85, close 1.7 → sale at the next open
      [1.6, 1.5, 2.0], // sale 1 filled at 1.6 → floor 1.3 (not 1.35 from the 1.7 close); RSI 85 again
      [2.0, 1.3, 1.31], // sale 2 at 2.0 (floor stays 1.3); close 1.31 > floor → hold
      [1.31, 1.29, 1.3], // close 1.30 ≤ floor
      [1.29, 1.28, 1.29], // Sell All at this open
      [1.29, 1.28, 1.29],
    ];
    const t = sim(rows, [null, 85, 85, null, null, null, null]);
    expect(kinds(t.legs)).toEqual(['sell', 'sell', 'sellAll', 'moonbag']);
    expect(t.legs.map((x) => [x.idx, x.px])).toEqual([[2, 1.6], [3, 2.0], [5, 1.29], [6, 1.29]]);
    expect(t.legs[2].frac).toBeCloseTo(0.7, 12);
  });
  it('backtest: a first sale filled at or below entry leaves the floor at entry', () => {
    // RSI bar closes 1.05 (> entry), the next open gaps down to 0.98 → floor = entry 1.0; close 0.99 ≤ 1.0 → Sell All
    const t = sim([[1, 0.99, 1], [1, 0.99, 1.05], [0.98, 0.97, 0.99], [0.99, 0.98, 0.99], [0.99, 0.98, 0.99]], [null, 85, null, null, null]);
    expect(kinds(t.legs)).toEqual(['sell', 'sellAll', 'moonbag']);
    expect(t.legs[0]).toMatchObject({ idx: 2, px: 0.98 });
    expect(t.legs[1]).toMatchObject({ idx: 3, px: 0.99 });
  });
});

describe('rule: Sell All at the floor only after at least one sale (backtest)', () => {
  it('a close at or below entry before any sale does nothing', () => {
    const t = sim([[1, 0.99, 1], [1, 0.9, 0.95], [0.95, 0.9, 0.96], [0.96, 0.95, 0.97]], [null, null, null, null]);
    expect(kinds(t.legs)).toEqual(['eod', 'moonbag']);
  });
  it('after one sale, a close ≤ floor sells the rest of the 9 parts at the next open', () => {
    // RSI bar closes 1.2 → sale filled at 1.2 → floor 1.1; bar 2 closes 1.15 (holds), bar 3 closes 1.08 ≤ 1.1
    const rows: [number, number, number][] = [[1, 0.99, 1], [1, 0.99, 1.2], [1.2, 1.1, 1.15], [1.15, 1.05, 1.08], [1.07, 1.06, 1.07], [1.07, 1.06, 1.07]];
    const t = sim(rows, [null, 85, null, null, null, null]);
    expect(kinds(t.legs)).toEqual(['sell', 'sellAll', 'moonbag']);
    expect(t.legs[1]).toMatchObject({ idx: 4, px: 1.07 }); // close 1.08 ≤ floor at bar 3 → open of bar 4
    expect(t.legs[1].frac).toBeCloseTo(0.8, 12);
  });
});

describe('rule: stop = a 15m CLOSE at or below entry × (1 − stop), filled at the next open (backtest)', () => {
  it('a wick to −60% that closes at −40% is not a stop', () => {
    expect(kinds(sim([[1, 0.99, 1], [1, 0.4, 0.6], [0.6, 0.59, 0.6], [0.6, 0.59, 0.6]], [null, null, null, null]).legs)).toEqual(['eod', 'moonbag']);
  });
  it('a close at −50% is a stop: the rest sells at the next open', () => {
    const t = sim([[1, 0.99, 1], [1, 0.45, 0.5], [0.52, 0.5, 0.55], [0.55, 0.54, 0.55]], [null, null, null, null]);
    expect(kinds(t.legs)).toEqual(['stop', 'moonbag']);
    expect(t.legs[0]).toMatchObject({ idx: 2, px: 0.52 });
    expect(t.legs[0].frac).toBeCloseTo(0.9, 12);
  });
  it('a close just above the stop is not', () => {
    expect(kinds(sim([[1, 0.99, 1], [1, 0.3, 0.5001], [0.5, 0.49, 0.6], [0.6, 0.59, 0.6]], [null, null, null, null]).legs)).toEqual(['eod', 'moonbag']);
  });
  it('a gap at the next open fills there (below the stop)', () => {
    const t = sim([[1, 0.99, 1], [1, 0.45, 0.48], [0.3, 0.25, 0.28], [0.28, 0.27, 0.28]], [null, null, null, null]);
    expect(t.legs[0]).toMatchObject({ reason: 'stop', idx: 2, px: 0.3 });
  });
  it('the stop is checked before the bar\'s RSI sale (a close below the stop is never above entry anyway)', () => {
    const t = sim([[1, 0.99, 1], [1, 0.45, 0.49], [0.5, 0.49, 0.5], [0.5, 0.49, 0.5]], [null, 95, null, null]);
    expect(kinds(t.legs)).toEqual(['stop', 'moonbag']);
  });
  it('a different stop setting moves the stop', () => {
    const t = sim([[1, 0.99, 1], [1, 0.75, 0.8], [0.79, 0.78, 0.79], [0.79, 0.78, 0.79]], [null, null, null, null], 0.2);
    expect(t.legs[0]).toMatchObject({ reason: 'stop', idx: 2, px: 0.79 });
  });
  it('every backtest exit fills at the next bar\'s open: sale, Sell All and stop', () => {
    const sale = sim([[1, 0.99, 1], [1, 0.99, 1.3], [1.25, 1.2, 1.3], [1.3, 1.29, 1.3]], [null, 85, null, null]);
    expect(sale.legs[0]).toMatchObject({ reason: 'sell', idx: 2, px: 1.25 });
    const all = sim([[1, 0.99, 1], [1, 0.99, 1.3], [1.25, 1.0, 1.05], [1.04, 1.0, 1.05], [1.05, 1, 1.05]], [null, 85, null, null, null]);
    expect(all.legs[1]).toMatchObject({ reason: 'sellAll', idx: 3, px: 1.04 }); // floor 1.125 from the 1.25 fill
    const stop = sim([[1, 0.99, 1], [1, 0.4, 0.45], [0.47, 0.4, 0.42], [0.42, 0.4, 0.42]], [null, null, null, null]);
    expect(stop.legs[0]).toMatchObject({ reason: 'stop', idx: 2, px: 0.47 });
  });
});

describe('rule: a close exactly on the floor / stop and RSI exactly 80 count, whatever the float rounding (audit)', () => {
  const B = 900;
  const T0 = 1_699_981_200;
  const live = (closes: number[]) => closes.map((c, i) => ({ t: T0 + i * B, o: c, h: c, l: c, c, v: 1 }));
  it('README example: entry 0.000731, first sale 0.001169 → floor 0.000950; a close of 0.000950 is Sell All (live and backtest)', () => {
    expect(floorPrice(0.000731, 0.001169) < 0.00095).toBe(true); // 0.0009499999999999999 in floats
    const cs = live([0.000731, 0.0012, 0.00095, 0.00096]);
    const h = { entry: 0.000731, entryT: T0 + 30, soldT: [T0 + B + 60], firstSalePx: 0.001169 };
    expect(exitStatus(cs, [null, null, null, null], h, 0.5).pending).toMatchObject({ kind: 'sellAll', t: cs[2].t });
    const t = simulateExits(mk([[0.000731, 0.0007, 0.000731], [0.000731, 0.0007, 0.0012], [0.001169, 0.0009, 0.00095], [0.00094, 0.0009, 0.00094], [0.00094, 0.0009, 0.00094]]), [null, 85, null, null, null], 0, 0.000731, 0.5, 4);
    expect(kinds(t.legs)).toEqual(['sell', 'sellAll', 'moonbag']);
  });
  it('entry 0.7, stop −30% → stop 0.49; a close of 0.49 is Stop Hit (live and backtest)', () => {
    expect(0.7 * (1 - 0.3) < 0.49).toBe(true);
    const cs = live([0.7, 0.49, 0.5, 0.5]);
    expect(exitStatus(cs, [null, null, null, null], { entry: 0.7, entryT: T0 + 30, soldT: [] }, 0.3).pending).toMatchObject({ kind: 'stop', t: cs[1].t });
    expect(kinds(sim([[0.7, 0.69, 0.7], [0.7, 0.48, 0.49], [0.5, 0.49, 0.5], [0.5, 0.49, 0.5]], [null, null, null, null], 0.3).legs)).toEqual(['stop', 'moonbag']);
  });
  it('RSI exactly 80 from real arithmetic (gains 56, losses 14 → 79.99999999999999) is a sale', () => {
    const c = [100];
    for (const d of [5.6, 5.6, -3.5, 5.6, 5.6, -3.5, 5.6, 5.6, -3.5, 5.6, 5.6, -3.5, 5.6, 5.6]) c.push(c[c.length - 1] + d);
    const r = rsiArr(c, 14)[14]!;
    expect(r).toBeCloseTo(80, 10);
    expect(isSellBar({ c: 2, v: 1 }, r, 1)).toBe(true);
    expect(isSellBar({ c: 2, v: 1 }, 79.999, 1)).toBe(false);
  });
});

describe('rule: live exit status follows the button presses (owner, 28 Nov)', () => {
  const B = 900;
  const T0 = 1_699_981_200;
  /** 15m candles from [low, close] pairs; the last one is forming */
  const live = (rows: [number, number][]) => rows.map(([l, c], i) => ({ t: T0 + i * B, o: c, h: c, l, c, v: 1 }));
  const held = (soldT: number[] = [], firstSalePx?: number) => ({ entry: 1, entryT: T0 + 30, soldT, ...(firstSalePx ? { firstSalePx } : {}) });
  const rsiAt = (n: number, hot: number[], hotRsi = 85) => Array.from({ length: n }, (_, i) => (hot.includes(i) ? hotRsi : 50));

  it('Sell 1/10: a sale bar that closed after the last press; several before a press still show one Sell 1/10', () => {
    const cs = live([[0.99, 1], [1, 1.2], [1.1, 1.3], [1.2, 1.4], [1.3, 1.4]]);
    const s = exitStatus(cs, rsiAt(5, [1, 2, 3]), held(), 0.5);
    expect(s.pending).toMatchObject({ kind: 'sell1', t: cs[1].t, rsi: 85 });
    // pressed Sold during bar 4: bars 1–3 closed before the press → nothing pending
    expect(exitStatus(cs, rsiAt(5, [1, 2, 3]), held([cs[4].t + 60]), 0.5).pending).toBeNull();
    // pressed during bar 3: bar 3 closes after the press with RSI ≥ 80 → a new Sell 1/10
    expect(exitStatus(cs, rsiAt(5, [1, 2, 3]), held([cs[3].t + 60]), 0.5).pending).toMatchObject({ kind: 'sell1', t: cs[3].t });
  });
  it('live: RSI exactly 80 above entry is a sale; RSI 85 at or below entry is not; a bar without trades is not', () => {
    const cs = live([[0.99, 1], [1, 1.2], [1.1, 1.3]]);
    expect(exitStatus(cs, rsiAt(3, [1], 80), held(), 0.5).pending).toMatchObject({ kind: 'sell1', t: cs[1].t, rsi: 80 });
    const low = live([[0.99, 1], [0.9, 1.0], [0.9, 0.95], [0.9, 1.1]]);
    expect(exitStatus(low, rsiAt(4, [1, 2]), held(), 0.5).pending).toBeNull();
    const filled = live([[0.99, 1], [1, 1.2], [1.1, 1.3]]).map((x, i) => (i === 1 ? { ...x, v: 0 } : x));
    expect(exitStatus(filled, rsiAt(3, [1]), held(), 0.5).pending).toBeNull();
  });
  it('the forming bar\'s RSI never counts (closed bars only)', () => {
    const cs = live([[0.99, 1], [1, 1.1], [1, 1.2]]);
    expect(exitStatus(cs, rsiAt(3, [2]), held(), 0.5).pending).toBeNull();
  });
  it('after 9 presses no Sell 1/10 is shown (capital back: nothing at all)', () => {
    const cs = live([[0.99, 1.02], [1, 1.5], [1.4, 1.6]]);
    const nine = { ...held(Array.from({ length: 9 }, () => T0 + 31), 1.5), soldPx: Array(9).fill(1.5) }; // capital back 1.35
    expect(exitStatus(cs, rsiAt(3, [1]), nine, 0.5).pending).toBeNull();
    expect(exitStatus(cs, rsiAt(3, [1]), nine, 0.5).sold).toBe(9);
  });
  it('Sell All at the floor only once a sale was pressed, and it stays until Closed', () => {
    const cs = live([[0.99, 1.02], [0.95, 0.98], [0.97, 1.05], [1, 1.1]]);
    expect(exitStatus(cs, rsiAt(4, []), held(), 0.5).pending).toBeNull(); // close 0.98 ≤ entry but nothing sold
    expect(exitStatus(cs, rsiAt(4, []), held(), 0.5).floor).toBeNull();
    const s = exitStatus(cs, rsiAt(4, []), held([T0 + 60], 1.01), 0.5); // pressed Sold 10% at 1.01 during bar 0 → floor 1.005
    expect(s.pending).toMatchObject({ kind: 'sellAll', t: cs[1].t }); // bar 1 closed ≤ floor after the sale; price back up does not clear it
    expect(s.floor).toBeCloseTo(1.005, 12);
  });
  it('live floor: the price at the first Sold 10% press; close 1.31 keeps holding, close 1.30 → Sell All; a later press does not move it', () => {
    const first = T0 + 2 * B + 60; // Sold 10% at 1.6 during bar 2 → floor 1.3
    const holdRows: [number, number][] = [[0.99, 1], [1, 1.6], [1.5, 1.31], [1.3, 1.4]];
    const hold = exitStatus(live(holdRows), rsiAt(4, []), held([first], 1.6), 0.5);
    expect(hold.pending).toBeNull();
    expect(hold.floor).toBeCloseTo(1.3, 12);
    const cs = live([[0.99, 1], [1, 1.6], [1.5, 1.31], [1.29, 1.3], [1.3, 1.4]]);
    expect(exitStatus(cs, rsiAt(5, []), held([first], 1.6), 0.5).pending).toMatchObject({ kind: 'sellAll', t: cs[3].t });
    // a second press at 2.0 keeps the floor at 1.3 (toHeld passes only the first press price)
    const two = toHeld({ id: 'x', chain: 'solana', pair: 'P', symbol: 'X', entry: 1, entryT: (T0 + 30) * 1000, sold: [{ t: first * 1000, px: 1.6 }, { t: (first + B) * 1000, px: 2.0 }], undo: null });
    expect(two.firstSalePx).toBe(1.6);
    const s2 = exitStatus(cs, rsiAt(5, []), two, 0.5);
    expect(s2.floor).toBeCloseTo(1.3, 12);
    expect(s2.pending).toMatchObject({ kind: 'sellAll', t: cs[3].t });
  });
  it('Stop Hit on a CLOSE ≤ stop (closed bars only), it stays until Closed and outranks the others; a wick below is only a warning', () => {
    const wick = live([[0.99, 1], [0.4, 0.6], [0.6, 0.7]]); // bar 1 wicks to −60%, closes −40%
    expect(exitStatus(wick, rsiAt(3, []), held(), 0.5).pending).toBeNull();
    const closed = live([[0.99, 1], [0.45, 0.5], [0.9, 1.2], [1.2, 1.3]]); // bar 1 closes at −50%
    expect(exitStatus(closed, rsiAt(4, [2]), held([T0 + 60]), 0.5).pending).toMatchObject({ kind: 'stop', t: closed[1].t });
    const forming = live([[0.99, 1], [1.1, 1.3], [0.49, 0.6]]); // the forming bar is below the stop: not yet a stop
    const f = exitStatus(forming, rsiAt(3, [1]), held(), 0.5);
    expect(f.pending).toMatchObject({ kind: 'sell1' });
    expect(f.warning).toMatchObject({ kind: 'stop', t: forming[2].t, closeT: forming[2].t + B });
    expect(exitStatus(forming, rsiAt(3, []), held(), 0.6).warning).toBeNull(); // stop −60% = 0.4: a low of 0.49 does not reach it
  });
  it('a sale bar inside the first 100 bars of a cut window (RSI warm-up) never counts — the window moved past an old entry (audit: WIF)', () => {
    const n = 140;
    const cs = live(Array.from({ length: n }, (_, i): [number, number] => [1.19, 1.2 + (i % 2) * 0.01]));
    const old = { entry: 1, entryT: T0 - 5 * 86400, soldT: [] as number[] }; // entered days before the data starts
    const w = liveWarmup(false); // a cut window (a full GeckoTerminal page)
    expect(w).toBe(100);
    expect(exitEvents(cs, rsiAt(n, [10, 99]), old, 0.5, w)).toEqual([]);
    expect(exitStatus(cs, rsiAt(n, [10, 99]), old, 0.5, { warmup: w }).pending).toBeNull();
    expect(exitEvents(cs, rsiAt(n, [100]), old, 0.5, w).map((e) => e.t)).toEqual([cs[100].t]);
    // data from the pool's first bar: RSI is right from the start, no warm-up
    expect(liveWarmup(true)).toBe(0);
    expect(exitEvents(cs, rsiAt(n, [10]), old, 0.5, liveWarmup(true)).map((e) => e.t)).toEqual([cs[10].t]);
  });
  it('after 9/9 sold with the capital back only the last 10% is left: no Stop Hit, no Sell All, no stop / floor warning', () => {
    const cs = live([[0.99, 1], [1, 1.6], [1.5, 1.5], [0.4, 0.45], [0.3, 0.45]]); // closes under the floor and the stop, forming low too
    const nine = { ...held(Array.from({ length: 9 }, () => T0 + B + 60), 1.6), soldPx: Array(9).fill(1.6) }; // capital back 1.44
    const s = exitStatus(cs, rsiAt(5, []), nine, 0.5);
    expect([s.pending, s.warning, s.sold]).toEqual([null, null, 9]);
    expect(exitEvents(cs, rsiAt(5, []), nine, 0.5)).toEqual([]);
    const eight = held(Array.from({ length: 8 }, () => T0 + B + 60), 1.6);
    expect(exitStatus(cs, rsiAt(5, []), eight, 0.5).pending?.kind).toBe('stop'); // one part of the 9 still held
  });
  it('a bar that closes ≤ floor is Sell All only — never also a Sell 10% for the same bar (audit: AI fixture, 16 Nov 03:30)', () => {
    // sold at 1.6 → floor 1.3; bar 2 closes 1.25 (above entry, ≤ floor) with RSI 85
    const cs = live([[0.99, 1], [1, 1.6], [1.2, 1.25], [1.2, 1.25]]);
    const h = held([T0 + B + 60], 1.6);
    const evs = exitEvents(cs, rsiAt(4, [2]), h, 0.5);
    expect(evs.map((e) => [e.kind, e.t])).toEqual([['sellAll', cs[2].t]]);
    expect(exitStatus(cs, rsiAt(4, [2]), h, 0.5).pending).toMatchObject({ kind: 'sellAll', t: cs[2].t });
  });
  it('warnings from the forming bar: floor after a sale, RSI 80 only when switched on and above entry; none once the stop is due', () => {
    const floorW = live([[0.99, 1], [1, 1.6], [1.29, 1.4]]); // floor 1.3, forming low 1.29
    expect(exitStatus(floorW, rsiAt(3, []), held([T0 + B + 60], 1.6), 0.5).warning).toMatchObject({ kind: 'floor' });
    const hot = live([[0.99, 1], [1, 1.1], [1.1, 1.3]]);
    expect(exitStatus(hot, rsiAt(3, [2], 82), held(), 0.5).warning).toBeNull(); // off by default
    expect(exitStatus(hot, rsiAt(3, [2], 82), held(), 0.5, { earlyRsi: true }).warning).toMatchObject({ kind: 'rsi', rsi: 82, price: 1.3 });
    const under = live([[0.99, 1], [1, 1.1], [0.9, 0.95]]);
    expect(exitStatus(under, rsiAt(3, [2], 82), held(), 0.5, { earlyRsi: true }).warning).toBeNull(); // price ≤ entry
    const due = live([[0.99, 1], [0.45, 0.5], [0.4, 0.45]]);
    expect(exitStatus(due, rsiAt(3, []), held(), 0.5).warning).toBeNull(); // Stop Hit already due
  });
});

describe('rule: backtest — the day\'s Drop signal, fill at the next open, independent trades', () => {
  it('fills at the open after the signal bar and reports one result with a random baseline', () => {
    const r = runBacktest(swingSeries(), cfg());
    expect(r.results.map((x) => x.key)).toEqual(['drop']);
    const t = r.results[0].trades[0];
    expect(t.entryIdx).toBe(t.signalIdx + 1);
    expect(r.random).not.toBeNull();
    expect(new Set(r.results[0].trades.map((x) => Math.floor((x.entryT - 900 + 25200) / 86400))).size).toBe(r.results[0].trades.length); // one per day
  });
  it(`fewer than ${MIN_TRADES} trades → no conclusion`, () => {
    expect(MIN_TRADES).toBe(30);
    const r = runBacktest(swingSeries(), cfg());
    const n = r.results[0].stats.trades;
    expect(n).toBeGreaterThan(0);
    expect(n).toBeLessThan(MIN_TRADES);
    expect(r.verdict).toContain(`ต้อง ≥ ${MIN_TRADES}`);
  });
  it('net return uses the fixed cost on both legs', () => {
    expect(netReturn(1, [{ px: 1, frac: 1 }], COST)).toBeCloseTo(0.985 / 1.015 - 1, 12);
  });
});

// ---------- v0.3 §10: boundaries and copy ----------

describe('rule: Drop 15m thresholds are exact (12.99 / 13.00 / 13.01%, 8.99 / 9.00 / 9.01%)', () => {
  /** 400 closes at 1, then bar 399 at `x`, with the 24h reference at `ref24` */
  const at = (x: number, ref24 = 1) => {
    const c = Array(400).fill(1);
    for (let i = 399 - 96; i < 399; i++) c[i] = ref24;
    c[399] = x;
    return dropAt(c, 399)!.hit;
  };
  it('vs 3 days ago: 12.99% below → no, 13.00% → yes, 13.01% → yes (24h condition met)', () => {
    expect(at(1 - 0.1299, 1)).toBe(false);
    expect(at(1 - 0.13, 1)).toBe(true);
    expect(at(1 - 0.1301, 1)).toBe(true);
  });
  it('vs 24h ago: 8.99% below → no, 9.00% → yes, 9.01% → yes (3-day condition met)', () => {
    const ref24 = 0.8; // 3 days ago is 1.0, so −13% is passed by any value ≤ 0.87
    expect(at(ref24 * (1 - 0.0899), ref24)).toBe(false);
    expect(at(ref24 * (1 - 0.09), ref24)).toBe(true);
    expect(at(ref24 * (1 - 0.0901), ref24)).toBe(true);
  });
});

describe('rule: entry floor — no entry after a 3-day drop of more than 50% (owner, 30 Nov)', () => {
  /** 400 closes at 1 (3 days ago = 1, 24h ago = 1), then bar 399 at `x` */
  const at = (x: number) => {
    const c = Array(400).fill(1);
    c[399] = x;
    return dropAt(c, 399)!;
  };
  it('the floor is 0.50 × the close 288 bars ago', () => {
    expect(ENTRY.floor3d).toBe(0.5);
  });
  it('exactly 50% below → allowed; 50.01% below → no signal, tooDeep', () => {
    expect(at(0.5)).toMatchObject({ hit: true, tooDeep: false });
    expect(at(1 - 0.5001)).toMatchObject({ hit: false, tooDeep: true });
    expect(at(0.8)).toMatchObject({ hit: true, tooDeep: false });
  });
  it('a day whose 00:00 bar is too deep: the later bar back above the floor (still −13% / −9%) is the day\'s signal', () => {
    const day = 4 * 96; // 00:00 Bangkok, 288+ bars of 1.00 before it
    const closes: number[] = Array.from({ length: day + 20 }, (_, i) => (i < day ? 1 : 0.6));
    closes[day] = 0.49; // −51%: meets 13% / 9% but too deep
    closes[day + 1] = 0.45; // still too deep
    closes[day + 2] = 0.6; // −40% vs 3 days and 24h: above the floor → signal
    const cs = candlesFrom(closes, { step: 900, t0: BKK_T0 });
    const c = cs.map((x) => x.c);
    expect(bkkClock(cs[day].t)).toBe('00:00');
    expect(dropAt(c, day)!.tooDeep).toBe(true);
    expect(daySignals(cs.map((x) => x.t), c)).toEqual([day + 2]);
  });
});

describe('rule: one signal per day by the Asia/Bangkok calendar', () => {
  const n = 5 * 96;
  const series = (from: number) => {
    const closes = Array.from({ length: n }, (_, i) => (i < from ? 1 : 0.8));
    return candlesFrom(closes, { step: 900, t0: BKK_T0 });
  };
  it('23:45 and 00:00 Bangkok are two days → two signals', () => {
    const cs = series(4 * 96 - 1);
    expect(daySignals(cs.map((x) => x.t), cs.map((x) => x.c))).toEqual([4 * 96 - 1, 4 * 96]);
  });
  it('UTC midnight (07:00 Bangkok) does not start a new day → one signal', () => {
    const cs = series(4 * 96 + 27); // 06:45 Bangkok = 23:45 UTC
    expect(new Date(cs[4 * 96 + 28].t * 1000).toISOString()).toMatch(/T00:00:00/); // 07:00 Bangkok
    expect(daySignals(cs.map((x) => x.t), cs.map((x) => x.c))).toEqual([4 * 96 + 27]);
  });
});

describe('rule: card, button and switch copy — no emoji, no ALL-CAPS, no middle dot', () => {
  it('every word the card can show', () => {
    const words = [
      ...Object.values(VERDICT).map((v) => v.word), ...Object.values(PENDING).map((v) => v.word), ...Object.values(ACTION_LABEL),
      ...TOGGLE_ROWS.map(([, l]) => l), 'Buy below', 'Entry price', '3d / 24h', 'Stop', 'Floor', 'Next sell', 'Sell 10%', 'Safety', 'Passed',
      'RSI ≥ 80', 'Drop 15m', 'Watching full', 'Confirm', 'Cancel', 'On', 'Off', ...Object.values(WARN_WORD), THIN_TEXT,
    ];
    for (const w of words) {
      expect(w).not.toMatch(/\p{Extended_Pictographic}/u);
      expect(w).not.toContain('·');
      expect((w.match(/\b[A-Z]{3,}\b/g) ?? []).filter((x) => x !== 'RSI')).toEqual([]);
    }
    expect(Object.values(VERDICT).map((v) => v.word)).toEqual(['Entry', 'Wait', 'Holding', 'No trade', 'Incomplete data']);
    expect(Object.values(PENDING).map((v) => v.word)).toEqual(['Sell 10%', 'Sell All', 'Stop Hit']);
  });
});

// ---------- verdicts ----------

function mkPair(over: Partial<DexPair> = {}): DexPair {
  return {
    chainId: 'solana', dexId: 'pumpswap', pairAddress: 'POOL1111111111111111111111111111111',
    baseToken: { address: 'TOKEN111111111111111111111111111111', name: 'T', symbol: 'T' },
    quoteToken: { address: 'So11111111111111111111111111111111111111112', name: 'Wrapped SOL', symbol: 'SOL' },
    priceUsd: '0.001', txns: { h24: { buys: 500, sells: 400 }, h1: { buys: 20, sells: 20 } },
    liquidity: { usd: 50_000 }, marketCap: 300_000, pairCreatedAt: Date.now() - 48 * 3.6e6,
    info: { socials: [{ type: 'twitter', url: 'https://x.com/t' }] },
    ...over,
  };
}
const ctxOf = (pair: DexPair): PoolContext => ({ pair, totalLiq: pair.liquidity?.usd || 0, poolCount: 1, others: 0 });
const series = dropSeries();
const chart = analyzeChart(series, { nowSec: series[series.length - 1].t + 60 });
const PASS: CheckItem[] = [{ label: 'ok', status: 'pass', detail: '' }];

describe('rule: six filters on Dexscreener data only (v0.3 spec §1)', () => {
  it('the test chart is a clean Drop signal (✅ with all checks passing)', () => {
    expect(chart.entry).toBe(true);
    expect(decide(PASS, chart).cls).toBe('go');
  });
  it('a clean coin: six passing items, no other source asked', () => {
    const items = safetyChecks(ctxOf(mkPair()), 5 * 24);
    expect(items.map((x) => x.ui?.name)).toEqual(['Coin type', 'Quote', 'Pool age', 'Liquidity', 'Liq / MC', 'Sells 24h']);
    expect(items.every((x) => x.status === 'pass')).toBe(true);
    expect(decide(items, chart).cls).toBe('go');
  });
  it('any filter fail → ❌ (No trade), overriding a clean setup', () => {
    const fails: [Partial<DexPair>, number][] = [
      [{ baseToken: { address: 'x', name: 'USD Coin', symbol: 'USDC' } }, 120],
      [{ quoteToken: { address: 'q', name: 'Jupiter', symbol: 'JUP' } }, 120],
      [{}, 95.9],
      [{ liquidity: { usd: 4999 } }, 120],
      [{ liquidity: { usd: 10_000 }, marketCap: 1e6 }, 120],
      [{ txns: { h24: { buys: 31, sells: 0 } } }, 120],
    ];
    for (const [over, ageH] of fails) expect(decide(safetyChecks(ctxOf(mkPair(over)), ageH), chart).cls).toBe('no');
  });
  it('pool younger than 4 days is a fail (no more "< 2 h → wait"), unknown age is ❔', () => {
    expect(safetyChecks(ctxOf(mkPair()), 1).find((x) => x.ui?.name === 'Pool age')?.ui?.reason).toBe('Pool < 4d');
    expect(safetyChecks(ctxOf(mkPair()), Infinity).find((x) => x.ui?.name === 'Pool age')?.status).toBe('unknown');
    expect(decide(safetyChecks(ctxOf(mkPair()), Infinity), chart).cls).not.toBe('go');
  });
  it('missing data is ❔ and never ✅', () => {
    for (const over of [{ quoteToken: undefined }, { marketCap: undefined, fdv: undefined }, { txns: {} }] as Partial<DexPair>[]) {
      expect(decide(safetyChecks(ctxOf(mkPair(over)), 120), chart).cls).not.toBe('go');
    }
  });
});

// ---------- no position size anywhere ----------

describe('rule: no position size / money-per-trade, no "Liquidity เทียบขนาดไม้" check', () => {
  it('settings have no position size, and stale stored values are dropped', () => {
    expect(Object.keys(DEFAULT_SETTINGS)).not.toContain('positionUsd');
    expect(Object.keys(normalizeSettings({ positionUsd: 500 }))).not.toContain('positionUsd');
  });

  it('the exit status is in prices and parts only', () => {
    const s = exitStatus([{ t: 0, o: 1, h: 1, l: 1, c: 1, v: 1 }, { t: 900, o: 1, h: 1, l: 1, c: 1, v: 1 }], [null, null], { entry: 1, entryT: 0, soldT: [] }, 0.5);
    for (const k of Object.keys(s)) expect(k).not.toMatch(/usd|size/i);
  });

  it('the safety checklist has no liquidity-vs-position check (the $5K floor stays)', () => {
    const items = safetyChecks(ctxOf(mkPair({ liquidity: { usd: 6000 }, marketCap: 100_000 })), 120);
    expect(items.map((x) => x.label).join('|')).not.toContain('ขนาดไม้');
    expect(items.find((x) => x.label === 'สภาพคล่อง')?.status).toBe('pass');
    const thin = safetyChecks(ctxOf(mkPair({ liquidity: { usd: 4999 } })), 120);
    expect(thin.find((x) => x.label === 'สภาพคล่อง')?.status).toBe('fail');
  });

  it('the settings tab has no position-size field', () => {
    const root = document.createElement('div');
    root.append(settingsView({ open() {}, refresh() {}, setTheme() {} }).root);
    expect(root.querySelectorAll('input').length).toBeGreaterThan(0);
    expect(root.textContent).not.toMatch(/ขนาดไม้|USD/);
  });

  it('the chart overlay shows prices and % only', () => {
    const ctx = pickPool(fixture('dex-tokens-pumpswap.json').pairs)!;
    const r: FullResult = {
      ctx, ageH: 120, safety: PASS, tfKey: '15m', stopFrac: 0.5, chart, missing: [], asOf: {},
      verdict: decide(PASS, chart), candleSource: 'chart', chartScale: null, trade: null, exit: null, watchId: null, closedHere: [], displayUnit: 'price',
    };
    const rows = [...tableModel(r).rows, ...expandedRows(r)];
    const text = rows.map((x) => `${x.label} ${x.value} ${x.extra ?? ''}`).join('\n');
    expect(text).not.toMatch(/\$|USD|size|ขนาดไม้/i);
  });

  it('no source file mentions a position size (except the "not included" slippage note)', () => {
    const files: string[] = [];
    const walk = (d: string) => {
      for (const f of readdirSync(d)) {
        const p = join(d, f);
        if (statSync(p).isDirectory()) walk(p);
        else if (/\.(ts|html|css|json)$/.test(f)) files.push(p);
      }
    };
    walk(join(process.cwd(), 'src'));
    walk(join(process.cwd(), 'static'));
    const offenders = files.filter((f) => {
      const s = readFileSync(f, 'utf8')
        .replaceAll('ยังไม่รวม slippage ตามขนาดไม้', '')
        // the v1 → v2 storage migration has to name the legacy fields it deletes
        .replace('const { positionUsd: _p, liquidityUsd: _l, ...rest } = bt;', '');
      return /positionUsd|sizeUsd|lossUsd|liquidityUsd|ขนาดไม้|เงินที่เสียถ้า|ไม้เล็ก/.test(s);
    });
    expect(offenders).toEqual([]);
  });

  it('the backtest uses the fixed cost per leg only and says size slippage is not included', () => {
    const r = runBacktest(swingSeries(), cfg());
    expect(r.legCostPct).toBe(COST * 100);
    expect(r.warnings.join(' ')).toContain('ยังไม่รวม slippage ตามขนาดไม้');
    expect(DEFAULT_SETTINGS.costPerLegPct).toBe(0.5); // owner, 2 Dec (was 1.5);
  });
});

// ---------- random baseline ----------

describe('rule: random baseline is reproducible from its seed', () => {
  const cs = swingSeries();
  const run = (seed: number) => runBacktest(cs, cfg({ seed, randomRuns: 100 })).random;

  it('same seed → identical result, regardless of runs in between', () => {
    const a = run(42);
    expect(a).not.toBeNull();
    run(7);
    run(123);
    expect(run(42)).toEqual(a);
  });

  it('the seed actually drives the draws', () => {
    const a = run(42)!;
    const others = [1, 2, 3, 4, 5].map((s) => run(s)!);
    expect(others.some((o) => o.meanAvgPct !== a.meanAvgPct)).toBe(true);
  });

  it('defaults to a fixed seed when none is given', () => {
    const noSeed = () => runBacktest(cs, { ...cfg({ randomRuns: 100 }), seed: undefined }).random;
    expect(noSeed()).toEqual(noSeed());
    expect(noSeed()).toEqual(run(42));
  });
});
