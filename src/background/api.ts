import { candlesFromGt } from '../core/candles';
import { CHAIN_TO_GT, TFS } from '../core/chains';
import type { ParsedInput } from '../core/parse';
import { pickPool } from '../core/pool';
import { dexPairsResponse, gtOhlcvResponse } from '../core/schemas';
import type { Candle, DexPair, PoolContext, TfKey } from '../core/types';
import { parse, type Schema } from '../core/validate';
import { GT_GAP_SEC } from '../shared/watch';
import { TTL, TtlCache, type Fresh } from './cache';
import { logError } from './errlog';
import { getJSON, withRetry } from './http';
import { RateQueue, type Priority } from './queue';

// One queue per host — the only place API calls are spaced (SPEC §3). An HTTP 429
// pauses that host's queue (Retry-After when longer); the request is then retried.
export const queues = {
  dex: new RateQueue('dexscreener', 210, 30_000), // 300/min
  gt: new RateQueue('geckoterminal', GT_GAP_SEC * 1000, 60_000), // ~10/min keyless
  // backup web app (Apps Script): one call at a time, paused 60 s on 429 — writes are already spaced by the
  // 30-second alarm and the daily one, so no extra gap
  backup: new RateQueue('apps-script', 0, 60_000),
};

export const cache = new TtlCache();
const DEX = 'https://api.dexscreener.com';
const enc = encodeURIComponent;

/** queue → retry (5xx / network / timeout / 429, max 3) → validate. Failures are logged locally. */
async function request<T>(q: RateQueue, source: string, url: string, schema: Schema<T>, priority: Priority): Promise<T> {
  try {
    const json = await withRetry(() => q.run(() => getJSON(url), priority));
    return parse(source, schema, json);
  } catch (e) {
    void logError(source, e, url.replace(/^https:\/\//, ''));
    throw e;
  }
}

const dexSchema = dexPairsResponse((path, msg) => void logError('Dexscreener', `ข้าม pair ที่รูปแบบผิด: ${path} ${msg}`));

function dexGet(path: string, priority: Priority): Promise<Fresh<DexPair[]>> {
  return cache.get(`dex:${path}`, TTL.pair, () =>
    request(queues.dex, 'Dexscreener', `${DEX}${path}`, dexSchema, priority).then((j) => j.pairs ?? []),
  );
}

export function fetchTokenPairs(token: string, priority: Priority = 'high'): Promise<Fresh<DexPair[]>> {
  return dexGet(`/latest/dex/tokens/${enc(token)}`, priority);
}

/** Up to 30 pairs per call (SPEC §3). */
export async function fetchPairs(chain: string, pairAddrs: string[], priority: Priority = 'low'): Promise<Fresh<DexPair[]>> {
  const out: DexPair[] = [];
  let at = Date.now();
  for (let s = 0; s < pairAddrs.length; s += 30) {
    const chunk = pairAddrs.slice(s, s + 30).map(enc).join(',');
    const r = await dexGet(`/latest/dex/pairs/${enc(chain)}/${chunk}`, priority);
    out.push(...r.value);
    at = Math.min(at, r.at);
  }
  return { value: out, at };
}

/** Resolve a page / CA to the pool to analyse plus aggregate liquidity over the token's pools. */
export async function loadPoolContext(inp: ParsedInput, priority: Priority = 'high'): Promise<PoolContext> {
  let pairs: DexPair[] = [];
  let prefer: string | undefined;
  let at = Date.now();
  const take = (r: Fresh<DexPair[]>) => {
    at = Math.min(at, r.at);
    return r.value;
  };
  if (inp.type === 'pair') {
    prefer = inp.addr;
    const one = take(await fetchPairs(inp.chain, [inp.addr], priority));
    const token = one[0]?.baseToken.address;
    // all pools of the token, so total liquidity and pool choice are right
    pairs = token ? await fetchTokenPairs(token, priority).then(take, () => one) : [];
    if (one[0] && !pairs.some((p) => p.pairAddress === one[0].pairAddress)) pairs.unshift(one[0]);
    if (!pairs.length) pairs = take(await fetchTokenPairs(inp.addr, priority)); // the "pair" was actually a token
  } else {
    pairs = take(await fetchTokenPairs(inp.addr, priority));
  }
  const ctx = pickPool(pairs, prefer);
  if (!ctx) throw new Error('ไม่พบเหรียญนี้บน Dexscreener');
  return { ...ctx, fetchedAt: at };
}

/** 1000 most recent candles from GeckoTerminal (the API's maximum: ~10 days of 15m — the entry needs 3 days
 *  back plus today), oldest first. TTL follows the timeframe. */
export function fetchCandles(chain: string, pool: string, tfKey: TfKey, priority: Priority = 'high'): Promise<Fresh<Candle[]>> {
  const net = CHAIN_TO_GT[chain] || chain;
  const tf = TFS[tfKey];
  const url = `https://api.geckoterminal.com/api/v2/networks/${enc(net)}/pools/${enc(pool)}/ohlcv/${tf.tf}?aggregate=${tf.agg}&limit=1000&currency=usd`;
  return cache.get(`gt:${net}:${pool}:${tfKey}`, TTL.candles(tf.sec), () =>
    request(queues.gt, 'GeckoTerminal', url, gtOhlcvResponse, priority).then(candlesFromGt),
  );
}
