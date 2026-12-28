// The content script and the real background in one window, with an API whose answers take time (fake timers).
import { installChromeMock, type ChromeEnv } from './chromeMock';
import { cleanPair, gtBody, liveCandles } from './world';

export const NOW = Date.UTC(2026, 11, 28, 1, 52); // 08:52 Bangkok
export const addr = (i: number) => `Pair${String(i).padStart(3, '0')}thCFmG9SRXMvZ1GAXNpU955hkPdSAsC2cx`;

export interface Api {
  /** ms until the answer */
  delay: (url: string) => number;
  calls: string[];
  drop: number | null;
  /** changes to every pair Dexscreener returns */
  pair: Record<string, unknown>;
}
interface Page { ops: { op: string; shapes?: { text?: string }[] }[]; chart: { bars: unknown; onSwitch?: () => void }; changed: (() => void)[] }
// on globalThis: vi.resetModules gives the mocked bridge its own copy of this file
const page = ((globalThis as unknown as { __page?: Page }).__page ??= { ops: [], chart: { bars: null }, changed: [] });
export const ops = page.ops;
/** the chart: its bars, or null = cannot be read */
export const chart = page.chart;

export function fakeBridge() {
  return class {
    call(req: { op: string }) {
      ops.push(req);
      if (req.op === 'export') return chart.bars ? Promise.resolve(chart.bars) : Promise.reject(new Error('no chart'));
      if (req.op === 'resolution') {
        chart.onSwitch?.();
        page.changed.forEach((f) => f());
      }
      return Promise.resolve({ drawn: 0, failed: 0 });
    }
    onChartChanged(f: () => void) { page.changed.push(f); }
    destroy() {}
  };
}

export const barsOf = (drop: number | null) => ({ resolution: '15', at: Date.now(), bars: liveCandles(drop).map((c) => [c.t, c.o, c.h, c.l, c.c, c.v]) });

let vis: 'visible' | 'hidden' = 'hidden';
const heard: EventListener[] = [];
export const show = () => { vis = 'visible'; document.dispatchEvent(new Event('visibilitychange')); };

export function serveSlow(): Api {
  const api: Api = { delay: () => 250, calls: [], drop: 0.85, pair: {} };
  globalThis.fetch = vi.fn(async (u: string) => {
    api.calls.push(u);
    await new Promise((r) => setTimeout(r, api.delay(u)));
    const res = (b: unknown) => new Response(JSON.stringify(b), { status: 200 });
    if (u.includes('geckoterminal')) return res(gtBody(liveCandles(api.drop)));
    const price = String(liveCandles(api.drop).at(-1)!.c);
    const mk = (a: string) => ({ ...cleanPair(), pairAddress: a, priceUsd: price, baseToken: { address: `T${a}`, symbol: 'JOB', name: 'Job' }, ...api.pair });
    const m = /\/pairs\/[^/]+\/(.+)$/.exec(u);
    if (m) return res({ pairs: decodeURIComponent(m[1]).split(',').map(mk) });
    return res({ pairs: [mk(decodeURIComponent(/\/tokens\/T(.+)$/.exec(u)![1]))] });
  }) as unknown as typeof fetch;
  return api;
}

export function setupPage(): { env: ChromeEnv; api: Api } {
  vi.resetModules();
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
  vi.setSystemTime(NOW);
  const env = installChromeMock();
  const api = serveSlow();
  ops.length = 0;
  chart.bars = null;
  chart.onSwitch = undefined;
  page.changed.length = 0;
  document.querySelectorAll('meme-entry-overlay').forEach((e) => e.remove());
  document.body.replaceChildren(Object.assign(document.createElement('iframe'), { id: 'tradingview_1' }));
  document.querySelector('iframe')!.getBoundingClientRect = () => ({ top: 50, left: 0, right: 900, bottom: 700, width: 900, height: 650, x: 0, y: 50, toJSON() {} }) as DOMRect;
  vis = 'hidden';
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => vis });
  const attach = Element.prototype.attachShadow;
  vi.spyOn(Element.prototype, 'attachShadow').mockImplementation(function (this: Element) { return attach.call(this, { mode: 'open' }); });
  const listen = document.addEventListener.bind(document);
  vi.spyOn(document, 'addEventListener').mockImplementation((t: string, f: unknown, o?: unknown) => {
    if (t === 'visibilitychange') heard.push(f as EventListener);
    listen(t, f as EventListener, o as boolean);
  });
  return { env, api };
}
export function leavePage(): void {
  heard.splice(0).forEach((f) => document.removeEventListener('visibilitychange', f));
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.restoreAllMocks();
}

/** start the background; messages of the page go to it as Chrome would send them */
export async function startBackground() {
  const bg = await import('../src/background/index');
  const sent: { type: string }[] = [];
  (chrome.runtime as unknown as { sendMessage: unknown }).sendMessage = (m: { type: string }) => {
    sent.push(m);
    return bg.handleForTests(JSON.parse(JSON.stringify(m))).then((data: unknown) => ({ ok: true, data: JSON.parse(JSON.stringify(data ?? null)) }), (e: Error) => ({ ok: false, error: e.message }));
  };
  return { bg, sent };
}
export async function openTab(pair: string) {
  (window as unknown as { happyDOM: { setURL(u: string): void } }).happyDOM.setURL(`https://dexscreener.com/solana/${pair}`);
  delete (window as unknown as Record<string, unknown>).__memeEntryContent;
  await import('../src/content/index');
}
export const tick = (ms = 0) => vi.advanceTimersByTimeAsync(ms);
export const host = () => document.querySelector<HTMLElement>('meme-entry-overlay');
export const text = () => host()?.shadowRoot?.querySelector('.root')?.textContent ?? '';
export const stage = () => host()?.dataset.stage ?? '';
/** ms until the card is at one of these stages; null = not within `max` */
export async function until(ok: () => boolean, max = 30_000): Promise<number | null> {
  const t = Date.now();
  await tick(0);
  while (!ok()) {
    if (Date.now() - t >= max) return null;
    await tick(10);
  }
  return Date.now() - t;
}

export const trade = (i: number) => ({ id: `u${i}`, chain: 'solana', pair: addr(i), symbol: 'JOB/SOL', entry: 1, entryT: NOW - 86400_000, sold: [{ t: NOW - 3600_000, px: 1.2 }], undo: null, token: `T${addr(i)}`, supply: 1e9 });
export function watch(env: ChromeEnv, i: number, state: Record<string, unknown> = {}): void {
  const id = `solana:${addr(i)}`;
  env.sync[`w:${id}`] = { id, chain: 'solana', pair: addr(i), token: `T${addr(i)}`, symbol: 'JOB', name: 'JOB/SOL', created: NOW - 9 * 86400_000, setup: true, addedAt: NOW - 3600_000 };
  env.store.watchState = { ...(env.store.watchState as object), [id]: { safe: 'pass', safeAt: NOW - 60_000, last: 1, supply: 1e9, sig: 'wait', buyBelow: 0.87, checked: NOW - 300_000, ...state } };
}
