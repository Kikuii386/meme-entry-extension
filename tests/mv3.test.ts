// MV3 service-worker rules: no important state only in memory, handlers can run twice safely,
// a restarted worker recovers what a killed one left behind.
import type { BulkProgress, WlMeta } from '../src/shared/watch';
import { installChromeMock } from './chromeMock';
import { fixture, pullbackSeries } from './helpers';

const PUMP_PAIR = 'HAUVBmNthCFmG9SRXMvZ1GAXNpU955hkPdSAsC2cx4C8';
const BONK = 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263';

function mockApis() {
  const dex = fixture('dex-tokens-pumpswap.json');
  const bonk = fixture('dex-tokens-bonk.json');
  globalThis.fetch = vi.fn(async (u: string) => {
    const res = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s });
    if (u.includes('api.dexscreener.com')) return res(u.includes(BONK) || u.includes(bonk.pairs[3].pairAddress) ? bonk : dex);
    if (u.includes('rugcheck')) return res(fixture(u.includes(BONK) ? 'rug-bonk.json' : 'rug-pumpswap.json'));
    if (u.includes('geckoterminal')) {
      const cs = pullbackSeries();
      return res({ data: { attributes: { ohlcv_list: cs.reverse().map((x) => [x.t, x.o, x.h, x.l, x.c, x.v]) } } });
    }
    return res({}, 404);
  }) as unknown as typeof fetch;
}

const meta = (store: Record<string, unknown>) => store.watchlistMeta as WlMeta;
async function until(cond: () => boolean, ms = 3000) {
  const t0 = Date.now();
  while (!cond()) {
    if (Date.now() - t0 > ms) throw new Error('timeout waiting for condition');
    await new Promise((r) => setTimeout(r, 10));
  }
}

describe('MV3: recovery after a killed worker', () => {
  beforeEach(() => vi.resetModules());

  it('start-up migrates storage and clears a stale "scanning" flag', async () => {
    const env = installChromeMock();
    mockApis();
    env.store.settings = { positionUsd: 50 };
    env.store.watchlistMeta = { chartPtr: 0, lastScan: null, scanning: true, scanStatus: 'เช็คกราฟ X…', bulk: null };
    const bg = await import('../src/background/index');
    await bg.whenReady();
    expect(env.store.schemaVersion).toBe(2);
    expect(env.store.settings).not.toHaveProperty('positionUsd');
    expect(meta(env.store).scanning).toBe(false);
  });

  it('a bulk add interrupted half-way resumes from storage, without duplicates', async () => {
    const env = installChromeMock();
    mockApis();
    const inputs = [
      { type: 'pair', chain: 'solana', addr: PUMP_PAIR },
      { type: 'token', addr: BONK },
      { type: 'pair', chain: 'solana', addr: PUMP_PAIR.toLowerCase() }, // the same pool again
    ];
    // the killed worker had already added the first coin but not yet removed it from `pending`
    const wl0 = await import('../src/background/watchlist');
    await wl0.addRef({ chain: 'solana', pair: PUMP_PAIR });
    const bulk: BulkProgress = { running: true, done: 0, total: 3, added: 0, skipped: 0, failed: [], current: 'HAUVBm…', pending: inputs as BulkProgress['pending'] };
    env.store.watchlistMeta = { chartPtr: 0, lastScan: null, scanning: false, scanStatus: '', bulk };
    vi.resetModules();
    const wl = await import('../src/background/watchlist'); // "new worker"
    await wl.recoverAfterRestart();
    await until(() => meta(env.store).bulk?.pending.length === 0 && !meta(env.store).bulk?.running);
    const list = await wl.getList();
    expect(list.map((w) => w.symbol).sort()).toEqual(['Bonk', 'JOB']);
    expect(meta(env.store).bulk).toMatchObject({ done: 3, added: 1, skipped: 2 });
  });

  it('processBulk / scan called twice at once run only once', async () => {
    const env = installChromeMock();
    mockApis();
    const wl = await import('../src/background/watchlist');
    await wl.bulkAdd(`https://dexscreener.com/solana/${PUMP_PAIR}`);
    void wl.processBulk();
    void wl.processBulk();
    await until(() => meta(env.store).bulk?.pending.length === 0 && !meta(env.store).bulk?.running);
    expect(await wl.getList()).toHaveLength(1);
    expect(meta(env.store).bulk).toMatchObject({ done: 1, added: 1 });
    await expect(wl.bulkAdd('nothing useful')).rejects.toThrow('ไม่พบ CA');
  });
});

describe('MV3: idempotent notifications', () => {
  beforeEach(() => vi.resetModules());

  it('the same alert key → the same notification id (a repeat replaces, never duplicates)', async () => {
    const env = installChromeMock();
    const wl = await import('../src/background/watchlist');
    const ref = { chain: 'solana', pair: 'P|Q' };
    expect(wl.notificationId(ref, 'Pullback@123')).toBe(wl.notificationId(ref, 'Pullback@123'));
    expect(wl.notificationId(ref, 'Pullback@123').split('|')).toHaveLength(4); // separators in values are escaped
    await wl.notify('t', 'b', ref, 'Pullback@123');
    await wl.notify('t', 'b', ref, 'Pullback@123');
    expect(env.notifications).toHaveLength(1);
  });
});
