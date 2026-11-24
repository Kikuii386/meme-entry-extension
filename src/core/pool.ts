import type { DexPair, PoolContext } from './types';

export const tx24 = (p: DexPair): number => (p.txns?.h24?.buys || 0) + (p.txns?.h24?.sells || 0);
const liq = (p: DexPair): number => p.liquidity?.usd || 0;

/**
 * Pick the pool to analyse (SPEC §4):
 *  - the pool the user is viewing, if given and present;
 *  - otherwise the most-traded pool (24h buys+sells) among pools with liquidity ≥ $1K.
 *    Never pick by highest liquidity — fake pools with $15M "liquidity" and no trades exist.
 * Total liquidity (for Liq/MC) sums only same-token pools with 24h txns ≥ max(20, 1% of the main pool).
 */
export function pickPool(pairs: DexPair[], preferPairAddr?: string): PoolContext | null {
  if (!pairs.length) return null;
  let pick: DexPair | undefined;
  if (preferPairAddr) {
    const want = preferPairAddr.toLowerCase();
    pick = pairs.find((p) => String(p.pairAddress).toLowerCase() === want);
  }
  if (!pick) {
    const ok = pairs.filter((p) => liq(p) >= 1000);
    pick = (ok.length ? ok : pairs).slice().sort((a, b) => tx24(b) - tx24(a) || liq(b) - liq(a))[0];
  }
  const base = pick.baseToken.address;
  const minTx = Math.max(20, tx24(pick) * 0.01);
  const same = pairs.filter((p) => p.baseToken?.address === base && (p === pick || tx24(p) >= minTx));
  const totalLiq = same.reduce((a, p) => a + liq(p), 0) || liq(pick);
  return { pair: pick, totalLiq, poolCount: same.length, others: pairs.length - 1 };
}
