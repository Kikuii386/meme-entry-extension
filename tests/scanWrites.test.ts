// @vitest-environment happy-dom
// v0.8.8 (owner, 28 Dec): measured on the sender (8 held + 17 watched) 342 storage writes / 1.2 MB per 15 min, each one
// an event for every open extension page. The scan collects its changes and writes once per cycle; a sell state is still
// written and published at once; the candle store keeps what the rules need and rewrites only the new bars.
import { decodeShare, SHARE_PREFIX } from '../src/shared/share';
import { installChromeMock, type ChromeEnv } from './chromeMock';
import { cleanPair, gtBody } from './world';

const SLOT = 900_000;
const T0 = Date.UTC(2026, 11, 28, 6, 0);
const addr = (i: number) => `PoOL${String(i).padStart(3, '0')}aBcDeFgHiJkLmNoPqRsTuVwXyZaBcDeFgHiJ`;
const net = { price: {} as Record<string, number>, low: {} as Record<string, number> };
function serve() {
  globalThis.fetch = vi.fn(async (u: string) => {
    const res = (b: unknown) => new Response(JSON.stringify(b), { status: 200 });
    if (u.includes('telegram')) return res({ ok: true, result: { message_id: 1 } });
    if (u.includes('api.dexscreener.com')) {
      const m = /\/pairs\/[^/]+\/(.+)$/.exec(u);
      return res({ pairs: m ? decodeURIComponent(m[1]).split(',').map((a) => ({ ...cleanPair(), pairAddress: a, priceUsd: String(net.price[a] ?? 1 + Math.random() / 1e3) })) : [] });
    }
    const a = /\/pools\/([^/]+)\//.exec(u)![1];
    const forming = Math.floor(Date.now() / SLOT) * 900;
    const limit = Number(new URL(u).searchParams.get('limit'));
    const x = 0.001234567890123;
    const cs = Array.from({ length: 1000 }, (_, i) => ({ t: forming - (999 - i) * 900, o: 1 + x, h: 1 + 2 * x, l: 1 - x, c: 1 + (i % 2 ? x / 3 : -x / 3), v: 1234.567890123 }));
    if (net.low[a]) Object.assign(cs[999], { l: net.low[a], c: net.low[a] });
    return res(gtBody(cs.slice(-limit)));
  }) as unknown as typeof fetch;
}
function boot(held: number, watched: number): ChromeEnv {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
  vi.setSystemTime(T0 - 5 * 60_000);
  const env = installChromeMock();
  env.store.schemaVersion = 3;
  env.store.sendFromHere = true;
  env.sync.telegram = { token: '123456:' + 'A'.repeat(35), chatId: '-1001', threadId: null };
  const st: Record<string, unknown> = {};
  for (let i = 0; i < held; i++) env.sync[`trade:u${i}`] = { id: `u${i}`, chain: 'solana', pair: addr(i), symbol: `H${i}/SOL`, entry: 1, entryT: T0 - 5 * 86400_000, sold: [], undo: null, token: `T${i}` };
  for (let i = 100; i < 100 + watched; i++) {
    const id = `solana:${addr(i)}`;
    env.sync[`w:${id}`] = { id, chain: 'solana', pair: addr(i), token: `T${i}`, symbol: `W${i}`, name: `W${i}/SOL`, created: T0 - 30 * 86400_000, setup: true, addedAt: i };
    st[id] = { safe: 'pass', safeNote: '', safeAt: T0, last: 1 };
  }
  env.store.watchState = st;
  net.price = {}; net.low = {};
  serve();
  return env;
}
async function run<T>(p: Promise<T>): Promise<T> {
  let done = false;
  void p.then(() => (done = true), () => (done = true));
  for (let k = 0; k < 900 && !done; k++) await vi.advanceTimersByTimeAsync(1_000);
  return p;
}
beforeEach(() => vi.resetModules());
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); });

describe('the scanner writes little', () => {
  it('8 held + 17 watched → at most 60 local writes and 200 KB in 15 min', async () => {
    boot(8, 17);
    const wl = await import('../src/background/watchlist');
    await run(wl.scan());
    await run(wl.scan());
    vi.setSystemTime(T0 + 121_000);
    let n = 0, bytes = 0;
    const by: Record<string, number> = {};
    const set = chrome.storage.local.set.bind(chrome.storage.local);
    chrome.storage.local.set = (async (o: Record<string, unknown>) => {
      n++;
      for (const [k, v] of Object.entries(o)) { bytes += JSON.stringify(v).length; const g = k.replace(/:.*/, ''); by[g] = (by[g] ?? 0) + 1; }
      return set(o);
    }) as typeof chrome.storage.local.set;
    const end = Date.now() + 15 * 60_000;
    while (Date.now() < end - 5_000) {
      const t0 = Date.now();
      await run(wl.scan());
      await vi.advanceTimersByTimeAsync(Math.max(1000, 120_000 - (Date.now() - t0)));
    }
    if (process.env.MEASURE) console.log('MEASURE', n, 'writes', Math.round(bytes / 1000), 'KB', JSON.stringify(by));
    expect(n).toBeLessThanOrEqual(60);
    expect(bytes).toBeLessThan(200_000);
  }, 60_000);

  it('what the panel shows during a cycle is the newest, although it is written at the end', async () => {
    boot(0, 3);
    const wl = await import('../src/background/watchlist');
    const { popupState } = await import('../src/background/stored');
    const p = wl.scan();
    await vi.advanceTimersByTimeAsync(9_000);
    const seen = (await popupState()).list.filter((w) => w.checked);
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.length).toBeLessThan(3);
    await wl.updateItem(seen[0].id, { setup: false }); // an edit meanwhile loses nothing
    await run(p);
    const list = await wl.getList();
    expect(list.every((w) => w.checked)).toBe(true);
    expect(list.filter((w) => !w.setup)).toHaveLength(1);
    vi.resetModules(); // the next worker reads the same from storage
    expect((await (await import('../src/background/watchlist')).getList()).map((w) => w.checked)).toEqual(list.map((w) => w.checked));
  });

  it('a sell state is written and published before the watched coins are read', async () => {
    const env = boot(1, 5);
    const wl = await import('../src/background/watchlist');
    await run(wl.scan());
    vi.setSystemTime(T0 + 130_000);
    net.price[addr(0)] = 0.4; net.low[addr(0)] = 0.4;
    const at: { t: number; warn: string | undefined }[] = [];
    chrome.storage.onChanged.addListener((ch, area) => {
      if (area === 'sync' && Object.keys(ch).some((k) => k.startsWith(SHARE_PREFIX))) at.push({ t: Date.now(), warn: decodeShare(env.sync)?.holds.u0?.warn?.kind });
    });
    const p = wl.scan();
    const t0 = Date.now();
    await run(p);
    const told = at.find((x) => x.warn === 'stop')!;
    expect(told.t - t0).toBeLessThan(5_000); // the first watched coin is read 6.5 s in
    expect(at.at(-1)!.t).toBeGreaterThan(told.t); // and once more with the watched coins
  });
});

describe('the candle store', () => {
  it('a watched pool keeps the bars the entry needs, and is judged the same as from a full page', async () => {
    const env = boot(0, 1);
    const wl = await import('../src/background/watchlist');
    await run(wl.scan());
    const { storedCandles } = await import('../src/background/api');
    const s = (await storedCandles('solana', addr(100), '15m'))!;
    expect(s.value.length).toBeLessThanOrEqual(420);
    expect(Object.keys(env.store).some((k) => k.startsWith('gtc:'))).toBe(true);
    const { analyzeChart } = await import('../src/core/strategy');
    const { liveCandles } = await import('./world');
    for (const drop of [null, 0.85]) for (let cut = 1; cut < 96; cut += 7) {
      const full = liveCandles(drop).slice(0, -cut);
      const now = full[full.length - 1].t + 60;
      const { rsi: _a, bars: _b, quality: _q, todaySignal: ta, ...a } = analyzeChart(full, { nowSec: now });
      const { rsi: _c, bars: _d, quality: _r, todaySignal: tb, ...b } = analyzeChart(full.slice(-420), { nowSec: now });
      expect(b).toEqual(a);
      expect(tb?.t).toBe(ta?.t);
    }
  });
  it('entered later than its bars reach (a restored trade): read in full once, held trades keep every bar', async () => {
    const env = boot(0, 1);
    const wl = await import('../src/background/watchlist');
    await run(wl.scan());
    env.sync['trade:u9'] = { id: 'u9', chain: 'solana', pair: addr(100), symbol: 'W/SOL', entry: 1, entryT: T0 - 8 * 86400_000, sold: [], undo: null, token: 'T100' };
    vi.setSystemTime(T0 + 130_000);
    await run(wl.scan());
    const { storedCandles } = await import('../src/background/api');
    expect((await storedCandles('solana', addr(100), '15m'))!.value.length).toBe(1000);
  });
});
