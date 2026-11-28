// Analysis result → what the chart overlay shows (pure; tested string by string — skill §3).
// The verdict itself is decided in the background; this only maps it to the four table states.
import type { FullResult } from '../background/analyze';
import { ageShort, fmtNum, fmtSignedPct, fmtSignedPct0 } from '../core/format';
import type { OverlaySettings } from '../core/settings';
import { EXIT, stopPrice, type PendingKind } from '../core/exits';
import { bkkClock, type DropCheck } from '../core/strategy';
import type { CheckItem } from '../core/types';
import { MIN_TRADES } from '../core/backtest';
import type { SavedBacktest } from '../shared/backtestView';
import type { ShapeSpec } from '../shared/pageProtocol';
import { TOKENS } from './tokens';

export type Tone = 'up' | 'down' | 'wait' | 'muted';
export type State = 'entry' | 'wait' | 'holding' | 'no-trade' | 'incomplete';

/** buttons on the card (v0.3 spec §5) — text only, `--muted` → `--text` on hover */
export type Action = 'watch' | 'unwatch' | 'entered' | 'sold' | 'closed' | 'edit' | 'undo' | 'backtest';
export const ACTION_LABEL: Record<Action, string> = {
  watch: 'Watch', unwatch: 'Unwatch', entered: 'Entered', sold: 'Sold 1/10', closed: 'Closed', edit: 'Edit entry', undo: 'Undo', backtest: 'Run backtest',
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
}

export interface TableModel {
  state: State;
  rows: Row[];
  /** fallback badge: one line, segments separated by spaces */
  badge: { text: string; tone?: Tone }[];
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
  sell1: { word: 'Sell 1/10', tone: 'up' },
  sellAll: { word: 'Sell all', tone: 'down' },
  stop: { word: 'Stop hit', tone: 'down' },
};

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
/** signed % that fits the fixed % column: one decimal below ±100%, none above (+118%) */
export const fitPct = (frac: number) => fmtSignedPct(frac, Math.abs(frac) >= 1 ? 0 : 1);

function safetyRow(items: CheckItem[]): Row {
  const fails = items.filter((x) => x.status === 'fail').length;
  const unknown = items.filter((x) => x.status === 'unknown').length;
  if (fails) return { label: 'Safety', value: `${plural(fails, 'check')} failed`, valueTone: 'down' };
  if (unknown) return { label: 'Safety', value: `${unknown} unknown`, valueTone: 'wait' };
  return { label: 'Safety', value: 'Passed', valueTone: 'up' };
}

/** what data is missing, as source names ("Quote", "Pool age", "Candles"…), in check order, no repeats */
export function missingSources(r: Pick<FullResult, 'safety' | 'chart' | 'candleError'>): string[] {
  const out: string[] = [];
  const add = (s: string) => {
    if (!out.includes(s)) out.push(s);
  };
  for (const c of r.safety) if (c.status === 'unknown') add(c.ui?.source ?? c.label);
  if (candlesMissing(r) || r.chart?.dataWarnings?.length) add('Candles');
  return out;
}

function candlesMissing(r: Pick<FullResult, 'safety' | 'chart' | 'candleError'>): boolean {
  if (r.candleError) return true;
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
function stopRow(entry: number, stopFrac: number): Row {
  return { label: 'Stop', value: fmtNum(stopPrice(entry, stopFrac)), extra: fmtSignedPct(-stopFrac, 0), extraTone: 'down' };
}

/** "Sell 1/10  RSI > 80  now 41" */
function sellRow(label: string, rsi: number | null | undefined): Row {
  return { label, value: `RSI > ${EXIT.sellRsi}`, extra: rsi != null && Number.isFinite(rsi) ? `now ${rsi.toFixed(0)}` : undefined, extraTone: 'muted' };
}

/** "3d / 24h  −15.2%  −10.4%" (v0.3 spec §5) */
function dropRow(d: DropCheck): Row {
  return { label: '3d / 24h', value: fmtSignedPct(d.ch3d), extra: fmtSignedPct(d.ch24h), valueTone: d.ch3d < 0 ? 'down' : undefined, extraTone: d.ch24h < 0 ? 'down' : 'up' };
}

export function tableModel(r: FullResult): TableModel {
  if (r.trade) return holdingModel(r);
  const safety = safetyRow(r.safety);
  const fails = r.safety.filter((x) => x.status === 'fail');
  const make = (state: State, reason: string, rows: Row[], shortcut: Action | null = null): TableModel => ({
    state,
    rows: [verdictRow(state, reason), ...rows],
    badge: [{ text: VERDICT[state].word, tone: VERDICT[state].tone }, { text: reason }],
    shortcut,
  });
  const watch: Action = r.watchId ? 'unwatch' : 'watch';

  if (fails.length) return make('no-trade', fails[0].ui?.reason ?? fails[0].label, [safety]);
  if (!Number.isFinite(r.ageH)) return make('incomplete', 'Pool age', [safety]);
  const sources = missingSources(r);
  if (candlesMissing(r)) return make('incomplete', sourcesText(['Candles', ...sources.filter((s) => s !== 'Candles')]), [safety]);
  const ch = r.chart!;
  if (ch.stale) return make('wait', staleText(ch.staleMin ?? 0), [safety], watch);
  if (sources.length) return make('incomplete', sourcesText(sources), [safety]);
  const d = ch.drop!;
  if (ch.entry) {
    const entry = ch.price ?? 0;
    return make('entry', 'Drop 15m', [
      { label: 'Entry price', value: fmtNum(entry) },
      dropRow(d),
      stopRow(entry, r.stopFrac),
      sellRow('Sell 1/10', ch.rsi),
      safety,
    ], 'entered');
  }
  const price = ch.price ?? 0;
  return make('wait', `24h ${fmtSignedPct(d.ch24h)}`, [
    { label: 'Buy below', value: fmtNum(d.buyBelow), extra: price > 0 ? fmtSignedPct(d.buyBelow / price - 1) : undefined, extraTone: 'muted' },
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
  const x = r.exit;
  const sold = Math.min(EXIT.maxSells, t.sold.length);
  const p = x?.pending ?? null;
  const head: Row = p
    ? { label: PENDING[p.kind].word, value: `Sold ${sold}/${EXIT.maxSells}`, labelTone: PENDING[p.kind].tone, extra: bkkClock(p.t), extraTone: 'muted' }
    : { label: VERDICT.holding.word, value: `Sold ${sold}/${EXIT.maxSells}` };
  const rows: Row[] = [head, { label: 'Entry price', value: fmtNum(t.entry) }, stopRow(t.entry, r.stopFrac)];
  if (sold >= 1) rows.push({ label: 'Breakeven', value: fmtNum(t.entry) });
  rows.push(sellRow('Next sell', x?.rsiNow));
  rows.push(safetyRow(r.safety));
  const shortcut: Action = p && p.kind !== 'sell1' ? 'closed' : sold >= EXIT.maxSells ? 'closed' : 'sold';
  return { state: 'holding', rows, badge: [{ text: head.label, tone: head.labelTone }, { text: head.value }], shortcut };
}

/** buttons in the expanded view, per state (v0.3 spec §5 table) */
export function expandedActions(r: FullResult, state: State): { action: Action; disabled?: boolean }[] {
  if (state === 'holding' && r.trade) {
    return [
      { action: 'sold', disabled: r.trade.sold.length >= EXIT.maxSells || !r.chart?.price },
      { action: 'closed', disabled: !r.chart?.price },
      { action: 'edit' },
      { action: 'undo', disabled: !r.trade.undo },
    ];
  }
  if (state === 'wait' || state === 'entry') {
    return [{ action: r.watchId ? 'unwatch' : 'watch' }, { action: 'entered', disabled: !r.chart?.price }, { action: 'backtest' }];
  }
  return [{ action: 'backtest' }];
}

/** The background call failed: nothing to judge on. */
export function errorModel(source = 'Dexscreener'): TableModel {
  return {
    state: 'incomplete',
    rows: [verdictRow('incomplete', source)],
    badge: [{ text: VERDICT.incomplete.word, tone: 'wait' }, { text: source }],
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
  if (t) {
    rows.push({ label: 'Trade', value: '', head: true });
    rows.push({ label: 'Entered', value: fmtNum(t.entry), extra: bkkClock(t.entryT / 1000), extraTone: 'muted' });
    t.sold.forEach((s, i) => rows.push({ label: `Sold ${i + 1}`, value: fmtNum(s.px), extra: bkkClock(s.t / 1000), extraTone: 'muted' }));
  }
  rows.push({ label: 'Safety', value: '', head: true });
  for (const c of r.safety) {
    rows.push({ label: c.ui?.name ?? c.label, value: c.ui?.value ?? c.status, valueTone: toneOf(c), labelTone: c.status === 'fail' ? 'down' : undefined });
  }
  rows.push({ label: 'Data', value: '', head: true });
  const age = (x?: number) => (typeof x === 'number' && Number.isFinite(x) ? ageShort(now - x) : '–');
  rows.push({ label: 'Dexscreener', value: age(r.asOf.pair) });
  if (r.candleSource) {
    rows.push({ label: `Candles ${r.tfKey}`, value: r.candleSource === 'chart' ? 'Chart' : 'GeckoTerminal', extra: age(r.asOf.candles), extraTone: 'muted' });
  }
  if (r.chartNote) rows.push({ label: r.chartNote, value: '', labelTone: 'muted' });
  for (const s of missingSources(r)) rows.push({ label: 'Missing', value: s, valueTone: 'wait' });
  if (ctx.drawIssue) rows.push({ label: 'Chart lines unavailable', value: '', labelTone: 'wait' });
  const bt = ctx.backtest;
  if (bt === 'running') rows.push({ label: 'Backtest', value: 'Running', head: true });
  else if (bt && 'error' in bt) rows.push({ label: 'Backtest', value: 'Failed', valueTone: 'down', head: true });
  else if (bt) rows.push(...backtestRows(bt));
  return rows;
}

export function backtestRows(b: SavedBacktest): Row[] {
  const L = b.report.results[0]?.stats;
  const rows: Row[] = [{ label: 'Backtest', value: `${b.tfKey}  ${b.report.bars} bars`, head: true }];
  if (!L || !L.trades) return [...rows, { label: 'Trades', value: '0' }];
  const tone = (x: number): Tone | undefined => (x > 0 ? 'up' : x < 0 ? 'down' : undefined);
  const sgn = (x: number, d = 2) => (x === 0 ? (0).toFixed(d) : `${x > 0 ? '+' : '−'}${Math.abs(x).toFixed(d)}`);
  rows.push({ label: 'Trades', value: String(L.trades), ...(L.trades < MIN_TRADES ? { extra: 'Too few', extraTone: 'wait' as Tone } : {}) });
  rows.push({ label: 'Win rate', value: `${Math.round(L.winRate * 100)}%` });
  rows.push({ label: 'Average', value: `${sgn(L.avgPct)}%`, valueTone: tone(L.avgPct) });
  const rnd = b.report.random;
  if (rnd) rows.push({ label: 'Random', value: `${sgn(rnd.meanAvgPct)}%`, valueTone: tone(rnd.meanAvgPct) });
  if (rnd?.beatShare != null) rows.push({ label: 'Random beats it', value: `${Math.round(rnd.beatShare * 100)}%`, valueTone: rnd.beatShare <= 0.1 ? 'up' : 'wait' });
  return rows;
}

const LABEL = { showLabel: true, fontsize: 11, horzLabelsAlign: 'right', vertLabelsAlign: 'bottom', linewidth: 1 } as const;

/**
 * Lines for the chart, in the chart's unit, only when the unit is known.
 * Entry: signal arrow at the last closed bar, the entry line and the stop line.
 * Every redraw replaces the previous set, so a state change removes lines that no longer apply.
 */
export function chartShapes(r: FullResult, state: State, s: OverlaySettings): ShapeSpec[] {
  const ch = r.chart;
  const f = r.chartScale?.factor;
  if (!s.draw || !ch?.barTime || !f || !(f > 0) || state !== 'entry' || !ch.price) return [];
  const t = ch.barTime;
  const out: ShapeSpec[] = [];
  const low = ch.barLow;
  if (low && low > 0) out.push({ shape: 'arrow_up', time: t, price: low * f, overrides: { arrowColor: TOKENS.up, color: TOKENS.up, showLabel: false } });
  out.push({ shape: 'horizontal_ray', time: t, price: ch.price * f, text: 'Entry', overrides: { ...LABEL, linecolor: TOKENS.muted, textcolor: TOKENS.muted, linestyle: 2 } });
  out.push({
    shape: 'horizontal_ray', time: t, price: stopPrice(ch.price, r.stopFrac) * f, text: `Stop ${fmtSignedPct(-r.stopFrac, 0)}`,
    overrides: { ...LABEL, linecolor: TOKENS.down, textcolor: TOKENS.down, linestyle: 0 },
  });
  return out;
}

export const PAST_TRADES_MAX = 20;

/**
 * Entry / exit markers of the backtest's trades (latest 20): a gray arrow up at each entry bar, an arrow
 * down at the exit bar — green when the trade made money net of costs, red when it lost — labelled
 * with the net result only. Drawn only when the chart shows the backtest's timeframe and its unit is known.
 */
export function pastTradeShapes(saved: SavedBacktest | null, chartTf: string | null, factor: number | null | undefined, s: OverlaySettings): ShapeSpec[] {
  if (!s.pastTrades || !saved || !chartTf || chartTf !== saved.tfKey || !factor || !(factor > 0)) return [];
  const trades = saved.report.results[0]?.trades ?? [];
  const out: ShapeSpec[] = [];
  for (const t of trades.slice(-PAST_TRADES_MAX)) {
    const sold = t.exits.filter((x) => x.reason !== 'moonbag'); // the moonbag is valued at the end of the data, not sold
    const last = sold[sold.length - 1];
    if (!last || !Number.isFinite(t.ret) || !(t.entryPx > 0)) continue;
    out.push({ shape: 'arrow_up', time: t.entryT, price: t.entryPx * factor, overrides: { arrowColor: TOKENS.muted, color: TOKENS.muted, showLabel: false } });
    if (t.open) continue; // still running at the end of the data: no exit yet
    const tone = t.ret > 0 ? TOKENS.up : TOKENS.down;
    out.push({
      shape: 'arrow_down', time: t.exitT, price: last.px * factor, text: fmtSignedPct0(t.ret),
      overrides: { arrowColor: tone, color: tone, showLabel: true, fontsize: 11 },
    });
  }
  return out;
}
