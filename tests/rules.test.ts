// @vitest-environment happy-dom
// Locks the rules agreed for v0.1. If one of these fails, the behaviour changed —
// update SPEC.md together with the test, never the test alone.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { FullResult } from '../src/background/analyze';
import { expandedRows, tableModel } from '../src/content/model';
import { LADDER3, MIN_TRADES, netReturn, runBacktest, type BtConfig } from '../src/core/backtest';
import { parseGtOhlcv } from '../src/core/candles';
import { MIN_AGE_HOURS, pickTF } from '../src/core/chains';
import { decide } from '../src/core/decide';
import { ladderPlan, trailK } from '../src/core/plan';
import { pickPool } from '../src/core/pool';
import { safetyChecks } from '../src/core/safety';
import { DEFAULT_SETTINGS, DEFAULT_STRATEGY, ladderProblem, ladderSum, normalizeSettings } from '../src/core/settings';
import { analyzeChart } from '../src/core/strategy';
import type { CheckItem, DexPair, PoolContext } from '../src/core/types';
import { renderSettingsTab } from '../src/popup/settingsTab';
import { bar, fixture, lastClose, pullbackSeries, scenario } from './helpers';

const COST = 0.015; // 1.5% per leg
const cfg = (over: Partial<BtConfig> = {}): BtConfig => ({
  tfSec: 300, costPerLegFrac: COST, latencyBars: 0, strategy: DEFAULT_STRATEGY, randomRuns: 50, seed: 1, ...over,
});
/** the one ladder trade of a scripted scenario */
const trade = (bars: ReturnType<typeof bar>[], over: Partial<BtConfig> = {}) => {
  const ts = runBacktest(scenario(bars), cfg(over)).results[0].trades;
  expect(ts).toHaveLength(1);
  return ts[0];
};
const E = lastClose() * 1.001; // entry bar open → fill price
const ENTRY_BAR = bar(E, E * 1.01, E * 0.995, E);
const BE = E * (1 + 2 * COST); // breakeven = entry + round-trip cost

/** T(r) for the scenario's trade: needs the SL the backtest chose (it depends on the pullback low / ATR) */
const targetPx = (sl: number, r: number) => E * (1 + 2 * COST + r * ((E - sl) / E + 2 * COST));
/** run once on a flat bar to learn the trade's SL */
const slOf = () => trade([ENTRY_BAR, bar(E, E * 1.001, E * 0.999, E)], { strategy: { ...DEFAULT_STRATEGY, timeStopHours: 300 / 3600 } }).sl;
const SL = slOf();
const T = (r: number) => targetPx(SL, r);
const rungs = (t: ReturnType<typeof trade>) => t.exits.map((x) => (x.reason === 'target' ? `T${x.n}` : x.reason));

describe('rule: 9-piece R ladder — defaults', () => {
  it('20% at 1.5R, then 10% at 2.5R, 4R, 6R, 9R, 12R, 18R, 25R, and a 10% moonbag — 100% in total', () => {
    expect(DEFAULT_STRATEGY.ladder).toEqual([
      { r: 1.5, frac: 0.2 }, { r: 2.5, frac: 0.1 }, { r: 4, frac: 0.1 }, { r: 6, frac: 0.1 },
      { r: 9, frac: 0.1 }, { r: 12, frac: 0.1 }, { r: 18, frac: 0.1 }, { r: 25, frac: 0.1 },
    ]);
    expect(DEFAULT_STRATEGY.moonbagFrac).toBe(0.1);
    expect(ladderSum(DEFAULT_STRATEGY.ladder, DEFAULT_STRATEGY.moonbagFrac)).toBeCloseTo(1, 12);
    expect(DEFAULT_STRATEGY.moonbagDrawdown).toBe(0.5);
    expect([DEFAULT_STRATEGY.trailAtrMult, DEFAULT_STRATEGY.trailAtrMultHot, DEFAULT_STRATEGY.hotRsi]).toEqual([3, 2, 85]);
    expect(DEFAULT_STRATEGY.timeStopHours).toBe(24);
  });
});

describe('rule: every target is a net gain of r × R after the round trip (R = SL distance + round trip)', () => {
  it('SL −2.9% with 1.5%/leg → T1 at +11.9% (±0.1)', () => {
    const p = ladderPlan(1, 0.971 / 0.99, 0, 300, COST, DEFAULT_STRATEGY);
    expect(p.riskFrac).toBeCloseTo(0.029, 6);
    expect(p.netRiskFrac).toBeCloseTo(0.059, 6); // 1R = SL distance + round trip
    expect(Math.abs(p.targets[0].gainFrac * 100 - 11.9)).toBeLessThanOrEqual(0.1);
    expect(p.targets[0].price).toBeCloseTo(1 + p.targets[0].gainFrac, 9);
  });

  it('T1…T8 all follow the same formula, and the net return of selling there is r × R', () => {
    const p = ladderPlan(1, 0.95, 0.02, 300, COST, DEFAULT_STRATEGY);
    expect(p.targets.map((t) => t.n)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    for (const t of p.targets) {
      expect(t.gainFrac).toBeCloseTo(2 * COST + t.r * p.netRiskFrac, 12);
      // the round trip is added once (as since v0.1) — selling there nets r × R minus the cost on the gain itself
      const net = netReturn(1, [{ px: t.price, frac: 1 }], COST);
      expect(net).toBeLessThanOrEqual(t.r * p.netRiskFrac + 1e-12);
      expect(net).toBeGreaterThan(t.r * p.netRiskFrac - 2 * COST * t.gainFrac - 1e-12);
    }
  });

  it('the backtest sells T1 at the same price as the live plan', () => {
    const t = trade([ENTRY_BAR, bar(E, T(1.6), E * 1.031, E * 1.035), bar(E * 1.035, E * 1.04, E * 0.4, E * 0.45)]);
    expect(rungs(t)[0]).toBe('T1');
    expect(t.exits[0].frac).toBeCloseTo(0.2, 12);
    expect(t.exits[0].px).toBeCloseTo(T(1.5), 9);
  });
});

describe('rule: after T1 — breakeven floor, trail with k = 3 (2 when RSI > 85), moonbag kept', () => {
  it('rungs 2–8 stop at breakeven (entry + round trip) when the ATR trail is lower; the moonbag is not sold', () => {
    const t = trade(
      [ENTRY_BAR, bar(E, T(1.6), E * 1.031, E * 1.035), bar(E * 1.035, E * 1.04, E * 1.01, E * 1.02)],
      { strategy: { ...DEFAULT_STRATEGY, trailAtrMult: 50 } },
    );
    expect(rungs(t)).toEqual(['T1', 'breakeven', 'eod']);
    expect(t.exits[1].px).toBeCloseTo(BE, 9);
    expect(t.exits[1].frac).toBeCloseTo(0.7, 12); // every unsold rung (2–8)
    expect(t.exits[2].frac).toBeCloseTo(0.1, 12); // the moonbag rides on
    expect(t.open).toBe(true);
  });

  it('with the default trail, every post-T1 rung exit is at or above breakeven', () => {
    const t = trade([ENTRY_BAR, bar(E, T(1.6), E * 1.031, E * 1.035), bar(E * 1.035, E * 1.04, E * 0.9, E * 0.95)]);
    expect(rungs(t)[0]).toBe('T1');
    for (const x of t.exits.slice(1).filter((x) => x.reason !== 'moonbag' && x.reason !== 'eod')) expect(x.px).toBeGreaterThanOrEqual(BE - 1e-12);
  });

  it('several rungs fill in one bar; the trail then sells the rest but not the moonbag', () => {
    const up = bar(E, T(4.2), E * 1.05, T(4.1)); // T1, T2, T3 in one bar
    const t = trade([ENTRY_BAR, up, bar(T(4.1), T(4.1), E * 1.03, E * 1.05)], { strategy: { ...DEFAULT_STRATEGY, trailAtrMult: 0.5 } });
    expect(rungs(t)).toEqual(['T1', 'T2', 'T3', 'trail', 'eod']);
    expect(t.exits[3].frac).toBeCloseTo(0.5, 12); // T4…T8
    expect(t.exits[4].frac).toBeCloseTo(0.1, 12);
  });

  it('moonbag stop = highest close − 50%', () => {
    const hi = T(4.1);
    const t = trade([ENTRY_BAR, bar(E, T(1.6), E * 1.05, hi), bar(hi, hi, hi * 0.45, hi * 0.46)], { strategy: { ...DEFAULT_STRATEGY, trailAtrMult: 0.5 } });
    const moon = t.exits.find((x) => x.reason === 'moonbag')!;
    expect(moon.frac).toBeCloseTo(0.1, 12);
    expect(moon.px).toBeCloseTo(hi * 0.5, 9);
  });

  it('k is 3 normally and 2 when RSI(14) > 85 (a tighter trail exits higher)', () => {
    expect(trailK(ladderPlan(1, 0.95, 0.02, 300, COST, DEFAULT_STRATEGY), 85)).toBe(3);
    expect(trailK(ladderPlan(1, 0.95, 0.02, 300, COST, DEFAULT_STRATEGY), 85.1)).toBe(2);
    expect(trailK(ladderPlan(1, 0.95, 0.02, 300, COST, DEFAULT_STRATEGY), null)).toBe(3);
    const path = [ENTRY_BAR, bar(E, T(1.6), E * 1.05, T(1.55)), bar(T(1.55), T(1.7), T(1.5), T(1.68)), bar(T(1.68), T(1.69), E * 1.035, E * 1.04)];
    const cold = trade(path, { strategy: { ...DEFAULT_STRATEGY, hotRsi: 100 } });
    const hot = trade(path, { strategy: { ...DEFAULT_STRATEGY, hotRsi: 0 } }); // every bar counts as RSI > threshold
    const px = (t: ReturnType<typeof trade>) => t.exits.find((x) => x.reason === 'trail' || x.reason === 'breakeven')!.px;
    expect(px(hot)).toBeGreaterThan(px(cold));
  });
});

describe('rule: time stop — T1 not reached within 24 h → sell everything', () => {
  it('sells all pieces, moonbag included, at the close of bar 288 (5m)', () => {
    const flat = Array.from({ length: 300 }, () => bar(E, E * 1.005, E * 0.995, E));
    const t = trade(flat);
    expect(t.exits.every((x) => x.reason === 'time')).toBe(true);
    expect(t.exits.reduce((a, x) => a + x.frac, 0)).toBeCloseTo(1, 12);
    expect(t.exitIdx - t.entryIdx + 1).toBe(288);
  });
});

describe('rule: one bar touching both SL and a target counts as SL', () => {
  it('before T1: SL on the whole position (moonbag too), no T1 sale', () => {
    const t = trade([ENTRY_BAR, bar(E, E * 1.5, E * 0.5, E)]);
    expect(t.exits.every((x) => x.reason === 'stop')).toBe(true);
    expect(t.exits.reduce((a, x) => a + x.frac, 0)).toBeCloseTo(1, 12);
    expect(t.exits[0].px).toBeCloseTo(t.sl, 9);
  });

  it('after T1: the breakeven stop beats T2 in the same bar', () => {
    const t = trade([ENTRY_BAR, bar(E, T(1.6), E * 1.031, E * 1.035), bar(E * 1.035, T(3), E * 1.0, E * 1.2)],
      { strategy: { ...DEFAULT_STRATEGY, trailAtrMult: 50 } });
    expect(rungs(t).slice(0, 2)).toEqual(['T1', 'breakeven']);
  });
});

describe('rule: a moved stop applies from the next bar, not the bar that moved it', () => {
  it('breakeven set by the T1 bar is not hit inside that bar', () => {
    // T1 bar dips to entry (below breakeven, above the first SL)
    const t = trade([ENTRY_BAR, bar(E, T(1.6), E * 1.0, E * 1.1), bar(E * 1.1, E * 1.12, E * 1.02, E * 1.05)],
      { strategy: { ...DEFAULT_STRATEGY, trailAtrMult: 50 } });
    expect(rungs(t).slice(0, 2)).toEqual(['T1', 'breakeven']);
    expect(t.exits[1].idx).toBe(t.exits[0].idx + 1);
  });

  it('a trail raised by a bar close is only checked from the following bar', () => {
    const t = trade([ENTRY_BAR, bar(E, T(1.6), E * 1.0, E * 1.1), bar(E * 1.1, E * 1.12, E * 1.02, E * 1.05)],
      { strategy: { ...DEFAULT_STRATEGY, trailAtrMult: 0.1 } });
    expect(rungs(t).slice(0, 2)).toEqual(['T1', 'trail']);
    expect(t.exits[1].idx).toBe(t.exits[0].idx + 1);
    expect(t.exits[1].px).toBeGreaterThan(E * 1.05);
  });
});

describe('rule: ladder settings must add up to 100%', () => {
  it('8 rungs, R rising, total (moonbag included) = 100% — anything else is refused', () => {
    const L = DEFAULT_STRATEGY.ladder;
    expect(ladderProblem(L, 0.1)).toBeNull();
    expect(ladderProblem(L, 0.2)).toMatch(/100%/);
    expect(ladderProblem(L.slice(0, 7), 0.2)).toMatch(/8/);
    expect(ladderProblem([{ r: 3, frac: 0.2 }, ...L.slice(1)], 0.1)).toMatch(/เพิ่มขึ้น/);
    expect(ladderProblem(L.map((x, i) => (i === 0 ? { ...x, frac: -0.1 } : x)), 0.4)).toMatch(/ติดลบ/);
  });

  it('a stored ladder that breaks the rules falls back to the default (never a half-edited ladder)', () => {
    const bad = normalizeSettings({ strategy: { ladder: DEFAULT_STRATEGY.ladder.map((x) => ({ ...x, frac: 0.2 })), moonbagFrac: 0.1 } });
    expect(bad.strategy.ladder).toEqual(DEFAULT_STRATEGY.ladder);
    const custom = DEFAULT_STRATEGY.ladder.map((x, i) => (i === 0 ? { r: 1, frac: 0.25 } : x));
    const ok = normalizeSettings({ strategy: { ladder: custom, moonbagFrac: 0.05 } });
    expect(ok.strategy.ladder[0]).toEqual({ r: 1, frac: 0.25 });
    expect(ok.strategy.moonbagFrac).toBe(0.05);
  });
});

describe('rule: backtest compares the 9-piece ladder with the old 3-stage ladder, fixed TP and random; ≥ 30 trades to conclude', () => {
  it('reports ladder 9 (main), ladder 3, TP 1.5R / 3R, breakout and a random baseline', () => {
    const r = runBacktest(parseGtOhlcv(fixture('gt-ohlcv-pumpswap-15m.json')), cfg({ tfSec: 900 }));
    expect(r.results.map((x) => x.key)).toEqual(['ladder', 'ladder3', 'fixedTp', 'breakout']);
    expect(r.random).not.toBeNull();
  });

  it('the old 3-stage ladder keeps its own fixed rules: ⅓ at 1.5R net, ⅓ at +30%, trail 3 ATR', () => {
    expect(LADDER3).toEqual({ stage1R: 1.5, stage1Frac: 1 / 3, stage2Gain: 0.3, stage2Frac: 1 / 3, trailAtrMult: 3 });
  });

  it(`fewer than ${MIN_TRADES} trades → no conclusion`, () => {
    expect(MIN_TRADES).toBe(30);
    const r = runBacktest(parseGtOhlcv(fixture('gt-ohlcv-pumpswap-15m.json')), cfg({ tfSec: 900 }));
    const n = r.results[0].stats.trades;
    if (n > 0 && n < MIN_TRADES) expect(r.verdict).toContain(`ต้อง ≥ ${MIN_TRADES}`);
  });
});

// ---------- verdicts ----------

function mkPair(over: Partial<DexPair> = {}): DexPair {
  return {
    chainId: 'solana', dexId: 'pumpswap', pairAddress: 'POOL1111111111111111111111111111111',
    baseToken: { address: 'TOKEN111111111111111111111111111111', name: 'T', symbol: 'T' },
    priceUsd: '0.001', txns: { h24: { buys: 500, sells: 400 }, h1: { buys: 20, sells: 20 } },
    liquidity: { usd: 50_000 }, marketCap: 300_000, pairCreatedAt: Date.now() - 48 * 3.6e6,
    info: { socials: [{ type: 'twitter', url: 'https://x.com/t' }] },
    ...over,
  };
}
const ctxOf = (pair: DexPair): PoolContext => ({ pair, totalLiq: pair.liquidity?.usd || 0, poolCount: 1, others: 0 });
const cleanHp = { data: { honeypotResult: { isHoneypot: false }, simulationResult: { buyTax: 0, sellTax: 0 } } };
const cleanRug = (markets: unknown[]) => ({
  full: true,
  data: { mintAuthority: null, freezeAuthority: null, rugged: false, risks: [], topHolders: [{ address: 'H1', pct: 3 }], markets },
}) as Parameters<typeof safetyChecks>[1];

const series = pullbackSeries();
const chart = analyzeChart(series, '5m', { nowSec: series[series.length - 1].t + 60, costPerLegFrac: COST });
const PASS: CheckItem[] = [{ label: 'ok', status: 'pass', detail: '' }];
const lpUnknownOnly = (items: CheckItem[]) =>
  items.map((x) => (x.label === 'LP ล็อก / เผา' ? x : { ...x, status: 'pass' as const }));

describe('rule: EVM coins and concentrated pools top out at 🟡', () => {
  it('the test chart is a clean setup (✅ with all checks passing)', () => {
    expect(chart.setup).toBeTruthy();
    expect(decide(PASS, chart, 48, []).cls).toBe('go');
  });

  it.each(['ethereum', 'bsc', 'base'])('EVM (%s): LP is ❔ and the best verdict is 🟡', (chainId) => {
    const items = safetyChecks(ctxOf(mkPair({ chainId, dexId: 'uniswap' })), null, cleanHp, 48);
    expect(items.find((x) => x.label === 'LP ล็อก / เผา')?.status).toBe('unknown');
    expect(decide(items, chart, 48, []).cls).toBe('caution');
    // even if every other check passed
    expect(decide(lpUnknownOnly(items), chart, 48, []).cls).toBe('caution');
  });

  it.each([
    ['orca', ['wp']],
    ['meteora', ['DLMM']],
    ['raydium', ['CLMM']],
    ['meteora', ['DYN2']],
  ])('concentrated pool (%s %s): LP is ❔ and the best verdict is 🟡', (dexId, labels) => {
    const items = safetyChecks(ctxOf(mkPair({ dexId, labels })), cleanRug([]), null, 48);
    expect(items.find((x) => x.label === 'LP ล็อก / เผา')?.status).toBe('unknown');
    expect(decide(lpUnknownOnly(items), chart, 48, []).cls).toBe('caution');
  });

  it('🟡 title says caution, not a position size', () => {
    expect(decide([{ label: 'LP', status: 'unknown', detail: '' }], chart, 48, []).title).toBe('🟡 เข้าได้ — มีข้อควรระวัง');
  });
});

describe('rule: pool younger than 2h → ⏳ always', () => {
  it.each([0, 0.5, 1, 1.99])('age %sh with a clean setup → ⏳', (ageH) => {
    expect(decide(PASS, chart, ageH, []).cls).toBe('wait');
    expect(decide([{ label: 'x', status: 'warn', detail: '' }], chart, ageH, []).cls).toBe('wait');
  });
  it('never ✅/🟡 under 2h (a safety fail still shows ❌)', () => {
    for (const ageH of [0, 1, 1.99]) {
      expect(['go', 'caution']).not.toContain(decide(PASS, chart, ageH, []).cls);
      expect(decide([{ label: 'x', status: 'fail', detail: '' }], chart, ageH, []).cls).toBe('no');
    }
  });
  it('the boundary is exactly 2h, and auto TF fetches no chart below it', () => {
    expect(MIN_AGE_HOURS).toBe(2);
    expect(decide(PASS, chart, 2, []).cls).toBe('go');
    expect(pickTF(1.99)).toBeNull();
    expect(pickTF(2)).not.toBeNull();
  });
});

// ---------- no position size anywhere ----------

describe('rule: no position size / money-per-trade, no "Liquidity เทียบขนาดไม้" check', () => {
  it('settings have no position size, and stale stored values are dropped', () => {
    expect(Object.keys(DEFAULT_SETTINGS)).not.toContain('positionUsd');
    expect(Object.keys(normalizeSettings({ positionUsd: 500 }))).not.toContain('positionUsd');
  });

  it('the plan is in % and R only', () => {
    const p = ladderPlan(1, 0.95, 0.02, 300, COST, DEFAULT_STRATEGY);
    for (const k of Object.keys(p)) expect(k).not.toMatch(/usd|size/i);
  });

  it('the safety checklist has no liquidity-vs-position check (the $5K floor stays)', () => {
    const items = safetyChecks(ctxOf(mkPair({ liquidity: { usd: 6000 } })), cleanRug([]), null, 48);
    expect(items.map((x) => x.label).join('|')).not.toContain('ขนาดไม้');
    expect(items.find((x) => x.label === 'สภาพคล่อง')?.status).toBe('pass');
    const thin = safetyChecks(ctxOf(mkPair({ liquidity: { usd: 4999 } })), cleanRug([]), null, 48);
    expect(thin.find((x) => x.label === 'สภาพคล่อง')?.status).toBe('fail');
  });

  it('the settings tab has no position-size field', () => {
    const root = document.createElement('div');
    const out = renderSettingsTab(DEFAULT_SETTINGS, async () => {});
    root.append(...(Array.isArray(out) ? out : [out]).filter((x): x is Node => x instanceof Node));
    expect(root.querySelectorAll('input').length).toBeGreaterThan(0);
    expect(root.textContent).not.toMatch(/ขนาดไม้|USD/);
  });

  it('the chart overlay shows loss in % / R only, and a far SL is only a "Stop distance Over 30%" warning', () => {
    const ctx = pickPool(fixture('dex-tokens-pumpswap.json').pairs)!;
    const far = { ...chart, plan: ladderPlan(1, 0.5, 0.05, 300, COST, DEFAULT_STRATEGY) };
    const r: FullResult = {
      ctx, ageH: 48, safety: PASS, tfKey: '5m', tfAuto: true, chart: far, mflags: [], mflagShort: [], missing: [], asOf: {},
      verdict: decide(PASS, chart, 48, []), candleSource: 'geckoterminal', chartScale: null,
    };
    const rows = [...tableModel(r).rows, ...expandedRows(r)];
    const text = rows.map((x) => `${x.label} ${x.value} ${x.extra ?? ''}`).join('\n');
    expect(rows.find((x) => x.label === 'Stop')?.extra).toBe('\u221250.5%');
    expect(text).toMatch(/1R with costs \u2212\d+\.\d%/);
    expect(rows.find((x) => x.label === 'Stop distance')?.value).toBe('Over 30%');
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
    const r = runBacktest(pullbackSeries(), cfg());
    expect(r.legCostPct).toBe(COST * 100);
    expect(r.warnings.join(' ')).toContain('ยังไม่รวม slippage ตามขนาดไม้');
    expect(DEFAULT_SETTINGS.costPerLegPct).toBe(1.5);
  });
});

// ---------- random baseline ----------

describe('rule: random baseline is reproducible from its seed', () => {
  const cs = parseGtOhlcv(fixture('gt-ohlcv-pumpswap-15m.json'));
  const run = (seed: number) => runBacktest(cs, cfg({ tfSec: 900, seed, randomRuns: 100 })).random;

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
    const noSeed = () => runBacktest(cs, { ...cfg({ tfSec: 900, randomRuns: 100 }), seed: undefined }).random;
    expect(noSeed()).toEqual(noSeed());
    expect(noSeed()).toEqual(run(42));
  });
});
