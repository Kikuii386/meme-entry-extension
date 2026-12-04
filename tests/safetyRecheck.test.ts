// v0.7.3 (owner, 3 Dec, CASHCAT): a watched coin's safety was checked once on Add and never again, so a check
// that was unknown then stayed unknown ("Incomplete data" in Watching) while the Dexscreener card showed Entry.
// Now: coins whose safety is not known (not pass, not fail) are rechecked right before an Entry / Entry reached
// alert is built, and by the scan at most every 6 h. Still unknown → Entry with "check safety"; fail → No trade.
import { entryCard } from '../src/shared/alertText';
import type { WatchItem } from '../src/shared/watch';
import { watchGroups } from '../src/sidepanel/model';
import { installChromeMock } from './chromeMock';
import { fixture } from './helpers';
import { liveCandles } from './world';

const PUMP_PAIR = 'HAUVBmNthCFmG9SRXMvZ1GAXNpU955hkPdSAsC2cx4C8';
type Dex = 'pass' | 'unknown' | 'fail';

/** Dexscreener answers by `state.dex`: unknown = no 24h txns (Sells 24h unknown), fail = Liq < $5K */
function mockFetch(state: { dex: Dex; candles: ReturnType<typeof liveCandles> }) {
  const dex = fixture('dex-tokens-pumpswap.json');
  const calls = { dex: 0 };
  globalThis.fetch = vi.fn(async (u: string) => {
    if (u.includes('api.dexscreener.com')) {
      calls.dex++;
      const pairs = dex.pairs.map((p: Record<string, unknown>) => {
        const q: Record<string, unknown> = { ...p, priceUsd: '0.002' };
        if (state.dex === 'unknown') delete q.txns;
        if (state.dex === 'fail') q.liquidity = { usd: 1000 };
        return q;
      });
      return new Response(JSON.stringify({ pairs }), { status: 200 });
    }
    const cs = state.candles;
    return new Response(JSON.stringify({ data: { attributes: { ohlcv_list: cs.slice().reverse().map((x) => [x.t, x.o, x.h, x.l, x.c, x.v]) } } }), { status: 200 });
  }) as unknown as typeof fetch;
  return calls;
}

async function setup(atAdd: Dex, candles = liveCandles()) {
  const env = installChromeMock();
  env.sync.settings = { chromeNotify: true };
  const state = { dex: atAdd, candles };
  const calls = mockFetch(state);
  const wl = await import('../src/background/watchlist');
  (await import('../src/background/alerts')).setNotifier(wl.notify);
  await wl.addRef({ chain: 'solana', pair: PUMP_PAIR });
  const clear = async () => (await import('../src/background/api')).cache.clear();
  const set = async (d: Dex) => {
    state.dex = d;
    await clear();
  };
  return { env, wl, state, calls, set, clear };
}
const titles = (env: ReturnType<typeof installChromeMock>) => env.notifications.map((n) => n.title.split('  ')[0]);

describe('safety recheck for watched coins (v0.7.3)', () => {
  beforeEach(() => vi.resetModules());
  afterEach(() => vi.useRealTimers());

  it('unknown at Add, pass on the recheck before the Entry alert → Entry in Watching and a plain Entry card', async () => {
    const { env, wl, set } = await setup('unknown');
    expect((await wl.getList())[0].safe).toBe('warn');
    await set('pass');
    await wl.scan();
    const [w] = await wl.getList();
    expect(w.safe).toBe('pass');
    expect(w.sig).toBe('entry');
    expect(w.entryCheck ?? null).toBeNull();
    expect(titles(env)).toEqual(['🟩 Entry now']);
    expect(env.notifications[0].message).not.toMatch(/Safety|check/);
    expect(watchGroups([w], 'mcap').ready[0].top).toEqual({ text: 'Entry', tone: 'moss' });
  }, 20_000);

  it('still unknown → Ready to buy "Entry, check safety" (ochre) and the card line with the unknown checks', async () => {
    const { env, wl } = await setup('unknown');
    await wl.scan();
    const [w] = await wl.getList();
    expect(w.safe).toBe('warn');
    expect(w.sig).toBe('entry');
    expect(w.entryCheck).toBe('safety');
    const g = watchGroups([w], 'mcap');
    expect(g.ready.map((r) => r.top)).toEqual([{ text: 'Entry, check safety', tone: 'ochre' }]);
    expect(g.waiting).toEqual([]);
    expect(titles(env)).toEqual(['🟩 Entry now']);
    const r = await wl.checkChart(w);
    expect(r.alert!.text).toContain('Safety: Sells 24h unknown, check before buying');
  }, 20_000);

  it('recheck → fail: No trade, no entry alert', async () => {
    const { env, wl, set } = await setup('unknown');
    await set('fail');
    await wl.scan();
    const [w] = await wl.getList();
    expect(w.safe).toBe('fail');
    expect(w.safeNote).toMatch(/^Liq < \$5K/);
    expect(env.notifications).toEqual([]);
    const g = watchGroups([w], 'mcap');
    expect(g.ready).toEqual([]);
    expect(g.no.map((r) => r.top.text)).toEqual(['Liq < $5K']);
  }, 20_000);

  it('the scan rechecks an unknown coin at most every 6 h (no signal: only the 6 h recheck)', async () => {
    const t0 = Date.now();
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(t0);
    const { wl, clear } = await setup('unknown', liveCandles(null));
    const added = (await wl.getList())[0].safeAt;
    expect(added).toBe(t0);
    const at = async (ms: number) => {
      vi.setSystemTime(t0 + ms);
      await clear();
      await wl.scan();
      return (await wl.getList())[0].safeAt;
    };
    expect(await at(3600_000)).toBe(t0); // 1 h: not yet
    expect(await at(6 * 3600_000 - 60_000)).toBe(t0); // just under 6 h
    expect(await at(6 * 3600_000)).toBe(t0 + 6 * 3600_000); // 6 h: rechecked
    expect(await at(7 * 3600_000)).toBe(t0 + 6 * 3600_000);
  }, 20_000);

  it('a known coin (pass) is never rechecked', async () => {
    const { wl, calls, clear } = await setup('pass', liveCandles(null));
    const t = (await wl.getList())[0].safeAt;
    await clear();
    const before = calls.dex;
    await wl.scan();
    expect(calls.dex - before).toBe(1); // the price batch only
    expect((await wl.getList())[0].safeAt).toBe(t);
  }, 20_000);
});

describe('cards and rows: one line per problem', () => {
  const X = { name: 'CASHCAT/SOL', chain: 'solana', supply: 1e9, unit: 'mcap' as const, barT: Date.UTC(2026, 11, 3, 5, 0) / 1000, price: 0.00064, ch3d: -0.14, ch24h: -0.095, buyBelow: 0.00065, stopFrac: 0.5 };
  it('Entry card: safety unknown and candle problems add their lines; none → plain', () => {
    expect(entryCard(X).html).not.toMatch(/Safety|Candles/);
    expect(entryCard({ ...X, checks: ['Safety: Quote, Sells 24h unknown, check before buying', 'Candles incomplete'] }).html).toContain(
      '</blockquote>\nSafety: Quote, Sells 24h unknown, check before buying\nCandles incomplete\nSolana',
    );
  });
  const w = (id: string, o: Partial<WatchItem>): WatchItem => ({
    id, chain: 'solana', pair: `P${id}`, token: 't', symbol: id, name: `${id}/SOL`, created: 1, setup: true, last: 0.001,
    ch24: null, safe: 'pass', safeNote: '', status: '', hot: false, lastSetup: null, checked: 1, addedAt: 1, sig: 'entry', buyBelow: 0.001, deep: false, supply: 1e9, ...o,
  });
  it('Ready to buy: plain Entry first, then the ones to check (safety / candles)', () => {
    const g = watchGroups([w('S', { safe: 'warn', entryCheck: 'safety' }), w('C', { entryCheck: 'candles' }), w('E', {})], 'mcap');
    expect(g.ready.map((r) => [r.pair, r.top.text, r.top.tone])).toEqual([
      ['E/SOL', 'Entry', 'moss'],
      ['S/SOL', 'Entry, check safety', 'ochre'],
      ['C/SOL', 'Entry, check candles', 'ochre'],
    ]);
  });
});
