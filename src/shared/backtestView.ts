// The backtest page in the popup (v0.3 spec §9): the summary the spec asks for, the baseline
// ("enter once a day without a condition, same exits"), the verdict, and the limitations —
// survivorship first. Plain rows, no emoji.
import { DROP_BEST, MIN_TRADES, type BacktestReport, type BtStats } from '../core/backtest';
import { LIMITATIONS } from '../core/safety';
import type { TfKey } from '../core/types';
import { h } from './dom';

export interface SavedBacktest {
  at: number;
  symbol: string;
  chain: string;
  pair: string;
  tfKey: TfKey;
  latencyBars: number;
  report: BacktestReport;
}

const sgn = (x: number, d = 1) => `${x > 0 ? '+' : x < 0 ? '−' : ''}${Math.abs(x).toFixed(d)}%`;
const tone = (x: number) => (x > 0 ? 'up' : x < 0 ? 'down' : '');
const REASON: Record<string, string> = { sell: '1/10', sellAll: 'sell all', stop: 'stop', gap: 'gap', eod: 'open', moonbag: 'moonbag' };

/** label / value rows of the summary (also used by tests) */
export function summaryRows(r: BacktestReport): [string, string, string?][] {
  const s: BtStats = r.results[0].stats;
  const rows: [string, string, string?][] = [['Trades', String(s.trades), s.trades < MIN_TRADES ? 'wait' : undefined]];
  if (!s.trades) return rows;
  rows.push(['Average', sgn(s.avgPct), tone(s.avgPct)]);
  rows.push(['Median', sgn(s.medianPct), tone(s.medianPct)]);
  rows.push(['Winners', `${Math.round(s.winRate * 100)}%`]);
  rows.push(['Profit / loss', s.profitFactor == null ? 'No losses' : s.profitFactor.toFixed(2)]);
  rows.push([`Without best ${DROP_BEST}`, s.avgEx5Pct == null ? '–' : sgn(s.avgEx5Pct), s.avgEx5Pct == null ? undefined : tone(s.avgEx5Pct)]);
  const b = r.random;
  if (b) {
    rows.push(['Baseline', sgn(b.meanAvgPct), tone(b.meanAvgPct)]);
    if (b.beatShare != null) rows.push(['Baseline beats it', `${Math.round(b.beatShare * 100)}%`, b.beatShare <= 0.1 ? 'up' : 'wait']);
  }
  return rows;
}

export function renderBacktest(b: SavedBacktest): HTMLElement {
  const r = b.report;
  const day = (t: number) => new Date(t * 1000).toLocaleString('en-GB', { dateStyle: 'short', timeStyle: 'short' });
  const trades = r.results[0].trades;
  return h('div', null,
    h('p', null, `${b.symbol}  ${b.tfKey}  ${r.bars} bars`),
    h('p', { class: 'note' }, `${day(r.from)} – ${day(r.to)}  cost ${r.legCostPct.toFixed(1)}% per leg`),
    h('div', { class: 'kv line' }, summaryRows(r).flatMap(([k, v, t]) => [h('span', null, k), h('span', { class: t ?? '' }, v)])),
    r.random ? h('p', { class: 'note' }, `Baseline = enter once a day at a random bar, same exits (${r.random.runs} runs)`) : null,
    h('p', { class: 'line' }, r.verdict),
    h('p', { class: 'sec' }, 'Limits'),
    h('ul', { class: 'note' }, [LIMITATIONS[0], ...r.warnings.filter((w) => !/survivorship/.test(w))].map((w) => h('li', null, w))),
    trades.length
      ? h('table', { class: 'line' }, trades.slice(-30).reverse().map((t) => h('tr', null,
        h('td', null, day(t.entryT)),
        h('td', { class: 'muted' }, t.exits.filter((x) => x.reason !== 'moonbag').map((x) => REASON[x.reason] ?? x.reason).join(' ')),
        h('td', { class: `v ${tone(t.ret)}` }, sgn(t.ret * 100)))))
      : null,
    h('p', { class: 'note line' }, `Run ${new Date(b.at).toLocaleString('en-GB')}`),
  );
}
