// Response schemas for every API the extension calls (SPEC "Stability requirements").
// Only the fields the code reads are checked; anything else passes through.
// A mismatch is an error — the caller shows that data source as ❔, never as ✅.

import type { DexPair } from './types';
import {
  arr, arrLenient, nullable, num, numStr, obj, opt, str, tuple, type Schema,
} from './validate';

const txn = obj({ buys: num, sells: num });
const window4 = <T>(s: Schema<T>) => obj({ m5: opt(s), h1: opt(s), h6: opt(s), h24: opt(s) });

export const dexPairSchema: Schema<DexPair> = obj({
  chainId: str,
  dexId: str,
  url: opt(str),
  pairAddress: str,
  labels: opt(arr(str)),
  baseToken: obj({ address: str, name: str, symbol: str }),
  quoteToken: opt(obj({ address: str, name: str, symbol: str })),
  priceNative: opt(numStr),
  priceUsd: opt(numStr),
  txns: opt(window4(txn)),
  volume: opt(window4(num)),
  priceChange: opt(window4(num)),
  liquidity: opt(obj({ usd: opt(num), base: opt(num), quote: opt(num) })),
  fdv: opt(num),
  marketCap: opt(num),
  pairCreatedAt: opt(num),
  info: opt(obj({
    imageUrl: opt(str),
    websites: opt(arr(obj({ url: str, label: opt(str) }))),
    socials: opt(arr(obj({ type: opt(str), url: str }))),
  })),
});

/** /latest/dex/tokens/… and /latest/dex/pairs/… — `pairs` must be present (null = not found).
 *  A single malformed pair is dropped and reported, the rest are kept. */
export const dexPairsResponse = (onDrop?: (path: string, msg: string) => void) =>
  obj({ pairs: nullable(arrLenient(dexPairSchema, onDrop)) });

/** GeckoTerminal OHLCV: rows of [ts, o, h, l, c, v], all numbers. */
export const gtOhlcvResponse = obj({
  data: obj({ attributes: obj({ ohlcv_list: arr(tuple(num, 6)) }) }),
});
