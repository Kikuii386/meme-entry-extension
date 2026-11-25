import { CHAIN_TO_HP, pickTF, poolAgeHours } from '../core/chains';
import { decide } from '../core/decide';
import type { ParsedInput } from '../core/parse';
import { safetyChecks } from '../core/safety';
import type { Settings } from '../core/settings';
import { analyzeChart, marketFlags, type ChartAnalysis } from '../core/strategy';
import type { Candle, CheckItem, PoolContext, TfKey, Verdict } from '../core/types';
import { fetchCandles, fetchHoneypot, fetchRug, loadPoolContext } from './api';
import { errMsg } from './http';
import type { Priority } from './queue';

/** ms epoch when each source's data was fetched (shown in the panel as data age) */
export interface AsOf {
  pair?: number;
  rug?: number;
  hp?: number;
  candles?: number;
}

export interface SafetyResult {
  ctx: PoolContext;
  ageH: number;
  safety: CheckItem[];
  asOf: AsOf;
}

export interface FullResult extends SafetyResult {
  tfKey: TfKey | null;
  tfAuto: boolean;
  /** chart without the per-bar series (keeps messages small) */
  chart: Omit<ChartAnalysis, 'series'> | null;
  candleError?: string;
  mflags: string[];
  verdict: Verdict;
  /** every piece of data that is missing or unusable — each one keeps the verdict away from ✅ */
  missing: string[];
}

export async function runSafety(inp: ParsedInput, _settings: Settings, priority: Priority = 'high'): Promise<SafetyResult> {
  const ctx = await loadPoolContext(inp, priority);
  const { pair } = ctx;
  const ageH = poolAgeHours(pair.pairCreatedAt);
  const mint = pair.baseToken.address;
  const hpChain = CHAIN_TO_HP[pair.chainId];
  const [rug, hp] = await Promise.all([
    pair.chainId === 'solana' ? fetchRug(mint, priority) : Promise.resolve(null),
    hpChain ? fetchHoneypot(mint, hpChain, priority) : Promise.resolve(null),
  ]);
  const asOf: AsOf = { pair: ctx.fetchedAt };
  if (rug && 'at' in rug) asOf.rug = rug.at;
  if (hp && 'at' in hp) asOf.hp = hp.at;
  return { ctx, ageH, safety: safetyChecks(ctx, rug, hp, ageH), asOf };
}

export function resolveTf(setting: Settings['tf'], ageH: number): { tfKey: TfKey | null; tfAuto: boolean } {
  if (setting !== 'auto') return { tfKey: setting, tfAuto: false };
  return { tfKey: pickTF(ageH), tfAuto: true };
}

/** Human-readable list of what is missing (SPEC: show which part of the data is absent). */
export function missingData(r: Pick<FullResult, 'safety' | 'chart' | 'candleError' | 'tfKey' | 'ageH'>, chartSkipped: boolean): string[] {
  const out = r.safety.filter((s) => s.status === 'unknown').map((s) => `${s.label}: ${s.detail}`);
  if (r.candleError) out.push(`แท่งเทียน (GeckoTerminal): ${r.candleError}`);
  else if (r.tfKey && !chartSkipped && !r.chart) out.push('แท่งเทียน (GeckoTerminal): ไม่มีข้อมูล');
  if (r.chart?.insufficient) out.push(`แท่งเทียน: มีแค่ ${r.chart.bars} แท่ง (ต้อง ≥ 30)`);
  if (r.chart?.stale) out.push(`แท่งเทียน: ไม่มีการเทรด ~${r.chart.staleMin} นาที`);
  for (const w of r.chart?.dataWarnings ?? []) out.push(`แท่งเทียน: ${w}`);
  return out;
}

export async function runFull(
  inp: ParsedInput,
  settings: Settings,
  priority: Priority = 'high',
  tfOverride?: TfKey,
): Promise<FullResult & { candles: Candle[] }> {
  const base = await runSafety(inp, settings, priority);
  const { ctx, ageH, safety } = base;
  const { tfKey, tfAuto } = tfOverride ? { tfKey: tfOverride, tfAuto: false } : resolveTf(settings.tf, ageH);
  const mflags = marketFlags(ctx.pair);
  const failed = safety.some((s) => s.status === 'fail');
  let candles: Candle[] = [];
  let chart: ChartAnalysis | null = null;
  let candleError: string | undefined;
  const asOf = { ...base.asOf };
  // Skip the scarce GeckoTerminal call when the verdict is already decided (❌, or pool < 2h / unknown age on auto TF).
  const chartSkipped = !tfKey || failed;
  if (!chartSkipped) {
    try {
      const r = await fetchCandles(ctx.pair.chainId, ctx.pair.pairAddress, tfKey, priority);
      candles = r.value;
      asOf.candles = r.at;
      if (candles.length) {
        chart = analyzeChart(candles, tfKey, {
          costPerLegFrac: settings.costPerLegPct / 100,
          strategy: settings.strategy,
        });
      }
    } catch (e) {
      candleError = errMsg(e);
    }
  }
  const verdict = decide(safety, chart, ageH, mflags);
  const { series: _series, ...chartLite } = chart ?? ({} as ChartAnalysis);
  const lite = chart ? chartLite : null;
  const missing = missingData({ safety, chart: lite, candleError, tfKey, ageH }, chartSkipped);
  return { ...base, asOf, tfKey, tfAuto, chart: lite, candleError, mflags, verdict, missing, candles };
}
