import type { Candle } from './types';

/** GeckoTerminal OHLCV response → candles sorted oldest first.
 *  ohlcv_list is `[ts, o, h, l, c, v]` newest first; bars with no trades are absent. */
export function parseGtOhlcv(json: unknown): Candle[] {
  const list = (json as { data?: { attributes?: { ohlcv_list?: unknown } } })?.data?.attributes?.ohlcv_list;
  if (!Array.isArray(list)) return [];
  const out: Candle[] = [];
  for (const r of list) {
    if (!Array.isArray(r) || r.length < 6) continue;
    const [t, o, h, l, c, v] = r.map(Number);
    if (![t, o, h, l, c, v].every(Number.isFinite)) continue;
    out.push({ t, o, h, l, c, v });
  }
  out.sort((a, b) => a.t - b.t);
  // drop duplicate timestamps (keep the last occurrence)
  return out.filter((x, i) => i === out.length - 1 || out[i + 1].t !== x.t);
}
