import { poolAgeHours } from '../core/chains';
import { decide } from '../core/decide';
import type { ParsedInput } from '../core/parse';
import { safetyChecks } from '../core/safety';
import { STRATEGY_TF, type Settings } from '../core/settings';
import { candlesFromChart, detectScale, type ChartPayload, type ChartScale } from '../core/chartData';
import { analyzeChart, type ChartAnalysis } from '../core/strategy';
import type { Candle, CheckItem, PoolContext, TfKey, Verdict } from '../core/types';
import { fetchCandles, loadPoolContext } from './api';
import { errMsg } from './http';
import type { Priority } from './queue';

/** ms epoch when each source's data was fetched (shown in the expanded overlay as data age) */
export interface AsOf {
  pair?: number;
  candles?: number;
}

export interface SafetyResult {
  ctx: PoolContext;
  ageH: number;
  safety: CheckItem[];
  asOf: AsOf;
}

export interface FullResult extends SafetyResult {
  /** always 15m (v0.3 spec §2) */
  tfKey: TfKey;
  /** stop distance from the settings (0.5 = −50%) */
  stopFrac: number;
  chart: ChartAnalysis | null;
  candleError?: string;
  verdict: Verdict;
  /** where the analysed candles came from */
  candleSource: 'chart' | 'geckoterminal' | null;
  /** why the chart's own candles were not used (shown in the expanded overlay, e.g. "Chart TF 1h") */
  chartNote?: string;
  /** unit of the Dexscreener chart (price / market cap, USD / quote) — drawings are scaled by it; null = don't draw */
  chartScale: ChartScale | null;
  /** every piece of data that is missing or unusable — each one keeps the verdict away from ✅ */
  missing: string[];
}

export async function runSafety(inp: ParsedInput, _settings: Settings, priority: Priority = 'high'): Promise<SafetyResult> {
  const ctx = await loadPoolContext(inp, priority);
  const ageH = poolAgeHours(ctx.pair.pairCreatedAt);
  return { ctx, ageH, safety: safetyChecks(ctx, ageH), asOf: { pair: ctx.fetchedAt } };
}

/** Human-readable list of what is missing (SPEC: show which part of the data is absent). */
export function missingData(r: Pick<FullResult, 'safety' | 'chart' | 'candleError'>, chartSkipped: boolean): string[] {
  // candle problems all start with "แท่งเทียน" — the overlay maps them to the source "Candles"
  const out = r.safety.filter((s) => s.status === 'unknown').map((s) => `${s.label}: ${s.detail}`);
  if (r.candleError) out.push(`แท่งเทียน (GeckoTerminal): ${r.candleError}`);
  else if (!chartSkipped && !r.chart) out.push('แท่งเทียน (GeckoTerminal): ไม่มีข้อมูล');
  if (r.chart?.insufficient) out.push(`แท่งเทียน: มีแค่ ${r.chart.bars} แท่ง (ต้อง ≥ 290 = 3 วัน)`);
  if (r.chart?.stale) out.push(`แท่งเทียน: ไม่มีการเทรด ~${r.chart.staleMin} นาที`);
  for (const w of r.chart?.dataWarnings ?? []) out.push(`แท่งเทียน: ${w}`);
  return out;
}

export async function runFull(
  inp: ParsedInput,
  settings: Settings,
  priority: Priority = 'high',
  chartPayload?: ChartPayload,
): Promise<FullResult & { candles: Candle[] }> {
  const base = await runSafety(inp, settings, priority);
  const { ctx, safety } = base;
  const tfKey = STRATEGY_TF;
  const lastBar = chartPayload?.bars[chartPayload.bars.length - 1];
  const chartScale = lastBar ? detectScale(lastBar[4], ctx.pair) : null;
  let candleSource: FullResult['candleSource'] = null;
  let chartNote: string | undefined;
  let candles: Candle[] = [];
  let chart: ChartAnalysis | null = null;
  let candleError: string | undefined;
  const asOf = { ...base.asOf };
  // Skip the scarce GeckoTerminal call when a filter already failed (the verdict is ❌ anyway).
  const chartSkipped = safety.some((s) => s.status === 'fail');
  if (!chartSkipped) {
    try {
      // on the coin page: the chart's own candles (what the trader sees); otherwise / if unusable: GeckoTerminal 15m
      const fromChart = chartPayload ? candlesFromChart(chartPayload, ctx.pair, tfKey) : null;
      if (fromChart && 'candles' in fromChart) {
        candles = fromChart.candles;
        asOf.candles = chartPayload!.at;
        candleSource = 'chart';
      } else {
        chartNote = fromChart?.error;
        const r = await fetchCandles(ctx.pair.chainId, ctx.pair.pairAddress, tfKey, priority);
        candles = r.value;
        asOf.candles = r.at;
        candleSource = 'geckoterminal';
      }
      if (candles.length) chart = analyzeChart(candles);
    } catch (e) {
      candleError = errMsg(e);
    }
  }
  const verdict = decide(safety, chart);
  const missing = missingData({ safety, chart, candleError }, chartSkipped);
  return { ...base, asOf, tfKey, stopFrac: settings.stopPct / 100, chart, candleError, verdict, missing, candles, candleSource, chartNote, chartScale };
}
