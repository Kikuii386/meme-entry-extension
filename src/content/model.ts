// Analysis result → what the chart overlay shows (pure; tested string by string — skill §3).
// The verdict itself is decided in the background; this only maps it to the four table states.
import type { FullResult } from '../background/analyze';
import type { TradeOutcome } from '../background/trades';
import { ageShort, fmtSignedPct, fmtSignedPct0, fmtValue, supplyOf } from '../core/format';
import { DEX_SILENT, type ChartIssue } from '../core/chartData';
import type { OverlaySettings } from '../core/settings';
import { EXIT, floorPrice, salesOf, stopPrice, WARN_WORD, type PendingKind } from '../core/exits';
import { bkkClock, THIN_TEXT, TOO_DEEP_TEXT, type DropCheck } from '../core/strategy';
import type { CheckItem } from '../core/types';
import { summaryRows, type SavedBacktest } from '../shared/backtestView';
import type { ClosedTrade, UserTrade } from '../shared/trades';
import { barAt } from './arrows';
import type { ShapeSpec } from '../shared/pageProtocol';
import { TOKENS } from './tokens';

export type Tone = 'up' | 'down' | 'wait' | 'muted';
export type State = 'entry' | 'wait' | 'holding' | 'no-trade' | 'incomplete';

/** buttons on the card (v0.3 spec §5) — text only, `--muted` → `--text` on hover */
export type Action = 'watch' | 'unwatch' | 'entered' | 'sold' | 'closed' | 'closeDrop' | 'edit' | 'editSold' | 'undo' | 'backtest' | 'switch15' | 'retry';
export const ACTION_LABEL: Record<Action, string> = {
  watch: 'Watch', unwatch: 'Unwatch', entered: 'Entered', sold: 'Sold 10%', closed: 'Closed', closeDrop: 'Close and remove', edit: 'Edit entry', editSold: 'Edit', undo: 'Undo', backtest: 'Backtest', switch15: 'Switch to 15m', retry: 'Retry',
};

export interface Row {
  label: string;
  value: string;
  /** third column (a signed %), optional */
  extra?: string;
  labelTone?: Tone;
  valueTone?: Tone;
  extraTone?: Tone;
  /** section heading inside the expanded view */
  head?: boolean;
  /** a sale of the trade (its press time): `Edit` after the label corrects its price (v0.8.5) */
  soldT?: number;
  /** a button after the label (v0.8.7: "Chart is on D  Switch to 15m") */
  act?: Action;
}

export interface TableModel {
  state: State;
  rows: Row[];
  /** fallback badge: one line, segments separated by spaces */
  badge: { text: string; tone?: Tone }[];
  /** nothing known yet */
  loading?: true;
  /** the one shortcut button on the bottom row of the card (not counted in the row limit) */
  shortcut: Action | null;
}

export const VERDICT: Record<State, { word: string; tone?: Tone }> = {
  entry: { word: 'Entry', tone: 'up' },
  wait: { word: 'Wait', tone: 'wait' },
  holding: { word: 'Holding' },
  'no-trade': { word: 'No trade', tone: 'down' },
  incomplete: { word: 'Incomplete data', tone: 'wait' },
};

/** the first row of a held trade when a rule applies (v0.3 spec §5) */
export const PENDING: Record<PendingKind, { word: string; tone: Tone }> = {
  sell1: { word: 'Sell 10%', tone: 'up' },
  sellAll: { word: 'Sell All', tone: 'down' },
  stop: { word: 'Stop Hit', tone: 'down' },
};

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
/** signed % that fits the fixed % column: one decimal below ±100%, none above (+118%) */
export const fitPct = (frac: number) => fmtSignedPct(frac, Math.abs(frac) >= 1 ? 0 : 1);

/** the filters are not read yet (v0.8.6) */
const SAFETY_CHECKING: Row = { label: 'Safety', value: 'checking', valueTone: 'wait' };
/** the safety row of a card; filters still on their way → "checking" */
const safetyOf = (r: Pick<FullResult, 'safety' | 'checking' | 'issue'>): Row =>
  (!r.checking ? safetyRow(r.safety) : r.issue?.kind === 'dex' ? { ...SAFETY_CHECKING, value: 'Unknown' } : SAFETY_CHECKING);
/** why the chart / Dexscreener gave nothing, with the button that helps (v0.8.7) */
const issueRow = (i: ChartIssue): Row => ({ label: i.text, value: '', labelTone: 'wait', ...(i.act ? { act: i.act } : {}) });

function safetyRow(items: CheckItem[]): Row {
  const fails = items.filter((x) => x.status === 'fail').length;
  const unknown = items.filter((x) => x.status === 'unknown').length;
  if (fails) return { label: 'Safety', value: `${plural(fails, 'check')} failed`, valueTone: 'down' };
  if (unknown) return { label: 'Safety', value: `${unknown} unknown`, valueTone: 'wait' };
  return { label: 'Safety', value: 'Passed', valueTone: 'up' };
}

/** what data is missing, as source names ("Quote", "Pool age", "Candles"…), in check order, no repeats */
export function missingSources(r: Pick<FullResult, 'safety' | 'chart'>): string[] {
  const out: string[] = [];
  const add = (s: string) => {
    if (!out.includes(s)) out.push(s);
  };
  for (const c of r.safety) if (c.status === 'unknown') add(c.ui?.source ?? c.label);
  if (candlesMissing(r) || r.chart?.dataWarnings?.length) add('Candles');
  return out;
}

function candlesMissing(r: Pick<FullResult, 'chart'>): boolean {
  return !r.chart || !!r.chart.insufficient || !r.chart.drop;
}

const sourcesText = (s: string[]) => (s.length > 1 ? `${s[0]} +${s.length - 1}` : s[0] ?? 'Data');

function verdictRow(state: State, value: string): Row {
  const v = VERDICT[state];
  return { label: v.word, value, labelTone: v.tone };
}

function staleText(min: number): string {
  return min < 120 ? `No trades ${min}m` : `No trades ${Math.round(min / 60)}h`;
}

/** "Stop  0.000366  −50%" */
/**
 * Values are kept as USD prices and shown in the chosen unit: market cap by default (price × supply,
 * supply = market cap ÷ price from Dexscreener; the trade's own supply once entered), the price
 * when the supply is unknown or the setting says so.
 */
export function valueFmt(r: Pick<FullResult, 'ctx' | 'trade' | 'displayUnit'>): { fmt: (price: number) => string; mc: boolean } {
  const supply = r.trade?.supply ?? supplyOf(r.ctx?.pair);
  const unit = r.displayUnit ?? 'mcap';
  return { fmt: (p) => fmtValue(p, supply, unit), mc: unit === 'mcap' && supply != null && supply > 0 };
}
const entryLabel = (mc: boolean) => (mc ? 'Entry MC' : 'Entry price');

function stopRow(entry: number, stopFrac: number, fmt: (p: number) => string): Row {
  return { label: 'Stop', value: fmt(stopPrice(entry, stopFrac)), extra: fmtSignedPct(-stopFrac, 0), extraTone: 'down' };
}

/** "Sell 10%  RSI ≥ 80  now 41" */
function sellRow(label: string, rsi: number | null | undefined): Row {
  return { label, value: `RSI ≥ ${EXIT.sellRsi}`, extra: rsi != null && Number.isFinite(rsi) ? `now ${rsi.toFixed(0)}` : undefined, extraTone: 'muted' };
}

/** "3d / 24h  −15.2%  −10.4%" (v0.3 spec §5) */
function dropRow(d: DropCheck): Row {
  return { label: '3d / 24h', value: fmtSignedPct(d.ch3d), extra: fmtSignedPct(d.ch24h), valueTone: d.ch3d < 0 ? 'down' : undefined, extraTone: d.ch24h < 0 ? 'down' : 'up' };
}

/** the card before any answer (v0.8.4): it appears at once */
export function loadingModel(): TableModel {
  return { state: 'incomplete', loading: true, rows: [{ label: 'Loading…', value: '' }], badge: [{ text: 'Loading…', tone: 'muted' }], shortcut: null };
}
/** the candles are still on their way (v0.8.4): said on the card, nothing is judged from them */
const WAITING: Row = { label: 'Candles', value: 'waiting', valueTone: 'wait' };

/** the last known price ("MC  $81.9M"), while there is no analysis to show (v0.8.6) */
function priceRow(r: FullResult, price: number | null | undefined, entry?: number): Row[] {
  if (!price || !(price > 0)) return [];
  const { fmt, mc } = valueFmt(r);
  const gain = entry ? price / entry - 1 : null;
  return [{ label: mc ? 'MC' : 'Price', value: fmt(price), ...(gain != null ? { extra: fitPct(gain), extraTone: gain < 0 ? 'down' as const : 'up' as const } : {}) }];
}

/** An Entry signal that is not confirmed: the filters are on their way, or the data is old. Never the green Entry, no lines. */
function unconfirmed(r: FullResult, rows: Row[]): TableModel {
  // nothing is on its way when the chart cannot be read (v0.8.7)
  const reason = r.issue ? 'Unconfirmed' : r.checking && !r.stored ? 'Checking safety' : 'Checking';
  return { state: 'wait', rows: [{ label: VERDICT.entry.word, value: reason, labelTone: 'wait' }, ...rows], badge: [{ text: VERDICT.entry.word, tone: 'wait' }, { text: reason }], shortcut: null };
}

/** No candles to judge on (v0.8.7): the price and Safety; tableModel adds the reason. Never Entry / Wait. */
function noCandles(r: FullResult): TableModel {
  const source = r.issue!.kind === 'dex' ? 'Dexscreener' : 'Candles';
  return {
    state: 'incomplete', rows: [verdictRow('incomplete', source), ...priceRow(r, r.scan?.price ?? Number(r.ctx.pair.priceUsd)), safetyOf(r)],
    badge: [{ text: VERDICT.incomplete.word, tone: 'wait' }, { text: r.issue!.text }], shortcut: null,
  };
}

/** What the last scan said about a watched coin (v0.8.6), until a fresh answer comes */
function scanModel(r: FullResult): TableModel {
  const s = r.scan!;
  const { fmt } = valueFmt(r);
  const safety: Row = !r.checking ? safetyRow(r.safety)
    : s.safe === 'pass' ? { label: 'Safety', value: 'Passed', valueTone: 'up' }
      : s.safe === 'fail' ? { label: 'Safety', value: 'Failed', valueTone: 'down' } : { label: 'Safety', value: 'Unknown', valueTone: 'wait' };
  const price = priceRow(r, s.price);
  const buy: Row[] = s.buyBelow ? [{ label: 'Buy below', value: fmt(s.buyBelow), ...(s.price ? { extra: fmtSignedPct(s.buyBelow / s.price - 1), extraTone: 'muted' as const } : {}) }] : [];
  const make = (state: State, reason: string, rows: Row[]): TableModel =>
    ({ state, rows: [verdictRow(state, reason), ...rows], badge: [{ text: VERDICT[state].word, tone: VERDICT[state].tone }, ...(reason ? [{ text: reason }] : [])], shortcut: null });
  // with fresh filters (an unreadable chart, v0.8.7) the scan's own are old news
  const fresh = !!r.issue && !r.checking;
  if (!fresh && (s.safe === 'fail' || s.sig === 'no-trade')) return make('no-trade', s.safeNote.split(',')[0] || 'Safety', [safety]);
  if (s.sig === 'entry') return unconfirmed(r, [...price, ...buy, safety]);
  if (s.thin) return make('wait', THIN_TEXT, [...price, safety]);
  if (s.deep) return make('wait', TOO_DEEP_TEXT, [...price, safety]);
  if (s.sig === 'wait' && buy.length) return make('wait', '', [...price, ...buy, safety]);
  if (r.issue) return noCandles(r);
  return { ...loadingModel(), loading: undefined, rows: [...loadingModel().rows, ...price, WAITING, safety] };
}

/** The card. When the chart or Dexscreener gave nothing, its last row says why (not on No trade: the filter decides). */
export function tableModel(r: FullResult): TableModel {
  const m = r.trade ? holdingModel(r) : stateModel(r);
  return r.issue && m.state !== 'no-trade' ? { ...m, rows: [...m.rows, issueRow(r.issue)] } : m;
}

function stateModel(r: FullResult): TableModel {
  const { fmt, mc } = valueFmt(r);
  const safety = safetyOf(r);
  const fails = r.safety.filter((x) => x.status === 'fail');
  const make = (state: State, reason: string, rows: Row[], shortcut: Action | null = null): TableModel => ({
    state,
    rows: [verdictRow(state, reason), ...rows],
    badge: [{ text: VERDICT[state].word, tone: VERDICT[state].tone }, { text: reason }],
    shortcut,
  });
  const watch: Action = r.watchId ? 'unwatch' : 'watch';

  if (fails.length) return make('no-trade', fails[0].ui?.reason ?? fails[0].label, [safety]);
  if (r.scan && !r.chart) return scanModel(r);
  if (r.issue && !r.chart) return noCandles(r);
  if (r.waiting) return { ...loadingModel(), loading: undefined, rows: [...loadingModel().rows, ...priceRow(r, Number(r.ctx.pair.priceUsd)), WAITING, safety] };
  if (!Number.isFinite(r.ageH)) return make('incomplete', 'Pool age', [safety]);
  const sources = missingSources(r);
  if (candlesMissing(r)) return make('incomplete', sourcesText(['Candles', ...sources.filter((s) => s !== 'Candles')]), [safety]);
  const ch = r.chart!;
  if (ch.stale) return make('wait', staleText(ch.staleMin ?? 0), [safety], watch);
  if (sources.length) return make('incomplete', sourcesText(sources), [safety]);
  const d = ch.drop!;
  // more than 25% of the last 288 bars had no trades: no entry (v0.4.6)
  if (ch.thin) return make('wait', THIN_TEXT, [dropRow(d), safety], watch);
  if (ch.entry) {
    const entry = ch.price ?? 0;
    if (r.checking || r.stored) return unconfirmed(r, [...priceRow(r, entry), { label: 'Buy below', value: fmt(d.buyBelow) }, dropRow(d), safety]);
    return make('entry', 'Drop 15m', [
      { label: entryLabel(mc), value: fmt(entry) },
      dropRow(d),
      stopRow(entry, r.stopFrac, fmt),
      sellRow('Sell 10%', ch.rsi),
      safety,
    ], 'entered');
  }
  // fell more than 50% in 3 days: no entry, and no Buy below (the price is already under it)
  if (d.tooDeep) return make('wait', TOO_DEEP_TEXT, [dropRow(d), safety], watch);
  const price = ch.price ?? 0;
  return make('wait', `24h ${fmtSignedPct(d.ch24h)}`, [
    { label: 'Buy below', value: fmt(d.buyBelow), extra: price > 0 ? fmtSignedPct(d.buyBelow / price - 1) : undefined, extraTone: 'muted' },
    dropRow(d),
    safety,
  ], watch);
}

/**
 * A trade the user pressed `Entered` on (v0.3 spec §5). Shown whatever the filters say — its stop and
 * sell rules still apply. Without candles no rule is evaluated (no false signal), `Next sell` has no RSI.
 */
function holdingModel(r: FullResult): TableModel {
  const t = r.trade!;
  const { fmt, mc } = valueFmt(r);
  const x = r.exit;
  // "Sold n/10" while the capital is short, "Sold n/9" once it is back (v0.6.0)
  const { n: sold, of, capital } = salesOf(t.entry, t.sold.map((s) => s.px));
  // stored data (v0.8.6): the last scan's rule, without its bar time
  const p = x?.pending ?? (r.scan?.pending ? { kind: r.scan.pending, t: null, rsi: null } : null);
  const w = x?.warning ?? r.scan?.warn ?? null;
  // a due rule first; else the forming bar's warning in ochre ("Stop reached  Sold 0/10  closes 18:30")
  const head: Row = p
    ? { label: PENDING[p.kind].word, value: `Sold ${sold}/${of}`, labelTone: PENDING[p.kind].tone, ...(p.t != null ? { extra: bkkClock(p.t), extraTone: 'muted' as const } : {}) }
    : w
      ? { label: WARN_WORD[w.kind], value: `Sold ${sold}/${of}`, labelTone: 'wait', extra: `closes ${bkkClock(w.closeT)}`, extraTone: 'wait' }
      : { label: VERDICT.holding.word, value: `Sold ${sold}/${of}` };
  const rows: Row[] = [head];
  // Sell 10% due: the RSI of that bar, the extension's own 15m RSI (owner, 4 Dec)
  if (p?.kind === 'sell1' && p.rsi != null && Number.isFinite(p.rsi)) rows.push({ label: 'RSI', value: p.rsi.toFixed(0) });
  rows.push({ label: entryLabel(mc), value: fmt(t.entry) }, stopRow(t.entry, r.stopFrac, fmt));
  if (sold >= 1) rows.push({ label: 'Floor', value: fmt(floorPrice(t.entry, t.sold[0]?.px)) });
  // owner, 2 Dec: the last 10% is kept only when the capital is back
  if (sold >= 1) rows.push({ label: 'Capital back', value: `${Math.round(capital * 100)}%` });
  if (r.scan && !r.chart) rows.push(...priceRow(r, r.scan.price, t.entry));
  else rows.push(r.waiting && !r.issue ? WAITING : sellRow('Next sell', x?.rsiNow));
  // a failed filter does not stop the exit rules; the row says which one (v0.8.7)
  const fail = r.safety.find((c) => c.status === 'fail');
  rows.push(fail ? { label: 'Safety', value: fail.ui?.reason ?? fail.label, valueTone: 'down' } : safetyOf(r));
  // its buttons (Sold 10%, Closed) come from topActions, on the row under Safety
  return { state: 'holding', rows, badge: [{ text: head.label, tone: head.labelTone }, { text: head.value }], shortcut: null };
}

/**
 * The row under Safety, visible before the card expands: Holding → Sold 10% (off once every part for sale is sold) and
 * Closed; every other state → Watch / Unwatch and Entered, always on (v0.8.7: the owner may enter a No trade coin; the
 * price is read when the box opens). Backtest lives in the popup.
 */
export function topActions(r: FullResult, state: State): { action: Action; disabled?: boolean }[] {
  if (state === 'holding') {
    const s = r.trade ? salesOf(r.trade.entry, r.trade.sold.map((x) => x.px)) : null;
    return [{ action: 'sold', disabled: !!s && s.n >= s.of }, { action: 'closed' }];
  }
  return [{ action: r.watchId ? 'unwatch' : 'watch' }, { action: 'entered' }];
}

/** what a press recorded (v0.8.5): "Sold 1/10 at MC $81.9M", "Closed at MC $81.9M"; `n` = which sale */
export function pressNote(r: FullResult, out: TradeOutcome, n?: number): string | null {
  const v = valueFmt(r);
  const at = (px: number) => `at ${v.mc ? 'MC ' : ''}${v.fmt(px)}`;
  if (out.closed) return `Closed ${at(out.closed.closePx)}`;
  const t = out.trade;
  const k = n ?? t?.sold.length ?? 0;
  if (!t || !t.sold[k - 1]) return null;
  return `Sold ${k}/${salesOf(t.entry, t.sold.slice(0, k).map((s) => s.px)).of} ${at(t.sold[k - 1].px)}`;
}

/** buttons inside the expanded view: Holding → Edit entry, Undo; nothing for the other states */
export function expandedActions(r: FullResult, state: State): { action: Action; disabled?: boolean }[] {
  if (state === 'holding' && r.trade) return [{ action: 'edit' }, { action: 'undo', disabled: !r.trade.undo }];
  return [];
}

/** The background call failed: nothing to judge on. */
export function errorModel(issue: ChartIssue = DEX_SILENT): TableModel {
  return {
    state: 'incomplete',
    rows: [verdictRow('incomplete', 'Dexscreener'), issueRow(issue)],
    badge: [{ text: VERDICT.incomplete.word, tone: 'wait' }, { text: issue.text }],
    shortcut: null,
  };
}

export interface ExpandedContext {
  now?: number;
  /** null = drawn fine or drawing off; a string = why the lines are missing */
  drawIssue?: string | null;
  backtest?: SavedBacktest | { error: string } | 'running' | null;
}

const toneOf = (c: CheckItem): Tone | undefined => (c.status === 'fail' ? 'down' : c.status === 'pass' ? undefined : 'wait');

/** The expanded view (v0.3 spec §5): the trade's presses, the six filters, data age and candle source. */
export function expandedRows(r: FullResult, ctx: ExpandedContext = {}): Row[] {
  const now = ctx.now ?? Date.now();
  const rows: Row[] = [];
  const t = r.trade;
  const { fmt } = valueFmt(r);
  if (t) {
    rows.push({ label: 'Trade', value: '', head: true });
    rows.push({ label: 'Entered', value: fmt(t.entry), extra: bkkClock(t.entryT / 1000), extraTone: 'muted' });
    t.sold.forEach((s, i) => rows.push({ label: `Sold ${i + 1}`, value: fmt(s.px), extra: bkkClock(s.t / 1000), extraTone: 'muted', soldT: s.t }));
  }
  rows.push({ label: 'Safety', value: '', head: true });
  for (const c of r.safety) {
    rows.push({ label: c.ui?.name ?? c.label, value: c.ui?.value ?? c.status, valueTone: toneOf(c), labelTone: c.status === 'fail' ? 'down' : undefined });
  }
  rows.push({ label: 'Data', value: '', head: true });
  const age = (x?: number) => (typeof x === 'number' && Number.isFinite(x) ? ageShort(now - x) : '–');
  rows.push({ label: 'Dexscreener', value: age(r.asOf.pair) });
  if (r.candleSource) {
    rows.push({ label: `Candles ${r.tfKey}`, value: 'Chart', extra: age(r.asOf.candles), extraTone: 'muted' });
  }
  for (const s of missingSources(r)) rows.push({ label: 'Missing', value: s, valueTone: 'wait' });
  if (ctx.drawIssue) rows.push({ label: 'Chart lines unavailable', value: '', labelTone: 'wait' });
  const bt = ctx.backtest;
  if (bt === 'running') rows.push({ label: 'Backtest', value: 'Running', head: true });
  else if (bt && 'error' in bt) rows.push({ label: 'Backtest', value: 'Failed', valueTone: 'down', head: true });
  else if (bt) rows.push(...backtestRows(bt));
  return rows;
}

export function backtestRows(b: SavedBacktest): Row[] {
  const rows: Row[] = [{ label: 'Backtest', value: `${b.tfKey}  ${b.report.bars} bars`, head: true }];
  const tones: Record<string, Tone> = { up: 'up', down: 'down', wait: 'wait' };
  for (const [label, value, t] of summaryRows(b.report)) {
    const row: Row = { label, value, valueTone: t ? tones[t] : undefined };
    if (label === 'Trades' && t === 'wait') Object.assign(row, { valueTone: undefined, extra: 'Too few', extraTone: 'wait' as Tone });
    rows.push(row);
  }
  return rows;
}

const LABEL = { showLabel: true, fontsize: 13, horzLabelsAlign: 'right', vertLabelsAlign: 'bottom', linewidth: 1 } as const;

export interface DrawContext {
  /** open times of the chart's own bars — press times are snapped to these */
  barTimes: readonly number[];
  /** show the user's closed trades on this pair */
  showClosed: boolean;
  closedHere: readonly ClosedTrade[];
}

const ray = (key: string, time: number, price: number, text: string, color: string, linestyle: number, linewidth = 1): ShapeSpec =>
  ({ key, shape: 'horizontal_line', time, price, text, overrides: { ...LABEL, linecolor: color, textcolor: color, linestyle, linewidth } });

/**
 * Lines and the user's own arrows (v0.3 spec §6), in the chart's unit, only when the unit is known:
 *  Wait     `Buy below` dashed, wait color
 *  Entry    `Buy now` at the Buy below price: one thick solid line, up color (owner, 28 Dec) — no Entry, no Stop
 *  Holding  `My entry` (text, solid), `Stop −50%` (down, solid), `Floor` once a part was sold (half of the first gain), and the trade's presses:
 *           arrow up at Entered, arrow down at each Sold — drawn from the recorded times, never computed
 *  Closed trades (switch): the same arrows for the pair's closed trades, the result only on the close
 * Each kind of line has its own key: the page script removes what the new state does not list.
 * Signal arrows (Entry signals / Sell signals) come from arrows.ts.
 */
export function chartShapes(r: FullResult, state: State, s: OverlaySettings, ctx: DrawContext): ShapeSpec[] {
  const f = r.chartScale?.factor;
  if (!s.draw || !f || !(f > 0)) return [];
  const out: ShapeSpec[] = [];
  const ch = r.chart;
  const at = (ms: number) => barAt(ctx.barTimes, ms / 1000);
  const stopText = `Stop ${fmtSignedPct(-r.stopFrac, 0)}`;
  if (state === 'wait' && ch?.barTime && ch.drop && !ch.drop.tooDeep) {
    out.push(ray('line:buy', ch.barTime, ch.drop.buyBelow * f, 'Buy below', TOKENS.wait, 2));
  }
  if (state === 'entry' && ch?.barTime && ch.drop) out.push(ray('line:buynow', ch.barTime, ch.drop.buyBelow * f, 'Buy now', TOKENS.up, 0, 3));
  const t = r.trade;
  if (state === 'holding' && t) {
    const anchor = at(t.entryT) ?? ch?.barTime;
    if (anchor) {
      out.push(ray('line:mine', anchor, t.entry * f, 'My entry', TOKENS.text, 0));
      out.push(ray('line:stop', anchor, stopPrice(t.entry, r.stopFrac) * f, stopText, TOKENS.down, 0));
      if (t.sold.length) out.push(ray('line:floor', anchor, floorPrice(t.entry, t.sold[0].px) * f, 'Floor', TOKENS.muted, 0));
    }
    out.push(...pressArrows(`u:${t.id}`, t, null, f, at));
  }
  if (ctx.showClosed) for (const c of ctx.closedHere) out.push(...pressArrows(`c:${c.id}`, c, c, f, at));
  return out;
}

function pressArrows(
  prefix: string,
  t: Pick<UserTrade, 'entry' | 'entryT' | 'sold'>,
  closed: ClosedTrade | null,
  f: number,
  at: (ms: number) => number | null,
): ShapeSpec[] {
  const out: ShapeSpec[] = [];
  // the owner's own presses: --text, apart from the grey RSI marks and the orange rule sales (v0.7.5)
  const own = { arrowColor: TOKENS.text, color: TOKENS.text, showLabel: false };
  const tIn = at(t.entryT);
  if (tIn != null) out.push({ key: `${prefix}:in`, shape: 'arrow_up', time: tIn, price: t.entry * f, overrides: own });
  t.sold.forEach((x, k) => {
    const ts = at(x.t);
    if (ts != null) out.push({ key: `${prefix}:s${k + 1}`, shape: 'arrow_down', time: ts, price: x.px * f, overrides: own });
  });
  if (closed) {
    const tc = at(closed.closedT);
    const tone = closed.result > 0 ? TOKENS.up : TOKENS.down;
    if (tc != null) {
      out.push({
        key: `${prefix}:out`, shape: 'arrow_down', time: tc, price: closed.closePx * f, text: fmtSignedPct0(closed.result),
        overrides: { arrowColor: tone, color: tone, showLabel: true, fontsize: 11 },
      });
    }
  }
  return out;
}
