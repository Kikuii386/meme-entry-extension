// @vitest-environment happy-dom
// v0.7.4 (owner, 4 Dec): three kinds of sale marks on the chart, no rule change.
//  1. not held: RSI ≥ 80 bars with trades (rsiSellBars), muted, behind Settings → Chart "Sell"
//  2. held, rule sale: the bars the held trade's exit rules said "Sell 10%" (exitEvents — the same as the card and
//     Telegram), arrow down at the bar high, wait color, always shown, recomputed on every draw
//  3. Sold presses (pressArrows), always shown
// On a held pair kind 1 stops at the entry bar.
import { arrowShapes, computeArrows, heldMarks } from '../src/content/arrows';
import { chartShapes, tableModel } from '../src/content/model';
import { TOKENS } from '../src/content/tokens';
import type { FullResult } from '../src/background/analyze';
import { sanitizeCandles } from '../src/core/candles';
import { exitEvents, RSI_WARMUP_BARS, rsiSellBars, type HeldTrade } from '../src/core/exits';
import { rsiArr } from '../src/core/indicators';
import { DEFAULT_OVERLAY } from '../src/core/settings';
import type { UserTrade } from '../src/shared/trades';
import { swingSeries } from './helpers';

const cs = swingSeries();
const E = 600; // the entry bar (after the RSI warm-up)
const held = (o: Partial<HeldTrade> = {}): HeldTrade => ({ entry: 1, entryT: cs[E].t + 60, soldT: [], soldPx: [], ...o });
const range = { from: cs[0].t, to: cs[cs.length - 2].t };
const OFF = { entry: false, sell: false, closed: false };
const SELL = { entry: false, sell: true, closed: false };
const clean = sanitizeCandles(cs, 900, 4000).candles;
const rsi = rsiArr(clean.map((x) => x.c), 14);
const saleBars = (t: HeldTrade) => exitEvents(clean, rsi, t, 0.5, RSI_WARMUP_BARS).filter((e) => e.kind === 'sell1').map((e) => e.t);

describe('held: rule sales (kind 2)', () => {
  it('starts at the entry bar; every wait mark is an exitEvents sale bar of the same trade, at the bar high', () => {
    const m = heldMarks(cs, held(), 0.5);
    expect(m.from).toBe(cs[E].t);
    const ts = Object.keys(m.sales).map(Number);
    expect(ts.length).toBeGreaterThan(3);
    expect(ts).toEqual(saleBars(held()));
    for (const t of ts) expect(m.sales[t]).toBe(cs.find((x) => x.t === t)!.h);
  });
  it('a rule sale bar below entry (RSI ≥ 80 but close ≤ entry) → no wait mark', () => {
    const m = heldMarks(cs, held(), 0.5);
    const below = rsiSellBars(rsi, clean.length - 2, RSI_WARMUP_BARS, clean.map((x) => x.v)).filter((j) => j > E && clean[j].c <= 1);
    expect(below.length).toBeGreaterThan(0);
    for (const j of below) expect(clean[j].t in m.sales).toBe(false);
  });
  it('/10 reached (capital short) or /9 (capital back) → no further wait marks', () => {
    const at = (k: number) => cs[E + 10 + k].t;
    const ten = held({ soldT: Array.from({ length: 10 }, (_, k) => at(k)), soldPx: Array(10).fill(0.5), firstSalePx: 0.5 });
    expect(heldMarks(cs, ten, 0.5).sales).toEqual({});
    const nine = held({ soldT: Array.from({ length: 9 }, (_, k) => at(k)), soldPx: Array(9).fill(1.2), firstSalePx: 1.2 });
    expect(heldMarks(cs, nine, 0.5).sales).toEqual({});
    expect(saleBars(ten)).toEqual([]);
  });
});

describe('shapes: three kinds', () => {
  const a = computeArrows(cs);
  const m = heldMarks(cs, held(), 0.5);
  it('not held: RSI marks muted, only with the Sell switch', () => {
    const on = arrowShapes(a, SELL, range);
    expect(on.length).toBeGreaterThan(0);
    for (const s of on) expect(s.overrides).toMatchObject({ arrowColor: TOKENS.muted, color: TOKENS.muted });
    expect(arrowShapes(a, OFF, range)).toEqual([]);
  });
  it('held: no muted mark from the entry bar on; before it only with the switch; wait marks at the sale bars', () => {
    const on = arrowShapes(a, SELL, range, m);
    const muted = on.filter((s) => s.key.startsWith('s:'));
    expect(muted.length).toBeGreaterThan(0);
    expect(muted.every((s) => s.time < m.from)).toBe(true);
    const rule = on.filter((s) => s.key.startsWith('r:'));
    expect(rule.map((s) => s.time)).toEqual(saleBars(held()));
    for (const s of rule) expect(s).toMatchObject({ shape: 'arrow_down', overrides: { arrowColor: TOKENS.wait, color: TOKENS.wait } });
  });
  it('Sell switch off → the rule sales and the Sold presses are still drawn', () => {
    const off = arrowShapes(a, OFF, range, m);
    expect(off.map((s) => s.key)).toEqual(saleBars(held()).map((t) => `r:${t}`));
    const trade: UserTrade = {
      id: 'T1', chain: 'solana', pair: 'P', symbol: 'X', entry: 1, entryT: (cs[E].t + 60) * 1000, sold: [{ t: (cs[E + 40].t + 60) * 1000, px: 1.2 }],
    } as UserTrade;
    const r = { chartScale: { factor: 1 }, chart: null, stopFrac: 0.5, trade } as unknown as FullResult;
    const keys = chartShapes(r, 'holding', DEFAULT_OVERLAY, { barTimes: cs.map((x) => x.t), showClosed: false, closedHere: [] }).map((s) => s.key);
    expect(keys).toEqual(expect.arrayContaining(['u:T1:in', 'u:T1:s1']));
  });
  it('a later draw recomputes the rule sales (not cached): a Sold press moves where they start counting', () => {
    const fewer = heldMarks(cs, held({ soldT: Array.from({ length: 10 }, (_, k) => cs[E + 10 + k].t), soldPx: Array(10).fill(0.5), firstSalePx: 0.5 }), 0.5);
    expect(arrowShapes(a, OFF, range, fewer)).toEqual([]);
  });
});

describe('card while holding', () => {
  it('Sell 10% due → a row "RSI 82" (0 decimals) right under it', () => {
    const trade = { id: 'T1', chain: 'solana', pair: 'P', symbol: 'X', entry: 1, entryT: 1, sold: [] } as unknown as UserTrade;
    const r = {
      trade, safety: [], stopFrac: 0.5, displayUnit: 'price', chartScale: null, ctx: { pair: { marketCap: 0, priceUsd: '1' } },
      exit: { stopPx: 0.5, floor: null, pending: { kind: 'sell1', t: cs[E].t, rsi: 82.4, of: 10 }, capital: 0, rsiNow: 82.4, sold: 0, of: 10, warning: null },
    } as unknown as FullResult;
    const rows = tableModel(r).rows;
    expect(rows[0]).toMatchObject({ label: 'Sell 10%' });
    expect(rows[1]).toMatchObject({ label: 'RSI', value: '82' });
    const none = tableModel({ ...r, exit: { ...r.exit!, pending: null } }).rows;
    expect(none.some((x) => x.label === 'RSI')).toBe(false);
  });
});
