// @vitest-environment happy-dom
// Page script (MAIN world): draws only through the TradingView API, removes only its own shapes,
// and removes them when the symbol / interval changes (skill §4, §7).
import { PageBridge } from '../src/content/bridge';
import { createAgent, SHAPE_TIMEOUT_MS } from '../src/page/agent';
import type { DrawResult, ShapeSpec } from '../src/shared/pageProtocol';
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
  };
  return c;
}

const LINES: ShapeSpec[] = [
  { shape: 'arrow_up', time: 1, price: 1, overrides: {} },
  { shape: 'horizontal_ray', time: 1, price: 2, text: 'Entry', overrides: {} },
  { shape: 'horizontal_ray', time: 1, price: 1.5, text: 'Stop −3.4%', overrides: {} },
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

  it('draws locked, unsaved shapes on top and keeps their ids', async () => {
    const chart = fakeChart();
    const agent = setup(chart);
    const r = (await agent.handle({ op: 'draw', shapes: LINES })) as DrawResult;
    expect(r).toEqual({ drawn: 3, failed: 0, error: undefined });
    const opts = chart.createShape.mock.calls[1][1];
    expect(opts).toMatchObject({ shape: 'horizontal_ray', text: 'Entry', lock: true, disableSelection: true, disableSave: true, disableUndo: true, zOrder: 'top' });
    expect(agent.ownIds()).toEqual(['id1', 'id2', 'id3']);
    agent.stop();
  });

  it('every shape is locked, past-trade arrows included', async () => {
    const chart = fakeChart();
    const agent = setup(chart);
    await agent.handle({ op: 'draw', shapes: [...LINES, { shape: 'arrow_down', time: 2, price: 1, text: '+12%', overrides: {} }] });
    for (const [, o] of chart.createShape.mock.calls) expect(o).toMatchObject({ lock: true, disableSelection: true, disableSave: true, disableUndo: true });
    agent.stop();
  });

  it('redraw removes only our previous shapes, never the user\'s', async () => {
    const chart = fakeChart();
    chart.shapes.set('user1', 'trend_line');
    const agent = setup(chart);
    await agent.handle({ op: 'draw', shapes: LINES });
    await agent.handle({ op: 'draw', shapes: LINES.slice(0, 1) });
    expect(chart.removeEntity.mock.calls.map((c) => c[0])).toEqual(['id1', 'id2', 'id3']);
    expect([...chart.shapes.keys()].sort()).toEqual(['id4', 'user1']);
    await agent.handle({ op: 'clear' });
    expect([...chart.shapes.keys()]).toEqual(['user1']);
    agent.stop();
  });

  it('symbol change: our drawings are removed and the content script is told', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    const chart = fakeChart();
    chart.shapes.set('user1', 'trend_line');
    const agent = setup(chart);
    await agent.handle({ op: 'draw', shapes: LINES });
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

  it('interval change also clears our drawings', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    const chart = fakeChart();
    const agent = setup(chart);
    await agent.handle({ op: 'draw', shapes: LINES });
    await vi.advanceTimersByTimeAsync(1600);
    chart.res = '60';
    await vi.advanceTimersByTimeAsync(1600);
    expect(chart.shapes.size).toBe(0);
    agent.stop();
  });

  it('a createShape that hangs is abandoned after 3 s and reported', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    const agent = setup(fakeChart({ hang: true }));
    const p = agent.handle({ op: 'draw', shapes: LINES.slice(0, 1) }) as Promise<DrawResult>;
    await vi.advanceTimersByTimeAsync(SHAPE_TIMEOUT_MS + 10);
    expect(await p).toEqual({ drawn: 0, failed: 1, error: 'timeout' });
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
      data: { ch: 'meme-entry/chart-v1', kind: 'req', id: 'x', req: { op: 'draw', shapes: LINES } },
      origin: 'https://evil.example', source: window,
    }));
    window.dispatchEvent(new MessageEvent('message', { data: { ch: 'other', kind: 'req', id: 'y', req: { op: 'draw', shapes: LINES } }, origin: ORIGIN, source: window }));
    await new Promise((r) => setTimeout(r, 20));
    expect(chart.createShape).not.toHaveBeenCalled();
    agent.stop();
  });
});
