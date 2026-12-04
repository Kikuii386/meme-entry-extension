// @vitest-environment happy-dom
// v0.7.5 (owner, 4 Dec): the owner's presses in TOKENS.text; signal marks recomputed from the chart's current 15m
// bars on every draw (no stored cache — a mark once computed from other data never stays); no chart bars → no marks.
import { chartMarks } from '../src/content/arrows';
import { chartShapes } from '../src/content/model';
import { TOKENS } from '../src/content/tokens';
import type { FullResult } from '../src/background/analyze';
import { DEFAULT_OVERLAY } from '../src/core/settings';
import type { UserTrade } from '../src/shared/trades';
import { installChromeMock } from './chromeMock';
import { candlesFrom, swingSeries } from './helpers';

const ON = { entry: true, sell: true, closed: false };
const bars = (cs: { t: number; o: number; h: number; l: number; c: number; v: number }[]) => cs.map((x) => [x.t, x.o, x.h, x.l, x.c, x.v]);

describe('press arrows: the owner\'s own Entered / Sold in --text', () => {
  it('Entered ▲ and Sold ▼ use TOKENS.text; Closed keeps up / down with the %', () => {
    const cs = swingSeries(800);
    const trade = { id: 'T1', chain: 'solana', pair: 'P', symbol: 'X', entry: 1, entryT: (cs[600].t + 60) * 1000, sold: [{ t: (cs[640].t + 60) * 1000, px: 1.2 }] } as UserTrade;
    const r = { chartScale: { factor: 1 }, chart: null, stopFrac: 0.5, trade } as unknown as FullResult;
    const closed = { ...trade, id: 'C1', closedT: (cs[700].t + 60) * 1000, closePx: 1.1, result: 0.08 };
    const s = chartShapes(r, 'holding', DEFAULT_OVERLAY, { barTimes: cs.map((x) => x.t), showClosed: true, closedHere: [closed] as never });
    for (const k of ['u:T1:in', 'u:T1:s1', 'c:C1:in', 'c:C1:s1']) expect(s.find((x) => x.key === k)!.overrides).toMatchObject({ arrowColor: TOKENS.text, color: TOKENS.text });
    expect(s.find((x) => x.key === 'c:C1:out')!.overrides).toMatchObject({ arrowColor: TOKENS.up });
  });
});

describe('signal marks from the chart\'s current bars only', () => {
  it('no chart bars → no marks (never from GeckoTerminal)', () => {
    expect(chartMarks(null, ON)).toEqual([]);
    expect(chartMarks({ resolution: '15', bars: [] }, ON)).toEqual([]);
  });
  it('a mark stored before is not drawn when the current bars have no RSI ≥ 80; the stored caches are cleared', async () => {
    const env = installChromeMock();
    const cs = swingSeries();
    const t = cs[1500].t;
    env.store[`arrows:p:mcap-usd`] = { e: {}, s: { [t]: 5 } }; // from older data / an older rule
    // flat closes: RSI never reaches 80
    const flat = candlesFrom(Array.from({ length: 800 }, (_, i) => 1 + (i % 2 ? 0.001 : -0.001)), { step: 900, t0: cs[0].t });
    const shapes = chartMarks({ resolution: '15', bars: bars(flat) }, ON);
    expect(shapes.filter((s) => s.key.startsWith('s:'))).toEqual([]);
    const { clearArrowCaches } = await import('../src/background/storage');
    expect(await clearArrowCaches()).toBe(1);
    expect(Object.keys(env.store).some((k) => k.startsWith('arrows:'))).toBe(false);
  });
  it('the marks follow the bars of each draw (recomputed, not kept)', () => {
    const cs = swingSeries();
    const a = chartMarks({ resolution: '15', bars: bars(cs) }, ON).filter((s) => s.key.startsWith('s:'));
    expect(a.length).toBeGreaterThan(0);
    const t = a[0].time;
    const i = cs.findIndex((x) => x.t === t);
    // the 30 bars up to that mark now fall: RSI there is low
    const fall = (k: number) => 0.8 - 0.005 * (k - (i - 30));
    const flattened = cs.map((x, k) => (k > i - 30 && k <= i ? { ...x, o: fall(k) + 0.005, h: fall(k) + 0.005, l: fall(k), c: fall(k) } : x));
    const b = chartMarks({ resolution: '15', bars: bars(flattened) }, ON).filter((s) => s.key.startsWith('s:'));
    expect(b.some((s) => s.time === t)).toBe(false);
  });
});
