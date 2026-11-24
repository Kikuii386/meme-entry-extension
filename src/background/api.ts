import { parseGtOhlcv } from '../core/candles';
import { CHAIN_TO_GT, TFS } from '../core/chains';
import type { ParsedInput } from '../core/parse';
import { pickPool } from '../core/pool';
import type { Candle, DexPair, HoneypotReport, HoneypotResult, PoolContext, RugReport, RugResult, TfKey } from '../core/types';
import { GT_GAP_SEC } from '../shared/watch';
import { TtlCache } from './cache';
import { errMsg, getJSON } from './http';
import { RateQueue, type Priority } from './queue';

// One queue per host — the only place API calls are spaced (SPEC §3).
export const queues = {
  dex: new RateQueue('dexscreener', 210), // 300/min
  gt: new RateQueue('geckoterminal', GT_GAP_SEC * 1000, 60_000), // ~10/min keyless; 429 → pause 60s
  rug: new RateQueue('rugcheck', 1000),
  hp: new RateQueue('honeypot', 1000),
};

const cache = new TtlCache();
const DEX = 'https://api.dexscreener.com';
const enc = encodeURIComponent;

const pairsOf = (j: { pairs?: DexPair[] | null; pair?: DexPair | null }): DexPair[] =>
  (j?.pairs ?? (j?.pair ? [j.pair] : [])).filter((p): p is DexPair => !!p && !!p.pairAddress && !!p.baseToken);

export function fetchTokenPairs(token: string, priority: Priority = 'high'): Promise<DexPair[]> {
  return cache.get(`dex:t:${token}`, 15_000, () =>
    queues.dex.run(() => getJSON<{ pairs?: DexPair[] }>(`${DEX}/latest/dex/tokens/${enc(token)}`), priority).then(pairsOf),
  );
}

/** Up to 30 pairs per call (SPEC §3). */
export async function fetchPairs(chain: string, pairAddrs: string[], priority: Priority = 'low'): Promise<DexPair[]> {
  const out: DexPair[] = [];
  for (let s = 0; s < pairAddrs.length; s += 30) {
    const chunk = pairAddrs.slice(s, s + 30).map(enc).join(',');
    const j = await queues.dex.run(() => getJSON<{ pairs?: DexPair[] }>(`${DEX}/latest/dex/pairs/${enc(chain)}/${chunk}`), priority);
    out.push(...pairsOf(j));
  }
  return out;
}

/** Resolve a page / CA to the pool to analyse plus aggregate liquidity over the token's pools. */
export async function loadPoolContext(inp: ParsedInput, priority: Priority = 'high'): Promise<PoolContext> {
  let pairs: DexPair[] = [];
  let prefer: string | undefined;
  if (inp.type === 'pair') {
    prefer = inp.addr;
    const one = await fetchPairs(inp.chain, [inp.addr], priority).catch(() => [] as DexPair[]);
    const token = one[0]?.baseToken.address;
    // all pools of the token, so total liquidity and pool choice are right
    pairs = token ? await fetchTokenPairs(token, priority).catch(() => one) : [];
    if (one[0] && !pairs.some((p) => p.pairAddress === one[0].pairAddress)) pairs.unshift(one[0]);
    if (!pairs.length) pairs = await fetchTokenPairs(inp.addr, priority); // the "pair" was actually a token
  } else {
    pairs = await fetchTokenPairs(inp.addr, priority);
  }
  const ctx = pickPool(pairs, prefer);
  if (!ctx) throw new Error('ไม่พบเหรียญนี้บน Dexscreener');
  return ctx;
}

export function fetchRug(mint: string, priority: Priority = 'high'): Promise<RugResult> {
  return cache.get(`rug:${mint}`, 10 * 60_000, async (): Promise<RugResult> => {
    try {
      return { full: true, data: await queues.rug.run(() => getJSON<RugReport>(`https://api.rugcheck.xyz/v1/tokens/${enc(mint)}/report`, 25_000), priority) };
    } catch {
      try {
        return { full: false, data: await queues.rug.run(() => getJSON<RugReport>(`https://api.rugcheck.xyz/v1/tokens/${enc(mint)}/report/summary`), priority) };
      } catch (e2) {
        return { error: errMsg(e2) };
      }
    }
  }).then((r) => {
    if ('error' in r) cache.delete(`rug:${mint}`); // retry next time
    return r;
  });
}

export function fetchHoneypot(addr: string, chainID: number, priority: Priority = 'high'): Promise<HoneypotResult> {
  return cache.get(`hp:${chainID}:${addr}`, 10 * 60_000, async (): Promise<HoneypotResult> => {
    try {
      return { data: await queues.hp.run(() => getJSON<HoneypotReport>(`https://api.honeypot.is/v2/IsHoneypot?address=${enc(addr)}&chainID=${chainID}`), priority) };
    } catch (e) {
      return { error: errMsg(e) };
    }
  }).then((r) => {
    if ('error' in r) cache.delete(`hp:${chainID}:${addr}`);
    return r;
  });
}

/** 300 most recent candles from GeckoTerminal, oldest first. Cached ~1 min. */
export function fetchCandles(chain: string, pool: string, tfKey: TfKey, priority: Priority = 'high'): Promise<Candle[]> {
  const net = CHAIN_TO_GT[chain] || chain;
  const tf = TFS[tfKey];
  const url = `https://api.geckoterminal.com/api/v2/networks/${enc(net)}/pools/${enc(pool)}/ohlcv/${tf.tf}?aggregate=${tf.agg}&limit=300&currency=usd`;
  return cache.get(`gt:${net}:${pool}:${tfKey}`, Math.min(60_000, (tf.sec * 1000) / 2), () =>
    queues.gt.run(() => getJSON(url), priority).then(parseGtOhlcv),
  );
}
