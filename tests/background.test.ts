import { TtlCache } from '../src/background/cache';
import { HttpError } from '../src/background/http';
import { RateQueue, type QueueClock } from '../src/background/queue';
import { fixture } from './helpers';

/** deterministic clock: sleep advances virtual time immediately */
function fakeClock(): QueueClock & { t: number } {
  const c = {
    t: 0,
    now: () => c.t,
    sleep: async (ms: number) => {
      c.t += ms;
    },
  };
  return c;
}

describe('RateQueue', () => {
  it('spaces calls by the gap', async () => {
    const clk = fakeClock();
    const q = new RateQueue('t', 6500, 60_000, clk);
    const starts: number[] = [];
    await Promise.all([1, 2, 3].map(() => q.run(async () => starts.push(clk.t))));
    expect(starts).toEqual([0, 6500, 13000]);
  });

  it('pauses 60s after HTTP 429', async () => {
    const clk = fakeClock();
    const q = new RateQueue('t', 6500, 60_000, clk);
    const starts: number[] = [];
    const a = q.run(async () => {
      starts.push(clk.t);
      throw new HttpError(429, 'https://api.geckoterminal.com/x');
    });
    const b = q.run(async () => starts.push(clk.t));
    await expect(a).rejects.toThrow('429');
    await b;
    expect(starts).toEqual([0, 60_000]);
  });

  it('runs high priority before queued low priority', async () => {
    const clk = fakeClock();
    const q = new RateQueue('t', 100, 0, clk);
    const order: string[] = [];
    const ps = [
      q.run(async () => order.push('low1'), 'low'),
      q.run(async () => order.push('low2'), 'low'),
      q.run(async () => order.push('low3'), 'low'),
      q.run(async () => order.push('high'), 'high'),
    ];
    await Promise.all(ps);
    // low1 starts immediately (synchronously dequeued); high jumps ahead of low2/low3
    expect(order).toEqual(['low1', 'high', 'low2', 'low3']);
  });

  it('reports busy/idle transitions', async () => {
    const q = new RateQueue('t', 0, 0, fakeClock());
    const seen: boolean[] = [];
    q.onBusyChange = (b) => seen.push(b);
    await q.run(async () => 1);
    await new Promise((r) => setTimeout(r, 0));
    expect(seen).toEqual([true, false]);
  });
});

describe('TtlCache', () => {
  it('de-duplicates in-flight loads and expires by TTL', async () => {
    let t = 0;
    const c = new TtlCache(10, () => t);
    let calls = 0;
    const load = async () => ++calls;
    expect(await Promise.all([c.get('k', 1000, load), c.get('k', 1000, load)])).toEqual([{ value: 1, at: 0 }, { value: 1, at: 0 }]);
    t = 999;
    expect(await c.get('k', 1000, load)).toEqual({ value: 1, at: 0 }); // `at` = when it was fetched → data age
    t = 1000;
    expect(await c.get('k', 1000, load)).toEqual({ value: 2, at: 1000 });
  });
  it('does not cache failures', async () => {
    const c = new TtlCache();
    await expect(c.get('k', 1e6, async () => Promise.reject(new Error('x')))).rejects.toThrow();
    await new Promise((r) => setTimeout(r, 0));
    expect((await c.get('k', 1e6, async () => 5)).value).toBe(5);
  });
});

describe('api.loadPoolContext', () => {
  const realFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = realFetch;
    vi.resetModules();
  });

  it('on a pair page: fetches the pair, then all token pools, and keeps the viewed pool', async () => {
    const bonk = fixture('dex-tokens-bonk.json');
    const viewed = bonk.pairs[3];
    const urls: string[] = [];
    globalThis.fetch = vi.fn(async (u: string) => {
      urls.push(u);
      const body = u.includes('/pairs/') ? { pairs: [viewed] } : bonk;
      return new Response(JSON.stringify(body), { status: 200 });
    }) as unknown as typeof fetch;
    const { loadPoolContext } = await import('../src/background/api');
    const ctx = await loadPoolContext({ type: 'pair', chain: 'solana', addr: viewed.pairAddress });
    expect(ctx.pair.pairAddress).toBe(viewed.pairAddress);
    expect(urls[0]).toContain(`/latest/dex/pairs/solana/${viewed.pairAddress}`);
    expect(urls[1]).toContain(`/latest/dex/tokens/${viewed.baseToken.address}`);
  });

  it('accepts the lowercased pair address Dexscreener puts in its URLs', async () => {
    const bonk = fixture('dex-tokens-bonk.json');
    const viewed = bonk.pairs[2];
    globalThis.fetch = vi.fn(async (u: string) =>
      new Response(JSON.stringify(u.includes('/pairs/') ? { pairs: [viewed] } : bonk), { status: 200 }),
    ) as unknown as typeof fetch;
    const { loadPoolContext } = await import('../src/background/api');
    const ctx = await loadPoolContext({ type: 'pair', chain: 'solana', addr: viewed.pairAddress.toLowerCase() });
    expect(ctx.pair.pairAddress).toBe(viewed.pairAddress); // original case for GeckoTerminal / RugCheck
  });

  it('falls back to a token lookup when the path segment is a token address', async () => {
    const bonk = fixture('dex-tokens-bonk.json');
    globalThis.fetch = vi.fn(async (u: string) =>
      new Response(JSON.stringify(u.includes('/pairs/') ? { pairs: null } : bonk), { status: 200 }),
    ) as unknown as typeof fetch;
    const { loadPoolContext } = await import('../src/background/api');
    const ctx = await loadPoolContext({ type: 'pair', chain: 'solana', addr: 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263' });
    expect(ctx.pair.baseToken.symbol).toBe('Bonk');
  });

  it('throws a Thai error when nothing is found', async () => {
    globalThis.fetch = vi.fn(async () => new Response(JSON.stringify({ pairs: [] }), { status: 200 })) as unknown as typeof fetch;
    const { loadPoolContext } = await import('../src/background/api');
    await expect(loadPoolContext({ type: 'token', addr: 'x'.repeat(40) })).rejects.toThrow('ไม่พบเหรียญ');
  });
});
