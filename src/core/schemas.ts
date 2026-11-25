// Response schemas for every API the extension calls (SPEC "Stability requirements").
// Only the fields the code reads are checked; anything else passes through.
// A mismatch is an error — the caller shows that data source as ❔, never as ✅.

import type { DexPair, HoneypotReport, RugReport } from './types';
import {
  anyObj, arr, arrLenient, bool, nullable, oneOf, nullish, num, numStr, obj, opt, record, str, tuple, type Schema,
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

const rugRisk = obj({ name: str, level: opt(str), description: opt(str) });
const rugHolder = obj({ address: opt(str), owner: opt(str), pct: opt(num), insider: opt(bool) });
const rugMarket = obj({ pubkey: opt(str), marketType: opt(str), lp: nullish(obj({ lpLockedPct: opt(num) })) });

/** null = revoked. When set, RugCheck sends either the pubkey or the authority's account info (an object). */
const authority = nullable(oneOf(str, anyObj, 'string, object or null'));

/** RugCheck /report — authorities must be present (null = revoked), so an empty object can never read as "revoked". */
export const rugReportSchema: Schema<RugReport> = obj({
  mintAuthority: authority,
  freezeAuthority: authority,
  rugged: opt(bool),
  risks: nullish(arr(rugRisk)),
  topHolders: nullish(arr(rugHolder)),
  markets: nullish(arr(rugMarket)),
  knownAccounts: nullish(record(obj({ name: opt(str), type: opt(str) }))),
  lpLockedPct: opt(num),
});

/** RugCheck /report/summary — no authorities or holders; risks must be present. */
export const rugSummarySchema: Schema<RugReport> = obj({
  rugged: opt(bool),
  risks: nullable(arr(rugRisk)),
  lpLockedPct: opt(num),
});

/** Honeypot.is /v2/IsHoneypot. A missing honeypotResult is allowed here and shown as ❔ by the checklist. */
export const honeypotSchema: Schema<HoneypotReport> = obj({
  simulationSuccess: opt(bool),
  honeypotResult: opt(obj({ isHoneypot: bool })),
  simulationResult: opt(obj({ buyTax: opt(num), sellTax: opt(num) })),
  contractCode: nullish(obj({ openSource: opt(bool) })),
});
