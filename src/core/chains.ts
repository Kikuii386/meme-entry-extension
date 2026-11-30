import type { TfKey } from './types';

/** Dexscreener chainId → GeckoTerminal network id */
export const CHAIN_TO_GT: Record<string, string> = {
  solana: 'solana',
  ethereum: 'eth',
  bsc: 'bsc',
  base: 'base',
  arbitrum: 'arbitrum',
  polygon: 'polygon_pos',
  avalanche: 'avax',
  ton: 'ton',
  sui: 'sui-network',
  optimism: 'optimism',
  blast: 'blast',
  sonic: 'sonic',
  abstract: 'abstract',
  unichain: 'unichain',
  hyperevm: 'hyperevm',
  monad: 'monad',
  tron: 'tron',
};

export interface TfSpec {
  tf: 'minute' | 'hour';
  agg: number;
  sec: number;
}
export const TFS: Record<TfKey, TfSpec> = {
  '1m': { tf: 'minute', agg: 1, sec: 60 },
  '5m': { tf: 'minute', agg: 5, sec: 300 },
  '15m': { tf: 'minute', agg: 15, sec: 900 },
  '1h': { tf: 'hour', agg: 1, sec: 3600 },
  '4h': { tf: 'hour', agg: 4, sec: 14400 },
};

export function poolAgeHours(pairCreatedAt: number | null | undefined, nowMs = Date.now()): number {
  return pairCreatedAt ? (nowMs - pairCreatedAt) / 3.6e6 : Infinity;
}

export function explorerUrl(chain: string, token: string): string | null {
  const t = encodeURIComponent(token);
  const m: Record<string, string> = {
    solana: `https://solscan.io/token/${t}`,
    ethereum: `https://etherscan.io/token/${t}`,
    bsc: `https://bscscan.com/token/${t}`,
    base: `https://basescan.org/token/${t}`,
    arbitrum: `https://arbiscan.io/token/${t}`,
    polygon: `https://polygonscan.com/token/${t}`,
    avalanche: `https://snowtrace.io/token/${t}`,
  };
  return m[chain] ?? null;
}

export function gmgnUrl(chain: string, token: string): string | null {
  const g: Record<string, string> = { solana: 'sol', ethereum: 'eth', bsc: 'bsc', base: 'base' };
  return g[chain] ? `https://gmgn.ai/${g[chain]}/token/${encodeURIComponent(token)}` : null;
}
