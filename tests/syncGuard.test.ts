// @vitest-environment happy-dom
// v0.8.9 C (owner, 30 Dec): pressing Remove on one computer deleted the synced data on all of them — Holding, the
// Telegram token and the backup key were gone everywhere. Every computer keeps a local copy of the synced keys; a wipe
// freezes it, the scanner goes on from it and writes it back.
import type { PopupState } from '../src/shared/messages';
import { installChromeMock, type ChromeEnv } from './chromeMock';
import { cleanPair, gtBody } from './world';
import type { Candle } from '../src/core/types';

const BAR = 900_000;
const MIN = 60_000;
const T0 = Date.UTC(2026, 11, 30, 6, 0);
const TOKEN = '123456:' + 'A'.repeat(35);
const addr = (i: number) => `PoOL${String(i).padStart(3, '0')}aBcDeFgHiJkLmNoPqRsTuVwXyZaBcDeFgHiJ`;
const trade = (i: number) => ({ id: `u${i}`, chain: 'solana', pair: addr(i), symbol: `H${i}/SOL`, entry: 1, entryT: T0 - 2 * 3600_000, sold: [], undo: null, token: `T${i}`, supply: 1e9 });
const WATCH = `w:solana:${addr(9)}`;
const SHARED = ['trade:u0', 'trade:u1', WATCH, 'settings', 'telegram', 'arrowToggles', 'backup'];

let env: ChromeEnv;
let tg: string[];
let price: number;
/** close of the bar opening at `t` (unix s) */
let close: (t: number) => number;
const flat = (t: number) => (t / 900) % 2 ? 1.0005 : 0.9995;
type Bg = typeof import('../src/background/index');
let bg: Bg;

function serve() {
  globalThis.fetch = vi.fn(async (u: string, init?: { body?: string }) => {
    const res = (b: unknown) => new Response(JSON.stringify(b), { status: 200 });
    if (u.includes('api.telegram.org')) {
      tg.push(String((JSON.parse(init!.body!) as { text: string }).text).replace(/<[^>]+>/g, '').split('\n')[0]);
      return res({ ok: true, result: { message_id: tg.length } });
    }
    if (u.includes('api.dexscreener.com')) {
      const m = /\/pairs\/[^/]+\/(.+)$/.exec(u);
      return res({ pairs: m ? decodeURIComponent(m[1]).split(',').map((a) => ({ ...cleanPair(), pairAddress: a, priceUsd: String(price) })) : [] });
    }
    if (u.includes('script.google')) return res({ ok: true });
    const forming = Math.floor(Date.now() / BAR) * 900;
    const limit = Number(new URL(u).searchParams.get('limit'));
    const cs: Candle[] = Array.from({ length: 1000 }, (_, i) => {
      const t = forming - (999 - i) * 900;
      const c = t === forming ? price : close(t), o = close(t - 900);
      return { t, o, h: Math.max(o, c), l: Math.min(o, c), c, v: 50 };
    });
    return res(gtBody(cs.slice(-limit)));
  }) as unknown as typeof fetch;
}
async function worker() {
  vi.resetModules();
  bg = await import('../src/background/index');
  await bg.whenReady();
  await vi.advanceTimersByTimeAsync(2_000);
}
/** the machine runs until `t`: Chrome fires the alarms (one-shot at their time, periodic ones every period) */
async function runTo(t: number) {
  while (Date.now() < t) {
    await vi.advanceTimersByTimeAsync(Math.min(5_000, t - Date.now()));
    for (const a of [...env.alarms.values()] as { name: string; when?: number; periodInMinutes?: number }[]) {
      if (a.when != null) {
        if (Date.now() >= a.when) { env.alarms.delete(a.name); bg.alarmForTests(a.name); }
      } else if (Math.floor(Date.now() / (a.periodInMinutes! * MIN)) !== Math.floor((Date.now() - 5_000) / (a.periodInMinutes! * MIN))) bg.alarmForTests(a.name);
    }
  }
}
const wait = (ms: number) => runTo(Date.now() + ms);
const state = async () => (await bg.handleForTests({ type: 'pop:state' })) as PopupState;
const synced = () => Object.fromEntries(Object.entries(env.sync).filter(([k]) => SHARED.includes(k)));
const wipe = (keys: string[]) => chrome.storage.sync.remove(keys);

function fill(scanner: boolean) {
  env.store.schemaVersion = 3;
  env.store.sendFromHere = scanner;
  Object.assign(env.sync, {
    'trade:u0': trade(0), 'trade:u1': trade(1), [WATCH]: { id: WATCH.slice(2), chain: 'solana', pair: addr(9), token: 'T9', symbol: 'W', name: 'W/SOL', created: T0 - 30 * 86400_000, setup: true, addedAt: 1 },
    settings: { displayUnit: 'mcap', stopPct: 50 }, telegram: { token: TOKEN, chatId: '-1001', threadId: null }, arrowToggles: { entry: true }, backup: { url: '', key: 'K'.repeat(40) },
  });
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
  vi.setSystemTime(T0 - 10 * MIN);
  env = installChromeMock();
  tg = [];
  price = 1;
  close = flat;
  serve();
});
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); });

describe('a wipe by sync', () => {
  it('in two batches: all trades, the watchlist and the token come back; one Telegram line, no Entered / Closed', async () => {
    fill(true);
    await worker();
    await wait(10_000);
    const before = synced();
    tg.length = 0;
    await wipe(['trade:u0', 'trade:u1', WATCH]);
    await wait(10_000);
    await wipe(['settings', 'telegram', 'arrowToggles', 'backup']);
    await wait(20_000);
    expect(env.sync['trade:u0']).toBeUndefined(); // not before 30 s after the last deletion
    await wait(40_000);
    expect(synced()).toEqual(before);
    expect(tg.filter((x) => !x.startsWith('🟥'))).toEqual(['Synced data was deleted and put back: 2 trades']);
    await wait(3 * MIN);
    expect(tg.filter((x) => x.includes('Synced data'))).toHaveLength(1);
    expect((await state()).wiped).toBeNull();
  });

  it('a stop that closes during the wipe is still sent (the scanner keeps the held trades)', async () => {
    fill(true);
    await worker();
    await wait(10_000);
    env.failSync = () => new Error('MAX_WRITE_OPERATIONS_PER_HOUR quota exceeded'); // it cannot be put back yet
    await wipe(SHARED);
    price = 0.4;
    close = (t) => (t * 1000 + BAR >= T0 ? 0.4 : flat(t));
    tg.length = 0;
    await runTo(T0 + 5 * MIN);
    expect(env.sync['trade:u0']).toBeUndefined();
    expect(tg.filter((x) => x.startsWith('🟥') && x.includes('Stop hit'))).toHaveLength(2);
    expect(env.alarms.has('wl-scan')).toBe(true);
    env.failSync = null;
    await wait(3 * MIN);
    expect(env.sync['trade:u1']).toBeDefined();
  });

  it('wiped while this computer was off: the next start sees it, keeps the scan alarm and puts it back', async () => {
    fill(true);
    await worker();
    await wait(10_000);
    const before = synced();
    for (const k of SHARED) delete env.sync[k]; // no event: nothing was running
    env.alarms.clear();
    await worker();
    expect(env.alarms.has('wl-scan')).toBe(true);
    await wait(2 * MIN);
    expect(synced()).toEqual(before);
  });

  it('the token stays out of logs and Diagnostics', async () => {
    fill(true);
    await worker();
    await wait(10_000);
    await wipe(SHARED);
    await wait(2 * MIN);
    const d = JSON.stringify(await bg.handleForTests({ type: 'diag:get' }));
    expect(d).not.toContain('A'.repeat(20));
    expect(JSON.stringify(env.store.errorLog ?? [])).not.toContain('A'.repeat(20));
  });

  it('a viewer says so and writes nothing by itself; "Put back" writes its copy', async () => {
    fill(false);
    await worker();
    await wait(10_000);
    const before = synced();
    await wipe(SHARED);
    await wait(10 * MIN);
    expect(env.sync['trade:u0']).toBeUndefined();
    const s = await state();
    expect(s.wiped).toEqual({ at: expect.any(Number) });
    expect(s.holdings.map((h) => h.trade.id)).toEqual(['u0', 'u1']);
    await bg.handleForTests({ type: 'wipe:putBack' });
    await wait(10_000);
    expect(synced()).toEqual(before);
    expect((await state()).wiped).toBeNull();
    expect(tg).toEqual([]);
  });
});

describe('not a wipe', () => {
  it('closing and undoing a trade normally: it leaves the copy after 60 s, nothing is put back', async () => {
    fill(true);
    await worker();
    await wait(10_000);
    await bg.handleForTests({ type: 'trade:act', action: { kind: 'close', id: 'u0', px: 1.1, rewatch: false } });
    await bg.handleForTests({ type: 'trade:act', action: { kind: 'undo', id: 'u1' } }).catch(() => undefined);
    await wait(3 * MIN);
    expect(env.sync['trade:u0']).toBeUndefined();
    expect((await state()).wiped).toBeNull();
    expect(Object.keys((env.store.mirror as { data: object }).data)).not.toContain('trade:u0');
    expect(tg.filter((x) => x.includes('Synced data'))).toEqual([]);
  });

  it('a new install writes nothing', async () => {
    env.store.schemaVersion = undefined;
    await worker();
    await wait(3 * MIN);
    expect(Object.keys(env.sync).filter((k) => k !== 'costDefault05')).toEqual([]);
  });
});

describe('side panel', () => {
  it('a viewer: the red line, and "Put back" after 5 min', async () => {
    const { S } = await import('../src/sidepanel/store');
    const { buildShell } = await import('../src/sidepanel/shell');
    const shell = buildShell({ pick: () => undefined, flipTheme: () => undefined });
    const show = (at: number) => {
      S.state = { holdings: [], list: [], lastScan: null, share: { role: 'viewer', none: false, clash: false }, wiped: { at } };
      shell.update();
    };
    const line = () => [...shell.root.querySelectorAll<HTMLElement>('.notice')].filter((p) => !p.hidden).map((p) => p.textContent);
    const put = () => shell.root.querySelector<HTMLButtonElement>('button.put-back')!;
    show(Date.now() - MIN);
    expect(line().join(' ')).toContain('Synced data was deleted. Restoring');
    expect(put().hidden).toBe(true);
    show(Date.now() - 5 * MIN);
    expect(put().hidden).toBe(false);
  });
});
