// Single-coin backtest of the v0.3 rules (v0.3 spec §2, §3, §9).
// Question answered: is the mean net return per trade positive after costs — and does it beat entering
// once a day without any condition (a random bar of each day, same exits)? Not: what is the win rate.
// Summary: trades, mean, median, % winners, total profit ÷ total loss, mean without the 5 best trades.
//
// Execution model
//  - entry: the Drop 15m signal of each Asia/Bangkok day (first qualifying closed bar with real trades,
//    not in a thin stretch) → fill at the open of bar i + 1 + latencyBars
//  - exits: see simulateExits — every exit (Sell 10%, Floor, Stop) is decided at a close and fills at
//    the next bar's open (v0.4.6)
//  - every day's signal is its own trade (trades may overlap): the moonbag is never sold by a rule,
//    so "one position at a time" would allow one trade per coin
//  - a fixed cost per leg (fee + base slippage) — no size-dependent slippage, results in % only

import { sanitizeCandles } from './candles';
import { simulateExits, type ExitReason, type Leg } from './exits';
import { mean, rsiArr } from './indicators';
import { ENTRY } from './settings';
import { bkkDay, bkkDayStart, canSignal, daySignals, isThin, THIN } from './strategy';
import type { Candle } from './types';

export interface BtConfig {
  tfSec: number;
  costPerLegFrac: number;
  latencyBars: number;
  /** stop distance as a fraction of entry (0.5 = −50%) */
  stopFrac: number;
  randomRuns?: number;
  seed?: number;
  /** where the bars came from (the data warning names it); GeckoTerminal when not given */
  source?: 'chart' | 'geckoterminal';
}

/** the most 15m bars a backtest keeps: 31 days from the chart (2976) or 3 GeckoTerminal pages (3000) */
export const BT_MAX_BARS = 3200;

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
  /** share of trades that ended with a net profit */
  winRate: number;
  /** mean net return per trade without the 5 best trades, %; null with 5 trades or fewer */
  avgEx5Pct: number | null;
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

/** "enter once a day without a condition + the same exits" (owner, 28 Nov: a random bar of each day, 200 seeded runs) */
export interface RandomBaseline {
  runs: number;
  /** runs that produced at least one trade */
  validRuns: number;
  meanAvgPct: number;
  p5: number;
  p50: number;
  p95: number;
  /** share of runs whose mean %/trade ≥ the strategy's — lower is better for the strategy */
  beatShare: number | null;
}

/** trades dropped from the top for "mean without the best" */
export const DROP_BEST = 5;
/** "without the best 5" is shown only from this many trades — with 10 it drops half of them (owner, 1 Dec) */
export const EX5_MIN_TRADES = 20;

/**
 * Mean of (sale fill / entry − 1) over every Sell 10% sale in the run — the Floor, Stop and end-of-data legs are
 * not sales. null when there was no sale. A fraction (0.25 = +25%).
 */
export function avgSaleVsEntry(trades: readonly { entryPx: number; exits: readonly { reason: string; px: number }[] }[]): number | null {
  const xs: number[] = [];
  for (const t of trades) {
    if (!(t.entryPx > 0)) continue;
    for (const l of t.exits) if (l.reason === 'sell' && l.px > 0) xs.push(l.px / t.entryPx - 1);
  }
  return xs.length ? xs.reduce((a, x) => a + x, 0) / xs.length : null;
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
  /** no-trade bars (v0.4.6): their share of the data, and how many bars the thin-pool rule kept from a signal */
  thin?: { noTradePct: number; thinBars: number };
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
  if (!n) return { trades: 0, avgPct: 0, medianPct: 0, winRate: 0, avgEx5Pct: null, profitFactor: null, maxDDPct: 0, totalPct: 0 };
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
    avgEx5Pct: n > DROP_BEST ? mean(sorted.slice(0, n - DROP_BEST)) : null,
    profitFactor: lossSum > 0 ? wins.reduce((a, b) => a + b, 0) / lossSum : null,
    maxDDPct: dd,
    totalPct: eq,
  };
}

// ---------- runner ----------

interface Bars {
  t: number[];
  o: number[];
  c: number[];
  v: number[];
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

/**
 * [first, last] closed-bar index of every Asia/Bangkok day that could have had a signal — the same days
 * daySignals looks at (the day's 00:00 bar is in the data and has 288 bars before it).
 */
export function dayBars(t: readonly number[], lastClosed: number): [number, number][] {
  const out: [number, number][] = [];
  for (let i = 0; i <= lastClosed; i++) {
    const d = bkkDay(t[i]);
    if (t[i] !== bkkDayStart(d) || i < ENTRY.bars3d) continue;
    let j = i;
    while (j + 1 <= lastClosed && bkkDay(t[j + 1]) === d) j++;
    out.push([i, j]);
    i = j;
  }
  return out;
}

export function runBacktest(raw: Candle[], cfg: BtConfig): BacktestReport {
  const { candles: cs, quality } = sanitizeCandles(raw, cfg.tfSec, BT_MAX_BARS);
  const n = cs.length;
  const c = cfg.costPerLegFrac;
  const bars: Bars = { t: cs.map((x) => x.t), o: cs.map((x) => x.o), c: cs.map((x) => x.c), v: cs.map((x) => x.v) };
  const rsi = rsiArr(bars.c, 14);
  const signals = daySignals(bars.t, bars.c, n - 2, ENTRY, bars.v);
  const main = tradesFor(bars, rsi, signals, cfg);
  const results: BtResult[] = [
    { key: 'drop', short: 'Drop 15m ★', name: 'Drop 15m + ขาย 10% ที่ RSI ≥ 80 + floor + stop + moonbag', stats: stats(main), trades: main },
  ];

  // baseline: one random closed bar of every day that could have had a signal, the same exits — only bars
  // the strategy could also have used (real trades, not thin)
  let random: RandomBaseline | null = null;
  const days = dayBars(bars.t, n - 2)
    .map(([a, b]) => Array.from({ length: b - a + 1 }, (_, k) => a + k).filter((i) => canSignal(bars.v, i)))
    .filter((d) => d.length);
  if (days.length) {
    const runs = cfg.randomRuns ?? 200;
    const next = rng(cfg.seed ?? 42);
    const avgs: number[] = [];
    for (let k = 0; k < runs; k++) {
      const picks = days.map((d) => d[Math.floor(next() * d.length)]);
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
    `ข้อมูล ${n} แท่งจาก${cfg.source === 'chart' ? 'กราฟ Dexscreener' : ' GeckoTerminal'} ไม่พอสำหรับข้อสรุปทางสถิติ — ใช้ดูพฤติกรรมของกฎเท่านั้น`,
    'ต้นทุนคงที่ % ต่อขา — ยังไม่รวม slippage ตามขนาดไม้ · ไม่รวม MEV / ค่า priority fee',
    'moonbag และส่วนที่ยังไม่ได้ขาย คิดที่ราคาปิดแท่งสุดท้าย',
  ];
  if (quality.filled) warnings.push(`เติมแท่งที่ขาด (ไม่มีการเทรด) ${quality.filled} แท่ง เป็นแท่งราคาเดิม volume 0`);
  if (quality.dropped) warnings.push(`ตัดแท่งที่ข้อมูลผิด ${quality.dropped} แท่ง`);
  let noTrade = 0, thinBars = 0;
  for (let i = 0; i <= n - 2; i++) {
    if (!(bars.v[i] > 0)) noTrade++;
    if (i >= THIN.bars - 1 && isThin(bars.v, i)) thinBars++;
  }
  const thin = { noTradePct: n > 1 ? (noTrade / (n - 1)) * 100 : 0, thinBars };
  const L = results[0].stats;
  let verdict: string;
  if (L.trades === 0) verdict = 'ไม่มีสัญญาณในช่วงข้อมูลนี้ — สรุปอะไรไม่ได้';
  else if (L.trades < MIN_TRADES) verdict = `มีแค่ ${L.trades} ไม้ (ต้อง ≥ ${MIN_TRADES}) — น้อยเกินกว่าจะสรุป`;
  else if (L.avgPct <= 0) verdict = 'กำไรเฉลี่ยต่อไม้หลังหักต้นทุน ≤ 0 — กลยุทธ์ไม่ทำเงินบนเหรียญนี้';
  else if (random && random.beatShare != null && random.beatShare > 0.1) verdict = 'กำไรเฉลี่ยเป็นบวก แต่เข้าวันละครั้งแบบไม่มีเงื่อนไขทำได้ใกล้เคียง — ยังไม่เห็น edge จากจุดเข้า';
  else verdict = 'กำไรเฉลี่ยเป็นบวกและชนะการเข้าวันละครั้งแบบไม่มีเงื่อนไข — ยังต้องยืนยันบนหลายเหรียญรวมเหรียญที่ตายแล้ว';

  return { bars: n, from: cs[0]?.t ?? 0, to: cs[n - 1]?.t ?? 0, tfSec: cfg.tfSec, legCostPct: c * 100, results, random, verdict, warnings, thin };
}
