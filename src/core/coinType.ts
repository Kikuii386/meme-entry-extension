// Coins that are not meme coins: stablecoins, wrapped / bridged / staked versions of the big chain
// coins, and tokenized real-world assets (v0.3 spec §1, check 1). Name lists + patterns, so every
// case can be tested. Matching is on the base token's symbol and name from Dexscreener.

export type CoinKind = 'stablecoin' | 'wrapped' | 'tokenized';

export const COIN_KIND_REASON: Record<CoinKind, string> = {
  stablecoin: 'Stablecoin',
  wrapped: 'Wrapped asset',
  tokenized: 'Tokenized asset',
};

const STABLE_SYMBOLS = new Set([
  'USDT', 'USD₮', 'USDC', 'USD1', 'DAI', 'USDS', 'USDE', 'SUSDE', 'FDUSD', 'PYUSD', 'TUSD', 'USDD', 'FRAX', 'FRXUSD', 'LUSD', 'GUSD',
  'USDP', 'BUSD', 'USDB', 'CRVUSD', 'GHO', 'USDY', 'SUSD', 'USD0', 'RLUSD', 'USDG', 'USDX', 'USDH', 'USDL', 'USDM', 'DOLA',
  'MIM', 'EURC', 'EURT', 'EURS', 'AEUR', 'XSGD', 'UST', 'USTC', 'USDT0', 'USDBC', 'USDC.E', 'USDT.E', 'AUSD', 'USDA', 'HYUSD', 'USR',
]);
/** USDC.e, axlUSDC, USDbC, BSC-USD … (one short prefix / suffix around a dollar ticker) */
const STABLE_SYMBOL_RE = /^(?:[a-z]{1,4}[-.]?)?(?:usdc|usdt)(?:[-.]?[a-z0-9]{1,2})?$|^(?:[a-z]{1,4}[-.]?)?usd(?:[-.][a-z0-9]{1,2}|\d)?$/i;
const STABLE_NAME_RE = /\bstable ?coin\b|\btether\b|\busd ?coin\b|\bus dollar\b|\bdollar[- ]pegged\b/i;

/** the big chain coins whose wrapped / bridged / staked forms are not meme coins */
const MAJORS = ['btc', 'xbt', 'bitcoin', 'eth', 'ether', 'ethereum', 'sol', 'solana', 'bnb', 'trx', 'tron', 'avax', 'avalanche', 'matic', 'polygon', 'ton', 'sui', 'hype', 'sonic'];
const MAJOR_TICKERS = new Set(['BTC', 'ETH', 'SOL', 'BNB', 'TRX', 'AVAX', 'MATIC', 'POL', 'TON', 'SUI', 'HYPE', 'MON']);
const WRAPPED_SYMBOLS = new Set([
  'WBTC', 'CBBTC', 'TBTC', 'BTCB', 'BTC.B', 'LBTC', 'SOLVBTC', 'FBTC', 'UNIBTC', 'ENZOBTC', 'KBTC', 'ZBTC', 'XBTC', 'UBTC',
  'WETH', 'STETH', 'WSTETH', 'RETH', 'CBETH', 'WEETH', 'EETH', 'EZETH', 'METH', 'CMETH', 'RSETH', 'OSETH', 'SFRXETH', 'FRXETH', 'ETHX', 'WBETH', 'SWETH', 'ETH.E',
  'WSOL', 'MSOL', 'JITOSOL', 'BSOL', 'JUPSOL', 'STSOL', 'INF', 'HSOL', 'BNSOL', 'DSOL', 'VSOL', 'LST', 'SSOL', 'PICOSOL', 'BONKSOL', 'HUBSOL', 'STRONGSOL',
  'WBNB', 'SLISBNB', 'BNBX', 'STKBNB', 'ABNBC', 'ANKRBNB',
  'WTRX', 'STRX', 'WAVAX', 'SAVAX', 'GGAVAX', 'WMATIC', 'WPOL', 'STMATIC', 'MATICX', 'TSTON', 'STTON', 'PTON', 'WTON',
  'HASUI', 'AFSUI', 'VSUI', 'SPRINGSUI', 'WHYPE', 'KHYPE', 'STHYPE', 'WMON', 'WS', 'STS',
]);
const MAJOR_RE = MAJORS.join('|');
/** wBTC, stETH, jitoSOL, cbBTC, BTC.b, ETH.e … — a short prefix or suffix on a major ticker */
const WRAPPED_SYMBOL_RE = new RegExp(`^(?:w|st|wst|cb|we|ez|cm|rs|os|sfrx|frx|jito|jup|ankr|solv)(?:btc|eth|sol|bnb|trx|avax|matic|pol|ton|sui|hype|mon)$|^(?:btc|eth|sol|bnb|avax)(?:\\.[be]|x)$`, 'i');
const WRAPPED_NAME_RE = new RegExp(`\\b(?:wrapped|bridged|staked|restaked|liquid staking|wormhole|portal)\\b.*\\b(?:${MAJOR_RE})\\b|\\b(?:${MAJOR_RE})\\b.*\\b(?:wrapped|bridged|staked|wormhole)\\b`, 'i');

const TOKENIZED_SYMBOLS = new Set(['PAXG', 'XAUT', 'XAUM', 'KAU', 'KAG', 'CGO', 'DGX', 'PMGT', 'GLDX', 'SLVX', 'OUSG', 'USYC', 'BUIDL', 'BENJI', 'STBT', 'TBILL']);
/** Backed xStocks (TSLAx, NVDAx …) and Ondo tokenized stocks (TSLAon …) need the name to agree */
const XSTOCK_SYMBOL_RE = /^[A-Z]{1,5}x$/;
const ONDO_SYMBOL_RE = /^[A-Z]{1,5}on$/;
const TOKENIZED_NAME_RE = /\bx ?stocks?\b|\btokeni[sz]ed\b|\btreasury (?:bill|bond)s?\b|\bt-?bills?\b|\bgold token\b|\bpax gold\b|\btether gold\b/i;

/** null = none of the three kinds (a coin this extension screens) */
export function coinKind(token: { symbol?: string; name?: string }): CoinKind | null {
  const sym = (token.symbol ?? '').trim();
  const name = (token.name ?? '').trim();
  const SYM = sym.toUpperCase();
  // tokenized first: "Tether Gold" is gold, not a dollar
  if (TOKENIZED_SYMBOLS.has(SYM) || TOKENIZED_NAME_RE.test(name)) return 'tokenized';
  if (STABLE_SYMBOLS.has(SYM) || STABLE_SYMBOL_RE.test(sym) || STABLE_NAME_RE.test(name)) return 'stablecoin';
  if ((XSTOCK_SYMBOL_RE.test(sym) && /stock/i.test(name)) || (ONDO_SYMBOL_RE.test(sym) && /ondo/i.test(name))) return 'tokenized';
  if (MAJOR_TICKERS.has(SYM) || WRAPPED_SYMBOLS.has(SYM) || WRAPPED_SYMBOL_RE.test(sym) || WRAPPED_NAME_RE.test(name)) return 'wrapped';
  return null;
}

/**
 * Accepted quote tokens per chain (check 2): the chain's own coin, its wrapped form, USDC, USDT, USD1.
 * A chain missing here cannot be judged → the check is unknown (Incomplete data).
 */
const STABLE_QUOTES = ['USDC', 'USDT', 'USD1'];
const ETH_L2 = ['ETH', 'WETH'];
export const CHAIN_QUOTES: Record<string, string[]> = {
  solana: ['SOL', 'WSOL'],
  ethereum: ETH_L2,
  base: ETH_L2,
  arbitrum: ETH_L2,
  optimism: ETH_L2,
  blast: ETH_L2,
  abstract: ETH_L2,
  unichain: ETH_L2,
  bsc: ['BNB', 'WBNB'],
  polygon: ['POL', 'WPOL', 'MATIC', 'WMATIC'],
  avalanche: ['AVAX', 'WAVAX'],
  ton: ['TON', 'WTON', 'PTON'],
  sui: ['SUI'],
  sonic: ['S', 'WS'],
  hyperevm: ['HYPE', 'WHYPE'],
  monad: ['MON', 'WMON'],
  tron: ['TRX', 'WTRX'],
  robinhood: ETH_L2,
};

/**
 * true when the quote is the chain's own coin (or its wrapped form), USDC / USDT / USD1, or any
 * stablecoin / wrapped major (coinKind) on any chain; true on a chain not in CHAIN_QUOTES.
 * null only when the quote symbol is missing.
 */
export function quoteAccepted(chainId: string, quoteSymbol: string | undefined): boolean | null {
  const raw = (quoteSymbol ?? '').trim();
  const q = raw.toUpperCase();
  if (!q) return null;
  const kind = coinKind({ symbol: raw, name: '' });
  if (kind === 'stablecoin' || kind === 'wrapped') return true;
  const list = CHAIN_QUOTES[chainId];
  if (!list) return true;
  return list.includes(q) || STABLE_QUOTES.includes(q);
}
