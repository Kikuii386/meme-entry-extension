// v0.8.5 (owner, USELESS/SOL 15 Dec): the price a press records, and correcting it afterwards.
import { chartPriceNow } from '../src/core/chartData';
import { capitalBack, exitStatus, floorPrice } from '../src/core/exits';
import { normalizeTrade, pressEditSold, pressUndo, toHeld, tradeResult, type UserTrade } from '../src/shared/trades';
import { pressAlerts } from '../src/background/alerts';
import { installChromeMock } from './chromeMock';
import { cleanPair } from './world';

const NOW = 1_800_000_900; // 900 s after a 15m bar opened
const T = Math.floor(NOW / 900) * 900;
const pair = { priceUsd: '0.07725', priceNative: '0.0005', marketCap: 77_250_000, fdv: 77_250_000 };
const at = (close: number, t = T) => ({ resolution: '15', at: 0, bars: [[t - 900, 1, 1, 1, 1, 1], [t, close, close, close, close, 1]] as [number, number, number, number, number, number][] });

describe('chartPriceNow', () => {
  it('USD price or market cap chart → the USD price of the forming bar', () => {
    expect(chartPriceNow(at(0.0819), pair, T + 60)).toBeCloseTo(0.0819, 12);
    expect(chartPriceNow(at(81_900_000), pair, T + 60)).toBeCloseTo(0.0819, 12);
  });
  it('null: the newest bar is over, the unit does not fit, a chart in SOL', () => {
    expect(chartPriceNow(at(0.0819, T - 900), pair, T + 60)).toBeNull();
    expect(chartPriceNow(at(0.5), pair, T + 60)).toBeNull();
    expect(chartPriceNow(at(0.00053), pair, T + 60)).toBeNull();
    expect(chartPriceNow({ resolution: '15', at: 0, bars: [] }, pair, T)).toBeNull();
  });
});

const trade: UserTrade = {
  id: 'u1', chain: 'solana', pair: 'P', symbol: 'USELESS/SOL', entry: 0.05, entryT: 1000, supply: 1e9, undo: { kind: 'sold' },
  sold: [{ t: 2000, px: 0.07725 }, { t: 3000, px: 0.09 }],
};
const edited = (t: UserTrade, soldT: number, px: number) => {
  const r = pressEditSold(t, soldT, px);
  if ('error' in r) throw new Error(r.error);
  return r.trade!;
};

describe('editing a sale', () => {
  it('price only, the time stays; floor, capital back and result follow; Undo restores it once', () => {
    const t = edited(trade, 2000, 0.0819);
    expect(t.sold).toEqual([{ t: 2000, px: 0.0819 }, trade.sold[1]]);
    expect(floorPrice(trade.entry, trade.sold[0].px)).toBeCloseTo(0.063625, 12); // half of the first gain
    expect(floorPrice(t.entry, t.sold[0].px)).toBeCloseTo(0.06595, 12);
    expect(capitalBack(t.entry, t.sold.map((s) => s.px))).toBeGreaterThan(capitalBack(trade.entry, trade.sold.map((s) => s.px)));
    expect(tradeResult(t.entry, t.sold, 0.06, 0.005)).toBeGreaterThan(tradeResult(trade.entry, trade.sold, 0.06, 0.005));
    // a close between the two floors: Sell All only with the corrected one
    const cs = Array.from({ length: 60 }, (_, i) => ({ t: i * 900, o: 0.08, h: 0.08, l: 0.08, c: 0.08, v: 1 }));
    cs[57] = { ...cs[57], c: 0.065, l: 0.065 };
    const kind = (x: UserTrade) => exitStatus(cs, cs.map(() => 50), toHeld(x), 0.5).pending?.kind ?? null;
    expect([kind(trade), kind(t)]).toEqual([null, 'sellAll']);
    const back = pressUndo(normalizeTrade(JSON.parse(JSON.stringify(t)))!);
    expect(back).toEqual({ trade: { ...trade, undo: null } });
  });
  it('refused: no price, a sale that is not there; the same price changes nothing', () => {
    expect(pressEditSold(trade, 2000, 0)).toEqual({ error: 'Price' });
    expect(pressEditSold(trade, 9, 1)).toEqual({ error: 'Sale not found' });
    expect(pressEditSold(trade, 3000, 0.09)).toEqual({ trade });
  });
  it('Telegram: ☑️ You edited sold 1/10 with the new MC, silent; nothing for other changes', () => {
    installChromeMock();
    const [a, ...rest] = pressAlerts({ 'trade:u1': { oldValue: trade, newValue: edited(trade, 2000, 0.0819) } }, 0.5, 'mcap');
    expect(rest).toEqual([]);
    expect(a.text).toMatch(/^☑️ You edited sold 1\/10 {2}USELESS/);
    expect(a.text).toContain('$81.9M');
    expect(a.silent).toBe(true);
    expect(pressAlerts({ 'trade:u1': { oldValue: trade, newValue: { ...trade, token: 'x' } } }, 0.5)).toEqual([]);
  });
});

describe('fetchPriceNow', () => {
  it('reads past the 30 s cache; unknown pair → null', async () => {
    installChromeMock();
    let px = '1';
    globalThis.fetch = vi.fn(async () => new Response(JSON.stringify({
      pairs: [{ ...cleanPair(), pairAddress: 'P', priceUsd: px }],
    }))) as unknown as typeof fetch;
    const { fetchPairs, fetchPriceNow } = await import('../src/background/api');
    await fetchPairs('solana', ['P'], 'high');
    px = '1.06';
    expect(await fetchPriceNow('solana', 'P')).toBe(1.06);
    expect(await fetchPriceNow('solana', 'Q')).toBeNull();
  });
});
