// A fake Dexscreener / RugCheck / GeckoTerminal for end-to-end analysis tests (fetch is mocked).
import type { FullResult } from '../src/background/analyze';
import { DEFAULT_SETTINGS } from '../src/core/settings';
import type { Candle } from '../src/core/types';
import { installChromeMock } from './chromeMock';
import { fixture, pullbackSeries } from './helpers';

export const PAIR = 'HAUVBmNthCFmG9SRXMvZ1GAXNpU955hkPdSAsC2cx4C8';
const now = () => Date.now();

/** a coin that passes every check (real pumpswap pair, tidied) */
export function cleanPair(): Record<string, unknown> {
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
export function cleanRug(): Record<string, unknown> {
  return {
    mintAuthority: null, freezeAuthority: null, rugged: false, risks: [],
    topHolders: [{ address: 'H1', pct: 2 }, { address: 'H2', pct: 1.5 }],
    markets: [{ pubkey: PAIR, marketType: 'pump_amm', lp: { lpLockedPct: 100 } }],
  };
}
/** pullback setup whose last bar is ~30 s old */
export function liveCandles(): Candle[] {
  const cs = pullbackSeries();
  const shift = Math.floor(now() / 1000) - cs[cs.length - 1].t - 30;
  return cs.map((c) => ({ ...c, t: c.t + shift }));
}
export const gtBody = (cs: Candle[]) => ({ data: { attributes: { ohlcv_list: cs.slice().reverse().map((x) => [x.t, x.o, x.h, x.l, x.c, x.v]) } } });

export interface World {
  pair: Record<string, unknown>;
  rug: unknown;
  rugSummary: unknown;
  candles: Candle[] | null;
  gt: unknown;
  status: Partial<Record<'dex' | 'rug' | 'gt', number>>;
}
export const world = (): World => ({ pair: cleanPair(), rug: cleanRug(), rugSummary: fixture('rug-bonk-summary.json'), candles: liveCandles(), gt: null, status: {} });

export function serve(w: World) {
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

export async function analyze(w: World, chart?: unknown): Promise<{ r: FullResult; calls: string[] }> {
  installChromeMock();
  const calls = serve(w);
  const { runFull } = await import('../src/background/analyze');
  const p = runFull({ type: 'pair', chain: 'solana', addr: PAIR }, DEFAULT_SETTINGS, 'high', undefined, chart as never);
  p.catch(() => undefined);
  for (let k = 0; k < 300; k++) {
    const done = await Promise.race([p.then(() => true, () => true), Promise.resolve(false)]);
    if (done) break;
    await vi.advanceTimersByTimeAsync(1_000); // queue gaps, retry backoff, timeouts
  }
  const { candles: _c, ...r } = await p;
  return { r, calls };
}

