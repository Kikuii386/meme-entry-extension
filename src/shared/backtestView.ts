// The saved backtest (lastBacktest) and the summary rows the chart card shows (v0.3 spec §9).
// The side panel draws its own Backtest page (src/sidepanel/pages/backtest.ts).
import { DROP_BEST, EX5_MIN_TRADES, MIN_TRADES, type BacktestReport, type BtStats } from '../core/backtest';
import type { TfKey } from '../core/types';

export interface SavedBacktest {
  at: number;
  symbol: string;
  chain: string;
  pair: string;
  tfKey: TfKey;
  latencyBars: number;
  report: BacktestReport;
  /** where the bars came from (v0.4.5); missing on older saves = GeckoTerminal */
  source?: 'chart' | 'geckoterminal';
  /** why the chart's bars were not used ('interval' = chart not on 15m) */
  chartMiss?: string;
}

const sgn = (x: number, d = 1) => `${x > 0 ? '+' : x < 0 ? '−' : ''}${Math.abs(x).toFixed(d)}%`;
const tone = (x: number) => (x > 0 ? 'up' : x < 0 ? 'down' : '');

/** label / value rows of the summary (also used by tests) */
export function summaryRows(r: BacktestReport): [string, string, string?][] {
  const s: BtStats = r.results[0].stats;
  const rows: [string, string, string?][] = [['Trades', String(s.trades), s.trades < MIN_TRADES ? 'wait' : undefined]];
  if (!s.trades) return rows;
  rows.push(['Average', sgn(s.avgPct), tone(s.avgPct)]);
  rows.push(['Median', sgn(s.medianPct), tone(s.medianPct)]);
  rows.push(['Winners', `${Math.round(s.winRate * 100)}%`]);
  rows.push(['Profit / loss', s.profitFactor == null ? 'No losses' : s.profitFactor.toFixed(2)]);
  // only from 20 trades (with 10 it drops half of them — owner, 1 Dec)
  if (s.trades >= EX5_MIN_TRADES) rows.push([`Without best ${DROP_BEST}`, s.avgEx5Pct == null ? '–' : sgn(s.avgEx5Pct), s.avgEx5Pct == null ? undefined : tone(s.avgEx5Pct)]);
  const b = r.random;
  if (b) {
    rows.push(['Baseline', sgn(b.meanAvgPct), tone(b.meanAvgPct)]);
    if (b.beatShare != null) rows.push(['Baseline beats it', `${Math.round(b.beatShare * 100)}%`, b.beatShare <= 0.1 ? 'up' : 'wait']);
  }
  return rows;
}
