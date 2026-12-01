// Telegram and alerts (v0.3 spec §7): exact texts, de-duplication, only the "send from this computer"
// machine sends, retries, and the bot token never reaches the error log or the diagnostics.
import {
  closedCard, enteredCard, entryCard, escHtml, hashtag, ordinal, sell1Card, sellAllCard, soldCard, stopCard, testCard,
} from '../src/shared/alertText';
import { maskToken, normalizeTelegram, parseChatTarget, scrub, telegramBody, telegramReady } from '../src/background/telegram';
import { installChromeMock } from './chromeMock';

const TOKEN = '123456789:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw';
const BAR = 1_699_981_200 + 14 * 3600 + 15 * 60; // 14:15 Bangkok

describe('alert cards match the owner\'s templates (Telegram HTML, v0.4.3)', () => {
  const T30 = Date.UTC(2026, 10, 29, 17, 0) / 1000; // 30 Nov 00:00 Bangkok
  const mc = { supply: 1e9, unit: 'mcap' as const };
  const entry = entryCard({ name: 'FIONA/SOL', chain: 'solana', barT: T30, price: 0.000662, ch3d: -0.529, ch24h: -0.393, buyBelow: 0.0007, stopFrac: 0.5, ...mc });
  const sell = sell1Card({ name: 'FIONA/SOL', barT: T30 + 18 * 3600 + 1800, price: 0.0016, entry: 0.000661, rsi: 83.2, sold: 4, ...mc });
  const all = sellAllCard({ name: 'FIONA/SOL', barT: T30 + 21 * 3600, price: 0.00125, entry: 0.000661, floor: 0.0013, ...mc });
  const stop = stopCard({ name: 'FIONA/SOL', barT: T30 + 18 * 3600 + 900, price: 0.000318, entry: 0.000662, stopFrac: 0.5, ...mc });
  const cards = [entry, sell, all, stop, enteredCard('FIONA/SOL', 0.000662, 0.5, mc), soldCard('FIONA/SOL', 5, 0.0016, mc), closedCard('FIONA/SOL', 0.314), testCard()];

  it('exact HTML', () => {
    expect(entry.html).toBe('<b>Entry  FIONA/SOL</b>  Solana\n<blockquote>MC <b>$662K</b>\n3d −52.9%   24h −39.3%\nBuy below $700K\nStop $331K (−50%)</blockquote>\n30 Nov, bar 00:00   #FIONA');
    expect(sell.html).toBe('<b>Sell 10%  FIONA/SOL</b>\n<blockquote>MC <b>$1.6M</b>   +142%\nRSI 83</blockquote>\n5th sale of 9 (sold 4 so far)\n30 Nov, bar 18:30   #FIONA');
    expect(all.html).toBe("<b>Sell All  FIONA/SOL</b>\n<blockquote>Closed below floor $1.3M\nMC <b>$1.25M</b>   +89%</blockquote>\nSell what's left, keep the last 10%\n30 Nov, bar 21:00   #FIONA");
    expect(stop.html).toBe("<b>Stop Hit  FIONA/SOL</b>\n<blockquote>Closed below $331K (−50%)\nMC <b>$318K</b>   −52%</blockquote>\nSell what's left, keep the last 10%\n30 Nov, bar 18:15   #FIONA");
    expect(cards[4].html).toBe('<b>Entered  FIONA/SOL</b>   MC $662K   Stop $331K');
    expect(cards[5].html).toBe('<b>Sold 5/9  FIONA/SOL</b>   MC $1.6M');
    expect(cards[6].html).toBe('<b>Closed  FIONA/SOL</b>   +31.4%');
    expect(closedCard('FIONA/SOL', null).html).toBe('<b>Closed  FIONA/SOL</b>');
    expect(cards[7].html).toBe('<b>Test  Dexie Entry</b>\nAlerts are sent from this computer');
  });
  it('the plain text is the same message without tags (Chrome notifications, HTML fallback)', () => {
    expect(entry.text).toBe('Entry  FIONA/SOL  Solana\nMC $662K\n3d −52.9%   24h −39.3%\nBuy below $700K\nStop $331K (−50%)\n30 Nov, bar 00:00   #FIONA');
    expect(stop.text.split('\n')[0]).toBe('Stop Hit  FIONA/SOL');
  });
  it('the price setting, or no supply → "Price" and the price', () => {
    const e = entryCard({ name: 'X/SOL', chain: 'solana', barT: T30, price: 0.000731, ch3d: -0.2, ch24h: -0.1, buyBelow: 0.0008, stopFrac: 0.5, supply: null, unit: 'mcap' });
    expect(e.html).toContain('<blockquote>Price <b>0.000731</b>');
    expect(e.html).toContain('Buy below 0.000800');
    expect(enteredCard('X/SOL', 0.000731, 0.5, { supply: 1e9, unit: 'price' }).html).toBe('<b>Entered  X/SOL</b>   Price 0.000731   Stop 0.000366');
  });
  it('every value is escaped: & < > in a symbol', () => {
    const c = sell1Card({ name: '<A&B>/SOL', barT: T30, price: 1, entry: 0.5, rsi: 81, sold: 0, unit: 'price' });
    expect(c.html).toContain('<b>Sell 10%  &lt;A&amp;B&gt;/SOL</b>');
    expect(c.html).not.toMatch(/<A|A&B|B>/);
    expect(c.html).toContain('#AB');
    expect(c.text).toContain('Sell 10%  <A&B>/SOL');
    expect(escHtml('a & <b>')).toBe('a &amp; &lt;b&gt;');
  });
  it('hashtag: the base symbol with only [A-Za-z0-9_], left out when no letter is left', () => {
    expect(hashtag('FIONA/SOL')).toBe('#FIONA');
    expect(hashtag('$WIF/SOL')).toBe('#WIF');
    expect(hashtag('PEPE_2.0/WETH')).toBe('#PEPE_20');
    expect(hashtag('狗狗/SOL')).toBe('');
    expect(hashtag('1000/SOL')).toBe('');
    const noTag = stopCard({ name: '狗狗/SOL', price: 0.4, entry: 1, stopFrac: 0.5, unit: 'price' });
    expect(noTag.html.endsWith("keep the last 10%")).toBe(true);
    expect(sellAllCard({ name: '狗狗/SOL', barT: T30, price: 1, entry: 1, floor: 1, unit: 'price' }).html.endsWith('30 Nov, bar 00:00')).toBe(true);
  });
  it('result % only against an Entered price', () => {
    expect(sell1Card({ name: 'X/SOL', barT: T30, price: 2, entry: null, rsi: 85, sold: 0, unit: 'price' }).html).toContain('<blockquote>Price <b>2.00</b>\nRSI 85');
    expect(sellAllCard({ name: 'X/SOL', barT: T30, price: 2, entry: 0, floor: 1, unit: 'price' }).html).toContain('Price <b>2.00</b></blockquote>');
  });
  it('ordinals 1st … 9th; the first sale says sold 0 so far', () => {
    expect([1, 2, 3, 4, 5, 6, 7, 8, 9].map(ordinal)).toEqual(['1st', '2nd', '3rd', '4th', '5th', '6th', '7th', '8th', '9th']);
    expect(sell1Card({ name: 'X/SOL', barT: T30, price: 2, entry: 1, rsi: 85, sold: 0, unit: 'price' }).html).toContain('1st sale of 9 (sold 0 so far)');
  });
  it('no emoji, no middle dot, no ALL-CAPS words of our own', () => {
    for (const c of cards) {
      expect(c.html).not.toMatch(/\p{Extended_Pictographic}/u);
      expect(c.html).not.toContain('·');
      const words = c.text.replace(/FIONA\/SOL|#FIONA|\$[\d.]+[KMB]/g, '').match(/\b[A-Z]{3,}\b/g) ?? [];
      expect(words.filter((w: string) => w !== 'RSI')).toEqual([]);
    }
  });
});

describe('sendMessage body: HTML, button only on signals, silent only on presses', () => {
  const cfg = { token: TOKEN, chatId: '-1001', threadId: 4 };
  const c = testCard();
  it('a card goes as HTML with the topic and no link preview', () => {
    expect(telegramBody(cfg, c)).toEqual({ chat_id: '-1001', message_thread_id: 4, text: c.html, parse_mode: 'HTML', disable_web_page_preview: true });
  });
  it('the button and the silent flag only when asked; plain fallback has no parse_mode', () => {
    expect(telegramBody(cfg, c, { buttonUrl: 'https://dexscreener.com/solana/P1' }).reply_markup).toEqual({ inline_keyboard: [[{ text: 'Open on Dexscreener', url: 'https://dexscreener.com/solana/P1' }]] });
    expect(telegramBody(cfg, c, { silent: true })).toMatchObject({ disable_notification: true });
    expect(telegramBody(cfg, c, { silent: true })).not.toHaveProperty('reply_markup');
    const plain = telegramBody(cfg, c, {}, false);
    expect(plain).not.toHaveProperty('parse_mode');
    expect(plain.text).toBe(c.text);
    expect(telegramBody(cfg, 'plain text')).not.toHaveProperty('parse_mode');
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

  it('signal alerts carry the Open on Dexscreener button; presses go silent without one', async () => {
    const env = installChromeMock();
    env.sync.telegram = { token: TOKEN, chatId: '-1001' };
    env.store.sendFromHere = true;
    const calls = tgFetch();
    const { emit, cardAlert } = await import('../src/background/alerts');
    const ref = { chain: 'solana', pair: 'P1' };
    await run(emit(cardAlert('P1|1|stop', stopCard({ name: 'X/SOL', price: 0.4, entry: 1, stopFrac: 0.5, unit: 'price' }), ref, { button: true })));
    await run(emit(cardAlert('P1|u1|entered', enteredCard('X/SOL', 1, 0.5), ref, { silent: true })));
    expect(calls).toHaveLength(2);
    expect(calls[0].body).toMatchObject({ parse_mode: 'HTML', reply_markup: { inline_keyboard: [[{ text: 'Open on Dexscreener', url: 'https://dexscreener.com/solana/P1' }]] } });
    expect(calls[0].body).not.toHaveProperty('disable_notification');
    expect(calls[1].body).toMatchObject({ parse_mode: 'HTML', disable_notification: true });
    expect(calls[1].body).not.toHaveProperty('reply_markup');
  });

  it('HTML refused ("can\'t parse entities") → sent once more as plain text', async () => {
    const env = installChromeMock();
    env.sync.telegram = { token: TOKEN, chatId: '-1001' };
    env.store.sendFromHere = true;
    const calls: { body: Record<string, unknown> }[] = [];
    globalThis.fetch = vi.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body));
      calls.push({ body });
      return body.parse_mode
        ? new Response(JSON.stringify({ ok: false, description: "Bad Request: can't parse entities: Unsupported start tag" }), { status: 400 })
        : new Response('{"ok":true}');
    }) as unknown as typeof fetch;
    const { emit, cardAlert } = await import('../src/background/alerts');
    const c = sellAllCard({ name: 'X/SOL', barT: BAR, price: 1.2, entry: 1, floor: 1.25, unit: 'price' });
    await run(emit(cardAlert('P1|2|sellAll', c, { chain: 'solana', pair: 'P1' }, { button: true })));
    expect(calls).toHaveLength(2);
    expect(calls[0].body.text).toBe(c.html);
    expect(calls[1].body).not.toHaveProperty('parse_mode');
    expect(calls[1].body.text).toBe(c.text);
    expect(calls[1].body.reply_markup).toBeTruthy(); // the button stays
    expect((env.store.telegramStatus as { lastOkAt: number | null }).lastOkAt).not.toBeNull();
  });

  it('keys are kept 14 days — longer than the 1000 bars of 15m the held-trade scan looks back over (audit)', async () => {
    const { pruneSent, SENT_KEEP_MS } = await import('../src/background/alerts');
    // with 7 days, a Sell 10% bar 7–10.4 days old was still in the scanned window after its key was dropped → sent again
    expect(SENT_KEEP_MS).toBeGreaterThan(1000 * 15 * 60_000);
    expect(SENT_KEEP_MS).toBe(14 * 86400_000);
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
    expect(entered).toEqual([{
      key: 'P1|u1|entered', text: 'Entered  RINGS/SOL   Price 0.000731   Stop 0.000366', html: '<b>Entered  RINGS/SOL</b>   Price 0.000731   Stop 0.000366',
      ref: { chain: 'solana', pair: 'P1' }, silent: true,
    }]);
    const sold = pressAlerts({ 'trade:u1': { oldValue: t, newValue: { ...t, sold: [{ t: 2, px: 1 }] } } }, 0.5);
    expect(sold.map((a) => [a.key, a.html, a.silent, a.button])).toEqual([['P1|u1|sold1|2', '<b>Sold 1/9  RINGS/SOL</b>   Price 1.00', true, undefined]]);
    const closed = pressAlerts({ tradeHistory: { oldValue: [], newValue: [{ ...t, closedT: 3, closePx: 0.0009, result: 0.182 }] } }, 0.5);
    expect(closed.map((a) => [a.key, a.html, a.silent, a.button])).toEqual([['P1|u1|closed', '<b>Closed  RINGS/SOL</b>   +18.2%', true, undefined]]);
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
    const sells = texts.filter((t) => t.startsWith('<b>Sell 10%'));
    expect(sells.length).toBeGreaterThan(0);
    for (const t of sells) {
      expect(t).toMatch(/^<b>Sell 10% {2}RINGS\/SOL<\/b>\n<blockquote>Price <b>[\d.]+<\/b> {3}[+−]?\d+(\.\d)?%\nRSI \d+<\/blockquote>\n1st sale of 9 \(sold 0 so far\)\n\d{1,2} [A-Z][a-z]{2}, bar \d{2}:\d{2} {3}#RINGS$/);
    }
    const again = texts.length;
    const p2 = wl.scanHoldings(DEFAULT_SETTINGS);
    for (let k = 0; k < 20; k++) await vi.advanceTimersByTimeAsync(1000);
    await p2;
    expect(texts.length).toBe(again); // the same bars are not sent twice
  });
});

describe('alert values as market cap (default) or price', () => {
  it('the Entered press alert uses the supply recorded with the trade', async () => {
    const { pressAlerts } = await import('../src/background/alerts');
    const t = { id: 'u1', chain: 'solana', pair: 'P1', symbol: 'RINGS/SOL', entry: 0.000731, entryT: 1, sold: [], undo: null, supply: 1e9 };
    expect(pressAlerts({ 'trade:u1': { newValue: t } }, 0.5, 'mcap')[0].html).toBe('<b>Entered  RINGS/SOL</b>   MC $731K   Stop $365.5K');
  });
});
