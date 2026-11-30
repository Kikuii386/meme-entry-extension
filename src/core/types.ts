// Shared data shapes. API types list only the fields this extension reads
// (verified against real responses — see tests/fixtures).

export interface Candle {
  /** bar open time, unix seconds */
  t: number;
  o: number;
  h: number;
  l: number;
  c: number;
  v: number;
}

export type TfKey = '1m' | '5m' | '15m' | '1h' | '4h';
export type TfSetting = 'auto' | TfKey;

export type CheckStatus = 'pass' | 'warn' | 'fail' | 'unknown';
export interface CheckItem {
  label: string;
  status: CheckStatus;
  detail: string;
  /** chart-overlay copy (English, no sentences): name + short value; `reason` (≤ 3 words) names a
   *  failed check, `source` names what is missing for an unknown one */
  ui?: { name: string; value: string; reason?: string; source?: string };
}

export interface TxnCount {
  buys: number;
  sells: number;
}

export interface DexPair {
  chainId: string;
  dexId: string;
  url?: string;
  pairAddress: string;
  labels?: string[];
  baseToken: { address: string; name: string; symbol: string };
  quoteToken?: { address: string; name: string; symbol: string };
  priceNative?: string;
  priceUsd?: string;
  txns?: Partial<Record<'m5' | 'h1' | 'h6' | 'h24', TxnCount>>;
  volume?: Partial<Record<'m5' | 'h1' | 'h6' | 'h24', number>>;
  priceChange?: Partial<Record<'m5' | 'h1' | 'h6' | 'h24', number>>;
  liquidity?: { usd?: number; base?: number; quote?: number };
  fdv?: number;
  marketCap?: number;
  /** ms since epoch */
  pairCreatedAt?: number;
  info?: {
    imageUrl?: string;
    websites?: { url: string; label?: string }[];
    socials?: { type?: string; url: string }[];
  };
}

/** The selected pool plus liquidity aggregated over the token's active pools. */
export interface PoolContext {
  pair: DexPair;
  totalLiq: number;
  poolCount: number;
  /** number of other pools returned for the token */
  others: number;
  /** ms epoch when the Dexscreener data was fetched */
  fetchedAt?: number;
}

export type VerdictClass = 'no' | 'wait' | 'caution' | 'go';
export interface Verdict {
  cls: VerdictClass;
  title: string;
  sub: string;
}
