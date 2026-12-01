// @vitest-environment happy-dom
// v0.4.6: thin pools never give an entry; only bars with trades can be signal bars; two-step alerts for
// held trades (the forming bar warns, the close confirms or a silent "keep holding" follows).
import { runBacktest } from '../src/core/backtest';
import { decide } from '../src/core/decide';
import { analyzeChart, daySignals, isThin, noTradeShare, THIN, THIN_TEXT } from '../src/core/strategy';
import { computeArrows } from '../src/content/arrows';
import type { Candle } from '../src/core/types';
import type { WatchItem } from '../src/shared/watch';
import { thinNote, warnLine, watchGroups } from '../src/sidepanel/model';
import { floorReachedCard, rsiOkCard, rsiReachedCard, stopOkCard, stopReachedCard } from '../src/shared/alertText';
import { installChromeMock } from './chromeMock';
import { CLOSE_GRACE_SEC } from '../src/core/candles';
import { dropSeries, swingSeries } from './helpers';

const PASS = [{ label: 'ok', status: 'pass' as const, detail: '' }];

/** v = 0 on `k` bars spread over the 288 bars before the signal bar (index n − 2), never on the signal bar */
function withNoTrade(cs: Candle[], k: number): Candle[] {
  const i = cs.length - 2;
  const out = cs.map((x) => ({ ...x }));
  for (let j = 0; j < k; j++) out[i - 1 - Math.floor((j * 287) / k)].v = 0;
  return out;
}

describe('A. thin pools: > 25% of the last 288 bars without trades → no entry anywhere', () => {
  it('30% filled bars gives no entry: card Wait "Thin trading", no day signal, no arrow', () => {
    const cs = withNoTrade(dropSeries(), Math.round(0.3 * 288));
    const now = cs[cs.length - 1].t + 60;
    const a = analyzeChart(cs, { nowSec: now });
    expect(a.drop!.hit).toBe(true); // the price condition alone holds
    expect(a.thin).toBe(true);
    expect(a.noTradeShare).toBeCloseTo(86 / 288, 2);
    expect(a.entry).toBe(false);
    expect(a.todaySignal).toBeNull();
    const v = decide(PASS, a);
    expect(v.cls).toBe('wait');
    expect(v.title).toContain('ซื้อขายบาง');
    expect(daySignals(cs.map((x) => x.t), cs.map((x) => x.c), cs.length - 2, undefined, cs.map((x) => x.v))).toEqual([]);
    expect(Object.keys(computeArrows(cs).e)).toEqual([]);
  });
  it('exactly 25% is not thin; 25.4% is', () => {
    const v = Array(288).fill(1);
    for (let j = 0; j < 72; j++) v[j * 4] = 0; // 72 / 288 = 25%
    expect(noTradeShare(v, 287)).toBe(0.25);
    expect(isThin(v, 287)).toBe(false);
    v[1] = 0; // 73 / 288
    expect(isThin(v, 287)).toBe(true);
    expect(THIN).toEqual({ bars: 288, maxShare: 0.25 });
  });
  it('20% filled bars is fine: Entry', () => {
    const cs = withNoTrade(dropSeries(), Math.round(0.2 * 288));
    const a = analyzeChart(cs, { nowSec: cs[cs.length - 1].t + 60 });
    expect(a.thin).toBe(false);
    expect(a.entry).toBe(true);
  });
  it('the newest bar counts as closed once its 15 minutes are over, even when no one traded since (audit: AI fixture)', () => {
    const cs = dropSeries(); // bar n − 2 is the signal, bar n − 1 forming
    const real = cs.slice(0, -1); // nothing traded after the signal bar: GeckoTerminal's newest bar is the signal bar
    const closeT = real[real.length - 1].t + 900;
    // read before it closed: still forming, no signal yet
    expect(analyzeChart(real, { nowSec: closeT - 30, dataAt: closeT - 30 }).entry).toBe(false);
    // CLOSE_GRACE_SEC = 120: read 90 s after the close it is not yet closed (GeckoTerminal may still add trades)
    expect(CLOSE_GRACE_SEC).toBe(120);
    expect(analyzeChart(real, { nowSec: closeT + 90, dataAt: closeT + 90 }).entry).toBe(false);
    // read 2 minutes after it closed: it is the last closed bar → Entry, today's signal
    const after = analyzeChart(real, { nowSec: closeT + 120, dataAt: closeT + 120 });
    expect(after.entry).toBe(true);
    expect(after.todaySignal?.t).toBe(real[real.length - 1].t);
    expect(after.stale).toBe(false);
    // data read before the close (an old cache) never makes it closed, whatever the clock says
    expect(analyzeChart(real, { nowSec: closeT + 120, dataAt: closeT - 30 }).entry).toBe(false);
    // two hours without a trade: stale (Wait), judged from the last real bar
    expect(analyzeChart(real, { nowSec: closeT + 7200, dataAt: closeT + 7200 }).stale).toBe(true);
  });
  it('B. a signal bar without trades is not the entry (the price condition alone is not enough)', () => {
    const cs = dropSeries().map((x) => ({ ...x }));
    cs[cs.length - 2].v = 0;
    const a = analyzeChart(cs, { nowSec: cs[cs.length - 1].t + 60 });
    expect(a.drop!.hit).toBe(true);
    expect(a.thin).toBe(false);
    expect(a.entry).toBe(false);
  });
  it('Watching: thin pools at the end of Waiting with "Thin trading"', () => {
    const w = (id: string, o: Partial<WatchItem>): WatchItem => ({
      id, chain: 'solana', pair: `P${id}`, token: 't', symbol: id, name: `${id}/SOL`, created: 1, above: null, below: null, setup: true, last: 0.001,
      ch24: null, safe: 'pass', safeNote: '', status: '', hot: false, lastSetup: null, checked: 1, addedAt: 1, sig: 'wait', buyBelow: 0.0009, deep: false, supply: 1e9, ...o,
    });
    const g = watchGroups([w('THIN', { thin: true }), w('NEAR', {}), w('DEEP', { deep: true })], 'mcap');
    expect(g.waiting.map((r) => [r.pair, r.top.text])).toEqual([['NEAR/SOL', '−10.0%'], ['DEEP/SOL', '3d drop > 50%'], ['THIN/SOL', THIN_TEXT]]);
  });
  it('backtest: no trade from a thin stretch; note "Thin trading: N% of bars had no trades"', () => {
    const cs = swingSeries();
    const clean = runBacktest(cs, { tfSec: 900, costPerLegFrac: 0.015, latencyBars: 0, stopFrac: 0.5, randomRuns: 20 });
    expect(clean.results[0].stats.trades).toBeGreaterThan(0);
    expect(thinNote(clean)).toBeNull();
    const thin = runBacktest(cs.map((x, i) => ({ ...x, v: i % 3 === 0 ? 0 : x.v })), { tfSec: 900, costPerLegFrac: 0.015, latencyBars: 0, stopFrac: 0.5, randomRuns: 20 });
    expect(thin.results[0].stats.trades).toBe(0);
    expect(thin.random).toBeNull(); // the baseline only uses bars the strategy could have used
    expect(thinNote(thin)).toBe('Thin trading: 33% of bars had no trades');
  });
});

// ---------------------------------------------------------------- two-step alerts

describe('E. two-step alerts for held trades', () => {
  const TOKEN = '123456789:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw';
  const B = 900;
  let bars: Candle[] = [];
  let sent: { text: string; silent: boolean; button: boolean }[] = [];
  const now = Math.floor(Date.now() / 1000 / B) * B;

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    const env = installChromeMock();
    env.sync.telegram = { token: TOKEN, chatId: '-1001' };
    env.store.sendFromHere = true;
    sent = [];
    globalThis.fetch = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.includes('telegram')) {
        const b = JSON.parse(String(init!.body));
        sent.push({ text: b.text, silent: b.disable_notification === true, button: !!b.reply_markup });
        return new Response('{"ok":true}');
      }
      return new Response(JSON.stringify({ data: { attributes: { ohlcv_list: bars.slice().reverse().map((x) => [x.t, x.o, x.h, x.l, x.c, x.v]) } } }));
    }) as unknown as typeof fetch;
    // entered at 1.00 twenty bars ago; stop −50% = 0.50
    env.sync['trade:u1'] = { id: 'u1', chain: 'solana', pair: 'P1', symbol: 'RINGS/SOL', entry: 1, entryT: (now - 20 * B) * 1000, sold: [], undo: null };
  });
  afterEach(() => vi.useRealTimers());

  /** 60 flat bars at 1.00 ending with the bar that opens at `end`, then `extra` */
  const series = (end: number, extra: Partial<Candle>[] = []) => {
    const base = Array.from({ length: 60 }, (_, i) => ({ t: end - (59 - i) * B, o: 1, h: 1.01, l: 0.99, c: 1, v: 5 }));
    extra.forEach((x, k) => Object.assign(base[base.length - extra.length + k], x));
    return base;
  };
  /** one scan with fresh modules (no candle cache between scans; alert keys stay in storage) */
  async function scan(settings: Record<string, unknown> = {}) {
    vi.resetModules();
    const wl = await import('../src/background/watchlist');
    const { DEFAULT_SETTINGS } = await import('../src/core/settings');
    const p = wl.scanHoldings({ ...DEFAULT_SETTINGS, ...settings });
    for (let k = 0; k < 30; k++) await vi.advanceTimersByTimeAsync(1000);
    return p;
  }
  const titles = () => sent.map((s) => s.text.split('\n')[0].replace(/<\/?b>/g, '').split('  ')[0]);

  it('warning then close below → warning + Stop Hit; two scans in one bar → one warning', async () => {
    bars = series(now, [{ o: 0.6, l: 0.48, c: 0.55 }]); // forming bar wicks under 0.50
    await scan();
    bars = series(now, [{ o: 0.6, l: 0.47, c: 0.52 }]); // same bar, later scan
    await scan();
    expect(titles()).toEqual(['Stop reached']);
    expect(sent[0]).toMatchObject({ silent: false, button: true });
    expect(sent[0].text).toMatch(/^<b>Stop reached {2}RINGS\/SOL<\/b>\n<blockquote>Price <b>0\.550<\/b> {3}−45\.0%\nStop 0\.500<\/blockquote>\nBar closes \d\d:\d\d\. Stop Hit if it closes below\. {3}#RINGS$/);
    // the bar closes at 0.45 → Stop Hit (a new forming bar follows)
    bars = series(now + B, [{ o: 0.6, l: 0.44, c: 0.45 }, { o: 0.45, l: 0.44, c: 0.46 }]);
    await scan();
    expect(titles()).toEqual(['Stop reached', 'Stop Hit']);
    expect(sent[1].text).toContain('Closed below 0.500 (−50%)');
    expect(sent[1]).toMatchObject({ silent: false, button: true });
  });

  it('warning then close above → warning + silent "Closed above stop … keep holding"', async () => {
    bars = series(now, [{ o: 0.6, l: 0.48, c: 0.55 }]);
    await scan();
    bars = series(now + B, [{ o: 0.6, l: 0.48, c: 0.62 }, { o: 0.62, l: 0.6, c: 0.63 }]);
    await scan();
    expect(titles()).toEqual(['Stop reached', 'Closed above stop']);
    expect(sent[1]).toMatchObject({ silent: true, button: false, text: '<b>Closed above stop  RINGS/SOL</b>   Price 0.620, keep holding' });
    await scan(); // nothing new on the next scan
    expect(sent).toHaveLength(2);
  });

  it('floor: after a sale, the forming low under the floor warns; the close above it is a silent recovery', async () => {
    const env = installChromeMock();
    env.sync.telegram = { token: TOKEN, chatId: '-1001' };
    env.store.sendFromHere = true;
    // sold 1 at 1.60 → floor 1.30
    env.sync['trade:u1'] = { id: 'u1', chain: 'solana', pair: 'P1', symbol: 'RINGS/SOL', entry: 1, entryT: (now - 20 * B) * 1000, sold: [{ t: (now - 5 * B) * 1000, px: 1.6 }], undo: null };
    const up = (x: Partial<Candle>) => ({ o: 1.4, h: 1.42, l: 1.38, c: 1.4, ...x });
    bars = series(now, [up({}), up({}), up({}), up({}), up({}), up({ l: 1.28, c: 1.35 })]);
    await scan();
    const notSales = () => titles().filter((t) => t !== 'Sell 10%'); // the jump to 1.40 also gave RSI sale bars
    const warn = sent.find((x) => x.text.startsWith('<b>Floor reached'))!;
    expect(notSales()).toEqual(['Floor reached']);
    expect(warn.text).toContain('Floor 1.30</blockquote>\nBar closes');
    expect(warn.text).toContain('Sell All if it closes at or below.');
    bars = series(now + B, [up({}), up({}), up({}), up({}), up({}), up({ l: 1.28, c: 1.36 }), up({})]);
    await scan();
    expect(notSales()).toEqual(['Floor reached', 'Closed above floor']);
    expect(sent.at(-1)).toMatchObject({ silent: true, text: '<b>Closed above floor  RINGS/SOL</b>   Price 1.36, keep holding' });
  });

  it('RSI warnings are off by default; on → "RSI 80 reached", and a close under 80 is a silent "no sale"', async () => {
    // a steady climb: the forming bar's RSI is far above 80, the closed bars' RSI too
    const climb = (end: number, lastClose: number) => {
      const b = series(end);
      for (let i = 40; i < b.length; i++) { const p = 1.02 ** (i - 39); Object.assign(b[i], { o: p / 1.02, h: p * 1.005, l: p / 1.025, c: p }); }
      b[b.length - 1].c = lastClose * b[b.length - 2].c;
      return b;
    };
    bars = climb(now, 1.01);
    await scan();
    expect(titles()).not.toContain('RSI 80 reached'); // default: off
    expect(titles().every((t) => t === 'Sell 10%')).toBe(true); // closed bars still sell as before
    const before = sent.length;
    await scan({ earlyRsi: true });
    expect(titles().slice(before)).toEqual(['RSI 80 reached']);
    expect(sent[before].text).toContain('Sell 10% if it still closes at RSI 80 or more.');
    // that bar closes far lower (RSI drops under 80) → silent "RSI closed at …, no sale"
    const next = climb(now + B, 1);
    next[next.length - 2].c = next[next.length - 3].c * 0.9;
    bars = next;
    await scan({ earlyRsi: true });
    const last = sent.at(-1)!;
    expect(last.text).toMatch(/^<b>RSI closed at \d+ {2}RINGS\/SOL<\/b> {3}no sale$/);
    expect(last.silent).toBe(true);
  });

  it('cards: the owner\'s templates', () => {
    const mc = { supply: 1e9, unit: 'mcap' as const };
    const close = Date.UTC(2026, 10, 30, 11, 30) / 1000; // 18:30 Bangkok
    expect(stopReachedCard({ name: 'FIONA/SOL', closeT: close, price: 0.000330, entry: 0.000662, stopFrac: 0.5, ...mc }).html)
      .toBe('<b>Stop reached  FIONA/SOL</b>\n<blockquote>MC <b>$330K</b>   −50.2%\nStop $331K</blockquote>\nBar closes 18:30. Stop Hit if it closes below.   #FIONA');
    expect(floorReachedCard({ name: 'FIONA/SOL', closeT: close, price: 0.00129, entry: 0.000662, floor: 0.0013, ...mc }).html)
      .toBe('<b>Floor reached  FIONA/SOL</b>\n<blockquote>MC <b>$1.29M</b>   +94.9%\nFloor $1.3M</blockquote>\nBar closes 18:30. Sell All if it closes at or below.   #FIONA');
    expect(rsiReachedCard({ name: 'FIONA/SOL', closeT: close, price: 0.0016, entry: 0.000662, rsi: 82.4, ...mc }).html)
      .toBe('<b>RSI 80 reached  FIONA/SOL</b>\n<blockquote>MC <b>$1.6M</b>   +141.7%\nRSI 82</blockquote>\nBar closes 18:30. Sell 10% if it still closes at RSI 80 or more.   #FIONA');
    expect(stopOkCard('FIONA/SOL', 0.00034, mc).html).toBe('<b>Closed above stop  FIONA/SOL</b>   MC $340K, keep holding');
    expect(rsiOkCard('FIONA/SOL', 77.2).html).toBe('<b>RSI closed at 77  FIONA/SOL</b>   no sale');
  });

  it('side panel / card line: "Stop reached, closes 18:30" only while the bar is open and nothing is due', () => {
    const close = Date.UTC(2026, 10, 30, 11, 30) / 1000;
    const s = { pending: null, warn: { kind: 'stop' as const, closeT: close }, price: 1, at: 0 };
    expect(warnLine(s, (close - 60) * 1000)).toBe('Stop reached, closes 18:30');
    expect(warnLine({ ...s, warn: { kind: 'rsi', closeT: close } }, (close - 60) * 1000)).toBe('RSI 80 reached, closes 18:30');
    expect(warnLine(s, (close + 1) * 1000)).toBeNull(); // the bar has closed
    expect(warnLine({ ...s, pending: 'stop' }, (close - 60) * 1000)).toBeNull();
  });
});
