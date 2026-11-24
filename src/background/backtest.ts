import { runBacktest } from '../core/backtest';
import { pickTF, poolAgeHours, TFS } from '../core/chains';
import type { TfKey } from '../core/types';
import type { PairRef } from '../shared/messages';
import type { SavedBacktest } from '../shared/backtestView';
import { fetchCandles, loadPoolContext } from './api';
import { KEYS, loadSettings } from './storage';

export async function backtestPair(ref: PairRef, tf?: TfKey): Promise<SavedBacktest> {
  const settings = await loadSettings();
  const ctx = await loadPoolContext({ type: 'pair', chain: ref.chain, addr: ref.pair }, 'high');
  const ageH = poolAgeHours(ctx.pair.pairCreatedAt);
  const tfKey = tf ?? (settings.tf !== 'auto' ? settings.tf : pickTF(ageH));
  if (!tfKey) throw new Error('pool อายุ < 2 ชม. — ยังไม่มีข้อมูลพอสำหรับ backtest');
  const cs = await fetchCandles(ctx.pair.chainId, ctx.pair.pairAddress, tfKey, 'high');
  if (cs.length < 60) throw new Error(`มีแท่งเทียนแค่ ${cs.length} แท่ง — น้อยเกินไปสำหรับ backtest`);
  const liquidityUsd = ctx.pair.liquidity?.usd || 0;
  const report = runBacktest(cs, {
    tfSec: TFS[tfKey].sec,
    costPerLegFrac: settings.costPerLegPct / 100,
    positionUsd: settings.positionUsd,
    liquidityUsd,
    latencyBars: settings.latencyBars,
    strategy: settings.strategy,
  });
  const saved: SavedBacktest = {
    at: Date.now(),
    symbol: ctx.pair.baseToken.symbol,
    chain: ctx.pair.chainId,
    pair: ctx.pair.pairAddress,
    tfKey,
    liquidityUsd,
    positionUsd: settings.positionUsd,
    latencyBars: settings.latencyBars,
    report,
  };
  await chrome.storage.local.set({ [KEYS.backtest]: saved });
  return saved;
}
