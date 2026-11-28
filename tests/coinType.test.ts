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
  it('another chain\'s coin fails', () => {
    expect(quoteAccepted('solana', 'WETH')).toBe(false);
    expect(quoteAccepted('base', 'SOL')).toBe(false);
    expect(quoteAccepted('ethereum', 'PEPE')).toBe(false);
  });
  it('unknown chain or missing symbol → null (unknown)', () => {
    expect(quoteAccepted('mystery', 'SOL')).toBeNull();
    expect(quoteAccepted('solana', '')).toBeNull();
    expect(quoteAccepted('solana', undefined)).toBeNull();
  });
});
