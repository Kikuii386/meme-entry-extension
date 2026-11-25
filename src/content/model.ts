// Analysis result → what the chart overlay shows (pure; tested string by string — skill §3).
// The verdict itself is decided in the background; this only maps it to the four table states.
import type { FullResult } from '../background/analyze';
import { MIN_AGE_HOURS } from '../core/chains';
import { ageShort, fmtNum, fmtSignedPct, fmtSignedPct0 } from '../core/format';
import { trailK } from '../core/plan';
import type { OverlaySettings } from '../core/settings';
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
const pct = (frac: number) => `${+(frac * 100).toFixed(1)}%`;
/** signed % that fits the fixed % column: one decimal below ±100%, none above (+118%) */
export const fitPct = (frac: number) => fmtSignedPct(frac, Math.abs(frac) >= 1 ? 0 : 1);

function safetyRow(items: CheckItem[]): Row {
  const fails = items.filter((x) => x.status === 'fail').length;
  const unknown = items.filter((x) => x.status === 'unknown').length;
  const warns = items.filter((x) => x.status === 'warn').length;
  if (fails) return { label: 'Safety', value: `${plural(fails, 'check')} failed`, valueTone: 'down' };
  if (unknown) return { label: 'Safety', value: `${unknown} unknown`, valueTone: 'wait' };
  if (warns) return { label: 'Safety', value: plural(warns, 'warning'), valueTone: 'wait' };
  return { label: 'Safety', value: 'Passed', valueTone: 'up' };
}

/** what data is missing, as source names ("RugCheck", "LP lock", "Candles"…), in check order, no repeats */
export function missingSources(r: Pick<FullResult, 'safety' | 'chart' | 'candleError' | 'tfKey'>): string[] {
  const out: string[] = [];
  const add = (s: string) => {
    if (!out.includes(s)) out.push(s);
  };
  for (const c of r.safety) if (c.status === 'unknown') add(c.ui?.source ?? c.label);
  if (candlesMissing(r) || r.chart?.dataWarnings?.length) add('Candles');
  return out;
}

function candlesMissing(r: Pick<FullResult, 'safety' | 'chart' | 'candleError' | 'tfKey'>): boolean {
  if (r.candleError) return true;
  if (!r.tfKey) return false;
  return !r.chart || !!r.chart.insufficient || !r.chart.plan;
}

const sourcesText = (s: string[]) => (s.length > 1 ? `${s[0]} +${s.length - 1}` : s[0] ?? 'Data');

function verdictRow(state: State, value: string): Row {
  const v = VERDICT[state];
  return { label: v.word, value, labelTone: v.tone };
}

function staleText(min: number): string {
  return min < 120 ? `No trades ${min}m` : `No trades ${Math.round(min / 60)}h`;
}

/** first unmet entry condition, as a reason */
function noSetupReason(r: FullResult): string {
  const c = r.chart?.signal?.conditions;
  if (!c) return 'No setup';
  if (!c.trend) return 'No uptrend';
  if (!c.touch) return 'No pullback';
  if (!c.lowVolPullback) return 'Pullback vol high';
  if (!c.green) return 'Red bar';
  return 'No setup';
}

/** The pullback zone to watch: max(EMA20, VWAP) on the last closed bar, and which line it is. */
export function watchZone(r: Pick<FullResult, 'chart'>): { price: number; line: 'EMA20' | 'VWAP' } | null {
  const ch = r.chart;
  const zone = ch?.signal?.zoneTop;
  if (!zone || !(zone > 0) || !Number.isFinite(zone)) return null;
  const e20 = ch?.info?.e20 ?? -Infinity;
  const vw = ch?.info?.vwap ?? -Infinity;
  return { price: zone, line: e20 >= vw ? 'EMA20' : 'VWAP' };
}

function watchRows(r: FullResult): Row[] {
  const rows: Row[] = [];
  const ch = r.chart;
  const w = watchZone(r);
  if (w) rows.push({ label: 'Watch', value: fmtNum(w.price), extra: w.line, extraTone: 'muted' });
  const P = ch?.plan;
  if (P) rows.push({ label: 'Stop if entered', value: fmtNum(P.sl), extra: fmtSignedPct(-P.riskFrac), extraTone: 'down' });
  return rows;
}

export function tableModel(r: FullResult): TableModel {
  const safety = safetyRow(r.safety);
  const fails = r.safety.filter((x) => x.status === 'fail');
  const tf = r.tfKey ?? '';
  const make = (state: State, reason: string, rows: Row[], badgeTail?: { text: string; tone?: Tone }): TableModel => ({
    state,
    rows: [verdictRow(state, reason), ...rows],
    badge: [{ text: VERDICT[state].word, tone: VERDICT[state].tone }, { text: reason }, ...(badgeTail ? [badgeTail] : [])],
  });

  if (fails.length) return make('no-trade', fails[0].ui?.reason ?? fails[0].label, [safety]);
  if (!Number.isFinite(r.ageH)) return make('incomplete', 'Pool age', [safety]);
  if (r.ageH < MIN_AGE_HOURS) return make('wait', 'Pool < 2h', [safety]);
  const sources = missingSources(r);
  if (candlesMissing(r)) return make('incomplete', sourcesText(['Candles', ...sources.filter((s) => s !== 'Candles')]), [safety]);
  const ch = r.chart!;
  if (ch.stale) return make('wait', staleText(ch.staleMin ?? 0), [safety], { text: tf });
  const waits = [...(ch.signal?.waitShort ?? []), ...(r.mflagShort ?? [])];
  if (waits.length) return make('wait', waits[0], [...watchRows(r), safety], { text: tf });
  if (sources.length) return make('incomplete', sourcesText(sources), [safety]);
  const P = ch.plan!;
  if (ch.setup) {
    const T1 = P.targets[0];
    // the next three rungs after T1, as net-of-cost price moves
    const next = P.targets.slice(1, 4).map((x) => fmtSignedPct0(x.gainFrac)).join('  ');
    return make('entry', `Pullback ${tf}`, [
      { label: 'Entry price', value: fmtNum(P.entry) },
      { label: 'Stop', value: fmtNum(P.sl), extra: fmtSignedPct(-P.riskFrac), extraTone: 'down' },
      { label: 'T1', value: fmtNum(T1.price), extra: fmtSignedPct(T1.gainFrac), extraTone: 'up' },
      { label: 'Next', value: next },
      safety,
    ], { text: `Stop ${fmtSignedPct(-P.riskFrac)}`, tone: 'down' });
  }
  return make('wait', noSetupReason(r), [...watchRows(r), safety], { text: tf });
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

/** The expanded view: plan with every target, entry conditions, full safety checklist, data age. */
export function expandedRows(r: FullResult, ctx: ExpandedContext = {}): Row[] {
  const now = ctx.now ?? Date.now();
  const rows: Row[] = [];
  const P = r.chart?.plan;
  if (P) {
    rows.push({ label: 'Plan', value: r.tfKey ? `${r.tfKey}${r.tfAuto ? ' auto' : ''}` : '', head: true });
    rows.push({ label: 'Entry price', value: fmtNum(P.entry) });
    rows.push({ label: 'Stop', value: fmtNum(P.sl), extra: fmtSignedPct(-P.riskFrac), extraTone: 'down' });
    if (P.slTooFar) rows.push({ label: 'Stop distance', value: `Over ${+(P.maxSlFrac * 100).toFixed(2)}%`, valueTone: 'wait' });
    rows.push({ label: '1R with costs', value: fmtSignedPct(-P.netRiskFrac), valueTone: 'down' });
    for (const t of P.targets) {
      rows.push({ label: `T${t.n} ${+(t.r.toFixed(2))}R ${pct(t.frac)}`, value: fmtNum(t.price), extra: fitPct(t.gainFrac), extraTone: 'up' });
    }
    rows.push({ label: 'Stop after T1', value: fmtNum(P.breakeven), extra: fmtSignedPct(P.roundTrip) });
    const k = trailK(P, r.chart?.info?.rsi);
    rows.push({ label: 'Trail stop', value: `${k} ATR${k !== P.trailAtrMult ? ' RSI hot' : ''}`, extra: fmtSignedPct(-(k * P.atr) / P.entry), extraTone: 'down' });
    rows.push({ label: `Moonbag ${pct(P.moonbagFrac)}`, value: 'Stop high', extra: fmtSignedPct(-P.moonbagDrawdown, 0), extraTone: 'down' });
    rows.push({ label: 'Time stop', value: `${P.timeStopBars} bars` });
  }
  const sig = r.chart?.signal;
  if (sig) {
    const c = sig.conditions;
    const yn = (ok: boolean, yes: string, no: string): Pick<Row, 'value' | 'valueTone'> => (ok ? { value: yes } : { value: no, valueTone: 'muted' });
    rows.push({ label: 'Signal', value: '', head: true });
    rows.push({ label: 'Trend', ...yn(c.trend, 'Up', 'No') });
    rows.push({ label: 'Pullback', ...yn(c.touch, 'Touched', 'No') });
    rows.push({ label: 'Pullback volume', ...yn(c.lowVolPullback, 'Low', 'High') });
    rows.push({ label: 'Last bar', ...yn(c.green, 'Green', 'Red') });
    const rsi = r.chart?.info?.rsi;
    if (rsi != null && Number.isFinite(rsi)) rows.push({ label: 'RSI 14', value: rsi.toFixed(0), valueTone: rsi > 80 ? 'wait' : undefined });
    for (const w of [...sig.waitShort, ...(r.mflagShort ?? [])]) rows.push({ label: 'Wait', value: w, labelTone: 'wait' });
  }
  rows.push({ label: 'Safety', value: '', head: true });
  for (const c of r.safety) {
    rows.push({ label: c.ui?.name ?? c.label, value: c.ui?.value ?? c.status, valueTone: toneOf(c), labelTone: c.status === 'fail' ? 'down' : undefined });
  }
  rows.push({ label: 'Data', value: '', head: true });
  const age = (t?: number) => (typeof t === 'number' && Number.isFinite(t) ? ageShort(now - t) : '–');
  rows.push({ label: 'Dexscreener', value: age(r.asOf.pair) });
  if (r.asOf.rug !== undefined) rows.push({ label: 'RugCheck', value: age(r.asOf.rug) });
  if (r.asOf.hp !== undefined) rows.push({ label: 'Honeypot.is', value: age(r.asOf.hp) });
  if (r.candleSource) {
    rows.push({ label: `Candles ${r.tfKey ?? ''}`.trim(), value: r.candleSource === 'chart' ? 'Chart' : 'GeckoTerminal', extra: age(r.asOf.candles), extraTone: 'muted' });
  }
  if (r.chartNote) rows.push({ label: 'Chart candles', value: r.chartNote, valueTone: 'muted' });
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
  // average net trade per exit model: 9-piece ladder first, then the baselines
  const short: Record<string, string> = { ladder: 'Ladder 9', ladder3: 'Ladder 3', fixedTp: 'TP 1.5R / 3R', breakout: 'Breakout' };
  for (const x of b.report.results) {
    if (!x.stats.trades) continue;
    rows.push({ label: short[x.key] ?? x.key, value: `${sgn(x.stats.avgPct)}%`, valueTone: tone(x.stats.avgPct), extra: `${sgn(x.stats.avgR)}R`, extraTone: tone(x.stats.avgR) });
  }
  const rnd = b.report.random;
  if (rnd) rows.push({ label: 'Random', value: `${sgn(rnd.meanAvgPct)}%`, valueTone: tone(rnd.meanAvgPct) });
  if (rnd?.beatShare != null) rows.push({ label: 'Random beats it', value: `${Math.round(rnd.beatShare * 100)}%`, valueTone: rnd.beatShare <= 0.1 ? 'up' : 'wait' });
  return rows;
}

const TARGET_LIMIT: Record<OverlaySettings['targets'], number> = { t1: 1, 't1-3': 3, all: 8 };

const LABEL = { showLabel: true, fontsize: 11, horzLabelsAlign: 'right', vertLabelsAlign: 'bottom', linewidth: 1 } as const;

/**
 * Lines for the chart, in the chart's unit, only when the unit is known.
 * Entry: signal arrow, entry, stop, targets. Wait: the Watch zone line, only while price is above it.
 * Every redraw replaces the previous set, so a state change removes lines that no longer apply.
 */
export function chartShapes(r: FullResult, state: State, s: OverlaySettings): ShapeSpec[] {
  const ch = r.chart;
  const f = r.chartScale?.factor;
  if (!s.draw || !ch?.barTime || !f || !(f > 0)) return [];
  if (state === 'wait') return watchShapes(r, ch.barTime, f);
  const P = ch.plan;
  if (state !== 'entry' || !P) return [];
  const t = ch.barTime;
  const label = LABEL;
  const out: ShapeSpec[] = [];
  const low = ch.info?.barLow;
  if (low && low > 0) out.push({ shape: 'arrow_up', time: t, price: low * f, overrides: { arrowColor: TOKENS.up, color: TOKENS.up, showLabel: false } });
  out.push({ shape: 'horizontal_ray', time: t, price: P.entry * f, text: 'Entry', overrides: { ...label, linecolor: TOKENS.muted, textcolor: TOKENS.muted, linestyle: 2 } });
  out.push({ shape: 'horizontal_ray', time: t, price: P.sl * f, text: `Stop ${fmtSignedPct(-P.riskFrac)}`, overrides: { ...label, linecolor: TOKENS.down, textcolor: TOKENS.down, linestyle: 0 } });
  const price = ch.info?.price ?? P.entry;
  for (const tg of P.targets.slice(0, TARGET_LIMIT[s.targets])) {
    if (!(tg.price > price) || !(tg.frac > 0)) continue;
    out.push({ shape: 'horizontal_ray', time: t, price: tg.price * f, text: `T${tg.n} ${fmtSignedPct(tg.gainFrac)}`, overrides: { ...label, linecolor: TOKENS.up, textcolor: TOKENS.up, linestyle: 1 } });
  }
  return out;
}

function watchShapes(r: FullResult, t: number, f: number): ShapeSpec[] {
  const w = watchZone(r);
  const price = r.chart?.info?.price;
  if (!w || !price || !(price > w.price)) return [];
  return [{
    shape: 'horizontal_ray', time: t, price: w.price * f, text: `Watch ${w.line}`,
    overrides: { ...LABEL, linecolor: TOKENS.wait, textcolor: TOKENS.wait, linestyle: 2 },
  }];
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
    const last = t.exits[t.exits.length - 1];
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
