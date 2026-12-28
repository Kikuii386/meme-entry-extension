// @vitest-environment happy-dom
// Page script (MAIN world): draws only through the TradingView API, as a keyed diff, removes only its
// own shapes (by id), clears them on a symbol change only (skill §4, §7; v0.3 spec §6 rules 5 and 7).
import { PageBridge } from '../src/content/bridge';
import { createAgent, SHAPE_TIMEOUT_MS } from '../src/page/agent';
import type { DrawResult, ShapeSpec } from '../src/shared/pageProtocol';
import { chartShapes, type State } from '../src/content/model';
import { DEFAULT_OVERLAY } from '../src/core/settings';
import type { FullResult } from '../src/background/analyze';
import type { UserTrade } from '../src/shared/trades';
import { fixture } from './helpers';

const ORIGIN = 'https://dexscreener.com';

interface FakeChart {
  shapes: Map<string, string>;
  sym: string;
  res: string;
  createShape: ReturnType<typeof vi.fn>;
  removeEntity: ReturnType<typeof vi.fn>;
  symbol(): string;
  resolution(): string;
  exportData(): Promise<unknown>;
  getAllShapes(): { id: string; name: string }[];
}

function fakeChart(opts: { hang?: boolean } = {}): FakeChart {
  let n = 0;
  const c: FakeChart = {
    shapes: new Map(),
    sym: 'Bonk/SOL',
    res: '15',
    createShape: vi.fn((_p: unknown, o: { shape: string }) => {
      if (opts.hang) return new Promise(() => {}); // never resolves
      const id = `id${++n}`;
      c.shapes.set(id, o.shape);
      return id;
    }),
    removeEntity: vi.fn((id: string) => { c.shapes.delete(id); }),
    symbol: () => c.sym,
    resolution: () => c.res,
    exportData: async () => fixture('tv-export-bonk.json'),
    getAllShapes: () => [...c.shapes].map(([id, name]) => ({ id, name })),
  };
  return c;
}

const LINES: ShapeSpec[] = [
  { key: 'e:1', shape: 'arrow_up', time: 1, price: 1, overrides: {} },
  { key: 'line:entry', shape: 'horizontal_line', time: 1, price: 2, text: 'Entry', overrides: {} },
  { key: 'line:stop', shape: 'horizontal_line', time: 1, price: 1, text: 'Stop −50%', overrides: {} },
];

function setup(chart: FakeChart) {
  (window as unknown as { happyDOM: { setURL(u: string): void } }).happyDOM.setURL(`${ORIGIN}/solana/abc`);
  // happy-dom's postMessage sets event.source to an internal window object; Chrome sets the window itself
  window.postMessage = ((data: unknown) => {
    setTimeout(() => window.dispatchEvent(new MessageEvent('message', { data, origin: location.origin, source: window })), 0);
  }) as typeof window.postMessage;
  Object.assign(window, { tradingViewApi: { activeChart: () => chart } });
  return createAgent(window as Window & typeof globalThis);
}

describe('page agent', () => {
  afterEach(() => {
    vi.useRealTimers();
    delete (window as unknown as Record<string, unknown>).tradingViewApi;
  });

  it('Wait → Entry → Held → Closed: only the lines of the state are left on the chart (v0.8.6)', async () => {
    const chart = fakeChart();
    const agent = setup(chart);
    const texts = new Map<string, string>();
    const create = chart.createShape.getMockImplementation()!;
    chart.createShape.mockImplementation((p: unknown, o: { shape: string; text?: string }) => {
      const id = create(p, o) as string;
      texts.set(id, o.text ?? '');
      return id;
    });
    const trade: UserTrade = { id: 'u1', chain: 'solana', pair: 'P', symbol: 'X/SOL', entry: 0.9, entryT: 900_000, sold: [{ t: 1_000_000, px: 1 }], undo: null };
    const r = {
      chartScale: { unit: 'price-usd', factor: 1 }, stopFrac: 0.5, trade: null,
      chart: { bars: 300, barTime: 900, price: 0.88, drop: { ch3d: -0.14, ch24h: -0.1, hit: true, tooDeep: false, buyBelow: 0.87 } },
    } as unknown as FullResult;
    const at = async (state: State, trade: UserTrade | null) => {
      await agent.handle({ op: 'sync', shapes: chartShapes({ ...r, trade }, state, DEFAULT_OVERLAY, { barTimes: [], showClosed: false, closedHere: [] }) });
      return [...chart.shapes.keys()].map((id) => texts.get(id)).sort();
    };
    expect(await at('wait', null)).toEqual(['Buy below']);
    expect(await at('entry', null)).toEqual(['Buy now']);
    expect(await at('holding', trade)).toEqual(['Floor', 'My entry', 'Stop −50%']);
    expect(await at('wait', null)).toEqual(['Buy below']); // Closed
    expect(await at('no-trade', null)).toEqual([]);
    agent.stop();
  });

  it('"Switch to 15m" sets the timeframe, reading never does; a chart without Volume still gives its bars, marked (v0.8.7)', async () => {
    const chart = Object.assign(fakeChart(), { setResolution: vi.fn(async () => true) });
    const agent = setup(chart);
    expect(await agent.handle({ op: 'export' })).not.toHaveProperty('noVolume');
    const d = fixture('tv-export-bonk.json');
    chart.exportData = async () => ({ ...d, schema: d.schema.filter((s: { plotTitle?: string }) => s.plotTitle !== 'Volume') });
    const r = (await agent.handle({ op: 'export' })) as { noVolume?: boolean; bars: number[][] };
    expect([r.noVolume, r.bars.length]).toEqual([true, 300]);
    expect(chart.setResolution).not.toHaveBeenCalled();
    await agent.handle({ op: 'resolution', to: '15' });
    expect(chart.setResolution.mock.calls).toEqual([['15']]);
    agent.stop();
    const old = setup(fakeChart());
    await expect(old.handle({ op: 'resolution', to: '15' })).rejects.toThrow('setResolution unavailable');
    old.stop();
  });

  it('draws locked, unsaved shapes on top and keeps their ids', async () => {
    const chart = fakeChart();
    const agent = setup(chart);
    const r = (await agent.handle({ op: 'sync', shapes: LINES })) as DrawResult;
    expect(r).toEqual({ drawn: 3, kept: 0, removed: 0, failed: 0, error: undefined });
    const opts = chart.createShape.mock.calls[1][1];
    expect(opts).toMatchObject({ shape: 'horizontal_line', text: 'Entry', lock: true, disableSelection: true, disableSave: true, disableUndo: true, zOrder: 'top' });
    expect(agent.ownIds()).toEqual(['id1', 'id2', 'id3']);
    agent.stop();
  });

  it('every shape is locked, arrows included', async () => {
    const chart = fakeChart();
    const agent = setup(chart);
    await agent.handle({ op: 'sync', shapes: [...LINES, { key: 'c:x:out', shape: 'arrow_down', time: 2, price: 1, text: '+12%', overrides: {} }] });
    for (const [, o] of chart.createShape.mock.calls) expect(o).toMatchObject({ lock: true, disableSelection: true, disableSave: true, disableUndo: true });
    agent.stop();
  });

  it('a sync is a diff: identical shapes are kept, unwanted ones removed by id, changed ones redrawn', async () => {
    const chart = fakeChart();
    chart.shapes.set('user1', 'trend_line');
    const agent = setup(chart);
    await agent.handle({ op: 'sync', shapes: LINES });
    const r = (await agent.handle({ op: 'sync', shapes: [LINES[0], { ...LINES[1], price: 2.5 }] })) as DrawResult;
    expect(r).toMatchObject({ kept: 1, drawn: 1, removed: 1 });
    expect(chart.removeEntity.mock.calls.map((c) => c[0]).sort()).toEqual(['id2', 'id3']); // the moved Entry line + the dropped Stop
    expect([...chart.shapes.keys()].sort()).toEqual(['id1', 'id4', 'user1']);
    await agent.handle({ op: 'clear' });
    expect([...chart.shapes.keys()]).toEqual(['user1']);
    agent.stop();
  });

  it('our shapes the user removed ("Remove drawings") are put back on the next sync', async () => {
    const chart = fakeChart();
    const agent = setup(chart);
    await agent.handle({ op: 'sync', shapes: LINES });
    chart.shapes.clear(); // TradingView's "Remove drawings" took ours too
    const r = (await agent.handle({ op: 'sync', shapes: LINES })) as DrawResult;
    expect(r).toMatchObject({ drawn: 3, kept: 0 });
    expect(chart.shapes.size).toBe(3);
    agent.stop();
  });

  it('never touches the user\'s drawings: switches on / off, symbol and interval changes back and forth (v0.3 spec §6 rule 7)', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    const chart = fakeChart();
    chart.shapes.set('user1', 'trend_line');
    chart.shapes.set('user2', 'horizontal_line');
    const agent = setup(chart);
    const arrows: ShapeSpec[] = Array.from({ length: 5 }, (_, k) => ({ key: `e:${k}`, shape: 'arrow_up', time: k, price: 1, overrides: {} }));
    await agent.handle({ op: 'sync', shapes: [...LINES, ...arrows] }); // switch on
    await agent.handle({ op: 'sync', shapes: LINES }); // switch off
    await vi.advanceTimersByTimeAsync(1600);
    chart.res = '60';
    await vi.advanceTimersByTimeAsync(1600);
    chart.res = '15';
    await vi.advanceTimersByTimeAsync(1600);
    chart.sym = 'WIF/SOL';
    await vi.advanceTimersByTimeAsync(1600);
    chart.sym = 'Bonk/SOL';
    await vi.advanceTimersByTimeAsync(1600);
    await agent.handle({ op: 'sync', shapes: [...LINES, ...arrows] });
    await agent.handle({ op: 'clear' });
    expect(chart.shapes.get('user1')).toBe('trend_line');
    expect(chart.shapes.get('user2')).toBe('horizontal_line');
    expect(chart.removeEntity.mock.calls.map((c) => c[0])).not.toContain('user1');
    expect(chart.removeEntity.mock.calls.map((c) => c[0])).not.toContain('user2');
    expect('removeAllShapes' in chart).toBe(false);
    agent.stop();
  });

  it('symbol change: our drawings are removed and the content script is told', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    const chart = fakeChart();
    chart.shapes.set('user1', 'trend_line');
    const agent = setup(chart);
    await agent.handle({ op: 'sync', shapes: LINES });
    const events: unknown[] = [];
    window.addEventListener('message', (e) => { if ((e.data as { kind?: string })?.kind === 'evt') events.push(e.data); });
    await vi.advanceTimersByTimeAsync(1600); // first check records the symbol
    expect(chart.shapes.size).toBe(4);
    chart.sym = 'WIF/SOL';
    await vi.advanceTimersByTimeAsync(1600);
    expect([...chart.shapes.keys()]).toEqual(['user1']);
    expect(agent.ownIds()).toEqual([]);
    expect(events).toEqual([expect.objectContaining({ kind: 'evt', type: 'chart-changed' })]);
    agent.stop();
  });

  it('interval change keeps our drawings and tells the content script (it syncs again)', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    const chart = fakeChart();
    const agent = setup(chart);
    await agent.handle({ op: 'sync', shapes: LINES });
    const events: unknown[] = [];
    window.addEventListener('message', (e) => { if ((e.data as { kind?: string })?.kind === 'evt') events.push(e.data); });
    await vi.advanceTimersByTimeAsync(1600);
    chart.res = '60';
    await vi.advanceTimersByTimeAsync(1600);
    expect(chart.shapes.size).toBe(3);
    expect(events).toHaveLength(1);
    agent.stop();
  });

  it('a createShape that hangs is abandoned after 3 s and reported', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    const agent = setup(fakeChart({ hang: true }));
    const p = agent.handle({ op: 'sync', shapes: LINES.slice(0, 1) }) as Promise<DrawResult>;
    await vi.advanceTimersByTimeAsync(SHAPE_TIMEOUT_MS + 10);
    expect(await p).toEqual({ drawn: 0, kept: 0, removed: 0, failed: 1, error: 'timeout' });
    agent.stop();
  });

  it('no chart on the page → probe says so, export / draw fail (the UI falls back)', async () => {
    const agent = setup(fakeChart());
    delete (window as unknown as Record<string, unknown>).tradingViewApi;
    expect(await agent.handle({ op: 'probe' })).toEqual({ found: false, via: undefined, resolution: undefined });
    await expect(agent.handle({ op: 'export' })).rejects.toThrow(/chart not found/);
    agent.stop();
  });

  it('accepts a chart only if it has createShape (a lookalike global is ignored)', async () => {
    const agent = setup(fakeChart());
    Object.assign(window, { tradingViewApi: { activeChart: () => ({ foo: 1 }) } });
    expect(((await agent.handle({ op: 'probe' })) as { found: boolean }).found).toBe(false);
    agent.stop();
  });

  it('round trip through postMessage: export returns the chart bars', async () => {
    const chart = fakeChart();
    const agent = setup(chart);
    const bridge = new PageBridge(window);
    const p = (await bridge.call<{ resolution: string; bars: number[][] }>({ op: 'export' }));
    expect(p.resolution).toBe('15');
    expect(p.bars).toHaveLength(300);
    bridge.destroy();
    agent.stop();
  });

  it('re-adds its listener after document.open() drops it', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    const chart = fakeChart();
    const spy = vi.spyOn(window, 'addEventListener');
    const agent = setup(chart);
    const before = spy.mock.calls.filter((c) => c[0] === 'message').length;
    await vi.advanceTimersByTimeAsync(2100);
    expect(spy.mock.calls.filter((c) => c[0] === 'message').length).toBeGreaterThan(before);
    spy.mockRestore();
    agent.stop();
  });

  it('ignores messages from another origin or another channel', async () => {
    const chart = fakeChart();
    const agent = setup(chart);
    window.dispatchEvent(new MessageEvent('message', {
      data: { ch: 'meme-entry/chart-v1', kind: 'req', id: 'x', req: { op: 'sync', shapes: LINES } },
      origin: 'https://evil.example', source: window,
    }));
    window.dispatchEvent(new MessageEvent('message', { data: { ch: 'other', kind: 'req', id: 'y', req: { op: 'sync', shapes: LINES } }, origin: ORIGIN, source: window }));
    await new Promise((r) => setTimeout(r, 20));
    expect(chart.createShape).not.toHaveBeenCalled();
    agent.stop();
  });
});
