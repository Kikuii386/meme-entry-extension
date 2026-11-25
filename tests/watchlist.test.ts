import { chartsPerCycle, chartCycleInfo } from '../src/shared/watch';
import { installChromeMock } from './chromeMock';
import { fixture, pullbackSeries } from './helpers';

const PUMP_PAIR = 'HAUVBmNthCFmG9SRXMvZ1GAXNpU955hkPdSAsC2cx4C8';

function gtBody(cs: { t: number; o: number; h: number; l: number; c: number; v: number }[]) {
  return { data: { attributes: { ohlcv_list: cs.slice().reverse().map((x) => [x.t, x.o, x.h, x.l, x.c, x.v]) } } };
}

/** fetch mock routing by host; `price` lets a test move the pair price between scans */
function mockFetch(state: { price: string; candles?: ReturnType<typeof pullbackSeries> }) {
  const dex = fixture('dex-tokens-pumpswap.json');
  const rug = fixture('rug-pumpswap.json');
  globalThis.fetch = vi.fn(async (u: string) => {
    let body: unknown;
    if (u.includes('api.dexscreener.com')) {
      const pairs = dex.pairs.map((p: { priceUsd: string }) => ({ ...p, priceUsd: state.price }));
      body = { pairs };
    } else if (u.includes('rugcheck')) body = rug;
    else if (u.includes('geckoterminal')) body = gtBody(state.candles ?? []);
    else return new Response('{}', { status: 404 });
    return new Response(JSON.stringify(body), { status: 200 });
  }) as unknown as typeof fetch;
}

describe('watchlist (background)', () => {
  beforeEach(() => vi.resetModules());

  it('adds a pair with its safety summary, rejects duplicates, schedules the alarm', async () => {
    const env = installChromeMock();
    mockFetch({ price: '0.002' });
    const wl = await import('../src/background/watchlist');
    const r1 = await wl.addRef({ chain: 'solana', pair: PUMP_PAIR });
    expect(r1.message).toContain('เพิ่ม');
    const list = await wl.getList();
    expect(list).toHaveLength(1);
    expect(list[0].safe).not.toBeNull();
    expect((await wl.addRef({ chain: 'solana', pair: PUMP_PAIR })).message).toContain('แล้ว');
    expect(env.alarms.get(wl.ALARM)?.periodInMinutes).toBe(2);
    await wl.removeItem(list[0].id);
    expect(env.alarms.has(wl.ALARM)).toBe(false);
  });

  it('fires one-shot price alerts and clears the level', async () => {
    const env = installChromeMock();
    const state = { price: '0.002', candles: pullbackSeries() };
    mockFetch(state);
    const wl = await import('../src/background/watchlist');
    await wl.addRef({ chain: 'solana', pair: PUMP_PAIR });
    const [item] = await wl.getList();
    await wl.updateItem(item.id, { above: 0.003, below: 0.001, setup: false });
    await wl.scan();
    expect(env.notifications).toHaveLength(0);
    state.price = '0.0031';
    (await import('../src/background/api')).cache.clear(); // real scans are ≥ 1 min apart (pair TTL 30 s)
    await wl.scan();
    expect(env.notifications).toHaveLength(1);
    expect(env.notifications[0].title).toContain('ถึง');
    const [after] = await wl.getList();
    expect(after.above).toBeNull();
    expect(after.below).toBe(0.001);
    await wl.scan();
    expect(env.notifications).toHaveLength(1); // not repeated
  });

  it('notifies a new setup once per setup@candle', async () => {
    const env = installChromeMock();
    const cs = pullbackSeries();
    // make the candles "live" so they are not stale
    const shift = Math.floor(Date.now() / 1000) - cs[cs.length - 1].t - 30;
    for (const c of cs) c.t += shift;
    mockFetch({ price: '0.002', candles: cs });
    const wl = await import('../src/background/watchlist');
    await wl.addRef({ chain: 'solana', pair: PUMP_PAIR });
    const [item] = await wl.getList();
    await wl.updateItem(item.id, { tf: '5m' });
    await wl.scan();
    const setupNotes = env.notifications.filter((n) => n.title.includes('setup'));
    expect(setupNotes).toHaveLength(1);
    const [after] = await wl.getList();
    expect(after.hot).toBe(true);
    expect(after.lastSetup).toContain('@');
    // candles are cached/identical → same key → no second notification
    await wl.scan();
    expect(env.notifications.filter((n) => n.title.includes('setup'))).toHaveLength(1);
  }, 20_000);
});

describe('scan budget', () => {
  it('fits the GeckoTerminal limit per interval', () => {
    expect(chartsPerCycle(1)).toBe(8);
    expect(chartsPerCycle(2)).toBe(17);
    expect(chartsPerCycle(5)).toBe(45);
    expect(chartCycleInfo(50, 50, 2)).toContain('ทุก ~6 นาที');
  });
});

describe('watchlist fail-safe', () => {
  beforeEach(() => vi.resetModules());

  it('a setup shows ✅ only when safety fully passed; otherwise 🟡 (incl. unknown)', async () => {
    installChromeMock();
    const cs = pullbackSeries();
    const shift = Math.floor(Date.now() / 1000) - cs[cs.length - 1].t - 30;
    for (const c of cs) c.t += shift;
    mockFetch({ price: '0.002', candles: cs });
    const wl = await import('../src/background/watchlist');
    const { DEFAULT_SETTINGS } = await import('../src/core/settings');
    const { normalizeItem } = await import('../src/shared/watch');
    const item = (safe: 'pass' | 'warn' | null) =>
      normalizeItem({ chain: 'solana', pair: PUMP_PAIR, symbol: 'JOB', safe, created: Date.now() - 10 * 3600_000 })!;
    expect((await wl.checkChart(item('pass'), DEFAULT_SETTINGS, undefined)).status).toMatch(/^5m: ✅/);
    for (const safe of ['warn', null] as const) {
      const r = await wl.checkChart(item(safe), DEFAULT_SETTINGS, undefined);
      expect(r.status).toMatch(/^5m: 🟡/);
      expect(r.notify![0]).toMatch(/^🟡/);
    }
    // unknown pool age: never scanned on auto TF
    const noAge = normalizeItem({ chain: 'solana', pair: PUMP_PAIR, symbol: 'JOB', safe: 'pass', created: null })!;
    expect((await wl.checkChart(noAge, DEFAULT_SETTINGS, undefined)).status).toContain('ไม่ทราบอายุ pool');
  });
});
