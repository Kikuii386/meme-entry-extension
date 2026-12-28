// @vitest-environment happy-dom
// v0.8.6 (owner, 28 Dec): the card shows what is stored at once, then each answer as it arrives, and an Entry only when
// the filters are known. Hidden tabs read ahead from Dexscreener only.
import { SEEN_MAX, storedCard, remember } from '../src/background/stored';
import type { FullResult } from '../src/background/analyze';
import { dataTime } from '../src/content/overlay';
import { addr, barsOf, chart, host, leavePage, NOW, openTab, ops, setupPage, show, stage, startBackground, text, tick, trade, until, watch, type Api } from './cardHarness';
import type { ChromeEnv } from './chromeMock';

vi.mock('../src/content/bridge', async () => ({ PageBridge: (await import('./cardHarness')).fakeBridge() }));

let env: ChromeEnv, api: Api;
beforeEach(() => { ({ env, api } = setupPage()); });
afterEach(leavePage);
const gt = () => api.calls.filter((u) => u.includes('geckoterminal'));

describe('stored data first', () => {
  it('a held coin renders with no answer from the network: entry, stop, floor, sold, price of the last scan, its time', async () => {
    env.sync['trade:u1'] = trade(1);
    env.store.holdState = { u1: { pending: null, warn: null, price: 1.1, at: NOW - 2 * 60_000 } };
    api.delay = () => 1e9;
    await startBackground();
    await openTab(addr(1));
    show();
    expect(await until(() => stage() === 'stored')).toBeLessThanOrEqual(300);
    for (const s of ['HoldingSold 1/10', 'Entry MC$1B', 'Stop$500M', 'Floor$1.1B', 'MC$1.1B+10.0%', 'Safetychecking', 'Data from 08:50']) expect(text()).toContain(s);
  });
  it('never scanned: the trade alone, no invented time', async () => {
    env.sync['trade:u1'] = trade(1);
    api.delay = () => 1e9;
    await startBackground();
    await openTab(addr(1));
    show();
    await tick(10);
    expect(text()).toContain('HoldingSold 1/10');
    expect(text()).not.toContain('Data from');
  });
  it('a watched coin: state, price, Buy below and safety of the last scan; replaced by the fresh analysis', async () => {
    watch(env, 2);
    api.drop = null;
    chart.bars = barsOf(null);
    await startBackground();
    await openTab(addr(2));
    show();
    expect(await until(() => stage() === 'stored')).toBeLessThanOrEqual(300);
    for (const s of ['Wait', 'MC$1B', 'Buy below$870M−13.0%', 'SafetyPassed', 'Data from 08:47']) expect(text()).toContain(s);
    await until(() => stage() === 'complete');
    expect(text()).not.toContain('Data from');
    expect(text()).toContain('3d / 24h');
  });
  it('what a real scan leaves behind is what the card shows', async () => {
    watch(env, 2, { sig: null, buyBelow: null, last: null, checked: null });
    env.sync['trade:u1'] = trade(1);
    api.drop = null;
    const { bg } = await startBackground();
    await bg.whenReady();
    void (await import('../src/background/watchlist')).scan({ fresh: true });
    await tick(60_000);
    const { tableModel } = await import('../src/content/model');
    const w = (await storedCard({ chain: 'solana', pair: addr(2) }))!;
    expect(w.full.scan).toMatchObject({ sig: 'wait', safe: 'pass' });
    expect(w.at).toBeGreaterThan(NOW);
    expect(tableModel(w.full).rows.map((r) => r.label)).toEqual(['Wait', 'MC', 'Buy below', 'Safety']);
    expect((await storedCard({ chain: 'solana', pair: addr(1) }))!.full.scan?.price).toBeGreaterThan(0);
  });
  it('a due rule and a failed filter of the last scan are shown as they were', async () => {
    env.sync['trade:u1'] = trade(1);
    env.store.holdState = { u1: { pending: 'sellAll', warn: null, price: 1.05, at: NOW } };
    watch(env, 2, { safe: 'fail', safeNote: 'Liq < $5K, No sells', sig: 'no-trade' });
    api.delay = () => 1e9;
    await startBackground();
    const { tableModel } = await import('../src/content/model');
    expect(tableModel((await storedCard({ chain: 'solana', pair: addr(1) }))!.full).rows[0]).toMatchObject({ label: 'Sell All', value: 'Sold 1/10' });
    expect(tableModel((await storedCard({ chain: 'solana', pair: addr(2) }))!.full).rows[0]).toMatchObject({ label: 'No trade', value: 'Liq < $5K' });
  });
  it('an Entry of the last scan is not a clean Entry: "Checking", no green, no Buy now line', async () => {
    watch(env, 2, { sig: 'entry' });
    api.delay = () => 1e9;
    await startBackground();
    await openTab(addr(2));
    show();
    await tick(10);
    expect(text()).toContain('EntryChecking');
    expect(host()!.dataset.state).toBe('wait');
    expect(host()!.shadowRoot!.querySelector('td.l.wait')?.textContent).toBe('Entry');
    expect(ops.some((o) => o.op === 'sync')).toBe(false);
  });
  it('any pair seen before: its last analysis, at most 50, a new trade and settings applied', async () => {
    chart.bars = barsOf(0.85);
    await startBackground();
    await openTab(addr(3));
    show();
    await until(() => stage() === 'complete');
    expect(host()!.dataset.state).toBe('entry');
    await tick();
    const s = (await storedCard({ chain: 'solana', pair: addr(3).toLowerCase() }))!;
    expect(s.full).toMatchObject({ stored: true, trade: null });
    expect(s.full.chart?.entry).toBe(true);
    env.sync.settings = { stopPct: 40 };
    env.sync['trade:u3'] = trade(3);
    expect((await storedCard({ chain: 'solana', pair: addr(3) }))!.full).toMatchObject({ stopFrac: 0.4, trade: { id: 'u3' }, exit: null });
    for (let i = 0; i < SEEN_MAX + 5; i++) await remember({ ...s.full, ctx: { ...s.full.ctx, pair: { ...s.full.ctx.pair, pairAddress: addr(100 + i) } } } as FullResult);
    expect(Object.keys(env.session).filter((k) => k.startsWith('seen:'))).toHaveLength(SEEN_MAX);
    expect(await storedCard({ chain: 'solana', pair: addr(100) })).toBeNull();
    expect(await storedCard({ chain: 'solana', pair: addr(154) })).not.toBeNull();
  });
  it('"Data from": the time, or the day when it is another Bangkok day', () => {
    expect(dataTime(NOW, NOW)).toBe('08:52');
    expect(dataTime(NOW - 86400_000, NOW)).toBe('27 Dec');
  });
});

describe('each answer as it arrives', () => {
  it('unknown coin: price after the first Dexscreener answer with "Safety checking"; an Entry only once the filters are known', async () => {
    chart.bars = barsOf(0.85);
    api.delay = (u) => (u.includes('/tokens/') ? 3_000 : 250);
    await startBackground();
    await openTab(addr(4));
    // no preload: shown right away
    show();
    expect(await until(() => stage() === 'partial')).toBeLessThanOrEqual(2_000);
    expect(text()).toContain('Safetychecking');
    await until(() => text().includes('Entry'));
    expect(text()).toContain('EntryChecking safety');
    expect(host()!.dataset.state).toBe('wait');
    expect(ops.some((o) => o.op === 'sync')).toBe(false);
    await until(() => stage() === 'complete');
    expect(host()!.dataset.state).toBe('entry');
    expect(text()).toContain('EntryDrop 15m');
    expect(ops.filter((o) => o.op === 'sync').at(-1)!.shapes!.map((s) => s.text)).toEqual(['Buy now']);
    expect(gt()).toEqual([]);
  });
  it('a slow scan does not delay the visible card', async () => {
    for (let i = 10; i < 30; i++) watch(env, i, { safeAt: null });
    chart.bars = barsOf(null);
    const { bg } = await startBackground();
    const wl = await import('../src/background/watchlist');
    await bg.whenReady();
    const slow = new Set(Array.from({ length: 20 }, (_, i) => addr(10 + i)));
    api.delay = (u) => ([...slow].some((a) => u.includes(a)) ? 14_000 : 250);
    void wl.scan();
    await tick(2_000);
    expect(api.calls.length).toBeGreaterThan(0);
    await openTab(addr(5));
    show();
    expect(await until(() => stage() === 'complete')).toBeLessThanOrEqual(2_000);
  });
});

describe('hidden tabs', () => {
  it('10 hidden tabs → the Dexscreener part once each, at most one new tab per second, no GeckoTerminal; then shown at once', async () => {
    const { bg } = await startBackground();
    const starts: number[] = [];
    const real = globalThis.fetch;
    globalThis.fetch = ((u: string) => { if (u.includes('/pairs/')) starts.push(Date.now()); return real(u); }) as typeof fetch;
    for (let i = 0; i < 10; i++) void bg.handleForTests({ type: 'pair:preload', ref: { chain: 'solana', pair: addr(40 + i) } });
    await tick(15_000);
    expect(starts).toHaveLength(10);
    starts.slice(1).forEach((t, i) => expect(t - starts[i]).toBeGreaterThanOrEqual(1_000));
    expect(gt()).toEqual([]);
    const n = api.calls.length;
    await run(bg.handleForTests({ type: 'pair:preload', ref: { chain: 'solana', pair: addr(40) } }));
    expect(api.calls).toHaveLength(n); // once
    api.delay = () => 1e9;
    await openTab(addr(41));
    show();
    await tick(10);
    expect(stage()).toBe('stored');
    expect(text()).toContain('SafetyPassed');
    expect(text()).toContain('Data from 08:52');
  });
});
const run = async (p: Promise<unknown>) => { await tick(10); await p; };
