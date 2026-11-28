// Single-coin backtest of the v0.3 rules (v0.3 spec §2, §3, §9).
// Question answered: is the mean net return per trade positive after costs — and does it beat
// entries without the Drop condition under the same exits? (Not: what is the win rate.)
//
// Execution model
//  - entry: the Drop 15m signal of each Asia/Bangkok day (first qualifying closed bar) → fill at the
//    open of bar i + 1 + latencyBars
//  - exits: see simulateExits — rule signals on a closed bar fill at the next open; the stop is
//    checked intrabar first and fills at the stop, or at the open when the bar gaps through it
//  - every day's signal is its own trade (trades may overlap): the moonbag is never sold by a rule,
//    so "one position at a time" would allow one trade per coin
//  - a fixed cost per leg (fee + base slippage) — no size-dependent slippage, results in % only

import { sanitizeCandles } from './candles';
import { simulateExits, type ExitReason, type Leg } from './exits';
import { mean, rsiArr } from './indicators';
import { ENTRY } from './settings';
import { daySignals } from './strategy';
import type { Candle } from './types';

export interface BtConfig {
  tfSec: number;
  costPerLegFrac: number;
  latencyBars: number;
  /** stop distance as a fraction of entry (0.5 = −50%) */
  stopFrac: number;
  randomRuns?: number;
  seed?: number;
}

export type { ExitReason };

/** fewer trades than this → no conclusion */
export const MIN_TRADES = 30;

export interface Trade {
  signalIdx: number;
  entryIdx: number;
  /** bar where the last of the 9 rule-sold parts went (the last bar when still open) */
  exitIdx: number;
  /** entry bar open time (unix s) */
  entryT: number;
  /** open time of the exit bar (unix s) */
  exitT: number;
  entryPx: number;
  /** stop price */
  sl: number;
  /** net return on the position after costs (fraction), moonbag at the last close */
  ret: number;
  exits: Leg[];
  /** some of the 9 parts were still unsold at the end of the data */
  open: boolean;
}

export interface BtStats {
  trades: number;
  /** mean net return per trade, % */
  avgPct: number;
  medianPct: number;
  winRate: number;
  /** null when there are no losing trades */
  profitFactor: number | null;
  /** max drawdown of the cumulative per-trade % (fixed size), in % of position */
  maxDDPct: number;
  totalPct: number;
}

export interface BtResult {
  key: 'drop';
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
  /** share of random runs whose mean %/trade ≥ the strategy's — lower is better for the strategy */
  beatShare: number | null;
}

export interface BacktestReport {
  bars: number;
  from: number;
  to: number;
  tfSec: number;
  legCostPct: number;
  results: BtResult[];
  random: RandomBaseline | null;
  verdict: string;
  warnings: string[];
}

// ---------- helpers ----------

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

export function stats(all: Trade[]): BtStats {
  const trades = all.filter((t) => Number.isFinite(t.ret)); // numeric guard
  const rets = trades.map((t) => t.ret * 100);
  const n = rets.length;
  if (!n) return { trades: 0, avgPct: 0, medianPct: 0, winRate: 0, profitFactor: null, maxDDPct: 0, totalPct: 0 };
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
    winRate: wins.length / n,
    profitFactor: lossSum > 0 ? wins.reduce((a, b) => a + b, 0) / lossSum : null,
    maxDDPct: dd,
    totalPct: eq,
  };
}

// ---------- runner ----------

interface Bars {
  t: number[];
  o: number[];
  l: number[];
  c: number[];
}

/** a trade for every signal bar; signals whose fill bar is not a closed bar are skipped */
function tradesFor(bars: Bars, rsi: (number | null)[], signals: number[], cfg: BtConfig): Trade[] {
  const n = bars.c.length;
  const lastClosed = n - 2;
  const out: Trade[] = [];
  for (const i of signals) {
    const e = i + 1 + cfg.latencyBars;
    if (e > lastClosed) continue;
    const entryPx = bars.o[e];
    const sim = simulateExits(bars, rsi, e, entryPx, cfg.stopFrac, lastClosed);
    out.push({
      signalIdx: i, entryIdx: e, exitIdx: sim.exitIdx, entryT: bars.t[e], exitT: bars.t[sim.exitIdx], entryPx,
      sl: entryPx * (1 - cfg.stopFrac), ret: netReturn(entryPx, sim.legs, cfg.costPerLegFrac), exits: sim.legs, open: sim.open,
    });
  }
  return out;
}

export function runBacktest(raw: Candle[], cfg: BtConfig): BacktestReport {
  const { candles: cs, quality } = sanitizeCandles(raw, cfg.tfSec);
  const n = cs.length;
  const c = cfg.costPerLegFrac;
  const bars: Bars = { t: cs.map((x) => x.t), o: cs.map((x) => x.o), l: cs.map((x) => x.l), c: cs.map((x) => x.c) };
  const rsi = rsiArr(bars.c, 14);
  const signals = daySignals(bars.t, bars.c, n - 2);
  const main = tradesFor(bars, rsi, signals, cfg);
  const results: BtResult[] = [
    { key: 'drop', short: 'Drop 15m ★', name: 'Drop 15m + ขาย 1/10 ที่ RSI > 80 + breakeven + stop + moonbag', stats: stats(main), trades: main },
  ];

  // random entries (any closed bar with 3 days of history) under the same exits
  let random: RandomBaseline | null = null;
  const eligible = Math.max(0, n - 2 - ENTRY.bars3d);
  if (main.length && eligible) {
    const prob = Math.min(1, main.length / eligible);
    const runs = cfg.randomRuns ?? 200;
    const next = rng(cfg.seed ?? 42);
    const avgs: number[] = [];
    for (let k = 0; k < runs; k++) {
      const picks: number[] = [];
      for (let i = ENTRY.bars3d; i < n - 2; i++) if (next() < prob) picks.push(i);
      const tr = tradesFor(bars, rsi, picks, cfg);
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
    'ต้นทุนคงที่ % ต่อขา — ยังไม่รวม slippage ตามขนาดไม้ · ไม่รวม MEV / ค่า priority fee',
    'moonbag และส่วนที่ยังไม่ได้ขาย คิดที่ราคาปิดแท่งสุดท้าย',
  ];
  if (quality.filled) warnings.push(`เติมแท่งที่ขาด (ไม่มีการเทรด) ${quality.filled} แท่ง เป็นแท่งราคาเดิม volume 0`);
  if (quality.dropped) warnings.push(`ตัดแท่งที่ข้อมูลผิด ${quality.dropped} แท่ง`);
  const L = results[0].stats;
  let verdict: string;
  if (L.trades === 0) verdict = 'ไม่มีสัญญาณในช่วงข้อมูลนี้ — สรุปอะไรไม่ได้';
  else if (L.trades < MIN_TRADES) verdict = `มีแค่ ${L.trades} ไม้ (ต้อง ≥ ${MIN_TRADES}) — น้อยเกินกว่าจะสรุป`;
  else if (L.avgPct <= 0) verdict = 'กำไรเฉลี่ยต่อไม้หลังหักต้นทุน ≤ 0 — กลยุทธ์ไม่ทำเงินบนเหรียญนี้';
  else if (random && random.beatShare != null && random.beatShare > 0.1) verdict = 'กำไรเฉลี่ยเป็นบวก แต่ random entry ทำได้ใกล้เคียง — ยังไม่เห็น edge จากจุดเข้า';
  else verdict = 'กำไรเฉลี่ยเป็นบวกและชนะ random entry — ยังต้องยืนยันบนหลายเหรียญรวมเหรียญที่ตายแล้ว';

  return { bars: n, from: cs[0]?.t ?? 0, to: cs[n - 1]?.t ?? 0, tfSec: cfg.tfSec, legCostPct: c * 100, results, random, verdict, warnings };
}
