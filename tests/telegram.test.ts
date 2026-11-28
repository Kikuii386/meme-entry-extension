// Telegram and alerts (v0.3 spec §7): exact texts, de-duplication, only the "send from this computer"
// machine sends, retries, and the bot token never reaches the error log or the diagnostics.
import {
  closedText, enteredText, entryText, sell1Text, sellAllText, soldText, stopText,
} from '../src/shared/alertText';
import { maskToken, normalizeTelegram, parseChatTarget, scrub, telegramReady } from '../src/background/telegram';
import { installChromeMock } from './chromeMock';

const TOKEN = '123456789:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw';
const BAR = 1_699_981_200 + 14 * 3600 + 15 * 60; // 14:15 Bangkok

describe('alert texts match the spec (plain text, no emoji, no middle dot)', () => {
  const all = [
    entryText({ name: 'RINGS/SOL', chain: 'solana', pair: 'PAIR1', barT: BAR, price: 0.000731, ch3d: -0.152, ch24h: -0.104, stopFrac: 0.5 }),
    enteredText('RINGS/SOL', 0.000731, 0.5),
    sell1Text('RINGS/SOL', BAR + 4 * 3600 + 900, 82.4, 3),
    sellAllText('RINGS/SOL', BAR + 6 * 3600 + 2700, 0.000731),
    stopText('RINGS/SOL', 0.000731, 0.5),
    soldText('RINGS/SOL', 4),
    closedText('RINGS/SOL', 0.182),
  ];
  it('exact strings', () => {
    expect(all[0]).toBe('Entry  RINGS/SOL  Solana\nBar 14:15  Price 0.000731  3d −15.2%  24h −10.4%\nStop 0.000366 (−50%)\nhttps://dexscreener.com/solana/PAIR1');
    expect(all[1]).toBe('Entered  RINGS/SOL  Entry 0.000731  Stop 0.000366');
    expect(all[2]).toBe('Sell 10%  RINGS/SOL  Bar 18:30  RSI 82  Sold 3/9');
    expect(all[3]).toBe('Sell All  RINGS/SOL  Bar 21:00  back to entry 0.000731');
    expect(all[4]).toBe('Stop Hit  RINGS/SOL  0.000366 (−50%)');
    expect(all[5]).toBe('Sold 4/9  RINGS/SOL');
    expect(all[6]).toBe('Closed  RINGS/SOL  +18.2%');
    expect(closedText('RINGS/SOL', null)).toBe('Closed  RINGS/SOL');
  });
  it('no emoji, no middle dot, no ALL-CAPS words of our own', () => {
    for (const t of all) {
      expect(t).not.toMatch(/\p{Extended_Pictographic}/u);
      expect(t).not.toContain('·');
      const words = t.replace(/RINGS\/SOL|https:\S+/g, '').match(/\b[A-Z]{3,}\b/g) ?? [];
      expect(words.filter((w) => w !== 'RSI')).toEqual([]);
    }
  });
});

describe('token handling', () => {
  it('masked in the settings, scrubbed from any error text, format checked', () => {
    expect(maskToken(TOKEN)).toBe('••••••••Dsaw');
    expect(scrub(`fetch https://api.telegram.org/bot${TOKEN}/sendMessage failed`, TOKEN)).not.toContain(TOKEN.split(':')[1]);
    expect(scrub(`x ${TOKEN} y`, TOKEN)).toBe('x ••• y');
    expect(telegramReady({ token: TOKEN, chatId: '-1002291000', threadId: null })).toBe(true);
    expect(telegramReady({ token: 'nope', chatId: '-1002291000', threadId: null })).toBe(false);
    expect(telegramReady({ token: TOKEN, chatId: '', threadId: null })).toBe(false);
  });
});

describe('parseChatTarget: chat id and forum topic from what was pasted', () => {
  it('plain id, id_topic, #id_topic, a Telegram Web link and @channel', () => {
    expect(parseChatTarget('-1003186953408')).toEqual({ chatId: '-1003186953408', threadId: null });
    expect(parseChatTarget('-1003186953408_4')).toEqual({ chatId: '-1003186953408', threadId: 4 });
    expect(parseChatTarget('#-1003186953408_4')).toEqual({ chatId: '-1003186953408', threadId: 4 });
    expect(parseChatTarget('https://web.telegram.org/a/#-1003186953408_4')).toEqual({ chatId: '-1003186953408', threadId: 4 });
    expect(parseChatTarget('  -1003186953408_4  ')).toEqual({ chatId: '-1003186953408', threadId: 4 });
    expect(parseChatTarget('@channelname')).toEqual({ chatId: '@channelname', threadId: null });
    expect(parseChatTarget('123456789')).toEqual({ chatId: '123456789', threadId: null });
  });
  it('junk is rejected', () => {
    for (const s of ['', 'abc', '@abc', '@chan name', '-100abc', '-1003186953408_', '-1003186953408_x', '_4', '-100_4_5', 'https://t.me/c/3186953408/4', '#', '1.5'])
      expect(parseChatTarget(s), s).toBeNull();
  });
  it('the stored setting keeps the topic; anything else becomes null', () => {
    expect(normalizeTelegram({ token: 't', chatId: '-1', threadId: 4 }).threadId).toBe(4);
    expect(normalizeTelegram({ token: 't', chatId: '-1' }).threadId).toBeNull();
    for (const t of [0, -2, 1.5, '4', null]) expect(normalizeTelegram({ token: 't', chatId: '-1', threadId: t }).threadId).toBeNull();
  });
});

describe('emit: de-dup, who sends, retries', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
  });
  afterEach(() => vi.useRealTimers());

  const tgFetch = (status = 200, description?: string) => {
    const calls: { url: string; body: unknown }[] = [];
    globalThis.fetch = vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url, body: init?.body ? JSON.parse(String(init.body)) : null });
      return new Response(JSON.stringify({ ok: status === 200, ...(description ? { description } : {}) }), { status });
    }) as unknown as typeof fetch;
    return calls;
  };
  const run = async <T>(p: Promise<T>) => {
    for (let k = 0; k < 60; k++) {
      const done = await Promise.race([p.then(() => true, () => true), Promise.resolve(false)]);
      if (done) break;
      await vi.advanceTimersByTimeAsync(1000);
    }
    return p;
  };

  it('sends once per key, only from the computer with "Send alerts from this computer" on', async () => {
    const env = installChromeMock();
    env.sync.telegram = { token: TOKEN, chatId: '-1001' };
    const calls = tgFetch();
    const { emit } = await import('../src/background/alerts');
    expect(await run(emit({ key: 'P|1|entry', text: 'Entry  X/SOL  Solana' }))).toBe(true);
    expect(calls).toHaveLength(0); // switch off on this computer
    env.store.sendFromHere = true;
    expect(await run(emit({ key: 'P|2|entry', text: 'Entry  X/SOL  Solana' }))).toBe(true);
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe(`https://api.telegram.org/bot${TOKEN}/sendMessage`);
    expect(calls[0].body).toMatchObject({ chat_id: '-1001', text: 'Entry  X/SOL  Solana' });
    expect(calls[0].body).not.toHaveProperty('message_thread_id'); // no topic set
    expect(await run(emit({ key: 'P|2|entry', text: 'again' }))).toBe(false); // de-duplicated
    expect(calls).toHaveLength(1);
  });

  it('a forum topic is sent as message_thread_id', async () => {
    const env = installChromeMock();
    env.sync.telegram = { token: TOKEN, chatId: '-1003186953408', threadId: 4 };
    env.store.sendFromHere = true;
    const calls = tgFetch();
    const { emit } = await import('../src/background/alerts');
    await run(emit({ key: 'P|9|entry', text: 'Entry  X/SOL  Solana' }));
    expect(calls).toHaveLength(1);
    expect(calls[0].body).toMatchObject({ chat_id: '-1003186953408', message_thread_id: 4, text: 'Entry  X/SOL  Solana' });
  });

  it("Telegram's own reason (message thread not found) is the test-message error and the diagnostics status — no retry on 400", async () => {
    const env = installChromeMock();
    env.sync.telegram = { token: TOKEN, chatId: '-1003186953408', threadId: 99 };
    const calls = tgFetch(400, 'Bad Request: message thread not found');
    const { sendTelegram } = await import('../src/background/telegram');
    await expect(run(sendTelegram('Test'))).rejects.toThrow(/HTTP 400 \(api\.telegram\.org\): Bad Request: message thread not found/);
    expect(calls).toHaveLength(1);
    expect((env.store.telegramStatus as { lastError: string }).lastError).toMatch(/message thread not found/);
    expect((env.store.errorLog as { source: string; message: string }[])[0]).toMatchObject({ source: 'Telegram', message: expect.stringMatching(/message thread not found/) });
  });

  it('keys are kept 7 days', async () => {
    const { pruneSent, SENT_KEEP_MS } = await import('../src/background/alerts');
    expect(SENT_KEEP_MS).toBe(7 * 86400_000);
    expect(pruneSent({ a: 1000, b: 1000 + SENT_KEEP_MS }, 1000 + SENT_KEEP_MS + 1)).toEqual({ b: 1000 + SENT_KEEP_MS });
  });

  it('retries 3 times, then logs a scrubbed error and shows it in the diagnostics status — never the token', async () => {
    const env = installChromeMock();
    env.sync.telegram = { token: TOKEN, chatId: '-1001' };
    env.store.sendFromHere = true;
    const calls = tgFetch(502);
    const { emit } = await import('../src/background/alerts');
    await run(emit({ key: 'P|3|stop', text: 'Stop Hit  X/SOL  0.1 (−50%)' }));
    expect(calls).toHaveLength(4); // 1 + 3 retries
    expect(JSON.stringify(env.store)).not.toContain(TOKEN.split(':')[1]); // only the (synced) setting holds it
    expect((env.store.telegramStatus as { lastError: string }).lastError).toMatch(/HTTP 502/);
    expect((env.store.errorLog as { source: string }[])[0].source).toBe('Telegram');
  });

  it('button presses become alerts from storage changes (here or from another computer)', async () => {
    const { pressAlerts } = await import('../src/background/alerts');
    const t = { id: 'u1', chain: 'solana', pair: 'P1', symbol: 'RINGS/SOL', entry: 0.000731, entryT: 1, sold: [], undo: null };
    const entered = pressAlerts({ 'trade:u1': { newValue: t } }, 0.5);
    expect(entered).toEqual([{ key: 'P1|u1|entered', text: 'Entered  RINGS/SOL  Entry 0.000731  Stop 0.000366', ref: { chain: 'solana', pair: 'P1' } }]);
    const sold = pressAlerts({ 'trade:u1': { oldValue: t, newValue: { ...t, sold: [{ t: 2, px: 1 }] } } }, 0.5);
    expect(sold.map((a) => [a.key, a.text])).toEqual([['P1|u1|sold1', 'Sold 1/9  RINGS/SOL']]);
    const closed = pressAlerts({ tradeHistory: { oldValue: [], newValue: [{ ...t, closedT: 3, closePx: 0.0009, result: 0.182 }] } }, 0.5);
    expect(closed.map((a) => [a.key, a.text])).toEqual([['P1|u1|closed', 'Closed  RINGS/SOL  +18.2%']]);
    expect(pressAlerts({ 'trade:u1': { oldValue: t, newValue: { ...t, entry: 0.0007 } } }, 0.5)).toEqual([]); // Edit entry: no message
  });
});

describe('held trades are scanned every cycle and alert their rules', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
  });
  afterEach(() => vi.useRealTimers());

  it('a strong run after the entry sends Sell 10% for each RSI > 80 bar, with the bar time and Sold n/9', async () => {
    const env = installChromeMock();
    env.sync.telegram = { token: TOKEN, chatId: '-1001' };
    env.store.sendFromHere = true;
    const now = Math.floor(Date.now() / 1000 / 900) * 900;
    const n = 120;
    const cs = Array.from({ length: n }, (_, i) => {
      const p = i < 80 ? 1 : 1.04 ** (i - 79);
      return { t: now - (n - 1 - i) * 900, o: p / 1.03, h: p * 1.01, l: p / 1.04, c: p, v: 1 };
    });
    const texts: string[] = [];
    globalThis.fetch = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.includes('telegram')) {
        texts.push(JSON.parse(String(init!.body)).text);
        return new Response('{"ok":true}');
      }
      return new Response(JSON.stringify({ data: { attributes: { ohlcv_list: cs.slice().reverse().map((x) => [x.t, x.o, x.h, x.l, x.c, x.v]) } } }));
    }) as unknown as typeof fetch;
    env.sync['trade:u1'] = { id: 'u1', chain: 'solana', pair: 'P1', symbol: 'RINGS/SOL', entry: 1, entryT: (now - 45 * 900) * 1000, sold: [], undo: null };
    const wl = await import('../src/background/watchlist');
    const { DEFAULT_SETTINGS } = await import('../src/core/settings');
    const p = wl.scanHoldings(DEFAULT_SETTINGS);
    for (let k = 0; k < 120; k++) await vi.advanceTimersByTimeAsync(1000);
    expect(await p).toBe(1);
    const sells = texts.filter((t) => t.startsWith('Sell 10%'));
    expect(sells.length).toBeGreaterThan(0);
    for (const t of sells) expect(t).toMatch(/^Sell 10% {2}RINGS\/SOL {2}Bar \d{2}:\d{2} {2}RSI \d+ {2}Sold 0\/9$/);
    const again = texts.length;
    const p2 = wl.scanHoldings(DEFAULT_SETTINGS);
    for (let k = 0; k < 20; k++) await vi.advanceTimersByTimeAsync(1000);
    await p2;
    expect(texts.length).toBe(again); // the same bars are not sent twice
  });
});

describe('alert values as market cap (default) or price', () => {
  const v = { supply: 1e9, unit: 'mcap' as const }; // 0.000731 × 1e9 = $731K
  it('MC with a supply: Entry, Entered, Sell All, Stop Hit', () => {
    expect(entryText({ name: 'RINGS/SOL', chain: 'solana', pair: 'P1', barT: BAR, price: 0.000731, ch3d: -0.152, ch24h: -0.104, stopFrac: 0.5, ...v }))
      .toBe('Entry  RINGS/SOL  Solana\nBar 14:15  MC $731K  3d −15.2%  24h −10.4%\nStop $365.5K (−50%)\nhttps://dexscreener.com/solana/P1');
    expect(enteredText('RINGS/SOL', 0.000731, 0.5, v)).toBe('Entered  RINGS/SOL  Entry $731K  Stop $365.5K');
    expect(sellAllText('RINGS/SOL', BAR + 6 * 3600 + 2700, 0.000731, v)).toBe('Sell All  RINGS/SOL  Bar 21:00  back to entry $731K');
    expect(stopText('RINGS/SOL', 0.000731, 0.5, v)).toBe('Stop Hit  RINGS/SOL  $365.5K (−50%)');
  });
  it('no supply, or the Price setting → the price as before', () => {
    const e = entryText({ name: 'X/SOL', chain: 'solana', pair: 'P1', barT: BAR, price: 0.000731, ch3d: -0.2, ch24h: -0.1, stopFrac: 0.5, supply: null, unit: 'mcap' });
    expect(e).toContain('Price 0.000731');
    expect(enteredText('X/SOL', 0.000731, 0.5, { supply: 1e9, unit: 'price' })).toBe('Entered  X/SOL  Entry 0.000731  Stop 0.000366');
  });
  it('the Entered press alert uses the supply recorded with the trade', async () => {
    const { pressAlerts } = await import('../src/background/alerts');
    const t = { id: 'u1', chain: 'solana', pair: 'P1', symbol: 'RINGS/SOL', entry: 0.000731, entryT: 1, sold: [], undo: null, supply: 1e9 };
    expect(pressAlerts({ 'trade:u1': { newValue: t } }, 0.5, 'mcap')[0].text).toBe('Entered  RINGS/SOL  Entry $731K  Stop $365.5K');
  });
});
