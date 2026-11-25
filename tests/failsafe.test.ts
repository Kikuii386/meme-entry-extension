// Fail-safe (SPEC "Stability requirements"): whatever part of the data fails to load or has
// the wrong shape, the verdict is never ✅ and the panel lists what is missing.
import type { FullResult } from '../src/background/analyze';
import { DEFAULT_SETTINGS } from '../src/core/settings';
import { installChromeMock } from './chromeMock';
import { fixture } from './helpers';
import { analyze, gtBody, liveCandles, world, type World } from './world';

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
