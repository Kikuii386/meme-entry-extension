import { pickPool } from '../src/core/pool';
import { FILTER, safetyChecks, safetySummary } from '../src/core/safety';
import type { DexPair, PoolContext } from '../src/core/types';
import { fixture } from './helpers';


function mkPair(over: Partial<DexPair> = {}): DexPair {
  return {
    chainId: 'solana', dexId: 'pumpswap', pairAddress: 'POOL1111111111111111111111111111111',
    baseToken: { address: 'TOKEN111111111111111111111111111111', name: 'T', symbol: 'T' },
    quoteToken: { address: 'So11111111111111111111111111111111111111112', name: 'Wrapped SOL', symbol: 'SOL' },
    priceUsd: '0.001', txns: { h24: { buys: 500, sells: 400 }, h1: { buys: 20, sells: 20 } },
    liquidity: { usd: 50_000 }, marketCap: 300_000, pairCreatedAt: Date.now() - 5 * 86400_000,
    info: { socials: [{ type: 'twitter', url: 'https://x.com/t' }] },
    ...over,
  };
}
const ctxOf = (pair: DexPair, totalLiq = pair.liquidity?.usd || 0): PoolContext => ({ pair, totalLiq, poolCount: 1, others: 0 });
describe('pickPool', () => {
  it('picks the most traded pool, not the highest liquidity', () => {
    const fake = mkPair({ pairAddress: 'FAKE', liquidity: { usd: 15_000_000 }, txns: { h24: { buys: 0, sells: 0 } } });
    const real = mkPair({ pairAddress: 'REAL', liquidity: { usd: 40_000 } });
    const ctx = pickPool([fake, real])!;
    expect(ctx.pair.pairAddress).toBe('REAL');
    expect(ctx.totalLiq).toBe(40_000); // fake pool has < 20 txns → excluded from total
    expect(ctx.poolCount).toBe(1);
  });
  it('honours the pool the user is viewing', () => {
    const a = mkPair({ pairAddress: 'AAA' }), b = mkPair({ pairAddress: 'BBB', txns: { h24: { buys: 1, sells: 1 } } });
    expect(pickPool([a, b], 'bbb')!.pair.pairAddress).toBe('BBB');
  });
  it('works on the real BONK response', () => {
    const ctx = pickPool(fixture('dex-tokens-bonk.json').pairs)!;
    expect(ctx.pair.baseToken.symbol).toBe('Bonk');
    expect(ctx.poolCount).toBeGreaterThanOrEqual(1);
    expect(ctx.totalLiq).toBeGreaterThanOrEqual(ctx.pair.liquidity!.usd!);
  });
  it('returns null for no pairs', () => expect(pickPool([])).toBeNull());
});

const D5 = 5 * 24;
const run = (over: Partial<DexPair> = {}, ageH = D5, totalLiq?: number) => safetyChecks(ctxOf(mkPair(over), totalLiq), ageH);
const reasons = (items: ReturnType<typeof run>) => items.filter((x) => x.status === 'fail').map((x) => x.ui?.reason);

describe('the six filters (v0.3 spec §1)', () => {
  it('exactly six checks, always in spec order', () => {
    expect(run().map((x) => x.ui?.name)).toEqual(['Coin type', 'Quote', 'Pool age', 'Liquidity', 'Liq / MC', 'Sells 24h']);
    expect(run({ chainId: 'base', dexId: 'uniswap', quoteToken: { address: '0x', name: 'Wrapped Ether', symbol: 'WETH' } }).length).toBe(6);
  });
  it('a clean coin passes every check', () => {
    expect(safetySummary(run()).safe).toBe('pass');
    expect(run().every((x) => x.status === 'pass')).toBe(true);
  });
  it('a failed coin keeps the short reasons as its note (side panel No trade rows)', () => {
    expect(safetySummary(run({}, 24))).toEqual({ safe: 'fail', safeNote: 'Pool < 4d' });
    expect(safetySummary(run({ baseToken: { address: 'x', name: 'USD Coin', symbol: 'USDC' } }, 24))).toEqual({ safe: 'fail', safeNote: 'Stablecoin, Pool < 4d' });
  });
  it('no RugCheck / Honeypot / mint / freeze / LP / holder / socials items remain', () => {
    const text = JSON.stringify(run({ info: {} }));
    expect(text).not.toMatch(/RugCheck|Honeypot|Mint|Freeze|LP lock|Holder|Socials/i);
  });

  it('1. coin type: stablecoin / wrapped / tokenized fail with a short reason', () => {
    expect(reasons(run({ baseToken: { address: 'x', name: 'USD Coin', symbol: 'USDC' } }))).toEqual(['Stablecoin']);
    expect(reasons(run({ baseToken: { address: 'x', name: 'Wrapped BTC', symbol: 'WBTC' } }))).toEqual(['Wrapped asset']);
    expect(reasons(run({ baseToken: { address: 'x', name: 'Tesla xStock', symbol: 'TSLAx' } }))).toEqual(['Tokenized asset']);
  });

  it('2. quote: the chain coin, its wrapped form, USDC / USDT / USD1 pass; others fail as "Quote <symbol>"', () => {
    const q = (chainId: string, symbol: string) => run({ chainId, quoteToken: { address: 'q', name: symbol, symbol } }).find((x) => x.ui?.name === 'Quote')!;
    for (const [c, s] of [['solana', 'SOL'], ['solana', 'USDC'], ['solana', 'USD1'], ['ethereum', 'WETH'], ['base', 'ETH'], ['bsc', 'WBNB'], ['bsc', 'USDT'], ['tron', 'TRX'], ['arbitrum', 'WETH']]) {
      expect(q(c, s).status, `${c} ${s}`).toBe('pass');
    }
    const bad = q('solana', 'JUP');
    expect(bad.status).toBe('fail');
    expect(bad.ui?.reason).toBe('Quote JUP');
    expect(q('bsc', 'WETH').status).toBe('pass'); // a wrapped major is accepted on any chain
  });
  it('2. quote: missing quote token → unknown (Incomplete data); a chain not in the list → pass', () => {
    expect(run({ quoteToken: undefined }).find((x) => x.ui?.name === 'Quote')?.status).toBe('unknown');
    expect(run({ chainId: 'mystery' }).find((x) => x.ui?.name === 'Quote')?.status).toBe('pass');
  });

  it('3. pool age: under 4 days fails "Pool < 4d"; unknown age → unknown', () => {
    expect(FILTER.minAgeHours).toBe(96);
    expect(reasons(run({}, 95.99))).toEqual(['Pool < 4d']);
    expect(reasons(run({}, 96))).toEqual([]);
    expect(reasons(run({}, 1))).toEqual(['Pool < 4d']);
    expect(run({}, Infinity).find((x) => x.ui?.name === 'Pool age')?.status).toBe('unknown');
  });

  it('4. liquidity: under $5,000 or missing fails "Liq < $5K"', () => {
    expect(reasons(run({ liquidity: { usd: 4999 } }, D5, 1e6))).toEqual(['Liq < $5K']);
    expect(reasons(run({ liquidity: { usd: 5000 } }, D5, 1e6))).toEqual([]);
    expect(reasons(run({ liquidity: undefined }, D5, 1e6))).toEqual(['Liq < $5K']);
  });

  it('5. Liq / MC: under 5% with MC ≤ $50M fails; MC above $50M never fails; uses all pools', () => {
    expect(reasons(run({ liquidity: { usd: 14_000 }, marketCap: 300_000 }))).toEqual(['Liq/MC 4.7%']);
    expect(reasons(run({ liquidity: { usd: 15_000 }, marketCap: 300_000 }))).toEqual([]); // exactly 5%
    expect(reasons(run({ liquidity: { usd: 100_000 }, marketCap: 50e6 }))).toEqual(['Liq/MC 0.2%']);
    expect(reasons(run({ liquidity: { usd: 100_000 }, marketCap: 50.1e6 }))).toEqual([]);
    expect(reasons(run({ liquidity: { usd: 10_000 }, marketCap: 300_000 }, D5, 20_000))).toEqual([]); // 20K over all pools = 6.7%
    expect(run({ marketCap: undefined, fdv: undefined }).find((x) => x.ui?.name === 'Liq / MC')?.status).toBe('unknown');
  });

  it('6. sells: more than 30 buys and zero sells in 24h fails "No sells 24h"', () => {
    expect(reasons(run({ txns: { h24: { buys: 31, sells: 0 } } }))).toEqual(['No sells 24h']);
    expect(reasons(run({ txns: { h24: { buys: 30, sells: 0 } } }))).toEqual([]);
    expect(reasons(run({ txns: { h24: { buys: 500, sells: 1 } } }))).toEqual([]);
    expect(run({ txns: {} }).find((x) => x.ui?.name === 'Sells 24h')?.status).toBe('unknown');
  });

  it('every fail reason is at most 3 words', () => {
    const items = run({ baseToken: { address: 'x', name: 'Tether', symbol: 'USDT' }, quoteToken: { address: 'q', name: 'J', symbol: 'JUP' }, liquidity: { usd: 100 }, txns: { h24: { buys: 99, sells: 0 } } }, 1);
    for (const r of reasons(items)) expect(r!.split(/\s+/).length).toBeLessThanOrEqual(3);
  });
});

describe('the six filters on real fixtures', () => {
  it('BONK (Orca) passes on Dexscreener data alone', () => {
    const ctx = pickPool(fixture('dex-tokens-bonk.json').pairs, '5zpyutJu9ee6jFymDGoK7F6S5Kczqtc9FomP3ueKuyA9')!;
    const items = safetyChecks(ctx, (Date.parse('2026-11-24') - ctx.pair.pairCreatedAt!) / 3.6e6);
    expect(items.find((x) => x.ui?.name === 'Coin type')?.status).toBe('pass');
    expect(items.find((x) => x.ui?.name === 'Quote')?.status).toBe('pass');
  });
  it('DEGEN on Base: WETH quote passes', () => {
    const ctx = pickPool(fixture('dex-tokens-degen.json').pairs)!;
    const items = safetyChecks(ctx, 24 * 300);
    expect(ctx.pair.chainId).toBe('base');
    expect(items.find((x) => x.ui?.name === 'Quote')?.status).toBe('pass');
  });
});
