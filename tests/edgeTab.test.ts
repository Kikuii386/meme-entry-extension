// @vitest-environment happy-dom
// v0.4.4: the side panel finds the Dexscreener tab in Edge (no "current window" there), browser in Diagnostics, Edge note.
import { activePair } from '../src/sidepanel/store';
import { browserName, diagText, type DiagInfo } from '../src/shared/diag';
import { settingsView } from '../src/sidepanel/pages/settings';
import { installChromeMock } from './chromeMock';

type Q = { active?: boolean; currentWindow?: boolean; lastFocusedWindow?: boolean; windowId?: number };
const DEX = 'https://dexscreener.com/solana/7xkxtg2cw87d97txjsdpbd5jbkhetqa83tzrujosgasu';
const PAIR = { chain: 'solana', pair: '7xkxtg2cw87d97txjsdpbd5jbkhetqa83tzrujosgasu' };

const EDGE_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/157.0.0.0 Safari/537.36 Edg/157.0.0.0';
const CHROME_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/157.0.0.0 Safari/537.36';

/** chrome.tabs.query answers by which key is set; each answer may be a list of tabs or an Error */
function mockTabs(by: { current?: unknown; lastFocused?: unknown; window?: unknown }, lastWindow: { id?: number } | Error | null = { id: 7 }) {
  const calls: string[] = [];
  const answer = (v: unknown) => (v instanceof Error ? Promise.reject(v) : Promise.resolve(v ?? []));
  (globalThis as any).chrome.tabs.query = (q: Q) => {
    if (q.currentWindow) return calls.push('current'), answer(by.current);
    if (q.lastFocusedWindow) return calls.push('lastFocused'), answer(by.lastFocused);
    calls.push(`window ${q.windowId}`);
    return answer(by.window);
  };
  (globalThis as any).chrome.windows = {
    getLastFocused: (o: { windowTypes?: string[] }) => {
      calls.push(`getLastFocused ${o.windowTypes?.join(',')}`);
      return lastWindow instanceof Error ? Promise.reject(lastWindow) : Promise.resolve(lastWindow);
    },
    onFocusChanged: { addListener() {} },
  };
  return calls;
}

beforeEach(() => {
  installChromeMock();
});

describe('activePair fallbacks (Edge side panel)', () => {
  it('Chrome: the current window has the tab → found on the first query, nothing else asked', async () => {
    const calls = mockTabs({ current: [{ url: DEX }] });
    expect(await activePair()).toEqual(PAIR);
    expect(calls).toEqual(['current']);
  });
  it('Edge: current window gives nothing → last focused window', async () => {
    const calls = mockTabs({ current: [], lastFocused: [{ url: DEX }] });
    expect(await activePair()).toEqual(PAIR);
    expect(calls).toEqual(['current', 'lastFocused']);
  });
  it('both queries miss → last focused normal window, then its active tab', async () => {
    const calls = mockTabs({ current: [{ url: undefined }], lastFocused: [], window: [{ url: DEX }] });
    expect(await activePair()).toEqual(PAIR);
    expect(calls).toEqual(['current', 'lastFocused', 'getLastFocused normal', 'window 7']);
  });
  it('a query that throws moves on to the next way', async () => {
    mockTabs({ current: new Error('No current window'), lastFocused: new Error('boom'), window: [{ url: DEX }] });
    expect(await activePair()).toEqual(PAIR);
  });
  it('tabs without a url are ignored; a non-Dexscreener tab does not stop the search', async () => {
    mockTabs({ current: [{ url: undefined }, {}], lastFocused: [{ url: 'https://example.com/solana/abc' }], window: [{ url: DEX }] });
    expect(await activePair()).toEqual(PAIR);
  });
  it('nothing on dexscreener.com anywhere → null; no last window → null', async () => {
    mockTabs({ current: [{ url: 'https://x.com' }], lastFocused: [], window: [] });
    expect(await activePair()).toBeNull();
    mockTabs({}, null);
    expect(await activePair()).toBeNull();
    mockTabs({}, new Error('no window'));
    expect(await activePair()).toBeNull();
  });
  it('a Dexscreener page that is not a pair → null', async () => {
    mockTabs({ current: [{ url: 'https://dexscreener.com/' }] });
    expect(await activePair()).toBeNull();
  });
});

describe('browser from the UA', () => {
  it('Edge, Chrome, other', () => {
    expect(browserName(EDGE_UA)).toBe('Edge');
    expect(browserName(CHROME_UA)).toBe('Chrome');
    expect(browserName(`${CHROME_UA} OPR/110.0.0.0`)).toBe('other');
    expect(browserName('Mozilla/5.0 (X11; Linux x86_64; rv:130.0) Gecko/20100101 Firefox/130.0')).toBe('other');
    expect(browserName('')).toBe('other');
  });
  it('diagnostics text has a browser line', () => {
    const d: DiagInfo = {
      version: '0.4.4', schemaVersion: 2, userAgent: EDGE_UA, settings: {}, watchlist: { count: 0, byChain: {}, unsafe: 0 },
      meta: {}, queues: {}, cacheEntries: 0, errors: [],
    };
    expect(diagText(d)).toMatch(/^browser: Edge$/m);
    expect(diagText({ ...d, userAgent: CHROME_UA })).toMatch(/^browser: Chrome$/m);
  });
});

describe('Settings: Edge note under Backup', () => {
  const setUA = (ua: string) => Object.defineProperty(navigator, 'userAgent', { value: ua, configurable: true });
  const ctl = { open() {}, refresh() {}, setTheme() {} };
  afterEach(() => setUA(CHROME_UA));
  it('Edge → muted note in the Backup section; Chrome → none', () => {
    setUA(EDGE_UA);
    let v = settingsView(ctl);
    const note = v.root.querySelector('.bk-edge');
    expect(note?.textContent).toBe('Edge syncs with the Microsoft account, not Google');
    expect(note?.className).toBe('note bk-edge');
    expect(note?.closest('section')?.querySelector('h2')?.textContent).toBe('Backup');
    v.destroy?.();
    setUA(CHROME_UA);
    v = settingsView(ctl);
    expect(v.root.querySelector('.bk-edge')).toBeNull();
    v.destroy?.();
  });
});
