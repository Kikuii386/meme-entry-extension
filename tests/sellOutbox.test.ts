// @vitest-environment happy-dom
// v0.8.8 (owner, audit 28 Dec): a sell alert is never lost. Telegram down when "Stop hit" goes out lost it for good; a
// sender asleep for 3 h sent 13 "Sell 10% now" cards with old prices; GeckoTerminal 429 for an hour with the price under
// the stop said nothing. Now: an outbox that keeps a card until Telegram took it, one card per trade with the rule due
// now, heads-ups from the live price while the candles are missing, and reminders for Stop and Sell all.
import { liveSeries } from '../src/core/candles';
import type { Candle } from '../src/core/types';
import type { UserTrade } from '../src/shared/trades';
import { installChromeMock, type ChromeEnv } from './chromeMock';
import { cleanPair, gtBody } from './world';

const BAR = 900_000;
const MIN = 60_000;
/** 13:00 Bangkok, a 15m close */
const T0 = Date.UTC(2026, 11, 28, 6, 0);
const TOKEN = '123456:' + 'A'.repeat(35);
const addr = (i: number) => `PoOL${String(i).padStart(3, '0')}aBcDeFgHiJkLmNoPqRsTuVwXyZaBcDeFgHiJ`;

interface Net {
  tg: { at: number; method: string; text: string }[];
  /** Telegram: down = network error, a number = that HTTP status */
  tgDown: boolean | number;
  gtStatus: number | 'timeout' | null;
  dexDown: boolean;
  gt: number;
  price: number;
  /** close of the bar opening at `t` (unix s) */
  close: (t: number) => number;
}
let env: ChromeEnv, net: Net;
const head = (m: { text: string }) => m.text.split('\n')[0].replace(/<[^>]+>/g, '');
const heads = () => net.tg.filter((m) => m.method === 'sendMessage').map(head);
const sells = () => heads().filter((x) => x.startsWith('🟥'));

function serve() {
  globalThis.fetch = vi.fn(async (u: string, init?: { body?: string; signal?: AbortSignal }) => {
    const res = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s });
    if (u.includes('api.telegram.org')) {
      if (net.tgDown === true) throw new TypeError('Failed to fetch');
      if (net.tgDown) return res({ ok: false, description: 'Forbidden: bot was kicked' }, net.tgDown);
      net.tg.push({ at: Date.now(), method: u.split('/').pop()!, text: String((JSON.parse(init!.body!) as { text: string }).text) });
      return res({ ok: true, result: { message_id: net.tg.length } });
    }
    if (u.includes('api.dexscreener.com')) {
      if (net.dexDown) throw new TypeError('Failed to fetch');
      const m = /\/pairs\/[^/]+\/(.+)$/.exec(u);
      return res({ pairs: m ? decodeURIComponent(m[1]).split(',').map((a) => ({ ...cleanPair(), pairAddress: a, priceUsd: String(net.price) })) : [] });
    }
    net.gt++;
    if (net.gtStatus === 'timeout') return new Promise((_r, j) => init!.signal!.addEventListener('abort', () => j(new Error('aborted'))));
    if (net.gtStatus) return res({}, net.gtStatus);
    const forming = Math.floor(Date.now() / BAR) * 900;
    const limit = Number(new URL(u).searchParams.get('limit'));
    const cs: Candle[] = Array.from({ length: 1000 }, (_, i) => {
      const t = forming - (999 - i) * 900;
      const c = t === forming ? net.price : net.close(t), o = net.close(t - 900);
      return { t, o, h: Math.max(o, c), l: Math.min(o, c), c, v: 50 };
    });
    return res(gtBody(cs.slice(-limit)));
  }) as unknown as typeof fetch;
}
const trade = (o: Partial<UserTrade> = {}): UserTrade => ({ id: 'u0', chain: 'solana', pair: addr(0), symbol: 'WOJAK/SOL', entry: 1, entryT: T0 - 2 * 3600_000, sold: [], undo: null, token: 'TK', supply: 1e9, ...o });
/** a flat pool: closes alternate around 1 (RSI ~50) */
const flat = (t: number) => (t / 900) % 2 ? 1.0005 : 0.9995;
/** RSI ≥ 80 from the bar closing at `fromMs` to the one closing at `toMs`: rising closes */
const rising = (fromMs: number, toMs: number) => (t: number) => {
  const k = (t * 1000 + BAR - fromMs) / BAR;
  if (k < 0) return flat(t);
  const top = (toMs - fromMs) / BAR;
  return k <= top ? 1.05 + 0.05 * k : 1.05 + 0.05 * top - 0.12 * Math.min(4, k - top);
};

type Bg = typeof import('../src/background/index');
let bg: Bg;
/** a new service worker (nothing in memory survives) */
async function worker() {
  vi.resetModules();
  bg = await import('../src/background/index');
  await bg.whenReady();
}
/** the machine runs until `t`: Chrome fires the alarms, one minute at a time */
async function runTo(t: number, o: { asleep?: boolean } = {}) {
  while (Date.now() < t) {
    if (!o.asleep) for (const a of [...env.alarms.values()]) {
      const every = (a.periodInMinutes ?? 1) * MIN;
      if (Math.floor(Date.now() / every) !== Math.floor((Date.now() - 10_000) / every)) bg.alarmForTests(a.name);
    }
    await vi.advanceTimersByTimeAsync(Math.min(10_000, t - Date.now()));
  }
}
const outbox = () => env.alarms.has('outbox');
const state = async () => (await bg.handleForTests({ type: 'pop:state' })) as import('../src/shared/messages').PopupState;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
  vi.setSystemTime(T0 - 10 * MIN);
  env = installChromeMock();
  env.store.schemaVersion = 3;
  env.store.sendFromHere = true;
  env.sync.telegram = { token: TOKEN, chatId: '-1001', threadId: null };
  env.sync.settings = { displayUnit: 'mcap' };
  env.sync['trade:u0'] = trade();
  net = { tg: [], tgDown: false, gtStatus: null, dexDown: false, gt: 0, price: 1, close: flat };
  serve();
});
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); });

/** closes at `px` from the bar closing at T0 on */
const drop = (px: number) => (t: number) => (t * 1000 + BAR >= T0 ? px : flat(t));

describe('the outbox', () => {
  it('Telegram up: one card, nothing pending, no extra alarm', async () => {
    await worker();
    net.close = drop(0.4); net.price = 0.4;
    await runTo(T0 + 6 * MIN);
    expect(sells()).toEqual(['🟥 Stop hit, sell now  WOJAK/SOL']);
    expect(net.tg.find((m) => head(m).startsWith('🟥'))!.text).not.toContain('Late');
    expect(outbox()).toBe(false);
    expect((await state()).unsent).toBeNull();
  });
  it.each([['3 min', 3], ['1 h', 60]])('Telegram down %s → the Stop card arrives within 2 min after, with the price of now and "Late"', async (_n, min) => {
    await worker();
    net.close = drop(0.4); net.price = 0.4;
    net.tgDown = true;
    await runTo(T0 + 3 * MIN);
    await runTo(T0 + (3 + min) * MIN);
    expect(sells()).toEqual([]);
    expect(outbox()).toBe(true);
    expect((await state()).unsent).toEqual({ n: 1, reason: 'Telegram not reachable' });
    net.price = 0.3;
    net.close = (t) => (t * 1000 >= T0 - BAR && t * 1000 + BAR <= Date.now() ? (t * 1000 + BAR === T0 ? 0.4 : 0.3) : flat(t));
    net.tgDown = false;
    const back = Date.now();
    await runTo(back + 2 * MIN + 10_000);
    expect(sells()).toEqual(['🟥 Stop hit, sell now  WOJAK/SOL']);
    const m = net.tg.find((x) => head(x).startsWith('🟥'))!;
    expect(m.text).toContain('MC <b>$300M</b>');
    expect(m.text).toContain('Late: 13:02');
    expect(outbox()).toBe(false);
    expect((await state()).unsent).toBeNull();
  });
  it('over a worker restart: still pending, sent by the new worker at its start', async () => {
    await worker();
    net.close = drop(0.4); net.price = 0.4;
    net.tgDown = true;
    await runTo(T0 + 5 * MIN);
    expect(sells()).toEqual([]);
    net.tgDown = false;
    await worker();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(sells()).toEqual(['🟥 Stop hit, sell now  WOJAK/SOL']);
    await runTo(Date.now() + 5 * MIN);
    expect(sells()).toHaveLength(1);
  });
  it('killed while it was being sent: a sell card is sent again, a press confirmation is not', async () => {
    await worker();
    await runTo(T0 + MIN);
    net.close = drop(0.4);
    const real = globalThis.fetch;
    globalThis.fetch = ((u: string, i: RequestInit) => (u.includes('telegram') ? new Promise(() => {}) : real(u, i))) as typeof fetch;
    await runTo(T0 + 4 * MIN);
    vi.clearAllTimers();
    globalThis.fetch = real;
    await worker();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(sells()).toHaveLength(1);
    globalThis.fetch = ((u: string, i: RequestInit) => (u.includes('telegram') ? new Promise(() => {}) : real(u, i))) as typeof fetch;
    void bg.handleForTests({ type: 'trade:act', action: { kind: 'sold', id: 'u0', px: 0.4 } });
    await vi.advanceTimersByTimeAsync(3000);
    vi.clearAllTimers();
    globalThis.fetch = real;
    await worker();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(heads().filter((x) => x.includes('You sold'))).toEqual([]);
  });
  it('Closed while pending → never sent', async () => {
    await worker();
    net.close = drop(0.4); net.price = 0.4;
    net.tgDown = true;
    await runTo(T0 + 5 * MIN);
    void bg.handleForTests({ type: 'trade:act', action: { kind: 'close', id: 'u0', px: 0.4 } });
    await vi.advanceTimersByTimeAsync(30_000);
    expect((await state()).unsent).toBeNull();
    net.tgDown = false;
    await runTo(Date.now() + 5 * MIN);
    expect(sells()).toEqual([]);
    expect(heads().filter((x) => x.includes('You closed'))).toHaveLength(1); // the press is still confirmed
    expect(outbox()).toBe(false);
  });
  it('Sold while a Sell 10% is pending → that card is dropped; a Stop stays', async () => {
    await worker();
    net.close = rising(T0, T0); net.price = 1.05;
    net.tgDown = true;
    await runTo(T0 + 4 * MIN);
    expect((await state()).unsent?.n).toBe(1);
    void bg.handleForTests({ type: 'trade:act', action: { kind: 'sold', id: 'u0', px: 1.05 } });
    await vi.advanceTimersByTimeAsync(30_000);
    expect((await state()).unsent).toBeNull();
    net.tgDown = false;
    await runTo(Date.now() + 3 * MIN);
    expect(sells()).toEqual([]);
  });
  it('Telegram refuses the chat → the sell card waits with the reason; a silent card is dropped', async () => {
    await worker();
    net.close = drop(0.4); net.price = 0.4;
    net.tgDown = 403;
    await runTo(T0 + 5 * MIN);
    expect((await state()).unsent).toEqual({ n: 1, reason: 'Telegram refused: Forbidden: bot was kicked' });
    expect(JSON.stringify({ ...env.store, mirror: null })).not.toContain('A'.repeat(35)); // the copy of what is synced holds it (v0.8.9)
    net.tgDown = false;
    await runTo(Date.now() + 2 * MIN);
    expect(sells()).toHaveLength(1);
  });
  it('heads-ups expire at their bar close, entry cards after 30 min; sell cards go first', async () => {
    await worker();
    const { emit, cardAlert } = await import('../src/background/alerts');
    const c = (x: string) => ({ html: x, text: x });
    const now = Date.now() / 1000;
    net.tgDown = true;
    const all = [
      emit(cardAlert('P|1|stopWarn', c('warn'), undefined, { track: true, barCloseT: now + 300 })),
      emit(cardAlert('P|1|entry', c('entry'), undefined, { button: true, barCloseT: now })),
      emit(cardAlert('P|x|entered', c('press'), undefined, { silent: true })),
      emit(cardAlert('P|1|stop', c('stop'), undefined, { button: true })),
    ];
    await vi.advanceTimersByTimeAsync(4 * MIN);
    await Promise.all(all);
    expect(net.tg).toEqual([]);
    await vi.advanceTimersByTimeAsync(2 * MIN); // past the bar close
    net.tgDown = false;
    bg.alarmForTests('outbox');
    await vi.advanceTimersByTimeAsync(10_000);
    expect(net.tg.map((m) => m.text)).toEqual(['stop', 'entry', 'press']);
    net.tgDown = true;
    void emit(cardAlert('P|2|entry', c('entry 2'), undefined, { button: true }));
    await vi.advanceTimersByTimeAsync(31 * MIN);
    net.tgDown = false;
    bg.alarmForTests('outbox');
    await vi.advanceTimersByTimeAsync(10_000);
    expect(net.tg).toHaveLength(3);
    expect(outbox()).toBe(false);
  });
});

describe('after a gap: one card per trade, only what is due now', () => {
  it('asleep 3 h with RSI over 80 → one Sell 10% with the price of now and "Late"; the older bars are decided', async () => {
    await worker();
    net.close = rising(T0, T0 + 24 * BAR);
    await runTo(T0 - MIN);
    await runTo(T0 + 183 * MIN, { asleep: true });
    net.price = 1.9;
    await worker();
    await runTo(Date.now() + 4 * MIN);
    expect(sells()).toEqual(['🟥 Sell 10% now  WOJAK/SOL']);
    const m = net.tg.find((x) => head(x).startsWith('🟥'))!;
    expect(m.text).toContain('MC <b>$1.90B</b>');
    expect(m.text).toContain('Late: 13:02');
    const n = net.tg.length;
    await runTo(Date.now() + 5 * MIN);
    expect(net.tg).toHaveLength(n);
  });
  it('no longer due → one line "Missed Sell 10% at 13:00–13:45"', async () => {
    await worker();
    net.close = rising(T0 + BAR, T0 + 4 * BAR);
    await runTo(T0 - MIN);
    await runTo(T0 + 183 * MIN, { asleep: true });
    net.price = 1.1;
    await worker();
    await runTo(Date.now() + 5 * MIN);
    expect(sells()).toEqual([]);
    expect(heads()).toEqual(['⚪ Missed Sell 10% at 13:00–13:45  WOJAK/SOL']);
    expect(net.tg[0].text).not.toContain('\n');
  });
  it('sales, then the stop, in one gap → the Stop card alone', async () => {
    await worker();
    net.close = (t) => (t * 1000 + BAR >= T0 + 8 * BAR ? 0.4 : rising(T0, T0 + 3 * BAR)(t));
    await runTo(T0 - MIN);
    await runTo(T0 + 183 * MIN, { asleep: true });
    net.price = 0.35;
    await worker();
    await runTo(Date.now() + 5 * MIN);
    expect(heads()).toEqual(['🟥 Stop hit, sell now  WOJAK/SOL']);
    expect(net.tg[0].text).toContain('MC <b>$350M</b>');
    expect(net.tg[0].text).toContain('Late: 15:02');
  });
  it('the stop is hit after a Sell all that was not done → a Stop card of its own', async () => {
    env.sync['trade:u0'] = trade({ sold: [{ t: T0 - 3600_000, px: 1.4 }] }); // floor 1.20
    net.close = (t) => (t * 1000 + BAR >= T0 + 2 * BAR ? 0.4 : t * 1000 + BAR >= T0 ? 1.1 : 1.3 * flat(t));
    net.price = 1.1;
    await worker();
    await runTo(T0 + 6 * MIN);
    await runTo(T0 + 36 * MIN);
    expect(sells().filter((x) => x.includes('Sell all'))).toHaveLength(2); // the card and a reminder
    expect(sells().at(-1)).toBe('🟥 Stop hit, sell now  WOJAK/SOL');
    expect(net.tg.filter((m) => head(m).includes('Stop hit') && !m.text.includes('Reminder'))).toHaveLength(1);
  });
  it('without a gap every sale bar still gets its own card', async () => {
    await worker();
    net.close = rising(T0, T0 + 24 * BAR); net.price = 1.1;
    await runTo(T0 + 2 * BAR + 5 * MIN);
    expect(sells()).toHaveLength(3);
    expect(net.tg.some((m) => m.text.includes('Late'))).toBe(false);
  });
});

describe('no candles', () => {
  it.each([['429', 429], ['404', 404], ['timeout', 'timeout']] as const)('%s for 1 h with the price under the stop → heads-up within 5 min of the close, at most one per 15 min; the act-now card when candles return', async (_n, status) => {
    await worker();
    await runTo(T0 - MIN); // read once
    net.gtStatus = status;
    net.close = drop(0.4); net.price = 0.4;
    await runTo(T0 + 5 * MIN);
    const blind = () => net.tg.filter((m) => m.text.includes('Candles unavailable, check the chart'));
    expect(blind()).toHaveLength(1);
    expect(head(blind()[0])).toBe('🟨 Stop reached  WOJAK/SOL');
    await runTo(T0 + 60 * MIN);
    expect(blind().length).toBeGreaterThanOrEqual(3);
    expect(blind().length).toBeLessThanOrEqual(4);
    blind().slice(1).forEach((m, i) => expect(m.at - blind()[i].at).toBeGreaterThanOrEqual(15 * MIN));
    expect(sells()).toEqual([]);
    net.gtStatus = null;
    await runTo(Date.now() + 6 * MIN);
    expect(sells()).toEqual(['🟥 Stop hit, sell now  WOJAK/SOL']);
  });
  it('Floor too; nothing while the price is above the levels, and no extra request', async () => {
    env.sync['trade:u0'] = trade({ sold: [{ t: T0 - 3600_000, px: 1.4 }] }); // floor 1.20
    net.close = (t) => 1.3 * flat(t); net.price = 1.3;
    await worker();
    await runTo(T0 - MIN);
    net.gtStatus = 429;
    await runTo(T0 + 20 * MIN);
    expect(net.tg).toEqual([]);
    net.price = 1.1;
    await runTo(T0 + 23 * MIN);
    expect(heads()).toEqual(['🟨 Floor reached  WOJAK/SOL']);
  });
  it('neither candles nor a price for 30 min → "Can\'t check" once, and once when it works again', async () => {
    await worker();
    await runTo(T0 + 3 * MIN);
    net.gtStatus = 429; net.dexDown = true;
    await runTo(T0 + 30 * MIN);
    expect(net.tg).toEqual([]);
    await runTo(T0 + 110 * MIN);
    expect(heads()).toHaveLength(1);
    expect(heads()[0]).toMatch(/^🟨 Can't check {2}WOJAK\/SOL since 13:\d\d$/);
    net.gtStatus = null; net.dexDown = false;
    await runTo(Date.now() + 20 * MIN);
    expect(heads()).toHaveLength(2);
    expect(heads()[1]).toBe('⚪ Checking again  WOJAK/SOL');
  });
});

describe('reminders for Stop and Sell all', () => {
  it('every 15 min while still due, 3 at most', async () => {
    await worker();
    net.close = drop(0.4); net.price = 0.4;
    await runTo(T0 + 90 * MIN);
    expect(sells()).toHaveLength(4);
    const at = net.tg.filter((m) => head(m).startsWith('🟥'));
    expect(at.slice(1).map((m) => /Reminder \d of 3/.exec(m.text)?.[0])).toEqual(['Reminder 1 of 3', 'Reminder 2 of 3', 'Reminder 3 of 3']);
    at.slice(1).forEach((m, i) => expect(m.at - at[i].at).toBeGreaterThanOrEqual(15 * MIN));
  });
  it('none once Closed, none with the switch off, none for Sell 10%', async () => {
    env.sync.settings = { displayUnit: 'mcap', remindSell: false };
    await worker();
    net.close = drop(0.4); net.price = 0.4;
    await runTo(T0 + 40 * MIN);
    expect(sells()).toHaveLength(1);
    await chrome.storage.sync.set({ settings: { displayUnit: 'mcap' } });
    void bg.handleForTests({ type: 'trade:act', action: { kind: 'close', id: 'u0', px: 0.4 } });
    await runTo(T0 + 80 * MIN);
    expect(sells()).toHaveLength(1);
  });
  it('Sell 10% once', async () => {
    await worker();
    net.close = rising(T0, T0); net.price = 1.05;
    await runTo(T0 + 50 * MIN);
    expect(sells()).toHaveLength(1);
  });
});

it('the test pool: RSI is over 80 while it rises', async () => {
  const { rsiTraded } = await import('../src/core/indicators');
  const f = rising(T0, T0 + 4 * BAR);
  const cs = liveSeries(Array.from({ length: 200 }, (_, i) => { const t = T0 / 1000 - 150 * 900 + i * 900; return { t, o: f(t), h: f(t), l: f(t), c: f(t), v: 5 }; }), 900, null);
  const r = rsiTraded(cs);
  expect(cs.filter((_c, i) => (r[i] ?? 0) >= 80).map((c) => (c.t * 1000 + BAR - T0) / BAR)).toEqual([0, 1, 2, 3, 4]);
});

it('the side panel says how many sell alerts wait and why', async () => {
  const { unsentNotice } = await import('../src/sidepanel/model');
  expect(unsentNotice({ n: 2, reason: 'Telegram not reachable' })).toBe('2 sell alerts not sent. Telegram not reachable');
  expect(unsentNotice({ n: 1, reason: 'Telegram not answering' })).toBe('1 sell alert not sent. Telegram not answering');
  expect(unsentNotice(null)).toBe('');
});
