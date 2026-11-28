// Telegram Bot API (v0.3 spec §7): sendMessage through http.ts, retried 3 times with backoff.
// The bot token is a secret: it is never written to the error log, the diagnostics or a report —
// every error message is scrubbed of it before it is stored.

import { KEYS, safeSet } from './storage';
import { errMsg, postJSON, withRetry } from './http';
import { logError } from './errlog';
import { RateQueue } from './queue';

export interface TelegramConfig {
  token: string;
  chatId: string;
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
  return { token: s(r.token), chatId: s(r.chatId) };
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
  return normalizeTelegram((await chrome.storage.local.get(KEYS.telegram))[KEYS.telegram]);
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

/** Send one plain-text message. Throws a scrubbed error after the retries; the failure is logged locally. */
export async function sendTelegram(text: string, cfg?: TelegramConfig): Promise<void> {
  const c = cfg ?? (await loadTelegram());
  if (!telegramReady(c)) throw new Error('ยังไม่ได้ตั้ง Bot token / Chat ID');
  const url = `https://api.telegram.org/bot${c.token}/sendMessage`;
  try {
    await withRetry(() => queue.run(() => postJSON(url, { chat_id: c.chatId, text, disable_web_page_preview: true }), 'high'));
    await setStatus({ lastOkAt: Date.now() });
  } catch (e) {
    const msg = scrub(errMsg(e), c.token);
    await setStatus({ lastError: msg, lastErrorAt: Date.now() }).catch(() => undefined);
    void logError('Telegram', msg);
    throw new Error(msg);
  }
}
