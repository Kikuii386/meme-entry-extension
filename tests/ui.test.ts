// @vitest-environment happy-dom
// Chart overlay (skill .claude/skills/dexscreener-native-ui §3, §5, §7): the four table states render
// the exact strings, no emoji / ALL-CAPS anywhere, the badge appears when the chart iframe is missing.
import { TOKENS } from '../src/content/tokens';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import type { FullResult } from '../src/background/analyze';
import { LAYOUT } from '../src/content/anchors';
import { chartShapes, errorModel, expandedActions, expandedRows, tableModel, topActions, type TableModel } from '../src/content/model';
import type { UserTrade } from '../src/shared/trades';
import { BADGE_INSET, CARD_WIDTH, HOST_TAG, Overlay, placeTable } from '../src/content/overlay';
import { OVERLAY_CSS } from '../src/content/styles';
import { DEFAULT_OVERLAY } from '../src/core/settings';
import { analyze, cleanPair, liveCandles, world, type World } from './world';

const noop = { onAction() {}, onToggle() {} };
const NUM = String.raw`\d+\.\d+`;
/** a market cap as the card shows it: $1.24M */
const MC = String.raw`\$\d+(?:\.\d+)?[KMBT]?`;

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

  it('Entry: Drop 15m, entry price, 3d / 24h, safety', async () => {
    const r = await result();
    const m = tableModel(r);
    expect(m.state).toBe('entry');
    const L = lines(m);
    expect(L[0]).toBe('Entry | Drop 15m');
    expect(L[1]).toMatch(new RegExp(`^Entry MC \\| ${MC}$`)); // market cap by default
    expect(L[2]).toMatch(new RegExp(`^3d / 24h \\| −${NUM}% \\| −${NUM}%$`));
    expect(L[3]).toMatch(new RegExp(`^Stop \\| ${MC} \\| −50%$`));
    expect(L[4]).toMatch(/^Sell 10% \| RSI ≥ 80 \| now \d+$/);
    expect(L[5]).toBe('Safety | Passed');
    expect(L).toHaveLength(6);
    expect(m.rows[0].labelTone).toBe('up');
    expect(m.badge.map((b) => b.text).join('   ')).toBe('Entry   Drop 15m');
  });

  it('Wait: ≤ 4 rows — 24h change, Buy below with distance, 3d / 24h, safety', async () => {
    const r = await result((w) => { w.candles = liveCandles(null); });
    const m = tableModel(r);
    expect(m.state).toBe('wait');
    const L = lines(m);
    expect(L.length).toBeLessThanOrEqual(4);
    expect(L[0]).toMatch(new RegExp(`^Wait \\| 24h [+−]?${NUM}%$`));
    expect(L[1]).toMatch(new RegExp(`^Buy below \\| ${MC} \\| −${NUM}%$`));
    expect(L[2]).toMatch(new RegExp(`^3d / 24h \\| [+−]?${NUM}% \\| [+−]?${NUM}%$`));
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
    expect(r.chart?.entry).toBe(true); // the chart has a Drop signal — still not shown as Entry
  });

  it('Incomplete data when candles are missing', async () => {
    const r = await result((w) => { w.candles = null; });
    expect(lines(tableModel(r))).toEqual(['Incomplete data | Candles', expect.stringMatching(/^MC \| \$/), 'Safety | Passed', 'Chart not loaded | ']);
    expect(tableModel(r).badge.map((b) => b.text)).toEqual(['Incomplete data', 'Chart not loaded']);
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
    expect(lines(errorModel())).toEqual(['Incomplete data | Dexscreener', 'Dexscreener not answering | ']);
  });

  it('the rendered table and expanded view: no emoji, no ALL-CAPS, no sentences', async () => {
    const states = [
      await result(),
      await result((w) => { w.candles = liveCandles(null); }),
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
    const m: TableModel = { state: 'entry', rows: [{ label: 'Entry', value: 'Drop 15m', labelTone: 'up' }], badge: [{ text: 'Entry', tone: 'up' }, { text: 'Drop 15m' }, { text: 'Stop −50%', tone: 'down' }], shortcut: null };
    const ov = new Overlay(noop);
    ov.set({ model: m, anchor: null, fallback: true });
    expect(ov.mode).toBe('badge');
    expect(ov.text).toBe('EntryDrop 15mStop −50%');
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
      expect(OVERLAY_CSS).toMatch(/\.acts\.one \{ grid-template-columns: 1fr;/);
      expect(OVERLAY_CSS).toMatch(/\.acts\.three \{ grid-template-columns: repeat\(3, 1fr\);/);
      expect(ov.element.querySelectorAll('col')).toHaveLength(3);
      ov.destroy();
    });

    it('long text is cut with … and has no title', () => {
      const ov = new Overlay(noop);
      ov.set({ model: { ...errorModel(), rows: [{ label: 'Incomplete data', value: 'A very long source name that does not fit' }] }, fallback: true, expanded: true });
      const td = ov.element.querySelector<HTMLElement>('td.v')!;
      expect(td.textContent).toBe('A very long source name that does not fit');
      expect(td.hasAttribute('title')).toBe(false);
      expect(OVERLAY_CSS).toMatch(/text-overflow: ellipsis/);
      ov.destroy();
    });

    it('the card is 320 px wide, 13 / 20 px type, and no element in it has a title (no tooltips on Dexscreener)', async () => {
      expect(CARD_WIDTH).toBe(320);
      expect(OVERLAY_CSS).toMatch(/font: 13px\/20px/);
      vi.resetModules();
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
      const r = await result();
      vi.useRealTimers();
      const ov = new Overlay(noop);
      ov.set({ model: tableModel(r), full: r, fallback: true, expanded: true, note: 'Watchlist full' });
      expect(ov.element.querySelectorAll('[title]')).toHaveLength(0);
      [...ov.element.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === 'Entered')!.click();
      const input = ov.element.querySelector('.acts.edit input')!;
      expect(input.getAttribute('aria-label')).toBe('Entry MC');
      expect(ov.element.querySelectorAll('[title]')).toHaveLength(0);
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

  const CTX = { barTimes: [] as number[], showClosed: false, closedHere: [] };

  it('Entry: one thick green "Buy now" at the Buy below price in the chart unit, no Entry or Stop line (v0.8.6); nothing with drawing off or unit unknown', async () => {
    const r = await result();
    const scaled = { ...r, chartScale: { unit: 'mcap-usd' as const, factor: 1e9 } };
    const shapes = chartShapes(scaled, 'entry', DEFAULT_OVERLAY, CTX);
    expect(shapes.map((s) => [s.key, s.shape, s.text])).toEqual([['line:buynow', 'horizontal_line', 'Buy now']]);
    expect(shapes[0].price).toBeCloseTo(r.chart!.drop!.buyBelow * 1e9, 0);
    expect(shapes[0].overrides).toMatchObject({ linecolor: TOKENS.up, textcolor: TOKENS.up, linestyle: 0, linewidth: 3 });
    expect(chartShapes(scaled, 'no-trade', DEFAULT_OVERLAY, CTX)).toEqual([]);
    expect(chartShapes(scaled, 'entry', { ...DEFAULT_OVERLAY, draw: false }, CTX)).toEqual([]);
    expect(chartShapes({ ...r, chartScale: null }, 'entry', DEFAULT_OVERLAY, CTX)).toEqual([]);
  });

  it('3-day drop of more than 50%: Wait "3d drop > 50%", no Entry, no Buy below row or line', async () => {
    const r = await result((w) => { w.candles = liveCandles(0.4); });
    expect(r.chart!.drop).toMatchObject({ tooDeep: true, hit: false });
    const m = tableModel(r);
    expect(m.state).toBe('wait');
    const L = lines(m);
    expect(L[0]).toBe('Wait | 3d drop > 50%');
    expect(L.some((x) => x.startsWith('Buy below'))).toBe(false);
    expect(L[1]).toMatch(/^3d \/ 24h \| −/);
    const scaled = { ...r, chartScale: { unit: 'price-usd' as const, factor: 1 } };
    expect(chartShapes(scaled, 'wait', DEFAULT_OVERLAY, CTX)).toEqual([]);
  });

  it('Wait: a dashed wait-colored Buy below line (no Watch EMA20 / VWAP line any more)', async () => {
    const r = await result((w) => { w.candles = liveCandles(null); });
    const scaled = { ...r, chartScale: { unit: 'price-usd' as const, factor: 1 } };
    const shapes = chartShapes(scaled, 'wait', DEFAULT_OVERLAY, CTX);
    expect(shapes).toHaveLength(1);
    expect(shapes[0]).toMatchObject({ key: 'line:buy', shape: 'horizontal_line', text: 'Buy below', price: r.chart!.drop!.buyBelow });
    expect(shapes[0].overrides).toMatchObject({ linecolor: '#F7A600', textcolor: '#F7A600', linestyle: 2, linewidth: 1 });
  });

  it('expanded view: the six filters and the data sources', async () => {
    const r = await result();
    const rows = expandedRows(r).map((x) => [x.label, x.value, x.extra].filter((v) => v != null && v !== '').join(' | '));
    for (const name of ['Coin type', 'Quote', 'Pool age', 'Liquidity', 'Liq / MC', 'Sells 24h']) expect(rows.some((x) => x.startsWith(name))).toBe(true);
    expect(rows).toContainEqual(expect.stringMatching(/^Candles 15m \| Chart/));
    expect(rows.some((x) => x.startsWith('Trade'))).toBe(false); // no trade held
  });

  it('a drawing problem shows as "Chart lines unavailable" in the expanded view', async () => {
    const r = await result();
    expect(expandedRows(r, { drawIssue: 'timeout' }).some((x) => x.label === 'Chart lines unavailable')).toBe(true);
    expect(expandedRows(r, { drawIssue: null }).some((x) => x.label === 'Chart lines unavailable')).toBe(false);
  });
});

describe('holding card and buttons (v0.3 spec §5)', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
  });
  afterEach(() => vi.useRealTimers());

  /** a trade entered one hour ago at the current price */
  const held = (over: Partial<UserTrade> = {}): UserTrade => {
    const cs = liveCandles();
    return { id: 'u1', chain: 'solana', pair: 'P', symbol: 'JOB', entry: cs.at(-1)!.c, entryT: (cs.at(-1)!.t - 3600) * 1000, sold: [], undo: { kind: 'entered' }, ...over };
  };
  const holding = async (over: Partial<UserTrade> = {}, change: (w: World) => void = () => {}) => {
    const w = world();
    change(w);
    return (await analyze(w, undefined, held(over))).r;
  };

  it('Holding: Sold n/10 (n/9 once the capital is back), entry, stop, next sell with RSI now, safety — and the shortcut is Sold 10%', async () => {
    const r = await holding();
    const m = tableModel(r);
    expect(m.state).toBe('holding');
    const L = lines(m);
    expect(L[0]).toBe('Holding | Sold 0/10'); // 10 parts for sale until the capital is back (v0.6.0)
    expect(L[1]).toMatch(new RegExp(`^Entry MC \\| ${MC}$`));
    expect(L[2]).toMatch(new RegExp(`^Stop \\| ${MC} \\| −50%$`));
    expect(L[3]).toMatch(/^Next sell \| RSI ≥ 80 \| now \d+$/);
    expect(L[4]).toBe('Safety | Passed');
    expect(L.some((x) => x.startsWith('Floor'))).toBe(false);
    expect(topActions(r, 'holding')).toEqual([{ action: 'sold', disabled: false }, { action: 'closed' }]);
  });

  it('Floor appears once a part was sold: entry + half of the first gain, never below entry', async () => {
    // sold now: the last closed bar (at the entry price) closed before the sale, so no Sell All
    const entry = held().entry;
    const belowM = tableModel(await holding({ sold: [{ t: Date.now(), px: entry * 0.9 }] }));
    const below = lines(belowM);
    // the forming bar's low is just under the floor (= entry): the ochre warning line, not yet Sell All (v0.4.6)
    expect(below[0]).toMatch(/^Floor reached \| Sold 1\/10 \| closes \d\d:\d\d$/);
    expect(belowM.rows[0].labelTone).toBe('wait');
    expect(below[3]).toBe(`Floor | ${below[1].split(' | ')[1]}`); // first sale below entry → floor = entry
    const r = { ...(await holding({ sold: [{ t: Date.now(), px: entry * 1.6 }] })), displayUnit: 'price' as const };
    const L = lines(tableModel(r));
    const sameAsEntry = lines(tableModel({ ...r, trade: { ...r.trade!, entry: entry * 1.3, sold: [] } }))[1].split(' | ')[1];
    expect(L[3]).toBe(`Floor | ${sameAsEntry}`); // first sale at entry × 1.6 → floor at entry × 1.3
  });

  it('a rule that applies replaces the first row: Sell 10% (up) → Sold 10%; Sell All / Stop Hit (down) → Closed', async () => {
    const r = await holding();
    const withPending = (kind: 'sell1' | 'sellAll' | 'stop') => tableModel({ ...r, exit: { ...r.exit!, pending: { kind, t: r.chart!.barTime! } } });
    const s1 = withPending('sell1');
    expect(s1.rows[0]).toMatchObject({ label: 'Sell 10%', labelTone: 'up', value: 'Sold 0/10', extra: expect.stringMatching(/^\d{2}:\d{2}$/) });
    expect(s1.shortcut).toBeNull(); // Holding's buttons come from topActions (Sold 10% + Closed)
    for (const [kind, word] of [['sellAll', 'Sell All'], ['stop', 'Stop Hit']] as const) {
      const m = withPending(kind);
      expect(m.rows[0]).toMatchObject({ label: word, labelTone: 'down' });
    }
    const nine = { ...r, trade: { ...r.trade!, sold: Array.from({ length: 9 }, () => ({ t: 1, px: 1 })) } };
    expect(topActions(nine, 'holding')).toEqual([{ action: 'sold', disabled: true }, { action: 'closed' }]); // all 9 sold
  });

  it('a held trade is still watched when a filter fails (its stop still applies) and the chart is fetched', async () => {
    const r = await holding({}, (w) => { (w.pair.liquidity as Record<string, number>).usd = 3000; });
    expect(tableModel(r).state).toBe('holding');
    expect(r.exit).not.toBeNull();
    expect(lines(tableModel(r)).at(-1)).toBe('Safety | Liq < $5K'); // the first failed reason (v0.8.7)
    expect(tableModel(r).rows.at(-1)!.valueTone).toBe('down');
  });

  it('shortcut per state: Wait → Watch / Unwatch, Entry → Entered, No trade → none', async () => {
    const wait = await result((w) => { w.candles = liveCandles(null); });
    expect(tableModel(wait).shortcut).toBe('watch');
    expect(tableModel({ ...wait, watchId: 'solana:P' }).shortcut).toBe('unwatch');
    vi.resetModules(); // a fresh API cache for the next chart
    expect(tableModel(await result()).shortcut).toBe('entered');
    vi.resetModules();
    expect(tableModel(await result((w) => { w.pair.quoteToken = { address: 'J', name: 'J', symbol: 'JUP' }; })).shortcut).toBeNull();
  });

  it('expanded buttons per state; Undo is off when there is nothing to undo; the trade\'s presses are listed', async () => {
    const r = await holding({ sold: [{ t: Date.now(), px: 0.9 }], undo: null });
    expect(expandedActions(r, 'holding')).toEqual([{ action: 'edit' }, { action: 'undo', disabled: true }]);
    const rows = expandedRows(r).map((x) => [x.label, x.value, x.extra].filter((v) => v != null && v !== '').join(' | '));
    expect(rows).toContainEqual(expect.stringMatching(new RegExp(`^Entered \\| ${MC} \\| \\d{2}:\\d{2}$`)));
    expect(rows).toContainEqual(expect.stringMatching(new RegExp(`^Sold 1 \\| ${MC} \\| \\d{2}:\\d{2}$`)));
    vi.resetModules();
    const wait = await result((w) => { w.candles = liveCandles(null); });
    expect(topActions(wait, 'wait').map((x) => x.action)).toEqual(['watch', 'entered']);
    expect(expandedActions(wait, 'wait')).toEqual([]);
    expect(topActions({ ...wait, watchId: 'solana:P' }, 'wait')[0].action).toBe('unwatch');
  });

  it('No trade and Incomplete data also show Watch and Entered under Safety (no Backtest on the card)', async () => {
    const noTrade = await result((w) => { w.pair.quoteToken = { address: 'J', name: 'J', symbol: 'JUP' }; });
    vi.resetModules();
    const incomplete = await result((w) => { delete w.pair.quoteToken; });
    for (const [r, state] of [[noTrade, 'no-trade'], [incomplete, 'incomplete']] as const) {
      const m = tableModel(r);
      expect(m.state).toBe(state);
      expect(topActions(r, state).map((x) => x.action)).toEqual(['watch', 'entered']);
      expect(expandedActions(r, state)).toEqual([]);
      const ov = new Overlay(noop);
      ov.set({ model: m, full: r, fallback: true, expanded: true });
      const labels = [...ov.element.querySelectorAll('.acts.end button')].map((x) => x.textContent);
      expect(labels).toEqual(['Watch', 'Entered']);
      expect(ov.text).not.toContain('Backtest');
      ov.destroy();
    }
  });

  it('Wait and Entry: Watch and Entered sit under Safety, before the card expands', async () => {
    const wait = await result((w) => { w.candles = liveCandles(null); });
    const pressed: string[] = [];
    const ov = new Overlay({ onAction: (a) => pressed.push(a), onToggle() {} });
    const iframe = document.createElement('iframe');
    document.body.append(iframe);
    iframe.getBoundingClientRect = () => ({ top: 46, right: 1100, bottom: 585, width: 890, height: 539, left: 210, x: 210, y: 46, toJSON() {} }) as DOMRect;
    Object.assign(window, { innerWidth: 1440, innerHeight: 900 });
    ov.set({ model: tableModel(wait), full: wait, anchor: iframe, expanded: false });
    const card = ov.element.querySelector<HTMLElement>('.tbl')!;
    expect(card.classList.contains('expanded')).toBe(false);
    const row = card.querySelector<HTMLElement>('.acts.end')!;
    expect(card.lastElementChild).toBe(row);
    expect([...row.querySelectorAll('button')].map((b) => b.textContent)).toEqual(['Watch', 'Entered']);
    row.querySelector('button')!.click();
    expect(pressed).toEqual(['watch']);
    expect(ov.state.expanded).toBe(false);
    ov.destroy();
    iframe.remove();
  });

  it('Holding: Sold 10% and Closed on the row under Safety; pressing them does not expand the card', async () => {
    const r = await holding();
    const pressed: string[] = [];
    const ov = new Overlay({ onAction: (a) => pressed.push(a), onToggle() {} });
    ov.set({ model: tableModel(r), full: r, fallback: true, expanded: false });
    ov.element.querySelector<HTMLElement>('.badge')!.click(); // badge → card in the corner
    ov.set({ expanded: false });
    ov.set({ fallback: false });
    const iframe = document.createElement('iframe');
    document.body.append(iframe);
    iframe.getBoundingClientRect = () => ({ top: 46, right: 1100, bottom: 585, width: 890, height: 539, left: 210, x: 210, y: 46, toJSON() {} }) as DOMRect;
    Object.assign(window, { innerWidth: 1440, innerHeight: 900 });
    ov.set({ anchor: iframe });
    const card = ov.element.querySelector<HTMLElement>('.tbl')!;
    const last = card.lastElementChild as HTMLElement;
    expect(last.className).toBe('acts end');
    expect([...last.querySelectorAll('button')].map((b) => b.textContent)).toEqual(['Sold 10%', 'Closed']);
    last.querySelector('button')!.click();
    expect(pressed).toEqual(['sold']);
    expect(ov.state.expanded).toBe(false);
    ov.set({ full: { ...r, trade: { ...r.trade!, sold: Array.from({ length: 9 }, () => ({ t: 1, px: 1 })) } } });
    const sold = ov.element.querySelector<HTMLButtonElement>('.tbl .acts.end button')!;
    expect(sold.textContent).toBe('Sold 10%');
    expect(sold.disabled).toBe(true); // all 9 sold
    ov.set({ expanded: true });
    expect([...ov.element.querySelectorAll('.acts.three button')].map((b) => b.textContent)).toEqual(['Edit entry', 'Undo']);
    ov.destroy();
    iframe.remove();
  });

  it('Show values as Price, or no supply → prices as before ("Entry price", a plain number box)', async () => {
    const r = await result();
    const L = lines(tableModel({ ...r, displayUnit: 'price' }));
    expect(L[1]).toMatch(new RegExp(`^Entry price \\| ${NUM}$`));
    expect(L[3]).toMatch(new RegExp(`^Stop \\| ${NUM} \\| −50%$`));
    const noSupply = { ...r, ctx: { ...r.ctx, pair: { ...r.ctx.pair, marketCap: undefined, fdv: undefined } } };
    expect(lines(tableModel(noSupply))[1]).toMatch(new RegExp(`^Entry price \\| ${NUM}$`));
    const got: [string, number | undefined][] = [];
    const ov = new Overlay({ onAction: (a, v) => got.push([a, v]), onToggle() {} });
    ov.set({ model: tableModel(noSupply), full: noSupply, fallback: true, expanded: true });
    [...ov.element.querySelectorAll('button')].find((b) => b.textContent === 'Entered')!.click();
    const box = ov.element.querySelector<HTMLInputElement>('.acts.edit input')!;
    expect(box.getAttribute('aria-label')).toBe('Entry price');
    box.value = '0.000731';
    [...ov.element.querySelectorAll('button')].find((b) => b.textContent === 'Confirm')!.click();
    expect(got).toEqual([['entered', 0.000731]]);
    ov.destroy();
  });

  it('Closed when Watching is full: the card asks first — Close and remove, or Cancel', async () => {
    const r = { ...(await holding()), watchFull: true };
    const got: string[] = [];
    const ov = new Overlay({ onAction: (a) => got.push(a), onToggle() {} });
    ov.set({ model: tableModel(r), full: r, fallback: true, expanded: true });
    [...ov.element.querySelectorAll('button')].find((b) => b.textContent === 'Closed')!.click();
    expect(got).toEqual([]);
    expect(ov.element.querySelector('.acts.edit')!.textContent).toBe('Watching fullClose and removeCancel');
    [...ov.element.querySelectorAll('button')].find((b) => b.textContent === 'Close and remove')!.click();
    expect(got).toEqual(['closeDrop']);
    ov.set({ full: { ...r, watchFull: false } });
    [...ov.element.querySelectorAll('button')].find((b) => b.textContent === 'Closed')!.click();
    expect(got).toEqual(['closeDrop', 'closed']);
    ov.destroy();
  });

  it('Entered opens a box that gets the market cap of now (v0.8.7); unchanged → the exact price, 1.24M → MC ÷ supply, Cancel closes, a bad value is refused', async () => {
    const r = await result();
    const supply = Number(r.ctx.pair.marketCap) / Number(r.ctx.pair.priceUsd);
    const got: [string, number | undefined][] = [];
    const now = r.chart!.price! * 1.1;
    const ov = new Overlay({ onAction: (a, v) => got.push([a, v]), onEnter: async () => now, onToggle() {} });
    ov.set({ model: tableModel(r), full: r, fallback: true, expanded: true });
    const btn = [...ov.element.querySelectorAll('button')].find((b) => b.textContent === 'Entered')!;
    btn.click();
    expect(ov.element.querySelector<HTMLInputElement>('.acts.edit input')!.value).toBe('');
    await vi.advanceTimersByTimeAsync(1);
    const input = ov.element.querySelector<HTMLInputElement>('.acts.edit input')!;
    expect(input.value).toMatch(/^\d+(\.\d+)?[KMBT]$/); // e.g. 188.55M, no "$"
    expect(input.getAttribute('aria-label')).toBe('Entry MC');
    [...ov.element.querySelectorAll('button')].find((b) => b.textContent === 'Confirm')!.click();
    expect(got).toEqual([['entered', now]]); // confirmed unchanged: the exact price, not the rounded MC
    got.length = 0;
    btn.click();
    const input2 = ov.element.querySelector<HTMLInputElement>('.acts.edit input')!;
    input2.value = 'abc';
    [...ov.element.querySelectorAll('button')].find((b) => b.textContent === 'Confirm')!.click();
    expect(got).toEqual([]);
    expect(ov.element.querySelector('.acts.edit input')!.classList.contains('bad')).toBe(true);
    const box = ov.element.querySelector<HTMLInputElement>('.acts.edit input')!;
    box.value = '1.24M';
    [...ov.element.querySelectorAll('button')].find((b) => b.textContent === 'Confirm')!.click();
    expect(got).toHaveLength(1);
    expect(got[0][1]).toBeCloseTo(1.24e6 / supply, 12); // stored as a price
    expect(ov.state.editing).toBeNull();
    btn.click();
    [...ov.element.querySelectorAll('button')].find((b) => b.textContent === 'Cancel')?.click();
    expect(ov.state.editing).toBeNull();
    ov.destroy();
  });
});

describe('the user\'s trades and the arrow switches on the chart (v0.3 spec §6)', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
  });
  afterEach(() => vi.useRealTimers());

  it('Holding: entry, stop, floor once sold, and arrows at the recorded press times snapped to the chart bars', async () => {
    const cs = liveCandles();
    const barTimes = cs.map((x) => x.t);
    const entryT = (cs.at(-10)!.t + 120) * 1000;
    const trade: UserTrade = { id: 'u1', chain: 'solana', pair: 'P', symbol: 'JOB', entry: 0.86, entryT, sold: [{ t: (cs.at(-4)!.t + 30) * 1000, px: 0.9 }], undo: null };
    const r = { ...(await analyze(world(), undefined, trade)).r, chartScale: { unit: 'price-usd' as const, factor: 1 } };
    const shapes = chartShapes(r, 'holding', DEFAULT_OVERLAY, { barTimes, showClosed: false, closedHere: [] });
    expect(shapes.map((s) => s.key)).toEqual(['line:mine', 'line:stop', 'line:floor', 'u:u1:in', 'u:u1:s1']);
    expect(shapes[0]).toMatchObject({ text: 'My entry', price: 0.86, overrides: { linecolor: TOKENS.text, linestyle: 0, linewidth: 1 } });
    expect(shapes.find((s) => s.key === 'line:floor')?.price).toBeCloseTo(0.88, 12); // entry 0.86, first sale 0.9 → 0.88
    expect(shapes.find((s) => s.key === 'line:floor')).toMatchObject({ text: 'Floor' });
    expect(shapes.find((s) => s.key === 'u:u1:in')).toMatchObject({ shape: 'arrow_up', time: cs.at(-10)!.t, price: 0.86 });
    expect(shapes.find((s) => s.key === 'u:u1:s1')).toMatchObject({ shape: 'arrow_down', time: cs.at(-4)!.t, price: 0.9 });
    expect(shapes.every((s) => !s.text || !/^[+−]\d/.test(s.text))).toBe(true); // no result label while still held
  });

  it('Closed trades (switch): the same arrows, the net result only on the close', async () => {
    const cs = liveCandles();
    const r = { ...(await result()), chartScale: { unit: 'price-usd' as const, factor: 2 } };
    const c = { id: 'c1', chain: 'solana', pair: 'P', symbol: 'JOB', entry: 1, entryT: cs[10].t * 1000, sold: [], closedT: cs[20].t * 1000, closePx: 1.2, result: 0.18 };
    const ctx = { barTimes: cs.map((x) => x.t), showClosed: true, closedHere: [c] };
    const shapes = chartShapes(r, 'entry', DEFAULT_OVERLAY, ctx).filter((s) => s.key.startsWith('c:'));
    expect(shapes.map((s) => [s.key, s.shape, s.text ?? ''])).toEqual([['c:c1:in', 'arrow_up', ''], ['c:c1:out', 'arrow_down', '+18%']]);
    expect(shapes[1]).toMatchObject({ time: cs[20].t, price: 2.4, overrides: { arrowColor: '#089981' } });
    expect(chartShapes(r, 'entry', DEFAULT_OVERLAY, { ...ctx, showClosed: false }).some((s) => s.key.startsWith('c:'))).toBe(false);
  });

  it('the card has no arrow switches and no Backtest (both live in the popup)', async () => {
    const r = await result();
    const ov = new Overlay(noop);
    ov.set({ model: tableModel(r), full: r, fallback: true, expanded: true });
    expect(ov.element.querySelectorAll('.acts.sw')).toHaveLength(0);
    for (const word of ['Entry signals', 'Sell signals', 'Closed trades', 'Backtest']) expect(ov.text).not.toContain(word);
    ov.destroy();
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

describe('market cap helpers', () => {
  it('supply = market cap (or FDV) ÷ price; parse 1.24M / $850K / 2.1b; fmtValue falls back to the price', async () => {
    const { supplyOf, parseCompact, fmtValue } = await import('../src/core/format');
    expect(supplyOf({ marketCap: 1_000_000, priceUsd: '0.001' })).toBeCloseTo(1e9, 3);
    expect(supplyOf({ fdv: 2_000_000, priceUsd: '0.001' })).toBeCloseTo(2e9, 3);
    expect(supplyOf({ priceUsd: '0.001' })).toBeNull();
    expect(parseCompact('1.24M')).toBeCloseTo(1.24e6, 6);
    expect(parseCompact('$850K')).toBe(850_000);
    expect(parseCompact('2.1b')).toBeCloseTo(2.1e9, 3);
    expect(parseCompact('1,240,000')).toBe(1_240_000);
    expect(parseCompact('abc')).toBeNaN();
    expect(fmtValue(0.00124, 1e9, 'mcap')).toBe('$1.24M');
    expect(fmtValue(0.00124, null, 'mcap')).toBe('0.00124');
    expect(fmtValue(0.00124, 1e9, 'price')).toBe('0.00124');
  });
});

describe('the Entered / Edit entry box: full numbers and K / M / B', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
  });
  afterEach(() => vi.useRealTimers());

  const SAME = ['1240000', '1,240,000', '$1,240,000', '1.24M', '1.24m', ' 1 240 000 ', '$1.24 m'];

  it('1240000, 1,240,000, $1,240,000, 1.24M, 1.24m read as the same value (spaces, $ and commas dropped, any case)', async () => {
    const { parseCompact } = await import('../src/core/format');
    for (const t of SAME) expect(parseCompact(t), t).toBe(1_240_000);
    expect(parseCompact('850k')).toBe(850_000);
    expect(parseCompact('2.1B')).toBeCloseTo(2.1e9, 3);
  });

  it('each of them is saved as the same price (MC ÷ supply); unreadable or ≤ 0 is not saved and the box turns red', async () => {
    const r = await result();
    const supply = Number(r.ctx.pair.marketCap) / Number(r.ctx.pair.priceUsd);
    const got: number[] = [];
    const ov = new Overlay({ onAction: (_a, v) => got.push(v!), onToggle() {} });
    ov.set({ model: tableModel(r), full: r, fallback: true, expanded: true });
    const open = () => [...ov.element.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === 'Entered')!.click();
    const confirm = (text: string) => {
      const box = ov.element.querySelector<HTMLInputElement>('.acts.edit input')!;
      box.value = text;
      [...ov.element.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === 'Confirm')!.click();
      return box;
    };
    for (const t of SAME) {
      open();
      confirm(t);
    }
    expect(got).toHaveLength(SAME.length);
    for (const v of got) expect(v).toBe(got[0]);
    expect(got[0]).toBeCloseTo(1_240_000 / supply, 12);
    got.length = 0;
    open();
    for (const bad of ['0', '-5', 'abc', '', '1.2.3M', '$', '0k']) {
      const box = confirm(bad);
      expect(box.classList.contains('bad'), bad).toBe(true);
      expect(ov.state.editing).not.toBeNull(); // the box stays open
    }
    expect(got).toEqual([]);
    ov.destroy();
  });
});
