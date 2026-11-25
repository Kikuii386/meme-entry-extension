// In-memory TTL cache with in-flight de-duplication. Lives as long as the
// service worker does — that's fine: it only saves API calls, never state.
// Every hit carries the time the data was fetched, so the UI can show its age.

export interface Fresh<T> {
  value: T;
  /** ms epoch when the data came back from the API */
  at: number;
}

interface Entry {
  /** when the load finished (or started, while still in flight) */
  at: number;
  value: Promise<Fresh<unknown>>;
}

/** TTLs (SPEC "Stability requirements") */
export const TTL = {
  pair: 30_000,
  rugcheck: 15 * 60_000,
  honeypot: 15 * 60_000,
  /** candles: a fifth of a bar, between 30 s and 5 min (1m → 30 s, 5m → 60 s, 15m → 3 min, 1h/4h → 5 min) */
  candles: (tfSec: number) => Math.min(5 * 60_000, Math.max(30_000, (tfSec * 1000) / 5)),
};

export class TtlCache {
  private map = new Map<string, Entry>();
  constructor(private readonly maxEntries = 500, private readonly now: () => number = Date.now) {}

  get<T>(key: string, ttlMs: number, load: () => Promise<T>): Promise<Fresh<T>> {
    const hit = this.map.get(key);
    if (hit && this.now() - hit.at < ttlMs) return hit.value as Promise<Fresh<T>>;
    const entry: Entry = { at: this.now(), value: Promise.resolve() as never };
    entry.value = load().then((value) => {
      entry.at = this.now();
      return { value, at: entry.at };
    });
    this.map.delete(key); // re-insert → most recent at the end (eviction is oldest-first)
    this.map.set(key, entry);
    // failed loads are not cached
    entry.value.catch(() => {
      if (this.map.get(key) === entry) this.map.delete(key);
    });
    while (this.map.size > this.maxEntries) {
      const oldest = this.map.keys().next().value;
      if (oldest === undefined) break;
      this.map.delete(oldest);
    }
    return entry.value as Promise<Fresh<T>>;
  }

  delete(key: string): void {
    this.map.delete(key);
  }

  clear(): void {
    this.map.clear();
  }

  get size(): number {
    return this.map.size;
  }
}
