// Minimal in-memory chrome.* for background tests.
type Listener = (changes: Record<string, { newValue?: unknown; oldValue?: unknown }>, area: string) => void;

export interface ChromeEnv {
  store: Record<string, unknown>;
  /** chrome.storage.sync (another Google-synced computer would see this) */
  sync: Record<string, unknown>;
  /** chrome.storage.session (this browser run only) */
  session: Record<string, unknown>;
  /** number of sync.set calls (chrome allows 120 / min) */
  syncWrites: number;
  /** return an Error to make the next sync.set throw it */
  failSync: ((obj: Record<string, unknown>) => Error | null) | null;
  alarms: Map<string, { name: string; periodInMinutes?: number }>;
  notifications: { id: string; title: string; message: string }[];
  /** listeners a page has on one area / on all of them */
  heard: () => { sync: number; local: number; all: number };
  /** return an Error to make the next storage.set throw it (e.g. simulate "QUOTA_BYTES quota exceeded") */
  failSet: ((obj: Record<string, unknown>) => Error | null) | null;
}

export function installChromeMock(): ChromeEnv {
  const store: Record<string, unknown> = {};
  const sync: Record<string, unknown> = {};
  const session: Record<string, unknown> = {};
  const listeners: Listener[] = [];
  const byArea: Record<string, ((c: Parameters<Listener>[0]) => void)[]> = { local: [], sync: [], session: [] };
  const fire = (c: Parameters<Listener>[0], area: string) => { listeners.forEach((l) => l(c, area)); [...byArea[area]].forEach((l) => l(c)); };
  const alarms = new Map<string, { name: string; periodInMinutes?: number }>();
  const notifications: { id: string; title: string; message: string }[] = [];
  const clone = <T>(v: T): T => (v === undefined ? v : JSON.parse(JSON.stringify(v)));
  const env: ChromeEnv = { store, sync, session, syncWrites: 0, failSync: null, alarms, notifications, failSet: null, heard: () => ({ sync: byArea.sync.length, local: byArea.local.length, all: listeners.length }) };
  const area = (data: Record<string, unknown>, name: 'local' | 'sync' | 'session') => ({
    onChanged: {
      addListener: (l: (c: Parameters<Listener>[0]) => void) => { if (!byArea[name].includes(l)) byArea[name].push(l); },
      removeListener: (l: (c: Parameters<Listener>[0]) => void) => { byArea[name] = byArea[name].filter((x) => x !== l); },
    },
    async get(keys?: string | string[] | null) {
      const ks = keys == null ? Object.keys(data) : Array.isArray(keys) ? keys : [keys];
      const out: Record<string, unknown> = {};
      for (const k of ks) if (k in data) out[k] = clone(data[k]);
      return out;
    },
    async set(obj: Record<string, unknown>) {
      const err = name === 'local' ? env.failSet?.(obj) : name === 'sync' ? env.failSync?.(obj) : null;
      if (err) throw err;
      if (name === 'sync') {
        env.syncWrites++;
        for (const [k, v] of Object.entries(obj)) if (JSON.stringify(v).length + k.length > 8192) throw new Error('QUOTA_BYTES_PER_ITEM quota exceeded');
      }
      const changes: Record<string, { newValue?: unknown; oldValue?: unknown }> = {};
      for (const [k, v] of Object.entries(obj)) {
        changes[k] = { oldValue: clone(data[k]), newValue: clone(v) };
        data[k] = clone(v);
      }
      fire(changes, name);
    },
    async remove(keys: string | string[]) {
      const changes: Record<string, { newValue?: unknown; oldValue?: unknown }> = {};
      for (const k of Array.isArray(keys) ? keys : [keys]) {
        if (k in data) changes[k] = { oldValue: clone(data[k]) };
        delete data[k];
      }
      if (Object.keys(changes).length) fire(changes, name);
    },
  });
  const chromeMock = {
    storage: {
      local: area(store, 'local'),
      sync: area(sync, 'sync'),
      session: area(session, 'session'),
      onChanged: { addListener: (l: Listener) => listeners.push(l) },
    },
    alarms: {
      async get(name: string) { return alarms.get(name); },
      async create(name: string, info: { periodInMinutes?: number }) { alarms.set(name, { name, ...info }); },
      async clear(name: string) { return alarms.delete(name); },
      onAlarm: { addListener() {} },
    },
    notifications: {
      async create(id: string, o: { title: string; message: string }) {
        const i = notifications.findIndex((n) => n.id === id); // same id replaces (like Chrome)
        if (i >= 0) notifications.splice(i, 1);
        notifications.push({ id, title: o.title, message: o.message });
        return id;
      },
      async clear() { return true; },
      onClicked: { addListener() {} },
    },
    tabs: { async create() {} },
    runtime: {
      id: 'test-extension',
      async getPlatformInfo() { return {}; },
      getManifest() { return { version: '0.0.0-test' }; },
      async sendMessage() { return { ok: true, data: null }; },
      onMessage: { addListener() {} },
      onInstalled: { addListener() {} },
      onStartup: { addListener() {} },
    },
  };
  (globalThis as unknown as { chrome: unknown }).chrome = chromeMock;
  return env;
}

export const quotaError = () => new Error('Resource::kQuotaBytes quota exceeded');
