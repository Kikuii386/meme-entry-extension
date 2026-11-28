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
import { EXIT, exitStatus, simulateExits } from '../src/core/exits';
import { pickPool } from '../src/core/pool';
import { safetyChecks } from '../src/core/safety';
import { DEFAULT_SETTINGS, normalizeSettings, STOP_PCT } from '../src/core/settings';
import { analyzeChart, daySignals, dropAt } from '../src/core/strategy';
import type { CheckItem, DexPair, PoolContext } from '../src/core/types';
import { renderSettings } from '../src/popup/settingsTab';
import { BKK_T0, candlesFrom, dropSeries, fixture, swingSeries } from './helpers';

const COST = 0.015; // 1.5% per leg
const cfg = (over: Partial<BtConfig> = {}): BtConfig => ({
  tfSec: 900, costPerLegFrac: COST, latencyBars: 0, stopFrac: 0.5, randomRuns: 50, seed: 1, ...over,
});

// ---------- exits (v0.3 spec §3) ----------

/** bars from [open, low, close] triples; RSI given per bar (null = not defined) */
const mk = (rows: [number, number, number][]) => ({ o: rows.map((r) => r[0]), l: rows.map((r) => r[1]), c: rows.map((r) => r[2]) });
const flat = (n: number, px = 1): [number, number, number][] => Array.from({ length: n }, () => [px, px * 0.99, px]);
const sim = (rows: [number, number, number][], rsi: (number | null)[], stopFrac = 0.5) =>
  simulateExits(mk(rows), rsi, 0, rows[0][0], stopFrac, rows.length - 1);
const kinds = (legs: { reason: string }[]) => legs.map((x) => x.reason);
const total = (legs: { frac: number }[]) => legs.reduce((a, x) => a + x.frac, 0);

describe('rule: exit constants', () => {
  it('RSI(14) > 80 sells one part of ten, at most 9 parts; the 10th is the moonbag', () => {
    expect(EXIT).toEqual({ sellRsi: 80, maxSells: 9, parts: 10 });
  });
  it('stop is −50% by default, settable 10–90%; nothing else about exits is a setting', () => {
    expect(STOP_PCT).toEqual({ def: 50, min: 10, max: 90 });
    expect(DEFAULT_SETTINGS.stopPct).toBe(50);
    expect(normalizeSettings({ stopPct: 5 }).stopPct).toBe(10);
    expect(normalizeSettings({ stopPct: 95 }).stopPct).toBe(90);
    expect(normalizeSettings({ stopPct: 'x' }).stopPct).toBe(50);
    const keys = Object.keys(normalizeSettings({ strategy: { ladder: [], trailAtrMult: 3 }, tf: '5m' }));
    expect(keys.sort()).toEqual(['chromeNotify', 'costPerLegPct', 'displayUnit', 'latencyBars', 'overlay', 'scanIntervalMin', 'stopPct', 'theme']);
  });
});

describe('rule: Sell 1/10 on every closed bar with RSI > 80, at most 9 (backtest)', () => {
  it('each RSI > 80 bar is one sale, filled at the next open; the 10th RSI bar sells nothing', () => {
    const rows = flat(14).map((_r, i) => [1 + i * 0.01, 0.99, 1 + i * 0.01] as [number, number, number]);
    const rsi = [null, ...Array(12).fill(85), 50];
    const t = sim(rows, rsi);
    const sells = t.legs.filter((x) => x.reason === 'sell');
    expect(sells).toHaveLength(9);
    expect(sells.map((x) => x.idx)).toEqual([2, 3, 4, 5, 6, 7, 8, 9, 10]); // RSI bar k → open of bar k + 1
    expect(sells[0].px).toBe(rows[2][0]);
    expect(sells.every((x) => Math.abs(x.frac - 0.1) < 1e-12)).toBe(true);
    expect(t.open).toBe(false);
  });
  it('RSI exactly 80 is not a sale (strictly above)', () => {
    const t = sim(flat(6), [null, 80, 80, 80.0001, 50, 50]);
    expect(kinds(t.legs).filter((k) => k === 'sell')).toHaveLength(1);
  });
  it('the moonbag is never sold by any rule: always 1/10 at the last close, positions add up to 100%', () => {
    const cases = [
      sim(flat(14), [null, ...Array(13).fill(90)]), // nine sales
      sim([[1, 0.99, 1], [1, 0.4, 0.45], [0.45, 0.4, 0.42]], [null, null, null]), // stop
      sim([[1, 0.99, 1], [1, 0.99, 1.1], [1.1, 0.98, 0.99], [0.99, 0.98, 0.99], [1, 1, 1]], [null, 85, null, null, null]), // breakeven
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

describe('rule: breakeven only after at least one sale (backtest)', () => {
  it('a close at or below entry before any sale does nothing', () => {
    const t = sim([[1, 0.99, 1], [1, 0.9, 0.95], [0.95, 0.9, 0.96], [0.96, 0.95, 0.97]], [null, null, null, null]);
    expect(kinds(t.legs)).toEqual(['eod', 'moonbag']);
  });
  it('after one sale, a close ≤ entry sells the rest of the 9 parts at the next open', () => {
    const rows: [number, number, number][] = [[1, 0.99, 1], [1, 0.99, 1.2], [1.2, 1.1, 1.15], [1.15, 0.95, 1.0], [0.98, 0.97, 0.99], [0.99, 0.98, 0.99]];
    const t = sim(rows, [null, 85, null, null, null, null]);
    expect(kinds(t.legs)).toEqual(['sell', 'sellAll', 'moonbag']);
    expect(t.legs[1]).toMatchObject({ idx: 4, px: 0.98 }); // close 1.00 ≤ entry at bar 3 → open of bar 4
    expect(t.legs[1].frac).toBeCloseTo(0.8, 12);
  });
});

describe('rule: stop at entry × (1 − stop) on the bar low, no waiting for the close (backtest)', () => {
  it('a low touching −50% sells the rest at the stop price even if the bar closes higher', () => {
    const t = sim([[1, 0.99, 1], [1, 0.5, 0.9], [0.9, 0.89, 0.9]], [null, null, null]);
    expect(kinds(t.legs)).toEqual(['stop', 'moonbag']);
    expect(t.legs[0]).toMatchObject({ idx: 1, px: 0.5 });
    expect(t.legs[0].frac).toBeCloseTo(0.9, 12);
  });
  it('a low just above the stop does not trigger it', () => {
    expect(kinds(sim([[1, 0.99, 1], [1, 0.5001, 0.9], [0.9, 0.89, 0.9]], [null, null, null]).legs)).toEqual(['eod', 'moonbag']);
  });
  it('a gap through the stop fills at the open', () => {
    const t = sim([[1, 0.99, 1], [0.4, 0.35, 0.38], [0.38, 0.37, 0.38]], [null, null, null]);
    expect(t.legs[0]).toMatchObject({ reason: 'gap', px: 0.4 });
  });
  it('the stop is checked before the bar\'s RSI sale', () => {
    const t = sim([[1, 0.99, 1], [1, 0.45, 1.3], [1.3, 1.2, 1.3]], [null, 95, null]);
    expect(kinds(t.legs)).toEqual(['stop', 'moonbag']);
  });
  it('a different stop setting moves the stop', () => {
    const t = sim([[1, 0.99, 1], [1, 0.79, 0.9], [0.9, 0.89, 0.9]], [null, null, null], 0.2);
    expect(t.legs[0]).toMatchObject({ reason: 'stop', px: 0.8 });
  });
});

describe('rule: live exit status follows the button presses (owner, 28 Nov)', () => {
  const B = 900;
  const T0 = 1_699_981_200;
  /** 15m candles from [low, close] pairs; the last one is forming */
  const live = (rows: [number, number][]) => rows.map(([l, c], i) => ({ t: T0 + i * B, o: c, h: c, l, c, v: 1 }));
  const held = (soldT: number[] = []) => ({ entry: 1, entryT: T0 + 30, soldT });
  const rsiAt = (n: number, hot: number[]) => Array.from({ length: n }, (_, i) => (hot.includes(i) ? 85 : 50));

  it('Sell 1/10: an RSI > 80 bar that closed after the last press; several before a press still show one Sell 1/10', () => {
    const cs = live([[0.99, 1], [1, 1.2], [1.1, 1.3], [1.2, 1.4], [1.3, 1.4]]);
    const s = exitStatus(cs, rsiAt(5, [1, 2, 3]), held(), 0.5);
    expect(s.pending).toMatchObject({ kind: 'sell1', t: cs[1].t, rsi: 85 });
    // pressed Sold during bar 4: bars 1–3 closed before the press → nothing pending
    expect(exitStatus(cs, rsiAt(5, [1, 2, 3]), held([cs[4].t + 60]), 0.5).pending).toBeNull();
    // pressed during bar 3: bar 3 closes after the press with RSI > 80 → a new Sell 1/10
    expect(exitStatus(cs, rsiAt(5, [1, 2, 3]), held([cs[3].t + 60]), 0.5).pending).toMatchObject({ kind: 'sell1', t: cs[3].t });
  });
  it('the forming bar\'s RSI never counts (closed bars only)', () => {
    const cs = live([[0.99, 1], [1, 1.1], [1, 1.2]]);
    expect(exitStatus(cs, rsiAt(3, [2]), held(), 0.5).pending).toBeNull();
  });
  it('after 9 presses no Sell 1/10 is shown', () => {
    const cs = live([[0.99, 1.02], [1, 1.5], [1.4, 1.6]]);
    const nine = Array.from({ length: 9 }, () => T0 + 31);
    expect(exitStatus(cs, rsiAt(3, [1]), held(nine), 0.5).pending).toBeNull();
    expect(exitStatus(cs, rsiAt(3, [1]), held(nine), 0.5).sold).toBe(9);
  });
  it('breakeven (Sell All) only once a sale was pressed, and it stays until Closed', () => {
    const cs = live([[0.99, 1.02], [0.95, 0.98], [0.97, 1.05], [1, 1.1]]);
    expect(exitStatus(cs, rsiAt(4, []), held(), 0.5).pending).toBeNull(); // close 0.98 ≤ entry but nothing sold
    expect(exitStatus(cs, rsiAt(4, []), held(), 0.5).breakeven).toBeNull();
    const s = exitStatus(cs, rsiAt(4, []), held([T0 + 60]), 0.5); // pressed Sold during bar 0
    expect(s.pending).toMatchObject({ kind: 'sellAll', t: cs[1].t }); // bar 1 closed ≤ entry after the sale; price back up does not clear it
    expect(s.breakeven).toBe(1);
  });
  it('Stop Hit on the low, the forming bar included, and it stays until Closed; it outranks the others', () => {
    const cs = live([[0.99, 1], [1.1, 1.3], [0.49, 1.2]]);
    expect(exitStatus(cs, rsiAt(3, [1]), held([T0 + 60]), 0.5).pending).toMatchObject({ kind: 'stop', t: cs[2].t });
    expect(exitStatus(live([[0.99, 1], [0.5, 0.9], [0.9, 1.2], [1.2, 1.3]]), rsiAt(4, []), held(), 0.5).pending?.kind).toBe('stop');
    expect(exitStatus(cs, rsiAt(3, []), held(), 0.6).pending).toBeNull(); // stop −60% = 0.4: a low of 0.49 does not reach it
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
      ...TOGGLE_ROWS.map(([, l]) => l), 'Buy below', 'Entry price', '3d / 24h', 'Stop', 'Breakeven', 'Next sell', 'Sell 10%', 'Safety', 'Passed',
      'RSI > 80', 'Drop 15m', 'Watching full', 'Confirm', 'Cancel', 'On', 'Off',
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
    const out = renderSettings(DEFAULT_SETTINGS, null, { save() {}, tg() {}, test() {}, page() {} });
    root.append(...(Array.isArray(out) ? out : [out]).filter((x): x is Node => x instanceof Node));
    expect(root.querySelectorAll('input').length).toBeGreaterThan(0);
    expect(root.textContent).not.toMatch(/ขนาดไม้|USD/);
  });

  it('the chart overlay shows prices and % only', () => {
    const ctx = pickPool(fixture('dex-tokens-pumpswap.json').pairs)!;
    const r: FullResult = {
      ctx, ageH: 120, safety: PASS, tfKey: '15m', stopFrac: 0.5, chart, missing: [], asOf: {},
      verdict: decide(PASS, chart), candleSource: 'geckoterminal', chartScale: null, trade: null, exit: null, watchId: null, closedHere: [], displayUnit: 'price',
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
    expect(DEFAULT_SETTINGS.costPerLegPct).toBe(1.5);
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
