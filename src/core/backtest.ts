// Single-coin backtest of the Pullback Ladder vs baselines (SPEC §7).
// Question answered: is the mean net return per trade positive after costs — and
// does it beat random entries under the same filters? (Not: what is the win rate.)
//
// Execution model
//  - signal on closed bar i → fill at open of bar i + 1 + latencyBars
//  - stops fill at the stop price, or at the open when the bar gaps through it
//  - targets fill at the target, or at the open when the bar gaps above it
//  - within one bar the stop is checked before targets (conservative); a stop
//    raised by a fill (breakeven) or by the trail applies from the next bar
//  - one position at a time; costs per leg = base cost + price impact ≈ 2·size/liquidity

import { mean } from './indicators';
import { ladderPlan } from './plan';
import type { StrategyParams } from './settings';
import { computeIndicators, evaluateBar, MIN_BARS, type Indicators } from './strategy';
import type { Candle } from './types';

export interface BtConfig {
  tfSec: number;
  costPerLegFrac: number;
  positionUsd: number;
  /** pool liquidity (USD) used for price impact — today's value, not historical */
  liquidityUsd: number;
  latencyBars: number;
  strategy: StrategyParams;
  randomRuns?: number;
  seed?: number;
}

export type ExitReason = 'stop' | 'gap' | 'stage1' | 'stage2' | 'tp1' | 'tp2' | 'trail' | 'breakeven' | 'time' | 'eod';

export interface Trade {
  signalIdx: number;
  entryIdx: number;
  exitIdx: number;
  /** entry bar open time (unix s) */
  entryT: number;
  entryPx: number;
  sl: number;
  /** net return on the position after costs (fraction) */
  ret: number;
  /** ret / initial net risk (incl. round-trip costs) */
  r: number;
  exits: { idx: number; px: number; frac: number; reason: ExitReason }[];
  open: boolean;
}

export interface BtStats {
  trades: number;
  /** mean net return per trade, % */
  avgPct: number;
  medianPct: number;
  avgR: number;
  winRate: number;
  /** null when there are no losing trades */
  profitFactor: number | null;
  /** max drawdown of the cumulative per-trade % (fixed size), in % of position */
  maxDDPct: number;
  totalPct: number;
}

export interface BtResult {
  key: 'ladder' | 'fixedTp' | 'breakout';
  short: string;
  name: string;
  stats: BtStats;
  trades: Trade[];
}

export interface RandomBaseline {
  runs: number;
  /** runs that produced at least one trade */
  validRuns: number;
  meanAvgPct: number;
  p5: number;
  p50: number;
  p95: number;
  /** share of random runs whose mean %/trade ≥ the ladder's — lower is better for the ladder */
  beatShare: number | null;
}

export interface BacktestReport {
  bars: number;
  from: number;
  to: number;
  tfSec: number;
  legCostPct: number;
  impactPct: number;
  results: BtResult[];
  random: RandomBaseline | null;
  verdict: string;
  warnings: string[];
}

// ---------- helpers ----------

export function legCost(cfg: Pick<BtConfig, 'costPerLegFrac' | 'positionUsd' | 'liquidityUsd'>): { total: number; impact: number } {
  const impact = cfg.liquidityUsd > 0 ? Math.min(0.5, (2 * cfg.positionUsd) / cfg.liquidityUsd) : 0;
  return { total: cfg.costPerLegFrac + impact, impact };
}

/** Net return of a position bought at entryPx and sold in legs, with cost c per leg. */
export function netReturn(entryPx: number, legs: { px: number; frac: number }[], c: number): number {
  const proceeds = legs.reduce((a, l) => a + l.frac * l.px * (1 - c), 0);
  return proceeds / (entryPx * (1 + c)) - 1;
}

/** mulberry32 — small deterministic PRNG for reproducible random baselines */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function stats(trades: Trade[]): BtStats {
  const rets = trades.map((t) => t.ret * 100);
  const n = rets.length;
  if (!n) return { trades: 0, avgPct: 0, medianPct: 0, avgR: 0, winRate: 0, profitFactor: null, maxDDPct: 0, totalPct: 0 };
  const sorted = rets.slice().sort((a, b) => a - b);
  const median = n % 2 ? sorted[(n - 1) / 2] : (sorted[n / 2 - 1] + sorted[n / 2]) / 2;
  const wins = rets.filter((x) => x > 0);
  const losses = rets.filter((x) => x <= 0);
  const lossSum = -losses.reduce((a, b) => a + b, 0);
  let eq = 0, peak = 0, dd = 0;
  for (const r of rets) {
    eq += r;
    peak = Math.max(peak, eq);
    dd = Math.max(dd, peak - eq);
  }
  return {
    trades: n,
    avgPct: mean(rets),
    medianPct: median,
    avgR: mean(trades.map((t) => t.r)),
    winRate: wins.length / n,
    profitFactor: lossSum > 0 ? wins.reduce((a, b) => a + b, 0) / lossSum : null,
    maxDDPct: dd,
    totalPct: eq,
  };
}

// ---------- exit models ----------

interface Position {
  signalIdx: number;
  entryIdx: number;
  entryPx: number;
  zoneLow: number;
}

/** Hybrid ladder: SL → stage 1 (⅓, then SL to breakeven) → stage 2 (⅓) → ATR trail; time stop before stage 1. */
function simulateLadder(ind: Indicators, pos: Position, cfg: BtConfig, c: number): Trade {
  const { o, h, l, c: close, atr } = ind;
  const p = cfg.strategy;
  const atr0 = atr[pos.signalIdx] ?? 0;
  const plan = ladderPlan(pos.entryPx, pos.zoneLow, atr0, cfg.tfSec, cfg.positionUsd, cfg.costPerLegFrac, p);
  // stage-1 target uses the *effective* round trip incl. impact
  const rt = 2 * c;
  const netRisk = plan.riskFrac + rt;
  const s1 = pos.entryPx * (1 + rt + p.stage1R * netRisk);
  const s2 = (s1 / pos.entryPx - 1) < p.stage2Gain ? pos.entryPx * (1 + p.stage2Gain) : null;
  const be = pos.entryPx * (1 + rt);

  const exits: Trade['exits'] = [];
  let rem = 1, stop = plan.sl, stage1 = false, stage2 = s2 == null, hiClose = pos.entryPx;
  let stopReason: ExitReason = 'stop';
  let j = pos.entryIdx;
  const n = close.length;
  const sell = (frac: number, px: number, reason: ExitReason) => {
    const f = Math.min(frac, rem);
    if (f <= 0) return;
    exits.push({ idx: j, px, frac: f, reason });
    rem -= f;
  };
  for (; j < n && rem > 1e-9; j++) {
    if (o[j] <= stop) { sell(rem, o[j], j === pos.entryIdx ? 'stop' : 'gap'); break; }
    if (l[j] <= stop) { sell(rem, stop, stopReason); break; }
    if (!stage1 && h[j] >= s1) {
      sell(p.stage1Frac, Math.max(s1, o[j]), 'stage1');
      stage1 = true;
      if (be > stop) { stop = be; stopReason = 'breakeven'; }
    }
    if (stage1 && !stage2 && s2 != null && h[j] >= s2) {
      sell(p.stage2Frac, Math.max(s2, o[j]), 'stage2');
      stage2 = true;
    }
    if (rem <= 1e-9) break;
    if (stage1) {
      hiClose = Math.max(hiClose, close[j]);
      const trail = hiClose - p.trailAtrMult * (atr[j] ?? atr0);
      if (trail > stop) { stop = trail; stopReason = 'trail'; }
    } else if (j - pos.entryIdx + 1 >= plan.timeStopBars) {
      sell(rem, close[j], 'time');
      break;
    }
  }
  const open = rem > 1e-9;
  if (open) {
    j = n - 1;
    sell(rem, close[n - 1], 'eod');
  }
  const ret = netReturn(pos.entryPx, exits, c);
  return { signalIdx: pos.signalIdx, entryIdx: pos.entryIdx, exitIdx: Math.min(j, n - 1), entryT: ind.t[pos.entryIdx], entryPx: pos.entryPx, sl: plan.sl, ret, r: ret / netRisk, exits, open };
}

/** The original app's plan: SL under the zone −1%, half at 1.5R, SL to entry, rest at 3R (gross R, no time stop). */
function simulateFixedTp(ind: Indicators, pos: Position, c: number): Trade {
  const { o, h, l, c: close } = ind;
  let sl = pos.zoneLow * 0.99;
  if (!(sl < pos.entryPx)) sl = pos.entryPx * 0.85;
  const risk = pos.entryPx - sl;
  const tp1 = pos.entryPx + 1.5 * risk, tp2 = pos.entryPx + 3 * risk;
  const exits: Trade['exits'] = [];
  let rem = 1, stop = sl, hit1 = false, j = pos.entryIdx;
  const n = close.length;
  for (; j < n && rem > 1e-9; j++) {
    if (o[j] <= stop) { exits.push({ idx: j, px: o[j], frac: rem, reason: 'gap' }); rem = 0; break; }
    if (l[j] <= stop) { exits.push({ idx: j, px: stop, frac: rem, reason: hit1 ? 'breakeven' : 'stop' }); rem = 0; break; }
    if (!hit1 && h[j] >= tp1) { exits.push({ idx: j, px: Math.max(tp1, o[j]), frac: 0.5, reason: 'tp1' }); rem -= 0.5; hit1 = true; stop = pos.entryPx; }
    if (hit1 && h[j] >= tp2) { exits.push({ idx: j, px: Math.max(tp2, o[j]), frac: rem, reason: 'tp2' }); rem = 0; break; }
  }
  const open = rem > 1e-9;
  if (open) { j = n - 1; exits.push({ idx: j, px: close[n - 1], frac: rem, reason: 'eod' }); }
  const ret = netReturn(pos.entryPx, exits, c);
  const netRisk = risk / pos.entryPx + 2 * c;
  return { signalIdx: pos.signalIdx, entryIdx: pos.entryIdx, exitIdx: Math.min(j, n - 1), entryT: ind.t[pos.entryIdx], entryPx: pos.entryPx, sl, ret, r: ret / netRisk, exits, open };
}

// ---------- runners ----------

type SignalFn = (i: number) => { go: boolean; zoneLow: number };
type ExitFn = (pos: Position) => Trade;

function walk(ind: Indicators, cfg: BtConfig, signal: SignalFn, exit: ExitFn): Trade[] {
  const n = ind.c.length;
  const trades: Trade[] = [];
  // only closed bars: the last candle may still be forming
  for (let i = MIN_BARS - 1; i < n - 1; i++) {
    const s = signal(i);
    if (!s.go) continue;
    const e = i + 1 + cfg.latencyBars;
    if (e >= n - 1) break;
    const t = exit({ signalIdx: i, entryIdx: e, entryPx: ind.o[e], zoneLow: s.zoneLow });
    trades.push(t);
    i = t.exitIdx; // flat until the exit bar closes
  }
  return trades;
}

const zoneLowAt = (ind: Indicators, i: number) => Math.min(...ind.l.slice(Math.max(0, i - 2), i + 1));

export function runBacktest(cs: Candle[], cfg: BtConfig): BacktestReport {
  const ind = computeIndicators(cs);
  const n = cs.length;
  const { total: c, impact } = legCost(cfg);
  const evals = ind.c.map((_, i) => (i >= MIN_BARS - 1 ? evaluateBar(ind, i, cfg.strategy) : null));
  const ladderExit: ExitFn = (pos) => simulateLadder(ind, pos, cfg, c);

  const pullback: SignalFn = (i) => ({ go: !!evals[i]?.entry && !evals[i]!.waits.length, zoneLow: evals[i]?.zoneLow ?? 0 });
  const breakout: SignalFn = (i) => {
    const lvl = Math.max(...ind.h.slice(i - 20, i));
    const avgV = mean(ind.v.slice(i - 20, i));
    return { go: ind.c[i] > lvl && avgV > 0 && ind.v[i] >= 2.5 * avgV, zoneLow: zoneLowAt(ind, i) };
  };

  const ladder = walk(ind, cfg, pullback, ladderExit);
  const results: BtResult[] = [
    { key: 'ladder', short: 'Ladder ★', name: 'Pullback + ทางออก ladder (กลยุทธ์หลัก)', stats: stats(ladder), trades: ladder },
    // baselines keep only their stats (message/storage size)
    { key: 'fixedTp', short: 'TP คงที่', name: 'Pullback + TP 1.5R/3R แบบเดิมของแอป', stats: stats(walk(ind, cfg, pullback, (pos) => simulateFixedTp(ind, pos, c))), trades: [] },
    { key: 'breakout', short: 'Breakout', name: 'ปิดเหนือ high 20 แท่ง + Volume ≥ 2.5× (ทางออก ladder)', stats: stats(walk(ind, cfg, breakout, ladderExit)), trades: [] },
  ];
  // random entries under the same filters (no wait flag on the bar), ladder exits
  let random: RandomBaseline | null = null;
  const eligible = evals.filter((e, i) => e && !e.waits.length && i < n - 2).length;
  if (ladder.length && eligible) {
    const prob = Math.min(1, ladder.length / eligible);
    const runs = cfg.randomRuns ?? 200;
    const next = rng(cfg.seed ?? 42);
    const avgs: number[] = [];
    for (let k = 0; k < runs; k++) {
      const tr = walk(ind, cfg, (i) => ({ go: !!evals[i] && !evals[i]!.waits.length && next() < prob, zoneLow: zoneLowAt(ind, i) }), ladderExit);
      if (tr.length) avgs.push(stats(tr).avgPct);
    }
    if (avgs.length) {
      const s = avgs.slice().sort((a, b) => a - b);
      const q = (f: number) => s[Math.min(s.length - 1, Math.max(0, Math.round(f * (s.length - 1))))];
      const mine = results[0].stats.avgPct;
      random = {
        runs, validRuns: s.length, meanAvgPct: mean(s), p5: q(0.05), p50: q(0.5), p95: q(0.95),
        beatShare: s.filter((x) => x >= mine).length / s.length,
      };
    }
  }

  const warnings = [
    'เทสได้เฉพาะเหรียญที่เปิดดู ซึ่งส่วนใหญ่ยังไม่ตาย → ผลดีเกินจริง (survivorship bias)',
    `ข้อมูล ${n} แท่งจาก GeckoTerminal ไม่พอสำหรับข้อสรุปทางสถิติ — ใช้ดูพฤติกรรมของกฎเท่านั้น`,
    'price impact คิดจาก liquidity วันนี้ ไม่ใช่ ณ เวลานั้น · ไม่รวม MEV / ค่า priority fee',
  ];
  const L = results[0].stats;
  let verdict: string;
  if (L.trades === 0) verdict = 'ไม่มีสัญญาณในช่วงข้อมูลนี้ — สรุปอะไรไม่ได้';
  else if (L.trades < 10) verdict = `มีแค่ ${L.trades} ไม้ — น้อยเกินกว่าจะสรุป`;
  else if (L.avgPct <= 0) verdict = 'กำไรเฉลี่ยต่อไม้หลังหักต้นทุน ≤ 0 — กลยุทธ์ไม่ทำเงินบนเหรียญนี้';
  else if (random && random.beatShare != null && random.beatShare > 0.1) verdict = 'กำไรเฉลี่ยเป็นบวก แต่ random entry ทำได้ใกล้เคียง — ยังไม่เห็น edge จากจุดเข้า';
  else verdict = 'กำไรเฉลี่ยเป็นบวกและชนะ random entry — ยังต้องยืนยันบนหลายเหรียญรวมเหรียญที่ตายแล้ว';

  return { bars: n, from: cs[0]?.t ?? 0, to: cs[n - 1]?.t ?? 0, tfSec: cfg.tfSec, legCostPct: c * 100, impactPct: impact * 100, results, random, verdict, warnings };
}
