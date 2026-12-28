// @vitest-environment happy-dom
// Side panel (side-panel spec): theme, tokens, fonts.
import { readFileSync } from 'node:fs';
import { avgSaleVsEntry, EX5_MIN_TRADES } from '../src/core/backtest';
import { DEFAULT_SETTINGS, normalizeSettings } from '../src/core/settings';
import type { UserTrade } from '../src/shared/trades';
import type { WatchItem } from '../src/shared/watch';
import type { BacktestReport } from '../src/core/backtest';
import { backtestRows, candleDays, chainShortName, costNote, exitBreakdown, fewTradesNote, holdingCards, runStopPct, watchGroups } from '../src/sidepanel/model';
import { watchingView } from '../src/sidepanel/pages/watching';
import { backtestView } from '../src/sidepanel/pages/backtest';
import { parseStopPct, settingsView, subPageView } from '../src/sidepanel/pages/settings';
import { holdingView } from '../src/sidepanel/pages/holding';
import { buildShell } from '../src/sidepanel/shell';
import { parsePairLinks } from '../src/core/parse';
import { fixture } from './helpers';
import type { SavedBacktest } from '../src/shared/backtestView';
import { S } from '../src/sidepanel/store';
import { installChromeMock } from './chromeMock';
import { applyTheme, bootTheme, flipTheme, followSystem, resolveTheme, THEME_LS_KEY } from '../src/sidepanel/theme';

const css = readFileSync('static/sidepanel.css', 'utf8');

describe('theme (spec §3)', () => {
  it('setting: system by default, light / dark kept, anything else → system', () => {
    expect(DEFAULT_SETTINGS.theme).toBe('system');
    expect(normalizeSettings({ theme: 'dark' }).theme).toBe('dark');
    expect(normalizeSettings({ theme: 'light' }).theme).toBe('light');
    expect(normalizeSettings({ theme: 'blue' }).theme).toBe('system');
    expect(normalizeSettings(undefined).theme).toBe('system');
  });
  it('resolution: system follows the OS, light / dark are fixed', () => {
    expect(resolveTheme('system', true)).toBe('dark');
    expect(resolveTheme('system', false)).toBe('light');
    expect(resolveTheme('light', true)).toBe('light');
    expect(resolveTheme('dark', false)).toBe('dark');
  });
  it('the header button sets the opposite of what is showing', () => {
    expect(flipTheme('dark')).toBe('light');
    expect(flipTheme('light')).toBe('dark');
  });
  it('no flash: the remembered theme is set before rendering; applyTheme remembers it', () => {
    const root = document.createElement('html');
    localStorage.setItem(THEME_LS_KEY, 'dark');
    expect(bootTheme(root)).toBe('dark');
    expect(root.dataset.theme).toBe('dark');
    applyTheme('light', root);
    expect(root.dataset.theme).toBe('light');
    expect(localStorage.getItem(THEME_LS_KEY)).toBe('light');
  });
  it('matchMedia change re-resolves only while the setting is system', () => {
    let listener: ((e: MediaQueryListEvent) => void) | null = null;
    const orig = globalThis.matchMedia;
    globalThis.matchMedia = (() => ({ matches: false, addEventListener: (_: string, f: typeof listener) => (listener = f), removeEventListener: () => (listener = null) })) as unknown as typeof matchMedia;
    try {
      let pref: 'system' | 'light' | 'dark' = 'system';
      const seen: string[] = [];
      const stop = followSystem(() => pref, (t) => seen.push(t));
      listener!({ matches: true } as MediaQueryListEvent);
      pref = 'light';
      listener!({ matches: false } as MediaQueryListEvent);
      expect(seen).toEqual(['dark']);
      stop();
      expect(listener).toBeNull();
    } finally {
      globalThis.matchMedia = orig;
    }
  });
});

describe('Terra tokens and fonts (spec §2)', () => {
  const block = (sel: string) => css.slice(css.indexOf(sel), css.indexOf('}', css.indexOf(sel)));
  it('every token has a light and a dark value', () => {
    const want: Record<string, [string, string]> = {
      s100: ['#f5f0e8', '#1c1915'], s200: ['#ebe3d6', '#26221d'], hover: ['#f0e9df', '#221e1a'], line: ['#d6cbb9', '#3d362e'],
      ink: ['#2a241e', '#f1ebe1'], muted: ['#6b5f52', '#b3a796'], clay: ['#9c4f30', '#d4815a'], 'clay-soft': ['#ead5c6', '#553a2b'],
      moss: ['#5f6b4a', '#9aa67c'], ochre: ['#c8963e', '#d9a957'],
    };
    const light = block(':root[data-theme="light"]'), dark = block(':root[data-theme="dark"]');
    for (const [k, [l, d]] of Object.entries(want)) {
      expect(light).toContain(`--${k}: ${l};`);
      expect(dark).toContain(`--${k}: ${d};`);
    }
  });
  it('fonts are bundled files with swap, never Google', () => {
    for (const f of ['fraunces-latin-400', 'fraunces-latin-500', 'dm-sans-latin-400', 'dm-sans-latin-600']) expect(css).toContain(`url(fonts/${f}-normal.woff2)`);
    expect(css.match(/font-display: swap/g)?.length).toBe(4);
    expect(css).not.toMatch(/googleapis|gstatic|@import/);
  });
  it('reduced motion turns every duration to 0', () => {
    expect(css).toMatch(/prefers-reduced-motion: reduce[\s\S]*transition-duration: 0ms !important/);
  });
});

describe('Holding (spec §5)', () => {
  const trade = (o: Partial<UserTrade> = {}): UserTrade => ({ id: 'u1', chain: 'solana', pair: 'P1', symbol: 'FLOAT/SOL', entry: 0.001, entryT: 1, sold: [], undo: null, ...o });
  it('chain short names: ETH, ARB, AVAX, POL, Robin; others as is', () => {
    expect(['ethereum', 'arbitrum', 'avalanche', 'polygon', 'robinhood', 'solana', 'base', 'bsc'].map(chainShortName))
      .toEqual(['ETH', 'ARB', 'AVAX', 'POL', 'Robin', 'Solana', 'Base', 'BSC']);
  });
  it('a card: pair, due rule label, P/L if closed now, entry / stop in the chosen unit, sold n/9; n up / n down by sign', () => {
    const m = holdingCards([
      { trade: trade({ supply: 1e9, sold: [{ t: 2, px: 0.002 }] }), state: { pending: 'sell1', price: 0.0015, at: 3 } },
      { trade: trade({ id: 'u2', chain: 'ethereum', symbol: 'PEPE/WETH' }), state: { pending: 'stop', price: 0.0004, at: 3 } },
      { trade: trade({ id: 'u3', symbol: 'NEW/SOL' }), state: null },
    ], 'mcap', 0.5, 0.005);
    expect(m.up).toBe(1);
    expect(m.down).toBe(1);
    const [a, b, c] = m.cards;
    expect(a).toMatchObject({ pair: 'FLOAT/SOL', chain: 'Solana', action: { text: 'Sell 10%', tone: 'moss' }, entry: '$1M', stop: '$500K', sold: 1, url: 'https://dexscreener.com/solana/P1' });
    expect(a.pl.tone).toBe('moss');
    expect(a.pl.text).toMatch(/^\+\d+\.\d%$/);
    expect(b).toMatchObject({ chain: 'ETH', action: { text: 'Stop Hit', tone: 'clay' }, entry: '0.00100', stop: '0.000500' });
    expect(b.pl.text).toMatch(/^−\d+\.\d%$/);
    expect(c).toMatchObject({ action: null, pl: { text: '–', tone: 'muted' }, sign: 0 });
    expect(holdingCards([{ trade: trade(), state: { pending: 'sellAll', price: 0.001, at: 1 } }], 'price', 0.5, 0.005).cards[0].action).toEqual({ text: 'Sell All', tone: 'clay' });
  });
});

describe('Watching (spec §5)', () => {
  const w = (id: string, o: Partial<WatchItem> = {}): WatchItem => ({
    id, chain: 'solana', pair: `P${id}`, token: 't', symbol: id, name: `${id}/SOL`, created: 1, setup: true,
    last: 0.001, ch24: null, safe: 'pass', safeNote: '', status: '', hot: false, lastSetup: null, checked: 1, addedAt: 1,
    sig: 'wait', buyBelow: null, deep: false, supply: 1e9, ...o,
  });
  const list = [
    w('FAR', { buyBelow: 0.0008 }),
    w('NEAR', { buyBelow: 0.00096 }),
    w('ENTRY', { sig: 'entry', last: 0.000731 }),
    w('NEW', { sig: null, checked: null }),
    w('DEEP', { buyBelow: 0.0009, deep: true }),
    w('BAD', { sig: 'incomplete' }),
    w('YOUNG', { safe: 'fail', safeNote: 'Pool < 4d, Liq < $5K' }),
    w('OLD', { safe: 'fail', safeNote: 'อายุ pool' }),
    w('ROBIN', { chain: 'robinhood', sig: 'entry' }),
  ];
  it('groups: Ready to buy (Entry, then must fall ≤ 5% to Buy below) · Waiting closest first, then 3d drop > 50% / incomplete / checking · No trade with the first short reason', () => {
    const g = watchGroups(list, 'mcap');
    expect(g.ready.map((r) => [r.pair, r.chain, r.top.text, r.sub])).toEqual([
      ['ENTRY/SOL', 'Solana', 'Entry', 'MC $731K'], ['ROBIN/SOL', 'Robinhood', 'Entry', 'MC $1M'], ['NEAR/SOL', 'Solana', '−4.0%', 'Buy below $960K'],
    ]);
    expect(g.waiting.map((r) => [r.pair, r.top.text, r.sub])).toEqual([
      ['FAR/SOL', '−20.0%', 'Buy below $800K'],
      ['NEW/SOL', 'Checking', ''],
      ['DEEP/SOL', '3d drop > 50%', ''],
      ['BAD/SOL', 'Incomplete data', ''],
    ]);
    expect(g.waiting.find((r) => r.pair === 'DEEP/SOL')!.top.tone).toBe('muted');
    expect(g.no.map((r) => [r.pair, r.top])).toEqual([['YOUNG/SOL', { text: 'Pool < 4d', tone: 'clay' }], ['OLD/SOL', { text: 'No trade', tone: 'clay' }]]);
    expect(watchGroups(list, 'price').ready[0].sub).toBe('0.000731');
  });

  describe('view', () => {
    const sent: unknown[] = [];
    beforeEach(() => {
      sent.length = 0;
      installChromeMock();
      (chrome.runtime as unknown as { sendMessage: (m: unknown) => Promise<unknown> }).sendMessage = async (m) => {
        sent.push(m);
        return { ok: true, data: { queued: 1, rejected: [] } };
      };
      S.state = { holdings: [], list, lastScan: null };
      S.group = 'waiting';
      S.addMsg = '';
    });

    it('Unwatch sits outside the row link, removes by id and never opens the pair', async () => {
      const v = watchingView({ refresh() {} });
      document.body.replaceChildren(v.root);
      const row = [...v.root.querySelectorAll<HTMLElement>('.wrow')].find((r) => r.textContent?.includes('NEAR/SOL'))!;
      const btn = row.querySelector<HTMLButtonElement>('button.unwatch')!;
      expect(btn.textContent).toBe('Unwatch');
      expect(btn.closest('a')).toBeNull();
      expect(row.querySelector('a')!.getAttribute('href')).toBe('https://dexscreener.com/solana/PNEAR');
      btn.click();
      await Promise.resolve();
      expect(sent).toEqual([{ type: 'wl:remove', id: 'NEAR' }]);
    });

    it('a data update keeps the typed text, focus, caret and the open group; counts and rows change', () => {
      const v = watchingView({ refresh() {} });
      document.body.replaceChildren(v.root);
      const input = v.root.querySelector<HTMLInputElement>('#links')!;
      input.value = 'dexscreener.com/solana/abc';
      input.dispatchEvent(new Event('input'));
      input.focus();
      input.setSelectionRange(5, 5);
      const openBefore = v.root.querySelector('.grp.open')!;
      S.state = { holdings: [], list: list.slice(0, 3), lastScan: 1 };
      v.update();
      expect(v.root.querySelector('#links')).toBe(input);
      expect(input.value).toBe('dexscreener.com/solana/abc');
      expect(document.activeElement).toBe(input);
      expect(input.selectionStart).toBe(5);
      expect(v.root.querySelector('.grp.open')).toBe(openBefore);
      expect((openBefore as HTMLElement).dataset.g).toBe('waiting');
      expect(v.root.querySelector('.title .right')!.textContent).toBe('3 of 50');
      expect(v.root.querySelector('.clear')!.classList.contains('show')).toBe(true);
    });

    it('one group open at a time; the header toggles and is remembered', async () => {
      const env = installChromeMock();
      const v = watchingView({ refresh() {} });
      const heads = v.root.querySelectorAll<HTMLButtonElement>('.g-head');
      heads[0].click();
      expect([...v.root.querySelectorAll('.grp.open')].map((g) => (g as HTMLElement).dataset.g)).toEqual(['ready']);
      expect(heads[0].getAttribute('aria-expanded')).toBe('true');
      heads[0].click();
      expect(v.root.querySelectorAll('.grp.open').length).toBe(0);
      await Promise.resolve();
      expect(env.store.watchGroup).toBe('none');
    });
  });
});

describe('Backtest (spec §5)', () => {
  const leg = (reason: string) => ({ idx: 0, px: 1, frac: 0.1, reason });
  const trade = (reasons: string[]) => ({ entryIdx: 0, exitIdx: 1, entryT: 0, exitT: 1, entryPx: 1, sl: 0.5, ret: 0.01, open: false, exits: [...reasons.map(leg), leg('moonbag')] });
  const report = (trades: ReturnType<typeof trade>[], over: Record<string, unknown> = {}) => ({
    bars: 960, from: 0, to: 1, tfSec: 900, legCostPct: 1.5, verdict: '', warnings: [],
    random: { meanAvgPct: -2.4, runs: 200, beatShare: 0.3 },
    results: [{ key: 'drop', short: '', name: '', trades, stats: { trades: trades.length, avgPct: 6.2, medianPct: -4.1, winRate: 0.357, avgEx5Pct: 1.8, profitFactor: 1.2, maxDDPct: 0, totalPct: 0 } }],
    ...over,
  }) as unknown as BacktestReport;
  const sample = [
    trade(['sell', 'sellAll']), trade(['sellAll']), trade(['sell', 'sellAll']),
    trade(Array(9).fill('sell')), trade(Array(9).fill('sell')),
    trade(['stop']), trade(['gap']),
  ];

  it('exit breakdown: the final exit of each trade (before the moonbag) as % of trades', () => {
    expect(exitBreakdown(report(sample), 50).map((e) => [e.label, e.pct, e.tone])).toEqual([
      ['Sold at floor', 43, 'clay'], ['Sold 10/10', 0, 'moss'], ['Sold 9/9', 29, 'moss'], ['Stop −50%', 29, 'clay'], ['Still open', 0, 'muted'],
    ]);
    expect(exitBreakdown(report([trade(['sell', 'eod'])]), 40).map((e) => e.pct)).toEqual([0, 0, 0, 0, 100]);
    expect(exitBreakdown(report([trade(Array(10).fill('sell'))]), 40).map((e) => e.pct)).toEqual([0, 100, 0, 0, 0]);
    expect(runStopPct(report(sample), 40)).toBe(50);
    expect(runStopPct(report([]), 40)).toBe(40);
  });
  it('"Average without best 5" only from 20 trades: 19 → no row, 20 → shown', () => {
    expect(EX5_MIN_TRADES).toBe(20);
    const labels = (n: number) => backtestRows(report(Array(n).fill(trade(['sellAll'])))).map((x) => x.label);
    expect(labels(19)).not.toContain('Average without best 5');
    expect(labels(20)).toContain('Average without best 5');
    expect(backtestRows(report(Array(20).fill(trade(['sellAll'])))).find((x) => x.label === 'Average without best 5')!.value).toBe('+1.8%');
  });
  it('"Average sale vs entry": the mean of sale fill / entry − 1 over every Sell 10% sale (not Floor, Stop, end of data)', () => {
    // entry 1.00: sales at 1.60 and 2.00 (+60%, +100%); entry 2.00: a sale at 2.50 (+25%) → mean +61.7%
    const withSales = (entryPx: number, legs: [string, number][]) => ({ ...trade([]), entryPx, exits: [...legs.map(([reason, px]) => ({ idx: 0, px, frac: 0.1, reason })), { idx: 0, px: 9, frac: 0.1, reason: 'moonbag' }] });
    const r = report([
      withSales(1, [['sell', 1.6], ['sell', 2.0], ['sellAll', 1.3]]),
      withSales(2, [['sell', 2.5], ['eod', 3]]),
      withSales(1, [['stop', 0.4]]),
    ]);
    expect(avgSaleVsEntry(r.results[0].trades)).toBeCloseTo((0.6 + 1.0 + 0.25) / 3, 12);
    const row = backtestRows(r).find((x) => x.label === 'Average sale vs entry')!;
    expect([row.value, row.tone]).toEqual(['+61.7%', 'moss']);
    expect(backtestRows(r).map((x) => x.label).indexOf('Average sale vs entry')).toBe(backtestRows(r).map((x) => x.label).indexOf('Average per trade') + 1);
    // no sales at all → "–"
    const none = backtestRows(report([withSales(1, [['stop', 0.4]])])).find((x) => x.label === 'Average sale vs entry')!;
    expect(none.value).toBe('–');
    expect(avgSaleVsEntry([])).toBeNull();
  });
  it('rows, the few-trades warning, days and the cost note', () => {
    const r = report(sample);
    expect(backtestRows(r).map((x) => [x.label, x.value, x.tone])).toEqual([
      ['Trades', '7', null], ['Winning trades', '36%', null], ['Average per trade', '+6.2%', 'moss'], ['Average sale vs entry', '0.0%', null],
      ['Median trade', '−4.1%', 'clay'], ['Once a day, no condition', '−2.4%', 'clay'], // 7 trades: no "without best 5" (v0.4.9)
    ]);
    expect(fewTradesNote(r)).toBe('7 trades. Needs 30 before it means much.');
    expect(fewTradesNote(report(Array(30).fill(trade(['sellAll']))))).toBeNull();
    expect(candleDays(r)).toBe('10 days of 15m candles');
    expect(costNote(r)).toBe('Costs 1.5% per buy or sell. Coins that died are not in the data, so results look better than real trading.');
  });
});

describe('Backtest view: follows the active tab', () => {
  const saved = (pair: string) => ({ at: Date.UTC(2026, 10, 28, 11, 42), symbol: 'FLOAT', chain: 'solana', pair, tfKey: '15m', latencyBars: 0, report: {
    bars: 960, from: 0, to: 1, tfSec: 900, legCostPct: 1.5, verdict: '', warnings: [], random: null,
    results: [{ key: 'drop', short: '', name: '', trades: [], stats: { trades: 0, avgPct: 0, medianPct: 0, winRate: 0, avgEx5Pct: null, profitFactor: null, maxDDPct: 0, totalPct: 0 } }],
  } }) as unknown as SavedBacktest;
  beforeEach(() => {
    installChromeMock();
    S.btRunning = false;
    S.btError = '';
  });
  it('no Dexscreener pair → "Open a pair on Dexscreener", no button', () => {
    S.pair = null;
    S.backtest = saved('PAIRAAAAAAAAAAAAAAAAAAAA');
    const v = backtestView({ refresh() {} });
    const shown = [...v.root.querySelectorAll<HTMLElement>('*')].filter((e) => !e.closest('[hidden]'));
    expect(shown.some((e) => e.textContent === 'Open a pair on Dexscreener')).toBe(true);
    expect(shown.some((e) => e.tagName === 'BUTTON')).toBe(false);
    expect(v.root.querySelector('.results')!.children.length).toBe(0);
  });
  it('the saved result shows only for its own pair; days come from that run', () => {
    S.pair = { chain: 'solana', pair: 'PAIRAAAAAAAAAAAAAAAAAAAA' };
    S.pairName = 'FLOAT/SOL';
    S.backtest = saved('pairaaaaaaaaaaaaaaaaaaaa');
    const v = backtestView({ refresh() {} });
    expect(v.root.querySelector('.pc-name')!.textContent).toBe('FLOAT/SOL');
    expect(v.root.querySelector('.pc-meta')!.textContent).toBe('Solana  10 days of 15m candles, from GeckoTerminal'); // older saves: no source
    expect(v.root.querySelector('button.fill')!.textContent).toBe('Backtest this pair');
    expect(v.root.querySelector('.results')!.textContent).toContain('0 trades. Needs 30 before it means much.');
    S.pair = { chain: 'solana', pair: 'OTHERBBBBBBBBBBBBBBBBBBB' };
    S.pairName = null;
    v.update();
    expect(v.root.querySelector('.pc-meta')!.textContent).toBe('Solana');
    expect(v.root.querySelector('.results')!.children.length).toBe(0);
    S.btRunning = true;
    v.update();
    expect(v.root.querySelector('button.fill')!.textContent).toBe('Reading the chart'); // v0.4.5: no progress yet
    expect(v.root.querySelector('button.fill')!.getAttribute('aria-busy')).toBe('true');
  });
});

describe('Settings (spec §5)', () => {
  const tg = { token: '••••••••3f2a', chatId: '-1003186953408', threadId: 4, ready: true, sendFromHere: true, status: { lastOkAt: null, lastError: null, lastErrorAt: null } };
  let sent: { type: string }[] = [];
  beforeEach(() => {
    const env = installChromeMock();
    sent = [];
    (chrome.runtime as unknown as { sendMessage: (m: { type: string }) => Promise<unknown> }).sendMessage = async (m) => {
      sent.push(m);
      if (m.type === 'tg:test') return { ok: false, error: 'HTTP 400 (api.telegram.org): Bad Request: message thread not found' };
      return { ok: true, data: tg };
    };
    void env;
    S.settings = normalizeSettings(undefined);
    S.tg = tg;
    S.test = 'idle';
    S.tgError = '';
  });
  const view = () => settingsView({ open() {}, refresh() {}, setTheme() {} });

  it('sections in order, Telegram last; Topic n under the chat id; no card opacity', () => {
    const v = view();
    expect([...v.root.querySelectorAll('section > h2')].map((x) => x.textContent)).toEqual(['Trading', 'Chart', 'Appearance', 'Backup', 'Telegram']);
    expect([...v.root.querySelectorAll('label')].map((x) => x.textContent)).toEqual(['Stop loss', 'Trading cost per buy or sell', 'Backup URL', 'Backup key', 'Bot token', 'Group chat ID']);
    expect(v.root.querySelector<HTMLInputElement>('#stop')!.value).toBe('50%');
    expect(v.root.querySelector<HTMLInputElement>('#token')!.type).toBe('password');
    expect(v.root.querySelector<HTMLInputElement>('#token')!.value).toBe('');
    expect(v.root.querySelector<HTMLInputElement>('#token')!.placeholder).toBe('••••••••3f2a');
    expect(v.root.querySelector('#chat')!.parentElement!.textContent).toContain('Topic 4');
    expect(v.root.textContent).toContain('This computer scans and sends. Turn it on for one only');
    expect(v.root.textContent).not.toMatch(/opacity/i);
    expect([...v.root.querySelectorAll('.links button')].map((b) => b.textContent)).toEqual(['Diagnostics', 'About']);
  });
  it('switches are role=switch with aria-checked; segmented controls are radiogroups', () => {
    const v = view();
    const sw = [...v.root.querySelectorAll('[role="switch"]')];
    expect(sw.map((s) => s.getAttribute('aria-label'))).toEqual(['Entry signals', 'Sell signals', 'Closed trades', 'Send from this computer', 'Warn when price reaches Buy below', 'Early RSI alerts', 'Repeat Stop and Sell all alerts']);
    expect(sw.every((s) => s.getAttribute('aria-checked') === 'true' || s.getAttribute('aria-checked') === 'false')).toBe(true);
    const groups = [...v.root.querySelectorAll('[role="radiogroup"]')];
    expect(groups.map((g) => [g.getAttribute('aria-label'), [...g.querySelectorAll('[role="radio"]')].map((r) => `${r.textContent}:${r.getAttribute('aria-checked')}`)])).toEqual([
      ['Show values as', ['Market cap:true', 'Price:false']],
      ['Theme', ['System:true', 'Light:false', 'Dark:false']],
    ]);
  });
  it('a data update never overwrites the chat id being typed', () => {
    const v = view();
    document.body.replaceChildren(v.root);
    const chat = v.root.querySelector<HTMLInputElement>('#chat')!;
    chat.focus();
    chat.value = '-100999';
    S.tg = { ...tg, chatId: '-1001' };
    v.update();
    expect(chat.value).toBe('-100999');
  });
  it('Send test message → Sending test message → the error in clay under it', async () => {
    const v = settingsView({ open() {}, refresh: () => v.update(), setTheme() {} });
    const btn = [...v.root.querySelectorAll('button')].find((b) => b.textContent === 'Send test message')!;
    btn.click();
    expect(btn.textContent).toBe('Sending test message');
    await new Promise((r) => setTimeout(r, 0));
    expect(btn.textContent).toBe('Send test message');
    const err = [...v.root.querySelectorAll('.note.clay')].at(-1)!; // Telegram is the last section
    expect(err.textContent).toBe('HTTP 400 (api.telegram.org): Bad Request: message thread not found');
    expect((err as HTMLElement).hidden).toBe(false);
  });
  it('Backup: masked URL / key, status line, Back up now and Restore with a confirm step', async () => {
    const bv = { set: true, fresh: false, paused: null, url: 'script.google.com/…/exec ••••x9Qa', key: '••••••••9f3a', status: { lastOkAt: null, lastError: null, lastErrorAt: null }, stale: false, changed: false };
    S.backup = bv;
    S.bkBusy = 'idle';
    S.bkConfirm = null;
    S.bkMsg = '';
    S.bkError = '';
    (chrome.runtime as unknown as { sendMessage: (m: { type: string }) => Promise<unknown> }).sendMessage = async (m) => {
      sent.push(m);
      if (m.type === 'backup:preview') return { ok: true, data: { savedAt: 5, summary: '12 trades, 3 closed, 25 watching, saved 30 Nov 14:20' } };
      if (m.type === 'backup:restore') return { ok: true, data: { trades: 2, closed: 1, watching: 4, watchFull: 0, tokenMissing: true } };
      return { ok: true, data: bv };
    };
    const v = settingsView({ open() {}, refresh: () => v.update(), setTheme() {} });
    const url = v.root.querySelector<HTMLInputElement>('#bk-url')!;
    const key = v.root.querySelector<HTMLInputElement>('#bk-key')!;
    expect(url.placeholder).toBe('script.google.com/…/exec ••••x9Qa');
    expect(key.type).toBe('password');
    expect(key.placeholder).toBe('••••••••9f3a');
    expect(key.parentElement!.textContent).toContain('Not backed up yet');
    const btn = (t: string) => [...v.root.querySelectorAll('button')].find((b) => b.textContent === t)!;
    expect(btn('Back up now').className).toBe('ghost outline');
    expect(v.root.querySelector<HTMLElement>('.bk-confirm')!.hidden).toBe(true);
    btn('Restore from backup').click();
    await new Promise((r) => setTimeout(r, 0));
    const box = v.root.querySelector<HTMLElement>('.bk-confirm')!;
    expect(box.hidden).toBe(false);
    expect(box.textContent).toContain('12 trades, 3 closed, 25 watching, saved 30 Nov 14:20');
    expect(sent.map((m) => m.type)).toEqual(['backup:preview']); // nothing changed before the confirm
    btn('Restore').click();
    await new Promise((r) => setTimeout(r, 0));
    expect(sent.at(-1)).toEqual({ type: 'backup:restore', savedAt: 5 });
    expect(box.hidden).toBe(true);
    expect(v.root.textContent).toContain('Restored 2 trades, 1 closed, 4 watching. Enter the bot token again');
    v.destroy?.();
  });
  it('Backup guard (v0.7.1): a fresh computer shows Restore first; Back up now with less data asks "Replace the backup …?" first', async () => {
    const bv = { set: true, fresh: true, paused: 'Press Restore or Back up now first', url: 'u', key: 'k', status: { lastOkAt: null, lastError: null, lastErrorAt: null }, stale: false, changed: false };
    S.backup = bv;
    S.bkBusy = 'idle';
    S.bkConfirm = null;
    S.bkReplace = null;
    const q = 'Replace the backup (12 trades, 3 closed, 25 watching) with 0 trades, 0 closed, 0 watching?';
    (chrome.runtime as unknown as { sendMessage: (m: { type: string; confirm?: boolean }) => Promise<unknown> }).sendMessage = async (m) => {
      sent.push(m);
      if (m.type === 'backup:now') return { ok: true, data: m.confirm ? { outcome: 'written', view: { ...bv, fresh: false, paused: null } } : { outcome: 'confirm', message: q, view: bv } };
      return { ok: true, data: bv };
    };
    const v = settingsView({ open() {}, refresh: () => v.update(), setTheme() {} });
    v.update();
    const btns = v.root.querySelector('.bk-btns')!;
    expect([...btns.children].filter((b) => b.tagName === 'BUTTON').map((b) => b.textContent)).toEqual(['Restore from backup', 'Back up now']);
    expect(v.root.querySelector('#bk-key')!.parentElement!.textContent).toContain('Press Restore or Back up now first');
    const btn = (t: string) => [...v.root.querySelectorAll('button')].find((b) => b.textContent === t)!;
    btn('Back up now').click();
    await new Promise((r) => setTimeout(r, 0));
    const box = v.root.querySelector<HTMLElement>('.bk-replace')!;
    expect(box.hidden).toBe(false);
    expect(box.textContent).toContain(q);
    btn('Replace').click();
    await new Promise((r) => setTimeout(r, 0));
    expect(sent.slice(-2)).toEqual([{ type: 'backup:now' }, { type: 'backup:now', confirm: true }]);
    expect(box.hidden).toBe(true);
    expect([...btns.children].filter((b) => b.tagName === 'BUTTON').map((b) => b.textContent)).toEqual(['Back up now', 'Restore from backup']);
    v.destroy?.();
  });
  it('stop loss input: "45%", "45", out of range clamped', () => {
    expect(parseStopPct('45%')).toBe(45);
    expect(parseStopPct(' 45 ')).toBe(45);
    expect(parseStopPct('5')).toBe(10);
    expect(parseStopPct('95%')).toBe(90);
    expect(parseStopPct('abc')).toBeNaN();
    expect(parseStopPct('')).toBeNaN();
  });
});

describe('motion (spec §6)', () => {
  it('one easing, the spec durations, only opacity / transform / colours / grid rows', () => {
    expect(css).toContain('--ease: cubic-bezier(.2, 0, 0, 1)');
    for (const [k, ms] of [['press', 120], ['color', 180], ['fade', 160], ['acc', 240], ['bar', 400]] as const) expect(css).toContain(`--t-${k}: ${ms}ms;`);
    const props = [...css.matchAll(/transition:\s*([^;]+);/g)].flatMap((m) => m[1].split(',').map((p) => p.trim().split(/\s+/)[0]));
    for (const p of props) expect(['var(--colors)', 'background-color', 'border-color', 'color', 'transform', 'filter', 'opacity', 'grid-template-rows', 'visibility']).toContain(p);
    expect(css).toMatch(/main\.fade \{ animation: fade-in var\(--t-fade\)/);
    expect(css).toMatch(/@keyframes fade-in \{ from \{ opacity: 0; \} to \{ opacity: 1; \} \}/);
  });
  it('focus ring 2 px clay, offset 2, :focus-visible only', () => {
    expect(css).toContain(':focus-visible { outline: 2px solid var(--clay); outline-offset: 2px; }');
    expect(css).toContain(':focus { outline: none; }');
  });
});

// ---------- moved from the popup tests (the data is the same; only the rendering changed) ----------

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

describe('shell (spec §4)', () => {
  beforeEach(() => {
    S.tab = 'watching';
    S.state = { holdings: [], list: [], lastScan: Date.UTC(2026, 10, 28, 7, 15) };
    S.settings = normalizeSettings({ stopPct: 45 });
  });
  it('tabs with counts, the selected one marked; Telegram on only when set up and sending from here; footer', () => {
    S.tg = { token: 'x', chatId: '-1', threadId: null, ready: true, sendFromHere: false, status: { lastOkAt: null, lastError: null, lastErrorAt: null } };
    const sh = buildShell({ pick() {}, flipTheme() {} });
    expect([...sh.root.querySelectorAll('.tab')].map((t) => t.textContent)).toEqual(['Holding 0', 'Watching 0', 'Backtest', 'Settings']);
    expect(sh.root.querySelector('.tab[aria-selected="true"]')!.textContent).toBe('Watching 0');
    expect(sh.root.querySelector('.tg')!.textContent).toBe('Telegram off');
    expect(sh.root.querySelector('button.icon')!.getAttribute('aria-label')).toBe('Switch theme');
    expect(sh.root.querySelector('footer')!.textContent).toMatch(/^Last scan \d{2}:\d{2}Scan nowStop 45%$/);
    S.tg = { ...S.tg, sendFromHere: true };
    sh.update();
    expect(sh.root.querySelector('.tg')!.textContent).toBe('Telegram on');
    expect(sh.root.querySelector('.dot.on')).not.toBeNull();
  });
});

describe('rendered text: no emoji, no ALL-CAPS, long text only in About', () => {
  it('every page', () => {
    installChromeMock();
    const w = (id: string, o: Partial<WatchItem>): WatchItem => ({ id, chain: 'solana', pair: `P${id}`, token: 't', symbol: id, name: `${id}/SOL`, created: 1, setup: true, last: 0.001, ch24: null, safe: 'pass', safeNote: '', status: '', hot: false, lastSetup: null, checked: 1, addedAt: 1, sig: 'wait', buyBelow: 0.0009, deep: false, supply: 1e9, ...o });
    S.state = {
      holdings: [{ trade: { id: 'u1', chain: 'solana', pair: 'P1', symbol: 'FLOAT/SOL', entry: 0.001, entryT: 1, sold: [{ t: 2, px: 0.002 }], undo: null }, state: { pending: 'sellAll', price: 0.0009, at: 1 } }],
      list: [w('A', { sig: 'entry' }), w('B', {}), w('C', { safe: 'fail', safeNote: 'Pool < 4d' })],
      lastScan: 1,
    };
    S.settings = normalizeSettings(undefined);
    S.tg = null;
    S.pair = null;
    const pages = [holdingView(), watchingView({ refresh() {} }), backtestView({ refresh() {} }), settingsView({ open() {}, refresh() {}, setTheme() {} }), subPageView('diag', { back() {}, refresh() {} })];
    const shell = buildShell({ pick() {}, flipTheme() {} });
    for (const el of [shell.root, ...pages.map((p) => p.root)]) {
      const t = el.textContent ?? '';
      expect(t).not.toMatch(/\p{Extended_Pictographic}/u);
      expect(t).not.toMatch(/[\u0E00-\u0E7F]/); // Thai explanations live in About only
      const words = t.replace(/[A-Z0-9]+\/[A-Z0-9]+/g, ''); // pair names are symbols
      expect((words.match(/\b[A-Z]{3,}\b/g) ?? []).filter((x) => !['RSI', 'ETH', 'ARB', 'AVAX', 'POL', 'BSC'].includes(x))).toEqual([]);
    }
    expect(pages[0].root.textContent).toContain('Sell All');
    expect(css).not.toMatch(/text-transform|box-shadow|gradient/);
    const about = subPageView('about', { back() {}, refresh() {} }).root.textContent ?? '';
    expect(about).toMatch(/survivorship/);
    expect(about).not.toMatch(/\p{Extended_Pictographic}/u);
  });
});
