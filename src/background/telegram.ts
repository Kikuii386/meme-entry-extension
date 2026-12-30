// Telegram Bot API (v0.3 spec §7): sendMessage through http.ts, retried 3 times with backoff.
// v0.4.3 cards: parse_mode HTML (values escaped in alertText.ts), an "Open on Dexscreener" button on
// signal alerts, press confirmations sent silently; if Telegram refuses the HTML ("can't parse
// entities"), the same message is sent once more as plain text.
// v0.8.1: sendMessage returns the message id; a heads-up is edited (editMessageText) when its bar closes.
// The bot token is a secret: it is never written to the error log, the diagnostics or a report —
// every error message is scrubbed of it before it is stored.

import { frozenCopy } from './mirror';
import { KEYS, safeSet } from './storage';
import { errMsg, HttpError, NetworkError, postJSON, TimeoutError, withRetry } from './http';
import { sampleCards, type Card } from '../shared/alertText';
import { logError } from './errlog';
import { RateQueue } from './queue';

export interface TelegramConfig {
  token: string;
  chatId: string;
  /** forum topic (message_thread_id) in a group with topics, null = the main chat */
  threadId: number | null;
}
export interface TelegramStatus {
  lastOkAt: number | null;
  lastError: string | null;
  lastErrorAt: number | null;
}

/** Telegram allows ~1 message / s per chat */
const queue = new RateQueue('telegram', 1100, 30_000);

export function normalizeTelegram(x: unknown): TelegramConfig {
  const r = (x && typeof x === 'object' ? x : {}) as Record<string, unknown>;
  const s = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
  const t = r.threadId;
  return { token: s(r.token), chatId: s(r.chatId), threadId: typeof t === 'number' && Number.isInteger(t) && t > 0 ? t : null };
}

/**
 * What the user pasted into Chat ID → the chat and the forum topic. Accepts `-1003186953408`,
 * `-1003186953408_4`, `#-1003186953408_4`, a Telegram Web link (`https://web.telegram.org/a/#-1003186953408_4`)
 * and `@channelname`. Everything up to the last `#` is dropped. null when it is none of these.
 */
export function parseChatTarget(input: string): { chatId: string; threadId: number | null } | null {
  const s = input.slice(input.lastIndexOf('#') + 1).trim();
  const m = /^(-?\d+)(?:_(\d+))?$/.exec(s);
  if (m) {
    const thread = m[2] ? Number(m[2]) : null;
    return { chatId: m[1], threadId: thread && Number.isSafeInteger(thread) ? thread : null };
  }
  if (/^@\w{4,}$/.test(s)) return { chatId: s, threadId: null };
  return null;
}

export const telegramReady = (c: TelegramConfig) => /^\d+:[\w-]{20,}$/.test(c.token) && /^-?\d+$|^@\w{4,}$/.test(c.chatId);

/** "••••••••3f2a" — what the settings show instead of the token */
export const maskToken = (t: string) => (t ? `••••••••${t.slice(-4)}` : '');

/** remove the token (and the bot path) from any text before it is logged or shown */
export function scrub(text: string, token: string): string {
  let out = text.replace(/bot\d+:[\w-]+/g, 'bot•••');
  if (token) out = out.split(token).join('•••');
  return out;
}

export async function loadTelegram(): Promise<TelegramConfig> {
  return normalizeTelegram((await chrome.storage.sync.get(KEYS.telegram))[KEYS.telegram] ?? (await frozenCopy())?.[KEYS.telegram]);
}

export async function sendsFromHere(): Promise<boolean> {
  return (await chrome.storage.local.get(KEYS.sendFromHere))[KEYS.sendFromHere] === true;
}

async function setStatus(p: Partial<TelegramStatus>): Promise<void> {
  const r = (await chrome.storage.local.get(KEYS.tgStatus))[KEYS.tgStatus] as Partial<TelegramStatus> | undefined;
  await safeSet({ [KEYS.tgStatus]: { lastOkAt: null, lastError: null, lastErrorAt: null, ...r, ...p } });
}

export async function telegramStatus(): Promise<TelegramStatus> {
  const r = (await chrome.storage.local.get(KEYS.tgStatus))[KEYS.tgStatus] as Partial<TelegramStatus> | undefined;
  return { lastOkAt: r?.lastOkAt ?? null, lastError: r?.lastError ?? null, lastErrorAt: r?.lastErrorAt ?? null };
}

export interface SendOpts {
  /** signal alerts: one "Open on Dexscreener" button with this link */
  buttonUrl?: string;
  /** press confirmations (Entered / Sold / Closed): no sound */
  silent?: boolean;
  /** tries after the first one (default 3) */
  retries?: number;
}

/** Pure: the sendMessage body. `html` = send the card's HTML with parse_mode, otherwise its plain text. */
export function telegramBody(c: TelegramConfig, msg: string | Card, o: SendOpts = {}, html = true): Record<string, unknown> {
  const isCard = typeof msg !== 'string';
  const useHtml = isCard && html;
  return {
    chat_id: c.chatId,
    ...(c.threadId ? { message_thread_id: c.threadId } : {}),
    text: isCard ? (useHtml ? msg.html : msg.text) : msg,
    ...(useHtml ? { parse_mode: 'HTML' } : {}),
    disable_web_page_preview: true,
    ...(o.silent ? { disable_notification: true } : {}),
    ...(o.buttonUrl ? { reply_markup: { inline_keyboard: [[{ text: 'Open on Dexscreener', url: o.buttonUrl }]] } } : {}),
  };
}

/** where a sent message is: what an edit needs (kept per alert key, alerts.ts) */
export interface SentRef {
  messageId: number;
  chatId: string;
  threadId: number | null;
}

/** Pure: the editMessageText body — the card replaces the text, the button is removed (an empty keyboard). */
export function telegramEditBody(ref: SentRef, msg: Card, html = true): Record<string, unknown> {
  return {
    chat_id: ref.chatId,
    message_id: ref.messageId,
    text: html ? msg.html : msg.text,
    ...(html ? { parse_mode: 'HTML' } : {}),
    disable_web_page_preview: true,
    reply_markup: { inline_keyboard: [] },
  };
}

/** why Telegram did not take a message (v0.8.8); `down` = not this message's fault: try again later */
export class TelegramError extends Error {
  readonly down: boolean;
  /** short, for the side panel; never the token */
  readonly reason: string;
  constructor(message: string, e: unknown) {
    super(message);
    this.name = 'TelegramError';
    const status = e instanceof HttpError ? e.status : 0;
    this.down = e instanceof HttpError ? status === 429 || status >= 500 : true;
    this.reason = this.down
      ? e instanceof NetworkError ? 'Telegram not reachable' : e instanceof TimeoutError ? 'Telegram not answering' : status ? `Telegram answered HTTP ${status}` : 'Telegram not answering'
      : `Telegram refused: ${message.replace(/^HTTP \d+ \([^)]*\):? ?/, '') || `HTTP ${status}`}`;
  }
}

const htmlRefused = (e: unknown) => /can't parse entities/i.test(errMsg(e));
/** the same text again is not an error for us */
const notModified = (e: unknown) => /message is not modified/i.test(errMsg(e));
const messageId = (r: unknown): number | null => {
  const id = (r as { result?: { message_id?: unknown } } | null)?.result?.message_id;
  return typeof id === 'number' && Number.isInteger(id) ? id : null;
};

/** one Bot API call (HTML, then once as plain text if Telegram refuses the HTML); errors are scrubbed, logged and thrown */
async function call(c: TelegramConfig, method: string, body: (html: boolean) => Record<string, unknown>, plainOk: boolean, retries?: number): Promise<unknown> {
  if (!telegramReady(c)) throw new Error('ยังไม่ได้ตั้ง Bot token / Chat ID');
  const url = `https://api.telegram.org/bot${c.token}/${method}`;
  const post = (html: boolean) => withRetry(() => queue.run(() => postJSON(url, body(html)), 'high'), { retries });
  try {
    let r: unknown;
    try {
      r = await post(true);
    } catch (e) {
      if (!plainOk || !htmlRefused(e)) throw e;
      void logError('Telegram', scrub(`HTML refused, sent as plain text: ${errMsg(e)}`, c.token));
      r = await post(false);
    }
    await setStatus({ lastOkAt: Date.now() });
    return r;
  } catch (e) {
    const msg = scrub(errMsg(e), c.token);
    await setStatus({ lastError: msg, lastErrorAt: Date.now() }).catch(() => undefined);
    void logError('Telegram', msg);
    throw new TelegramError(msg, e);
  }
}

/**
 * Send one message (a card as HTML, or plain text). Throws a scrubbed error after the retries; the failure
 * is logged locally. HTML that Telegram cannot parse is re-sent once as the card's plain text.
 * Returns where the message is (null when Telegram did not say).
 */
export async function sendTelegram(msg: string | Card, cfg?: TelegramConfig, o: SendOpts = {}): Promise<SentRef | null> {
  const c = cfg ?? (await loadTelegram());
  const r = await call(c, 'sendMessage', (html) => telegramBody(c, msg, o, html), typeof msg !== 'string', o.retries);
  const id = messageId(r);
  return id == null ? null : { messageId: id, chatId: c.chatId, threadId: c.threadId };
}

/** Replace a sent message with `msg` and remove its button (v0.8.1). Throws when Telegram refuses (gone, too old). */
export async function editTelegram(ref: SentRef, msg: Card, cfg?: TelegramConfig, retries?: number): Promise<void> {
  const c = cfg ?? (await loadTelegram());
  try {
    await call(c, 'editMessageText', (html) => telegramEditBody(ref, msg, html), true, retries);
  } catch (e) {
    if (!notModified(e)) throw e;
  }
}

export const SAMPLE_EDIT_AFTER_MS = 10_000;
/**
 * Settings → Telegram → Send sample alerts (v0.8.1), from any computer with the token: 🟨 heads-up, edited to ⚪
 * after 10 s, then 🟥 Sell 10% now, 🟩 Entry now, ☑️ You sold 1/10 — 4 messages and 1 edit.
 */
export async function sendSamples(cfg?: TelegramConfig, sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))): Promise<void> {
  const c = cfg ?? (await loadTelegram());
  const s = sampleCards();
  const buttonUrl = 'https://dexscreener.com/';
  const heads = await sendTelegram(s.heads, c, { buttonUrl });
  await sleep(SAMPLE_EDIT_AFTER_MS);
  if (heads) await editTelegram(heads, s.closed, c).catch(() => sendTelegram(s.closed, c, { silent: true }));
  else await sendTelegram(s.closed, c, { silent: true });
  await sendTelegram(s.sell, c, { buttonUrl });
  await sendTelegram(s.entry, c, { buttonUrl });
  await sendTelegram(s.sold, c, { silent: true });
}
