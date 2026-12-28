// @vitest-environment happy-dom
// v0.7.5 (owner, 4 Dec): "Scan now" in the side panel footer. The background runs scan() at once, held trades
// first, with fresh candles (no candle cache for that run); a scan running longer than 3 × the scan interval is
// stuck: logged and replaced; a younger one is left alone. The press also recreates a missing alarm.
import { installChromeMock } from './chromeMock';
import { fixture } from './helpers';
import { liveCandles } from './world';

const PUMP_PAIR = 'HAUVBmNthCFmG9SRXMvZ1GAXNpU955hkPdSAsC2cx4C8';
const HELD_PAIR = 'HeLdPaIr1111111111111111111111111111111111';

function mockFetch(o: { hangCandles?: boolean } = {}) {
  const dex = fixture('dex-tokens-pumpswap.json');
  const gt: string[] = [];
  const cs = liveCandles(null);
  globalThis.fetch = vi.fn(async (u: string) => {
    if (u.includes('api.dexscreener.com')) return new Response(JSON.stringify({ pairs: dex.pairs.map((p: object) => ({ ...p, priceUsd: '0.002' })) }), { status: 200 });
    gt.push(u);
    if (o.hangCandles) return new Promise<Response>(() => {}); // never answers
    return new Response(JSON.stringify({ data: { attributes: { ohlcv_list: cs.slice().reverse().map((x) => [x.t, x.o, x.h, x.l, x.c, x.v]) } } }), { status: 200 });
  }) as unknown as typeof fetch;
  return gt;
}

/** drive the 6.5 s queue gap without waiting for it */
async function run<T>(p: Promise<T>): Promise<T> {
  let done = false;
  void p.then(() => (done = true), () => (done = true));
  for (let k = 0; k < 300 && !done; k++) await vi.advanceTimersByTimeAsync(1_000);
  return p;
}

async function setup(o: { hangCandles?: boolean } = {}) {
  const env = installChromeMock();
  env.sync.settings = { scanIntervalMin: 2 };
  env.store.sendFromHere = true; // the scanner computer (v0.8.3)
  const gt = mockFetch(o);
  const wl = await import('../src/background/watchlist');
  const add = wl.addRef({ chain: 'solana', pair: PUMP_PAIR });
  await (vi.isFakeTimers() && !o.hangCandles ? run(add) : add);
  env.sync['trade:u1'] = { id: 'u1', chain: 'solana', pair: HELD_PAIR, symbol: 'HELD/SOL', entry: 0.002, entryT: Date.now() - 3600_000, sold: [], undo: null };
  return { env, wl, gt };
}
const errors = async () => ((await chrome.storage.local.get('errorLog')).errorLog ?? []) as { source: string; message: string }[];

describe('Scan now (background)', () => {
  beforeEach(() => vi.resetModules());
  afterEach(() => vi.useRealTimers());

  it('runs now, held trades first, with fresh candles (the candle cache is bypassed for that run)', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    vi.setSystemTime(Math.floor(Date.now() / 900_000) * 900_000 + 300_000); // mid-bar: no close during the test
    const { wl, gt } = await setup();
    await run(wl.scan());
    const before = gt.length;
    expect(before).toBe(2); // held + watched
    await run(wl.scan()); // a normal scan right after: no new close, no request
    expect(gt.length).toBe(before);
    expect(await wl.scanNow()).toEqual({ started: true });
    await run(wl.scanDone());
    const after = gt.slice(before);
    expect(after).toHaveLength(2);
    expect(after[0]).toContain(HELD_PAIR);
    expect(after[1]).toContain(PUMP_PAIR);
  }, 20_000);

  it('recreates a missing alarm', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const { env, wl } = await setup();
    await chrome.alarms.clear(wl.ALARM);
    expect(env.alarms.has(wl.ALARM)).toBe(false);
    await wl.scanNow();
    expect(env.alarms.has(wl.ALARM)).toBe(true);
    await run(wl.scanDone());
  }, 20_000);

  it('a running scan younger than 3 × the interval is left alone; older → logged as stuck and replaced', async () => {
    const t0 = Date.UTC(2026, 11, 4, 6, 0); // 13:00 Bangkok
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(t0);
    const { wl } = await setup({ hangCandles: true });
    void wl.scan(); // hangs on the held trade's candles
    await new Promise((r) => setTimeout(r, 50));
    expect((await wl.getMeta()).scanning).toBe(true);
    vi.setSystemTime(t0 + 6 * 60_000); // exactly 3 × 2 min: not stuck yet
    expect(await wl.scanNow()).toEqual({ started: false });
    expect((await errors()).some((e) => e.message.includes('stuck'))).toBe(false);
    vi.setSystemTime(t0 + 6 * 60_000 + 1000);
    expect(await wl.scanNow()).toEqual({ started: true });
    await vi.waitFor(async () => expect((await errors()).map((e) => e.message)).toContain(`scan stuck since ${new Date(t0).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}`));
    await vi.waitFor(async () => expect((await wl.getMeta()).scanStartedAt).toBe(t0 + 6 * 60_000 + 1000));
  }, 20_000);
});

describe('Scan now (side panel footer)', () => {
  beforeEach(() => vi.resetModules());
  afterEach(() => vi.useRealTimers());

  it('a small text button next to Last scan; Scanning… while running; disabled for 30 s after a press', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    vi.setSystemTime(Date.UTC(2026, 11, 4, 6, 15));
    installChromeMock();
    const sent: unknown[] = [];
    (chrome.runtime as unknown as { sendMessage: (m: unknown) => Promise<unknown> }).sendMessage = async (m) => {
      sent.push(m);
      return { ok: true, data: { started: true } };
    };
    const { S } = await import('../src/sidepanel/store');
    const { buildShell } = await import('../src/sidepanel/shell');
    S.state = { holdings: [], list: [], lastScan: Date.now() - 60_000, scanning: false };
    const sh = buildShell({ pick() {}, flipTheme() {} });
    const btn = sh.root.querySelector<HTMLButtonElement>('footer button.scan-now')!;
    expect(btn.textContent).toBe('Scan now');
    expect(btn.disabled).toBe(false);
    expect(sh.root.querySelector('footer')!.textContent).toMatch(/Last scan \d\d:\d\d/);
    btn.click();
    await Promise.resolve();
    expect(sent).toEqual([{ type: 'wl:scanNow' }]);
    expect(btn.disabled).toBe(true);
    S.state = { ...S.state, scanning: true };
    sh.update();
    expect(sh.root.querySelector('footer')!.textContent).toContain('Scanning…');
    expect(sh.root.querySelector('footer')!.textContent).not.toContain('Last scan');
    vi.advanceTimersByTime(29_000);
    sh.update();
    expect(btn.disabled).toBe(true);
    vi.advanceTimersByTime(1_000);
    S.state = { ...S.state, scanning: false, lastScan: Date.now() };
    sh.update();
    expect(btn.disabled).toBe(false);
    expect(sh.root.querySelector('footer')!.textContent).toContain('Last scan');
  });
});
