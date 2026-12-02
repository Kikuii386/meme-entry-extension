// The user's trades: presses (Entered / Sold 1/10 / Edit entry / Undo / Closed), the result formula
// (owner, 28 Nov) and the background storage (one writer, one key per open trade).
import {
  normalizeClosed, normalizeTrade, pressClosed, pressEdit, pressEntered, pressSold, pressUndo, toHeld, tradeResult, type UserTrade,
} from '../src/shared/trades';
import { netReturn } from '../src/core/backtest';
import { installChromeMock } from './chromeMock';

const T0 = 1_700_000_000_000;
const base = (): UserTrade => {
  const r = pressEntered({ id: 'u1', chain: 'solana', pair: 'P1', symbol: 'RINGS', entry: 0.000731, at: T0 });
  if ('error' in r || !r.trade) throw new Error('enter');
  return r.trade;
};
const ok = (r: ReturnType<typeof pressSold>) => {
  if ('error' in r) throw new Error(r.error);
  return r.trade;
};

describe('presses', () => {
  it('Entered: entry price, press time, nothing sold, undo removes it', () => {
    const t = base();
    expect(t).toMatchObject({ entry: 0.000731, entryT: T0, sold: [], undo: { kind: 'entered' } });
    expect(ok(pressUndo(t))).toBeNull();
    expect(pressEntered({ id: 'x', chain: 's', pair: 'p', symbol: 'X', entry: 0, at: T0 })).toEqual({ error: 'Entry price' });
  });
  it('Sold 1/10: +1 with time and price, at most 9 once the capital is back', () => {
    let t = base();
    for (let k = 1; k <= 9; k++) t = ok(pressSold(t, 0.001 * k, T0 + k))!;
    expect(t.sold).toHaveLength(9);
    expect(t.sold[0]).toEqual({ t: T0 + 1, px: 0.001 });
    expect(pressSold(t, 0.01, T0 + 99)).toEqual({ error: 'Sold 9/9' });
  });
  it('capital short: a 10th Sold press is allowed, then nothing more (v0.6.0)', () => {
    let t = base(); // entry 0.000731; presses at 0.0008 → 9 × 0.1 × 1.094 = 0.985 < 1
    for (let k = 1; k <= 9; k++) t = ok(pressSold(t, 0.0008, T0 + k))!;
    t = ok(pressSold(t, 0.0008, T0 + 10))!;
    expect(t.sold).toHaveLength(10);
    expect(pressSold(t, 0.0008, T0 + 11)).toEqual({ error: 'Sold 10/10' });
  });
  it('Undo goes back one press, once', () => {
    const t1 = ok(pressSold(base(), 0.0009, T0 + 1))!;
    const t2 = ok(pressSold(t1, 0.001, T0 + 2))!;
    const back = ok(pressUndo(t2))!;
    expect(back.sold).toHaveLength(1);
    expect(back.undo).toBeNull();
    expect(pressUndo(back)).toEqual({ error: 'Nothing to undo' });
  });
  it('Edit entry changes the price (e.g. an average) and Undo restores it', () => {
    const e = ok(pressEdit(base(), 0.0007))!;
    expect(e.entry).toBe(0.0007);
    expect(ok(pressUndo(e))!.entry).toBe(0.000731);
    expect(toHeld(e)).toEqual({ entry: 0.0007, entryT: T0 / 1000, soldT: [], soldPx: [] }); // stop / floor follow the new price
  });
  it('Closed: the result is net of the given cost per leg (here 1.5%), sold parts at their press prices, the rest at the close price', () => {
    const t = ok(pressSold(ok(pressSold(base(), 0.001, T0 + 1))!, 0.0012, T0 + 2))!;
    const c = pressClosed(t, 0.0008, T0 + 3, 0.015);
    if ('error' in c) throw new Error(c.error);
    const proceeds = (0.1 * 0.001 + 0.1 * 0.0012 + 0.8 * 0.0008) * 0.985;
    expect(c.result).toBeCloseTo(proceeds / (0.000731 * 1.015) - 1, 12);
    expect(c).toMatchObject({ closedT: T0 + 3, closePx: 0.0008, id: 'u1' });
    expect('undo' in c).toBe(false);
  });
});

describe('tradeResult (owner, 28 Nov)', () => {
  it('nothing sold: the whole position at the mark price, both legs costed', () => {
    expect(tradeResult(1, [], 1, 0.015)).toBeCloseTo(0.985 / 1.015 - 1, 12);
    expect(tradeResult(1, [], 0.5, 0.015)).toBeCloseTo((0.5 * 0.985) / 1.015 - 1, 12);
  });
  it('every part not sold is valued at the mark price; up to 10 sold parts count (v0.6.0)', () => {
    const nine = Array.from({ length: 9 }, (_, k) => ({ t: k + 1, px: 2 }));
    expect(tradeResult(1, nine, 1, 0.015)).toBeCloseTo(((0.9 * 2 + 0.1 * 1) * 0.985) / 1.015 - 1, 12);
    const ten = Array.from({ length: 10 }, (_, k) => ({ t: k + 1, px: 1.05 }));
    expect(tradeResult(1, ten, 9, 0.015)).toBeCloseTo((1.05 * 0.985) / 1.015 - 1, 12);
  });
});

describe('normalisation', () => {
  it('drops broken trades and keeps valid fields', () => {
    expect(normalizeTrade(null)).toBeNull();
    expect(normalizeTrade({ id: 'a', chain: 'solana', pair: 'p', entry: -1, entryT: 1 })).toBeNull();
    const t = normalizeTrade({ id: 'a', chain: 'solana', pair: 'p', entry: 1, entryT: 5, sold: [{ t: 6, px: 2 }, { t: 'x' }], undo: { kind: 'weird' } })!;
    expect(t.sold).toEqual([{ t: 6, px: 2 }]);
    expect(t.undo).toBeNull();
    // a record without a stored result gets the default cost (0.5%); a stored result is kept as it is (v0.5.1)
    expect(normalizeClosed({ ...t, closedT: 9, closePx: 1 })!.result).toBeCloseTo(tradeResult(1, t.sold, 1, 0.005), 12);
    expect(normalizeClosed({ ...t, closedT: 9, closePx: 1, result: 0.4242 })!.result).toBe(0.4242);
  });
});

describe('background storage', () => {
  beforeEach(() => vi.resetModules());

  it('one open trade per pair; presses update it; Closed moves it to the history', async () => {
    const env = installChromeMock();
    const tr = await import('../src/background/trades');
    const ref = { chain: 'solana', pair: 'PAIR1' };
    const { trade } = await tr.applyTrade({ kind: 'enter', ref, symbol: 'RINGS', entry: 0.000731 }, T0);
    expect(trade).toMatchObject({ entry: 0.000731, entryT: T0 });
    expect(env.sync[`trade:${trade!.id}`]).toBeTruthy();
    await expect(tr.applyTrade({ kind: 'enter', ref: { chain: 'solana', pair: 'pair1' }, symbol: 'RINGS', entry: 1 })).rejects.toThrow(/ถืออยู่/);
    await tr.applyTrade({ kind: 'sold', id: trade!.id, px: 0.0009 }, T0 + 1000);
    expect((await tr.tradeFor(ref))!.sold).toEqual([{ t: T0 + 1000, px: 0.0009 }]);
    const out = await tr.applyTrade({ kind: 'close', id: trade!.id, px: 0.0008 }, T0 + 2000);
    expect(out.closed).toMatchObject({ id: trade!.id, closePx: 0.0008 });
    expect(await tr.tradeFor(ref)).toBeNull();
    expect(await tr.closedTrades()).toHaveLength(1);
    expect(env.sync[`trade:${trade!.id}`]).toBeUndefined();
  });

  it('Closed uses the "Trading cost per buy or sell" setting, like the backtest (v0.5.1); history keeps its stored results', async () => {
    const env = installChromeMock();
    env.sync.settings = { costPerLegPct: 0.5 };
    const old = { id: 'old', chain: 'solana', pair: 'OLD', symbol: 'OLD', entry: 1, entryT: T0 - 9e6, sold: [], closedT: T0 - 1e6, closePx: 1, result: 0.123 };
    env.store.tradeHistory = [old];
    const tr = await import('../src/background/trades');
    const { trade } = await tr.applyTrade({ kind: 'enter', ref: { chain: 'solana', pair: 'COST' }, symbol: 'C', entry: 1 }, T0);
    await tr.applyTrade({ kind: 'sold', id: trade!.id, px: 1.5 }, T0 + 1000);
    await tr.applyTrade({ kind: 'sold', id: trade!.id, px: 2 }, T0 + 2000);
    const out = await tr.applyTrade({ kind: 'close', id: trade!.id, px: 0.8 }, T0 + 3000);
    const legs = [{ px: 1.5, frac: 0.1 }, { px: 2, frac: 0.1 }, { px: 0.8, frac: 0.8 }];
    expect(out.closed!.result).toBeCloseTo(netReturn(1, legs, 0.005), 12);
    expect(out.closed!.result).toBeCloseTo(((0.15 + 0.2 + 0.64) * 0.995) / 1.005 - 1, 12);
    const hist = await tr.closedTrades();
    expect(hist.find((c) => c.id === 'old')!.result).toBe(0.123); // not recomputed
    expect(hist.find((c) => c.id === trade!.id)!.result).toBe(out.closed!.result);
  });

  it('Undo of Entered removes the trade; a press on a trade closed elsewhere fails clearly', async () => {
    installChromeMock();
    const tr = await import('../src/background/trades');
    const { trade } = await tr.applyTrade({ kind: 'enter', ref: { chain: 'base', pair: '0xP' }, symbol: 'X', entry: 2 });
    await tr.applyTrade({ kind: 'undo', id: trade!.id });
    expect(await tr.openTrades()).toEqual([]);
    await expect(tr.applyTrade({ kind: 'sold', id: trade!.id, px: 3 })).rejects.toThrow(/ไม่พบไม้/);
  });

  it('quick presses are serialised (none lost)', async () => {
    installChromeMock();
    const tr = await import('../src/background/trades');
    const { trade } = await tr.applyTrade({ kind: 'enter', ref: { chain: 'base', pair: '0xQ' }, symbol: 'X', entry: 2 });
    await Promise.all([1, 2, 3].map((k) => tr.applyTrade({ kind: 'sold', id: trade!.id, px: 2 + k })));
    expect((await tr.openTrades())[0].sold).toHaveLength(3);
  });
});
