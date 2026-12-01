import { gtOhlcvResponse } from './schemas';
import type { Candle } from './types';
import { parse, type Infer } from './validate';

/** Validated GeckoTerminal OHLCV → candles sorted oldest first (rows are `[ts, o, h, l, c, v]`, newest first). */
export function candlesFromGt(j: Infer<typeof gtOhlcvResponse>): Candle[] {
  const out = j.data.attributes.ohlcv_list.map(([t, o, h, l, c, v]) => ({ t, o, h, l, c, v }));
  out.sort((a, b) => a.t - b.t);
  return out;
}

/** Raw GeckoTerminal JSON → candles. Throws SchemaError when the response has the wrong shape. */
export function parseGtOhlcv(json: unknown): Candle[] {
  return candlesFromGt(parse('GeckoTerminal', gtOhlcvResponse, json));
}

export interface CandleQuality {
  /** bars dropped as invalid (non-finite, ≤ 0 price, negative volume, duplicate time) */
  dropped: number;
  /** flat zero-volume bars inserted where the API had no bar (no trades in that interval) */
  filled: number;
  /** filled / total after cleaning */
  gapRatio: number;
}

/** a chart with more than this share of filled bars is too thin to trust (→ ❔, at most 🟡) */
export const MAX_GAP_RATIO = 0.25;
const MAX_BARS = 2000;

/**
 * Make candles safe for the indicators:
 *  - drop bars with non-finite values, prices ≤ 0 or negative volume; fix high/low to contain open/close
 *  - sort by time and keep the last bar of duplicate timestamps
 *  - fill missing intervals with flat bars at the previous close and zero volume
 *    (GeckoTerminal omits bars with no trades — skipping them would warp EMA/ATR and the time stop)
 *  - keep at most the last `maxBars` bars (2000; the backtest keeps 31 days of 15m)
 */
export function sanitizeCandles(cs: readonly Candle[], tfSec: number, maxBars = MAX_BARS): { candles: Candle[]; quality: CandleQuality } {
  let dropped = 0;
  const ok: Candle[] = [];
  for (const x of cs) {
    const vals = [x?.t, x?.o, x?.h, x?.l, x?.c, x?.v];
    if (!vals.every((v) => typeof v === 'number' && Number.isFinite(v)) || x.o <= 0 || x.h <= 0 || x.l <= 0 || x.c <= 0 || x.v < 0) {
      dropped++;
      continue;
    }
    const h = Math.max(x.h, x.o, x.c, x.l);
    const l = Math.min(x.l, x.o, x.c, x.h);
    ok.push({ t: x.t, o: x.o, h, l, c: x.c, v: x.v });
  }
  ok.sort((a, b) => a.t - b.t);
  const uniq: Candle[] = [];
  for (const x of ok) {
    if (uniq.length && uniq[uniq.length - 1].t === x.t) {
      uniq[uniq.length - 1] = x;
      dropped++;
    } else uniq.push(x);
  }
  const out: Candle[] = [];
  const isFill: boolean[] = [];
  const step = tfSec > 0 && Number.isFinite(tfSec) ? tfSec : 0;
  for (const x of uniq) {
    const prev = out[out.length - 1];
    if (prev && step) {
      const missing = Math.min(maxBars, Math.round((x.t - prev.t) / step) - 1);
      for (let k = 1; k <= missing; k++) {
        out.push({ t: prev.t + k * step, o: prev.c, h: prev.c, l: prev.c, c: prev.c, v: 0 });
        isFill.push(true);
      }
    }
    out.push(x);
    isFill.push(false);
  }
  const from = Math.max(0, out.length - maxBars);
  const candles = out.slice(from);
  const filled = isFill.slice(from).filter(Boolean).length;
  return { candles, quality: { dropped, filled, gapRatio: candles.length ? filled / candles.length : 0 } };
}
