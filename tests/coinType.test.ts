import { CHAIN_QUOTES, coinKind, quoteAccepted } from '../src/core/coinType';
import { CHAIN_TO_GT } from '../src/core/chains';

const k = (symbol: string, name = symbol) => coinKind({ symbol, name });

describe('coinKind (v0.3 spec §1 check 1)', () => {
  it.each([
    ['USDT', 'Tether USD'], ['USDC', 'USD Coin'], ['USD1', 'World Liberty Financial USD'], ['DAI', 'Dai Stablecoin'],
    ['USDe', 'Ethena USDe'], ['PYUSD', 'PayPal USD'], ['FDUSD', 'First Digital USD'], ['USDC.e', 'Bridged USDC'],
    ['axlUSDC', 'Axelar Wrapped USDC'], ['USDbC', 'USD Base Coin'], ['BSC-USD', 'Binance-Peg BSC-USD'], ['EURC', 'Euro Coin'],
    ['XYZ', 'Some Stablecoin'],
  ])('stablecoin: %s (%s)', (s, n) => expect(k(s, n)).toBe('stablecoin'));

  it.each([
    ['WBTC', 'Wrapped BTC'], ['cbBTC', 'Coinbase Wrapped BTC'], ['BTCB', 'Binance-Peg BTCB Token'], ['WETH', 'Wrapped Ether'],
    ['stETH', 'Lido Staked ETH'], ['wstETH', 'Wrapped liquid staked Ether 2.0'], ['weETH', 'Wrapped eETH'], ['SOL', 'Wrapped SOL'],
    ['mSOL', 'Marinade staked SOL'], ['JitoSOL', 'Jito Staked SOL'], ['WBNB', 'Wrapped BNB'], ['ETH', 'Ether (Portal)'],
    ['BTC.b', 'Bitcoin'], ['WAVAX', 'Wrapped AVAX'], ['ABC', 'Wormhole Bridged ETH'],
  ])('wrapped / bridged / staked major: %s (%s)', (s, n) => expect(k(s, n)).toBe('wrapped'));

  it.each([
    ['TSLAx', 'Tesla xStock'], ['NVDAx', 'NVIDIA xStock'], ['SPYx', 'SP500 xStock'], ['TSLAon', 'Tesla (Ondo Tokenized)'],
    ['PAXG', 'PAX Gold'], ['XAUt', 'Tether Gold'], ['OUSG', 'Ondo Short-Term US Government Treasuries'],
  ])('tokenized asset: %s (%s)', (s, n) => expect(k(s, n)).toBe('tokenized'));

  it.each([
    ['BONK', 'Bonk'], ['WIF', 'dogwifhat'], ['JOB', 'DogWifJob'], ['PEPE', 'Pepe'], ['USDUC', 'unstable coin'], ['SOLAMA', 'Solama'],
    ['ETHBULL', 'Eth Bull'], ['WOJAK', 'Wojak'], ['BOSSx', 'Boss'], ['MOON', 'Moon'], ['STON', 'STON'], ['TRUMP', 'OFFICIAL TRUMP'],
    ['DOGS', "Dog's staked coin"], ['CHRISTMAS', 'Christmas'],
  ])('meme coin stays in: %s (%s)', (s, n) => expect(k(s, n)).toBeNull());
});

describe('quoteAccepted (v0.3 spec §1 check 2)', () => {
  it('every chain with candles has a quote list', () => {
    for (const chain of Object.keys(CHAIN_TO_GT)) expect(CHAIN_QUOTES[chain], chain).toBeDefined();
  });
  it('USDC / USDT / USD1 pass on any known chain; case does not matter', () => {
    for (const chain of Object.keys(CHAIN_QUOTES)) for (const q of ['USDC', 'usdt', 'USD1']) expect(quoteAccepted(chain, q)).toBe(true);
  });
  it('any stablecoin or wrapped major passes on any chain; a meme quote fails', () => {
    expect(quoteAccepted('solana', 'WETH')).toBe(true);
    expect(quoteAccepted('base', 'SOL')).toBe(true);
    expect(quoteAccepted('bsc', 'USD₮')).toBe(true);
    expect(quoteAccepted('ethereum', 'PEPE')).toBe(false);
    expect(quoteAccepted('solana', 'JUP')).toBe(false);
  });
  it('robinhood: ETH / WETH pass', () => {
    expect(quoteAccepted('robinhood', 'WETH')).toBe(true);
    expect(quoteAccepted('robinhood', 'ETH')).toBe(true);
  });
  it('USD₮ is a stablecoin', () => {
    expect(coinKind({ symbol: 'USD₮', name: '' })).toBe('stablecoin');
  });
  it('a chain not in the list → pass; null only without a quote symbol', () => {
    expect(quoteAccepted('mystery', 'XYZ')).toBe(true);
    expect(quoteAccepted('solana', '')).toBeNull();
    expect(quoteAccepted('solana', undefined)).toBeNull();
  });
});
