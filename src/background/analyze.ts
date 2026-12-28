import { poolAgeHours } from '../core/chains';
import { decide } from '../core/decide';
import type { DisplayUnit } from '../core/format';
import type { ParsedInput } from '../core/parse';
import { safetyChecks } from '../core/safety';
import { STRATEGY_TF, type Settings } from '../core/settings';
import { candlesFromChart, detectScale, type ChartPayload, type ChartScale } from '../core/chartData';
import { analyzeChart, type ChartAnalysis } from '../core/strategy';
import { liveSeries } from '../core/candles';
import { exitStatus, liveWarmup, RSI_WARMUP_BARS, type ExitStatus } from '../core/exits';
import { rsiTraded } from '../core/indicators';
import { toHeld, type ClosedTrade, type UserTrade } from '../shared/trades';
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
  /** how to show values (settings): market cap or price — the card converts, stored values stay prices */
  displayUnit?: DisplayUnit;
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
  /** the user's open trade on this pair (from the button presses), if any */
  trade: UserTrade | null;
  /** the exit rules applied to that trade; null without a trade or without candles */
  exit: ExitStatus | null;
  /** watchlist id when this pair is watched */
  watchId: string | null;
  /** the user's closed trades on this pair (the "Closed trades" arrows) */
  closedHere: ClosedTrade[];
  /** a quick answer (v0.8.4): the candles are still on their way, nothing is judged yet */
  waiting?: boolean;
  /** Watching holds 50 coins and this one is not among them (Closed asks before dropping it) */
  watchFull?: boolean;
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
  held: UserTrade | null = null,
  quick = false,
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
  // Skip the scarce GeckoTerminal call when a filter already failed (the verdict is ❌ anyway) —
  // unless the user holds a trade here: its stop still has to be watched.
  const chartSkipped = safety.some((s) => s.status === 'fail') && !held;
  if (!chartSkipped && !quick) {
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
      if (candles.length) chart = analyzeChart(candles, { dataAt: (asOf.candles ?? Date.now()) / 1000 });
    } catch (e) {
      candleError = errMsg(e);
    }
  }
  const verdict = decide(safety, chart);
  const missing = missingData({ safety, chart, candleError }, chartSkipped);
  const stopFrac = settings.stopPct / 100;
  let exit: ExitStatus | null = null;
  if (held && candles.length) {
    const clean = liveSeries(candles, 900, (asOf.candles ?? Date.now()) / 1000);
    // data that starts at the pool's first bar needs no RSI warm-up; a cut window (GT page, loaded chart) does
    const created = ctx.pair.pairCreatedAt ? ctx.pair.pairCreatedAt / 1000 : null;
    const fromStart = created != null && clean[0].t <= created + RSI_WARMUP_BARS * 900; // the first trade may come later
    exit = exitStatus(clean, rsiTraded(clean), toHeld(held), stopFrac, { earlyRsi: settings.earlyRsi, warmup: liveWarmup(fromStart) });
  }
  return {
    ...base, asOf, tfKey, stopFrac, chart, candleError, verdict, missing, candles, candleSource, chartNote, chartScale,
    trade: held, exit, watchId: null, closedHere: [], displayUnit: settings.displayUnit,
    ...(quick && !chartSkipped ? { waiting: true } : {}),
  };
}
