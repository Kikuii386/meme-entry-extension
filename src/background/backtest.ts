import { runBacktest } from '../core/backtest';
import { pickTF, poolAgeHours, TFS } from '../core/chains';
import type { TfKey } from '../core/types';
import type { PairRef } from '../shared/messages';
import type { SavedBacktest } from '../shared/backtestView';
import { fetchCandles, loadPoolContext } from './api';
import { KEYS, loadSettings, safeSet } from './storage';

/** `save: false` = for the chart's past-trade markers only; the popup keeps the last backtest the user ran */
export async function backtestPair(ref: PairRef, tf?: TfKey, save = true): Promise<SavedBacktest> {
  const settings = await loadSettings();
  const ctx = await loadPoolContext({ type: 'pair', chain: ref.chain, addr: ref.pair }, 'high');
  const ageH = poolAgeHours(ctx.pair.pairCreatedAt);
  const tfKey = tf ?? (settings.tf !== 'auto' ? settings.tf : pickTF(ageH));
  if (!tfKey) throw new Error(Number.isFinite(ageH) ? 'pool อายุ < 2 ชม. — ยังไม่มีข้อมูลพอสำหรับ backtest' : 'ไม่ทราบอายุ pool — เลือก TF เองในตารางมุมกราฟก่อน backtest');
  const { value: cs } = await fetchCandles(ctx.pair.chainId, ctx.pair.pairAddress, tfKey, 'high');
  if (cs.length < 60) throw new Error(`มีแท่งเทียนแค่ ${cs.length} แท่ง — น้อยเกินไปสำหรับ backtest`);
  const report = runBacktest(cs, {
    tfSec: TFS[tfKey].sec,
    costPerLegFrac: settings.costPerLegPct / 100,
    latencyBars: settings.latencyBars,
    strategy: settings.strategy,
  });
  const saved: SavedBacktest = {
    at: Date.now(),
    symbol: ctx.pair.baseToken.symbol,
    chain: ctx.pair.chainId,
    pair: ctx.pair.pairAddress,
    tfKey,
    latencyBars: settings.latencyBars,
    report,
  };
  // the result is still returned when storage is full; only the popup copy is lost
  if (save) await safeSet({ [KEYS.backtest]: saved }).catch(() => undefined);
  return saved;
}
