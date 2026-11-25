import { pickPool } from '../src/core/pool';
import { holderStats, isConcentrated, lpLocked, safetyChecks, safetySummary } from '../src/core/safety';
import type { DexPair, PoolContext, RugReport } from '../src/core/types';
import { fixture } from './helpers';

const status = (items: { label: string; status: string }[], label: string) => items.find((x) => x.label === label)?.status;

function mkPair(over: Partial<DexPair> = {}): DexPair {
  return {
    chainId: 'solana', dexId: 'pumpswap', pairAddress: 'POOL1111111111111111111111111111111',
    baseToken: { address: 'TOKEN111111111111111111111111111111', name: 'T', symbol: 'T' },
    priceUsd: '0.001', txns: { h24: { buys: 500, sells: 400 }, h1: { buys: 20, sells: 20 } },
    liquidity: { usd: 50_000 }, marketCap: 300_000, pairCreatedAt: Date.now() - 48 * 3.6e6,
    info: { socials: [{ type: 'twitter', url: 'https://x.com/t' }] },
    ...over,
  };
}
const ctxOf = (pair: DexPair, totalLiq = pair.liquidity?.usd || 0): PoolContext => ({ pair, totalLiq, poolCount: 1, others: 0 });
const cleanRug = (over: Partial<RugReport> = {}) => ({
  full: true,
  data: {
    mintAuthority: null, freezeAuthority: null, rugged: false, risks: [],
    topHolders: [{ address: 'H1', pct: 3 }, { address: 'H2', pct: 2 }],
    markets: [{ pubkey: 'POOL1111111111111111111111111111111', marketType: 'pump_fun_amm', lp: { lpLockedPct: 100 } }],
    ...over,
  } as RugReport,
});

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

describe('safetyChecks (synthetic)', () => {
  it('passes a clean Solana token', () => {
    const items = safetyChecks(ctxOf(mkPair()), cleanRug(), null, 48);
    expect(safetySummary(items).safe).toBe('pass');
  });
  it('fails on open mint / freeze authority', () => {
    const items = safetyChecks(ctxOf(mkPair()), cleanRug({ mintAuthority: 'X', freezeAuthority: 'Y' }), null, 48);
    expect(status(items, 'Mint authority')).toBe('fail');
    expect(status(items, 'Freeze authority')).toBe('fail');
  });
  it('grades LP lock: <50 fail, <90 warn', () => {
    const lp = (pct: number) => cleanRug({ markets: [{ pubkey: 'POOL1111111111111111111111111111111', marketType: 'raydium', lp: { lpLockedPct: pct } }] });
    expect(status(safetyChecks(ctxOf(mkPair()), lp(40), null, 48), 'LP ล็อก / เผา')).toBe('fail');
    expect(status(safetyChecks(ctxOf(mkPair()), lp(80), null, 48), 'LP ล็อก / เผา')).toBe('warn');
  });
  it('skips LP for concentrated pools', () => {
    expect(isConcentrated({ labels: ['DLMM'], dexId: 'meteora' })).toBe(true);
    expect(isConcentrated({ labels: [], dexId: 'raydium' }, 'whirlpool')).toBe(true);
    expect(isConcentrated({ labels: ['CPMM'], dexId: 'raydium' })).toBe(false);
    const items = safetyChecks(ctxOf(mkPair({ dexId: 'orca', labels: ['wp'] })), cleanRug({ markets: [] }), null, 48);
    expect(status(items, 'LP ล็อก / เผา')).toBe('unknown');
  });
  it('excludes pool accounts from holder stats and downgrades old tokens', () => {
    const rug = cleanRug({
      topHolders: [{ address: 'POOLVAULT', owner: 'POOL1111111111111111111111111111111', pct: 40 }, { address: 'W1', pct: 8 }, { address: 'W2', pct: 1 }],
      knownAccounts: {},
    });
    const h = holderStats(rug.data)!;
    expect(h.max).toBe(8);
    expect(status(safetyChecks(ctxOf(mkPair()), rug, null, 48), 'กระเป๋าใหญ่สุด (ไม่นับ pool)')).toBe('fail');
    expect(status(safetyChecks(ctxOf(mkPair()), rug, null, 24 * 40), 'กระเป๋าใหญ่สุด (ไม่นับ pool)')).toBe('warn');
  });
  it('normalises holder fractions to percent', () => {
    expect(holderStats({ topHolders: [{ address: 'a', pct: 0.06 }, { address: 'b', pct: 0.01 }] })!.max).toBeCloseTo(6);
  });
  it('flags liquidity, Liq/MC and buy-only flow', () => {
    const items = safetyChecks(ctxOf(mkPair({ liquidity: { usd: 4000 }, marketCap: 1e6, txns: { h24: { buys: 100, sells: 0 } } })), cleanRug(), null, 48);
    expect(status(items, 'สภาพคล่อง')).toBe('fail');
    expect(status(items, 'Liquidity / Market Cap')).toBe('fail');
    expect(items.some((i) => i.label.includes('ขนาดไม้'))).toBe(false);
    expect(status(items, 'ขายได้จริงไหม')).toBe('fail');
  });
  it('treats low Liq/MC on big caps as a warning only', () => {
    const items = safetyChecks(ctxOf(mkPair({ liquidity: { usd: 1e6 }, marketCap: 100e6 })), cleanRug(), null, 48);
    expect(status(items, 'Liquidity / Market Cap')).toBe('warn');
  });
  it('maps RugCheck risks and rugged', () => {
    const items = safetyChecks(ctxOf(mkPair()), cleanRug({ rugged: true, risks: [{ name: 'Low LP', level: 'danger' }] }), null, 48);
    expect(status(items, 'สถานะ Rug')).toBe('fail');
    expect(status(items, 'RugCheck: ความเสี่ยงระดับอันตราย')).toBe('fail');
  });
  it('reports unknown when RugCheck failed', () => {
    expect(status(safetyChecks(ctxOf(mkPair()), { error: 'HTTP 500' }, null, 48), 'RugCheck')).toBe('unknown');
  });
  it('warns on a pool younger than 2h', () => {
    expect(status(safetyChecks(ctxOf(mkPair()), cleanRug(), null, 1), 'อายุ pool')).toBe('warn');
  });
  it('checks EVM honeypot and sell tax', () => {
    const pair = mkPair({ chainId: 'base', dexId: 'uniswap' });
    const hp = (isHoneypot: boolean, sellTax: number) => ({ data: { honeypotResult: { isHoneypot }, simulationResult: { buyTax: 0, sellTax } } });
    expect(status(safetyChecks(ctxOf(pair), null, hp(true, 0), 48), 'Honeypot')).toBe('fail');
    expect(status(safetyChecks(ctxOf(pair), null, hp(false, 12), 48), 'ภาษีซื้อ / ขาย')).toBe('fail');
    expect(status(safetyChecks(ctxOf(pair), null, hp(false, 7), 48), 'ภาษีซื้อ / ขาย')).toBe('warn');
    expect(status(safetyChecks(ctxOf(pair), null, hp(false, 0), 48), 'LP ล็อก / เผา')).toBe('unknown');
  });
  it('fail-safe: a Honeypot.is answer without a result is ❔, not "pass"', () => {
    const pair = mkPair({ chainId: 'base', dexId: 'uniswap' });
    const items = safetyChecks(ctxOf(pair), null, { data: { simulationSuccess: false } }, 48);
    expect(status(items, 'Honeypot')).toBe('unknown');
    expect(status(items, 'ภาษีซื้อ / ขาย')).toBe('unknown');
    expect(status(safetyChecks(ctxOf(pair), null, { data: {} }, 48), 'Honeypot')).toBe('unknown');
  });
  it('fail-safe: RugCheck summary only → Mint / Freeze / Holder are ❔ (not silently missing)', () => {
    const items = safetyChecks(ctxOf(mkPair()), { full: false, data: fixture('rug-bonk-summary.json') }, null, 48);
    for (const l of ['Mint authority', 'Freeze authority', 'การกระจายของ Holder']) expect(status(items, l)).toBe('unknown');
  });
  it('real rug-risk tokens are ❌', () => {
    const mint = safetyChecks(ctxOf(mkPair()), { full: true, data: fixture('rug-mint-open.json') }, null, 48);
    expect(status(mint, 'Mint authority')).toBe('fail');
    expect(status(mint, 'RugCheck: ความเสี่ยงระดับอันตราย')).toBe('fail');
    const lp = safetyChecks(ctxOf(mkPair()), { full: true, data: fixture('rug-lp-unlocked.json') }, null, 48);
    expect(lp.find((x) => x.label === 'RugCheck: ความเสี่ยงระดับอันตราย')?.detail).toContain('LP Unlocked');
    const rugged = safetyChecks(ctxOf(mkPair()), cleanRug({ rugged: true }), null, 48);
    expect(status(rugged, 'สถานะ Rug')).toBe('fail');
  });
});

describe('safetyChecks (real fixtures)', () => {
  it('BONK: Orca pool → LP unknown, big wallet on an old token is only a warning', () => {
    const ctx = pickPool(fixture('dex-tokens-bonk.json').pairs, '5zpyutJu9ee6jFymDGoK7F6S5Kczqtc9FomP3ueKuyA9')!;
    const rug = { full: true, data: fixture<RugReport>('rug-bonk.json') };
    const ageH = (Date.parse('2026-11-24') - ctx.pair.pairCreatedAt!) / 3.6e6;
    const items = safetyChecks(ctx, rug, null, ageH);
    expect(lpLocked(rug.data, ctx.pair.pairAddress)?.marketType).toBe('orca');
    expect(status(items, 'LP ล็อก / เผา')).toBe('unknown');
    expect(status(items, 'Mint authority')).toBe('pass');
    expect(status(items, 'กระเป๋าใหญ่สุด (ไม่นับ pool)')).toBe('warn');
    expect(status(items, 'RugCheck: ข้อควรระวัง')).toBe('warn');
    expect(safetySummary(items).safe).toBe('warn');
  });
  it('pumpswap: LP 100% burned passes', () => {
    const ctx = pickPool(fixture('dex-tokens-pumpswap.json').pairs)!;
    const rug = { full: true, data: fixture<RugReport>('rug-pumpswap.json') };
    const items = safetyChecks(ctx, rug, null, 24 * 20);
    expect(status(items, 'LP ล็อก / เผา')).toBe('pass');
    expect(status(items, 'Freeze authority')).toBe('pass');
  });
  it('DEGEN on Base: honeypot.is pass, LP unknown', () => {
    const ctx = pickPool(fixture('dex-tokens-degen.json').pairs)!;
    const items = safetyChecks(ctx, null, { data: fixture('hp-degen.json') }, 24 * 300);
    expect(ctx.pair.chainId).toBe('base');
    expect(status(items, 'Honeypot')).toBe('pass');
    expect(status(items, 'ภาษีซื้อ / ขาย')).toBe('pass');
    expect(status(items, 'LP ล็อก / เผา')).toBe('unknown');
  });
});
