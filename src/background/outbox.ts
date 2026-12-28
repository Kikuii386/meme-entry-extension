// The way out for every alert (v0.3 spec §7), once per key (kept 14 days):
//  - Telegram, only on the computer with "Send from this computer" on (presses on other computers reach it through sync)
//  - Chrome notifications, only when that switch is on (off by default)
// v0.8.8 (owner, audit 28 Dec): a key used to be marked sent before Telegram had the message, so a card was lost when
// Telegram was down. Now the alert waits in chrome.storage.local until Telegram accepted it: tried at once, then every
// minute by an alarm that exists only while something waits, and at every worker start.
//  - sell cards first; one per held trade (what is due now: sells.ts). They wait until sent, or until the user pressed
//    Sold / Closed. If the worker died while sending one it goes out again: a rare duplicate is better than a loss
//  - heads-ups wait until their bar closes, entry cards 30 min, the rest a day; one that may already have gone out
//    (the worker died while sending) or that Telegram refuses is not tried again

import { closeSlot } from '../core/candles';
import { salesOf } from '../core/exits';
import { pairLink } from '../shared/alertText';
import { heldTrade, type UserTrade } from '../shared/trades';
import { fetchPriceNow } from './api';
import { quietBefore, type Alert } from './alerts';
import { logError } from './errlog';
import { sellAlert, type SellInfo } from './sellCard';
import { KEYS, loadSettings, safeSet } from './storage';
import { editTelegram, loadTelegram, sendsFromHere, sendTelegram, TelegramError, telegramReady, type SentRef, type TelegramConfig } from './telegram';
import { openTrades } from './trades';

export const OUTBOX_ALARM = 'outbox';
/** longer than the 1000 bars of 15m (~10.4 days) a held-trade scan looks back over, or old alerts come back (audit) */
export const SENT_KEEP_MS = 14 * 86400_000;
const ENTRY_KEEP_MS = 30 * 60_000;
const OTHER_KEEP_MS = 86400_000;
/** after a failure a new alert leaves the next try to the alarm for this long: a scan is not held up by it */
const DOWN_PAUSE_MS = 30_000;
/** a late card waits this long for the price of now */
const PRICE_MS = 3_000;

interface Item {
  a: Alert;
  at: number;
  /** ms: not worth sending after this; none = until sent (sell cards) */
  until?: number;
  tries: number;
  /** a worker is sending it right now */
  busy?: boolean;
  /** a held trade's card */
  sell?: SellInfo;
}
interface Box {
  items: Record<string, Item>;
  /** why the last try failed */
  error?: string;
  /** Stop / Sell all cards that were delivered, by trade: when last, and how many reminders since */
  due: Record<string, { at: number; n: number }>;
}
type Sent = Record<string, number>;
/** where the heads-ups went (the sender only): alert key → message, so the close of the bar can edit it */
type Refs = Record<string, SentRef & { at: number }>;
export interface Told {
  sent: Sent;
  box: Box;
}

let chain: Promise<unknown> = Promise.resolve();
function locked<T>(fn: () => Promise<T>): Promise<T> {
  const run = chain.then(fn, fn);
  chain = run.catch(() => undefined);
  return run;
}
const obj = <T extends object>(v: unknown): T => (v && typeof v === 'object' ? v : {}) as T;

/** what was sent and what waits */
export async function told(): Promise<Told> {
  const r = await chrome.storage.local.get([KEYS.alertSent, KEYS.outbox]);
  const b = obj<Partial<Box>>(r[KEYS.outbox]);
  return { sent: { ...obj<Sent>(r[KEYS.alertSent]) }, box: { items: obj(b.items), due: obj(b.due), ...(b.error ? { error: b.error } : {}) } };
}
const save = (t: Partial<Told>, now: number) =>
  safeSet({ ...(t.sent ? { [KEYS.alertSent]: pruneSent(t.sent, now) } : {}), ...(t.box ? { [KEYS.outbox]: t.box } : {}) });

/** Pure: drop keys older than 14 days. */
export function pruneSent(sent: Sent, now: number): Sent {
  const out: Sent = {};
  for (const [k, t] of Object.entries(sent)) if (typeof t === 'number' && now - t < SENT_KEEP_MS) out[k] = t;
  return out;
}
/** sent, or on its way: decided, never made again */
export const isClaimed = (t: Told, key: string) => key in t.sent || key in t.box.items || Object.values(t.box.items).some((x) => x.sell?.covers.includes(key));
export const wasClaimed = async (key: string) => isClaimed(await told(), key);
/** delivered (or this computer does not send): the close of a warned bar edits only a message that exists */
export const wasSent = async (key: string) => key in (await told()).sent;

const keysOf = (key: string, x: Item) => [key, ...(x.sell?.covers ?? [])];
const isSell = (x: Item) => (x.sell ? x.sell.kind !== 'missed' : /\|(stop|sellAll|sell1)$/.test(x.a.key));

/** sell cards waiting although a try failed: the red line of the side panel */
export async function unsentSells(): Promise<{ n: number; reason: string } | null> {
  const { box } = await told();
  const n = Object.values(box.items).filter(isSell).length;
  return n && box.error ? { n, reason: box.error } : null;
}

export type Notifier = (title: string, body: string, ref: Alert['ref'], key: string) => Promise<void>;
let notifier: Notifier | null = null;
/** the Chrome-notification sender (watchlist.ts) — set at start-up to keep the modules independent */
export const setNotifier = (n: Notifier) => {
  notifier = n;
};
async function notifyChrome(a: Alert): Promise<void> {
  if (a.replaces || !notifier || !(await loadSettings()).chromeNotify) return; // a closed-out heads-up asks for nothing
  const [title, ...rest] = a.text.split('\n');
  await notifier(title, rest.join('\n'), a.ref, a.key).catch((e) => void logError('notifications', e));
}
const sending = async () => (await sendsFromHere()) && telegramReady(await loadTelegram());
const arm = async () => {
  if (!(await chrome.alarms.get(OUTBOX_ALARM))) await chrome.alarms.create(OUTBOX_ALARM, { periodInMinutes: 1, delayInMinutes: 1 });
};
let downAt = 0;
const go = () => (Date.now() - downAt < DOWN_PAUSE_MS ? Promise.resolve() : flush());

function untilOf(a: Alert, now: number): number | undefined {
  if (a.track && a.barCloseT != null) return a.barCloseT * 1000;
  if (/\|entry$/.test(a.key)) return now + ENTRY_KEEP_MS;
  return /\|(stop|sellAll|sell1)$/.test(a.key) ? undefined : now + OTHER_KEEP_MS;
}

/** One alert, once per key; true when it was new. */
export async function emit(a: Alert, now = Date.now()): Promise<boolean> {
  const before = a.barCloseT != null ? await quietBefore() : null;
  const quiet = before != null && a.barCloseT! * 1000 < before; // old news: marked as sent, not sent
  const send = !quiet && (await sending());
  const isNew = await locked(async () => {
    const t = await told();
    if (isClaimed(t, a.key)) return false;
    if (send) t.box.items[a.key] = { a, at: now, tries: 0, until: untilOf(a, now) };
    else t.sent[a.key] = now;
    await save(send ? { box: t.box } : { sent: t.sent }, now);
    return true;
  });
  if (!isNew || quiet) return isNew;
  if (send) await arm();
  await notifyChrome(a);
  if (send) await go();
  return true;
}

/**
 * The one card of a held trade (sells.ts decides it): it takes the place of one still waiting. `decided` = keys nobody is
 * told about any more. No card = nothing is due: one still waiting is dropped.
 */
export async function tellSell(tradeId: string, card: { a: Alert; sell: SellInfo } | null, decided: string[], now = Date.now()): Promise<void> {
  const send = await sending();
  const what = await locked(async (): Promise<'new' | 'waits' | null> => {
    const t = await told();
    const old = Object.keys(t.box.items).filter((k) => t.box.items[k].sell?.id === tradeId);
    const have = card && t.box.items[card.a.key];
    let box = false;
    for (const k of old) if (k !== card?.a.key) box = delete t.box.items[k];
    for (const k of decided) t.sent[k] = now;
    let out: 'new' | 'waits' | null = null;
    if (card && have) {
      out = 'waits';
      if (have.sell!.slot !== card.sell.slot) box = !!(t.box.items[card.a.key] = { ...have, sell: { ...card.sell, first: have.sell!.first } });
    } else if (card && !(card.a.key in t.sent)) {
      out = 'new';
      box = true;
      if (send) t.box.items[card.a.key] = { a: card.a, at: now, tries: 0, sell: card.sell };
      else accept(t, card.a.key, { a: card.a, at: now, tries: 0, sell: card.sell }, now);
    }
    if (box || decided.length) await save({ ...(box ? { box: t.box } : {}), ...(decided.length || (out === 'new' && !send) ? { sent: t.sent } : {}) }, now);
    return out;
  });
  if (!what) return;
  if (send) await arm();
  if (what === 'new') await notifyChrome(card!.a);
  if (send) await go();
}

/** delivered: its keys are sent, and the reminders of a Stop / Sell all count from now */
function accept(t: Told, key: string, x: Item, now: number): void {
  delete t.box.items[key];
  for (const k of keysOf(key, x)) t.sent[k] = now;
  if (x.sell && (x.sell.kind === 'stop' || x.sell.kind === 'sellAll')) t.box.due[x.sell.id] = { at: now, n: x.sell.remind ?? 0 };
}

// ---------- sending ----------

/** the first pass of a worker: what is marked busy was being sent by one that died */
let firstPass = true;
let running: Promise<void> = Promise.resolve();
/** try everything that waits, sell cards first; one pass at a time; never throws */
export function flush(): Promise<void> {
  running = running.then(pass).catch((e) => void logError('alerts', e));
  return running;
}

/** drop what is not worth sending any more; the keys left, in sending order */
function settle(): Promise<string[]> {
  return locked(async () => {
    const died = firstPass;
    firstPass = false;
    const t = await told();
    const all = Object.entries(t.box.items);
    if (!all.length) return [];
    const now = Date.now();
    const here = await sendsFromHere();
    const trades = await openTrades();
    let changed = false;
    for (const [k, x] of all) {
      if (here && !gone(x, trades, now) && !(died && x.busy && !isSell(x))) continue;
      changed = true;
      delete t.box.items[k];
      for (const y of keysOf(k, x)) t.sent[y] = now;
    }
    const left = Object.entries(t.box.items);
    if (!left.length) delete t.box.error;
    for (const id of Object.keys(t.box.due)) if (!trades.some((x) => x.id === id)) delete t.box.due[id];
    if (changed) await save(t, now);
    const rank = (x: Item) => (isSell(x) ? 0 : x.a.silent || x.a.replaces ? 2 : 1);
    return left.sort(([, a], [, b]) => rank(a) - rank(b) || a.at - b.at).map(([k]) => k);
  });
}
function gone(x: Item, trades: UserTrade[], now: number): boolean {
  if (x.until != null && now >= x.until) return true;
  if (x.sell) {
    const t = trades.find((y) => y.id === x.sell!.id);
    if (!t) return true; // Closed
    const s = salesOf(t.entry, t.sold.map((y) => y.px));
    return s.n >= s.of || (x.sell.kind === 'sell1' && s.n > x.sell.sold); // Sold
  }
  return /\|entry(Warn)?$/.test(x.a.key) && !!x.a.ref && !!heldTrade(trades, x.a.ref); // entered meanwhile (v0.8.4)
}

async function pass(): Promise<void> {
  const keys = await settle();
  if (!keys.length) {
    await chrome.alarms.clear(OUTBOX_ALARM);
    return;
  }
  const cfg = await loadTelegram();
  for (const key of keys) {
    const { box } = await told();
    const x = box.items[key];
    if (!x) continue; // another card took its place
    // a Sell 10% is due at the last close only: after a newer one the scan decides first whether it still is
    if (x.sell?.kind === 'sell1' && x.sell.slot !== closeSlot(Date.now())) continue;
    await locked(async () => {
      const t = await told();
      if (!t.box.items[key] || isSell(x)) return;
      t.box.items[key].busy = true;
      await save({ box: t.box }, Date.now());
    });
    try {
      const ref = await deliver(x, cfg, box.error ? 0 : undefined);
      downAt = 0;
      await delivered(key, x, ref);
    } catch (e) {
      const down = !(e instanceof TelegramError) || e.down;
      if (down) downAt = Date.now();
      await failed(key, e instanceof TelegramError ? e.reason : telegramReady(cfg) ? 'Telegram not answering' : 'Telegram is not set up', down);
      if (down) break; // the others wait with it
    }
  }
  if (!Object.keys((await told()).box.items).length) await chrome.alarms.clear(OUTBOX_ALARM);
  else await arm();
}

const delivered = (key: string, x: Item, ref: SentRef | null) => locked(async () => {
  const t = await told();
  const now = Date.now();
  accept(t, key, x, now);
  delete t.box.error;
  if (ref && x.a.track) {
    const refs = obj<Refs>((await chrome.storage.local.get(KEYS.tgMessages))[KEYS.tgMessages]);
    const keep = Object.fromEntries(Object.entries(refs).filter(([, v]) => v && now - v.at < SENT_KEEP_MS));
    await safeSet({ [KEYS.tgMessages]: { ...keep, [key]: { ...ref, at: now } } });
  }
  await save(t, now);
});
const failed = (key: string, reason: string, down: boolean) => locked(async () => {
  const t = await told();
  const x = t.box.items[key];
  if (x) {
    x.tries++;
    delete x.busy;
    if (!down && !isSell(x)) accept(t, key, x, Date.now()); // refused: it would be refused again
  }
  if (Object.values(t.box.items).some(isSell) || down) t.box.error = reason;
  await save(t, Date.now());
});

async function deliver(x: Item, cfg: TelegramConfig, retries: number | undefined): Promise<SentRef | null> {
  // tried before, or held back while Telegram was down
  const a = x.sell && (x.tries || Date.now() - x.at > DOWN_PAUSE_MS * 2) ? await renewed(x.a, x.sell) : x.a;
  const msg = { html: a.html ?? escText(a.text), text: a.text };
  if (a.replaces) return closeOut(a, msg, cfg, retries);
  const opts = { buttonUrl: a.button && a.ref ? pairLink(a.ref.chain, a.ref.pair) : undefined, silent: a.silent, retries };
  return sendTelegram(a.html ? msg : a.text, cfg, opts);
}
/** a held trade's card that goes out late: the price of now and since when it is due */
async function renewed(a: Alert, sell: SellInfo): Promise<Alert> {
  const t = (await openTrades()).find((y) => y.id === sell.id);
  if (!t || sell.kind === 'missed') return a;
  const wait = new Promise<null>((r) => setTimeout(() => r(null), PRICE_MS));
  const px = await Promise.race([fetchPriceNow(t.chain, t.pair).catch(() => null), wait]);
  const s = await loadSettings();
  return { ...a, ...sellAlert(t, { ...sell, late: true, price: px ?? sell.price }, s.stopPct / 100, s.displayUnit), key: a.key };
}

const escText = (t: string) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** the heads-up's message edited in place; gone / too old / another chat → a new silent message without a button */
async function closeOut(a: Alert, msg: { html: string; text: string }, cfg: TelegramConfig, retries?: number): Promise<null> {
  const ref = obj<Refs>((await chrome.storage.local.get(KEYS.tgMessages))[KEYS.tgMessages])[a.replaces!];
  if (ref && typeof ref.messageId === 'number' && ref.chatId === cfg.chatId && (ref.threadId ?? null) === (cfg.threadId ?? null)) {
    try {
      await editTelegram(ref, msg, cfg, retries);
      return null;
    } catch (e) {
      if (!(e instanceof TelegramError) || e.down) throw e;
    }
  }
  if (a.fallback !== false) await sendTelegram(msg, cfg, { silent: true, retries });
  return null;
}
