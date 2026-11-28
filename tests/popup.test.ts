// @vitest-environment happy-dom
// Popup (v0.3 spec §8.5): three text tabs, Holding / Watching rows, Watching takes pair links only,
// the trade lifecycle Watching → Holding → Watching, and the look (320 px, no emoji / cards / solid buttons).
import { readFileSync } from 'node:fs';
import { parsePairLinks } from '../src/core/parse';
import { holdingRows, watchingRows } from '../src/popup/model';
import { renderAbout, renderSettings } from '../src/popup/settingsTab';
import { DEFAULT_SETTINGS } from '../src/core/settings';
import { normalizeItem, type WatchItem } from '../src/shared/watch';
import type { UserTrade } from '../src/shared/trades';
import { installChromeMock } from './chromeMock';
import { fixture } from './helpers';

const line = (r: { name: string; chain: string; status: { text: string }; value: { text: string } }) => [r.name, r.chain, r.status.text, r.value.text].join('  ').trim();
const P = 'HAUVBmNthCFmG9SRXMvZ1GAXNpU955hkPdSAsC2cx4C8';

describe('Watching takes Dexscreener pair links only', () => {
  it('several links (new lines, spaces, commas), de-duplicated; with or without https / www / query', () => {
    const r = parsePairLinks(`https://dexscreener.com/solana/${P}\nhttps://www.dexscreener.com/solana/${P.toLowerCase()}?x=1, dexscreener.com/base/0x4ed4E862860beD51a9570b96d89aF5E1B0Efefed`);
    expect(r.refs).toEqual([{ chain: 'solana', pair: P }, { chain: 'base', pair: '0x4ed4E862860beD51a9570b96d89aF5E1B0Efefed' }]);
    expect(r.rejected).toEqual([]);
  });
  it('a CA or any other text is refused (the pool is never guessed)', () => {
    const r = parsePairLinks(`DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263 hello https://dexscreener.com/new-pairs/solana https://dexscreener.com/solana/${P}`);
    expect(r.refs).toHaveLength(1);
    expect(r.rejected).toEqual(['DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263', 'hello', 'https://dexscreener.com/new-pairs/solana']);
  });
});

describe('Holding rows', () => {
  const t = (over: Partial<UserTrade> = {}): UserTrade => ({ id: 'u1', chain: 'solana', pair: 'P1', symbol: 'RINGS/SOL', entry: 1, entryT: 1, sold: [], undo: null, ...over });
  it('`RINGS/SOL  Sol  Sold 3/9  +x%` — the % is the result if closed now (net, sold parts at their prices)', () => {
    const sold = [{ t: 2, px: 1.2 }, { t: 3, px: 1.3 }, { t: 4, px: 1.4 }];
    const [r] = holdingRows([{ trade: t({ sold }), state: { pending: null, price: 1.25, at: 5 } }]);
    const expected = ((0.1 * 1.2 + 0.1 * 1.3 + 0.1 * 1.4 + 0.7 * 1.25) * 0.985) / 1.015 - 1;
    expect(line(r)).toBe(`RINGS/SOL  Sol  Sold 3/9  +${(expected * 100).toFixed(1)}%`);
    expect(r.value.tone).toBe('up');
    expect(r.url).toBe('https://dexscreener.com/solana/P1');
  });
  it('a pending rule replaces Sold n/9, with its color; no price yet → –', () => {
    expect(holdingRows([{ trade: t(), state: { pending: 'sell1', price: 1, at: 1 } }])[0].status).toEqual({ text: 'Sell 10%', tone: 'up' });
    expect(holdingRows([{ trade: t(), state: { pending: 'sellAll', price: 1, at: 1 } }])[0].status).toEqual({ text: 'Sell All', tone: 'down' });
    expect(holdingRows([{ trade: t(), state: { pending: 'stop', price: 0.5, at: 1 } }])[0].status).toEqual({ text: 'Stop Hit', tone: 'down' });
    expect(line(holdingRows([{ trade: t({ chain: 'ethereum', symbol: 'PEPE/WETH' }), state: null }])[0])).toBe('PEPE/WETH  Eth  Sold 0/9  –');
  });
});

describe('Watching rows', () => {
  const w = (id: string, over: Partial<WatchItem>) => normalizeItem({ chain: 'solana', pair: id, name: `${id}/SOL`, symbol: id, checked: 1, ...over })!;
  it('Entry first, Wait by the distance to Buy below (closest first), then incomplete; No trade folded', () => {
    const list = [
      w('FAR', { sig: 'wait', last: 1, buyBelow: 0.8 }),
      w('NEAR', { sig: 'wait', last: 1, buyBelow: 0.979 }),
      w('ABC', { sig: 'entry', last: 0.000731 }),
      w('BAD', { safe: 'fail' }),
      w('NEW', { checked: null }),
      w('NT', { sig: 'no-trade' }),
    ];
    const { rows, noTrade } = watchingRows(list);
    expect(rows.map(line)).toEqual([
      'ABC/SOL  Sol  Entry  0.000731',
      'NEAR/SOL  Sol  Wait  −2.1% to buy',
      'FAR/SOL  Sol  Wait  −20.0% to buy',
      'NEW/SOL  Sol  Checking',
    ]);
    expect(noTrade.map((r) => r.name)).toEqual(['BAD/SOL', 'NT/SOL']);
  });
});

describe('the popup look', () => {
  const css = readFileSync('static/popup.css', 'utf8');
  it('320 px, at most 480 px tall with the list scrolling, the card\'s 12 / 18 px tabular numerals', () => {
    expect(css).toMatch(/width: 320px/);
    expect(css).toMatch(/max-height: 480px/);
    expect(css).toMatch(/font: 12px\/18px/);
    expect(css).toMatch(/tabular-nums/);
  });
  it('no shadows, gradients, solid buttons, nested cards or upper-case headings', () => {
    expect(css).not.toMatch(/box-shadow|gradient|text-transform|\.card|\.primary/);
    expect(css).toMatch(/button \{\s*all: unset; color: var\(--muted\)/);
  });
  it('settings and About render without emoji; long text only in About', () => {
    const root = document.createElement('div');
    const out = [renderSettings(DEFAULT_SETTINGS, null, { save() {}, tg() {}, test() {}, page() {} })].flat(3) as Node[];
    root.append(...out.filter((x): x is Node => x instanceof Node));
    const text = root.textContent ?? '';
    expect(text).not.toMatch(/\p{Extended_Pictographic}/u);
    expect(text).toContain('Send from this computer');
    expect(text).toContain('Card opacity');
    expect(text).not.toMatch(/[฀-๿]/); // Thai explanations live in About only
    const about = document.createElement('div');
    about.append(...([renderAbout()].flat(3) as Node[]).filter((x): x is Node => x instanceof Node));
    expect(about.textContent).toMatch(/survivorship/);
    // a forum topic shows under Chat ID, muted
    const tg = { token: '••••abcd', chatId: '-1003186953408', threadId: 4, ready: true, sendFromHere: true, status: { lastOkAt: null, lastError: null, lastErrorAt: null } };
    const withTopic = document.createElement('div');
    withTopic.append(...([renderSettings(DEFAULT_SETTINGS, tg, { save() {}, tg() {}, test() {}, page() {} })].flat(3) as Node[]).filter((x): x is Node => x instanceof Node));
    const topic = [...withTopic.querySelectorAll('span.muted')].find((e) => e.textContent === 'Topic 4');
    expect(topic).toBeTruthy();
    expect(root.textContent).not.toMatch(/Topic/);
    expect(about.textContent).not.toMatch(/\p{Extended_Pictographic}/u);
  });
});

describe('backtest page (v0.3 spec §9)', () => {
  it('shows the summary, the baseline and the survivorship limit; no emoji', async () => {
    const { runBacktest } = await import('../src/core/backtest');
    const { renderBacktest } = await import('../src/shared/backtestView');
    const { swingSeries } = await import('./helpers');
    const report = runBacktest(swingSeries(), { tfSec: 900, costPerLegFrac: 0.015, latencyBars: 0, stopFrac: 0.5, randomRuns: 20, seed: 1 });
    const el = renderBacktest({ at: 0, symbol: 'X', chain: 'solana', pair: 'P', tfKey: '15m', latencyBars: 0, report });
    const text = el.textContent ?? '';
    expect(text).toMatch(/Without best 5/);
    expect(text).toMatch(/Baseline = enter once a day at a random bar/);
    expect(text).toMatch(/survivorship/);
    expect(text).toMatch(/ต้อง ≥ 30/);
    expect(text).not.toMatch(/\p{Extended_Pictographic}/u);
  });
});

describe('trade lifecycle (v0.3 spec §8.5)', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
  });
  afterEach(() => vi.useRealTimers());

  const run = async <T>(p: Promise<T>) => {
    for (let k = 0; k < 120; k++) {
      const done = await Promise.race([p.then(() => true, () => true), Promise.resolve(false)]);
      if (done) break;
      await vi.advanceTimersByTimeAsync(1000);
    }
    return p;
  };

  it('Entered moves the coin from Watching to Holding (not counted in the 50); Closed puts it back', async () => {
    const env = installChromeMock();
    const dex = fixture('dex-tokens-pumpswap.json');
    globalThis.fetch = vi.fn(async () => new Response(JSON.stringify(dex))) as unknown as typeof fetch;
    const bg = await import('../src/background/index');
    await run(bg.whenReady());
    const ref = { chain: 'solana', pair: dex.pairs[0].pairAddress };
    await run(bg.handleForTests({ type: 'wl:add', ref }));
    expect(Object.keys(env.sync).filter((k) => k.startsWith('w:'))).toHaveLength(1);
    const out = (await run(bg.handleForTests({ type: 'trade:act', action: { kind: 'enter', ref, symbol: 'JOB/SOL', entry: 1 } }))) as { trade: UserTrade };
    expect(Object.keys(env.sync).filter((k) => k.startsWith('w:'))).toHaveLength(0);
    const st = (await run(bg.handleForTests({ type: 'pop:state' }))) as { holdings: unknown[]; list: unknown[] };
    expect(st.holdings).toHaveLength(1);
    expect(st.list).toHaveLength(0);
    await run(bg.handleForTests({ type: 'trade:act', action: { kind: 'close', id: out.trade.id, px: 1.1 } }));
    expect(Object.keys(env.sync).filter((k) => k.startsWith('w:'))).toHaveLength(1);
  });

  it('Watching full: Closed with "Close and remove" does not put it back', async () => {
    const env = installChromeMock();
    const dex = fixture('dex-tokens-pumpswap.json');
    globalThis.fetch = vi.fn(async () => new Response(JSON.stringify(dex))) as unknown as typeof fetch;
    const bg = await import('../src/background/index');
    await run(bg.whenReady());
    const ref = { chain: 'solana', pair: dex.pairs[0].pairAddress };
    const out = (await run(bg.handleForTests({ type: 'trade:act', action: { kind: 'enter', ref, symbol: 'JOB/SOL', entry: 1 } }))) as { trade: UserTrade };
    await run(bg.handleForTests({ type: 'trade:act', action: { kind: 'close', id: out.trade.id, px: 1.1, rewatch: false } }));
    expect(Object.keys(env.sync).filter((k) => k.startsWith('w:'))).toHaveLength(0);
  });
});

describe('popup: Settings → Chart switches and Backtest this pair', () => {
  beforeEach(() => vi.resetModules());

  const load = async (url?: string) => {
    const env = installChromeMock();
    (globalThis.chrome as unknown as { tabs: { query: () => Promise<{ url: string }[]> } }).tabs.query = async () => (url ? [{ url }] : []);
    document.body.replaceChildren(Object.assign(document.createElement('div'), { id: 'app' }));
    const m = await import('../src/popup/index');
    await new Promise((r) => setTimeout(r, 0));
    return { env, m };
  };
  const nodes = (c: unknown) => ([c].flat(3) as unknown[]).filter((x): x is Node => x instanceof Node);

  it('the Chart group: Entry signals / Sell signals / Closed trades as On / Off text, pressed = switched', async () => {
    const { m } = await load();
    const got: string[] = [];
    const el = document.createElement('div');
    el.append(...m.chartGroup({ entry: false, sell: true, closed: false }, (k) => got.push(k)));
    expect(el.textContent).toBe('ChartEntry signalsOffSell signalsOnClosed tradesOff');
    el.querySelectorAll('button')[2].click();
    expect(got).toEqual(['closed']);
  });

  it('the Settings tab shows the Chart group above the Backtest / Diagnostics / About links, and writes the same key the card reads', async () => {
    const { env } = await load();
    [...document.querySelectorAll<HTMLButtonElement>('nav button')].find((b) => b.textContent === 'Settings')!.click();
    const text = document.getElementById('app')!.textContent ?? '';
    expect(text.indexOf('Chart')).toBeGreaterThan(-1);
    expect(text.indexOf('Chart')).toBeLessThan(text.indexOf('Diagnostics'));
    const btn = [...document.querySelectorAll('.kv span')].find((s) => s.textContent === 'Sell signals')!.nextElementSibling as HTMLButtonElement;
    btn.click();
    await new Promise((r) => setTimeout(r, 0));
    expect(env.sync.arrowToggles).toEqual({ entry: false, sell: true, closed: false });
  });

  it('Backtest page: "Backtest this pair" on a Dexscreener pair tab, runs the backtest for that pair', async () => {
    const { m } = await load(`https://dexscreener.com/solana/${P}`);
    const pair = await m.activePair();
    expect(pair).toEqual({ chain: 'solana', pair: P });
    const runs: number[] = [];
    const el = document.createElement('div');
    el.append(...nodes(m.backtestPage(pair, null, { running: false, error: '', run: () => runs.push(1) })));
    const btn = el.querySelector('button')!;
    expect(btn.textContent).toBe('Backtest this pair');
    btn.click();
    expect(runs).toEqual([1]);
  });

  it('Backtest page off a pair page: "Open a pair on Dexscreener"', async () => {
    const { m } = await load('https://dexscreener.com/new-pairs');
    expect(await m.activePair()).toBeNull();
    const el = document.createElement('div');
    el.append(...nodes(m.backtestPage(null, null, { running: false, error: '', run() {} })));
    expect(el.textContent).toBe('Open a pair on Dexscreener');
    expect(el.querySelector('button')).toBeNull();
  });
});

describe('popup values as market cap (default) or price', () => {
  const w = (over: Partial<WatchItem>) => normalizeItem({ chain: 'solana', pair: 'ABC', name: 'ABC/SOL', symbol: 'ABC', checked: 1, sig: 'entry', last: 0.000731, ...over })!;
  it('Watching Entry shows the market cap with a supply, the price without one or with the Price setting', () => {
    expect(watchingRows([w({ supply: 1e9 })]).rows[0].value.text).toBe('$731K');
    expect(watchingRows([w({ supply: 1e9 })], 'price').rows[0].value.text).toBe('0.000731');
    expect(watchingRows([w({ supply: null })]).rows[0].value.text).toBe('0.000731');
  });
  it('Settings: "Show values as  Market cap / Price", default Market cap', async () => {
    installChromeMock();
    document.body.replaceChildren(Object.assign(document.createElement('div'), { id: 'app' }));
    const m = await import('../src/popup/index');
    const picked: string[] = [];
    const row = m.unitRow(DEFAULT_SETTINGS.displayUnit, (u) => picked.push(u));
    expect(DEFAULT_SETTINGS.displayUnit).toBe('mcap');
    expect(row.textContent).toBe('Show values asMarket cap / Price');
    expect(row.querySelector('button.on')!.textContent).toBe('Market cap');
    row.querySelectorAll('button')[1].click();
    expect(picked).toEqual(['price']);
  });
});
