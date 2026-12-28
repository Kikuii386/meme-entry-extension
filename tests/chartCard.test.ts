// @vitest-environment happy-dom
// v0.8.7 (owner, 28 Dec): Entered works in every state, and the card judges from the chart's own candles only. A chart
// that cannot be read says why, with a button when one helps; api.geckoterminal.com is never asked by a card.
import { addr, barsOf, chart, host, leavePage, NOW, openTab, ops, setupPage, show, stage, startBackground, text, tick, trade, until, watch, type Api } from './cardHarness';
import type { ChromeEnv } from './chromeMock';
import type { Candle } from '../src/core/types';
import type { UserTrade } from '../src/shared/trades';
import { gtBody, liveCandles } from './world';

vi.mock('../src/content/bridge', async () => ({ PageBridge: (await import('./cardHarness')).fakeBridge() }));

let env: ChromeEnv, api: Api;
beforeEach(() => { ({ env, api } = setupPage()); });
afterEach(leavePage);
const gt = () => api.calls.filter((u) => u.includes('geckoterminal'));
const root = () => host()!.shadowRoot!;
const button = (label: string) => [...root().querySelectorAll('button')].find((b) => b.textContent === label);
const input = () => root().querySelector('input');
const row = (label: string) => [...root().querySelectorAll('tr')].find((r) => r.querySelector('td')?.textContent?.startsWith(label));
const lines = () => ops.filter((o) => o.op === 'sync').at(-1)?.shapes!.map((s) => s.text).filter(Boolean);
const daily = () => ({ ...barsOf(null), resolution: '1D' });
const lowLiq = { liquidity: { usd: 1000, base: 1, quote: 1 } };
const priceNow = () => liveCandles(api.drop).at(-1)!.c;
async function open(i: number) {
  const s = await startBackground();
  await openTab(addr(i));
  show();
  return s;
}

describe('Entered in every state', () => {
  it('No trade: enabled, the box opens at once and gets the price of now, Confirm → Holding with the failed reason; Closed → Watching, No trade', async () => {
    api.pair = lowLiq;
    api.drop = null;
    chart.bars = barsOf(null);
    const { bg } = await open(1);
    await until(() => stage() === 'complete');
    expect(text()).toContain('No tradeLiq < $5K');
    expect(button('Entered')!.disabled).toBe(false);
    const now = priceNow() * 1.07; // moved since the card was loaded
    const b = barsOf(null);
    b.bars.at(-1)![4] = now;
    chart.bars = b;
    button('Entered')!.click();
    expect(input()!.value).toBe('');
    await tick(20);
    expect(input()!.value).toMatch(/^\d+(\.\d+)?[KMB]?$/);
    button('Confirm')!.click();
    await until(() => host()!.dataset.state === 'holding' && stage() === 'complete');
    const t = Object.entries(env.sync).find(([k]) => k.startsWith('trade:'))![1] as UserTrade;
    expect(t.entry).toBeCloseTo(now, 12);
    expect(row('Safety')!.textContent).toBe('SafetyLiq < $5K');
    expect(row('Safety')!.querySelector('td.v')!.classList.contains('down')).toBe(true);
    expect(text()).toContain('Next sell');
    button('Closed')!.click();
    await until(() => text().startsWith('No trade') && stage() === 'complete');
    const list = await bg.handleForTests({ type: 'wl:list' }) as { safe: string }[];
    expect(list).toMatchObject([{ safe: 'fail' }]);
    expect(button('Unwatch')).toBeTruthy();
    expect(env.notifications).toEqual([]);
  });
  it('entered while the chart is still loading: Holding at once, not when the chart gives up', async () => {
    api.pair = lowLiq;
    await open(1);
    await until(() => text().startsWith('No trade'));
    button('Entered')!.click();
    await until(() => input()!.value !== '');
    button('Confirm')!.click();
    expect(await until(() => host()!.dataset.state === 'holding')).toBeLessThanOrEqual(500);
  });
  it.each([
    ['Wait', () => { api.drop = null; chart.bars = barsOf(null); }, 'wait'],
    ['Entry', () => { chart.bars = barsOf(0.85); }, 'entry'],
    ['Incomplete data', () => { api.drop = null; chart.bars = daily(); }, 'incomplete'],
  ])('%s: enabled and prefilled', async (_n, set, state) => {
    set();
    await open(2);
    await until(() => stage() === 'complete');
    expect(host()!.dataset.state).toBe(state);
    button('Entered')!.click();
    await tick(1_000);
    expect(input()!.value).not.toBe('');
  });
  it('no price within 3 s → an empty box (never the old price); what the user types stays, a late price does not replace it', async () => {
    chart.bars = barsOf(0.85);
    await open(3);
    await until(() => stage() === 'complete');
    chart.bars = null;
    api.delay = () => 5_000;
    button('Entered')!.click();
    await tick(3_100);
    expect(input()!.value).toBe('');
    input()!.value = '1.5M';
    input()!.dispatchEvent(new Event('input'));
    await tick(5_000);
    expect(input()!.value).toBe('1.5M');
    button('Confirm')!.click();
    await tick(100);
    expect(Object.keys(env.sync).filter((k) => k.startsWith('trade:'))).toHaveLength(1);
  });
});

describe("the card uses the chart's candles only", () => {
  const cases: [string, () => void][] = [
    ['Entry', () => { chart.bars = barsOf(0.85); }],
    ['Wait', () => { api.drop = null; chart.bars = barsOf(null); }],
    ['No trade', () => { api.pair = lowLiq; chart.bars = null; }],
    ['chart on D', () => { chart.bars = daily(); }],
    ['no Volume', () => { chart.bars = { ...barsOf(null), noVolume: true }; }],
    ['120 bars', () => { chart.bars = { ...barsOf(null), bars: barsOf(null).bars.slice(-120) }; }],
    ['no chart', () => { chart.bars = null; }],
    ['held, no chart', () => { env.sync['trade:u4'] = trade(4); chart.bars = null; }],
    ['held, on D', () => { env.sync['trade:u4'] = trade(4); chart.bars = daily(); }],
    ['watched, on D', () => { watch(env, 4); chart.bars = daily(); }],
  ];
  it.each(cases)('%s: no request to GeckoTerminal, and nothing left on Loading…', async (_n, set) => {
    set();
    await open(4);
    await tick(200_000); // refreshes included
    expect(gt()).toEqual([]);
    expect(text()).not.toContain('Loading');
    expect(text()).not.toContain('waiting');
  });

  it('chart on D: price, Safety, the reason and "Switch to 15m"; the chart changes only on the click, then the card follows', async () => {
    api.drop = null;
    chart.bars = daily();
    await open(5);
    await until(() => stage() === 'complete');
    expect(text()).toMatch(/^Incomplete dataCandlesMC\$[\d.]+[KMB]?SafetyPassedChart is on DSwitch to 15mWatchEntered$/);
    expect(lines() ?? []).toEqual([]);
    await tick(70_000);
    expect(ops.some((o) => o.op === 'resolution')).toBe(false);
    chart.onSwitch = () => { chart.bars = barsOf(null); };
    button('Switch to 15m')!.click();
    expect(await until(() => host()!.dataset.state === 'wait')).toBeLessThanOrEqual(5_000);
    expect(text()).not.toContain('Chart is on');
    expect(root().querySelector('.tbl')!.classList.contains('expanded')).toBe(false);
  });
  it('5m with too few bars offers 15m too; on 15m only the count; Volume off', async () => {
    api.drop = null;
    const b = barsOf(null);
    chart.bars = { ...b, bars: b.bars.slice(-120) };
    await open(6);
    await until(() => stage() === 'complete');
    expect(text()).toContain('Chart has 120 bars, needs 290');
    expect(button('Switch to 15m')).toBeUndefined();
    chart.bars = { ...b, noVolume: true };
    await until(() => text().includes('Turn on Volume'));
    chart.bars = b; // the user turned it on: the card follows by itself
    expect(await until(() => host()!.dataset.state === 'wait')).toBeLessThanOrEqual(5_000);
    chart.bars = { ...b, resolution: '5', bars: b.bars.map((x, i) => [b.bars.at(-1)![0] - (b.bars.length - 1 - i) * 300, ...x.slice(1)]) };
    await until(() => text().includes('needs 290'), 70_000);
    expect(text()).toMatch(/Chart has 13\d bars, needs 290Switch to 15m/);
  });

  it('held, chart on D: entry, stop, floor, sold and their lines, with the last scan', async () => {
    env.sync['trade:u7'] = trade(7);
    env.store.holdState = { u7: { pending: null, warn: null, price: 1.1, at: NOW - 2 * 60_000 } };
    api.drop = null;
    chart.bars = daily();
    await open(7);
    await until(() => text().includes('Chart is on D'));
    for (const s of ['HoldingSold 1/10', 'Entry MC', 'Stop', 'Floor', 'Capital back', 'SafetyPassed', 'Switch to 15m', 'Data from 08:50', 'Sold 10%Closed']) expect(text()).toContain(s);
    await tick(100);
    expect(lines()).toEqual(['My entry', 'Stop −50%', 'Floor']);
  });
  it('held, never scanned, no chart: the trade is there all the same, no invented time', async () => {
    env.sync['trade:u7'] = trade(7);
    await open(7);
    await until(() => text().includes('Chart not loaded'));
    for (const s of ['HoldingSold 1/10', 'Entry MC', 'Stop', 'Floor', 'Retry']) expect(text()).toContain(s);
    expect(text()).not.toContain('Data from');
  });
  it('watched, chart on D: what the scanner found, with its time; an Entry of it is not a clean Entry', async () => {
    watch(env, 8);
    api.drop = null;
    chart.bars = daily();
    await open(8);
    await until(() => text().includes('Chart is on D'));
    for (const s of ['Wait', 'Buy below', 'SafetyPassed', 'Data from 08:47']) expect(text()).toContain(s);
    leavePage();
    ({ env, api } = setupPage());
    watch(env, 8, { sig: 'entry' });
    chart.bars = daily();
    await open(8);
    await until(() => text().includes('Chart is on D'));
    expect(text()).toContain('EntryUnconfirmed');
    expect(host()!.dataset.state).toBe('wait');
    expect(lines() ?? []).toEqual([]);
  });

  it('the chart never loads → "Chart not loaded" within 15 s; Retry reads it again; it also comes back by itself', async () => {
    api.drop = null;
    await open(9);
    expect(await until(() => text().includes('Chart not loaded'))).toBeLessThanOrEqual(15_000);
    expect(text()).not.toContain('Loading');
    expect(button('Retry')).toBeTruthy();
    chart.bars = barsOf(null);
    button('Retry')!.click();
    expect(await until(() => host()!.dataset.state === 'wait' && stage() === 'complete')).toBeLessThanOrEqual(1_000);
    chart.bars = null;
    await until(() => text().includes('Chart not loaded'), 70_000);
    chart.bars = barsOf(null);
    expect(await until(() => host()!.dataset.state === 'wait')).toBeLessThanOrEqual(5_000);
  });
  it('Dexscreener does not answer → the reason and Retry within 15 s, also when only the filters are missing', async () => {
    api.delay = () => 1e9;
    chart.bars = barsOf(0.85);
    await open(10);
    expect(await until(() => text().includes('Dexscreener not answering'))).toBeLessThanOrEqual(15_000);
    expect(text()).not.toContain('Loading');
    expect(button('Retry')).toBeTruthy();
    leavePage();
    ({ env, api } = setupPage());
    chart.bars = barsOf(0.85);
    api.delay = (u) => (u.includes('/tokens/') ? 1e9 : 250);
    await open(11);
    expect(await until(() => text().includes('Dexscreener not answering'))).toBeLessThanOrEqual(15_000);
    expect(host()!.dataset.state).not.toBe('entry');
  });

  it('Diagnostics: a load over 10 s with its step, time, timeframe and bars; a quick one is not listed', async () => {
    api.drop = null;
    const { bg } = await open(12);
    await until(() => text().includes('Chart not loaded'));
    await tick(100);
    type Info = import('../src/shared/diag').DiagInfo;
    let d = await bg.handleForTests({ type: 'diag:get' }) as Info;
    expect(d.slow).toHaveLength(1);
    expect(d.slow![0]).toMatchObject({ step: 'chart', tf: null, bars: 0 });
    expect(d.slow![0].ms).toBeGreaterThanOrEqual(10_000);
    const { diagText } = await import('../src/shared/diag');
    expect(diagText(d)).toMatch(/slow loads \(1\):\n- \S+ chart 1\d\.\d s · no timeframe · 0 bars/);
    chart.bars = barsOf(null);
    await until(() => host()!.dataset.state === 'wait');
    await tick(100);
    d = await bg.handleForTests({ type: 'diag:get' }) as Info;
    expect(d.slow).toHaveLength(1);
  });
});

describe('a held coin with a failed filter gets every exit alert', () => {
  /** 400 bars ending now: flat at 1, then `closes` as the last closed bars */
  const series = (closes: number[]): Candle[] => {
    const cs = liveCandles(null);
    const k = cs.length - 1 - closes.length;
    return cs.map((c, i) => {
      const px = i < k ? c.c : closes[Math.min(i - k, closes.length - 1)];
      return i < k ? c : { ...c, o: px, h: px, l: px, c: px };
    });
  };
  it.each([
    ['Sell 10%', '🟥 Sell 10% now', series([1.05, 1.1, 1.15, 1.2, 1.3, 1.4]), { entry: 0.9, sold: [] }],
    ['Floor (Sell All)', '🟥 Sell all now', series([1.02]), { entry: 1, sold: [{ t: 0, px: 1.4 }] }],
    ['Stop', '🟥 Stop hit, sell now', series([0.45]), { entry: 1, sold: [] }],
  ])('%s', async (_n, title, cs, t) => {
    env.sync.settings = { chromeNotify: true };
    env.store.sendFromHere = true;
    api.pair = lowLiq;
    const f = globalThis.fetch;
    globalThis.fetch = (async (u: string) => (u.includes('geckoterminal') ? new Response(JSON.stringify(gtBody(cs))) : f(u))) as typeof fetch;
    const entryT = NOW - 6 * 3600_000;
    env.sync['trade:u20'] = { ...trade(20), entryT, entry: t.entry, sold: t.sold.map((s) => ({ ...s, t: entryT + 60_000 })) };
    const { bg } = await startBackground();
    await bg.whenReady();
    void (await import('../src/background/watchlist')).scan({ fresh: true });
    await tick(60_000);
    expect(env.notifications.map((n) => n.title.split('  ')[0])).toContain(title);
  });
});
