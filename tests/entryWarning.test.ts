// @vitest-environment happy-dom
// v0.7.0 (owner, 3 Dec): early entry warning (two steps, like the exit warnings) and "Ready to buy" in Watching.
// The forming bar f is judged as if it were the signal bar: Buy below at f (refs f − 288, f − 96); warn when its
// low ≤ Buy below, it had trades, it is not too deep (close ≥ 3d ref × 0.5), the pool is not thin and the Bangkok
// day has no signal yet. Its close decides: a signal → the normal Entry card; none → a silent "No entry".
import { DEFAULT_SETTINGS, normalizeSettings } from '../src/core/settings';
import { analyzeChart, dropAt, entryWarning, NEAR_BUY } from '../src/core/strategy';
import type { Candle } from '../src/core/types';
import { closedOutCard, entryReachedCard } from '../src/shared/alertText';
import type { WatchItem } from '../src/shared/watch';
import { watchGroups } from '../src/sidepanel/model';
import { installChromeMock } from './chromeMock';
import { dropSeries, fixture } from './helpers';
import { liveCandles } from './world';

/** a series without a signal (closes ≈ 1.00); the forming bar replaced by `f` */
const forming = (f: Partial<Candle>, base = dropSeries({ drop: null })): Candle[] => {
  const cs = base.map((x) => ({ ...x }));
  const last = cs[cs.length - 1];
  cs[cs.length - 1] = { ...last, o: 1, h: 1, l: 1, c: 1, v: 100, ...f };
  return cs;
};
const buyBelowAt = (cs: Candle[]) => dropAt(cs.map((x) => x.c), cs.length - 1)!.buyBelow;

describe('entryWarning: the forming bar judged as the signal bar', () => {
  it('forming low below Buy below → warning with the bar, its close time, the price now and Buy below', () => {
    const cs = forming({ l: 0.85, c: 0.95 });
    const bb = buyBelowAt(cs);
    expect(bb).toBeCloseTo(Math.min(0.87 * cs[cs.length - 1 - 288].c, 0.91 * cs[cs.length - 1 - 96].c), 12);
    expect(entryWarning(cs)).toMatchObject({ t: cs[cs.length - 1].t, closeT: cs[cs.length - 1].t + 900, price: 0.95, buyBelow: bb });
    // a low exactly at Buy below counts; just above does not
    expect(entryWarning(forming({ l: bb, c: 0.95 }))).not.toBeNull();
    expect(entryWarning(forming({ l: bb * 1.001, c: 0.95 }))).toBeNull();
  });
  it('a forming bar without trades → none', () => {
    expect(entryWarning(forming({ l: 0.85, c: 0.95, v: 0 }))).toBeNull();
  });
  it('a thin pool (> 25% of the last 288 bars without trades) → none', () => {
    const cs = forming({ l: 0.85, c: 0.95 });
    for (let k = 2; k < 90; k++) cs[cs.length - 1 - k].v = 0; // 88 of 288 = 30.6%
    expect(entryWarning(cs)).toBeNull();
  });
  it('too deep (close below 3d ref × 0.5) → none; exactly half → still a warning', () => {
    expect(entryWarning(forming({ l: 0.4, c: 0.45 }))).toBeNull();
    const cs = forming({ l: 0.4, c: 0.45 });
    cs[cs.length - 1].c = cs[cs.length - 1 - 288].c * 0.5;
    expect(entryWarning(cs)).not.toBeNull();
  });
  it('already signalled this Bangkok day → none', () => {
    const cs = forming({ l: 0.85, c: 0.95 });
    const f = cs.length - 1;
    // bar f − 3 is in the same day (f is 03:45): a close of 0.85 there is the day's signal
    cs[f - 3] = { ...cs[f - 3], c: 0.85, l: 0.85 };
    expect(analyzeChart(cs.slice(0, f - 1), { nowSec: cs[f - 2].t + 60 }).todaySignal?.t).toBe(cs[f - 3].t);
    expect(entryWarning(cs)).toBeNull();
  });
  it('analyzeChart carries it (the card and the scan read the same thing)', () => {
    const cs = forming({ l: 0.85, c: 0.95 });
    expect(analyzeChart(cs, { nowSec: cs[cs.length - 1].t + 60 }).entryWarning).toEqual(entryWarning(cs));
    expect(analyzeChart(forming({}), { nowSec: cs[cs.length - 1].t + 60 }).entryWarning).toBeNull();
  });
});

describe('cards', () => {
  const X = { name: 'FIONA/SOL', chain: 'solana', supply: 1e9, unit: 'mcap' as const };
  const T = Date.UTC(2026, 11, 3, 5, 0) / 1000; // 12:00 Bangkok
  it('Entry reached: price, Buy below, 3d / 24h, decides at the close', () => {
    expect(entryReachedCard({ ...X, barT: T, closeT: T + 900, price: 0.00064, buyBelow: 0.00065, ch3d: -0.142, ch24h: -0.095 }).html).toBe(
      '<b>🟨 Entry reached  FIONA/SOL</b>\n<blockquote>MC <b>$640K</b>\nBuy below $650K\n3d −14.2%   24h −9.5%</blockquote>\nDecides at the 12:15 close\nSolana   3 Dec, bar 12:00   #FIONA',
    );
  });
  it('No entry (v0.8.1: the Entry reached message edited to ⚪): closed above Buy below', () => {
    expect(closedOutCard({ ...X, kind: 'entry', held: false, barT: T, price: 0.00066, entry: null }).html).toBe(
      '<b>⚪ <s>Entry reached</s>  FIONA/SOL</b>\n<blockquote>Closed above Buy below · MC <b>$660K</b></blockquote>\nNo entry.\nSolana   3 Dec, bar 12:00   #FIONA',
    );
  });
});

describe('setting: "Warn when price reaches Buy below"', () => {
  it('earlyEntry: on by default, sync, false only when switched off', () => {
    expect(DEFAULT_SETTINGS.earlyEntry).toBe(true);
    expect(normalizeSettings(undefined).earlyEntry).toBe(true);
    expect(normalizeSettings({ earlyEntry: false }).earlyEntry).toBe(false);
    expect(normalizeSettings({ earlyEntry: 'x' }).earlyEntry).toBe(true);
  });
  it('the switch in Settings → Telegram saves earlyEntry to sync', async () => {
    const env = installChromeMock();
    const { settingsView } = await import('../src/sidepanel/pages/settings');
    const { S } = await import('../src/sidepanel/store');
    S.settings = normalizeSettings({});
    const v = settingsView({ open() {}, refresh() {}, setTheme() {} });
    const sw = v.root.querySelector<HTMLElement>('[role="switch"][aria-label="Warn when price reaches Buy below"]')!;
    expect(sw.getAttribute('aria-checked')).toBe('true');
    sw.click();
    await Promise.resolve();
    expect((env.sync.settings as { earlyEntry: boolean }).earlyEntry).toBe(false);
  });
});

describe('scan: warning, then the close decides', () => {
  const PUMP_PAIR = 'HAUVBmNthCFmG9SRXMvZ1GAXNpU955hkPdSAsC2cx4C8';
  beforeEach(() => vi.resetModules());
  afterEach(() => vi.useRealTimers());

  /** the same pair, read at `now`: the bar starting at `warnT` reached Buy below; `closeAt` = its close once closed */
  function run(closeAt: number) {
    const start = Math.floor(Date.now() / 900_000) * 900_000 + 60_000; // 1 min into a bar
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(start);
    const base = liveCandles(null); // no signal; the forming bar is the current one
    const warnT = base[base.length - 1].t;
    const state = { candles: forming({ l: 0.85, c: 0.95 }, base) };
    const dex = fixture('dex-tokens-pumpswap.json');
    globalThis.fetch = vi.fn(async (u: string) => {
      const body = u.includes('api.dexscreener.com')
        ? { pairs: dex.pairs.map((p: object) => ({ ...p, priceUsd: '0.002' })) }
        : { data: { attributes: { ohlcv_list: state.candles.slice().reverse().map((x) => [x.t, x.o, x.h, x.l, x.c, x.v]) } } };
      return new Response(JSON.stringify(body), { status: 200 });
    }) as unknown as typeof fetch;
    const next = async () => {
      // the warned bar closed at `closeAt`; a new forming bar opened
      vi.setSystemTime(start + 900_000);
      const closed = { ...state.candles[state.candles.length - 1], l: Math.min(0.85, closeAt), c: closeAt };
      state.candles = [...state.candles.slice(0, -1), closed, { t: warnT + 900, o: closeAt, h: closeAt, l: closeAt, c: closeAt, v: 100 }];
      (await import('../src/background/api')).cache.clear();
    };
    return { warnT, next };
  }
  async function setup() {
    const env = installChromeMock();
    env.sync.settings = { chromeNotify: true };
    const wl = await import('../src/background/watchlist');
    (await import('../src/background/alerts')).setNotifier(wl.notify);
    await wl.addRef({ chain: 'solana', pair: PUMP_PAIR });
    return { env, wl };
  }
  const titles = (env: ReturnType<typeof installChromeMock>) => env.notifications.map((n) => n.title.split('  ')[0]);

  it('warning, then a close above Buy below → No entry decided (no Entry, no new notification); one warning per pair per day', async () => {
    const { next } = run(0.95);
    const { env, wl } = await setup();
    await wl.scan();
    expect(titles(env)).toEqual(['🟨 Entry reached']);
    const [w] = await wl.getList();
    expect(w.entryWarn).toMatchObject({ closeT: expect.any(Number) });
    await wl.scan(); // same bar: not twice
    expect(titles(env)).toEqual(['🟨 Entry reached']);
    await next();
    await wl.scan();
    expect(titles(env)).toEqual(['🟨 Entry reached']); // ⚪ is an edit of the Telegram message, no Chrome notification
    const sent = (await chrome.storage.local.get('alertSent')).alertSent as Record<string, number>;
    expect(Object.keys(sent).some((k) => k.endsWith('|entryNo'))).toBe(true);
  }, 20_000);

  it('warning, then a close below Buy below → the Entry card only (no No entry)', async () => {
    const { next } = run(0.85);
    const { env, wl } = await setup();
    await wl.scan();
    await next();
    await wl.scan();
    expect(titles(env)).toEqual(['🟨 Entry reached', '🟩 Entry now']);
  }, 20_000);

  it('switched off → no warning (the Entry card still comes)', async () => {
    const { next } = run(0.85);
    const { env, wl } = await setup();
    env.sync.settings = { chromeNotify: true, earlyEntry: false };
    await wl.scan();
    expect(titles(env)).toEqual([]);
    await next();
    await wl.scan();
    expect(titles(env)).toEqual(['🟩 Entry now']);
  }, 20_000);
});

describe('Watching: Ready to buy = Entry + Waiting that must fall at most 5% to Buy below (v0.7.2)', () => {
  const w = (id: string, o: Partial<WatchItem>): WatchItem => ({
    id, chain: 'solana', pair: `P${id}`, token: 't', symbol: id, name: `${id}/SOL`, created: 1, setup: true, last: 0.001,
    ch24: null, safe: 'pass', safeNote: '', status: '', hot: false, lastSetup: null, checked: 1, addedAt: 1, sig: 'wait', buyBelow: 0.001, deep: false, supply: 1e9, ...o,
  });
  it('NEAR_BUY is 5%', () => expect(NEAR_BUY).toBe(0.05));
  it('toBuy = Buy below / last − 1: −4.9% → Ready to buy, −5.1% → Waiting; +1.0% (below Buy below) → Ready; Entry first, then closest first', () => {
    const g = watchGroups([
      w('FAR', { buyBelow: 0.000949 }), // −5.1%: must fall 5.1% more
      w('NEAR', { buyBelow: 0.000951 }), // −4.9%
      w('UNDER', { buyBelow: 0.00101 }), // +1.0%: already below Buy below
      w('CLOSE', { buyBelow: 0.000968 }), // −3.2%
      w('ENTRY', { sig: 'entry', last: 0.0009 }),
    ], 'mcap');
    expect(g.ready.map((r) => [r.pair, r.top.text, r.top.tone, r.sub])).toEqual([
      ['ENTRY/SOL', 'Entry', 'moss', 'MC $900K'],
      ['UNDER/SOL', '+1.0%', 'ochre', 'Buy below $1.01M'],
      ['CLOSE/SOL', '−3.2%', 'ochre', 'Buy below $968K'],
      ['NEAR/SOL', '−4.9%', 'ochre', 'Buy below $951K'],
    ]);
    expect(g.waiting.map((r) => [r.pair, r.top.text, r.sub])).toEqual([['FAR/SOL', '−5.1%', 'Buy below $949K']]);
  });
  it('thin at +1% stays in Waiting (Thin trading); too deep never Ready', () => {
    const g = watchGroups([w('THIN', { last: 0.00101, thin: true }), w('DEEP', { last: 0.00101, deep: true })], 'mcap');
    expect(g.ready).toEqual([]);
    expect(g.waiting.map((r) => [r.pair, r.top.text])).toEqual([['DEEP/SOL', '3d drop > 50%'], ['THIN/SOL', 'Thin trading']]);
  });
  it('a live entry warning: "Reached, closes 12:15"; once that bar closed, the distance again', () => {
    const closeT = Date.UTC(2026, 11, 3, 5, 15) / 1000; // 12:15 Bangkok
    const now = (closeT - 300) * 1000;
    const g = watchGroups([w('HIT', { last: 0.00102, entryWarn: { t: closeT - 900, closeT } })], 'mcap', now);
    expect(g.ready[0].top).toEqual({ text: 'Reached, closes 12:15', tone: 'ochre' });
    expect(watchGroups([w('HIT', { last: 0.00102, entryWarn: { t: closeT - 900, closeT } })], 'mcap', (closeT + 60) * 1000).ready[0].top.text).toBe('−2.0%');
  });
});
