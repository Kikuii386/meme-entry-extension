// Replay harness (audit, v0.4.6): walk real GeckoTerminal 15m data bar by bar the way the live code sees it
// (the last 1000 raw bars at each moment, sanitised, the newest one forming) and compare with runBacktest on
// the same bars. Presses are simulated: Entered when the entry alert comes, Sold 10% on each Sell 10% alert,
// Closed on Sell All / Stop Hit.
import { BT_MAX_BARS, runBacktest, type BtConfig } from '../src/core/backtest';
import { candlesFromGt } from '../src/core/candles';
import { liveSeries, sanitizeCandles } from '../src/core/candles';
import { exitEvents, exitStatus, floorPrice, liveWarmup, salesOf, type HeldTrade } from '../src/core/exits';
import { rsiArr } from '../src/core/indicators';
import { analyzeChart, bkkDay } from '../src/core/strategy';
import type { Candle } from '../src/core/types';
import { fixture } from './helpers';

export const B = 900;
/** each replay step reads the data this long after a bar opens — past the close grace, like a scan every 2 minutes */
export const READ = 150;
export const CFG: BtConfig = { tfSec: B, costPerLegFrac: 0.015, latencyBars: 0, stopFrac: 0.5, randomRuns: 1 };

export interface Fx {
  name: string;
  raw: Candle[];
  pair: Record<string, unknown> | null;
}
export function loadFx(name: string): Fx {
  const j = fixture(`gt30d-${name}.json`);
  return { name, raw: candlesFromGt(j), pair: j.pair };
}

/** what live sees at unix time `now`: GeckoTerminal's newest 1000 raw bars that have started */
export const liveView = (raw: Candle[], now: number, limit = 1000) => {
  const seen = raw.filter((x) => x.t <= now);
  return seen.slice(-limit);
};

export interface ExitLog {
  kind: 'sell1' | 'sellAll' | 'stop';
  /** decision bar (the bar whose close triggered it) */
  t: number;
  /** live only: when the scan first saw it (unix s) */
  seenAt?: number;
}
export interface TradeLog {
  signalT: number;
  entryT: number;
  entryPx: number;
  exits: ExitLog[];
  floor: number | null;
}

/** the backtest's trades, as decision bars (fill bar − 1) */
export function backtestLog(raw: Candle[]): { trades: TradeLog[]; bars: Candle[] } {
  const r = runBacktest(raw, CFG);
  const { candles: cs } = sanitizeCandles(raw, B, BT_MAX_BARS);
  const trades = r.results[0].trades.map((tr) => {
    const exits: ExitLog[] = tr.exits
      .filter((l) => l.reason === 'sell' || l.reason === 'sellAll' || l.reason === 'stop' || l.reason === 'gap')
      .map((l) => ({ kind: l.reason === 'sell' ? 'sell1' : l.reason === 'sellAll' ? 'sellAll' : 'stop', t: cs[l.idx - 1].t }) as ExitLog);
    const firstSale = tr.exits.find((l) => l.reason === 'sell');
    return { signalT: cs[tr.signalIdx].t, entryT: cs[tr.entryIdx].t, entryPx: tr.entryPx, exits, floor: firstSale ? floorPrice(tr.entryPx, firstSale.px) : null };
  });
  return { trades, bars: cs };
}

/** the live entry alerts: the day's signal bar the first time the card / scan sees it (one per Bangkok day) */
export function liveEntries(raw: Candle[], from: number, to: number, window = 1000): { t: number; close: number; seenAt: number }[] {
  const out: { t: number; close: number; seenAt: number }[] = [];
  const days = new Set<number>();
  for (let now = from; now <= to; now += B) {
    const view = liveView(raw, now + READ, window);
    if (view.length < 300) continue;
    const a = analyzeChart(view, { nowSec: now + READ, dataAt: now + READ }); // as checkChart: read just now
    const s = a.todaySignal;
    if (!s || days.has(bkkDay(s.t))) continue;
    if (a.stale) continue; // the scan skips stale charts (no alert)
    days.add(bkkDay(s.t));
    out.push({ t: s.t, close: s.close, seenAt: now + READ });
  }
  return out;
}

/**
 * One held trade, live: Entered at `entryPx` during the bar starting at `entryBarT`, then every scan (once a
 * bar, just after it opens) reads the view, presses Sold 10% at `pressPx(event bar)` on each new Sell 10% event,
 * and stops at the first Sell All / Stop Hit.
 */
export function liveTrade(
  raw: Candle[], entryBarT: number, entryPx: number, pressPx: (barT: number, cs: Candle[]) => number, window = 1000, stopFrac = CFG.stopFrac,
): { exits: ExitLog[]; late: ExitLog[]; floor: number | null } {
  const held: HeldTrade = { entry: entryPx, entryT: entryBarT + 60, soldT: [], soldPx: [] };
  const exits: ExitLog[] = [];
  const seen = new Set<string>();
  const last = raw[raw.length - 1].t;
  for (let now = entryBarT + B; now <= last; now += B) {
    const view = liveView(raw, now + READ, window);
    const cs = liveSeries(view, B, now + READ); // as scanHoldings
    if (cs.length < 2) continue;
    const rsi = rsiArr(cs.map((x) => x.c), 14);
    const warmup = liveWarmup(view.length < 1000); // as scanHoldings: a full page is a cut window
    const evs = exitEvents(cs, rsi, held, stopFrac, warmup);
    let done = false;
    for (const ev of evs) {
      const k = `${ev.t}|${ev.kind}`;
      if (seen.has(k)) continue;
      seen.add(k);
      exits.push({ kind: ev.kind, t: ev.t, seenAt: now + READ });
      const s = salesOf(entryPx, held.soldPx!);
      if (ev.kind === 'sell1' && s.n < s.of) {
        const px = pressPx(ev.t, cs);
        held.soldT.push(now + READ);
        held.soldPx!.push(px);
        if (held.soldT.length === 1) held.firstSalePx = px;
      }
      if (ev.kind !== 'sell1') done = true;
    }
    // the status the card shows must agree with the events
    exitStatus(cs, rsi, held, stopFrac, { warmup });
    if (done) break;
    // every part for sale is sold (9 with the capital back, else 10): nothing is ever due again (v0.6.0)
    const s = salesOf(entryPx, held.soldPx!);
    if (s.n >= s.of) break;
  }
  return { exits: exits.map(({ kind, t }) => ({ kind, t })), late: exits.filter((e) => e.seenAt! - (e.t + B) > B), floor: held.soldT.length ? floorPrice(entryPx, held.firstSalePx) : null };
}
