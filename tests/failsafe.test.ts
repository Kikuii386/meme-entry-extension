// Fail-safe (SPEC "Stability requirements"): whatever part of the data fails to load or has
// the wrong shape, the verdict is never ✅ and the panel lists what is missing.
import type { FullResult } from '../src/background/analyze';
import { analyze, world, type World } from './world';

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
    expect(r.asOf.candles).toBeTypeOf('number');
  });

  const cases: [string, (w: World) => void, RegExp][] = [
    ['pair without quote token', (w) => { delete w.pair.quoteToken; }, /quote/],
    ['GeckoTerminal down (HTTP 503)', (w) => { w.status.gt = 503; }, /แท่งเทียน \(GeckoTerminal\)/],
    ['GeckoTerminal malformed', (w) => { w.gt = { data: { attributes: { ohlcv_list: [[1, 2]] } } }; }, /แท่งเทียน \(GeckoTerminal\)/],
    ['GeckoTerminal returns no bars', (w) => { w.candles = []; }, /แท่งเทียน/],
    ['too few bars', (w) => { w.candles = w.candles!.slice(-20); }, /มีแค่ \d+ แท่ง/],
    ['pair without pairCreatedAt', (w) => { delete w.pair.pairCreatedAt; }, /อายุ pool/],
    ['pair without txns', (w) => { delete w.pair.txns; }, /ซื้อ\/ขาย/],
    ['pair without market cap / FDV', (w) => { delete w.pair.marketCap; delete w.pair.fdv; }, /Market Cap/],
    ['pair with a malformed price (dropped) → not found', (w) => { w.pair.priceUsd = 'NaN'; }, /.*/],
  ];

  it('candles 40% gaps (thin trading, v0.4.6) → Wait "Thin trading", never ✅', async () => {
    const w = world();
    // drop 2 of every 5 bars before the setup — the gaps get filled flat (no trades)
    w.candles = w.candles!.filter((_, i, a) => i >= a.length - 8 || i % 5 > 1);
    const { r } = await analyze(w);
    expect(r.chart?.thin).toBe(true);
    expect(r.chart?.entry).toBe(false);
    expect(r.verdict.cls).toBe('wait');
    expect(r.verdict.title).toContain('ซื้อขายบาง');
  });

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
});
