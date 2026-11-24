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

export interface SafetyResult {
  ctx: PoolContext;
  ageH: number;
  safety: CheckItem[];
}

export interface FullResult extends SafetyResult {
  tfKey: TfKey | null;
  tfAuto: boolean;
  /** chart without the per-bar series (keeps messages small) */
  chart: Omit<ChartAnalysis, 'series'> | null;
  candleError?: string;
  mflags: string[];
  verdict: Verdict;
}

export async function runSafety(inp: ParsedInput, settings: Settings, priority: Priority = 'high'): Promise<SafetyResult> {
  const ctx = await loadPoolContext(inp, priority);
  const { pair } = ctx;
  const ageH = poolAgeHours(pair.pairCreatedAt);
  const mint = pair.baseToken.address;
  const hpChain = CHAIN_TO_HP[pair.chainId];
  const [rug, hp] = await Promise.all([
    pair.chainId === 'solana' ? fetchRug(mint, priority) : Promise.resolve(null),
    hpChain ? fetchHoneypot(mint, hpChain, priority) : Promise.resolve(null),
  ]);
  return { ctx, ageH, safety: safetyChecks(ctx, rug, hp, settings.positionUsd, ageH) };
}

export function resolveTf(setting: Settings['tf'], ageH: number): { tfKey: TfKey | null; tfAuto: boolean } {
  if (setting !== 'auto') return { tfKey: setting, tfAuto: false };
  return { tfKey: pickTF(ageH), tfAuto: true };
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
  // Skip the scarce GeckoTerminal call when the verdict is already decided (❌, or pool < 2h on auto TF).
  if (tfKey && !failed) {
    try {
      candles = await fetchCandles(ctx.pair.chainId, ctx.pair.pairAddress, tfKey, priority);
      if (candles.length) {
        chart = analyzeChart(candles, tfKey, {
          positionUsd: settings.positionUsd,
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
  return { ...base, tfKey, tfAuto, chart: chart ? chartLite : null, candleError, mflags, verdict, candles };
}
