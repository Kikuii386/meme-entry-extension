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

  it('v1 → v3: drops position size, repairs/de-duplicates items, caps logs, moves settings and the watchlist to sync', async () => {
    const { planMigration, SCHEMA_VERSION } = await import('../src/background/storage');
    const plan = planMigration(V1());
    expect(plan && 'set' in plan).toBe(true);
    const p = plan as Exclude<typeof plan, null | { error: string }>;
    expect(p.from).toBe(1);
    expect(SCHEMA_VERSION).toBe(3);
    expect(p.set.schemaVersion).toBe(SCHEMA_VERSION);
    expect(p.syncSet.settings).not.toHaveProperty('positionUsd');
    expect((p.syncSet.settings as { costPerLegPct: number }).costPerLegPct).toBe(2); // user values kept
    expect(p.set.settings).toBeUndefined();
    expect(p.remove).toEqual(expect.arrayContaining(['settings', 'watchlist']));
    const defs = Object.entries(p.syncSet).filter(([k]) => k.startsWith('w:'));
    expect(defs.map(([k]) => k)).toEqual(['w:solana:A', 'w:base:0xB']);
    expect(defs[1][1]).toMatchObject({ symbol: 'BBB' });
    expect(defs[0][1]).not.toHaveProperty('above'); // old price targets are dropped from stored items (v0.4.8)
    expect('tf' in (defs[1][1] as object)).toBe(false); // v0.3: always 15m
    expect('status' in (defs[0][1] as object)).toBe(false); // scan state stays local
    expect((p.set.watchState as Record<string, { safe: unknown; last: unknown }>)['base:0xB'].safe).toBeNull();
    expect((p.set.watchState as Record<string, { last: unknown }>)['solana:A'].last).toBe(0.5);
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
    const after = JSON.stringify([env.store, env.sync]);
    expect(await runMigrations()).toBeNull();
    expect(JSON.stringify([env.store, env.sync])).toBe(after);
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
    expect((p as { remove: string[] }).remove).toContain('lastBacktest');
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
    expect(txt).toContain('Dexie Entry 0.1.0 · schema 2');
    expect(txt).toContain('watchlist: 3 (solana 2, base 1)');
    expect(txt).toContain('[GeckoTerminal] HTTP 503 ×3');
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe('chrome.storage.sync (v0.3 spec §8)', () => {
  beforeEach(() => vi.resetModules());

  it('v2 → v3 on a real store: open trades move to sync without coming back as "Entered" alerts; a value already in sync wins', async () => {
    const env = installChromeMock();
    const t = { id: 'u1', chain: 'solana', pair: 'P1', symbol: 'X/SOL', entry: 1, entryT: 5, sold: [{ t: 6, px: 2 }], undo: null };
    Object.assign(env.store, { schemaVersion: 2, settings: { stopPct: 30 }, 'trade:u1': t, sendFromHere: true, errorLog: [] });
    env.sync.settings = { stopPct: 40 }; // another computer already migrated
    const { runMigrations } = await import('../src/background/storage');
    await runMigrations();
    expect(env.sync['trade:u1']).toMatchObject({ id: 'u1', entry: 1 });
    expect(env.store['trade:u1']).toBeUndefined();
    expect(env.sync.settings).toEqual({ stopPct: 40 });
    expect(env.store.settings).toBeUndefined();
    expect(env.store.sendFromHere).toBe(true); // never synced
    expect(Object.keys(env.store.alertSent as object).sort()).toEqual(['P1|u1|entered', 'P1|u1|sold1|6']);
  });

  it('syncSet writes only keys whose value changed', async () => {
    const env = installChromeMock();
    const { syncSet } = await import('../src/background/storage');
    await syncSet({ a: 1, b: { x: 1 } });
    await syncSet({ a: 1, b: { x: 1 } });
    expect(env.syncWrites).toBe(1);
    await syncSet({ a: 1, b: { x: 2 } });
    expect(env.syncWrites).toBe(2);
  });

  it('a full or too-busy sync becomes a clear error in the local log', async () => {
    const env = installChromeMock();
    env.failSync = () => new Error('MAX_WRITE_OPERATIONS_PER_MINUTE quota exceeded');
    const { syncSet, SyncFullError } = await import('../src/background/storage');
    await expect(syncSet({ a: 1 })).rejects.toBeInstanceOf(SyncFullError);
    await new Promise((r) => setTimeout(r, 0));
    expect((env.store.errorLog as ErrorEntry[])[0].message).toContain('ซิงค์');
  });

  it('50 watched coins fit: one key per coin, each well under 8 KB, all well under 100 KB', async () => {
    const { splitItem, normalizeItem } = await import('../src/shared/watch');
    const keys = Array.from({ length: 50 }, (_, i) => {
      const w = normalizeItem({ chain: 'solana', pair: `PAIR${i}xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx`, token: 'T'.repeat(44), symbol: 'SYMBOLNAME', created: Date.now(), addedAt: i, status: 'x'.repeat(200) })!;
      return JSON.stringify(splitItem(w).def).length;
    });
    expect(Math.max(...keys)).toBeLessThan(400);
    expect(keys.reduce((a, b) => a + b, 0)).toBeLessThan(25_000);
  });
});

describe('recently closed buffer (v0.3 spec §8)', () => {
  beforeEach(() => vi.resetModules());

  it('Closed puts a short copy in sync; at most 50 (the oldest drop out); another computer merges it into its history by id', async () => {
    const env = installChromeMock();
    const tr = await import('../src/background/trades');
    for (let k = 0; k < 52; k++) {
      const { trade } = await tr.applyTrade({ kind: 'enter', ref: { chain: 'solana', pair: `P${k}` }, symbol: 'X/SOL', entry: 1 }, 1000 + k);
      await tr.applyTrade({ kind: 'close', id: trade!.id, px: 1.1 }, 2000 + k);
    }
    const rc = Object.keys(env.sync).filter((k) => k.startsWith('rc:'));
    expect(rc).toHaveLength(50);
    for (const k of rc) expect(JSON.stringify(env.sync[k]).length).toBeLessThan(8192);
    expect(await tr.closedTrades()).toHaveLength(52); // the full history stays local
    // a second computer: empty local history, same sync
    env.store.tradeHistory = [];
    expect(await tr.mergeRecentIntoHistory()).toBe(50);
    expect(await tr.mergeRecentIntoHistory()).toBe(0); // by tradeId, no duplicates
    const h = await tr.closedTrades();
    expect(h[0].closedT).toBe(2002); // the two oldest dropped out of the buffer
  });
});

