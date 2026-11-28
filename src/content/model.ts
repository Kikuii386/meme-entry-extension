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
import type { ClosedTrade, UserTrade } from '../shared/trades';
import { barAt } from './arrows';
import type { ShapeSpec } from '../shared/pageProtocol';
import { TOKENS } from './tokens';

export type Tone = 'up' | 'down' | 'wait' | 'muted';
export type State = 'entry' | 'wait' | 'holding' | 'no-trade' | 'incomplete';

/** buttons on the card (v0.3 spec §5) — text only, `--muted` → `--text` on hover */
export type Action = 'watch' | 'unwatch' | 'entered' | 'sold' | 'closed' | 'closeDrop' | 'edit' | 'undo' | 'backtest';
export const ACTION_LABEL: Record<Action, string> = {
  watch: 'Watch', unwatch: 'Unwatch', entered: 'Entered', sold: 'Sold 1/10', closed: 'Closed', closeDrop: 'Close and remove', edit: 'Edit entry', undo: 'Undo', backtest: 'Run backtest',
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

export interface DrawContext {
  /** open times of the chart's own bars — press times are snapped to these */
  barTimes: readonly number[];
  /** show the user's closed trades on this pair */
  showClosed: boolean;
  closedHere: readonly ClosedTrade[];
}

const ray = (key: string, time: number, price: number, text: string, color: string, linestyle: number): ShapeSpec =>
  ({ key, shape: 'horizontal_ray', time, price, text, overrides: { ...LABEL, linecolor: color, textcolor: color, linestyle } });

/**
 * Lines and the user's own arrows (v0.3 spec §6), in the chart's unit, only when the unit is known:
 *  Wait     `Buy below` dashed, wait color
 *  Entry    Entry (muted, dashed) and `Stop −50%` (down, solid)
 *  Holding  the same for the held trade, `Breakeven` once a part was sold, and the trade's presses:
 *           arrow up at Entered, arrow down at each Sold — drawn from the recorded times, never computed
 *  Closed trades (switch): the same arrows for the pair's closed trades, the result only on the close
 * Signal arrows (Entry signals / Sell signals) come from arrows.ts.
 */
export function chartShapes(r: FullResult, state: State, s: OverlaySettings, ctx: DrawContext): ShapeSpec[] {
  const f = r.chartScale?.factor;
  if (!s.draw || !f || !(f > 0)) return [];
  const out: ShapeSpec[] = [];
  const ch = r.chart;
  const at = (ms: number) => barAt(ctx.barTimes, ms / 1000);
  const stopText = `Stop ${fmtSignedPct(-r.stopFrac, 0)}`;
  if (state === 'wait' && ch?.barTime && ch.drop) {
    out.push(ray('line:buy', ch.barTime, ch.drop.buyBelow * f, 'Buy below', TOKENS.wait, 2));
  }
  if (state === 'entry' && ch?.barTime && ch.price) {
    out.push(ray('line:entry', ch.barTime, ch.price * f, 'Entry', TOKENS.muted, 2));
    out.push(ray('line:stop', ch.barTime, stopPrice(ch.price, r.stopFrac) * f, stopText, TOKENS.down, 0));
  }
  const t = r.trade;
  if (state === 'holding' && t) {
    const anchor = at(t.entryT) ?? ch?.barTime;
    if (anchor) {
      out.push(ray('line:entry', anchor, t.entry * f, 'Entry', TOKENS.muted, 2));
      out.push(ray('line:stop', anchor, stopPrice(t.entry, r.stopFrac) * f, stopText, TOKENS.down, 0));
      if (t.sold.length) out.push(ray('line:be', anchor, t.entry * f, 'Breakeven', TOKENS.muted, 0));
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
  const mute = { arrowColor: TOKENS.muted, color: TOKENS.muted, showLabel: false };
  const tIn = at(t.entryT);
  if (tIn != null) out.push({ key: `${prefix}:in`, shape: 'arrow_up', time: tIn, price: t.entry * f, overrides: mute });
  t.sold.forEach((x, k) => {
    const ts = at(x.t);
    if (ts != null) out.push({ key: `${prefix}:s${k + 1}`, shape: 'arrow_down', time: ts, price: x.px * f, overrides: mute });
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
