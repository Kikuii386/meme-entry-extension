// @vitest-environment happy-dom
// v0.8.3 (owner, 28 Dec): one scanner. Five computers on one network shared GeckoTerminal's ~10 calls/min and got 429
// all day. Only the computer with "Send from this computer" on scans; it publishes compact results to
// chrome.storage.sync and the others show them. The scanner reads a pool's candles once per 15m close; between closes
// the live Dexscreener price is tested against the levels and one GeckoTerminal read confirms before a heads-up.
import { CLOSE_GRACE_SEC } from '../src/core/candles';
import { decodeShare, encodeShare, SHARE_META, SHARE_PREFIX, SHARE_STALE_MS } from '../src/shared/share';
import type { HoldState } from '../src/shared/messages';
import type { WatchItem } from '../src/shared/watch';
import { installChromeMock, type ChromeEnv } from './chromeMock';
import { cleanPair, gtBody, liveCandles } from './world';

const SLOT = 900_000;
/** 5 min into a 15m bar: the last close is past its grace, nothing closes for 10 min */
const NOW = Math.floor(Date.UTC(2026, 11, 28, 6, 0) / SLOT) * SLOT + 5 * 60_000;
const addr = (i: number) => `PoOL${String(i).padStart(3, '0')}aBcDeFgHiJkLmNoPqRsTuVwXyZaBcDeFgHiJ`;

const W = (i: number, o: Partial<WatchItem> = {}): WatchItem => ({
  id: `solana:${addr(i)}`, chain: 'solana', pair: addr(i), token: `T${addr(i)}`, symbol: `W${i}`, name: `W${i}/SOL`, created: NOW - 30 * 86400_000, setup: true,
  last: 1, ch24: 0, safe: 'pass', safeNote: '', status: '', hot: false, lastSetup: null, checked: null, addedAt: i + 1, sig: null, buyBelow: null, deep: false, supply: null, safeAt: NOW, ...o,
});
const def = (w: WatchItem) => ({ id: w.id, chain: w.chain, pair: w.pair, token: w.token, symbol: w.symbol, name: w.name, created: w.created, setup: true, addedAt: w.addedAt });
const T = (i: number, o: Record<string, unknown> = {}) => ({ id: `u${i}`, chain: 'solana', pair: addr(i), symbol: `H${i}/SOL`, entry: 1, entryT: NOW - 3600_000, sold: [], undo: null, ...o });

interface Net {
  gt: string[];
  dex: string[];
  tg: { method: string; text: string }[];
  /** live Dexscreener price by pool address */
  price: Record<string, number>;
  /** GeckoTerminal's forming bar by pool address: changed fields */
  forming: Record<string, Partial<{ l: number; c: number; h: number }>>;
  /** GeckoTerminal's last closed bar by pool address */
  closed: Record<string, Partial<{ l: number; c: number; h: number }>>;
  /** answer 429 to the n-th GeckoTerminal request (1-based) */
  fail429: Set<number>;
}
const newNet = (): Net => ({ gt: [], dex: [], tg: [], price: {}, forming: {}, closed: {}, fail429: new Set() });
const poolOf = (u: string) => /\/pools\/([^/]+)\//.exec(u)![1];

/** flat pools at 1.00: nothing near a level; the series always ends at the bar forming now */
function serve(net: Net) {
  const base = liveCandles(null);
  globalThis.fetch = vi.fn(async (u: string, init?: { body?: string }) => {
    const res = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s });
    if (u.includes('api.telegram.org')) {
      net.tg.push({ method: u.split('/').pop()!, text: String((JSON.parse(init?.body ?? '{}') as { text?: string }).text ?? '') });
      return res({ ok: true, result: { message_id: net.tg.length } });
    }
    if (u.includes('api.dexscreener.com')) {
      net.dex.push(u);
      const m = /\/pairs\/[^/]+\/(.+)$/.exec(u);
      if (!m) return res({ pairs: [] });
      return res({ pairs: decodeURIComponent(m[1]).split(',').map((a) => ({ ...cleanPair(), pairAddress: a, priceUsd: String(net.price[a] ?? 1) })) });
    }
    net.gt.push(u);
    if (net.fail429.has(net.gt.length)) return res({}, 429);
    const a = poolOf(u);
    const forming = Math.floor(Date.now() / 1000 / 900) * 900;
    const limit = Number(new URL(u).searchParams.get('limit'));
    const n = base.length;
    const cs = base.map((_x, i) => ({ t: forming - (n - 1 - i) * 900, o: 1, h: 1.001, l: 0.999, c: i % 2 ? 1.0005 : 0.9995, v: 50 }));
    cs[n - 1] = { ...cs[n - 1], ...net.forming[a] };
    cs[n - 2] = { ...cs[n - 2], ...net.closed[a] };
    return res(gtBody(cs.slice(-limit)));
  }) as unknown as typeof fetch;
}
async function run<T>(p: Promise<T>, max = 900): Promise<T> {
  let done = false;
  void p.then(() => (done = true), () => (done = true));
  for (let k = 0; k < max && !done; k++) await vi.advanceTimersByTimeAsync(1_000);
  return p;
}
const settle = () => vi.advanceTimersByTimeAsync(6_000);

function boot(o: { scanner: boolean; held?: number; watched?: number }): { env: ChromeEnv; net: Net } {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
  vi.setSystemTime(NOW);
  const env = installChromeMock();
  env.store.schemaVersion = 3;
  env.store.sendFromHere = o.scanner;
  env.sync.telegram = { token: '123456:' + 'A'.repeat(35), chatId: '-1001', threadId: null };
  const state: Record<string, unknown> = {};
  for (let i = 0; i < (o.held ?? 0); i++) env.sync[`trade:u${i}`] = T(i);
  for (let i = 0; i < (o.watched ?? 0); i++) {
    const w = W(100 + i);
    env.sync[`w:${w.id}`] = def(w);
    state[w.id] = { safe: 'pass', safeNote: '', safeAt: NOW, last: 1 };
  }
  env.store.watchState = state;
  const net = newNet();
  serve(net);
  return { env, net };
}

beforeEach(() => vi.resetModules());
afterEach(() => vi.useRealTimers());

describe('the shared result (pure)', () => {
  const holds: Record<string, HoldState> = {
    u1: { pending: 'sellAll', warn: null, price: 0.00012345678, at: NOW },
    u2: { pending: null, warn: { kind: 'floor', closeT: NOW / 1000 + 600 }, price: 2, at: NOW },
    u3: { pending: null, warn: null, price: 0, at: NOW, unreadable: true },
  };
  it('what is published comes back: hold states, watch results, who and when', () => {
    const w = W(1, { sig: 'wait', last: 0.5, buyBelow: 0.48, deep: true, thin: true, safe: 'warn', safeNote: 'Holders: unknown', entryWarn: { t: 900, closeT: 1800 }, entryCheck: 'safety', checked: NOW });
    const items = encodeShare('dev-a', NOW, holds, [w]);
    expect(Object.keys(items).every((k) => k.startsWith(SHARE_PREFIX))).toBe(true);
    const s = decodeShare(items)!;
    expect([s.meta.by, s.meta.at]).toEqual(['dev-a', NOW]);
    expect(s.holds.u1).toMatchObject({ pending: 'sellAll', price: 0.00012345678 });
    expect(s.holds.u2.warn).toEqual({ kind: 'floor', closeT: NOW / 1000 + 600 });
    expect(s.holds.u3.unreadable).toBe(true);
    expect(s.watch[w.id]).toMatchObject({ sig: 'wait', last: 0.5, buyBelow: 0.48, deep: true, thin: true, safe: 'warn', safeNote: 'Holders: unknown', entryWarn: { t: 900, closeT: 1800 }, entryCheck: 'safety', checked: NOW });
  });
  it('50 watched pairs with long notes and 20 held trades fit: every item < 8 KB, everything synced < 100 KB', () => {
    const list = Array.from({ length: 50 }, (_, i) => W(i, { last: 0.000012345678901, buyBelow: 0.000011111111111, safe: 'warn', safeNote: 'Holders: ไม่มีข้อมูล, Liquidity lock: unknown, '.repeat(12), entryWarn: { t: 1_798_000_000, closeT: 1_798_000_900 }, checked: NOW, sig: 'wait' }));
    const many = Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`3f2b8c1e-aaaa-bbbb-cccc-${String(i).padStart(12, '0')}`, holds.u2]));
    const items = encodeShare('3f2b8c1e-aaaa-bbbb-cccc-1234567890ab', NOW, many, list);
    const bytes = (o: Record<string, unknown>) => Object.entries(o).map(([k, v]) => new TextEncoder().encode(k + JSON.stringify(v)).length);
    for (const b of bytes(items)) expect(b).toBeLessThan(8192);
    const defs = Object.fromEntries(list.map((w) => [`w:${w.id}`, def(w)]));
    expect([...bytes(items), ...bytes(defs)].reduce((a, b) => a + b, 0)).toBeLessThan(60_000); // trades, closed buffer and settings need the rest
    expect(Object.keys(decodeShare(items)!.watch)).toHaveLength(50);
  });
  it('broken data → null, never a crash; not in the backup', async () => {
    expect(decodeShare({})).toBeNull();
    expect(decodeShare({ [SHARE_META]: 'x', 'sh:0': 5 })).toBeNull();
    expect(decodeShare({ ...encodeShare('a', NOW, holds, []), 'sh:0': { h: [[1], null], w: 'x' } })!.holds).toEqual({});
    installChromeMock();
    const { isSyncKey } = await import('../src/background/storage');
    expect(isSyncKey(SHARE_META)).toBe(true);
    const { touchesBackup } = await import('../src/background/backup');
    expect(touchesBackup({ [SHARE_META]: { newValue: {} }, 'sh:0': { newValue: {} } }, 'sync')).toBe(false);
  });
});

describe('viewer and scanner (background)', () => {
  it('a viewer has no scan alarm, makes no scheduled GeckoTerminal request, and shows the scanner\'s Sell all', async () => {
    const { env, net } = boot({ scanner: false, held: 1, watched: 1 });
    Object.assign(env.sync, encodeShare('other', NOW - 60_000, { u0: { pending: 'sellAll', warn: null, price: 0.9, at: NOW - 60_000 } }, [W(100, { sig: 'wait', last: 0.51, buyBelow: 0.5, checked: NOW - 60_000 })]));
    const bg = await import('../src/background/index');
    await bg.whenReady();
    const wl = await import('../src/background/watchlist');
    expect(env.alarms.has(wl.ALARM)).toBe(false);
    await wl.scheduledScan(); // an alarm an older version left behind
    await settle();
    expect(net.gt).toHaveLength(0);
    const s = (await bg.handleForTests({ type: 'pop:state' })) as import('../src/shared/messages').PopupState;
    expect(s.holdings[0].state?.pending).toBe('sellAll');
    expect(s.list[0]).toMatchObject({ sig: 'wait', buyBelow: 0.5, last: 0.51 });
    expect(s.lastScan).toBe(NOW - 60_000);
    expect(s.share).toMatchObject({ role: 'viewer', none: false, clash: false });
  });

  it('nobody has the switch on → none; a computer that switches off says so at once', async () => {
    const { env } = boot({ scanner: false });
    const bg = await import('../src/background/index');
    const state = async () => (await bg.handleForTests({ type: 'pop:state' })) as import('../src/shared/messages').PopupState;
    expect((await state()).share?.none).toBe(true);
    Object.assign(env.sync, encodeShare('other', NOW, {}, []));
    expect((await state()).share?.none).toBe(false);
    for (const k of Object.keys(env.sync)) if (k.startsWith(SHARE_PREFIX)) delete env.sync[k];
    await bg.handleForTests({ type: 'tg:save', sendFromHere: true });
    await bg.handleForTests({ type: 'tg:save', sendFromHere: false });
    expect((env.sync[SHARE_META] as { by: unknown }).by).toBeNull();
    expect((await state()).share?.none).toBe(true);
  });

  it('switching on schedules the scan here, switching off removes it', async () => {
    const { env } = boot({ scanner: false, held: 1 });
    const bg = await import('../src/background/index');
    const { ALARM } = await import('../src/background/watchlist');
    await bg.handleForTests({ type: 'tg:save', sendFromHere: true });
    expect(env.alarms.has(ALARM)).toBe(true);
    await bg.handleForTests({ type: 'tg:save', sendFromHere: false });
    expect(env.alarms.has(ALARM)).toBe(false);
  });

  it('two scanners → the warning on both; gone once the other one switches off', async () => {
    const { env } = boot({ scanner: true });
    const bg = await import('../src/background/index');
    const { deviceId } = await import('../src/background/share');
    const me = await deviceId();
    const clash = async () => ((await bg.handleForTests({ type: 'pop:state' })) as import('../src/shared/messages').PopupState).share?.clash;
    expect(await clash()).toBe(false);
    await chrome.storage.sync.set({ [SHARE_META]: { by: me, at: NOW, n: 0 } });
    await settle();
    expect(await clash()).toBe(false); // our own
    await chrome.storage.sync.set({ [SHARE_META]: { by: 'other', at: Date.now(), n: 0 } });
    await settle();
    expect(await clash()).toBe(true);
    await chrome.storage.sync.set({ [SHARE_META]: { by: me, at: Date.now(), n: 0 } }); // we publish over it: still two
    await settle();
    expect(await clash()).toBe(true);
    await chrome.storage.sync.set({ [SHARE_META]: { by: null, from: 'other', at: Date.now(), n: 0 } });
    await settle();
    expect(await clash()).toBe(false);
    expect(env.store.deviceId).toBe(me);
  });

  it('a publish on the first cycle, none while nothing changes, one at once when a pending / warn state changes', async () => {
    const { env, net } = boot({ scanner: true, held: 1, watched: 2 });
    const wl = await import('../src/background/watchlist');
    const at: number[] = [];
    chrome.storage.onChanged.addListener((ch, area) => { if (area === 'sync' && ch[SHARE_META]) at.push((ch[SHARE_META].newValue as { at: number }).at); });
    await run(wl.scan());
    expect(at).toHaveLength(1);
    const s = decodeShare(env.sync)!;
    expect(Object.keys(s.holds)).toEqual(['u0']);
    expect(Object.keys(s.watch)).toHaveLength(2);
    vi.setSystemTime(Date.now() + 120_000);
    await run(wl.scan());
    expect(at).toHaveLength(1); // 2 min later, nothing changed
    net.price[addr(0)] = 0.4; // the stop (0.50) is reached
    net.forming[addr(0)] = { l: 0.4, c: 0.4 };
    vi.setSystemTime(Math.ceil(Date.now() / SLOT) * SLOT + CLOSE_GRACE_SEC * 1000 + 1000); // a close: the watched pairs are read after the held one
    await run(wl.scan());
    expect(at).toHaveLength(2); // at once; the rest of the cycle waits for the 4 min
    expect(decodeShare(env.sync)!.holds.u0.warn?.kind).toBe('stop');
  });
});

describe('GeckoTerminal calls on the scanner', () => {
  it('8 held + 17 watched, none near a level → at most 25 candle requests in 15 min, every pool read once', async () => {
    const { net } = boot({ scanner: true, held: 8, watched: 17 });
    const wl = await import('../src/background/watchlist');
    const next = Math.ceil(NOW / SLOT) * SLOT; // start right at a close
    vi.setSystemTime(next - 60_000);
    await run(wl.scan()); // fills the store
    await run(wl.scan());
    vi.setSystemTime(next + CLOSE_GRACE_SEC * 1000 + 1000);
    net.gt.length = 0;
    const end = Date.now() + 15 * 60_000;
    while (Date.now() < end - 5_000) {
      const t0 = Date.now();
      await run(wl.scan());
      await vi.advanceTimersByTimeAsync(Math.max(1000, 120_000 - (Date.now() - t0)));
    }
    expect(net.gt.length).toBeLessThanOrEqual(25);
    expect(new Set(net.gt.map(poolOf)).size).toBe(25);
    expect(net.gt.slice(0, 8).map(poolOf).sort()).toEqual(Array.from({ length: 8 }, (_, i) => addr(i)).sort()); // held first
    // live prices every cycle: held and watched in one call per chain
    expect(net.dex.every((u) => u.split(',').length === 25)).toBe(true);
  }, 60_000);

  it('Floor: live price reaches it → one confirming read, then the heads-up; not again on the same bar', async () => {
    const { env, net } = boot({ scanner: true, held: 1 });
    env.sync['trade:u0'] = T(0, { entryT: NOW - 7200_000, entry: 0.8, sold: [{ t: NOW - 3600_000, px: 1 }] }); // floor 0.90
    const wl = await import('../src/background/watchlist');
    await run(wl.scan());
    net.gt.length = 0;
    net.price[addr(0)] = 0.89;
    net.forming[addr(0)] = { l: 0.89, c: 0.89 };
    vi.setSystemTime(Date.now() + 60_000);
    await run(wl.scan());
    expect(net.gt).toHaveLength(1);
    expect(net.tg.filter((m) => m.text.includes('Floor reached'))).toHaveLength(1);
    vi.setSystemTime(Date.now() + 60_000);
    await run(wl.scan());
    expect(net.gt).toHaveLength(1);
    expect(net.tg).toHaveLength(1);
  });

  it('… GeckoTerminal disagrees → one read, no heads-up', async () => {
    const { env, net } = boot({ scanner: true, held: 1 });
    env.sync['trade:u0'] = T(0, { entryT: NOW - 7200_000, entry: 0.8, sold: [{ t: NOW - 3600_000, px: 1 }] });
    const wl = await import('../src/background/watchlist');
    await run(wl.scan());
    net.gt.length = 0;
    net.price[addr(0)] = 0.89;
    vi.setSystemTime(Date.now() + 60_000);
    await run(wl.scan());
    expect(net.gt).toHaveLength(1);
    expect(net.tg).toHaveLength(0);
  });

  it('Buy below: the same for a watched pair', async () => {
    const { net } = boot({ scanner: true, watched: 1 });
    const a = addr(100);
    const wl = await import('../src/background/watchlist');
    await run(wl.scan());
    net.gt.length = 0;
    net.price[a] = 0.8;
    vi.setSystemTime(Date.now() + 60_000);
    await run(wl.scan());
    expect([net.gt.length, net.tg.length]).toEqual([1, 0]); // GeckoTerminal has no such price
    net.forming[a] = { l: 0.8, c: 0.8 };
    vi.setSystemTime(Date.now() + 60_000);
    await run(wl.scan());
    expect(net.gt).toHaveLength(2);
    expect(net.tg.map((m) => m.text).join()).toContain('Entry reached');
  });

  it('429 in the middle of a cycle: a pause, then on where it stopped — every close is still judged, held first', async () => {
    const { net } = boot({ scanner: true, held: 3, watched: 3 });
    const wl = await import('../src/background/watchlist');
    await run(wl.scan());
    const next = Math.ceil(Date.now() / SLOT) * SLOT;
    vi.setSystemTime(next + CLOSE_GRACE_SEC * 1000 + 1000);
    net.closed[addr(2)] = { l: 0.4, c: 0.4 }; // the third held trade closed below its stop
    net.gt.length = 0;
    net.fail429 = new Set([2, 3]); // the second pool, twice
    for (let k = 0; k < 3; k++) {
      await run(wl.scan());
      await vi.advanceTimersByTimeAsync(120_000);
    }
    const ok = net.gt.map(poolOf).filter((_, i) => !net.fail429.has(i + 1));
    expect(ok.slice(0, 3)).toEqual([addr(0), addr(1), addr(2)]);
    expect(new Set(ok).size).toBe(6);
    expect(net.tg.filter((m) => m.text.includes('Stop hit, sell now'))).toHaveLength(1);
  });

  it('Scan now on a viewer: no candle scan (v0.8.9), nothing published', async () => {
    const { env, net } = boot({ scanner: false, held: 1, watched: 1 });
    const wl = await import('../src/background/watchlist');
    expect(await run(wl.scanNow())).toEqual({ started: false });
    await run(wl.scanDone());
    expect(net.gt).toEqual([]);
    expect(env.sync[SHARE_META]).toBeUndefined();
    expect(env.alarms.size).toBe(0);
  });
});

describe('side panel', () => {
  const state = (o: Record<string, unknown>) => ({ holdings: [{ trade: T(0), state: { pending: null, warn: null, price: 1, at: NOW } }], list: [], lastScan: NOW, scanning: false, ...o }) as never;
  async function panel(s: never) {
    installChromeMock();
    const { S } = await import('../src/sidepanel/store');
    const { buildShell } = await import('../src/sidepanel/shell');
    const { holdingView } = await import('../src/sidepanel/pages/holding');
    S.state = s;
    return { shell: buildShell({ pick() {}, flipTheme() {} }), view: holdingView() };
  }
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    vi.setSystemTime(NOW);
  });
  it('older than 6 min → "Last scan" in red and "Not checked since" on the Holding cards', async () => {
    const at = NOW - SHARE_STALE_MS - 1000;
    const hhmm = new Date(at).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
    const { shell, view } = await panel(state({ lastScan: at, share: { role: 'viewer', none: false, clash: false } }));
    const scan = shell.root.querySelector('footer .last')!;
    expect(scan.textContent).toBe(`Last scan ${hhmm}`);
    expect(scan.classList.contains('clay')).toBe(true);
    expect(view.root.textContent).toContain(`Not checked since ${hhmm}`);
  });
  it('fresh → neither', async () => {
    const { shell, view } = await panel(state({ lastScan: NOW - SHARE_STALE_MS + 1000, share: { role: 'viewer', none: false, clash: false } }));
    expect(shell.root.querySelector('footer .last')!.classList.contains('clay')).toBe(false);
    expect(view.root.textContent).not.toContain('Not checked');
    expect(shell.root.querySelector<HTMLElement>('.notice')!.hidden).toBe(true);
  });
  it('nobody scans / two scan → a line under the tabs', async () => {
    const none = await panel(state({ share: { role: 'viewer', none: true, clash: false } }));
    expect(none.shell.root.querySelector('.notice')!.textContent).toBe('No computer is scanning. Turn on Send from this computer');
    const two = await panel(state({ share: { role: 'scanner', none: false, clash: true } }));
    expect(two.shell.root.querySelector('.notice')!.textContent).toBe('Two computers are scanning. Turn off Send from this computer on one');
  });
});

describe('Diagnostics', () => {
  it('scanner / viewer, age of the shared result, requests per 15 min by host, 429s today', async () => {
    const { net } = boot({ scanner: true, held: 2 });
    net.fail429 = new Set([2]);
    const bg = await import('../src/background/index');
    const wl = await import('../src/background/watchlist');
    await run(wl.scan());
    const d = (await bg.handleForTests({ type: 'diag:get' })) as import('../src/shared/diag').DiagInfo;
    expect(d.share?.role).toBe('scanner');
    expect(d.net).toMatchObject({ last15: { 'api.geckoterminal.com': 3, 'api.dexscreener.com': 1 }, today429: { 'api.geckoterminal.com': 1 } });
    const { diagText } = await import('../src/shared/diag');
    const text = diagText(d);
    expect(text).toMatch(/scan: scanner · shared result \d+ s old/);
    expect(text).toContain('requests in 15 min: api.dexscreener.com 1, api.geckoterminal.com 3 · 429 today: api.geckoterminal.com 1');
    vi.setSystemTime(Date.now() + 16 * 60_000);
    const later = (await bg.handleForTests({ type: 'diag:get' })) as import('../src/shared/diag').DiagInfo;
    expect(later.net?.last15).toEqual({});
  });
});

// v0.8.9 A: Chromium refills 36 sync writes an hour; a publish per cycle was ~30
describe('publishing', () => {
  it('nothing changing: a publish every 4 min, not every cycle, also after the worker restarts', async () => {
    const { env } = boot({ scanner: true, held: 1, watched: 1 });
    const at: number[] = [];
    chrome.storage.onChanged.addListener((c, area) => { if (area === 'sync' && c[SHARE_META]) at.push(Date.now()); });
    for (let i = 0; i < 9; i++) {
      vi.resetModules(); // a new worker each cycle
      const wl = await import('../src/background/watchlist');
      await run(wl.scan());
      await vi.advanceTimersByTimeAsync(120_000 - ((Date.now() - NOW) % 120_000));
    }
    expect(env.sync[SHARE_META]).toBeTruthy();
    expect(at.length).toBeGreaterThanOrEqual(4);
    expect(at.length).toBeLessThanOrEqual(5); // 18 min
  });
});
