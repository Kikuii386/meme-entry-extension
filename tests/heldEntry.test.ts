// @vitest-environment happy-dom
// v0.8.4 (owner, 28 Dec): QUADRA/ETH was held since 27 Dec and got "Entry now" on 28 Dec 09:21, for the 00:15 bar at the
// 00:15 price. A held coin (its pair, or its token in another pool) never gets an entry alert and does not stay in
// Watching; "Entry now" is for signals at most 30 min old, later only "Entry still open" while the price is still
// there; the six filters are checked again right before any entry alert.
import { planRestore } from '../src/shared/backup';
import { heldTrade } from '../src/shared/trades';
import type { Candle } from '../src/core/types';
import { installChromeMock, type ChromeEnv } from './chromeMock';
import { dropSeries } from './helpers';
import { cleanPair, gtBody } from './world';

const CHAIN = 'base';
const A = '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const B = '0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
const C = '0xcccccccccccccccccccccccccccccccccccccccc';
const TOKEN = '0x7070707070707070707070707070707070707070';
const OTHER = '0x9090909090909090909090909090909090909090';
const NOW = Date.UTC(2026, 11, 28, 2, 21); // 09:21 Bangkok

/** the first drop of the Bangkok day closed at the bar opening `sig` bars before the forming one; later closes = `after` × its close */
function series(sig: number, after = 1): Candle[] {
  const cs = dropSeries({ drop: 0.85 });
  const forming = Math.floor(NOW / 1000 / 900) * 900;
  const shift = forming - cs[cs.length - 1].t;
  const out = cs.map((c) => ({ ...c, t: c.t + shift })); // the drop is the last closed bar
  const drop = out[out.length - 2];
  // move the drop back: bars from it to now sit at its price × after
  const before = out[out.length - 3 - sig];
  return out.map((c, i) => {
    const back = out.length - 1 - i;
    if (back > sig) return back >= sig && c.t >= drop.t ? { ...before, t: c.t } : c;
    const px = back === sig ? drop.c : drop.c * after;
    return { t: c.t, o: px, h: px, l: px, c: px, v: 100 };
  });
}

interface Net { token: Record<string, string>; candles: Candle[]; fail: boolean; price: number; onGt?: () => void }
function serve(net: Net) {
  globalThis.fetch = vi.fn(async (u: string) => {
    const res = (b: unknown) => new Response(JSON.stringify(b), { status: 200 });
    if (u.includes('geckoterminal')) {
      net.onGt?.();
      return res(gtBody(net.candles));
    }
    const mk = (a: string) => ({
      ...cleanPair(), chainId: CHAIN, pairAddress: a, priceUsd: String(net.price), baseToken: { address: net.token[a], symbol: 'QUADRA', name: 'Quadra' },
      pairCreatedAt: NOW - 30 * 86400_000, ...(net.fail ? { liquidity: { usd: 1000 } } : {}),
    });
    const m = /\/pairs\/[^/]+\/(.+)$/.exec(u);
    if (m) return res({ pairs: decodeURIComponent(m[1]).split(',').filter((a) => net.token[a]).map(mk) });
    const t = decodeURIComponent(/\/tokens\/(.+)$/.exec(u)![1]);
    return res({ pairs: Object.keys(net.token).filter((a) => net.token[a] === t).map(mk) });
  }) as unknown as typeof fetch;
}
async function run<T>(p: Promise<T>): Promise<T> {
  let done = false;
  void p.then(() => (done = true), () => (done = true));
  for (let k = 0; k < 300 && !done; k++) await vi.advanceTimersByTimeAsync(1_000);
  return p;
}
const trade = (pair: string, o: Record<string, unknown> = {}) => ({ id: 'u1', chain: CHAIN, pair, symbol: 'QUADRA/ETH', entry: 1, entryT: NOW - 86400_000, sold: [], undo: null, token: TOKEN, ...o });
const watch = (env: ChromeEnv, pair: string, o: Record<string, unknown> = {}, state: Record<string, unknown> = {}) => {
  const id = `${CHAIN}:${pair}`;
  env.sync[`w:${id}`] = { id, chain: CHAIN, pair, token: TOKEN, symbol: 'QUADRA', name: 'QUADRA/ETH', created: NOW - 30 * 86400_000, setup: true, addedAt: NOW - 3600_000, ...o };
  env.store.watchState = { ...(env.store.watchState as object), [id]: { safe: 'pass', safeAt: NOW - 60_000, ...state } };
};
const titles = (env: ChromeEnv) => env.notifications.map((n) => n.title.split('  ')[0]);
async function setup(candles: Candle[]) {
  const env = installChromeMock();
  env.store.schemaVersion = 3;
  env.sync.settings = { chromeNotify: true, displayUnit: 'price' };
  const net: Net = { token: { [A]: TOKEN, [B]: TOKEN, [C]: OTHER }, candles, fail: false, price: candles[candles.length - 1].c };
  serve(net);
  const wl = await import('../src/background/watchlist');
  (await import('../src/background/alerts')).setNotifier(wl.notify);
  return { env, net, wl };
}

beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  vi.setSystemTime(NOW);
});
afterEach(() => vi.useRealTimers());

describe('no entry alert for a held coin', () => {
  it('heldTrade: the pair or the token, on the same chain', () => {
    const t = [{ chain: CHAIN, pair: A, token: TOKEN, symbol: 'Q' }];
    expect(heldTrade(t, { chain: CHAIN, pair: A.toUpperCase() })).not.toBeNull();
    expect(heldTrade(t, { chain: CHAIN, pair: B, token: TOKEN })).not.toBeNull();
    expect(heldTrade(t, { chain: 'ethereum', pair: B, token: TOKEN })).toBeNull();
    expect(heldTrade([{ ...t[0], token: undefined }], { chain: CHAIN, pair: B, token: undefined })).toBeNull();
  });
  it('control: watched and not held → Entry now', async () => {
    const { env, wl } = await setup(series(1));
    watch(env, A);
    await run(wl.scan());
    expect(titles(env)).toEqual(['🟩 Entry now']);
  });
  it.each([['its own pair', A], ['another pool of the token', B]])('held, and still in Watching as %s → no alert, removed, noted with addedAt', async (_n, pair) => {
    const { env, wl } = await setup(series(1));
    env.sync['trade:u1'] = trade(A);
    watch(env, pair);
    await run(wl.scan());
    expect(env.notifications).toEqual([]);
    expect(await wl.getList()).toEqual([]);
    const log = env.store.errorLog as { message: string; detail: string }[];
    expect(log.find((e) => e.message.includes('Held coin found in Watching: QUADRA/ETH'))?.detail).toContain(new Date(NOW - 3600_000).toISOString());
  });
  it('entered while the scan was reading it → nothing goes out', async () => {
    const { env, net, wl } = await setup(series(1));
    watch(env, A);
    net.onGt = () => { env.sync['trade:u1'] = trade(A); };
    await run(wl.scan());
    expect(env.notifications).toEqual([]);
    expect(await wl.getList()).toEqual([]);
  });
  it('a trade from before v0.8.4 gets its token looked up once', async () => {
    const { env, wl } = await setup(series(1));
    env.sync['trade:u1'] = trade(A, { token: undefined });
    watch(env, B);
    await run(wl.scan());
    expect((env.sync['trade:u1'] as { token?: string }).token).toBe(TOKEN);
    expect(env.notifications).toEqual([]);
  });
});

describe('Watching never takes a held coin', () => {
  it('Entered stores the token and removes every watched pool of it', async () => {
    const { env, wl } = await setup(series(1));
    watch(env, A);
    watch(env, B);
    watch(env, C, { token: OTHER, name: 'X/ETH' });
    const bg = await import('../src/background/index');
    await run(bg.handleForTests({ type: 'trade:act', action: { kind: 'enter', ref: { chain: CHAIN, pair: A }, symbol: 'QUADRA/ETH', entry: 1 } }));
    const t = Object.entries(env.sync).find(([k]) => k.startsWith('trade:'))![1] as { token: string };
    expect(t.token).toBe(TOKEN);
    expect((await wl.getList()).map((w) => w.pair)).toEqual([C]);
  });
  it('Watch and pasted links: "Already in Holding", also for another pool of the token', async () => {
    const { env, wl } = await setup(series(1));
    env.sync['trade:u1'] = trade(A);
    expect(await run(wl.addRef({ chain: CHAIN, pair: A }))).toEqual({ kind: 'held', message: 'Already in Holding' });
    expect(await run(wl.addRef({ chain: CHAIN, pair: B }))).toEqual({ kind: 'held', message: 'Already in Holding' });
    const r = await run(wl.addLinks(`https://dexscreener.com/${CHAIN}/${A}\nhttps://dexscreener.com/${CHAIN}/${B}\nhttps://dexscreener.com/${CHAIN}/${C}`));
    expect(r).toMatchObject({ queued: 1, held: 2, rejected: [] });
    await vi.advanceTimersByTimeAsync(5_000);
    expect((await wl.getList()).map((w) => w.pair)).toEqual([C]);
  });
  it('restore skips them', async () => {
    const w = { id: `${CHAIN}:${B}`, chain: CHAIN, pair: B, token: TOKEN, symbol: 'Q', name: 'Q/ETH', created: null, setup: true, addedAt: 1 };
    expect(planRestore({ trades: [trade(A) as never], closed: [], watchlist: [] }, { trades: [], closed: [], watchlist: [w] }).watchlist).toEqual([]);
    const { env, wl } = await setup(series(1));
    env.sync['trade:u1'] = trade(A);
    expect(await wl.restoreWatch([w])).toBe(0);
  });
  it('once on update: a coin already held leaves Watching at start-up', async () => {
    const { env, wl } = await setup(series(1));
    env.sync['trade:u1'] = trade(A, { token: undefined });
    watch(env, B);
    const bg = await import('../src/background/index');
    await bg.whenReady();
    await vi.advanceTimersByTimeAsync(3_000);
    expect(await wl.getList()).toEqual([]);
  });
});

describe('a signal seen late', () => {
  it('closed ≤ 30 min ago → Entry now', async () => {
    const { env, wl } = await setup(series(2));
    watch(env, A);
    await run(wl.scan());
    expect(titles(env)).toEqual(['🟩 Entry now']);
  });
  it('older, price back above Buy below → nothing, and the day is not used up', async () => {
    const { env, wl } = await setup(series(12, 1.4));
    watch(env, A);
    await run(wl.scan());
    expect(env.notifications).toEqual([]);
    expect((await wl.getList())[0].lastSetup).toBeNull();
  });
  it('older, still at or below → "Entry still open" with the price now and the signal time; once a day', async () => {
    const { env, net, wl } = await setup(series(12, 0.99));
    net.price = 0.5;
    watch(env, A);
    await run(wl.scan());
    expect(titles(env)).toEqual(['🟩 Entry still open']);
    const sigT = Math.floor(NOW / 1000 / 900) * 900 - 12 * 900;
    const hhmm = new Date((sigT + 7 * 3600) * 1000).toISOString().slice(11, 16);
    expect(env.notifications[0].message).toContain(`Signal ${hhmm}`);
    expect(env.notifications[0].message).toContain('0.5');
    vi.setSystemTime(NOW + 120_000);
    await run(wl.scan({ fresh: true }));
    expect(env.notifications).toHaveLength(1);
  });
});

describe('the six filters right before an entry alert', () => {
  it('passed at Add, fails now → No trade, no alert', async () => {
    const { env, net, wl } = await setup(series(1));
    watch(env, A); // passed a minute ago
    net.fail = true;
    await run(wl.scan());
    expect(env.notifications).toEqual([]);
    const [w] = await wl.getList();
    expect(w.safe).toBe('fail');
  });
  it('no signal: every coin is rechecked at most every 6 h, passed ones too', async () => {
    const { env, wl } = await setup(dropSeries({ drop: null }).map((c, _i, a) => ({ ...c, t: c.t + Math.floor(NOW / 1000 / 900) * 900 - a[a.length - 1].t })));
    watch(env, A, {}, { safeAt: NOW - 5 * 3600_000 });
    await run(wl.scan());
    expect((await wl.getList())[0].safeAt).toBe(NOW - 5 * 3600_000);
    vi.setSystemTime(NOW + 3600_000);
    await run(wl.scan());
    expect((await wl.getList())[0].safeAt).toBeGreaterThanOrEqual(NOW + 3600_000);
  });
});
