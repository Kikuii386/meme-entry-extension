import {
  backoffMs, getJSON, HttpError, isRetryable, MAX_RETRIES, NetworkError, parseRetryAfter, TimeoutError, withRetry,
} from '../src/background/http';
import { RateQueue, type QueueClock } from '../src/background/queue';
import { SchemaError } from '../src/core/validate';
import { installChromeMock } from './chromeMock';
import { fixture } from './helpers';

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });

describe('retry policy', () => {
  const noSleep = { sleep: async () => {}, random: () => 0.5 };

  it('retries 5xx / network / timeout at most 3 times, then gives up', async () => {
    for (const err of [new HttpError(503, 'https://a.b/x'), new NetworkError('https://a.b/x', 'down'), new TimeoutError('https://a.b/x', 15000)]) {
      let calls = 0;
      await expect(withRetry(async () => { calls++; throw err; }, noSleep)).rejects.toBe(err);
      expect(calls).toBe(1 + MAX_RETRIES);
    }
  });
  it('succeeds when a retry works', async () => {
    let calls = 0;
    expect(await withRetry(async () => (++calls < 3 ? Promise.reject(new HttpError(502, 'https://a.b')) : 'ok'), noSleep)).toBe('ok');
    expect(calls).toBe(3);
  });
  it('never retries 4xx (except 429) or schema errors', async () => {
    for (const err of [new HttpError(404, 'https://a.b'), new HttpError(400, 'https://a.b'), new SchemaError('X', 'a', 'number', 'string')]) {
      let calls = 0;
      await expect(withRetry(async () => { calls++; throw err; }, noSleep)).rejects.toBe(err);
      expect(calls).toBe(1);
    }
    expect(isRetryable(new HttpError(429, 'https://a.b'))).toBe(true);
  });
  it('backs off exponentially with jitter (0.5–1.5×)', () => {
    expect([0, 1, 2].map((a) => backoffMs(a, () => 0.5))).toEqual([1000, 2000, 4000]);
    expect(backoffMs(1, () => 0)).toBe(1000);
    expect(backoffMs(1, () => 0.999)).toBe(2998);
    const waits: number[] = [];
    return withRetry(async () => { throw new HttpError(500, 'https://a.b'); }, { sleep: async (ms) => void waits.push(ms), random: () => 0.5 })
      .catch(() => expect(waits).toEqual([1000, 2000, 4000]));
  });
  it('parses Retry-After (seconds or date)', () => {
    expect(parseRetryAfter('30')).toBe(30_000);
    expect(parseRetryAfter(new Date(10_000).toUTCString(), 4_000)).toBe(6_000);
    expect(parseRetryAfter('soon')).toBeNull();
    expect(new HttpError(429, 'https://a.b', '12').retryAfterMs).toBe(12_000);
  });
});

describe('getJSON', () => {
  const realFetch = globalThis.fetch;
  afterEach(() => { globalThis.fetch = realFetch; });

  it('times out (and aborts the request)', async () => {
    let aborted = false;
    globalThis.fetch = vi.fn((_u: string, init?: RequestInit) => new Promise<Response>((_r, rej) => {
      init?.signal?.addEventListener('abort', () => { aborted = true; rej(new DOMException('aborted', 'AbortError')); });
    })) as unknown as typeof fetch;
    await expect(getJSON('https://api.geckoterminal.com/x', 20)).rejects.toBeInstanceOf(TimeoutError);
    expect(aborted).toBe(true);
  });
  it('maps network failures, HTTP errors and non-JSON bodies', async () => {
    globalThis.fetch = vi.fn(async () => { throw new TypeError('Failed to fetch'); }) as unknown as typeof fetch;
    await expect(getJSON('https://api.rugcheck.xyz/x')).rejects.toBeInstanceOf(NetworkError);
    globalThis.fetch = vi.fn(async () => json(fixture('hp-notfound-404.json'), 404)) as unknown as typeof fetch;
    await expect(getJSON('https://api.honeypot.is/x')).rejects.toMatchObject({ status: 404 });
    globalThis.fetch = vi.fn(async () => new Response('<html>Cloudflare</html>', { status: 200 })) as unknown as typeof fetch;
    await expect(getJSON('https://api.dexscreener.com/x')).rejects.toBeInstanceOf(SchemaError);
  });
});

describe('429 → the host queue pauses', () => {
  it('pauses for max(default, Retry-After), capped at 5 min', async () => {
    const c = { t: 0 };
    const clk: QueueClock = { now: () => c.t, sleep: async (ms) => { c.t += ms; } };
    const q = new RateQueue('t', 100, 60_000, clk);
    const starts: number[] = [];
    const a = q.run(async () => { starts.push(c.t); throw new HttpError(429, 'https://a.b', '90'); });
    const b = q.run(async () => starts.push(c.t));
    await expect(a).rejects.toThrow('429');
    await b;
    expect(starts).toEqual([0, 90_000]);
    const q2 = new RateQueue('t', 0, 1000, clk);
    c.t = 0;
    const s2: number[] = [];
    await q2.run(async () => { throw new HttpError(429, 'https://a.b', '99999'); }).catch(() => undefined);
    await q2.run(async () => s2.push(c.t));
    expect(s2).toEqual([300_000]);
  });
});

describe('API client end-to-end (fake timers)', () => {
  const realFetch = globalThis.fetch;
  beforeEach(() => {
    vi.resetModules();
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    globalThis.fetch = realFetch;
  });

  it('GeckoTerminal 429 then 200: waits out the pause, then succeeds; cache keeps the fetch time', async () => {
    installChromeMock();
    let calls = 0;
    globalThis.fetch = vi.fn(async () => (++calls === 1 ? json({ status: { error_code: 429 } }, 429) : json(fixture('gt-ohlcv-bonk-1h.json')))) as unknown as typeof fetch;
    const api = await import('../src/background/api');
    const p = api.fetchCandles('solana', 'POOL', '1h');
    await vi.advanceTimersByTimeAsync(59_000);
    expect(calls).toBe(1); // still paused
    await vi.advanceTimersByTimeAsync(10_000);
    const r = await p;
    expect(calls).toBe(2);
    expect(r.value).toHaveLength(300);
    expect(typeof r.at).toBe('number');
    expect((await api.fetchCandles('solana', 'POOL', '1h')).at).toBe(r.at); // cached (1h TF → 5 min TTL)
    expect(calls).toBe(2);
  });

  it('5xx four times: rejects after 3 retries and records it in the local error log', async () => {
    const env = installChromeMock();
    globalThis.fetch = vi.fn(async () => json({}, 503)) as unknown as typeof fetch;
    const api = await import('../src/background/api');
    const p = api.loadPoolContext({ type: 'token', addr: 'T'.repeat(40) });
    p.catch(() => undefined);
    await vi.advanceTimersByTimeAsync(30_000);
    await expect(p).rejects.toThrow('HTTP 503');
    expect(globalThis.fetch).toHaveBeenCalledTimes(4);
    const log = env.store.errorLog as { source: string; message: string }[];
    expect(log[0]).toMatchObject({ source: 'Dexscreener', message: expect.stringContaining('503') });
  });

  it('timeouts are retried, then reported', async () => {
    installChromeMock();
    globalThis.fetch = vi.fn((_u: string, init?: RequestInit) => new Promise<Response>((_r, rej) => {
      init?.signal?.addEventListener('abort', () => rej(new DOMException('aborted', 'AbortError')));
    })) as unknown as typeof fetch;
    const api = await import('../src/background/api');
    const p = api.fetchHoneypot('0xabc', 8453);
    await vi.advanceTimersByTimeAsync(4 * 15_000 + 10_000);
    expect(await p).toEqual({ error: expect.stringContaining('timeout 15 วิ') });
    expect(globalThis.fetch).toHaveBeenCalledTimes(4);
  });

  it('a malformed response is an error at once (no retry)', async () => {
    installChromeMock();
    globalThis.fetch = vi.fn(async () => json({ data: 'nope' })) as unknown as typeof fetch;
    const api = await import('../src/background/api');
    // (resetModules loads a fresh copy of the class, so match by name)
    await expect(api.fetchCandles('solana', 'POOL', '5m')).rejects.toMatchObject({ name: 'SchemaError', path: 'data' });
    expect(globalThis.fetch).toHaveBeenCalledTimes(1);
  });

  it('RugCheck: malformed full report → falls back to the summary (marked not full)', async () => {
    installChromeMock();
    globalThis.fetch = vi.fn(async (u: string) => (u.endsWith('/summary') ? json(fixture('rug-bonk-summary.json')) : json({ risks: [] }))) as unknown as typeof fetch;
    const api = await import('../src/background/api');
    const p = api.fetchRug('MINT');
    await vi.advanceTimersByTimeAsync(2_000); // the RugCheck queue spaces calls 1 s apart
    expect(await p).toMatchObject({ full: false });
  });

  it('errors are not cached; the next call tries again', async () => {
    installChromeMock();
    let ok = false;
    globalThis.fetch = vi.fn(async () => (ok ? json(fixture('hp-degen.json')) : json(fixture('hp-notfound-404.json'), 404))) as unknown as typeof fetch;
    const api = await import('../src/background/api');
    expect(await api.fetchHoneypot('0xabc', 8453)).toHaveProperty('error');
    ok = true;
    await vi.advanceTimersByTimeAsync(2_000);
    expect(await api.fetchHoneypot('0xabc', 8453)).toHaveProperty('data');
  });
});
