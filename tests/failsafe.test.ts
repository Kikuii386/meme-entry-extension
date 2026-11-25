// Fail-safe (SPEC "Stability requirements"): whatever part of the data fails to load or has
// the wrong shape, the verdict is never ✅ and the panel lists what is missing.
import type { FullResult } from '../src/background/analyze';
import { DEFAULT_SETTINGS } from '../src/core/settings';
import type { Candle } from '../src/core/types';
import { installChromeMock } from './chromeMock';
import { fixture, pullbackSeries } from './helpers';

const PAIR = 'HAUVBmNthCFmG9SRXMvZ1GAXNpU955hkPdSAsC2cx4C8';
const now = () => Date.now();

/** a coin that passes every check (real pumpswap pair, tidied) */
function cleanPair(): Record<string, unknown> {
  const p = structuredClone(fixture('dex-tokens-pumpswap.json').pairs[0]);
  return {
    ...p,
    pairAddress: PAIR,
    pairCreatedAt: now() - 10 * 3600_000, // 10 h → auto TF 5m
    liquidity: { usd: 80_000, base: 1, quote: 1 },
    marketCap: 400_000,
    fdv: 400_000,
    txns: { m5: { buys: 5, sells: 5 }, h1: { buys: 40, sells: 30 }, h6: { buys: 200, sells: 180 }, h24: { buys: 900, sells: 800 } },
    priceChange: { m5: 0.1, h1: 1, h6: 3, h24: 20 },
    info: { socials: [{ type: 'twitter', url: 'https://x.com/x' }] },
  };
}
function cleanRug(): Record<string, unknown> {
  return {
    mintAuthority: null, freezeAuthority: null, rugged: false, risks: [],
    topHolders: [{ address: 'H1', pct: 2 }, { address: 'H2', pct: 1.5 }],
    markets: [{ pubkey: PAIR, marketType: 'pump_amm', lp: { lpLockedPct: 100 } }],
  };
}
/** pullback setup whose last bar is ~30 s old */
function liveCandles(): Candle[] {
  const cs = pullbackSeries();
  const shift = Math.floor(now() / 1000) - cs[cs.length - 1].t - 30;
  return cs.map((c) => ({ ...c, t: c.t + shift }));
}
const gtBody = (cs: Candle[]) => ({ data: { attributes: { ohlcv_list: cs.slice().reverse().map((x) => [x.t, x.o, x.h, x.l, x.c, x.v]) } } });

interface World {
  pair: Record<string, unknown>;
  rug: unknown;
  rugSummary: unknown;
  candles: Candle[] | null;
  gt: unknown;
  status: Partial<Record<'dex' | 'rug' | 'gt', number>>;
}
const world = (): World => ({ pair: cleanPair(), rug: cleanRug(), rugSummary: fixture('rug-bonk-summary.json'), candles: liveCandles(), gt: null, status: {} });

function serve(w: World) {
  const calls: string[] = [];
  globalThis.fetch = vi.fn(async (u: string) => {
    calls.push(u);
    const res = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
    if (u.includes('api.dexscreener.com')) return w.status.dex ? res({}, w.status.dex) : res({ schemaVersion: '1.0.0', pairs: [w.pair] });
    if (u.includes('rugcheck')) {
      if (w.status.rug) return res({}, w.status.rug);
      return res(u.endsWith('/summary') ? w.rugSummary : w.rug);
    }
    if (u.includes('geckoterminal')) return w.status.gt ? res({}, w.status.gt) : res(w.gt ?? gtBody(w.candles ?? []));
    return res({}, 404);
  }) as unknown as typeof fetch;
  return calls;
}

async function analyze(w: World): Promise<{ r: FullResult; calls: string[] }> {
  installChromeMock();
  const calls = serve(w);
  const { runFull } = await import('../src/background/analyze');
  const p = runFull({ type: 'pair', chain: 'solana', addr: PAIR }, DEFAULT_SETTINGS);
  p.catch(() => undefined);
  for (let k = 0; k < 300; k++) {
    const done = await Promise.race([p.then(() => true, () => true), Promise.resolve(false)]);
    if (done) break;
    await vi.advanceTimersByTimeAsync(1_000); // queue gaps, retry backoff, timeouts
  }
  const { candles: _c, ...r } = await p;
  return { r, calls };
}

describe('fail-safe: missing or malformed data never gives ✅', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
  });
  afterEach(() => vi.useRealTimers());

  it('baseline: complete, clean data → ✅ and nothing listed as missing', async () => {
    const { r } = await analyze(world());
    expect(r.missing).toEqual([]);
    expect(r.verdict.cls).toBe('go');
    expect(r.asOf.pair).toBeTypeOf('number');
    expect(r.asOf.rug).toBeTypeOf('number');
    expect(r.asOf.candles).toBeTypeOf('number');
  });

  const cases: [string, (w: World) => void, RegExp][] = [
    ['RugCheck down (HTTP 500 on report and summary)', (w) => { w.status.rug = 500; }, /RugCheck/],
    ['RugCheck report malformed → summary only', (w) => { w.rug = { risks: [] }; }, /Mint authority/],
    ['RugCheck summary also malformed', (w) => { w.rug = {}; w.rugSummary = { risks: 'x' }; }, /RugCheck/],
    ['GeckoTerminal down (HTTP 503)', (w) => { w.status.gt = 503; }, /แท่งเทียน \(GeckoTerminal\)/],
    ['GeckoTerminal malformed', (w) => { w.gt = { data: { attributes: { ohlcv_list: [[1, 2]] } } }; }, /แท่งเทียน \(GeckoTerminal\)/],
    ['GeckoTerminal returns no bars', (w) => { w.candles = []; }, /แท่งเทียน/],
    ['too few bars', (w) => { w.candles = w.candles!.slice(-20); }, /มีแค่ \d+ แท่ง/],
    ['candles 40% gaps (thin trading)', (w) => {
      // drop 2 of every 5 bars before the setup — the gaps get filled flat and flagged
      w.candles = w.candles!.filter((_, i, a) => i >= a.length - 8 || i % 5 > 1);
    }, /ขาดช่วง/],
    ['pair without pairCreatedAt', (w) => { delete w.pair.pairCreatedAt; }, /อายุ pool/],
    ['pair without txns', (w) => { delete w.pair.txns; }, /ซื้อ\/ขาย/],
    ['pair without market cap / FDV', (w) => { delete w.pair.marketCap; delete w.pair.fdv; }, /Market Cap/],
    ['pair with a malformed price (dropped) → not found', (w) => { w.pair.priceUsd = 'NaN'; }, /.*/],
  ];

  it.each(cases)('%s → not ✅, and says what is missing', async (_name, breakIt, why) => {
    const w = world();
    breakIt(w);
    let res: FullResult | null = null;
    try {
      res = (await analyze(w)).r;
    } catch (e) {
      // no usable pair at all: the panel shows the error instead of any verdict — also fail-safe
      expect(String(e)).toMatch(/ไม่พบเหรียญ/);
      return;
    }
    expect(res.verdict.cls).not.toBe('go');
    expect(res.missing.join('\n')).toMatch(why);
  });

  it('unknown pool age never fetches candles on auto TF (treated like < 2 h)', async () => {
    const w = world();
    delete w.pair.pairCreatedAt;
    const { r, calls } = await analyze(w);
    expect(r.verdict.title).toContain('ไม่ทราบอายุ pool');
    expect(calls.some((u) => u.includes('geckoterminal'))).toBe(false);
  });

  it('Honeypot.is down on an EVM coin → ❔ items, never ✅', async () => {
    installChromeMock();
    const degen = fixture('dex-tokens-degen.json').pairs[0];
    globalThis.fetch = vi.fn(async (u: string) =>
      u.includes('honeypot') ? new Response('{}', { status: 502 }) : new Response(JSON.stringify(u.includes('dexscreener') ? { pairs: [degen] } : gtBody(liveCandles())))) as unknown as typeof fetch;
    const { runSafety } = await import('../src/background/analyze');
    const p = runSafety({ type: 'pair', chain: 'base', addr: degen.pairAddress }, DEFAULT_SETTINGS);
    await vi.advanceTimersByTimeAsync(30_000);
    const r = await p;
    expect(r.safety.find((s) => s.label === 'Honeypot check')?.status).toBe('unknown');
  });
});
