import { candlesFromGt } from '../core/candles';
import { CHAIN_TO_GT, TFS } from '../core/chains';
import type { ParsedInput } from '../core/parse';
import { pickPool } from '../core/pool';
import { dexPairsResponse, gtOhlcvResponse } from '../core/schemas';
import type { Candle, DexPair, PoolContext, TfKey } from '../core/types';
import { parse, type Schema } from '../core/validate';
import { GT_GAP_SEC } from '../shared/watch';
import { MIN_BARS } from '../core/strategy';
import { TTL, TtlCache, type Fresh } from './cache';
import { logError } from './errlog';
import { getJSON, HttpError, isRetryable, withRetry } from './http';
import { RateQueue, type Priority } from './queue';

// One queue per host — the only place API calls are spaced (SPEC §3). An HTTP 429
// pauses that host's queue (Retry-After when longer); the request is then retried.
export const queues = {
  dex: new RateQueue('dexscreener', 210, 30_000, undefined, 4), // 300/min, up to 4 in flight (v0.8.6)
  gt: new RateQueue('geckoterminal', GT_GAP_SEC * 1000, 60_000), // ~10/min keyless
  // backup web app (Apps Script): one call at a time, paused 60 s on 429 — writes are already spaced by the
  // 30-second alarm and the daily one, so no extra gap
  backup: new RateQueue('apps-script', 0, 60_000),
};

export const cache = new TtlCache();
const DEX = 'https://api.dexscreener.com';
const enc = encodeURIComponent;

const is429 = (e: unknown) => e instanceof HttpError && e.status === 429;

// requests that really went out, by kind (cache hits are not counted) — the scan reports them per cycle (v0.8.2)
const counts = { candles: 0, candlesFull: 0, pairs: 0, tokens: 0 };
export type RequestCounts = Readonly<typeof counts>;
export const requestCounts = (): RequestCounts => ({ ...counts });
type Kind = 'candles' | 'pairs' | 'tokens';

/** queue → retry (5xx / network / timeout / 429, max 3) → validate. Failures are logged locally. */
async function request<T>(q: RateQueue, source: string, url: string, schema: Schema<T>, priority: Priority, kind?: Kind, retry429 = true, key?: string): Promise<T> {
  try {
    const json = await withRetry(() => q.run(() => { if (kind) counts[kind]++; return getJSON(url); }, priority, key), {
      retryable: (e) => isRetryable(e) && (retry429 || !is429(e)),
    });
    return parse(source, schema, json);
  } catch (e) {
    void logError(source, e, url.replace(/^https:\/\//, ''));
    throw e;
  }
}

const dexSchema = dexPairsResponse((path, msg) => void logError('Dexscreener', `ข้าม pair ที่รูปแบบผิด: ${path} ${msg}`));

function dexGet(path: string, priority: Priority, kind: Kind): Promise<Fresh<DexPair[]>> {
  queues.dex.raise(path, priority); // the same request may be waiting behind a scan
  return cache.get(`dex:${path}`, TTL.pair, () =>
    request(queues.dex, 'Dexscreener', `${DEX}${path}`, dexSchema, priority, kind, true, path).then((j) => j.pairs ?? []),
  );
}

export function fetchTokenPairs(token: string, priority: Priority = 'high'): Promise<Fresh<DexPair[]>> {
  return dexGet(`/latest/dex/tokens/${enc(token)}`, priority, 'tokens');
}

/** Up to 30 pairs per call (SPEC §3). */
export async function fetchPairs(chain: string, pairAddrs: string[], priority: Priority = 'low'): Promise<Fresh<DexPair[]>> {
  const out: DexPair[] = [];
  let at = Date.now();
  for (let s = 0; s < pairAddrs.length; s += 30) {
    const chunk = pairAddrs.slice(s, s + 30).map(enc).join(',');
    const r = await dexGet(`/latest/dex/pairs/${enc(chain)}/${chunk}`, priority, 'pairs');
    out.push(...r.value);
    at = Math.min(at, r.at);
  }
  return { value: out, at };
}

/** a chain's pairs read now, past the 30 s cache (v0.8.9: the side panel of a viewer, every 30 s); ≤ 30 per call */
export async function fetchPairsNow(chain: string, pairAddrs: string[]): Promise<DexPair[]> {
  const out: DexPair[] = [];
  for (let s = 0; s < pairAddrs.length; s += 30) {
    const chunk = pairAddrs.slice(s, s + 30).map(enc).join(',');
    out.push(...((await request(queues.dex, 'Dexscreener', `${DEX}/latest/dex/pairs/${enc(chain)}/${chunk}`, dexSchema, 'high', 'pairs')).pairs ?? []));
  }
  return out;
}

/** a pair's USD price read now, past the 30 s cache (v0.8.5: a Sold / Closed press); null = no such pair or no price */
export async function fetchPriceNow(chain: string, pair: string): Promise<number | null> {
  const r = await request(queues.dex, 'Dexscreener', `${DEX}/latest/dex/pairs/${enc(chain)}/${enc(pair)}`, dexSchema, 'high', 'pairs');
  const px = Number(r.pairs?.find((p) => p.pairAddress.toLowerCase() === pair.toLowerCase())?.priceUsd);
  return px > 0 && Number.isFinite(px) ? px : null;
}

/** the page's own pair, from the first Dexscreener answer (v0.8.6): liquidity over the token's other pools is not in it yet */
export async function loadPair(ref: { chain: string; addr: string }, priority: Priority = 'high'): Promise<PoolContext> {
  const r = await fetchPairs(ref.chain, [ref.addr], priority);
  const ctx = pickPool(r.value, ref.addr);
  if (!ctx) throw new Error('ไม่พบเหรียญนี้บน Dexscreener');
  return { ...ctx, fetchedAt: r.at };
}

/** Resolve a page / CA to the pool to analyse plus aggregate liquidity over the token's pools. */
export async function loadPoolContext(inp: ParsedInput, priority: Priority = 'high'): Promise<PoolContext> {
  let pairs: DexPair[] = [];
  let prefer: string | undefined;
  let at = Date.now();
  const take = (r: Fresh<DexPair[]>) => {
    at = Math.min(at, r.at);
    return r.value;
  };
  if (inp.type === 'pair') {
    prefer = inp.addr;
    const one = take(await fetchPairs(inp.chain, [inp.addr], priority));
    const token = one[0]?.baseToken.address;
    // all pools of the token, so total liquidity and pool choice are right
    pairs = token ? await fetchTokenPairs(token, priority).then(take, () => one) : [];
    if (one[0] && !pairs.some((p) => p.pairAddress === one[0].pairAddress)) pairs.unshift(one[0]);
    if (!pairs.length) pairs = take(await fetchTokenPairs(inp.addr, priority)); // the "pair" was actually a token
  } else {
    pairs = take(await fetchTokenPairs(inp.addr, priority));
  }
  const ctx = pickPool(pairs, prefer);
  if (!ctx) throw new Error('ไม่พบเหรียญนี้บน Dexscreener');
  return { ...ctx, fetchedAt: at };
}

/** GeckoTerminal's page size */
export const GT_PAGE = 1000;
/** bars a cycle asks for once a pool's bars are stored (v0.8.2) */
export const GT_INCR = 30;
/** stored bars older than this are replaced by a full page */
export const CANDLES_FULL_EVERY_MS = 86_400_000;
const STORE_PREFIX = 'gtc:';
const STORE_KEEP_MS = 3 * 86_400_000;

/**
 * A pool's stored bars, [t, o, h, l, c, v] oldest first: the last full page (`full` = when it came), and next to it
 * (v0.8.8) only the bars that are new or changed since, so a 15m close writes a few bars, not the page again.
 */
interface Stored {
  full: number;
  /** last read */
  at: number;
  b: number[][];
  /** the page is a window of a longer history */
  cut?: boolean;
  /** … because only the newest bars were kept (`keep`) */
  trim?: boolean;
}
const NEW = ':new';
/** candle arrays that do not start at the pool's first bar (RSI warm-up, exits.ts liveWarmup) */
const windows = new WeakSet<readonly Candle[]>();
export const isWholeHistory = (cs: readonly Candle[]) => !windows.has(cs);
const marked = (cs: Candle[], cut: boolean) => {
  if (cut) windows.add(cs);
  return cs;
};

const gtUrl = (net: string, pool: string, tf: (typeof TFS)[TfKey], limit: number) =>
  `https://api.geckoterminal.com/api/v2/networks/${enc(net)}/pools/${enc(pool)}/ohlcv/${tf.tf}?aggregate=${tf.agg}&limit=${limit}&currency=usd`;

const rowsOf = (s: Stored | undefined): Candle[] =>
  (Array.isArray(s?.b) ? s.b : []).filter((r) => Array.isArray(r) && r.length === 6 && r.every(Number.isFinite)).map(([t, o, h, l, c, v]) => ({ t, o, h, l, c, v }));
interface Read {
  full: number;
  at: number;
  /** the stored page, and with the newer bars */
  page: Candle[];
  bars: Candle[];
  cut: boolean;
  trim: boolean;
}
async function readStored(key: string): Promise<Read | null> {
  try {
    const got = (await chrome.storage.local.get([key, key + NEW])) as Record<string, Stored | undefined>;
    const s = got[key], n = got[key + NEW];
    const page = rowsOf(s);
    if (!s || !page.length || !Number.isFinite(s.full)) return null;
    const newer = n?.full === s.full ? rowsOf(n) : [];
    const bars = newer.length ? [...page.filter((c) => c.t < newer[0].t), ...newer].slice(-GT_PAGE) : page;
    const at = Math.max(Number.isFinite(s.at) ? s.at : 0, newer.length && Number.isFinite(n!.at) ? n!.at : 0);
    // bars stored before v0.8.8 have no `cut`: a full page is a window
    return { full: s.full, at, page, bars, cut: s.cut === true || bars.length >= GT_PAGE, trim: s.trim === true };
  } catch {
    return null;
  }
}
const pack = (bars: Candle[]) => bars.map((c) => [c.t, c.o, c.h, c.l, c.c, c.v]);
async function writeStored(key: string, s: Stored): Promise<void> {
  try {
    await chrome.storage.local.set({ [key]: s });
  } catch {
    /* a full store just means the next read is a full page */
  }
}

/** drop stored bars of pools nobody read for 3 days (a coin removed from Watching) */
export async function pruneStoredCandles(now = Date.now()): Promise<number> {
  const all = (await chrome.storage.local.get(null)) as Record<string, Stored>;
  const old = Object.keys(all).filter((k) => {
    if (!k.startsWith(STORE_PREFIX)) return false;
    const base = k.endsWith(NEW) ? k.slice(0, -NEW.length) : k;
    return !(now - Math.max(all[base]?.at ?? 0, all[base + NEW]?.at ?? 0) < STORE_KEEP_MS);
  });
  if (old.length) await chrome.storage.local.remove(old);
  return old.length;
}

const candleKey = (chain: string, pool: string, tfKey: TfKey) => `gt:${CHAIN_TO_GT[chain] || chain}:${pool}:${tfKey}`;

/** the pool's stored candles and when they were read, without any request (v0.8.3); null when nothing is stored */
export async function storedCandles(chain: string, pool: string, tfKey: TfKey): Promise<Fresh<Candle[]> | null> {
  const s = await readStored(STORE_PREFIX + candleKey(chain, pool, tfKey));
  return s && s.at > 0 ? { value: marked(s.bars, s.cut), at: s.at } : null;
}

/**
 * Candles from GeckoTerminal, oldest first (v0.8.2 incremental). The first read of a pool is a full page (1000 bars,
 * ~10 days of 15m — the entry needs 3 days back plus today) and is kept in chrome.storage.local; the next reads ask
 * for the newest GT_INCR bars and merge them by bar time (the forming bar is replaced). A full page again when nothing
 * is stored, the stored page is older than 1 day, or the stored bars do not reach the new ones (a gap: more than
 * GT_INCR bars missed, or a short page that does not overlap). The result equals a full read. TTL follows the
 * timeframe; `fresh` skips the in-memory cache (Scan now, v0.7.5). `retry429: false` hands a 429 straight back (the
 * scanner decides what comes next; the host queue has paused itself all the same).
 * `keep` (v0.8.8): store only that many newest bars of a full page — what the rules of a watched pool look at. `from`
 * (unix s): bars back to here are needed (a held trade); a page that was cut shorter is read in full again.
 */
export function fetchCandles(chain: string, pool: string, tfKey: TfKey, priority: Priority = 'high', fresh = false, retry429 = true, o: { keep?: number; from?: number } = {}): Promise<Fresh<Candle[]>> {
  const net = CHAIN_TO_GT[chain] || chain;
  const tf = TFS[tfKey];
  const key = candleKey(chain, pool, tfKey);
  if (fresh) cache.delete(key);
  return cache.get(key, TTL.candles(tf.sec), async () => {
    const stored = await readStored(STORE_PREFIX + key);
    const get = (limit: number) => request(queues.gt, 'GeckoTerminal', gtUrl(net, pool, tf, limit), gtOhlcvResponse, priority, 'candles', retry429).then(candlesFromGt);
    const full = async () => {
      counts.candlesFull++;
      const bars = await get(GT_PAGE);
      const kept = o.keep ? bars.slice(-o.keep) : bars;
      const trim = kept.length < bars.length, cut = trim || bars.length >= GT_PAGE;
      const at = Date.now();
      await writeStored(STORE_PREFIX + key, { full: at, at, b: pack(kept), ...(cut ? { cut } : {}), ...(trim ? { trim } : {}) });
      return marked(bars, bars.length >= GT_PAGE);
    };
    const now = Date.now();
    if (!stored || now - stored.full > CANDLES_FULL_EVERY_MS || (o.from != null && stored.trim && stored.bars[0].t > o.from)) return full();
    const last = stored.bars[stored.bars.length - 1].t;
    if (Math.ceil((now / 1000 - last) / tf.sec) + 2 > GT_INCR) return full(); // more bars than one small page holds
    const page = await get(GT_INCR);
    // a page that is all newer than the stored bars and holds as many as asked: bars in between may be missing
    if (page.length >= GT_INCR && page[0].t > last) return full();
    const byT = new Map(stored.bars.map((c) => [c.t, c]));
    for (const c of page) byT.set(c.t, c);
    const bars = [...byT.values()].sort((a, b) => a.t - b.t).slice(-GT_PAGE);
    // only what differs from the stored page
    const was = new Map(stored.page.map((c) => [c.t, c]));
    const first = bars.findIndex((c) => { const x = was.get(c.t); return c.t >= stored.page[0].t && !(x && x.c === c.c && x.v === c.v && x.o === c.o && x.h === c.h && x.l === c.l); });
    await writeStored(STORE_PREFIX + key + NEW, { full: stored.full, at: Date.now(), b: pack(first < 0 ? bars.slice(-1) : bars.slice(first)) });
    return marked(bars, stored.cut || bars.length >= GT_PAGE);
  });
}

/**
 * Up to `pages` × 1000 candles for the backtest (v0.4.5, when the chart can't give them): pages of 1000
 * going back with before_timestamp. Stops on a short page, at the pool's creation or after `pages`.
 * Bars are de-duplicated by time, oldest first. A 429 after a page or more keeps what came back when that
 * is ≥ MIN_BARS. Own cache key — the card and the scans keep fetchCandles (1000 bars).
 * `onPage(k)` is called before page k (1-based) is asked for.
 */
export function fetchCandleHistory(
  chain: string, pool: string, tfKey: TfKey, pages = 3, priority: Priority = 'high',
  o: { createdAtSec?: number | null; onPage?: (k: number, of: number) => void } = {},
): Promise<Fresh<Candle[]>> {
  const net = CHAIN_TO_GT[chain] || chain;
  const tf = TFS[tfKey];
  const base = `https://api.geckoterminal.com/api/v2/networks/${enc(net)}/pools/${enc(pool)}/ohlcv/${tf.tf}?aggregate=${tf.agg}&limit=${GT_PAGE}&currency=usd`;
  return cache.get(`gth:${net}:${pool}:${tfKey}:${pages}`, TTL.candles(tf.sec), async () => {
    const byT = new Map<number, Candle>();
    let before: number | null = null;
    for (let k = 1; k <= pages; k++) {
      o.onPage?.(k, pages);
      let page: Candle[];
      try {
        page = await request(queues.gt, 'GeckoTerminal', before == null ? base : `${base}&before_timestamp=${before}`, gtOhlcvResponse, priority, 'candles').then(candlesFromGt);
      } catch (e) {
        if (e instanceof HttpError && e.status === 429 && byT.size >= MIN_BARS) break;
        throw e;
      }
      for (const c of page) byT.set(c.t, c);
      if (page.length < GT_PAGE || !page.length) break;
      const oldest = page[0].t;
      if (o.createdAtSec != null && oldest <= o.createdAtSec) break;
      if (before != null && oldest >= before) break; // the API ignored before_timestamp — don't loop on one page
      before = oldest;
    }
    return [...byT.values()].sort((a, b) => a.t - b.t);
  });
}
