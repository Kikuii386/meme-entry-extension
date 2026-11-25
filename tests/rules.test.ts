// @vitest-environment happy-dom
// Locks the rules agreed for v0.1. If one of these fails, the behaviour changed —
// update SPEC.md together with the test, never the test alone.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { FullResult } from '../src/background/analyze';
import { expandedRows, tableModel } from '../src/content/model';
import { runBacktest, type BtConfig } from '../src/core/backtest';
import { parseGtOhlcv } from '../src/core/candles';
import { MIN_AGE_HOURS, pickTF } from '../src/core/chains';
import { decide } from '../src/core/decide';
import { ladderPlan } from '../src/core/plan';
import { pickPool } from '../src/core/pool';
import { safetyChecks } from '../src/core/safety';
import { DEFAULT_SETTINGS, DEFAULT_STRATEGY, normalizeSettings } from '../src/core/settings';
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

describe('rule: stage 1 = 1.5R net of round-trip cost', () => {
  it('SL −2.9% with 1.5%/leg → stage 1 at +11.9% (±0.1)', () => {
    const p = ladderPlan(1, 0.971 / 0.99, 0, 300, COST, DEFAULT_STRATEGY);
    expect(p.riskFrac).toBeCloseTo(0.029, 6);
    expect(p.netRiskFrac).toBeCloseTo(0.059, 6); // 1R = SL distance + round trip
    expect(Math.abs(p.stage1.gainFrac * 100 - 11.9)).toBeLessThanOrEqual(0.1);
    expect(p.stage1.price).toBeCloseTo(1 + p.stage1.gainFrac, 9);
  });

  it('the backtest sells stage 1 at the same net-1.5R price as the panel plan', () => {
    const t = trade([ENTRY_BAR, bar(E, E * 1.2, E * 1.031, E * 1.035), bar(E * 1.035, E * 1.04, E * 0.5, E * 0.6)]);
    const risk = (E - t.sl) / E;
    expect(t.exits[0].reason).toBe('stage1');
    expect(t.exits[0].px / E - 1).toBeCloseTo(2 * COST + 1.5 * (risk + 2 * COST), 9);
  });
});

describe('rule: after stage 1 the stop never sits below breakeven (entry + round trip)', () => {
  it('uses breakeven when the ATR trail is lower', () => {
    // trail = highestClose − 50×ATR is far below breakeven
    const t = trade(
      [ENTRY_BAR, bar(E, E * 1.2, E * 1.031, E * 1.035), bar(E * 1.035, E * 1.04, E * 1.01, E * 1.02)],
      { strategy: { ...DEFAULT_STRATEGY, trailAtrMult: 50 } },
    );
    expect(t.exits.map((x) => x.reason)).toEqual(['stage1', 'breakeven']);
    expect(t.exits[1].px).toBeCloseTo(BE, 9);
  });

  it('with the default trail, every post-stage-1 exit is at or above breakeven', () => {
    const t = trade([ENTRY_BAR, bar(E, E * 1.2, E * 1.031, E * 1.035), bar(E * 1.035, E * 1.04, E * 0.9, E * 0.95)]);
    expect(t.exits[0].reason).toBe('stage1');
    for (const x of t.exits.slice(1)) expect(x.px).toBeGreaterThanOrEqual(BE - 1e-12);
  });
});

describe('rule: one bar touching both SL and a target counts as SL', () => {
  it('before stage 1: SL, no stage-1 sale', () => {
    const t = trade([ENTRY_BAR, bar(E, E * 1.5, E * 0.5, E)]);
    expect(t.exits).toHaveLength(1);
    expect(t.exits[0]).toMatchObject({ reason: 'stop', frac: 1 });
    expect(t.exits[0].px).toBeCloseTo(t.sl, 9);
  });

  it('after stage 1: breakeven stop beats stage 2 in the same bar', () => {
    const t = trade([ENTRY_BAR, bar(E, E * 1.2, E * 1.031, E * 1.035), bar(E * 1.035, E * 1.5, E * 1.0, E * 1.2)]);
    expect(t.exits.map((x) => x.reason)).toEqual(['stage1', 'breakeven']);
  });
});

describe('rule: a moved stop applies from the next bar, not the bar that moved it', () => {
  it('breakeven set by the stage-1 bar is not hit inside that bar', () => {
    // stage-1 bar dips to entry (below breakeven, above the first SL)
    const t = trade([ENTRY_BAR, bar(E, E * 1.2, E * 1.0, E * 1.1), bar(E * 1.1, E * 1.12, E * 1.02, E * 1.05)],
      { strategy: { ...DEFAULT_STRATEGY, trailAtrMult: 50 } });
    expect(t.exits.map((x) => x.reason)).toEqual(['stage1', 'breakeven']);
    expect(t.exits[1].idx).toBe(t.exits[0].idx + 1);
  });

  it('a trail raised by a bar close is only checked from the following bar', () => {
    // tight trail: after the stage-1 bar closes at 1.1, the trail sits just under 1.1
    const t = trade([ENTRY_BAR, bar(E, E * 1.2, E * 1.0, E * 1.1), bar(E * 1.1, E * 1.12, E * 1.02, E * 1.05)],
      { strategy: { ...DEFAULT_STRATEGY, trailAtrMult: 0.1 } });
    expect(t.exits.map((x) => x.reason)).toEqual(['stage1', 'trail']);
    expect(t.exits[1].idx).toBe(t.exits[0].idx + 1);
    expect(t.exits[1].px).toBeGreaterThan(E * 1.05);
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
