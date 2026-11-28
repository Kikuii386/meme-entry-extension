// Analysis result → what the chart overlay shows (pure; tested string by string — skill §3).
// The verdict itself is decided in the background; this only maps it to the four table states.
import type { FullResult } from '../background/analyze';
import { ageShort, fmtNum, fmtSignedPct, fmtSignedPct0 } from '../core/format';
import type { OverlaySettings } from '../core/settings';
import { EXIT, stopPrice } from '../core/exits';
import { bkkClock, type DropCheck } from '../core/strategy';
import type { CheckItem } from '../core/types';
import { MIN_TRADES } from '../core/backtest';
import type { SavedBacktest } from '../shared/backtestView';
import type { ShapeSpec } from '../shared/pageProtocol';
import { TOKENS } from './tokens';

export type Tone = 'up' | 'down' | 'wait' | 'muted';
export type State = 'entry' | 'wait' | 'no-trade' | 'incomplete';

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
}

export const VERDICT: Record<State, { word: string; tone: Tone }> = {
  entry: { word: 'Entry', tone: 'up' },
  wait: { word: 'Wait', tone: 'wait' },
  'no-trade': { word: 'No trade', tone: 'down' },
  incomplete: { word: 'Incomplete data', tone: 'wait' },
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
  const safety = safetyRow(r.safety);
  const fails = r.safety.filter((x) => x.status === 'fail');
  const make = (state: State, reason: string, rows: Row[], badgeTail?: { text: string; tone?: Tone }): TableModel => ({
    state,
    rows: [verdictRow(state, reason), ...rows],
    badge: [{ text: VERDICT[state].word, tone: VERDICT[state].tone }, { text: reason }, ...(badgeTail ? [badgeTail] : [])],
  });

  if (fails.length) return make('no-trade', fails[0].ui?.reason ?? fails[0].label, [safety]);
  if (!Number.isFinite(r.ageH)) return make('incomplete', 'Pool age', [safety]);
  const sources = missingSources(r);
  if (candlesMissing(r)) return make('incomplete', sourcesText(['Candles', ...sources.filter((s) => s !== 'Candles')]), [safety]);
  const ch = r.chart!;
  if (ch.stale) return make('wait', staleText(ch.staleMin ?? 0), [safety]);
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
    ]);
  }
  const price = ch.price ?? 0;
  return make('wait', `24h ${fmtSignedPct(d.ch24h)}`, [
    { label: 'Buy below', value: fmtNum(d.buyBelow), extra: price > 0 ? fmtSignedPct(d.buyBelow / price - 1) : undefined, extraTone: 'muted' },
    dropRow(d),
    safety,
  ]);
}

/** The background call failed: nothing to judge on. */
export function errorModel(source = 'Dexscreener'): TableModel {
  return {
    state: 'incomplete',
    rows: [verdictRow('incomplete', source)],
    badge: [{ text: VERDICT.incomplete.word, tone: 'wait' }, { text: source }],
  };
}

export interface ExpandedContext {
  now?: number;
  /** null = drawn fine or drawing off; a string = why the lines are missing */
  drawIssue?: string | null;
  backtest?: SavedBacktest | { error: string } | 'running' | null;
}

const toneOf = (c: CheckItem): Tone | undefined => (c.status === 'fail' ? 'down' : c.status === 'pass' ? undefined : 'wait');

/** The expanded view: entry condition, the six filters, data age. */
export function expandedRows(r: FullResult, ctx: ExpandedContext = {}): Row[] {
  const now = ctx.now ?? Date.now();
  const rows: Row[] = [];
  const ch = r.chart;
  const d = ch?.drop;
  if (ch && d) {
    rows.push({ label: 'Drop 15m', value: '', head: true });
    rows.push({ label: 'vs 3 days ago', value: fmtSignedPct(d.ch3d), extra: '≤ −13%', extraTone: 'muted' });
    rows.push({ label: 'vs 24h ago', value: fmtSignedPct(d.ch24h), extra: '≤ −9%', extraTone: 'muted' });
    rows.push({ label: 'Buy below', value: fmtNum(d.buyBelow) });
    if (ch.rsi != null && Number.isFinite(ch.rsi)) rows.push({ label: 'RSI 14', value: ch.rsi.toFixed(0) });
    rows.push({ label: 'Signal today', value: ch.todaySignal ? `Bar ${bkkClock(ch.todaySignal.t)}` : 'None', valueTone: ch.todaySignal ? undefined : 'muted' });
  }
  rows.push({ label: 'Safety', value: '', head: true });
  for (const c of r.safety) {
    rows.push({ label: c.ui?.name ?? c.label, value: c.ui?.value ?? c.status, valueTone: toneOf(c), labelTone: c.status === 'fail' ? 'down' : undefined });
  }
  rows.push({ label: 'Data', value: '', head: true });
  const age = (t?: number) => (typeof t === 'number' && Number.isFinite(t) ? ageShort(now - t) : '–');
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
