// @vitest-environment happy-dom
// v0.8.2 (owner, 24 Dec): lower-cased Solana addresses. Dexscreener pages accept them, GeckoTerminal answers 404, so a
// held trade got no holdState and no exit alert (three/SOL since 24 Dec 13:14). The canonical pairAddress from the
// Dexscreener pairs API is what gets stored: on Entered / Watch, in a migration of what is stored, and on a
// GeckoTerminal 404 (one lookup, then retry). EVM addresses are never touched.
import { needsCanonical } from '../src/core/address';
import { holdingCards, warnLine } from '../src/sidepanel/model';
import { installChromeMock } from './chromeMock';
import { cleanPair, gtBody, liveCandles, PAIR } from './world';

const LOWER = PAIR.toLowerCase();
const EVM = '0xabcdef0123456789abcdef0123456789abcdef01';

interface Net { dex: string[]; gt: string[]; lookupFails?: boolean }
/** Dexscreener answers any case with the canonical pair; GeckoTerminal only knows the canonical (case-sensitive) address */
function serveWorld(net: Net) {
  const cs = liveCandles(null);
  globalThis.fetch = vi.fn(async (u: string) => {
    const res = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s });
    if (u.includes('api.dexscreener.com')) {
      net.dex.push(u);
      const m = u.match(/\/pairs\/([^/]+)\/(.+)$/);
      if (m && m[2].toLowerCase() === LOWER && !net.lookupFails) return res({ pairs: [cleanPair()] });
      return res({ pairs: [] });
    }
    net.gt.push(u);
    if (u.includes(`/pools/${PAIR}/`)) return res(gtBody(cs));
    return res({}, 404);
  }) as unknown as typeof fetch;
}
const trade = (pair: string, chain = 'solana', id = 'u1') => ({ id, chain, pair, symbol: 'three/SOL', entry: 0.002, entryT: Date.now() - 3600_000, sold: [{ t: Date.now() - 1800_000, px: 0.003 }], undo: null });
const watchItem = (pair: string, chain = 'solana') => ({ id: `${chain}:${pair}`, chain, pair, token: 'T', symbol: 'W', name: 'W/SOL', setup: true });

describe('needsCanonical', () => {
  it('a non-EVM address that is all lower case', () => {
    expect(needsCanonical('solana', LOWER)).toBe(true);
    expect(needsCanonical('solana', PAIR)).toBe(false);
    expect(needsCanonical('ton', 'abcdefghijklmnopqrstuvwxyz')).toBe(true);
  });
  it('EVM addresses (0x…) are never touched, whatever the case', () => {
    expect(needsCanonical('base', EVM)).toBe(false);
    expect(needsCanonical('ethereum', EVM.toUpperCase().replace('0X', '0x'))).toBe(false);
  });
});

describe('lower-cased Solana address (background)', () => {
  beforeEach(() => vi.resetModules());

  it('Entered with the address as typed in the URL stores the canonical pairAddress', async () => {
    const env = installChromeMock();
    serveWorld({ dex: [], gt: [] });
    const { canonicalRef } = await import('../src/background/address');
    expect(await canonicalRef({ chain: 'solana', pair: LOWER })).toEqual({ chain: 'solana', pair: PAIR });
    expect(await canonicalRef({ chain: 'solana', pair: PAIR })).toEqual({ chain: 'solana', pair: PAIR }); // already canonical: no lookup
    const net: Net = { dex: [], gt: [] };
    serveWorld(net);
    expect(await canonicalRef({ chain: 'base', pair: EVM })).toEqual({ chain: 'base', pair: EVM });
    expect(net.dex).toHaveLength(0);
    expect(env.store).toBeDefined();
  });
  it('a lookup that fails keeps the address as it was (never blocks the press)', async () => {
    installChromeMock();
    serveWorld({ dex: [], gt: [], lookupFails: true });
    const { canonicalRef } = await import('../src/background/address');
    expect(await canonicalRef({ chain: 'solana', pair: LOWER })).toEqual({ chain: 'solana', pair: LOWER });
  });

  it('migration: stored trades and watch items replace the address, ids / presses / history stay; EVM untouched', async () => {
    const env = installChromeMock();
    const net: Net = { dex: [], gt: [] };
    serveWorld(net);
    env.sync['trade:u1'] = trade(LOWER);
    env.sync['trade:u2'] = trade(EVM, 'base', 'u2');
    env.sync[`w:solana:${LOWER}`] = watchItem(LOWER);
    const wl = await import('../src/background/watchlist');
    expect(await wl.repairAddresses()).toBe(2);
    const t1 = env.sync['trade:u1'] as { id: string; pair: string; sold: unknown[]; entry: number };
    expect([t1.id, t1.pair, t1.sold.length, t1.entry]).toEqual(['u1', PAIR, 1, 0.002]);
    expect((env.sync['trade:u2'] as { pair: string }).pair).toBe(EVM);
    const [w] = await wl.getList();
    expect([w.id, w.pair]).toEqual([`solana:${LOWER}`, PAIR]);
    expect(net.dex.every((u) => !u.includes(EVM))).toBe(true);
    expect(await wl.repairAddresses()).toBe(0); // second run: nothing to do, no lookup
    const calls = net.dex.length;
    await wl.repairAddresses();
    expect(net.dex.length).toBe(calls);
  });

  it('GeckoTerminal 404 on a held pool: one Dexscreener lookup, the address is replaced, the read is retried and works', async () => {
    const env = installChromeMock();
    const net: Net = { dex: [], gt: [] };
    serveWorld(net);
    env.sync['trade:u1'] = trade(LOWER);
    const wl = await import('../src/background/watchlist');
    const { DEFAULT_SETTINGS } = await import('../src/core/settings');
    const run = wl.scanHoldings(DEFAULT_SETTINGS);
    await vi.waitFor(async () => expect(await run).toBe(1), { timeout: 15_000 });
    expect(net.gt[0]).toContain(`/pools/${LOWER}/`);
    expect(net.gt[net.gt.length - 1]).toContain(`/pools/${PAIR}/`);
    expect(net.dex.filter((u) => u.includes('/latest/dex/pairs/'))).toHaveLength(1);
    expect((env.sync['trade:u1'] as { pair: string }).pair).toBe(PAIR);
    const hs = env.store.holdState as Record<string, { price: number; unreadable?: boolean }>;
    expect(hs.u1.price).toBeGreaterThan(0);
    expect(hs.u1.unreadable).toBeFalsy();
  }, 30_000);

  it('a pool that still cannot be read: the lookup runs once per scan, holdState says unreadable', async () => {
    const env = installChromeMock();
    const net: Net = { dex: [], gt: [], lookupFails: true };
    serveWorld(net);
    env.sync['trade:u1'] = trade(LOWER);
    const wl = await import('../src/background/watchlist');
    const { DEFAULT_SETTINGS } = await import('../src/core/settings');
    await wl.scanHoldings(DEFAULT_SETTINGS);
    expect(net.gt).toHaveLength(1); // no retry without a new address
    expect(net.dex.filter((u) => u.includes('/latest/dex/pairs/'))).toHaveLength(1);
    const hs = env.store.holdState as Record<string, { unreadable?: boolean }>;
    expect(hs.u1.unreadable).toBe(true);
  }, 30_000);

  it('an EVM pool answering 404 is not looked up', async () => {
    const env = installChromeMock();
    const net: Net = { dex: [], gt: [] };
    serveWorld(net);
    env.sync['trade:u2'] = trade(EVM, 'base', 'u2');
    const wl = await import('../src/background/watchlist');
    const { DEFAULT_SETTINGS } = await import('../src/core/settings');
    await wl.scanHoldings(DEFAULT_SETTINGS);
    expect(net.dex.filter((u) => u.includes('/pairs/'))).toHaveLength(0);
    expect((env.store.holdState as Record<string, { unreadable?: boolean }>).u2.unreadable).toBe(true);
  }, 30_000);
});

describe('Holding card: a pool that cannot be read', () => {
  it('shows "Can\'t read this pool" as its warning line, the result stays "–"', () => {
    const t = trade(LOWER);
    const state = { pending: null, price: 0, at: Date.now(), unreadable: true };
    expect(warnLine(state)).toBe("Can't read this pool");
    const { cards } = holdingCards([{ trade: t as never, state }], 'price', 0.5, 0.005);
    expect(cards[0].warn).toBe("Can't read this pool");
    expect(cards[0].pl.text).toBe('–');
    expect(warnLine({ pending: null, price: 1, at: 0 })).toBeNull();
  });
});
