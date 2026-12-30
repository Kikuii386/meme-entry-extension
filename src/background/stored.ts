// The card without a request (v0.8.6): what this browser already knows about a pair, so a held / watched / seen coin
// has content the moment its tab is shown. Everything here is marked with its time ("Data from 13:50") and replaced by
// fresh data; an old Entry is never shown as ready to buy (model.ts).
//  - the last analysis of the last 50 pairs (chrome.storage.session: gone when the browser closes)
//  - the user's trade and the last scan's result (this computer's, or the scanner's through sync)

import { poolAgeHours } from '../core/chains';
import { STRATEGY_TF } from '../core/settings';
import type { HoldState, PairRef, PopupState } from '../shared/messages';
import { samePair } from '../shared/trades';
import { MAX_WL, normalizeMeta, type WatchItem } from '../shared/watch';
import { runFull, type FullResult, type StoredScan } from './analyze';
import { fetchPairsNow } from './api';
import { liveKey, type LivePrice } from '../shared/messages';
import { logError } from './errlog';
import { wipedAt } from './mirror';
import { unsentSells } from './outbox';
import { readShare, shareView } from './share';
import { KEYS, loadSettings } from './storage';
import { closedTrades, openTrades } from './trades';
import { getList, holdStates } from './watchlist';

export const SEEN_MAX = 50;
const SEEN = 'seen:';
const SEEN_ORDER = 'seenOrder';

interface Seen {
  at: number;
  r: FullResult;
}

export interface StoredCard {
  full: FullResult;
  /** ms: when that data was read; null = only the user's own presses are known */
  at: number | null;
}

const keyOf = (c: PairRef) => `${SEEN}${c.chain}:${c.pair.toLowerCase()}`;
const session = () => chrome.storage.session as chrome.storage.StorageArea | undefined;

let chain: Promise<unknown> = Promise.resolve();
/** keep an analysis for later; one that lacks its candles never replaces a complete one */
export function remember(r: FullResult, now = Date.now()): Promise<void> {
  if (r.issue || r.checking) return Promise.resolve();
  const run = chain.then(async () => {
    const area = session();
    if (!area) return;
    const key = keyOf({ chain: r.ctx.pair.chainId, pair: r.ctx.pair.pairAddress });
    const have = await area.get([key, SEEN_ORDER]);
    if (r.waiting && have[key] && !(have[key] as Seen).r.waiting) return;
    const order = [...(Array.isArray(have[SEEN_ORDER]) ? (have[SEEN_ORDER] as string[]) : []).filter((k) => k !== key), key];
    const drop = order.splice(0, Math.max(0, order.length - SEEN_MAX));
    if (drop.length) await area.remove(drop);
    await area.set({ [key]: { at: now, r: { ...r, closedHere: [] } } satisfies Seen, [SEEN_ORDER]: order });
  }).catch((e) => void logError('stored', e));
  chain = run;
  return run;
}

async function seen(ref: PairRef): Promise<Seen | null> {
  try {
    const key = keyOf(ref);
    const v = (await session()?.get(key))?.[key] as Seen | undefined;
    return v?.r?.ctx?.pair && Number.isFinite(v.at) ? v : null;
  } catch {
    return null;
  }
}

/** Holding and Watching as the side panel shows them: a viewer sees the scanner's results (v0.8.3) unless its own scan is newer */
export async function popupState(): Promise<PopupState> {
  const r = await chrome.storage.local.get(KEYS.wlMeta);
  const hs = await holdStates();
  const holdings = (await openTrades()).map((trade) => ({ trade, state: hs[trade.id] ?? null }));
  const meta = normalizeMeta(r[KEYS.wlMeta]);
  const list = await getList();
  const shared = await readShare();
  const share = await shareView(shared);
  const since = await wipedAt();
  const local = { holdings, list, lastScan: meta.lastScan, scanning: meta.scanning, share, unsent: await unsentSells(), wiped: since ? { at: since } : null };
  if (share.role === 'scanner' || !shared || !shared.meta.at || (meta.lastScan ?? 0) > shared.meta.at) return local;
  return {
    ...local,
    holdings: holdings.map(({ trade }) => ({ trade, state: shared.holds[trade.id] ?? null })),
    list: list.map((w) => ({ ...w, ...shared.watch[w.id] })),
    lastScan: shared.meta.at,
  };
}

/**
 * Live price and 24h change of the held and watched pairs (v0.8.9: a viewer's side panel, instead of waiting for the
 * scanner and sync). One pairs call per chain; a chain that fails is left out, so the shared price stays.
 */
export async function livePrices(): Promise<Record<string, LivePrice>> {
  const byChain = new Map<string, Set<string>>();
  for (const r of [...(await openTrades()), ...(await getList())]) byChain.set(r.chain, (byChain.get(r.chain) ?? new Set<string>()).add(r.pair));
  const out: Record<string, LivePrice> = {};
  await Promise.all([...byChain].map(async ([chain, addrs]) => {
    try {
      for (const p of await fetchPairsNow(chain, [...addrs])) {
        const price = Number(p.priceUsd);
        if (price > 0 && Number.isFinite(price)) out[liveKey(chain, p.pairAddress)] = { price, ch24: p.priceChange?.h24 ?? null };
      }
    } catch {
      /* logged by the API layer */
    }
  }));
  return out;
}

const holdScan = (s: HoldState | null): StoredScan | null =>
  s && !s.unreadable && s.price > 0
    ? { price: s.price, sig: null, buyBelow: null, deep: false, thin: false, safe: null, safeNote: '', pending: s.pending, warn: s.warn && s.warn.closeT * 1000 > Date.now() ? s.warn : null }
    : null;
const watchScan = (w: WatchItem): StoredScan => ({
  price: w.last, sig: w.sig, buyBelow: w.buyBelow, deep: w.deep, thin: w.thin === true, safe: w.safe, safeNote: w.safeNote, pending: null, warn: null,
});

/** What is stored about a pair, or null. Reads chrome.storage only — never the network. */
export async function storedCard(ref: PairRef): Promise<StoredCard | null> {
  const [view, old, settings, closed] = await Promise.all([popupState(), seen(ref), loadSettings(), closedTrades()]);
  const hold = view.holdings.find((x) => samePair(x.trade, ref.chain, ref.pair)) ?? null;
  const w = view.list.find((x) => samePair(x, ref.chain, ref.pair)) ?? null;
  if (!hold && !w && !old) return null;
  const trade = hold?.trade ?? null;
  const now = {
    trade, watchId: w?.id ?? null, closedHere: closed.filter((c) => samePair(c, ref.chain, ref.pair)), watchFull: !w && view.list.length >= MAX_WL,
    stopFrac: settings.stopPct / 100, displayUnit: settings.displayUnit, stored: true,
  };
  const scan = trade ? holdScan(hold!.state) : w?.checked ? watchScan(w) : null;
  const scanAt = trade ? hold!.state?.at ?? null : w?.checked ?? null;
  if (old && (!old.r.waiting || (!trade && !scan)) && (!scan || old.at >= (scanAt ?? 0))) {
    // the exit rules' result holds only for the trade it was computed for
    const same = JSON.stringify(old.r.trade) === JSON.stringify(trade);
    return { at: old.at, full: { ...old.r, ...now, exit: same ? old.r.exit : null } };
  }
  const [base, quote] = (trade?.symbol ?? w?.name ?? '?').split('/');
  const price = scan?.price ?? null;
  const supply = trade?.supply ?? w?.supply ?? null;
  const pair = {
    chainId: ref.chain, dexId: '', pairAddress: trade?.pair ?? w!.pair, baseToken: { address: trade?.token ?? w?.token ?? '', name: base, symbol: base },
    ...(quote ? { quoteToken: { address: '', name: quote, symbol: quote } } : {}),
    ...(price ? { priceUsd: String(price), ...(supply ? { marketCap: price * supply } : {}) } : {}),
    ...(w?.created ? { pairCreatedAt: w.created } : {}),
  };
  // a filter read since then (a hidden tab's preload) is newer than the scan's
  const fresh = old && old.at > (w?.safeAt ?? 0) ? old.r : null;
  return {
    at: scan ? scanAt : null,
    full: {
      ctx: fresh?.ctx ?? { pair, totalLiq: 0, poolCount: 0, others: 0 }, ageH: fresh?.ageH ?? poolAgeHours(w?.created ?? undefined), safety: fresh?.safety ?? [],
      asOf: {}, tfKey: STRATEGY_TF, chart: null, verdict: { cls: 'wait', title: '', sub: '' }, candleSource: null, chartScale: null, missing: [], exit: null,
      waiting: true, ...(fresh ? {} : { checking: true }), ...(scan ? { scan } : {}), ...now,
    },
  };
}

/**
 * The chart cannot be read (v0.8.7): a held / watched coin shows what is known last — the last analysis of this browser or
 * the last scan, the newer one — with its time. The pair, the filters and the trade stay those of the new answer.
 */
export async function withLastKnown(r: FullResult): Promise<FullResult> {
  if (!r.issue || (!r.trade && !r.watchId)) return r;
  const { chainId: chain, pairAddress: pair } = r.ctx.pair;
  const [view, old] = await Promise.all([popupState(), seen({ chain, pair })]);
  const hold = r.trade ? view.holdings.find((x) => x.trade.id === r.trade!.id)?.state ?? null : null;
  const w = r.trade ? undefined : view.list.find((x) => x.id === r.watchId);
  const scan = r.trade ? holdScan(hold) : w && (w.sig === 'entry' || w.sig === 'wait') ? watchScan(w) : null;
  const scanAt = (r.trade ? hold?.at : w?.checked) ?? 0;
  if (old?.r.chart && (!scan || old.at >= scanAt)) {
    const same = JSON.stringify(old.r.trade) === JSON.stringify(r.trade); // a press since then: the old rule result is void
    return { ...r, chart: old.r.chart, exit: same ? old.r.exit : null, candleSource: old.r.candleSource, asOf: { ...r.asOf, candles: old.r.asOf.candles }, stored: true, from: old.at };
  }
  return scan ? { ...r, scan, stored: true, from: scanAt || null } : r;
}

// ---------- hidden tabs ----------

/** hidden tabs start at most this often */
export const PRELOAD_GAP_MS = 1_000;
let turn: Promise<unknown> = Promise.resolve();
/** The Dexscreener part of a hidden tab's pair, once, behind everything else; GeckoTerminal is never asked. */
export async function preload(ref: PairRef): Promise<void> {
  if (await seen(ref)) return;
  const mine = turn;
  turn = mine.then(() => new Promise((r) => setTimeout(r, PRELOAD_GAP_MS)));
  await mine;
  const { candles: _c, ...r } = await runFull({ type: 'pair', chain: ref.chain, addr: ref.pair }, await loadSettings(), 'low', undefined, null, 'safety');
  await remember(r);
}
