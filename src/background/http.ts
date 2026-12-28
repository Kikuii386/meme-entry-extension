// HTTP with a hard timeout, typed errors and retry policy (SPEC "Stability requirements"):
//  - timeout 15 s per attempt
//  - retry 5xx / network / timeout with exponential backoff + jitter, at most 3 retries
//  - 429 is retried too, but only after the per-host queue has paused (see queue.ts)
//  - 4xx (other than 429) and schema mismatches are never retried

import { SchemaError } from '../core/validate';
import { countRequest } from './netstats';

export const TIMEOUT_MS = 15_000;
export const MAX_RETRIES = 3;
export const BACKOFF_BASE_MS = 1_000;

const host = (url: string): string => {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
};

export class HttpError extends Error {
  /** from a Retry-After header, when the server sent one */
  readonly retryAfterMs: number | null;
  /** `detail`: the server's own reason, when it sent one (Telegram: "Bad Request: message thread not found") */
  constructor(readonly status: number, url: string, retryAfter?: string | null, detail?: string) {
    super(`HTTP ${status} (${host(url)})${detail ? `: ${detail}` : ''}`);
    this.name = 'HttpError';
    this.retryAfterMs = parseRetryAfter(retryAfter);
  }
}
export class TimeoutError extends Error {
  constructor(url: string, ms: number) {
    super(`timeout ${Math.round(ms / 1000)} วิ (${host(url)})`);
    this.name = 'TimeoutError';
  }
}
export class NetworkError extends Error {
  constructor(url: string, cause: unknown) {
    super(`เชื่อมต่อไม่ได้ (${host(url)}): ${cause instanceof Error ? cause.message : String(cause)}`);
    this.name = 'NetworkError';
  }
}

export function parseRetryAfter(v: string | null | undefined, now = Date.now()): number | null {
  if (!v) return null;
  const s = Number(v);
  if (Number.isFinite(s)) return Math.max(0, s * 1000);
  const t = Date.parse(v);
  return Number.isFinite(t) ? Math.max(0, t - now) : null;
}

export async function getJSON(url: string, timeoutMs = TIMEOUT_MS): Promise<unknown> {
  return fetchJSON(url, { method: 'GET' }, timeoutMs);
}

/** POST a JSON body, same timeout / typed errors as getJSON. */
export function postJSON(url: string, body: unknown, timeoutMs = TIMEOUT_MS): Promise<unknown> {
  return fetchJSON(url, { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }, timeoutMs);
}

/** POST JSON as text/plain (a "simple" request: no preflight; Apps Script reads the raw body) */
export function postText(url: string, body: unknown, timeoutMs = TIMEOUT_MS): Promise<unknown> {
  return fetchJSON(url, { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'text/plain;charset=utf-8' } }, timeoutMs);
}

async function fetchJSON(url: string, init: RequestInit, timeoutMs: number): Promise<unknown> {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  countRequest(host(url));
  try {
    let r: Response;
    try {
      r = await fetch(url, { ...init, signal: ctl.signal, headers: { accept: 'application/json', ...(init.headers as Record<string, string> | undefined) }, credentials: 'omit' });
    } catch (e) {
      if (ctl.signal.aborted) throw new TimeoutError(url, timeoutMs);
      throw new NetworkError(url, e);
    }
    if (r.status === 429) countRequest(host(url), true);
    if (!r.ok) throw new HttpError(r.status, url, r.headers.get('retry-after'), init.method === 'POST' ? await errorDetail(r) : undefined);
    try {
      return await r.json();
    } catch {
      if (ctl.signal.aborted) throw new TimeoutError(url, timeoutMs);
      throw new SchemaError(host(url), '', 'JSON', 'ข้อความที่ไม่ใช่ JSON');
    }
  } finally {
    clearTimeout(timer);
  }
}

/** the `description` of a JSON error body (Telegram Bot API), cut to 200 characters; '' when there is none */
async function errorDetail(r: Response): Promise<string> {
  try {
    const j = (await r.json()) as { description?: unknown } | null;
    return typeof j?.description === 'string' ? j.description.slice(0, 200) : '';
  } catch {
    return '';
  }
}

export function isRetryable(e: unknown): boolean {
  if (e instanceof HttpError) return e.status === 429 || e.status >= 500;
  return e instanceof TimeoutError || e instanceof NetworkError;
}

/** attempt 0, 1, 2 → ~1 s, ~2 s, ~4 s, each scaled by a random 0.5–1.5 (jitter) */
export function backoffMs(attempt: number, random: () => number = Math.random, base = BACKOFF_BASE_MS): number {
  return Math.round(base * 2 ** attempt * (0.5 + random()));
}

export interface RetryOptions {
  retries?: number;
  /** which errors are tried again (default: isRetryable) */
  retryable?: (e: unknown) => boolean;
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;
  onRetry?: (attempt: number, e: unknown, waitMs: number) => void;
}

export async function withRetry<T>(fn: () => Promise<T>, o: RetryOptions = {}): Promise<T> {
  const retries = o.retries ?? MAX_RETRIES;
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  for (let attempt = 0; ; attempt++) {
    try {
      return await fn();
    } catch (e) {
      if (attempt >= retries || !(o.retryable ?? isRetryable)(e)) throw e;
      // 429: the host queue already paused itself; just add the jittered backoff on top
      const wait = backoffMs(attempt, o.random);
      o.onRetry?.(attempt + 1, e, wait);
      await sleep(wait);
    }
  }
}

export const errMsg = (e: unknown): string => (e instanceof Error ? e.message : String(e));
