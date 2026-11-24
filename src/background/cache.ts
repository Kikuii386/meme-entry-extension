// In-memory TTL cache with in-flight de-duplication. Lives as long as the
// service worker does — that's fine: it only saves API calls, never state.

interface Entry {
  at: number;
  value: Promise<unknown>;
}

export class TtlCache {
  private map = new Map<string, Entry>();
  constructor(private readonly maxEntries = 500, private readonly now: () => number = Date.now) {}

  get<T>(key: string, ttlMs: number, load: () => Promise<T>): Promise<T> {
    const hit = this.map.get(key);
    if (hit && this.now() - hit.at < ttlMs) return hit.value as Promise<T>;
    const value = load();
    this.map.set(key, { at: this.now(), value });
    // failed loads are not cached
    value.catch(() => {
      if (this.map.get(key)?.value === value) this.map.delete(key);
    });
    if (this.map.size > this.maxEntries) {
      const oldest = this.map.keys().next().value;
      if (oldest !== undefined) this.map.delete(oldest);
    }
    return value;
  }

  delete(key: string): void {
    this.map.delete(key);
  }
}
