// Minimal in-memory chrome.* for background tests.
type Listener = (changes: Record<string, { newValue?: unknown; oldValue?: unknown }>, area: string) => void;

export function installChromeMock() {
  const store: Record<string, unknown> = {};
  const listeners: Listener[] = [];
  const alarms = new Map<string, { name: string; periodInMinutes?: number }>();
  const notifications: { id: string; title: string; message: string }[] = [];
  const clone = <T>(v: T): T => (v === undefined ? v : JSON.parse(JSON.stringify(v)));
  const chromeMock = {
    storage: {
      local: {
        async get(keys?: string | string[]) {
          const ks = keys == null ? Object.keys(store) : Array.isArray(keys) ? keys : [keys];
          const out: Record<string, unknown> = {};
          for (const k of ks) if (k in store) out[k] = clone(store[k]);
          return out;
        },
        async set(obj: Record<string, unknown>) {
          const changes: Record<string, { newValue?: unknown; oldValue?: unknown }> = {};
          for (const [k, v] of Object.entries(obj)) {
            changes[k] = { oldValue: store[k], newValue: v };
            store[k] = clone(v);
          }
          listeners.forEach((l) => l(changes, 'local'));
        },
      },
      onChanged: { addListener: (l: Listener) => listeners.push(l) },
    },
    alarms: {
      async get(name: string) { return alarms.get(name); },
      async create(name: string, info: { periodInMinutes?: number }) { alarms.set(name, { name, ...info }); },
      async clear(name: string) { return alarms.delete(name); },
      onAlarm: { addListener() {} },
    },
    notifications: {
      async create(id: string, o: { title: string; message: string }) { notifications.push({ id, title: o.title, message: o.message }); return id; },
      async clear() { return true; },
      onClicked: { addListener() {} },
    },
    tabs: { async create() {} },
    runtime: { async getPlatformInfo() { return {}; } },
  };
  (globalThis as unknown as { chrome: unknown }).chrome = chromeMock;
  return { store, alarms, notifications };
}
