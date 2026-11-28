import { appendError } from '../src/background/errlog';
import type { ErrorEntry } from '../src/shared/diag';
import { diagText } from '../src/shared/diag';
import { installChromeMock, quotaError } from './chromeMock';

/** what an install from before the stability milestone has in storage */
const V1 = () => ({
  settings: { positionUsd: 50, costPerLegPct: 2, tf: 'auto', scanIntervalMin: 2, latencyBars: 0, strategy: { stage1R: 2 } },
  watchlist: [
    { id: 'solana:A', chain: 'solana', pair: 'A', token: 'TA', symbol: 'AAA', tf: 'auto', above: 1, below: null, setup: true, last: 0.5, ch24: 3, safe: 'pass', safeNote: '', status: '', hot: false, lastSetup: null, checked: null, addedAt: 1, created: 1 },
    { id: 'solana:A', chain: 'solana', pair: 'A', token: 'TA', symbol: 'dup' },
    { chain: 'solana' }, // no pair → unusable
    'garbage',
    { chain: 'base', pair: '0xB', symbol: 'BBB', above: 'NaN', tf: '3m', safe: 'maybe' },
  ],
  watchlistMeta: { chartPtr: 3, lastScan: 5, scanning: true, scanStatus: 'x', bulk: { running: true, done: 1, total: 3, added: 1, skipped: 0, failed: [], current: 'x' } },
  lastBacktest: { at: 1, symbol: 'X', positionUsd: 50, liquidityUsd: 1000, report: { results: [] } },
  alertLog: Array.from({ length: 150 }, (_, i) => ({ at: i, title: 't', body: 'b' })),
});

describe('schema version + migration', () => {
  beforeEach(() => vi.resetModules());

  it('v1 → v2: drops position size, repairs/de-duplicates items, caps logs, stamps the version', async () => {
    const { planMigration, SCHEMA_VERSION } = await import('../src/background/storage');
    const plan = planMigration(V1());
    expect(plan && 'set' in plan).toBe(true);
    const p = plan as Exclude<typeof plan, null | { error: string }>;
    expect(p.from).toBe(1);
    expect(p.set.schemaVersion).toBe(SCHEMA_VERSION);
    expect(p.set.settings).not.toHaveProperty('positionUsd');
    expect((p.set.settings as { costPerLegPct: number }).costPerLegPct).toBe(2); // user values kept
    const list = p.set.watchlist as { id: string; above: number | null; tf: string; safe: string | null }[];
    expect(list.map((w) => w.id)).toEqual(['solana:A', 'base:0xB']);
    expect(list[1]).toMatchObject({ above: null, safe: null });
    expect('tf' in list[1]).toBe(false); // v0.3: always 15m
    expect(p.set.lastBacktest).not.toHaveProperty('positionUsd');
    expect(p.set.lastBacktest).not.toHaveProperty('liquidityUsd');
    expect(p.set.alertLog).toHaveLength(100);
    expect(p.set.errorLog).toEqual([]);
    expect((p.set.watchlistMeta as { bulk: { pending: unknown[] } }).bulk.pending).toEqual([]);
  });

  it('is idempotent: running twice changes nothing the second time', async () => {
    const env = installChromeMock();
    Object.assign(env.store, V1());
    const { runMigrations } = await import('../src/background/storage');
    expect(await runMigrations()).not.toBeNull();
    await new Promise((r) => setTimeout(r, 0)); // let the "upgraded" note reach the error log
    const after = JSON.stringify(env.store);
    expect(await runMigrations()).toBeNull();
    expect(JSON.stringify(env.store)).toBe(after);
  });

  it('fresh install: only stamps the version', async () => {
    const { planMigration, SCHEMA_VERSION } = await import('../src/background/storage');
    expect(planMigration({})).toMatchObject({ from: SCHEMA_VERSION, set: { schemaVersion: SCHEMA_VERSION }, remove: [] });
  });

  it('data from a newer version is left untouched and reported', async () => {
    const env = installChromeMock();
    env.store.schemaVersion = 99;
    env.store.watchlist = 'from the future';
    const { runMigrations } = await import('../src/background/storage');
    await runMigrations();
    expect(env.store.watchlist).toBe('from the future');
    await new Promise((r) => setTimeout(r, 0));
    expect((env.store.errorLog as ErrorEntry[])[0].message).toContain('เวอร์ชันใหม่กว่า');
  });

  it('drops a corrupted saved backtest', async () => {
    const { planMigration } = await import('../src/background/storage');
    const p = planMigration({ lastBacktest: 'oops', settings: {} });
    expect(p).toMatchObject({ remove: ['lastBacktest'] });
  });
});

describe('storage full (quota)', () => {
  beforeEach(() => vi.resetModules());

  it('prunes logs and the saved backtest, then retries once', async () => {
    const env = installChromeMock();
    env.store.alertLog = Array.from({ length: 100 }, () => ({ at: 1, title: 't', body: 'b' }));
    env.store.lastBacktest = { report: {} };
    let fails = 1;
    env.failSet = () => (fails-- > 0 ? quotaError() : null);
    const { safeSet } = await import('../src/background/storage');
    await safeSet({ watchlist: [] });
    expect(env.store.watchlist).toEqual([]);
    expect(env.store.alertLog).toHaveLength(20);
    expect(env.store.lastBacktest).toBeUndefined();
  });

  it('still full → a clear Thai error, recorded in the local log', async () => {
    const env = installChromeMock();
    env.failSet = (o) => ('watchlist' in o ? quotaError() : null);
    const { safeSet, StorageFullError } = await import('../src/background/storage');
    await expect(safeSet({ watchlist: [1] })).rejects.toBeInstanceOf(StorageFullError);
    await new Promise((r) => setTimeout(r, 0));
    expect((env.store.errorLog as ErrorEntry[])[0].message).toContain('พื้นที่เก็บข้อมูล');
  });

  it('other storage errors are not swallowed', async () => {
    const env = installChromeMock();
    env.failSet = () => new Error('IO error');
    const { safeSet } = await import('../src/background/storage');
    await expect(safeSet({ a: 1 })).rejects.toThrow('IO error');
  });
});

describe('local error log', () => {
  it('keeps the newest 100 and merges repeats', () => {
    let log: ErrorEntry[] = [];
    for (let i = 0; i < 130; i++) log = appendError(log, 's', `e${i}`, undefined, i);
    expect(log).toHaveLength(100);
    expect(log[0].message).toBe('e129');
    log = appendError(log, 's', 'e129', undefined, 200);
    expect(log).toHaveLength(100);
    expect(log[0]).toMatchObject({ count: 2, at: 129, last: 200 });
    log = appendError(log, 's', 'e129', undefined, 200 + 11 * 60_000); // outside the merge window
    expect(log[0].count).toBe(1);
  });

  it('logError never throws, even without chrome.* or with broken storage', async () => {
    vi.resetModules();
    const g = globalThis as { chrome?: unknown };
    const saved = g.chrome;
    delete g.chrome;
    const { logError } = await import('../src/background/errlog');
    await expect(logError('x', new Error('boom'))).resolves.toBeUndefined();
    const env = installChromeMock();
    env.failSet = () => new Error('broken');
    await expect(logError('x', 'still fine')).resolves.toBeUndefined();
    g.chrome = saved;
  });

  it('diagnostics text has counts, not the watchlist contents, and no network call is involved', () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const txt = diagText({
      version: '0.1.0', schemaVersion: 2, userAgent: 'UA', settings: { tf: 'auto' },
      watchlist: { count: 3, byChain: { solana: 2, base: 1 }, unsafe: 1 }, meta: {}, queues: { gt: { pending: 1, waitMs: 0 } }, cacheEntries: 4,
      errors: [{ at: 0, last: 0, source: 'GeckoTerminal', message: 'HTTP 503', count: 3 }],
    }, 0);
    expect(txt).toContain('Meme Entry 0.1.0 · schema 2');
    expect(txt).toContain('watchlist: 3 (solana 2, base 1)');
    expect(txt).toContain('[GeckoTerminal] HTTP 503 ×3');
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
