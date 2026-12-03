// Backup to the owner's Google Sheet (v0.4.2): URL check, payload without secrets, hash skip, one writer,
// strict restore that changes nothing on bad data, merge without duplicates, the floor after a restore.
import {
  applyRestore, backupView, currentBackup, previewRestore, runBackup, saveBackupConfig, touchesBackup,
} from '../src/background/backup';
import { openTrades } from '../src/background/trades';
import { exitStatus, floorPrice } from '../src/core/exits';
import { normalizeSettings } from '../src/core/settings';
import {
  backupHash, backupSummary, buildTables, maskKey, maskUrl, parseBackup, parseBackupUrl, planRestore, requestBody, scrubBackup,
} from '../src/shared/backup';
import { toHeld, type ClosedTrade, type UserTrade } from '../src/shared/trades';
import { backupLine } from '../src/sidepanel/model';
import { installChromeMock, type ChromeEnv } from './chromeMock';

const URL_OK = 'https://script.google.com/macros/s/AKfycbx1234567890abcdefXYZ_-q/exec';
const KEY = 'sheet-secret-key-9f3a';
const TOKEN = '123456789:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw';
const T0 = Date.UTC(2026, 10, 30, 7, 20); // 30 Nov 14:20 Bangkok

const trade = (id: string, pair: string, over: Partial<UserTrade> = {}): UserTrade => ({
  id, chain: 'solana', pair, symbol: `${id.toUpperCase()}/SOL`, entry: 1, entryT: T0, sold: [], undo: null, supply: 1e9, ...over,
});
const closed = (id: string): ClosedTrade => ({
  id, chain: 'base', pair: `0x${id}`, symbol: 'OLD/WETH', entry: 0.002, entryT: T0 - 86400_000, sold: [{ t: T0 - 80000_000, px: 0.003 }], closedT: T0 - 3600_000, closePx: 0.0025, result: 0.31,
});
const watchDef = (pair: string, addedAt = T0) => ({
  id: `solana:${pair}`, chain: 'solana', pair, token: 't', symbol: pair, name: `${pair}/SOL`, created: 1, setup: true, addedAt,
});

let env: ChromeEnv;
let calls: { url: string; init?: RequestInit }[];
let answer: (url: string, init?: RequestInit) => unknown;
const realFetch = globalThis.fetch;

beforeEach(() => {
  env = installChromeMock();
  calls = [];
  answer = () => ({ ok: true });
  globalThis.fetch = vi.fn(async (u: string | URL | Request, init?: RequestInit) => {
    const url = String(u);
    calls.push({ url, init });
    return new Response(JSON.stringify(answer(url, init)), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
});
afterEach(() => {
  globalThis.fetch = realFetch;
});

/** the owner's setup: backup set, Telegram with a token, this computer sends, one trade, one watched coin */
async function setup(sender = true, wroteBefore = false): Promise<void> {
  if (wroteBefore) env.store.backupStatus = { lastOkAt: T0 - 86400_000, lastHash: 'old' };
  env.sync.backup = { url: URL_OK, key: KEY };
  env.sync.telegram = { token: TOKEN, chatId: '-1003186953408', threadId: 4 };
  env.sync.settings = normalizeSettings({ stopPct: 40 });
  env.sync['trade:a'] = trade('a', 'PA', { sold: [{ t: T0 + 3600_000, px: 1.6 }, { t: T0 + 7200_000, px: 2 }] });
  env.sync['w:solana:PW'] = watchDef('PW');
  env.store.sendFromHere = sender;
}

describe('backup URL and secrets', () => {
  it('accepts only https://script.google.com/macros/s/<id>/exec', () => {
    expect(parseBackupUrl(` ${URL_OK} `)).toBe(URL_OK);
    for (const bad of [
      'http://script.google.com/macros/s/AKfycbx1234567890/exec',
      'https://script.google.com/macros/s/AKfycbx1234567890/dev',
      'https://script.google.com.evil.io/macros/s/AKfycbx1234567890/exec',
      'https://script.googleusercontent.com/macros/echo?user_content_key=x',
      'https://docs.google.com/spreadsheets/d/abc/edit',
      `${URL_OK}?key=x`,
      'https://script.google.com/macros/s/short/exec',
      '',
    ]) expect(parseBackupUrl(bad)).toBeNull();
  });
  it('the panel sees the URL and key masked; errors are scrubbed of both', () => {
    expect(maskUrl(URL_OK)).toBe('script.google.com/…/exec ••••_-q/'.replace('_-q/', URL_OK.slice(-9, -5)));
    expect(maskUrl(URL_OK)).not.toContain('AKfycb');
    expect(maskKey(KEY)).toBe('••••••••9f3a');
    const s = scrubBackup(`failed ${URL_OK}?key=${KEY} (${KEY})`, { url: URL_OK, key: KEY });
    expect(s).not.toContain(KEY);
    expect(s).not.toContain('AKfycb');
  });
  it('a bad URL is refused when saved; the key and URL go to storage.sync', async () => {
    await expect(saveBackupConfig({ url: 'https://example.com/exec' })).rejects.toThrow(/script\.google\.com/);
    expect(env.sync.backup).toBeUndefined();
    await saveBackupConfig({ url: URL_OK, key: ` ${KEY} ` });
    expect(env.sync.backup).toEqual({ url: URL_OK, key: KEY });
    const v = await backupView();
    expect(JSON.stringify(v)).not.toContain(KEY);
    expect(JSON.stringify(v)).not.toContain('AKfycb');
    expect(v.set).toBe(true);
  });
});

describe('backup payload', () => {
  it('has no bot token and no sendFromHere; telegram is only chat id and topic', async () => {
    await setup();
    const b = await currentBackup(T0);
    const body = JSON.stringify(requestBody(KEY, b));
    expect(body).not.toContain(TOKEN);
    expect(body).not.toContain('AAHdqTcv');
    expect(body).not.toMatch(/sendFromHere/);
    expect(b.telegram).toEqual({ chatId: '-1003186953408', threadId: 4 });
    expect(b).toMatchObject({ schema: 1, savedAt: T0, appVersion: '0.0.0-test' });
    expect(b.trades[0].sold).toEqual([{ t: T0 + 3600_000, px: 1.6 }, { t: T0 + 7200_000, px: 2 }]);
    expect(b.trades[0].supply).toBe(1e9);
    expect(b.watchlist).toEqual([watchDef('PW')]);
    expect(b.settings.stopPct).toBe(40);
  });
  it('tables: header first, Bangkok time, floor from the first sale', async () => {
    await setup();
    const b = await currentBackup(T0);
    const t = buildTables({ ...b, closed: [closed('c1')] });
    expect(t.Holding[0]).toEqual(['Pair', 'Chain', 'Link', 'Entry', 'Entry MC', 'Entered', 'Sold', 'First sale', 'Floor', 'Sales']);
    expect(t.Holding[1]).toEqual([
      'A/SOL', 'Solana', 'https://dexscreener.com/solana/PA', '1.00', '$1B', '2026-11-30 14:20', '2/10', '1.60', '1.30',
      '2026-11-30 15:20 @ 1.60; 2026-11-30 16:20 @ 2.00',
    ]);
    expect(t.Closed).toEqual([['Pair', 'Chain', 'Link', 'Entry', 'Closed', 'Result %'], ['OLD/WETH', 'Base', 'https://dexscreener.com/base/0xc1', '0.00200', '2026-11-30 13:20', '+31.0%']]);
    expect(t.Watching).toEqual([['Pair', 'Chain', 'Link', 'Added'], ['PW/SOL', 'Solana', 'https://dexscreener.com/solana/PW', '2026-11-30 14:20']]);
  });
  it('the hash ignores the time stamp and changes with the data', async () => {
    await setup();
    const a = await currentBackup(T0);
    expect(backupHash(await currentBackup(T0 + 999_000))).toBe(backupHash(a));
    env.sync['trade:a'] = trade('a', 'PA');
    expect(backupHash(await currentBackup(T0))).not.toBe(backupHash(a));
  });
});

describe('backup writer', () => {
  it('POSTs { key, backup, tables } as text/plain', async () => {
    await setup(true, true);
    expect(await runBackup(false, T0)).toEqual({ outcome: 'written' });
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe(URL_OK);
    expect(calls[0].init?.method).toBe('POST');
    expect((calls[0].init?.headers as Record<string, string>)['content-type']).toMatch(/^text\/plain/);
    const sent = JSON.parse(String(calls[0].init?.body));
    expect(Object.keys(sent)).toEqual(['key', 'backup', 'tables']);
    expect(sent.key).toBe(KEY);
    expect(env.store.backupStatus).toMatchObject({ lastOkAt: T0 });
  });
  it('an automatic write is skipped when the hash equals the last good one; a change writes again', async () => {
    await setup(true, true);
    await runBackup(false, T0);
    expect(await runBackup(false, T0 + 60_000)).toEqual({ outcome: 'skipped' });
    expect(calls).toHaveLength(1);
    env.sync['w:solana:PX'] = watchDef('PX');
    expect(await runBackup(false, T0 + 120_000)).toEqual({ outcome: 'written' });
    expect(calls).toHaveLength(2);
    // Back up now always writes
    expect(await runBackup(true, T0 + 180_000)).toEqual({ outcome: 'written' });
    expect(calls).toHaveLength(3);
  });
  it('only the computer with Send from this computer on writes automatically; Back up now works anywhere', async () => {
    await setup(false);
    expect(await runBackup(false, T0)).toEqual({ outcome: 'not-sender' });
    expect(calls).toHaveLength(0);
    expect(await runBackup(true, T0)).toEqual({ outcome: 'written' });
    expect(calls).toHaveLength(1);
  });
  it('not set: automatic does nothing, Back up now asks for the setup', async () => {
    env.store.sendFromHere = true;
    expect(await runBackup(false)).toEqual({ outcome: 'not-set' });
    await expect(runBackup(true)).rejects.toThrow(/URL and key/);
    expect(calls).toHaveLength(0);
  });
  it('{ ok: false, error } keeps the data, stores the error (no key, no URL) and retries on the next change', async () => {
    await setup(true, true);
    answer = () => ({ ok: false, error: `Wrong key ${KEY}` });
    await expect(runBackup(false, T0)).rejects.toThrow(/Sheet: Wrong key/);
    const st = env.store.backupStatus as { lastError: string; lastHash: string | null; lastOkAt: number | null };
    expect(st.lastOkAt).toBe(T0 - 86400_000); // unchanged
    expect(st.lastHash).toBe('old');
    expect(st.lastError).not.toContain(KEY);
    expect(JSON.stringify(env.store.errorLog)).not.toContain(KEY);
    expect(env.sync['trade:a']).toBeTruthy();
    const line = backupLine(await backupView(T0 + 1000), T0 + 1000);
    expect(line.tone).toBe('clay');
    answer = () => ({ ok: true });
    expect(await runBackup(false, T0 + 60_000)).toEqual({ outcome: 'written' }); // same data, but never accepted → written
  });
  it('status line: Press Restore or Back up now first · Last backup HH:MM · ochre when older than 7 days or changed since', async () => {
    await setup();
    expect(backupLine(await backupView(T0), T0)).toEqual({ text: 'Press Restore or Back up now first', tone: 'ochre' });
    await runBackup(true, T0);
    expect(backupLine(await backupView(T0 + 60_000), T0 + 60_000)).toMatchObject({ text: expect.stringMatching(/^Last backup \d\d:\d\d$/), tone: 'muted' });
    expect(backupLine(await backupView(T0 + 8 * 86400_000), T0 + 8 * 86400_000).tone).toBe('ochre');
    env.sync['w:solana:PX'] = watchDef('PX');
    expect(backupLine(await backupView(T0 + 60_000), T0 + 60_000).tone).toBe('ochre');
  });
  it('which changes start the 30-second timer: trades, closed, Watching, settings, switches, chat id / topic — not the token', () => {
    expect(touchesBackup({ 'trade:x': {} }, 'sync')).toBe(true);
    expect(touchesBackup({ 'rc:x': {} }, 'sync')).toBe(true);
    expect(touchesBackup({ 'w:solana:P': {} }, 'sync')).toBe(true);
    expect(touchesBackup({ settings: {} }, 'sync')).toBe(true);
    expect(touchesBackup({ arrowToggles: {} }, 'sync')).toBe(true);
    expect(touchesBackup({ tradeHistory: {} }, 'local')).toBe(true);
    expect(touchesBackup({ telegram: { oldValue: { token: 'a', chatId: '-1' }, newValue: { token: 'b', chatId: '-1' } } }, 'sync')).toBe(false);
    expect(touchesBackup({ telegram: { oldValue: { chatId: '-1' }, newValue: { chatId: '-1', threadId: 4 } } }, 'sync')).toBe(true);
    expect(touchesBackup({ watchState: {}, holdState: {} }, 'local')).toBe(false);
  });
});

describe('guard: an automatic backup never replaces a good one with less data (owner lost data, 2 Dec 18:27)', () => {
  /** this computer already wrote a backup with these counts */
  const accepted = (trades: number, closed: number, watching: number) => {
    env.store.backupStatus = { lastOkAt: T0 - 3600_000, lastHash: 'old', lastCounts: { trades, closed, watching } };
  };
  const status = () => env.store.backupStatus as { paused: string | null; lastOkAt: number | null; lastCounts: unknown };
  it('a computer that never wrote or restored a backup: no automatic write, "Press Restore or Back up now first"', async () => {
    await setup();
    expect(await runBackup(false, T0)).toMatchObject({ outcome: 'paused' });
    expect(calls).toHaveLength(0);
    expect(status().paused).toBe('Press Restore or Back up now first');
    expect(backupLine(await backupView(T0), T0)).toEqual({ text: 'Press Restore or Back up now first', tone: 'ochre' });
    expect((await backupView(T0)).fresh).toBe(true);
  });
  it('an empty automatic backup (0 trades, 0 closed, 0 watching) is skipped: "Backup paused: nothing to back up"', async () => {
    env.sync.backup = { url: URL_OK, key: KEY };
    env.store.sendFromHere = true;
    accepted(12, 3, 25);
    expect(await runBackup(false, T0)).toMatchObject({ outcome: 'paused' });
    expect(calls).toHaveLength(0);
    expect(status().paused).toBe('Backup paused: nothing to back up');
  });
  it('less than half of the last accepted backup (12 → 3) is skipped with the counts; 12 → 13 is written', async () => {
    await setup(); // 1 trade + 0 closed + 1 watching = 2
    env.sync['w:solana:PX'] = watchDef('PX'); // 3
    accepted(4, 3, 5); // 12
    expect(await runBackup(false, T0)).toMatchObject({ outcome: 'paused' });
    expect(calls).toHaveLength(0);
    expect(status().paused).toBe('Backup paused: less data than the last backup (12 → 3). Press Back up now to replace it.');
    expect(backupLine(await backupView(T0), T0)).toEqual({ text: status().paused, tone: 'ochre' });
    // half or more is written; more data is never blocked
    accepted(1, 0, 1); // 2 → 3
    expect(await runBackup(false, T0 + 1000)).toEqual({ outcome: 'written' });
    expect(status()).toMatchObject({ paused: null, lastOkAt: T0 + 1000, lastCounts: { trades: 1, closed: 0, watching: 2 } });
    accepted(4, 3, 5); // 12
    for (let k = 0; k < 10; k++) env.sync[`w:solana:Q${k}`] = watchDef(`Q${k}`); // 13
    expect(await runBackup(false, T0 + 2000)).toEqual({ outcome: 'written' });
  });
  it('Back up now with an empty backup asks to confirm first, then replaces it', async () => {
    env.sync.backup = { url: URL_OK, key: KEY };
    accepted(12, 3, 25);
    expect(await runBackup(true, T0)).toEqual({ outcome: 'confirm', message: 'Replace the backup (12 trades, 3 closed, 25 watching) with 0 trades, 0 closed, 0 watching?' });
    expect(calls).toHaveLength(0);
    expect(await runBackup(true, T0, { confirmed: true })).toEqual({ outcome: 'written' });
    expect(calls).toHaveLength(1);
    expect(status().lastCounts).toEqual({ trades: 0, closed: 0, watching: 0 });
  });
  it('Back up now with less than half asks too; with as much or more it just writes', async () => {
    await setup(); // 2
    accepted(1, 0, 4); // 5 → 2 is less than half
    expect(await runBackup(true, T0)).toEqual({ outcome: 'confirm', message: 'Replace the backup (1 trade, 0 closed, 4 watching) with 1 trade, 0 closed, 1 watching?' });
    accepted(1, 0, 1);
    expect(await runBackup(true, T0)).toEqual({ outcome: 'written' });
    // a fresh computer: Back up now writes (it is the explicit choice)
    env.store.backupStatus = {};
    expect(await runBackup(true, T0 + 1000)).toEqual({ outcome: 'written' });
  });
  it('after Restore an automatic write goes through (lastOkAt and the counts come from the restored backup)', async () => {
    await setup();
    expect(await runBackup(false, T0)).toMatchObject({ outcome: 'paused' });
    answer = (url) => (url.includes('?key=') ? { ok: true, backup: {
      schema: 1, savedAt: T0 - 60_000, appVersion: '0.7.0', trades: [trade('b', 'PB')], closed: [closed('c1')], watchlist: [watchDef('PW')],
      settings: normalizeSettings({}), arrowToggles: { entry: true, sell: true, closed: true }, telegram: { chatId: '-1', threadId: null },
    } } : { ok: true });
    await applyRestore(T0 - 60_000, T0);
    expect(status()).toMatchObject({ lastOkAt: T0, paused: null, lastCounts: { trades: 1, closed: 1, watching: 1 } });
    expect((await backupView(T0)).fresh).toBe(false);
    expect(await runBackup(false, T0 + 1000)).toEqual({ outcome: 'written' }); // 2 trades, 1 closed, 1 watching
  });
});

describe('restore', () => {
  const good = (over: Record<string, unknown> = {}) => ({
    schema: 1, savedAt: T0, appVersion: '0.4.2',
    trades: [trade('a', 'PA', { entry: 5 }), trade('b', 'PB', { sold: [{ t: T0 + 3600_000, px: 1.6 }, { t: T0 + 7200_000, px: 2.4 }] })],
    closed: [closed('c1')],
    watchlist: [watchDef('PW'), watchDef('PN')],
    settings: normalizeSettings({ stopPct: 30, displayUnit: 'price' }),
    arrowToggles: { entry: true, sell: false, closed: true },
    telegram: { chatId: '-1009', threadId: 7 },
    ...over,
  });

  it('rejects anything malformed with the reason and changes nothing', async () => {
    await setup();
    const before = JSON.stringify([env.sync, env.store]);
    const bad: [unknown, RegExp][] = [
      ['not json object', /not a JSON object/],
      [{ ok: false, error: 'Wrong key' }, /Wrong key/],
      [{ ok: true, backup: null }, /No backup found/],
      [good({ schema: 2 }), /schema 2/],
      [good({ savedAt: 'yesterday' }), /savedAt/],
      [good({ trades: 'x' }), /trades is not a list/],
      [good({ trades: [{ id: 'z', chain: 'solana', pair: 'P' }] }), /Trade 1 is malformed/],
      [good({ trades: [trade('z', 'PZ', { sold: [{ t: T0, px: -1 }] })] }), /Trade 1 is malformed/],
      [good({ closed: [{ ...closed('c'), closePx: 0 }] }), /Closed trade 1/],
      [good({ watchlist: [{ chain: 'solana' }] }), /Watching 1/],
      [good({ telegram: { chatId: 5 } }), /telegram/],
      [good({ arrowToggles: { entry: 'yes' } }), /arrowToggles/],
      [good({ settings: null }), /settings/],
    ];
    for (const [body, why] of bad) {
      answer = () => body;
      await expect(previewRestore()).rejects.toThrow(why);
      await expect(applyRestore(T0)).rejects.toThrow(why);
    }
    expect(JSON.stringify([env.sync, env.store])).toBe(before);
  });
  it('preview: GET <url>?key=<key> and a summary to confirm', async () => {
    await setup();
    answer = () => ({ ok: true, backup: good() });
    const p = await previewRestore();
    expect(calls[0].url).toBe(`${URL_OK}?key=${KEY}`);
    expect(calls[0].init?.method).toBe('GET');
    expect(p).toEqual({ savedAt: T0, summary: '2 trades, 1 closed, 2 watching, saved 30 Nov 14:20' });
  });
  it('merge: trades / closed by id, Watching by pair, settings / switches / chat replaced; a second restore adds nothing', async () => {
    await setup();
    answer = () => ({ ok: true, backup: good() });
    const r = await applyRestore(T0, T0 + 1000);
    expect(r).toEqual({ trades: 1, closed: 1, watching: 1, watchFull: 0, tokenMissing: false });
    expect((env.sync['trade:a'] as UserTrade).entry).toBe(1); // existing trade kept as it was
    expect(env.sync['trade:b']).toBeTruthy();
    expect(Object.keys(env.sync).filter((k) => k.startsWith('w:')).sort()).toEqual(['w:solana:PN', 'w:solana:PW']);
    expect((env.store.tradeHistory as ClosedTrade[]).map((c) => c.id)).toEqual(['c1']);
    expect(env.sync['rc:c1']).toBeTruthy();
    expect(env.sync.settings).toMatchObject({ stopPct: 30, displayUnit: 'price' });
    expect(env.sync.arrowToggles).toEqual({ entry: true, sell: false, closed: true });
    expect(env.sync.telegram).toEqual({ token: TOKEN, chatId: '-1009', threadId: 7 }); // token kept
    // no Entered / Sold / Closed alerts for restored trades
    const sent = env.store.alertSent as Record<string, number>;
    expect(Object.keys(sent).sort()).toEqual(['0xc1|c1|closed', 'PB|b|entered', 'PB|b|sold1|1796026800000', 'PB|b|sold2|1796030400000']);
    expect(env.store.alertQuietFrom).toBe(T0 + 1000); // the restored trades' rule alerts older than 1 h before now: not sent

    const again = await applyRestore(T0, T0 + 2000);
    expect(again).toMatchObject({ trades: 0, closed: 0, watching: 0 });
    expect(Object.keys(env.sync).filter((k) => k.startsWith('trade:'))).toHaveLength(2);
    expect((env.store.tradeHistory as ClosedTrade[])).toHaveLength(1);
  });
  it('the floor is still half of the first gain after a restore (first sold press price)', async () => {
    env.sync.backup = { url: URL_OK, key: KEY };
    answer = () => ({ ok: true, backup: good() });
    await applyRestore(T0);
    const b = (await openTrades()).find((t) => t.id === 'b')!;
    expect(b.sold.map((s) => s.px)).toEqual([1.6, 2.4]);
    expect(toHeld(b).firstSalePx).toBe(1.6);
    expect(floorPrice(b.entry, b.sold[0].px)).toBeCloseTo(1.3, 12);
    const bar = (t: number, c: number) => ({ t, o: c, h: c, l: c, c, v: 1 });
    const t0 = Math.floor(T0 / 1000 / 900) * 900;
    const cs = [bar(t0, 1), bar(t0 + 900, 1.6), bar(t0 + 9000, 2.4), bar(t0 + 9900, 1.3), bar(t0 + 10800, 1.4)];
    const st = exitStatus(cs, cs.map(() => 50), toHeld(b), 0.5);
    expect(st.floor).toBeCloseTo(1.3, 12);
    expect(st.pending).toMatchObject({ kind: 'sellAll', t: t0 + 9900 });
  });
  it('the bot token is never in a backup: ask for it again when it is empty', async () => {
    env.sync.backup = { url: URL_OK, key: KEY };
    answer = () => ({ ok: true, backup: good() });
    expect((await applyRestore(T0)).tokenMissing).toBe(true);
  });
  it('a backup that changed between preview and confirm is not applied', async () => {
    await setup();
    answer = () => ({ ok: true, backup: good({ savedAt: T0 + 5 }) });
    await expect(applyRestore(T0)).rejects.toThrow(/changed/);
    expect(env.sync['trade:b']).toBeUndefined();
  });
  it('Watching stays at most 50; held pairs are not added to Watching', () => {
    const cur = { trades: [trade('a', 'PA')], closed: [], watchlist: Array.from({ length: 49 }, (_, i) => watchDef(`W${i}`)) };
    const p = planRestore(cur, { trades: [trade('a2', 'PA')], closed: [], watchlist: [watchDef('PA'), watchDef('W3'), watchDef('N1'), watchDef('N2')] });
    expect(p.trades).toEqual([]); // the pair already has an open trade
    expect(p.watchlist.map((w) => w.pair)).toEqual(['N1']);
    expect(p.watchFull).toBe(1);
  });
  it('summary text and strict parse of the bare backup object', () => {
    const p = parseBackup(good());
    expect(p.ok).toBe(true);
    if (p.ok) expect(backupSummary(p.backup)).toBe('2 trades, 1 closed, 2 watching, saved 30 Nov 14:20');
  });
});
