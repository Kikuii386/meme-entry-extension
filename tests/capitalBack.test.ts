// @vitest-environment happy-dom
// v0.5.0 (owner, 2 Dec): the last 10% is kept only when the capital is back.
// capitalBack = Σ over every sale of 0.1 × sale price / entry, the exit being decided included (valued at the
// close of its signal bar). Sell All / Stop Hit / the 9th sale keep the last 10% only when capitalBack ≥ 1.
import { capitalBack, exitEvents, exitStatus, simulateExits, type HeldTrade } from '../src/core/exits';
import { sellAllCard, stopCard } from '../src/shared/alertText';
import { capitalLine, exitBreakdown } from '../src/sidepanel/model';
import type { BacktestReport } from '../src/core/backtest';

const kinds = (legs: { reason: string }[]) => legs.map((x) => x.reason);
const total = (legs: { frac: number }[]) => legs.reduce((a, x) => a + x.frac, 0);
/** [open, close] rows, every bar with trades; entry = open of bar 0 */
const sim = (rows: [number, number][], rsi: (number | null)[], stopFrac = 0.5) =>
  simulateExits({ o: rows.map((r) => r[0]), c: rows.map((r) => r[1]) }, rsi, 0, rows[0][0], stopFrac, rows.length - 1);

describe('capitalBack', () => {
  it('Σ 0.1 × sale / entry, plus the parts the exit being decided would sell at its close', () => {
    expect(capitalBack(1, [1.09])).toBeCloseTo(0.109, 12);
    expect(capitalBack(1, [1.09], 8, 1.04)).toBeCloseTo(0.109 + 0.832, 12);
    expect(capitalBack(1, [2, 2, 2, 2, 2])).toBeCloseTo(1, 12);
    expect(capitalBack(2, [])).toBe(0);
  });
});

describe('backtest: the last 10% is sold too when the capital is not back', () => {
  it('floor exit after a first sale at +9% → everything sold at the next open (0.109 + 8 × 0.104 = 0.94 < 1)', () => {
    // sale filled at 1.09 → floor 1.045; a close of 1.04 → Sell All, capital back 0.94
    const t = sim([[1, 1], [1, 1.1], [1.09, 1.04], [1.03, 1.03], [1.03, 1.03]], [null, 85, null, null, null]);
    expect(kinds(t.legs)).toEqual(['sell', 'sellAll', 'moonbag']);
    expect(t.legs.slice(1).map((l) => [l.idx, l.px])).toEqual([[3, 1.03], [3, 1.03]]); // the last 10% at the same fill
    expect(total(t.legs)).toBeCloseTo(1, 12);
  });
  it('5 sales at 2× → capital back: Sell All keeps the last 10% (valued at the end)', () => {
    const rows: [number, number][] = [[1, 1], ...Array.from({ length: 5 }, (): [number, number] => [2, 2.1]), [2, 1.4], [1.39, 1.39], [1.39, 1.39]];
    const t = sim(rows, [null, 85, 85, 85, 85, 85, null, null, null]);
    expect(kinds(t.legs)).toEqual(['sell', 'sell', 'sell', 'sell', 'sell', 'sellAll', 'moonbag']);
    const moon = t.legs.at(-1)!;
    expect([moon.idx, moon.px]).toEqual([8, 1.39]); // kept to the last closed bar
  });
  it('9th sale at +5% after small sales → Sell All: the 9th part and the last 10% together', () => {
    const rows: [number, number][] = [[1, 1], ...Array.from({ length: 10 }, (): [number, number] => [1.05, 1.05]), [1.05, 1.05]];
    const t = sim(rows, [null, ...Array(9).fill(85), null, null]);
    expect(kinds(t.legs)).toEqual([...Array(8).fill('sell'), 'sellAll', 'moonbag']); // 8 × 0.105 + 0.105 = 0.945 < 1
    const [nine, moon] = t.legs.slice(-2);
    expect([nine.idx, nine.frac, moon.idx, moon.px]).toEqual([10, 0.1, 10, 1.05]);
    expect(nine.why).toBe('ninth');
  });
  it('the 9th sale fills lower than its close and the capital falls short → the last 10% at the next open', () => {
    // 8 sales at 1.05 (0.84); the 9th bar closes 1.7 (0.84 + 0.17 ≥ 1 → a normal sale) but fills at 1.5 (0.99)
    const rows: [number, number][] = [[1, 1], ...Array.from({ length: 8 }, (): [number, number] => [1.05, 1.05]), [1.05, 1.7], [1.5, 1.5], [1.45, 1.45], [1.45, 1.45]];
    const t = sim(rows, [null, ...Array(8).fill(85), 85, null, null, null]);
    expect(kinds(t.legs)).toEqual([...Array(9).fill('sell'), 'sellAll']);
    expect(t.legs.at(-1)).toMatchObject({ idx: 11, px: 1.45, frac: 0.1, why: 'capital' });
    expect(total(t.legs)).toBeCloseTo(1, 12);
  });
  it('stop after 0 sales → everything sold (capital back 0.45)', () => {
    const t = sim([[1, 1], [1, 0.5], [0.48, 0.48], [0.48, 0.48]], [null, null, null, null]);
    expect(kinds(t.legs)).toEqual(['stop', 'moonbag']);
    expect(t.legs.map((l) => [l.idx, l.px, l.frac])).toEqual([[2, 0.48, 0.9], [2, 0.48, 0.1]]);
  });
  it('"How trades ended": the 9th-sale Sell All counts as Sold 9/9, not as back to floor', () => {
    const rows: [number, number][] = [[1, 1], ...Array.from({ length: 10 }, (): [number, number] => [1.05, 1.05]), [1.05, 1.05]];
    const t = sim(rows, [null, ...Array(9).fill(85), null, null]);
    const r = { results: [{ trades: [{ exits: t.legs, entryPx: 1, sl: 0.5 }] }] } as unknown as BacktestReport;
    expect(exitBreakdown(r, 50).map((e) => [e.key, e.pct])).toEqual([['sellAll', 0], ['sold9', 100], ['stop', 0], ['eod', 0]]);
  });
});

describe('live: Sell All / Stop Hit say whether to keep the last 10%', () => {
  const B = 900;
  const T0 = 1_699_981_200;
  const live = (closes: number[]) => closes.map((c, i) => ({ t: T0 + i * B, o: c, h: c, l: c, c, v: 1 }));
  const held = (px: number[], at = T0 + B + 60): HeldTrade => ({ entry: 1, entryT: T0 + 30, soldT: px.map(() => at), soldPx: px, ...(px.length ? { firstSalePx: px[0] } : {}) });
  const rsiAt = (n: number, hot: number[]) => Array.from({ length: n }, (_, i) => (hot.includes(i) ? 85 : 50));

  it('floor exit with a first sale at +9% → Sell All, sell everything', () => {
    const cs = live([1, 1.1, 1.04, 1.05]);
    const s = exitStatus(cs, rsiAt(4, []), held([1.09]), 0.5);
    expect(s.pending).toMatchObject({ kind: 'sellAll', t: cs[2].t, keepLast: false, why: 'floor' }); // 0.109 + 8 × 0.104 = 0.94
    expect(exitEvents(cs, rsiAt(4, []), held([1.09]), 0.5)).toEqual([{ kind: 'sellAll', t: cs[2].t, keepLast: false, why: 'floor', capital: expect.closeTo(0.109 + 0.832, 9) }]);
  });
  it('5 presses at 2× → capital back: Sell All keeps the last 10%', () => {
    const cs = live([1, 2, 1.4, 1.45]);
    expect(exitStatus(cs, rsiAt(4, []), held([2, 2, 2, 2, 2]), 0.5).pending).toMatchObject({ kind: 'sellAll', keepLast: true });
  });
  it('8 presses at +5%, the next sale bar closes at +5% → Sell All (9th part + last 10%), not Sell 10%', () => {
    const cs = live([1, 1.05, 1.05, 1.05]);
    const eight = held(Array(8).fill(1.05));
    expect(exitStatus(cs, rsiAt(4, [2]), eight, 0.5).pending).toMatchObject({ kind: 'sellAll', t: cs[2].t, keepLast: false, why: 'ninth', rsi: 85 });
    expect(exitEvents(cs, rsiAt(4, [2]), eight, 0.5).map((e) => [e.kind, e.why])).toEqual([['sellAll', 'ninth']]);
    // with big earlier sales the 9th is a normal Sell 10% (the last 10% is kept)
    expect(exitStatus(live([1, 1.35, 1.35, 1.35]), rsiAt(4, [2]), held(Array(8).fill(1.3)), 0.5).pending).toMatchObject({ kind: 'sell1' });
  });
  it('stop after 0 sales → Stop Hit, sell everything', () => {
    const cs = live([1, 0.5, 0.6, 0.6]);
    expect(exitStatus(cs, rsiAt(4, []), held([]), 0.5).pending).toMatchObject({ kind: 'stop', keepLast: false });
  });
  it('9 presses and the capital is not back → Sell All due now (the last 10%); capital back → nothing, ever', () => {
    const cs = live([1, 1.05, 1.05, 1.05]);
    const pressAt = T0 + B + 100; // during bar 1
    const short = held(Array(9).fill(1.05), pressAt); // 0.945
    expect(exitStatus(cs, rsiAt(4, []), short, 0.5).pending).toMatchObject({ kind: 'sellAll', t: cs[1].t, keepLast: false, why: 'capital' });
    expect(exitEvents(cs, rsiAt(4, []), short, 0.5).map((e) => [e.kind, e.t, e.why])).toEqual([['sellAll', cs[1].t, 'capital']]);
    const back = held(Array(9).fill(1.2), pressAt); // 1.08
    expect(exitStatus(live([1, 1.2, 0.3, 0.3]), rsiAt(4, []), back, 0.5).pending).toBeNull(); // even a close under the stop
    expect(exitEvents(live([1, 1.2, 0.3, 0.3]), rsiAt(4, []), back, 0.5)).toEqual([]);
  });
});

describe('what the owner sees', () => {
  const mc = { name: 'FIONA/SOL', chain: 'solana', supply: 1e9, unit: 'mcap' as const };
  const T = Date.UTC(2026, 11, 1, 11, 15) / 1000;
  it('Telegram: "Sell what\'s left, keep the last 10%" or "Sell everything"', () => {
    expect(sellAllCard({ ...mc, barT: T, price: 0.00104, entry: 0.001, reason: { kind: 'floor', floor: 0.00105 }, keepLast: false }).html)
      .toContain('Closed below floor $1.05M</blockquote>\nSell everything\n');
    expect(sellAllCard({ ...mc, barT: T, price: 0.0014, entry: 0.001, reason: { kind: 'floor', floor: 0.0015 }, keepLast: true }).html)
      .toContain("</blockquote>\nSell what's left, keep the last 10%\n");
    expect(stopCard({ ...mc, barT: T, price: 0.0005, entry: 0.001, stopFrac: 0.5, keepLast: false }).html).toContain('</blockquote>\nSell everything\n');
    expect(sellAllCard({ ...mc, barT: T, price: 0.00105, entry: 0.001, reason: { kind: 'ninth', rsi: 83.2, capital: 0.9452 }, keepLast: false }).html)
      .toBe('<b>Sell All  FIONA/SOL</b>\n<blockquote>MC <b>$1.05M</b>   +5%\nRSI 83\nCapital back 95%</blockquote>\nSell everything\nSolana   1 Dec, bar 18:15   #FIONA');
    expect(sellAllCard({ ...mc, barT: T, price: 0.00105, entry: 0.001, reason: { kind: 'capital', capital: 0.9452 }, keepLast: false }).html)
      .toContain('<blockquote>MC <b>$1.05M</b>   +5%\nCapital back 95%</blockquote>\nSell everything');
  });
  it('card and Holding: "Capital back 64%" once at least one part is sold', () => {
    expect(capitalLine({ entry: 1, sold: [] })).toBeNull();
    expect(capitalLine({ entry: 1, sold: [{ t: 1, px: 1.6 }, { t: 2, px: 2.0 }, { t: 3, px: 2.84 }] })).toBe('Capital back 64%');
  });
});
