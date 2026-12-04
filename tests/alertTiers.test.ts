// @vitest-environment happy-dom
// v0.8.1 (owner, 4 Dec): Telegram alerts show at a glance what they ask for — no rule change.
//   🟥 act now, sell side (sound + button)   🟩 act now, entry (sound + button)   🟨 heads-up (sound + button)
//   ⚪ closed out, no action (an edit of the heads-up, never a new message)   ☑️ the owner's own presses (silent)
// One message per warned bar: its close edits the 🟨 message (no hold → ⚪ struck through, no button; hold → ⚪
// "confirmed" + a new 🟥 / 🟩 card). A bar's outcome is decided once: never "Sell 10% now" and a "no sale" for
// the same bar (ALON 17:45, 4 Dec), or the reverse.
import {
  barWhen, closedCard, closedOutCard, enteredCard, entryCard, entryReachedCard, floorReachedCard, rsiReachedCard, sampleCards, sell1Card,
  sellAllCard, soldCard, stopCard, stopReachedCard, undoSoldCard,
} from '../src/shared/alertText';
import type { Candle } from '../src/core/types';
import { installChromeMock } from './chromeMock';

const TOKEN = '123456789:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw';
const T = Date.UTC(2026, 11, 4, 10, 45) / 1000; // 4 Dec 17:45 Bangkok
const X = { name: 'ALON/SOL', chain: 'solana', supply: 1e9, unit: 'mcap' as const };
const title = (html: string) => html.split('\n')[0];

describe('title prefix on every card', () => {
  it('🟥 sell side, 🟩 entry, 🟨 heads-up, ⚪ closed out, ☑️ presses — body and footer as before', () => {
    const cases: [string, string][] = [
      [sell1Card({ ...X, barT: T, price: 0.0016, entry: 0.0007, rsi: 83, sold: 0, of: 10 }).html, '🟥 Sell 10% now'],
      [sellAllCard({ ...X, barT: T, price: 0.0012, entry: 0.001, floor: 0.0013, keepLast: false }).html, '🟥 Sell all now'],
      [stopCard({ ...X, barT: T, price: 0.0004, entry: 0.001, stopFrac: 0.5, keepLast: false }).html, '🟥 Stop hit, sell now'],
      [entryCard({ ...X, barT: T, price: 0.00066, ch3d: -0.15, ch24h: -0.1, buyBelow: 0.0007, stopFrac: 0.5 }).html, '🟩 Entry now'],
      [rsiReachedCard({ ...X, barT: T, closeT: T + 900, price: 0.0016, entry: 0.0007, rsi: 82 }).html, '🟨 RSI 80 reached'],
      [floorReachedCard({ ...X, barT: T, closeT: T + 900, price: 0.0013, entry: 0.001, floor: 0.0013 }).html, '🟨 Floor reached'],
      [stopReachedCard({ ...X, barT: T, closeT: T + 900, price: 0.0005, entry: 0.001, stopFrac: 0.5 }).html, '🟨 Stop reached'],
      [entryReachedCard({ ...X, barT: T, closeT: T + 900, price: 0.00064, buyBelow: 0.00065, ch3d: -0.14, ch24h: -0.09 }).html, '🟨 Entry reached'],
      [enteredCard({ ...X, at: T * 1000, entry: 0.0007, stopFrac: 0.5 }).html, '☑️ You entered'],
      [soldCard({ ...X, at: T * 1000, n: 1, of: 10, px: 0.0008, entry: 0.0007 }).html, '☑️ You sold 1/10'],
      [undoSoldCard({ ...X, at: T * 1000, n: 1, of: 10, px: 0.0008, entry: 0.0007 }).html, '☑️ You undid sold 1/10'],
      [closedCard({ name: 'ALON/SOL', chain: 'solana', at: T * 1000, result: 0.12 }).html, '☑️ You closed'],
    ];
    for (const [html, want] of cases) expect(title(html)).toBe(`<b>${want}  ALON/SOL</b>`);
    expect(sell1Card({ ...X, barT: T, price: 0.0016, entry: 0.0007, rsi: 83, sold: 0, of: 10 }).html).toBe(
      '<b>🟥 Sell 10% now  ALON/SOL</b>\n<blockquote>MC <b>$1.60M</b>   +129%\nRSI 83</blockquote>\n1st sale of 10 (sold 0 so far)\nSolana   4 Dec, bar 17:45   #ALON',
    );
  });

  it('⚪ closed out: struck through when the rule did not hold, "confirmed" when it did', () => {
    const no = closedOutCard({ ...X, kind: 'rsi', held: false, barT: T, price: 0.00155, entry: 0.000662, rsi: 76.4 });
    expect(no.html).toBe('<b>⚪ <s>RSI 80 reached</s>  ALON/SOL</b>\n<blockquote>Closed at RSI 76 · MC <b>$1.55M</b>   +134%</blockquote>\nNo sale. Keep holding.\nSolana   4 Dec, bar 17:45   #ALON');
    expect(no.text.split('\n')[0]).toBe('⚪ RSI 80 reached  ALON/SOL');
    const yes = closedOutCard({ ...X, kind: 'rsi', held: true, barT: T, price: 0.0016, entry: 0.000662, rsi: 83.2 });
    expect(yes.html).toBe('<b>⚪ RSI 80 reached  ALON/SOL</b>\n<blockquote>Closed at RSI 83 · confirmed</blockquote>\nSolana   4 Dec, bar 17:45   #ALON');
    expect(closedOutCard({ ...X, kind: 'stop', held: false, barT: T, price: 0.00034, entry: 0.000662 }).html).toContain('<blockquote>Closed above stop · MC <b>$340K</b>   −49%</blockquote>\nKeep holding.\n');
    expect(closedOutCard({ ...X, kind: 'floor', held: false, barT: T, price: 0.00131, entry: 0.000725 }).html).toContain('<s>Floor reached</s>');
    expect(closedOutCard({ ...X, kind: 'entry', held: false, barT: T, price: 0.00066, entry: null }).html).toContain('<blockquote>Closed above Buy below · MC <b>$660K</b></blockquote>\nNo entry.\n');
    expect(closedOutCard({ ...X, kind: 'stop', held: true, barT: T, price: 0.0003, entry: 0.000662 }).html).toContain('Closed below stop · confirmed');
  });
});

// ---------------------------------------------------------------- held trade: warned bar → one message

interface Call { method: string; body: Record<string, unknown> }

describe('a warned bar is one message: its close edits it', () => {
  const B = 900;
  let bars: Candle[] = [];
  let calls: Call[] = [];
  let editFails = false;
  const now = Math.floor(Date.now() / 1000 / B) * B;

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    const env = installChromeMock();
    env.sync.telegram = { token: TOKEN, chatId: '-1001', threadId: 4 };
    env.store.sendFromHere = true;
    calls = [];
    editFails = false;
    let id = 100;
    globalThis.fetch = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.includes('api.telegram.org')) {
        const method = url.split('/').pop()!;
        calls.push({ method, body: JSON.parse(String(init!.body)) });
        if (method === 'editMessageText' && editFails) return new Response(JSON.stringify({ ok: false, description: 'Bad Request: message to edit not found' }), { status: 400 });
        return new Response(JSON.stringify({ ok: true, result: { message_id: ++id, chat: { id: -1001 } } }));
      }
      return new Response(JSON.stringify({ data: { attributes: { ohlcv_list: bars.slice().reverse().map((x) => [x.t, x.o, x.h, x.l, x.c, x.v]) } } }));
    }) as unknown as typeof fetch;
    env.sync['trade:u1'] = { id: 'u1', chain: 'solana', pair: 'P1', symbol: 'RINGS/SOL', entry: 1, entryT: (now - 20 * B) * 1000, sold: [], undo: null };
  });
  afterEach(() => vi.useRealTimers());

  const series = (end: number, extra: Partial<Candle>[] = []) => {
    const base = Array.from({ length: 60 }, (_, i) => ({ t: end - (59 - i) * B, o: 1, h: 1.01, l: 0.99, c: 1, v: 5 }));
    extra.forEach((x, k) => Object.assign(base[base.length - extra.length + k], x));
    return base;
  };
  async function scan(settings: Record<string, unknown> = {}) {
    vi.resetModules();
    const wl = await import('../src/background/watchlist');
    const { DEFAULT_SETTINGS } = await import('../src/core/settings');
    const p = wl.scanHoldings({ ...DEFAULT_SETTINGS, ...settings });
    for (let k = 0; k < 30; k++) await vi.advanceTimersByTimeAsync(1000);
    return p;
  }
  const sends = () => calls.filter((c) => c.method === 'sendMessage');
  const edits = () => calls.filter((c) => c.method === 'editMessageText');
  const head = (c: Call) => title(String(c.body.text));

  it('rule did not hold → the 🟨 message is edited to ⚪ struck through, button removed, no new message', async () => {
    bars = series(now, [{ o: 0.6, l: 0.48, c: 0.55 }]);
    await scan();
    expect(sends().map(head)).toEqual(['<b>🟨 Stop reached  RINGS/SOL</b>']);
    expect(sends()[0].body).toMatchObject({ message_thread_id: 4, reply_markup: { inline_keyboard: [[{ text: 'Open on Dexscreener' }]] } });
    bars = series(now + B, [{ o: 0.6, l: 0.48, c: 0.62 }, { o: 0.62, l: 0.6, c: 0.63 }]);
    await scan();
    expect(sends()).toHaveLength(1);
    expect(edits()).toHaveLength(1);
    expect(edits()[0].body).toMatchObject({ chat_id: '-1001', message_id: 101, parse_mode: 'HTML', reply_markup: { inline_keyboard: [] } });
    expect(String(edits()[0].body.text)).toBe(`<b>⚪ <s>Stop reached</s>  RINGS/SOL</b>\n<blockquote>Closed above stop · Price <b>0.620</b>   −38%</blockquote>\nKeep holding.\nSolana   ${barWhen(now)}   #RINGS`);
    await scan();
    expect(calls).toHaveLength(2); // decided once
  });

  it('rule held → the 🟨 message is edited to ⚪ confirmed and one new 🟥 card goes out with sound', async () => {
    bars = series(now, [{ o: 0.6, l: 0.48, c: 0.55 }]);
    await scan();
    bars = series(now + B, [{ o: 0.6, l: 0.44, c: 0.45 }, { o: 0.45, l: 0.44, c: 0.46 }]);
    await scan();
    expect(sends().map(head)).toEqual(['<b>🟨 Stop reached  RINGS/SOL</b>', '<b>🟥 Stop hit, sell now  RINGS/SOL</b>']);
    expect(sends()[1].body).not.toHaveProperty('disable_notification');
    expect(sends()[1].body).toHaveProperty('reply_markup');
    expect(edits()).toHaveLength(1);
    expect(edits()[0].body).toMatchObject({ message_id: 101, reply_markup: { inline_keyboard: [] } });
    expect(String(edits()[0].body.text)).toMatch(/^<b>⚪ Stop reached {2}RINGS\/SOL<\/b>\n<blockquote>Closed below stop · confirmed<\/blockquote>\n/);
  });

  it('edit fails (message gone, too old) → the silent ⚪ card as a new message, no button', async () => {
    bars = series(now, [{ o: 0.6, l: 0.48, c: 0.55 }]);
    await scan();
    editFails = true;
    bars = series(now + B, [{ o: 0.6, l: 0.48, c: 0.62 }, { o: 0.62, l: 0.6, c: 0.63 }]);
    await scan();
    expect(edits()).toHaveLength(1);
    expect(sends()).toHaveLength(2);
    expect(head(sends()[1])).toBe('<b>⚪ <s>Stop reached</s>  RINGS/SOL</b>');
    expect(sends()[1].body).toMatchObject({ disable_notification: true });
    expect(sends()[1].body).not.toHaveProperty('reply_markup');
  });

  it('chat changed since the warning → no edit, the ⚪ card as a new message', async () => {
    bars = series(now, [{ o: 0.6, l: 0.48, c: 0.55 }]);
    await scan();
    await chrome.storage.sync.set({ telegram: { token: TOKEN, chatId: '-1002' } });
    bars = series(now + B, [{ o: 0.6, l: 0.48, c: 0.62 }, { o: 0.62, l: 0.6, c: 0.63 }]);
    await scan();
    expect(edits()).toHaveLength(0);
    expect(sends().map(head)).toEqual(['<b>🟨 Stop reached  RINGS/SOL</b>', '<b>⚪ <s>Stop reached</s>  RINGS/SOL</b>']);
  });

  // RSI: a steady climb; the forming bar W warns; its close decides once
  const climb = (end: number, lastClose: number) => {
    const b = series(end);
    for (let i = 40; i < b.length; i++) { const p = 1.02 ** (i - 39); Object.assign(b[i], { o: p / 1.02, h: p * 1.005, l: p / 1.025, c: p }); }
    b[b.length - 1].c = lastClose * b[b.length - 2].c;
    return b;
  };
  const W = now;
  const closedHigh = () => climb(now + B, 1); // W closes still climbing: RSI ≥ 80 → Sell 10%
  const closedLow = () => { const b = climb(now + B, 1); b[b.length - 2].c = b[b.length - 3].c * 0.9; return b; }; // RSI < 80
  const aboutW = (c: Call) => String(c.body.text).includes(barWhen(W));

  it('one outcome per bar: Sell 10% now for W, then a recompute where W is under 80 → no "no sale" for W', async () => {
    bars = climb(now, 1.01);
    await scan({ earlyRsi: true });
    expect(sends().filter(aboutW).map(head)).toEqual(['<b>🟨 RSI 80 reached  RINGS/SOL</b>']);
    bars = closedHigh();
    await scan({ earlyRsi: true });
    expect(sends().filter(aboutW).map(head)).toEqual(['<b>🟨 RSI 80 reached  RINGS/SOL</b>', '<b>🟥 Sell 10% now  RINGS/SOL</b>']);
    expect(edits().map((c) => head(c))).toEqual(['<b>⚪ RSI 80 reached  RINGS/SOL</b>']);
    const n = calls.length;
    bars = closedLow(); // the same bar, read again with other numbers (new data, a rule-code update)
    await scan({ earlyRsi: true });
    expect(calls.slice(n).filter(aboutW)).toEqual([]);
  });

  it('…and the reverse: no sale decided for W, then a recompute where W is over 80 → no Sell 10% now for W', async () => {
    bars = climb(now, 1.01);
    await scan({ earlyRsi: true });
    bars = closedLow();
    await scan({ earlyRsi: true });
    expect(edits().map((c) => head(c))).toEqual(['<b>⚪ <s>RSI 80 reached</s>  RINGS/SOL</b>']);
    expect(String(edits()[0].body.text)).toMatch(/<blockquote>Closed at RSI \d+ · Price <b>[\d.]+<\/b> {3}\+\d+%<\/blockquote>\nNo sale\. Keep holding\.\n/);
    const n = calls.length;
    bars = closedHigh();
    await scan({ earlyRsi: true });
    expect(calls.slice(n).filter(aboutW)).toEqual([]);
  });
});

// ---------------------------------------------------------------- presses

describe('the owner\'s presses: ☑️, silent, no button', () => {
  it('You entered / You sold n/of / You undid sold n/of / You closed', async () => {
    const { pressAlerts } = await import('../src/background/alerts');
    const t = { id: 'u1', chain: 'solana', pair: 'P1', symbol: 'RINGS/SOL', entry: 1, entryT: 1, sold: [], undo: null };
    const s1 = { ...t, sold: [{ t: 2000, px: 1.2 }], undo: { kind: 'sold' } };
    const all = [
      ...pressAlerts({ 'trade:u1': { newValue: t } }, 0.5),
      ...pressAlerts({ 'trade:u1': { oldValue: t, newValue: s1 } }, 0.5),
      ...pressAlerts({ 'trade:u1': { oldValue: s1, newValue: t } }, 0.5),
      ...pressAlerts({ tradeHistory: { oldValue: [], newValue: [{ ...t, closedT: 3, closePx: 1.1, result: 0.08 }] } }, 0.5),
    ];
    expect(all.map((a) => title(a.html!))).toEqual([
      '<b>☑️ You entered  RINGS/SOL</b>', '<b>☑️ You sold 1/10  RINGS/SOL</b>', '<b>☑️ You undid sold 1/10  RINGS/SOL</b>', '<b>☑️ You closed  RINGS/SOL</b>',
    ]);
    for (const a of all) expect([a.silent, a.button]).toEqual([true, undefined]);
    expect(all[2].key).toBe('P1|u1|undo1|2000');
  });
});

// ---------------------------------------------------------------- Send sample alerts

describe('Settings → Telegram: Send sample alerts', () => {
  it('🟨, edited to ⚪ after 10 s, then 🟥 Sell 10% now, 🟩 Entry now, ☑️ You sold 1/10 — 4 messages and 1 edit, footer "Sample"', async () => {
    vi.resetModules();
    const env = installChromeMock();
    env.sync.telegram = { token: TOKEN, chatId: '-1001' }; // no "Send from this computer" needed
    const calls: Call[] = [];
    let id = 0;
    globalThis.fetch = vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ method: url.split('/').pop()!, body: JSON.parse(String(init!.body)) });
      return new Response(JSON.stringify({ ok: true, result: { message_id: ++id } }));
    }) as unknown as typeof fetch;
    const waits: number[] = [];
    const { sendSamples } = await import('../src/background/telegram');
    await sendSamples(undefined, async (ms) => { waits.push(ms); });
    expect(calls.map((c) => [c.method, title(String(c.body.text))])).toEqual([
      ['sendMessage', '<b>🟨 RSI 80 reached  SAMPLE/SOL</b>'],
      ['editMessageText', '<b>⚪ <s>RSI 80 reached</s>  SAMPLE/SOL</b>'],
      ['sendMessage', '<b>🟥 Sell 10% now  SAMPLE/SOL</b>'],
      ['sendMessage', '<b>🟩 Entry now  SAMPLE/SOL</b>'],
      ['sendMessage', '<b>☑️ You sold 1/10  SAMPLE/SOL</b>'],
    ]);
    expect(waits).toEqual([10_000]);
    expect(calls[1].body).toMatchObject({ message_id: 1 });
    for (const c of calls) expect(String(c.body.text)).toMatch(/\nSolana {3}Sample {3}#SAMPLE$/);
    expect(calls[4].body).toMatchObject({ disable_notification: true });
    expect(calls[4].body).not.toHaveProperty('reply_markup');
    expect(Object.keys(sampleCards())).toEqual(['heads', 'closed', 'sell', 'entry', 'sold']);
  });

  it('the button in the side panel sends tg:samples', async () => {
    vi.resetModules();
    installChromeMock();
    const sent: unknown[] = [];
    (chrome.runtime as unknown as { sendMessage: (m: unknown) => Promise<unknown> }).sendMessage = async (m) => {
      sent.push(m);
      return { ok: true, data: { token: '••••', chatId: '-1001', threadId: null, sendFromHere: true, ready: true, status: { lastOkAt: null, lastError: null, lastErrorAt: null } } };
    };
    const { S } = await import('../src/sidepanel/store');
    S.tg = { token: '••••', chatId: '-1001', threadId: null, sendFromHere: true, ready: true, status: { lastOkAt: null, lastError: null, lastErrorAt: null } };
    const { settingsView } = await import('../src/sidepanel/pages/settings');
    const v = settingsView({ open() {}, refresh: () => v.update(), setTheme() {} });
    v.update();
    const btn = [...v.root.querySelectorAll('button')].find((b) => b.textContent === 'Send sample alerts')!;
    expect(btn).toBeTruthy();
    btn.click();
    await Promise.resolve();
    expect(sent).toContainEqual({ type: 'tg:samples' });
  });
});
