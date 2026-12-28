import { chartsPerCycle, chartCycleInfo } from '../src/shared/watch';
import { installChromeMock } from './chromeMock';
import { fixture } from './helpers';
import { liveCandles } from './world';

const PUMP_PAIR = 'HAUVBmNthCFmG9SRXMvZ1GAXNpU955hkPdSAsC2cx4C8';

function gtBody(cs: { t: number; o: number; h: number; l: number; c: number; v: number }[]) {
  return { data: { attributes: { ohlcv_list: cs.slice().reverse().map((x) => [x.t, x.o, x.h, x.l, x.c, x.v]) } } };
}

/** fetch mock routing by host; `price` lets a test move the pair price between scans */
function mockFetch(state: { price: string; candles?: ReturnType<typeof liveCandles> }) {
  const dex = fixture('dex-tokens-pumpswap.json');
  globalThis.fetch = vi.fn(async (u: string) => {
    let body: unknown;
    if (u.includes('api.dexscreener.com')) {
      const pairs = dex.pairs.map((p: { priceUsd: string }) => ({ ...p, priceUsd: state.price }));
      body = { pairs };
    } else if (u.includes('geckoterminal')) body = gtBody(state.candles ?? []);
    else return new Response('{}', { status: 404 });
    return new Response(JSON.stringify(body), { status: 200 });
  }) as unknown as typeof fetch;
}

describe('watchlist (background)', () => {
  beforeEach(() => vi.resetModules());

  it('adds a pair with its safety summary, rejects duplicates, schedules the alarm', async () => {
    const env = installChromeMock();
    env.store.sendFromHere = true; // only the scanner computer has the scan alarm (v0.8.3)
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

  it('no price targets: a price crossing old above / below levels sends nothing, the fields are gone (v0.4.8)', async () => {
    const env = installChromeMock();
    env.sync.settings = { chromeNotify: true };
    const { setNotifier } = await import('../src/background/alerts');
    setNotifier((await import('../src/background/watchlist')).notify);
    const state = { price: '0.002', candles: liveCandles() };
    mockFetch(state);
    const wl = await import('../src/background/watchlist');
    await wl.addRef({ chain: 'solana', pair: PUMP_PAIR });
    const [item] = await wl.getList();
    await wl.updateItem(item.id, { setup: false });
    await wl.scan();
    expect(env.notifications).toHaveLength(0);
    state.price = '0.0031';
    (await import('../src/background/api')).cache.clear(); // real scans are ≥ 1 min apart (pair TTL 30 s)
    await wl.scan();
    expect(env.notifications).toHaveLength(0); // no price targets any more (v0.4.8)
    const [after] = await wl.getList();
    expect(after).not.toHaveProperty('above');
    expect(after).not.toHaveProperty('below');
    expect(after.setup).toBe(false);
  });

  it('alerts the Drop 15m signal of the day once (one per Bangkok day), as a Chrome notification when that switch is on', async () => {
    const env = installChromeMock();
    env.sync.settings = { chromeNotify: true };
    mockFetch({ price: '0.002', candles: liveCandles() });
    const { setNotifier } = await import('../src/background/alerts');
    const wl = await import('../src/background/watchlist');
    setNotifier(wl.notify);
    await wl.addRef({ chain: 'solana', pair: PUMP_PAIR });
    await wl.scan();
    const notes = env.notifications.filter((n) => n.title.startsWith('🟩 Entry now'));
    expect(notes).toHaveLength(1);
    expect(notes[0].title).toBe('🟩 Entry now  JOB/SOL'); // the chain is in the footer (v0.4.8)
    // the card body: market cap by default, the signal bar date / time (Asia/Bangkok) and the hashtag
    expect(notes[0].message).toMatch(/^MC \$[\d.]+[KMB]?\n3d −[\d.]+% {3}24h −[\d.]+%\nBuy below \$[\d.]+[KMB]?\nStop \$[\d.]+[KMB]? \(−50%\)\nSolana {3}\d{1,2} [A-Z][a-z]{2}, bar \d{2}:\d{2} {3}#JOB$/);
    const [after] = await wl.getList();
    expect(after.hot).toBe(true);
    expect(after.lastSetup).toMatch(/^drop@\d+$/);
    await wl.scan(); // same day → nothing new
    expect(env.notifications.filter((n) => n.title.startsWith('🟩 Entry now'))).toHaveLength(1);
  }, 20_000);

  it('no Chrome notification while that switch is off (the default)', async () => {
    const env = installChromeMock();
    mockFetch({ price: '0.002', candles: liveCandles() });
    const wl = await import('../src/background/watchlist');
    (await import('../src/background/alerts')).setNotifier(wl.notify);
    await wl.addRef({ chain: 'solana', pair: PUMP_PAIR });
    await wl.scan();
    expect(env.notifications).toHaveLength(0);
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

  it('a Drop shows ✅ only when the filters fully passed; otherwise 🟡 (incl. unknown) — every coin is rechecked before the alert (v0.7.3, v0.8.4)', async () => {
    installChromeMock();
    mockFetch({ price: '0.002', candles: liveCandles() });
    const wl = await import('../src/background/watchlist');
    const { normalizeItem } = await import('../src/shared/watch');
    const item = (safe: 'pass' | 'warn' | null) =>
      normalizeItem({ chain: 'solana', pair: PUMP_PAIR, symbol: 'JOB', safe, created: Date.now() - 5 * 86400_000 })!;
    const ok = await wl.checkChart(item('pass'));
    expect(ok.status).toMatch(/^✅ Drop 15m/);
    expect(ok.safety?.safe).toBe('pass'); // an alert would go out → rechecked, although it passed before (v0.8.4)
    for (const safe of ['warn', null] as const) {
      // an alert would go out → rechecked first; the fixture passes every filter → a plain ✅ Entry
      const r = await wl.checkChart(item(safe));
      expect(r.safety?.safe).toBe('pass');
      expect(r.status).toMatch(/^✅ Drop 15m/);
      expect(r.alert!.text).not.toContain('Safety');
      // the day's alert already went out → no recheck: still unknown → 🟡 and the card line
      const again = await wl.checkChart({ ...item(safe), lastSetup: r.setupKey! });
      expect(again.safety).toBeUndefined();
      expect(again.status).toMatch(/^🟡 Drop 15m/);
      expect(again.entryCheck).toBe('safety');
      expect(again.alert!.text).toMatch(/^🟩 Entry now {2}JOB\b/); // the tier, not the Watching 🟡
      expect(again.alert!.text).toContain('Safety: some checks unknown, check before buying');
    }
  });
});
