// @vitest-environment happy-dom
// v0.8.9 A (owner, 30 Dec): a viewer's P/L follows the live price while the side panel is shown; the scanner publishes
// only on a change or every 4 min; "Scan now" on a viewer reads no candle.
import { encodeShare, SHARE_STALE_MS } from '../src/shared/share';
import type { PopupState } from '../src/shared/messages';
import { holdingCards, watchGroups, withLive } from '../src/sidepanel/model';
import { startLive } from '../src/sidepanel/live';
import { installChromeMock, type ChromeEnv } from './chromeMock';
import { cleanPair } from './world';

const NOW = Date.UTC(2026, 11, 30, 6, 0);
const A = 'PoOLaaaBcDeFgHiJkLmNoPqRsTuVwXyZaBcDeFgHiJ';
const B = 'PoOLbbbBcDeFgHiJkLmNoPqRsTuVwXyZaBcDeFgHiJ';
const trade = { id: 'u1', chain: 'solana', pair: A, symbol: 'H/SOL', entry: 1, entryT: NOW - 3600_000, sold: [], undo: null };
const watch = { id: `solana:${B}`, chain: 'solana', pair: B, token: 'T', symbol: 'W', name: 'W/SOL', created: NOW - 30 * 86400_000, setup: true, addedAt: 1 };

let env: ChromeEnv;
let calls: string[];
const price: Record<string, number> = {};
let vis: 'visible' | 'hidden' = 'visible';

beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
  vi.setSystemTime(NOW);
  env = installChromeMock();
  env.store.schemaVersion = 3;
  env.sync['trade:u1'] = trade;
  env.sync[`w:${watch.id}`] = watch;
  calls = [];
  price[A] = 1.5;
  price[B] = 2;
  vis = 'visible';
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => vis });
  globalThis.fetch = vi.fn(async (u: string) => {
    calls.push(u);
    const m = /\/pairs\/[^/]+\/(.+)$/.exec(u);
    return new Response(JSON.stringify({ pairs: m ? decodeURIComponent(m[1]).split(',').map((a) => ({ ...cleanPair(), pairAddress: a, priceUsd: String(price[a]) })) : [] }), { status: 200 });
  }) as unknown as typeof fetch;
});
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); });

const run = async <T>(p: Promise<T>) => { let done = false; void p.finally(() => (done = true)); for (let i = 0; i < 100 && !done; i++) await vi.advanceTimersByTimeAsync(500); return p; };
/** what the scanner published */
const publish = (p = 1.2) => chrome.storage.sync.set(encodeShare('scanner', NOW, { u1: { pending: null, warn: null, price: p, at: NOW } }, [{ ...watch, last: 1, sig: 'wait', buyBelow: 1.5, safe: 'pass', safeNote: '', checked: NOW } as never]));

describe('a viewer reads the live price', () => {
  it('P/L and % follow the live price with no new shared result; the due rule, Last scan and the rest stay the scanner’s', async () => {
    await publish();
    const { popupState, livePrices } = await import('../src/background/stored');
    const s = await popupState();
    expect(s.share?.role).toBe('viewer');
    expect(holdingCards(s.holdings, 'price', 0.5, 0).cards[0].pl.text).toBe('+20.0%');
    const live = await run(livePrices());
    expect(calls).toHaveLength(1); // one pairs call per chain
    expect(calls[0]).toContain('api.dexscreener.com');
    const after = withLive(s, live);
    expect(holdingCards(after.holdings, 'price', 0.5, 0).cards[0].pl.text).toBe('+50.0%');
    expect(after.lastScan).toBe(s.lastScan);
    expect(after.holdings[0].state).toMatchObject({ pending: null, at: NOW });
    expect(after.list[0]).toMatchObject({ last: 2, sig: 'wait', buyBelow: 1.5 });
    expect(watchGroups(after.list, 'price').waiting).toHaveLength(1);
    expect(withLive(s, {}).holdings[0].state!.price).toBe(1.2); // a failed read: the shared price
  });

  it('asks on open and every 30 s; nothing when hidden, on the scanner or after stop', async () => {
    let n = 0;
    let role: 'viewer' | 'scanner' = 'viewer';
    const live = startLive(() => ({ share: { role, none: false, clash: false } }) as PopupState, async () => { n++; return {}; }, () => undefined);
    await vi.advanceTimersByTimeAsync(10);
    expect(n).toBe(1);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(n).toBe(3);
    vis = 'hidden';
    document.dispatchEvent(new Event('visibilitychange'));
    await vi.advanceTimersByTimeAsync(120_000);
    expect(n).toBe(3);
    vis = 'visible';
    document.dispatchEvent(new Event('visibilitychange'));
    await vi.advanceTimersByTimeAsync(10);
    expect(n).toBe(4);
    role = 'scanner';
    await vi.advanceTimersByTimeAsync(90_000);
    expect(n).toBe(4);
    live.stop();
    role = 'viewer';
    await vi.advanceTimersByTimeAsync(90_000);
    expect(n).toBe(4);
  });

  it('"Scan now" on a viewer reads no candle', async () => {
    const wl = await import('../src/background/watchlist');
    expect(await run(wl.scanNow())).toEqual({ started: false });
    await vi.advanceTimersByTimeAsync(20_000);
    expect(calls).toEqual([]);
  });
});

describe('the scanner publishes on a change or every 4 min', () => {
  it('SHARE_STALE_MS is 8 min', () => expect(SHARE_STALE_MS).toBe(8 * 60_000));
});
