// Canonical pool addresses (v0.8.2): one Dexscreener lookup by the address as typed → the pairAddress the API returns.

import { needsCanonical } from '../core/address';
import type { PairRef } from '../shared/messages';
import { fetchPairs } from './api';
import { logError } from './errlog';
import type { Priority } from './queue';

/** the canonical address of a pool, or null when Dexscreener does not know it (or cannot be reached) */
export async function lookupCanonical(chain: string, addr: string, priority: Priority = 'high'): Promise<string | null> {
  try {
    const hit = (await fetchPairs(chain, [addr], priority)).value.find((p) => p.pairAddress.toLowerCase() === addr.toLowerCase());
    return hit?.pairAddress ?? null;
  } catch (e) {
    void logError('address', e, `${chain} lookup`);
    return null;
  }
}

/** the pair and its token address for a new trade (v0.8.4): canonical pair as in canonicalRef; no token when the lookup fails */
export async function pairAndToken(ref: PairRef): Promise<{ ref: PairRef; token: string | null }> {
  try {
    const p = (await fetchPairs(ref.chain, [ref.pair], 'high')).value.find((x) => x.pairAddress.toLowerCase() === ref.pair.toLowerCase());
    if (p) return { ref: needsCanonical(ref.chain, ref.pair) ? { chain: ref.chain, pair: p.pairAddress } : ref, token: p.baseToken.address || null };
  } catch (e) {
    void logError('address', e, `${ref.chain} lookup`);
  }
  return { ref, token: null };
}

/** a ref from a page URL → the ref to store; only a lower-cased non-EVM address is looked up, a failed lookup keeps it as it was */
export async function canonicalRef(ref: PairRef, priority: Priority = 'high'): Promise<PairRef> {
  if (!needsCanonical(ref.chain, ref.pair)) return ref;
  const pair = await lookupCanonical(ref.chain, ref.pair, priority);
  return pair ? { chain: ref.chain, pair } : ref;
}
