// @vitest-environment happy-dom
// Chart overlay (skill .claude/skills/dexscreener-native-ui §3, §5, §7): the four table states render
// the exact strings, no emoji / ALL-CAPS anywhere, the badge appears when the chart iframe is missing.
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import type { FullResult } from '../src/background/analyze';
import { LAYOUT } from '../src/content/anchors';
import { chartShapes, errorModel, expandedRows, pastTradeShapes, PAST_TRADES_MAX, tableModel, type TableModel } from '../src/content/model';
import type { Trade } from '../src/core/backtest';
import type { SavedBacktest } from '../src/shared/backtestView';
import { BADGE_INSET, CARD_WIDTH, HOST_TAG, Overlay, placeTable } from '../src/content/overlay';
import { OVERLAY_CSS } from '../src/content/styles';
import { DEFAULT_OVERLAY } from '../src/core/settings';
import { analyze, cleanPair, world, type World } from './world';

const noop = { onWatch() {}, onBacktest() {}, onTf() {} };
const NUM = String.raw`\d+\.\d+`;

async function result(change: (w: World) => void = () => {}): Promise<FullResult> {
  const w = world();
  change(w);
  return (await analyze(w)).r;
}

/** rows as "label | value | extra" lines */
const lines = (m: TableModel) => m.rows.map((r) => [r.label, r.value, r.extra].filter((x) => x != null).join(' | '));

describe('table states (exact strings)', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
  });
  afterEach(() => vi.useRealTimers());

  it('Entry: 6 rows — setup + TF, entry price, stop, T1, next targets, safety', async () => {
    const r = await result();
    const m = tableModel(r);
    expect(m.state).toBe('entry');
    const L = lines(m);
    expect(L).toHaveLength(6);
    expect(L[0]).toBe('Entry | Pullback 5m');
    expect(L[1]).toMatch(new RegExp(`^Entry price \\| ${NUM}$`));
    expect(L[2]).toMatch(new RegExp(`^Stop \\| ${NUM} \\| −${NUM}%$`));
    expect(L[3]).toMatch(new RegExp(`^T1 \\| ${NUM} \\| \\+${NUM}%$`));
    expect(L[4]).toMatch(/^Next \| \+\d+% {2}\+\d+% {2}\+\d+%$/); // T2, T3, T4
    expect(L[5]).toBe('Safety | Passed');
    expect(m.rows[0].labelTone).toBe('up');
    expect(m.badge.map((b) => b.text).join('   ')).toMatch(new RegExp(`^Entry   Pullback 5m   Stop −${NUM}%$`));
  });

  it('Wait: ≤ 4 rows — the reason replaces the setup, price to watch, stop if entered', async () => {
    const r = await result((w) => { w.pair.priceChange = { h24: 620 }; });
    const m = tableModel(r);
    expect(m.state).toBe('wait');
    const L = lines(m);
    expect(L.length).toBeLessThanOrEqual(4);
    expect(L[0]).toBe('Wait | +620% 24h');
    expect(L[1]).toMatch(new RegExp(`^Watch \\| ${NUM} \\| (EMA20|VWAP)$`));
    expect(L[2]).toMatch(new RegExp(`^Stop if entered \\| ${NUM} \\| −${NUM}%$`));
    expect(L[3]).toBe('Safety | Passed');
    expect(m.rows[0].labelTone).toBe('wait');
  });

  it('No trade: 2 rows — the first failing check is the reason', async () => {
    const r = await result((w) => { w.pair.quoteToken = { address: 'JUP1', name: 'Jupiter', symbol: 'JUP' }; });
    const m = tableModel(r);
    expect(lines(m)).toEqual(['No trade | Quote JUP', 'Safety | 1 check failed']);
    expect(m.rows[0].labelTone).toBe('down');
  });

  it('No trade with several failures counts them', async () => {
    const r = await result((w) => {
      w.pair.quoteToken = { address: 'JUP1', name: 'Jupiter', symbol: 'JUP' };
      (w.pair.liquidity as Record<string, number>).usd = 3000;
    });
    expect(lines(tableModel(r))).toEqual(['No trade | Quote JUP', 'Safety | 3 checks failed']); // quote, liquidity, Liq / MC
  });

  it('Incomplete data: names the missing source, colored wait — never Entry', async () => {
    const r = await result((w) => { delete w.pair.quoteToken; });
    const m = tableModel(r);
    expect(m.state).toBe('incomplete');
    expect(lines(m)).toEqual(['Incomplete data | Quote', 'Safety | 1 unknown']);
    expect(m.rows[0].labelTone).toBe('wait');
    expect(r.chart?.setup).toBeTruthy(); // the chart has a setup — still not shown as Entry
  });

  it('Incomplete data when candles are missing', async () => {
    const r = await result((w) => { w.status.gt = 503; });
    expect(lines(tableModel(r))[0]).toBe('Incomplete data | Candles');
  });

  it('pool < 4 days → No trade', async () => {
    const young = await result((w) => { w.pair.pairCreatedAt = Date.now() - 3600_000; });
    expect(lines(tableModel(young))[0]).toBe('No trade | Pool < 4d');
  });

  it('unknown pool age → Incomplete data', async () => {
    const unknown = await result((w) => { delete w.pair.pairCreatedAt; });
    expect(lines(tableModel(unknown))[0]).toBe('Incomplete data | Pool age');
  });

  it('a failed background call → Incomplete data', () => {
    expect(lines(errorModel())).toEqual(['Incomplete data | Dexscreener']);
  });

  it('the rendered table and expanded view: no emoji, no ALL-CAPS, no sentences', async () => {
    const states = [
      await result(),
      await result((w) => { w.pair.priceChange = { h24: 620 }; }),
      await result((w) => { w.pair.quoteToken = { address: 'JUP1', name: 'Jupiter', symbol: 'JUP' }; }),
      await result((w) => { delete w.pair.quoteToken; }),
    ];
    for (const r of states) {
      const ov = new Overlay(noop);
      ov.set({ model: tableModel(r), full: r, fallback: true, expanded: true });
      const text = ov.element.innerText || ov.text;
      expect(text).not.toMatch(/\p{Extended_Pictographic}/u);
      const caps = (ov.text.match(/\b[A-Z]{3,}\b/g) ?? []).filter((w) => !['RSI', 'ATR', 'VWAP'].includes(w));
      expect(caps).toEqual([]);
      expect(ov.text).not.toMatch(/[฀-๿]/); // no Thai sentences in the overlay
      expect(ov.text).not.toMatch(/ · |→|financial advice/i);
      for (const row of [...tableModel(r).rows, ...expandedRows(r)]) {
        expect(`${row.value}`.split(/\s+/).filter(Boolean).length, row.value).toBeLessThanOrEqual(4);
      }
      ov.destroy();
    }
  });
});

describe('placement and fallback badge', () => {
  const view = { width: 1440, height: 900 };
  const rect = { top: 46, right: 1105, bottom: 585, width: 895, height: 539 };

  it('the table sits in the chart top-right: left of the price scale, below the toolbar', () => {
    expect(placeTable(rect, view, false)).toEqual({
      mode: 'table',
      top: 46 + LAYOUT.toolbar + LAYOUT.inset,
      right: 1440 - 1105 + LAYOUT.priceScale + LAYOUT.inset,
      maxHeight: 585 - LAYOUT.bottom - LAYOUT.inset - (46 + LAYOUT.toolbar + LAYOUT.inset),
    });
  });
  it('chart too small or scrolled away → badge; not found yet → hidden; given up → badge', () => {
    expect(placeTable({ ...rect, width: 280 }, view, false).mode).toBe('badge');
    expect(placeTable({ ...rect, top: -500, bottom: 39 }, view, false).mode).toBe('badge');
    expect(placeTable(null, view, false).mode).toBe('hidden');
    expect(placeTable(null, view, true).mode).toBe('badge');
  });

  it('the badge appears when the chart iframe is missing, one line, bottom-right', () => {
    const m: TableModel = { state: 'entry', rows: [{ label: 'Entry', value: 'Pullback 15m', labelTone: 'up' }], badge: [{ text: 'Entry', tone: 'up' }, { text: 'Pullback 15m' }, { text: 'Stop −3.4%', tone: 'down' }] };
    const ov = new Overlay(noop);
    ov.set({ model: m, anchor: null, fallback: true });
    expect(ov.mode).toBe('badge');
    expect(ov.text).toBe('EntryPullback 15mStop −3.4%');
    expect(document.querySelectorAll(HOST_TAG)).toHaveLength(1);
    ov.destroy();
  });

  it('with a placeable chart iframe it renders the table at the corner, and click / Escape expand / collapse it', () => {
    const iframe = document.createElement('iframe');
    iframe.id = 'tradingview_1';
    document.body.append(iframe);
    iframe.getBoundingClientRect = () => ({ ...rect, left: 210, x: 210, y: 46, toJSON() {} }) as DOMRect;
    Object.assign(window, { innerWidth: 1440, innerHeight: 900 });
    const ov = new Overlay(noop);
    ov.set({ model: errorModel(), anchor: iframe, opacity: 0.6 });
    expect(ov.mode).toBe('table');
    const box = ov.element.querySelector<HTMLElement>('.tbl')!;
    expect(box.style.top).toBe(`${46 + LAYOUT.toolbar + LAYOUT.inset}px`);
    expect(ov.element.style.getPropertyValue('--opacity')).toBe('0.6');
    box.click();
    expect(ov.state.expanded).toBe(true);
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    expect(ov.state.expanded).toBe(false);
    ov.destroy();
    iframe.remove();
  });

  describe('no layout shift on expand / collapse', () => {
    const geometry = (el: HTMLElement) => ({ top: el.style.top, right: el.style.right, bottom: el.style.bottom, width: el.style.width });

    it('chart corner: same top / right / width before and after expanding; it only grows downward', async () => {
      const iframe = document.createElement('iframe');
      document.body.append(iframe);
      iframe.getBoundingClientRect = () => ({ ...rect, left: 210, x: 210, y: 46, toJSON() {} }) as DOMRect;
      Object.assign(window, { innerWidth: 1440, innerHeight: 900 });
      vi.resetModules();
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
      const r = await result();
      vi.useRealTimers();
      const ov = new Overlay(noop);
      ov.set({ model: tableModel(r), full: r, anchor: iframe });
      const card = () => ov.element.querySelector<HTMLElement>('.tbl')!;
      const before = geometry(card());
      expect(before.width).toBe(`${CARD_WIDTH}px`);
      expect(before.bottom).toBe('');
      card().click();
      expect(ov.state.expanded).toBe(true);
      expect(geometry(card())).toEqual(before);
      card().click();
      expect(geometry(card())).toEqual(before);
      ov.destroy();
      iframe.remove();
    });

    it('badge: the expanded card keeps the badge\'s right / bottom edges and grows upward', () => {
      const ov = new Overlay(noop);
      ov.set({ model: errorModel(), anchor: null, fallback: true });
      const badge = ov.element.querySelector<HTMLElement>('.badge')!;
      expect([badge.style.right, badge.style.bottom]).toEqual([`${BADGE_INSET}px`, `${BADGE_INSET}px`]);
      badge.click();
      const card = ov.element.querySelector<HTMLElement>('.tbl')!;
      expect(geometry(card)).toEqual({ top: '', right: `${BADGE_INSET}px`, bottom: `${BADGE_INSET}px`, width: `${CARD_WIDTH}px` });
      ov.destroy();
    });

    it('fixed columns, reserved scrollbar gutter, buttons in fixed grids, no size / position transitions', () => {
      expect(OVERLAY_CSS).toMatch(/table-layout: fixed/);
      expect(OVERLAY_CSS).toMatch(/scrollbar-gutter: stable/);
      expect(OVERLAY_CSS).toMatch(/text-overflow: ellipsis/);
      expect(OVERLAY_CSS).not.toMatch(/transition|animation|flex-wrap: wrap|min-width|max-width/);
      const ov = new Overlay(noop);
      ov.set({ model: errorModel(), fallback: true, expanded: true });
      const acts = [...ov.element.querySelectorAll<HTMLElement>('.acts')];
      expect(acts.map((a) => a.className)).toEqual(['acts two', 'acts tfs']);
      expect(ov.element.querySelectorAll('col')).toHaveLength(3);
      ov.destroy();
    });

    it('long text is cut with … and kept whole in the title', () => {
      const ov = new Overlay(noop);
      ov.set({ model: { ...errorModel(), rows: [{ label: 'Incomplete data', value: 'A very long source name that does not fit' }] }, fallback: true, expanded: true });
      const td = ov.element.querySelector<HTMLElement>('td.v')!;
      expect(td.title).toBe('A very long source name that does not fit');
      ov.destroy();
    });
  });

  it('never two overlay hosts', () => {
    document.documentElement.appendChild(document.createElement(HOST_TAG)); // left by a reloaded copy
    const a = new Overlay(noop);
    a.set({ model: errorModel(), fallback: true });
    new Overlay(noop).set({ model: errorModel(), fallback: true });
    expect(document.querySelectorAll(HOST_TAG)).toHaveLength(1);
  });
});

describe('drawings', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
  });
  afterEach(() => vi.useRealTimers());

  it('Entry: arrow, entry, stop and targets in the chart unit; nothing for other states or with drawing off', async () => {
    const r = await result();
    const scaled = { ...r, chartScale: { unit: 'mcap-usd' as const, factor: 1e9 } };
    const shapes = chartShapes(scaled, 'entry', DEFAULT_OVERLAY);
    expect(shapes.map((s) => s.shape)).toEqual(['arrow_up', ...Array(5).fill('horizontal_ray')]);
    expect(shapes.map((s) => s.text ?? '')).toEqual(['', 'Entry', expect.stringMatching(/^Stop −/), ...[1, 2, 3].map((n) => expect.stringMatching(new RegExp(`^T${n} \\+\\d`)))]);
    expect(shapes[1].price).toBeCloseTo(r.chart!.plan!.entry * 1e9, 0);
    expect(shapes[3].price).toBeCloseTo(r.chart!.plan!.targets[0].price * 1e9, 0);
    expect(shapes.every((s) => s.time === r.chart!.barTime)).toBe(true);
    expect(chartShapes(scaled, 'entry', { ...DEFAULT_OVERLAY, targets: 't1' })).toHaveLength(4);
    const all = chartShapes(scaled, 'entry', { ...DEFAULT_OVERLAY, targets: 'all' });
    expect(all.map((s) => s.text).filter((x) => x?.startsWith('T'))).toHaveLength(8); // T1…T8
    expect(chartShapes(scaled, 'wait', DEFAULT_OVERLAY).every((x) => x.text?.startsWith('Watch'))).toBe(true); // Wait draws only the Watch line
    expect(chartShapes(scaled, 'no-trade', DEFAULT_OVERLAY)).toEqual([]);
    expect(chartShapes(scaled, 'entry', { ...DEFAULT_OVERLAY, draw: false })).toEqual([]);
    expect(chartShapes({ ...r, chartScale: null }, 'entry', DEFAULT_OVERLAY)).toEqual([]); // unit unknown → don't draw
  });

  it('Wait: a dashed wait-colored Watch line at the zone, only while price is above it', async () => {
    const r = await result((w) => { w.pair.priceChange = { h24: 620 }; });
    const scaled = { ...r, chartScale: { unit: 'price-usd' as const, factor: 1 } };
    expect(tableModel(scaled).state).toBe('wait');
    const zone = scaled.chart!.signal!.zoneTop;
    const above = { ...scaled, chart: { ...scaled.chart!, info: { ...scaled.chart!.info!, price: zone * 1.05 } } };
    const shapes = chartShapes(above, 'wait', DEFAULT_OVERLAY);
    expect(shapes).toHaveLength(1);
    expect(shapes[0]).toMatchObject({ shape: 'horizontal_ray', price: zone, text: expect.stringMatching(/^Watch (EMA20|VWAP)$/) });
    expect(shapes[0].overrides).toMatchObject({ linecolor: '#F7A600', textcolor: '#F7A600', linestyle: 2 });
    const below = { ...above, chart: { ...above.chart, info: { ...above.chart.info, price: zone * 0.97 } } };
    expect(chartShapes(below, 'wait', DEFAULT_OVERLAY)).toEqual([]);
    expect(chartShapes(above, 'wait', { ...DEFAULT_OVERLAY, draw: false })).toEqual([]);
    expect(chartShapes({ ...above, chartScale: null }, 'wait', DEFAULT_OVERLAY)).toEqual([]);
    // the state changes → the next drawing set has no Watch line (each draw replaces the previous one)
    expect(chartShapes(above, 'entry', DEFAULT_OVERLAY).some((x) => x.text?.startsWith('Watch'))).toBe(false);
    expect(chartShapes(above, 'no-trade', DEFAULT_OVERLAY)).toEqual([]);
  });

  it('expanded view: all of T1…T8 with R and %, stop after T1, trail stop, moonbag stop', async () => {
    const r = await result();
    const rows = expandedRows(r).map((x) => [x.label, x.value, x.extra].filter((v) => v != null).join(' | '));
    expect(rows.filter((x) => /^T\d /.test(x))).toHaveLength(8);
    expect(rows).toContainEqual(expect.stringMatching(/^T1 1\.5R 20% \| \d+\.\d+ \| \+\d+\.\d%$/));
    expect(rows).toContainEqual(expect.stringMatching(/^T8 25R 10% \| /));
    expect(rows).toContainEqual(expect.stringMatching(/^Stop after T1 \| /));
    expect(rows).toContainEqual(expect.stringMatching(/^Trail stop \| 3 ATR \| \u2212/));
    expect(rows).toContain('Moonbag 10% | Stop high | \u221250%');
    // the % column is fixed: big targets drop the decimal so nothing is cut (+723%, not +723.…)
    for (const x of expandedRows(r).filter((x) => /^T\d /.test(x.label))) expect(x.extra!.length).toBeLessThanOrEqual(6);
  });

  it('a drawing problem shows as "Chart lines unavailable" in the expanded view', async () => {
    const r = await result();
    expect(expandedRows(r, { drawIssue: 'timeout' }).some((x) => x.label === 'Chart lines unavailable')).toBe(true);
    expect(expandedRows(r, { drawIssue: null }).some((x) => x.label === 'Chart lines unavailable')).toBe(false);
  });
});

describe('past trades on the chart (backtest markers)', () => {
  const trade = (k: number, ret: number, open = false): Trade => ({
    signalIdx: k, entryIdx: k + 1, exitIdx: k + 3, entryT: 1000 + k * 900, exitT: 1000 + (k + 2) * 900, entryPx: 2, sl: 1.9,
    ret, r: ret / 0.08, open, exits: [{ idx: k + 3, px: 2 * (1 + ret), frac: 1, reason: ret > 0 ? 'trail' : 'stop' }],
  });
  const saved = (trades: Trade[], tfKey: SavedBacktest['tfKey'] = '15m'): SavedBacktest => ({
    at: 0, symbol: 'X', chain: 'solana', pair: 'P', tfKey, latencyBars: 0,
    report: { bars: 300, from: 0, to: 0, tfSec: 900, legCostPct: 1.5, results: [{ key: 'ladder', short: '', name: '', stats: {} as never, trades }], random: null, verdict: '', warnings: [] },
  });
  const on = { ...DEFAULT_OVERLAY, pastTrades: true };

  it('off by default', () => {
    expect(DEFAULT_OVERLAY.pastTrades).toBe(false);
    expect(pastTradeShapes(saved([trade(1, 0.12)]), '15m', 1, DEFAULT_OVERLAY)).toEqual([]);
  });

  it('a gray arrow up at each entry, an arrow down at the exit — green on a net win, red on a loss — labelled with the net result only', () => {
    const sh = pastTradeShapes(saved([trade(1, 0.12), trade(10, -0.034)]), '15m', 1e6, on);
    expect(sh.map((x) => x.shape)).toEqual(['arrow_up', 'arrow_down', 'arrow_up', 'arrow_down']);
    expect(sh[0]).toMatchObject({ time: 1900, price: 2e6, overrides: { arrowColor: '#787B86', showLabel: false } });
    expect(sh[0].text).toBeUndefined();
    expect(sh[1]).toMatchObject({ time: 1000 + 3 * 900, text: '+12%', overrides: { arrowColor: '#089981' } });
    expect(sh[1].price).toBeCloseTo(2.24e6, 0);
    expect(sh[3]).toMatchObject({ text: '\u22123.4%', overrides: { arrowColor: '#F23645' } });
    for (const x of sh) if (x.text) expect(x.text).toMatch(/^[+\u2212]\d+(\.\d)?%$/);
  });

  it('at most the latest 20 trades; a trade still open at the end has no exit marker', () => {
    const many = Array.from({ length: 30 }, (_, k) => trade(k * 5, 0.05));
    const sh = pastTradeShapes(saved(many), '15m', 1, on);
    expect(sh.filter((x) => x.shape === 'arrow_up')).toHaveLength(PAST_TRADES_MAX);
    expect(sh[0].time).toBe(many[10].entryT);
    expect(pastTradeShapes(saved([trade(1, 0.05, true)]), '15m', 1, on).map((x) => x.shape)).toEqual(['arrow_up']);
  });

  it('only when the chart shows the backtest\'s timeframe and its unit is known', () => {
    expect(pastTradeShapes(saved([trade(1, 0.12)]), '5m', 1, on)).toEqual([]);
    expect(pastTradeShapes(saved([trade(1, 0.12)]), null, 1, on)).toEqual([]);
    expect(pastTradeShapes(saved([trade(1, 0.12)]), '15m', null, on)).toEqual([]);
    expect(pastTradeShapes(null, '15m', 1, on)).toEqual([]);
  });
});

describe('content script: one overlay, page DOM only through anchors.ts', () => {
  it('a second copy of the script does not start while the first is alive', async () => {
    const { claimInstance } = await import('../src/content/guard');
    const win: Record<string, unknown> = {};
    let firstAlive = true;
    expect(claimInstance(win, () => firstAlive)).toBe(true);
    expect(claimInstance(win, () => true)).toBe(false);
    firstAlive = false; // extension reloaded → the old copy's context is gone
    expect(claimInstance(win, () => true)).toBe(true);
  });

  it('Dexscreener selectors and global names live only in src/content/anchors.ts', () => {
    const dirs = ['src/content', 'src/page'];
    const files = dirs.flatMap((d) => readdirSync(d).map((f) => join(d, f))).filter((f) => f.endsWith('.ts') && !f.endsWith('anchors.ts'));
    for (const f of files) {
      const src = readFileSync(f, 'utf8');
      const queries = src.match(/querySelector\w*\([^)]*\)/g) ?? [];
      // allowed: our own overlay host / the old panel tag
      expect(queries.every((q) => /HOST_TAG|'\.tbl'|'\.badge'/.test(q)), `${f}: ${queries.join(', ')}`).toBe(true);
      expect(src, f).not.toMatch(/tradingview_|tradingViewApi|tvWidget|MutationObserver|innerHTML/);
    }
  });

  it('the old floating panel is gone', () => {
    expect(readdirSync('src/content')).not.toContain('panel.ts');
    const { OVERLAY_CSS } = { OVERLAY_CSS: readFileSync('src/content/styles.ts', 'utf8').split('`')[1] };
    expect(OVERLAY_CSS).not.toMatch(/box-shadow\s*:|gradient\(|blur\(|monospace/);
    expect(OVERLAY_CSS).toMatch(/border-radius: 2px/);
    const pair = cleanPair();
    expect(pair).toBeTruthy();
  });
});
