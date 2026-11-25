import { MAX_GAP_RATIO, sanitizeCandles, type CandleQuality } from './candles';
import { TFS } from './chains';
import { atrArr, emaArr, mean, rsiArr, vwapArr, type Series } from './indicators';
import { ladderPlan, type LadderPlan } from './plan';
import { DEFAULT_STRATEGY, type StrategyParams } from './settings';
import type { Candle, DexPair, TfKey } from './types';

export const MIN_BARS = 30;
export const SETUP_NAME = 'Pullback ที่ EMA20/VWAP';

export interface Indicators {
  t: number[];
  o: number[];
  h: number[];
  l: number[];
  c: number[];
  v: number[];
  e9: Series;
  e20: Series;
  vw: number[];
  rsi: Series;
  atr: Series;
}

export function computeIndicators(cs: Candle[]): Indicators {
  const t = cs.map((x) => x.t), o = cs.map((x) => x.o), h = cs.map((x) => x.h);
  const l = cs.map((x) => x.l), c = cs.map((x) => x.c), v = cs.map((x) => x.v);
  return { t, o, h, l, c, v, e9: emaArr(c, 9), e20: emaArr(c, 20), vw: vwapArr(h, l, c, v), rsi: rsiArr(c, 14), atr: atrArr(h, l, c, 14) };
}

export interface EntryConditions {
  /** EMA9 > EMA20 and close > EMA20 */
  trend: boolean;
  /** lowest low of last 3 bars ≤ max(EMA20, VWAP) × (1 + tol) and close ≥ min(EMA20, VWAP) */
  touch: boolean;
  /** mean volume of the 3 prior bars < 20-bar mean volume */
  lowVolPullback: boolean;
  /** close > open */
  green: boolean;
}

export interface BarSignal {
  i: number;
  entry: boolean;
  conditions: EntryConditions;
  /** "wait" reasons from the chart (market flags are added separately in live mode) */
  waits: string[];
  /** the same reasons as ≤ 3-word trader shorthand for the chart overlay (same order) */
  waitShort: string[];
  /** lowest low of the last 3 bars — the pullback low used for SL */
  zoneLow: number;
  zoneTop: number;
  avgVol: number;
}

/**
 * Pullback Ladder entry + wait rules evaluated on bar i (must be a closed bar, i ≥ MIN_BARS − 1).
 * Pure and index-based so the backtest can call it on every bar.
 */
export function evaluateBar(ind: Indicators, i: number, p: StrategyParams = DEFAULT_STRATEGY): BarSignal {
  const { o, h, l, c, v, e9, e20, vw, rsi } = ind;
  const E20 = e20[i] ?? c[i];
  const E9 = e9[i] ?? c[i];
  const VW = vw[i];
  const avgVol = mean(v.slice(Math.max(0, i - 20), i)) || 1;
  const zoneTop = Math.max(E20, VW);
  const zoneBot = Math.min(E20, VW);
  const zoneLow = Math.min(...l.slice(Math.max(0, i - 2), i + 1));

  const conditions: EntryConditions = {
    trend: E9 > E20 && c[i] > E20,
    touch: zoneLow <= zoneTop * (1 + p.zoneTolerance) && c[i] >= zoneBot,
    lowVolPullback: mean(v.slice(Math.max(0, i - 3), i)) < avgVol,
    green: c[i] > o[i],
  };

  const waits: string[] = [];
  const waitShort: string[] = [];
  const wait = (text: string, short: string) => {
    waits.push(text);
    waitShort.push(short);
  };
  const r = rsi[i];
  if (r != null && r > 80) wait(`RSI ${r.toFixed(0)} ร้อนเกินไป (> 80)`, `RSI ${r.toFixed(0)}`);
  let k = 0;
  while (i - k >= 0 && c[i - k] > o[i - k]) k++;
  if (k >= 3) {
    const run = c[i] / o[i - k + 1] - 1;
    if (run > 0.2) wait(`แท่งเขียว ${k} แท่งติด +${(run * 100).toFixed(0)}% — อย่าไล่ราคา`, `${k} green +${(run * 100).toFixed(0)}%`);
  }
  const ext = (c[i] - E20) / E20;
  if (ext > 0.15) wait(`ราคาห่าง EMA20 +${(ext * 100).toFixed(0)}% — ยืดเกิน รอย่อ`, `+${(ext * 100).toFixed(0)}% vs EMA20`);
  if (i >= 8) {
    const vNow = mean(v.slice(i - 2, i + 1));
    const vPrev = mean(v.slice(i - 7, i - 4));
    if (c[i] > c[i - 4] && vPrev > 0 && vNow < vPrev * 0.6) wait('ราคาขึ้นแต่ Volume ลด (divergence)', 'Vol fading');
  }
  const wicks = [i, i - 1, i - 2].filter((j) => {
    if (j < 0) return false;
    const body = Math.abs(c[j] - o[j]);
    const up = h[j] - Math.max(c[j], o[j]);
    return up > body * 2 && up / (c[j] || 1) > 0.03;
  }).length;
  if (wicks >= 2) wait('ไส้บนยาวหลายแท่ง — มีแรงขายรออยู่', 'Upper wicks');
  if (c[i] < E20 && c[i] < VW) wait('ราคาอยู่ใต้ EMA20 และ VWAP — ขาลง', 'Below VWAP');

  const entry = conditions.trend && conditions.touch && conditions.lowVolPullback && conditions.green;
  return { i, entry, conditions, waits, waitShort, zoneLow, zoneTop, avgVol };
}

/** Wait flags from Dexscreener market data (live only — not available historically), with overlay shorthand. */
export function marketFlagItems(pair: DexPair): { text: string; short: string }[] {
  const f: { text: string; short: string }[] = [];
  const ch24 = pair.priceChange?.h24;
  if (ch24 != null && ch24 > 500) f.push({ text: `ขึ้นมาแล้ว +${Math.round(ch24)}% ใน 24 ชม. — อย่าไล่ รอย่อ`, short: `+${Math.round(ch24)}% 24h` });
  const b = pair.txns?.h1?.buys || 0;
  const s = pair.txns?.h1?.sells || 0;
  if (b + s >= 20 && s > 0 && b / s < 0.8) f.push({ text: `แรงขายมากกว่าแรงซื้อ (Buy/Sell 1h = ${(b / s).toFixed(2)})`, short: `B/S ${(b / s).toFixed(2)}` });
  return f;
}

export function marketFlags(pair: DexPair): string[] {
  return marketFlagItems(pair).map((x) => x.text);
}

export interface ChartAnalysis {
  insufficient?: true;
  bars: number;
  /** what sanitizeCandles had to fix */
  quality?: CandleQuality;
  /** data-quality problems that cap the verdict at 🟡 (❔) */
  dataWarnings?: string[];
  stale?: boolean;
  staleMin?: number;
  /** open time of the last closed bar (used for alert de-duplication) */
  barTime?: number;
  info?: { price: number; e9: number | null; e20: number | null; vwap: number; rsi: number | null; atr: number | null; volRatio: number; barLow: number };
  signal?: BarSignal;
  setup?: { name: string; detail: string; zoneLow: number } | null;
  /** price zone to alert on when there is no setup yet */
  alertAt?: number | null;
  plan?: LadderPlan;
  series?: Pick<Indicators, 'e9' | 'e20' | 'vw'>;
}

export interface AnalyzeOptions {
  nowSec?: number;
  costPerLegFrac: number;
  strategy?: StrategyParams;
}

/** Live analysis: decide on the last CLOSED bar (n − 2); the last bar is still forming. */
export function analyzeChart(raw: Candle[], tfKey: TfKey, opt: AnalyzeOptions): ChartAnalysis {
  const tfSec = TFS[tfKey].sec;
  const { candles: cs, quality } = sanitizeCandles(raw, tfSec);
  const n = cs.length;
  if (n < MIN_BARS) return { insufficient: true, bars: n, quality };
  const p = opt.strategy ?? DEFAULT_STRATEGY;
  const nowSec = opt.nowSec ?? Date.now() / 1000;
  const dataWarnings: string[] = [];
  if (quality.gapRatio > MAX_GAP_RATIO) {
    dataWarnings.push(`แท่งเทียนขาดช่วง ${Math.round(quality.gapRatio * 100)}% (ไม่มีการเทรด — เติมเป็นแท่งราคาเดิม)`);
  }
  const ind = computeIndicators(cs);
  const i = n - 2;
  const sig = evaluateBar(ind, i, p);
  const price = ind.c[n - 1];
  const atr = ind.atr[i] ?? 0;
  const res: ChartAnalysis = {
    bars: n,
    quality,
    dataWarnings,
    staleMin: Math.round((nowSec - cs[n - 1].t) / 60),
    stale: nowSec - cs[n - 1].t > Math.max(4 * tfSec, 1800),
    barTime: cs[i].t,
    info: { price, e9: ind.e9[i], e20: ind.e20[i], vwap: ind.vw[i], rsi: ind.rsi[i], atr: ind.atr[i], volRatio: ind.v[i] / sig.avgVol, barLow: ind.l[i] },
    signal: sig,
    setup: sig.entry
      ? { name: SETUP_NAME, detail: 'เทรนด์ขึ้น ย่อลงมาแตะโซน EMA20/VWAP ด้วย Volume ที่ลดลง แล้วปิดแท่งเขียว', zoneLow: sig.zoneLow }
      : null,
    alertAt: price > sig.zoneTop * 1.02 ? sig.zoneTop : null,
    series: { e9: ind.e9, e20: ind.e20, vw: ind.vw },
  };
  // Plan from the setup's pullback low; without a setup, show what the plan would be from the recent low.
  const zoneLow = sig.entry ? sig.zoneLow : Math.min(...ind.l.slice(Math.max(0, i - 9), i + 1));
  res.plan = ladderPlan(price, zoneLow, atr, tfSec, opt.costPerLegFrac, p);
  return res;
}

export function describeConditions(c: EntryConditions): { label: string; ok: boolean }[] {
  return [
    { label: 'EMA9 > EMA20 และปิดเหนือ EMA20', ok: c.trend },
    { label: 'ย่อแตะโซน EMA20/VWAP แล้วยืนได้', ok: c.touch },
    { label: 'ย่อด้วย Volume ต่ำกว่าค่าเฉลี่ย', ok: c.lowVolPullback },
    { label: 'แท่งล่าสุดปิดเขียว', ok: c.green },
  ];
}
