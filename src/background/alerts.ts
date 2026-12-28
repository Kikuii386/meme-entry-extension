// One way out for every alert (v0.3 spec §7): de-duplicated by key (kept 14 days), then
//  - Telegram, only on the computer with "Send alerts from this computer" on (owner, 28 Nov: presses on
//    other computers reach it through storage and are sent from there)
//  - Chrome notifications, only when that switch is on (off by default)
// Keys: `pair|barTime|kind` for rule signals, `pair|tradeId|press` for button presses.
// v0.8.1: a heads-up (`…Warn`) keeps where its Telegram message is; the close of its bar edits that message
// (`replaces`) instead of sending a new one — a new silent message only when the edit fails or the chat changed.

import { closedCard, editedSoldCard, enteredCard, pairLink, soldCard, undoSoldCard, type Card } from '../shared/alertText';
import { salesOf } from '../core/exits';
import type { DisplayUnit } from '../core/format';
import { normalizeClosed, normalizeTrade, soldAlertKey, type ClosedTrade, type UserTrade } from '../shared/trades';
import type { PairRef } from '../shared/messages';
import { logError } from './errlog';
import { KEYS, loadSettings, safeSet } from './storage';
import { editTelegram, loadTelegram, sendsFromHere, sendTelegram, telegramReady, type SentRef } from './telegram';
import { TRADE_PREFIX } from './trades';

/** longer than the 1000 bars of 15m (~10.4 days) a held-trade scan looks back over, or old alerts come back (audit) */
export const SENT_KEEP_MS = 14 * 86400_000;

export interface Alert {
  key: string;
  /** plain text: Chrome notifications, and Telegram when there is no card */
  text: string;
  /** the Telegram card (HTML); its plain text is `text` */
  html?: string;
  ref?: PairRef;
  /** signal alerts: an "Open on Dexscreener" button (needs `ref`) */
  button?: boolean;
  /** press confirmations: sent without sound */
  silent?: boolean;
  /** rule alerts: when their bar closes (unix s) — too old after a restore / new install / Send switched on → not sent */
  barCloseT?: number;
  /** a heads-up: keep where its Telegram message is, so its bar's close can edit it */
  track?: boolean;
  /** the close of a warned bar: edit the message of this alert key (no Chrome notification) */
  replaces?: string;
  /** with `replaces`: send the card as a new silent message when the edit cannot be made (default true) */
  fallback?: boolean;
}

/** an alert from a card */
export const cardAlert = (
  key: string, c: Card, ref: PairRef | undefined,
  o: { button?: boolean; silent?: boolean; barCloseT?: number; track?: boolean; replaces?: string; fallback?: boolean } = {},
): Alert =>
  ({
    key, text: c.text, html: c.html, ref, ...(o.button ? { button: true } : {}), ...(o.silent ? { silent: true } : {}),
    ...(o.barCloseT != null ? { barCloseT: o.barCloseT } : {}), ...(o.track ? { track: true } : {}),
    ...(o.replaces ? { replaces: o.replaces } : {}), ...(o.fallback === false ? { fallback: false } : {}),
  });

/**
 * After a restore, a new install or turning "Send from this computer" on (owner, 1 Dec): rule alerts whose bar
 * closed more than 1 hour before that moment are marked as sent without sending — no burst of days-old alerts.
 */
export const QUIET_OLDER_THAN_MS = 3600_000;
export function quietOldAlerts(now = Date.now()): Promise<void> {
  return safeSet({ [KEYS.alertQuietFrom]: now });
}
async function quietBefore(): Promise<number | null> {
  const v = (await chrome.storage.local.get(KEYS.alertQuietFrom))[KEYS.alertQuietFrom];
  return typeof v === 'number' && Number.isFinite(v) ? v - QUIET_OLDER_THAN_MS : null;
}

let chain: Promise<unknown> = Promise.resolve();
function locked<T>(fn: () => Promise<T>): Promise<T> {
  const run = chain.then(fn, fn);
  chain = run.catch(() => undefined);
  return run;
}

/** Pure: drop keys older than 14 days. */
export function pruneSent(sent: Record<string, number>, now: number): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [k, t] of Object.entries(sent)) if (typeof t === 'number' && now - t < SENT_KEEP_MS) out[k] = t;
  return out;
}

/** Record the key; true when it was new. Recorded before sending, so a retry or a second worker never repeats it. */
function claim(key: string, now: number): Promise<boolean> {
  return locked(async () => {
    const r = (await chrome.storage.local.get(KEYS.alertSent))[KEYS.alertSent];
    const sent = pruneSent(r && typeof r === 'object' ? (r as Record<string, number>) : {}, now);
    if (key in sent) return false;
    sent[key] = now;
    await safeSet({ [KEYS.alertSent]: sent });
    return true;
  });
}

/** where the heads-ups went (local, the sender only): alert key → message, kept 14 days like the sent keys */
interface KeptRef extends SentRef {
  at: number;
}
function keepRef(key: string, ref: SentRef, now: number): Promise<void> {
  return locked(async () => {
    const r = (await chrome.storage.local.get(KEYS.tgMessages))[KEYS.tgMessages];
    const all = r && typeof r === 'object' ? (r as Record<string, KeptRef>) : {};
    const out: Record<string, KeptRef> = {};
    for (const [k, v] of Object.entries(all)) if (v && typeof v.at === 'number' && now - v.at < SENT_KEEP_MS) out[k] = v;
    out[key] = { ...ref, at: now };
    await safeSet({ [KEYS.tgMessages]: out });
  });
}
async function keptRef(key: string): Promise<KeptRef | null> {
  const r = (await chrome.storage.local.get(KEYS.tgMessages))[KEYS.tgMessages] as Record<string, KeptRef> | undefined;
  const v = r?.[key];
  return v && typeof v.messageId === 'number' && typeof v.chatId === 'string' ? v : null;
}

/** was this key already claimed (sent) on this computer? — the close of a warned bar looks it up */
export async function wasSent(key: string): Promise<boolean> {
  const r = (await chrome.storage.local.get(KEYS.alertSent))[KEYS.alertSent];
  return !!r && typeof r === 'object' && key in (r as Record<string, number>);
}

export type Notifier = (title: string, body: string, ref: PairRef | undefined, key: string) => Promise<void>;
let notifier: Notifier | null = null;
/** the Chrome-notification sender (watchlist.ts) — set at start-up to keep the modules independent */
export const setNotifier = (n: Notifier) => {
  notifier = n;
};

/** true when the alert went out somewhere (or was already sent before) */
export async function emit(a: Alert, now = Date.now()): Promise<boolean> {
  if (!(await claim(a.key, now))) return false;
  if (a.barCloseT != null) {
    const before = await quietBefore();
    if (before != null && a.barCloseT * 1000 < before) return true; // old news: marked as sent, not sent
  }
  const [title, ...rest] = a.text.split('\n');
  const settings = await loadSettings();
  // a closed-out heads-up asks for nothing: no Chrome notification
  if (!a.replaces && settings.chromeNotify && notifier) await notifier(title, rest.join('\n'), a.ref, a.key).catch((e) => void logError('notifications', e));
  if (await sendsFromHere()) {
    const cfg = await loadTelegram();
    if (telegramReady(cfg)) {
      const msg = a.html ? { html: a.html, text: a.text } : { html: escText(a.text), text: a.text };
      if (a.replaces) await closeOut(a, msg, cfg);
      else {
        const opts = { buttonUrl: a.button && a.ref ? pairLink(a.ref.chain, a.ref.pair) : undefined, silent: a.silent };
        const sent = await sendTelegram(a.html ? msg : a.text, cfg, opts).catch(() => null); // logged (scrubbed) inside
        if (sent && a.track) await keepRef(a.key, sent, now);
      }
    }
  }
  return true;
}

const escText = (t: string) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** the heads-up's message edited in place; gone / too old / another chat → a new silent message without a button */
async function closeOut(a: Alert, msg: Card, cfg: Awaited<ReturnType<typeof loadTelegram>>): Promise<void> {
  const ref = await keptRef(a.replaces!);
  if (ref && ref.chatId === cfg.chatId && (ref.threadId ?? null) === (cfg.threadId ?? null)) {
    const ok = await editTelegram(ref, msg, cfg).then(() => true, () => false); // logged (scrubbed) inside
    if (ok) return;
  }
  if (a.fallback !== false) await sendTelegram(msg, cfg, { silent: true }).catch(() => undefined);
}

// ---------- button presses, seen as storage changes (local now, synced later) ----------

type Change = { oldValue?: unknown; newValue?: unknown };

/** Pure: the press alerts a set of storage changes stands for. */
export function pressAlerts(changes: Record<string, Change>, stopFrac: number, unit: DisplayUnit = 'price'): Alert[] {
  const out: Alert[] = [];
  for (const [k, ch] of Object.entries(changes)) {
    if (k.startsWith(TRADE_PREFIX)) {
      const before = normalizeTrade(ch.oldValue);
      const after = normalizeTrade(ch.newValue);
      if (!after) continue;
      const ref = { chain: after.chain, pair: after.pair };
      const v = { name: after.symbol, chain: after.chain, supply: after.supply, unit };
      if (!before) out.push(cardAlert(`${after.pair}|${after.id}|entered`, enteredCard({ ...v, at: after.entryT, entry: after.entry, stopFrac }), ref, { silent: true }));
      else if (after.sold.length > before.sold.length) {
        const n = after.sold.length;
        const s = after.sold[n - 1];
        const { of } = salesOf(after.entry, after.sold.slice(0, n).map((x) => x.px));
        out.push(cardAlert(soldAlertKey(after, n, s?.t ?? 0), soldCard({ ...v, at: s?.t ?? Date.now(), n, of, px: s?.px ?? null, entry: after.entry }), ref, { silent: true }));
      } else if (after.sold.length < before.sold.length) {
        // Undo of a Sold 10% press (v0.8.1): one message per undone sale (its own time in the key)
        const n = before.sold.length;
        const s = before.sold[n - 1];
        const { of } = salesOf(before.entry, before.sold.map((x) => x.px));
        out.push(cardAlert(`${after.pair}|${after.id}|undo${n}|${s?.t ?? 0}`, undoSoldCard({ ...v, at: Date.now(), n, of, px: s?.px ?? null, entry: before.entry }), ref, { silent: true }));
      } else {
        // the price of a sale was corrected (v0.8.5)
        after.sold.forEach((s, i) => {
          const was = before.sold[i];
          if (was.t !== s.t || was.px === s.px) return;
          const { of } = salesOf(after.entry, after.sold.slice(0, i + 1).map((x) => x.px));
          out.push(cardAlert(`${after.pair}|${after.id}|editSold|${s.t}|${was.px}>${s.px}`, editedSoldCard({ ...v, at: Date.now(), n: i + 1, of, px: s.px, entry: after.entry }), ref, { silent: true }));
        });
      }
    }
    if (k === KEYS.history) {
      const old = new Set(list(ch.oldValue).map((c) => c.id));
      for (const c of list(ch.newValue)) {
        if (old.has(c.id)) continue;
        out.push(cardAlert(`${c.pair}|${c.id}|closed`, closedCard({ name: c.symbol, chain: c.chain, at: c.closedT, result: c.result }), { chain: c.chain, pair: c.pair }, { silent: true }));
      }
    }
  }
  return out;
}

const list = (v: unknown): ClosedTrade[] => (Array.isArray(v) ? v.map(normalizeClosed).filter((x): x is ClosedTrade => !!x) : []);

export async function onStorageChange(changes: Record<string, Change>): Promise<void> {
  const relevant = Object.keys(changes).some((k) => k.startsWith(TRADE_PREFIX) || k === KEYS.history);
  if (!relevant) return;
  const { stopPct, displayUnit } = await loadSettings();
  for (const a of pressAlerts(changes, stopPct / 100, displayUnit)) await emit(a);
}

export type { UserTrade };
