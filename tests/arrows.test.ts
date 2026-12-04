// @vitest-environment happy-dom
// Signal arrows stay where they are (v0.3 spec §6 "ลูกศรต้องอยู่กับที่"): closed bars only, tied to the
// chart's own bar times, cached per pair + unit + bar time + kind, drawn as a diff.
import {
  arrowShapes, ARROW_CACHE_DAYS, barAt, cacheKey, chart15m, computeArrows, DEFAULT_TOGGLES, emptyCache, mergeArrows, normalizeCache, normalizeToggles,
  type ArrowCache,
} from '../src/content/arrows';
import { aggregate } from '../src/core/chartData';
import { RSI_WARMUP_BARS } from '../src/core/exits';
import { createAgent } from '../src/page/agent';
import { swingSeries } from './helpers';
import { TOKENS } from '../src/content/tokens';

const ON = { entry: true, sell: true, closed: false };
/** chart bars in a market-cap unit (×1e6), as the page script exports them */
const asChart = (cs: { t: number; o: number; h: number; l: number; c: number; v: number }[]) => cs.map((x) => [x.t, x.o * 1e6, x.h * 1e6, x.l * 1e6, x.c * 1e6, x.v]);

function fakeChart() {
  let n = 0;
  const shapes = new Map<string, { time: number; price: number; shape: string }>();
  const chart = {
    shapes,
    createShape: vi.fn((p: { time: number; price: number }, o: { shape: string }) => {
      const id = `id${++n}`;
      shapes.set(id, { time: p.time, price: p.price, shape: o.shape });
      return id;
    }),
    removeEntity: vi.fn((id: string) => void shapes.delete(id)),
    getAllShapes: () => [...shapes.keys()].map((id) => ({ id })),
    symbol: () => 'X/SOL',
    resolution: () => '15',
  };
  return chart;
}

describe('arrow computation', () => {
  it('defaults: every switch off', () => {
    expect(DEFAULT_TOGGLES).toEqual({ entry: false, sell: false, closed: false });
    expect(normalizeToggles({ entry: 'yes', sell: true })).toEqual({ entry: false, sell: true, closed: false });
  });
  it('entry arrows = one per Bangkok day at the bar low; sell arrows = RSI > 80 closed bars at the bar high, not in the first 100 bars', () => {
    const cs = swingSeries();
    const a = computeArrows(cs);
    const days = Object.keys(a.e).map((t) => Math.floor((Number(t) + 25200) / 86400));
    expect(new Set(days).size).toBe(days.length);
    expect(Object.keys(a.e).length).toBeGreaterThan(3);
    for (const [t, px] of Object.entries(a.e)) expect(px).toBe(cs.find((x) => x.t === Number(t))!.l);
    const first = cs[RSI_WARMUP_BARS].t;
    expect(Object.keys(a.s).every((t) => Number(t) >= first)).toBe(true);
    expect(Object.keys(a.s).length).toBeGreaterThan(0);
    // never the forming bar
    expect(String(cs.at(-1)!.t) in a.e || String(cs.at(-1)!.t) in a.s).toBe(false);
  });
  it('the chart unit does not change which bars get arrows', () => {
    const cs = swingSeries();
    const a = computeArrows(cs);
    const b = computeArrows(chart15m('15', asChart(cs))!);
    expect(Object.keys(b.e)).toEqual(Object.keys(a.e));
    expect(Object.keys(b.s)).toEqual(Object.keys(a.s));
  });
  it('a finer chart is merged into 15m bars; a coarser chart gets no signal arrows', () => {
    const cs = swingSeries(600);
    const five = cs.flatMap((x) => [[x.t, x.o, x.h, x.l, x.o, 1], [x.t + 300, x.o, x.h, x.l, x.c, 1], [x.t + 600, x.c, x.c, x.c, x.c, 1]]);
    expect(chart15m('5', five)!.map((x) => x.t)).toEqual(cs.map((x) => x.t));
    expect(chart15m('60', asChart(aggregate(cs, 900, 3600)))).toBeNull();
    expect(chart15m('1D', [])).toBeNull();
  });
  it('press times snap to the chart bar that contains them', () => {
    expect(barAt([100, 200, 300], 250)).toBe(200);
    expect(barAt([100, 200, 300], 300)).toBe(300);
    expect(barAt([100, 200, 300], 99)).toBeNull();
    expect(barAt([100, 200, 300], 9999)).toBe(300);
  });
});

describe('arrow colors', () => {
  it('entry arrows use --up, RSI sell marks (not held) use --muted (v0.7.4; the held rule sales use --wait)', () => {
    const shapes = arrowShapes({ e: { 1000: 1 }, s: { 2000: 2 } }, ON, { from: 0, to: 3000 });
    expect(shapes.find((s) => s.key === 'e:1000')!.overrides).toMatchObject({ arrowColor: TOKENS.up, color: TOKENS.up });
    expect(shapes.find((s) => s.key === 's:2000')!.overrides).toMatchObject({ arrowColor: TOKENS.muted, color: TOKENS.muted });
  });
});

describe('the cache (rule 4)', () => {
  it('per pair + chart unit', () => {
    expect(cacheKey('AbC', 'mcap-usd')).toBe('arrows:abc:mcap-usd');
  });
  it('cached arrows are never recomputed; only new bar times are added; older than 30 days are dropped', () => {
    const cache: ArrowCache = { e: { 1000: 5 }, s: {} };
    const merged = mergeArrows(cache, { e: { 1000: 9, 2000: 6 }, s: { 3000: 7 } }, 3000);
    expect(merged).toEqual({ e: { 1000: 5, 2000: 6 }, s: { 3000: 7 } });
    const later = mergeArrows(merged, emptyCache(), 1000 + ARROW_CACHE_DAYS * 86400 + 1);
    expect(later.e).toEqual({ 2000: 6 });
  });
  it('a stored cache is cleaned', () => {
    expect(normalizeCache({ e: { 12: 3, x: 1, 13: -1 }, s: 'bad' })).toEqual({ e: { 12: 3 }, s: {} });
  });
});

describe('rule 6: the arrows stay put — older bars ×3, TF away and back, 3 updates', () => {
  afterEach(() => {
    delete (window as unknown as Record<string, unknown>).tradingViewApi;
  });

  it('every arrow drawn at the start is at the same time and price at the end', async () => {
    (window as unknown as { happyDOM: { setURL(u: string): void } }).happyDOM.setURL('https://dexscreener.com/solana/abc');
    const chart = fakeChart();
    Object.assign(window, { tradingViewApi: { activeChart: () => chart } });
    const agent = createAgent(window as Window & typeof globalThis);
    const all = swingSeries(3600);
    let cache = emptyCache();
    const keyed = new Map<string, string>(); // our key → entity id (read back from what the agent drew)
    const step = async (resolution: string, bars: number[][], nowSec: number) => {
      const cs = chart15m(resolution, bars);
      if (cs) cache = mergeArrows(cache, computeArrows(cs), nowSec);
      const shapes = arrowShapes(cache, ON, cs ? { from: cs[0].t, to: cs[cs.length - 2].t } : null);
      await agent.handle({ op: 'sync', shapes });
      keyed.clear();
      for (const s of shapes) {
        const hit = [...chart.shapes].find(([, v]) => v.time === s.time && v.price === s.price && v.shape === s.shape);
        if (hit) keyed.set(s.key, hit[0]);
      }
      return shapes;
    };
    const snapshot = () => new Map([...keyed].map(([k, id]) => [k, { ...chart.shapes.get(id)! }]));

    let from = 2400, to = 3200;
    const nowOf = () => all[to - 1].t;
    const view = () => asChart(all.slice(from, to));
    const first = await step('15', view(), nowOf());
    expect(first.length).toBeGreaterThan(5);
    const start = snapshot();
    const startCache = structuredClone(cache);

    for (let k = 0; k < 3; k++) {
      from -= 200; // scrolled back: older bars loaded
      await step('15', view(), nowOf());
    }
    await step('60', asChart(aggregate(all.slice(from, to), 900, 3600)), nowOf()); // 1h: no signal arrows
    expect([...chart.shapes.values()].filter((v) => v.shape.startsWith('arrow'))).toHaveLength(0);
    await step('15', view(), nowOf()); // back to 15m
    const ids = new Map(keyed);
    for (let k = 0; k < 3; k++) {
      to += 1; // a new bar arrives
      await step('15', view(), nowOf());
    }

    const end = snapshot();
    for (const [key, v] of start) expect(end.get(key), key).toEqual(v);
    // cached values were never rewritten
    for (const kind of ['e', 's'] as const) for (const [t, px] of Object.entries(startCache[kind])) expect(cache[kind][t]).toBe(px);
    // the updates did not redraw anything that was already there (diff, not clear + redraw)
    for (const [key, id] of ids) expect(keyed.get(key)).toBe(id);
    agent.stop();
  });
});
