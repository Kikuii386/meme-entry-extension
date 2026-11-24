export class HttpError extends Error {
  constructor(readonly status: number, url: string) {
    super(`HTTP ${status} (${new URL(url).host})`);
    this.name = 'HttpError';
  }
}

export async function getJSON<T = unknown>(url: string, timeoutMs = 15000): Promise<T> {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const r = await fetch(url, { signal: ctl.signal, headers: { accept: 'application/json' } });
    if (!r.ok) throw new HttpError(r.status, url);
    return (await r.json()) as T;
  } catch (e) {
    if ((e as Error)?.name === 'AbortError') throw new Error(`timeout (${new URL(url).host})`);
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

export const errMsg = (e: unknown): string => (e instanceof Error ? e.message : String(e));
