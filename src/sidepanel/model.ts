// What the side panel shows (side-panel spec §5), as plain data — pure, tested string by string.
// The numbers come from the same helpers as the card and the alerts (tradeResult, fmtValue, stopPrice).
import { avgSaleVsEntry, EX5_MIN_TRADES, MIN_TRADES, type BacktestReport } from '../core/backtest';
import { capitalBack, EXIT, salesOf, stopPrice, WARN_WORD } from '../core/exits';
import { fmtSignedPct, fmtValue, type DisplayUnit } from '../core/format';
import { bkkClock, NEAR_BUY, THIN_TEXT, TOO_DEEP_TEXT } from '../core/strategy';
import type { WatchItem } from '../shared/watch';
import { capitalText, chainName, pairLink } from '../shared/alertText';
import { liveKey, type HoldState, type LivePrice, type PopupState } from '../shared/messages';
import { SHARE_STALE_MS, type ShareView } from '../shared/share';
import type { BackupView } from '../background/backup';
import { tradeResult } from '../shared/trades';

export type Tone = 'moss' | 'clay' | 'ochre' | 'muted' | null;
export interface Txt {
  text: string;
  tone: Tone;
}

const SHORT: Record<string, string> = { Ethereum: 'ETH', Arbitrum: 'ARB', Avalanche: 'AVAX', Polygon: 'POL', Robinhood: 'Robin' };

/** "Solana", "Base", "BSC"… — the chain's name, capitalised when we have no name for it */
export function chainFull(id: string): string {
  const n = chainName(id);
  return n === id ? id.slice(0, 1).toUpperCase() + id.slice(1) : n;
}
/** Holding cards: Ethereum→ETH, Arbitrum→ARB, Avalanche→AVAX, Polygon→POL, Robinhood→Robin, others as is */
export const chainShortName = (id: string) => SHORT[chainFull(id)] ?? chainFull(id);

const signTone = (x: number): Tone => (x > 0 ? 'moss' : x < 0 ? 'clay' : null);

/** the rule that is due on a held trade — label only, never a button */
export const ACTION: Record<NonNullable<HoldState['pending']>, Txt> = {
  sell1: { text: 'Sell 10%', tone: 'moss' },
  sellAll: { text: 'Sell All', tone: 'clay' },
  stop: { text: 'Stop Hit', tone: 'clay' },
};

export interface HoldCard {
  key: string;
  pair: string;
  chain: string;
  action: Txt | null;
  /** result if closed now, signed */
  pl: Txt;
  /** sign of the open P/L (for the "n up / n down" count); 0 when unknown */
  sign: -1 | 0 | 1;
  entry: string;
  stop: string;
  sold: number;
  /** parts for sale: 10 while the capital is short, 9 once it is back (v0.6.0) */
  of: number;
  url: string;
  /** "Stop reached, closes 18:30" while the forming bar is past a rule and none is due yet (v0.4.6) */
  warn: string | null;
  /** "Capital back 64%" once at least one part is sold (v0.5.0) */
  capital: string | null;
  /** the scan is too old: "Not checked since 13:02" (v0.8.3), in red */
  old: string | null;
}

/** "Capital back 64%" from the Sold press prices (0 decimals); null before any sale */
export function capitalLine(t: { entry: number; sold: readonly { t: number; px: number }[] }): string | null {
  if (!t.sold.length) return null;
  return capitalText(capitalBack(t.entry, t.sold.slice(0, EXIT.parts).map((s) => s.px)));
}

/** the warning line of a held trade: only until its bar closes, and only when no rule is due already */
export function warnLine(s: HoldState | null, nowMs = Date.now()): string | null {
  if (s?.unreadable) return "Can't read this pool";
  const w = s?.warn;
  if (!w || s?.pending || !(w.closeT * 1000 > nowMs) || !WARN_WORD[w.kind]) return null;
  return `${WARN_WORD[w.kind]}, closes ${bkkClock(w.closeT)}`;
}

/** "Sold n/of": of = 10 while the capital is short, 9 once it is back (v0.6.0) */
const soldOf = (t: { entry: number; sold: readonly { px: number }[] }) => {
  const s = salesOf(t.entry, t.sold.map((x) => x.px));
  return { sold: s.n, of: s.of };
};

/** Holding: one card per held trade, in the order of the trades */
/** `cost` = the "Trading cost per buy or sell" setting / 100 (v0.5.1, same as the backtest) */
export function holdingCards(h: PopupState['holdings'], unit: DisplayUnit, stopFrac: number, cost: number, nowMs = Date.now(), lastScan: number | null = null): { cards: HoldCard[]; up: number; down: number } {
  const cards = h.map(({ trade: t, state }): HoldCard => {
    const res = state?.price ? tradeResult(t.entry, t.sold, state.price, cost) : null;
    const v = (px: number) => fmtValue(px, t.supply, unit);
    return {
      key: t.id,
      pair: t.symbol,
      chain: chainShortName(t.chain),
      action: state?.pending ? ACTION[state.pending] : null,
      pl: res == null ? { text: '–', tone: 'muted' } : { text: fmtSignedPct(res), tone: signTone(res) },
      sign: res == null || res === 0 ? 0 : res > 0 ? 1 : -1,
      entry: v(t.entry),
      stop: v(stopPrice(t.entry, stopFrac)),
      ...soldOf(t),
      url: pairLink(t.chain, t.pair),
      warn: warnLine(state, nowMs),
      capital: capitalLine(t),
      old: scanIsOld(lastScan, nowMs) ? `Not checked since ${clock(lastScan!)}` : null,
    };
  });
  return { cards, up: cards.filter((c) => c.sign > 0).length, down: cards.filter((c) => c.sign < 0).length };
}

/**
 * A viewer's live prices over the shared result (v0.8.9): price and % only. The due rule, the heads-up, the watched
 * coin's signal and "Last scan" stay the scanner's; no price read → the shared one.
 */
export function withLive(s: PopupState, live: Record<string, LivePrice>): PopupState {
  if (s.share?.role !== 'viewer') return s;
  return {
    ...s,
    holdings: s.holdings.map((h) => {
      const l = live[liveKey(h.trade.chain, h.trade.pair)];
      return l ? { trade: h.trade, state: { ...(h.state ?? { pending: null, at: Date.now() }), price: l.price } } : h;
    }),
    list: s.list.map((w) => {
      const l = live[liveKey(w.chain, w.pair)];
      return l ? { ...w, last: l.price, ch24: l.ch24 ?? w.ch24 } : w;
    }),
  };
}

// ---------- Watching ----------

export interface WRow {
  /** watchlist id (Unwatch) */
  id: string;
  pair: string;
  chain: string;
  /** right column: top line and the small line under it */
  top: Txt;
  sub: string;
  url: string;
}
export interface WGroups {
  ready: WRow[];
  waiting: WRow[];
  no: WRow[];
}

/** the move still needed to reach Buy below: −27.6% = must fall 27.6% more, 0 or + = already at or below it (v0.7.2, as v0.6.0) */
const toBuy = (w: WatchItem) => (w.buyBelow && w.last ? w.buyBelow / w.last - 1 : null);
const isNoTrade = (w: WatchItem) => w.safe === 'fail' || w.sig === 'no-trade';
/** the first short reason (Pool < 4d, Liq < $5K…); notes saved before v0.4 hold Thai labels → "No trade" */
export function noTradeReason(w: WatchItem): string {
  const first = w.safe === 'fail' ? w.safeNote.split(', ')[0]?.trim() : '';
  return first && !/[\u0E00-\u0E7F]/.test(first) ? first : 'No trade';
}
const mcShown = (w: WatchItem, unit: DisplayUnit) => unit === 'mcap' && w.supply != null && w.supply > 0 && !!w.last;

/**
 * Watching groups (owner, 28 / 30 Nov; v0.7.0 3 Dec; v0.7.2):
 *  - Ready to buy: Entry coins ("Entry, check safety" / "Entry, check candles" in ochre after the plain ones, v0.7.3), then Waiting coins that must fall at most 5% to Buy below (toBuy ≥ −NEAR_BUY; at or
 *    below it included), never thin or too deep — closest to Buy below first. A live entry warning shows "Reached, closes 12:15".
 *  - Waiting: the coins that must fall more than 5% (toBuy < −5%), closest first, then the coins that fell more than
 *    50% in 3 days ("3d drop > 50%"), incomplete data / not checked yet, and thin pools last.
 *  - No trade with its reason.
 */
export function watchGroups(list: WatchItem[], unit: DisplayUnit, nowMs = Date.now()): WGroups {
  const row = (w: WatchItem, top: Txt, sub: string): WRow => ({ id: w.id, pair: w.name, chain: chainFull(w.chain), top, sub, url: pairLink(w.chain, w.pair) });
  const live = list.filter((w) => !isNoTrade(w));
  // plain Entry first, then the ones to look at first (safety still unknown, candle problems — v0.7.3)
  const entry = live.filter((w) => w.sig === 'entry').sort((a, b) => +!!a.entryCheck - +!!b.entryCheck);
  const wait = live.filter((w) => w.sig === 'wait' && !w.deep && !w.thin && toBuy(w) != null).sort((a, b) => Math.abs(toBuy(a)!) - Math.abs(toBuy(b)!));
  const near = wait.filter((w) => toBuy(w)! >= -NEAR_BUY - 1e-12);
  const far = wait.filter((w) => !near.includes(w));
  // thin pools (v0.4.6) go to the very end of Waiting
  const thin = live.filter((w) => !entry.includes(w) && !wait.includes(w) && w.sig === 'wait' && w.thin);
  const rest = live.filter((w) => !entry.includes(w) && !wait.includes(w) && !thin.includes(w));
  const buyBelow = (w: WatchItem) => `Buy below ${fmtValue(w.buyBelow, w.supply, unit)}`;
  const entryTop = (w: WatchItem): Txt =>
    w.entryCheck ? { text: w.entryCheck === 'safety' ? 'Entry, check safety' : 'Entry, check candles', tone: 'ochre' } : { text: 'Entry', tone: 'moss' };
  const nearTop = (w: WatchItem): Txt => {
    const e = w.entryWarn;
    return e && e.closeT * 1000 > nowMs ? { text: `Reached, closes ${bkkClock(e.closeT)}`, tone: 'ochre' } : { text: fmtSignedPct(toBuy(w)), tone: 'ochre' };
  };
  return {
    ready: [
      ...entry.map((w) => row(w, entryTop(w), w.last ? `${mcShown(w, unit) ? 'MC ' : ''}${fmtValue(w.last, w.supply, unit)}` : '–')),
      ...near.map((w) => row(w, nearTop(w), buyBelow(w))),
    ],
    waiting: [
      ...far.map((w) => row(w, { text: fmtSignedPct(toBuy(w)), tone: null }, buyBelow(w))),
      ...rest.map((w) => row(w, { text: w.sig === 'wait' && w.deep ? TOO_DEEP_TEXT : w.checked ? 'Incomplete data' : 'Checking', tone: 'muted' }, '')),
      ...thin.map((w) => row(w, { text: THIN_TEXT, tone: 'muted' }, '')),
    ],
    no: list.filter(isNoTrade).map((w) => row(w, { text: noTradeReason(w), tone: 'clay' }, '')),
  };
}

// ---------- Backtest ----------

export interface BtRow {
  label: string;
  value: string;
  tone: Tone;
}

const pct = (x: number | null | undefined): Txt =>
  x == null || !Number.isFinite(x) ? { text: '–', tone: null } : { text: fmtSignedPct(x / 100), tone: signTone(x) };

/**
 * The summary rows; with no trades only the count means anything. "Average without best 5" only from 20 trades
 * (with 10 it drops half of them and always looks bad — owner, 1 Dec).
 */
export function backtestRows(r: BacktestReport): BtRow[] {
  const s = r.results[0].stats;
  const n = s.trades;
  const row = (label: string, t: Txt): BtRow => ({ label, value: t.text, tone: t.tone });
  const sale = avgSaleVsEntry(r.results[0].trades);
  return [
    row('Trades', { text: String(n), tone: null }),
    row('Winning trades', n ? { text: `${Math.round(s.winRate * 100)}%`, tone: null } : { text: '–', tone: null }),
    row('Average per trade', n ? pct(s.avgPct) : pct(null)),
    row('Average sale vs entry', pct(sale == null ? null : sale * 100)),
    row('Median trade', n ? pct(s.medianPct) : pct(null)),
    ...(n >= EX5_MIN_TRADES ? [row('Average without best 5', pct(s.avgEx5Pct))] : []),
    row('Once a day, no condition', pct(r.random?.meanAvgPct)),
  ];
}

/** "14 trades. Needs 30 before it means much." — null from 30 trades on */
export function fewTradesNote(r: BacktestReport): string | null {
  const n = r.results[0].stats.trades;
  return n < MIN_TRADES ? `${n} trade${n === 1 ? '' : 's'}. Needs ${MIN_TRADES} before it means much.` : null;
}

/** "Thin trading: 31% of bars had no trades" — when the thin-pool rule kept any bar from a signal (v0.4.6) */
export function thinNote(r: BacktestReport): string | null {
  const t = r.thin;
  return t && t.thinBars > 0 ? `Thin trading: ${Math.round(t.noTradePct)}% of bars had no trades` : null;
}

/** the stop the run used, in whole % (from the trades; the setting when there were none) */
export function runStopPct(r: BacktestReport, fallback: number): number {
  const t = r.results[0].trades.find((x) => x.entryPx > 0 && x.sl > 0);
  return t ? Math.round((1 - t.sl / t.entryPx) * 100) : fallback;
}

export interface EndBar {
  key: 'sellAll' | 'sold10' | 'sold9' | 'stop' | 'eod';
  label: string;
  /** whole % of trades */
  pct: number;
  tone: Tone;
}

/**
 * How trades ended: the final exit of each trade (its last leg before the moonbag) as % of trades —
 * Sold at floor (sellAll) · Sold 10/10 (all ten sold by sales, the capital never back) · Sold 9/9 (nine sales with
 * the capital back, the last 10% kept) · Stop (stop and gap) · Still open (eod).
 */
export function exitBreakdown(r: BacktestReport, stopPct: number): EndBar[] {
  const trades = r.results[0].trades;
  const count = { sellAll: 0, sold10: 0, sold9: 0, stop: 0, eod: 0 };
  for (const t of trades) {
    const last = [...t.exits].reverse().find((x) => x.reason !== 'moonbag');
    if (!last) continue;
    if (last.reason === 'sellAll') count.sellAll++;
    else if (last.reason === 'sell') count[t.exits.filter((x) => x.reason === 'sell').length >= EXIT.parts ? 'sold10' : 'sold9']++;
    else if (last.reason === 'stop' || last.reason === 'gap') count.stop++;
    else if (last.reason === 'eod') count.eod++;
  }
  const p = (k: keyof typeof count) => (trades.length ? Math.round((count[k] / trades.length) * 100) : 0);
  return [
    { key: 'sellAll', label: 'Sold at floor', pct: p('sellAll'), tone: 'clay' },
    { key: 'sold10', label: `Sold ${EXIT.parts}/${EXIT.parts}`, pct: p('sold10'), tone: 'moss' },
    { key: 'sold9', label: `Sold ${EXIT.maxSells}/${EXIT.maxSells}`, pct: p('sold9'), tone: 'moss' },
    { key: 'stop', label: `Stop −${stopPct}%`, pct: p('stop'), tone: 'clay' },
    { key: 'eod', label: 'Still open', pct: p('eod'), tone: 'muted' },
  ];
}

/** "10 days of 15m candles" */
export const candleDays = (r: BacktestReport) => `${Math.max(1, Math.round((r.bars * r.tfSec) / 86400))} days of 15m candles`;

/** "30 days of 15m candles, from the chart" / "…, from GeckoTerminal" (older saves had no source: GeckoTerminal) */
export const candleSource = (b: { report: BacktestReport; source?: 'chart' | 'geckoterminal' }) =>
  `${candleDays(b.report)}, from ${b.source === 'chart' ? 'the chart' : 'GeckoTerminal'}`;

/** the Backtest button while a run is going (v0.4.5) */
export function runLabel(p: { step: 'chart' | 'candles' | 'run'; page?: number; pages?: number } | null): string {
  if (p?.step === 'candles') return `Loading candles ${p.page ?? 1} of ${p.pages ?? 3}`;
  if (p?.step === 'run') return 'Running backtest';
  return 'Reading the chart';
}

export const SET_15M_NOTE = 'Set the chart to 15m for a faster test';

/** the note under the results: the "Trading cost per buy or sell" setting the run used, and the survivorship caveat */
export const costNote = (r: BacktestReport) =>
  `Costs ${+r.legCostPct.toFixed(2)}% per buy or sell. Coins that died are not in the data, so results look better than real trading.`;

export const clock = (ms: number) => new Date(ms).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });

/**
 * Settings → Backup status: "Last backup 14:20" (an earlier day: "Last backup 28 Nov 14:20") or "Not backed
 * up yet", muted; ochre when older than 7 days or the data changed since; the error in clay when the last
 * attempt failed.
 */
export function backupLine(v: BackupView | null, now = Date.now()): { text: string; tone: 'muted' | 'ochre' | 'clay' } {
  if (!v) return { text: '', tone: 'muted' };
  const s = v.status;
  if (s.lastError && s.lastErrorAt && (!s.lastOkAt || s.lastErrorAt > s.lastOkAt)) return { text: s.lastError, tone: 'clay' };
  // automatic backups held back by the guard (v0.7.1): "Press Restore or Back up now first", "Backup paused: …"
  if (v.paused) return { text: v.paused, tone: 'ochre' };
  if (!s.lastOkAt) return { text: 'Not backed up yet', tone: 'muted' };
  const d = new Date(s.lastOkAt);
  const sameDay = d.toDateString() === new Date(now).toDateString();
  const when = sameDay ? clock(s.lastOkAt) : `${d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })} ${clock(s.lastOkAt)}`;
  return { text: `Last backup ${when}`, tone: v.stale || v.changed ? 'ochre' : 'muted' };
}

/** "Last scan 14:15" (local time of this computer) */
export const lastScanText = (t: number | null) => (t ? `Last scan ${clock(t)}` : 'Not scanned yet');
/** the result shown is too old to trust (v0.8.3) */
export const scanIsOld = (t: number | null | undefined, nowMs = Date.now()) => !!t && nowMs - t > SHARE_STALE_MS;
/** "2 sell alerts not sent. Telegram not reachable" (v0.8.8) */
export const unsentNotice = (u: { n: number; reason: string } | null | undefined): string => (u?.n ? `${u.n} sell alert${u.n > 1 ? 's' : ''} not sent. ${u.reason}` : '');
/** a viewer may put the data back itself after this long (v0.8.9: the scanner does it within a minute) */
export const PUT_BACK_AFTER_MS = 5 * 60_000;
export const WIPED_TEXT = 'Synced data was deleted. Restoring';
export const canPutBack = (s: PopupState | null, nowMs = Date.now()) => !!s?.wiped && s.share?.role === 'viewer' && nowMs - s.wiped.at >= PUT_BACK_AFTER_MS;

/** the line under the tabs: nobody scans, or two computers do */
export function scanNotice(s: ShareView | undefined): string {
  if (s?.none) return 'No computer is scanning. Turn on Send from this computer';
  if (s?.clash) return 'Two computers are scanning. Turn off Send from this computer on one';
  return s?.oldScanner ? `The scanner runs an older version (${s.oldScanner}). Update that computer` : '';
}
