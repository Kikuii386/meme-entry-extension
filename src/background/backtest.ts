// Backtest of one pair (v0.4.5): ~30 days of 15m bars read from the Dexscreener chart in the open tab
// (fast, no GeckoTerminal quota), or — when the chart can't give them — up to 3 pages of GeckoTerminal.
// The card, the Watching scan and the alerts keep their own 1000-bar fetchCandles, unchanged.
import { runBacktest } from '../core/backtest';
import { poolAgeHours, TFS } from '../core/chains';
import { candlesFromChart, parseChartPayload } from '../core/chartData';
import { parsePairPath } from '../core/parse';
import { STRATEGY_TF } from '../core/settings';
import { MIN_BARS } from '../core/strategy';
import type { Candle, DexPair, TfKey } from '../core/types';
import type { BtProgress, PairRef } from '../shared/messages';
import type { SavedBacktest } from '../shared/backtestView';
import type { HistoryMiss, HistoryRequest, HistoryResult } from '../shared/pageProtocol';
import { fetchCandleHistory, loadPoolContext } from './api';
import { KEYS, loadSettings, safeSet } from './storage';

/** how long the content script gets to answer (its page read is ≤ 8 s + restoring the view) */
export const HISTORY_TIMEOUT_MS = 10_000;
/** the chart's bars are used only when they cover at least this many days */
export const MIN_CHART_DAYS = 20;
export const GT_PAGES = 3;
export const YOUNG_POOL = 'Pool is younger than 3 days, nothing to test yet';

const sameRef = (a: PairRef | null, b: PairRef) => !!a && a.chain === b.chain && a.pair.toLowerCase() === b.pair.toLowerCase();

/** the Dexscreener tab showing this pair: the asking tab first, then the active one, then the most recently used */
export async function pairTab(ref: PairRef, preferTabId?: number): Promise<number | null> {
  let tabs: chrome.tabs.Tab[] = [];
  try {
    tabs = await chrome.tabs.query({ url: 'https://dexscreener.com/*' });
  } catch {
    return null;
  }
  const mine = tabs.filter((t) => {
    if (t.id == null || !t.url) return false;
    try {
      return sameRef(parsePairPath(new URL(t.url).pathname), ref);
    } catch {
      return false;
    }
  });
  mine.sort((a, b) => Number(b.id === preferTabId) - Number(a.id === preferTabId)
    || Number(!!b.active) - Number(!!a.active)
    || (b.lastAccessed ?? 0) - (a.lastAccessed ?? 0));
  return mine[0]?.id ?? null;
}

/** ask the tab's content script for the chart's history; any failure or a late answer → a miss */
export async function askChartHistory(tabId: number, ref: PairRef, timeoutMs = HISTORY_TIMEOUT_MS): Promise<HistoryResult> {
  const req: HistoryRequest = { type: 'chart:history', chain: ref.chain, pair: ref.pair };
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<HistoryResult>((resolve) => {
    timer = setTimeout(() => resolve({ ok: false, reason: 'no-chart' }), timeoutMs);
  });
  const asked = Promise.resolve(chrome.tabs.sendMessage(tabId, req)).then(
    (r) => (r && typeof r === 'object' && 'ok' in r ? (r as HistoryResult) : ({ ok: false, reason: 'no-chart' } as const)),
    () => ({ ok: false, reason: 'no-chart' }) as const,
  );
  try {
    return await Promise.race([asked, late]);
  } finally {
    clearTimeout(timer);
  }
}

export type ChartMiss = HistoryMiss | 'unit' | 'short';

/**
 * The chart's bars as USD 15m candles — the same checks as the card's bars (validated payload, unit worked
 * out against the API price, 15m only) — or why they can't be used. Bars stamped in the future are dropped;
 * the forming last bar is left for runBacktest, which only ever uses closed bars.
 */
export function chartCandles(h: HistoryResult, pair: DexPair, nowSec = Date.now() / 1000): { candles: Candle[] } | { miss: ChartMiss } {
  if (!h.ok) return { miss: h.reason };
  let cs: Candle[];
  try {
    const p = parseChartPayload({ resolution: h.resolution, bars: h.bars, at: h.at, description: h.description });
    const r = candlesFromChart(p, pair, STRATEGY_TF);
    if (!('candles' in r)) return { miss: /bars$/.test(r.error) ? 'short' : /TF/.test(r.error) ? 'interval' : /empty/.test(r.error) ? 'empty' : 'unit' };
    cs = r.candles.filter((c) => c.t <= nowSec);
  } catch {
    return { miss: 'empty' };
  }
  if (cs.length < MIN_BARS || (cs[cs.length - 1].t - cs[0].t) / 86400 < MIN_CHART_DAYS) return { miss: 'short' };
  return { candles: cs };
}

/** progress for the side panel (best effort: nobody may be listening) */
function progress(p: BtProgress): void {
  try {
    void Promise.resolve(chrome.runtime.sendMessage(p)).catch(() => undefined);
  } catch {
    /* no listener */
  }
}

/** `save: false` = don't replace the backtest the side panel shows; `tabId` = the tab that asked (the card) */
export async function backtestPair(ref: PairRef, save = true, tabId?: number): Promise<SavedBacktest> {
  const settings = await loadSettings();
  const ctx = await loadPoolContext({ type: 'pair', chain: ref.chain, addr: ref.pair }, 'high');
  if (poolAgeHours(ctx.pair.pairCreatedAt) < 72) throw new Error(YOUNG_POOL);
  const tfKey: TfKey = STRATEGY_TF;
  const at = { type: 'bt:progress', chain: ref.chain, pair: ref.pair } as const;

  progress({ ...at, step: 'chart' });
  const tab = await pairTab(ref, tabId);
  const fromChart = tab != null ? chartCandles(await askChartHistory(tab, ref), ctx.pair) : { miss: 'no-chart' as const };
  let cs: Candle[];
  let source: SavedBacktest['source'];
  let chartMiss: ChartMiss | undefined;
  if ('candles' in fromChart) {
    cs = fromChart.candles;
    source = 'chart';
  } else {
    chartMiss = fromChart.miss;
    const created = ctx.pair.pairCreatedAt ? Math.floor(ctx.pair.pairCreatedAt / 1000) : null;
    const r = await fetchCandleHistory(ctx.pair.chainId, ctx.pair.pairAddress, tfKey, GT_PAGES, 'high', {
      createdAtSec: created,
      onPage: (page, pages) => progress({ ...at, step: 'candles', page, pages, miss: chartMiss }),
    });
    cs = r.value;
    source = 'geckoterminal';
  }
  if (cs.length < MIN_BARS) throw new Error(`มีแท่งเทียนแค่ ${cs.length} แท่ง — ต้องมีราคาย้อนหลัง 3 วัน (≥ ${MIN_BARS} แท่ง 15m)`);
  progress({ ...at, step: 'run', miss: chartMiss });
  const report = runBacktest(cs, {
    tfSec: TFS[tfKey].sec,
    costPerLegFrac: settings.costPerLegPct / 100,
    latencyBars: settings.latencyBars,
    stopFrac: settings.stopPct / 100,
    source,
  });
  const saved: SavedBacktest = {
    at: Date.now(),
    symbol: ctx.pair.baseToken.symbol,
    chain: ctx.pair.chainId,
    pair: ctx.pair.pairAddress,
    tfKey,
    latencyBars: settings.latencyBars,
    report,
    source,
    ...(chartMiss ? { chartMiss } : {}),
  };
  // the result is still returned when storage is full; only the side panel copy is lost
  if (save) await safeSet({ [KEYS.backtest]: saved }).catch(() => undefined);
  return saved;
}
