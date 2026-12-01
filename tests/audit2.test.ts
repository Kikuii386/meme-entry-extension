// Owner's answers to the audit (1 Dec): old alerts not sent after a restore / new install / Send switched on,
// one open trade per pair, and a Sold confirmation per press.
import { installChromeMock } from './chromeMock';
import { mergeOpenTrades, type UserTrade } from '../src/shared/trades';

const TOKEN = '123456789:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw';
const trade = (o: Partial<UserTrade>): UserTrade => ({ id: 'a', chain: 'solana', pair: 'P1', symbol: 'X/SOL', entry: 1, entryT: 1000, sold: [], undo: null, ...o });

describe('1. after a restore / new install / Send switched on: only alerts whose bar closed ≤ 1 hour ago go out', () => {
  beforeEach(() => vi.resetModules());
  async function setup() {
    const env = installChromeMock();
    env.sync.telegram = { token: TOKEN, chatId: '-1001' };
    env.store.sendFromHere = true;
    const sent: string[] = [];
    globalThis.fetch = vi.fn(async (_u: string, init?: RequestInit) => {
      sent.push(JSON.parse(String(init!.body)).text);
      return new Response('{"ok":true}');
    }) as unknown as typeof fetch;
    const alerts = await import('../src/background/alerts');
    return { env, sent, alerts };
  }
  const card = { html: '<b>Sell 10%  X/SOL</b>', text: 'Sell 10%  X/SOL' };

  it('a bar that closed 2 hours before the trigger is marked as sent, not sent; 30 minutes before → sent', async () => {
    const { env, sent, alerts } = await setup();
    const now = Date.UTC(2026, 11, 1, 12, 0);
    await alerts.quietOldAlerts(now);
    expect(env.store.alertQuietFrom).toBe(now);
    expect(await alerts.emit(alerts.cardAlert('P1|old|sell1', card, undefined, { barCloseT: now / 1000 - 7200 }), now)).toBe(true);
    expect(sent).toEqual([]);
    expect(Object.keys(env.store.alertSent as object)).toContain('P1|old|sell1'); // claimed: never sent later either
    expect(await alerts.emit(alerts.cardAlert('P1|old|sell1', card, undefined, { barCloseT: now / 1000 - 7200 }), now + 60_000)).toBe(false);
    await alerts.emit(alerts.cardAlert('P1|new|sell1', card, undefined, { barCloseT: now / 1000 - 1800 }), now);
    expect(sent).toHaveLength(1);
    // a bar closing after the trigger (normal scanning) is always sent
    await alerts.emit(alerts.cardAlert('P1|later|sell1', card, undefined, { barCloseT: now / 1000 + 900 }), now + 900_000);
    expect(sent).toHaveLength(2);
  });
  it('without a trigger (Chrome asleep for hours, then a scan) old rule alerts still go out', async () => {
    const { sent, alerts } = await setup();
    const now = Date.UTC(2026, 11, 1, 12, 0);
    await alerts.emit(alerts.cardAlert('P1|x|stop', card, undefined, { barCloseT: now / 1000 - 5 * 3600 }), now);
    expect(sent).toHaveLength(1);
  });
});

describe('2. one open trade per pair: a second Entered (another computer, seconds later) merges into the first', () => {
  it('pure: the first press is kept, the other trade\'s Sold presses are added, other pairs untouched', () => {
    const first = trade({ id: 'a', entry: 1, entryT: 1000, sold: [{ t: 3000, px: 1.6 }] });
    const second = trade({ id: 'b', pair: 'p1', entry: 1.02, entryT: 1005, sold: [{ t: 3000, px: 1.6 }, { t: 4000, px: 1.8 }] });
    const other = trade({ id: 'c', pair: 'P2', entryT: 900 });
    const r = mergeOpenTrades([second, other, first]);
    expect(r.trades.map((t) => t.id)).toEqual(['c', 'a']);
    expect(r.trades[1]).toMatchObject({ id: 'a', entry: 1, entryT: 1000, sold: [{ t: 3000, px: 1.6 }, { t: 4000, px: 1.8 }], undo: null });
    expect(r.merges.map((m) => [m.keep.id, m.drop.map((d) => d.id)])).toEqual([['a', ['b']]]);
    expect(mergeOpenTrades([first, other]).merges).toEqual([]);
  });
  it('stored: Holding shows one trade at once; the merge is written, the other key removed, and noted in Diagnostics', async () => {
    vi.resetModules();
    const env = installChromeMock();
    env.sync['trade:b'] = trade({ id: 'b', entryT: 1005 });
    env.sync['trade:a'] = trade({ id: 'a', entryT: 1000 });
    const tr = await import('../src/background/trades');
    expect((await tr.openTrades()).map((t) => t.id)).toEqual(['a']);
    expect(await tr.persistTradeMerges()).toBe(1);
    expect(Object.keys(env.sync).filter((k) => k.startsWith('trade:'))).toEqual(['trade:a']);
    await new Promise((r) => setTimeout(r, 0));
    const log = env.store.errorLog as { source: string; message: string }[];
    expect(log.map((e) => [e.source, e.message])).toEqual([['trades', 'Two open trades on X/SOL (Entered on two computers): kept the first press']]);
    expect(await tr.persistTradeMerges()).toBe(0); // nothing left to merge
  });
});

describe('4. the Sold confirmation key has the press time: Undo, then Sold again, is confirmed again', () => {
  it('two different keys for the two presses of Sold 1', async () => {
    const { pressAlerts } = await import('../src/background/alerts');
    const t = trade({});
    const first = pressAlerts({ 'trade:a': { oldValue: t, newValue: { ...t, sold: [{ t: 2000, px: 1.5 }] } } }, 0.5);
    const again = pressAlerts({ 'trade:a': { oldValue: t, newValue: { ...t, sold: [{ t: 2600, px: 1.4 }] } } }, 0.5);
    expect([first[0].key, again[0].key]).toEqual(['P1|a|sold1|2000', 'P1|a|sold1|2600']);
  });
});
