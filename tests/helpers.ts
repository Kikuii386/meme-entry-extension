import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Candle } from '../src/core/types';

export const fixture = <T = any>(name: string): T =>
  JSON.parse(readFileSync(join(process.cwd(), 'tests/fixtures', name), 'utf8'));

/** Build candles from closes; opens default to the previous close, small symmetric wicks. */
export function candlesFrom(
  closes: number[],
  opts: { vol?: number | number[]; t0?: number; step?: number; lows?: Record<number, number> } = {},
): Candle[] {
  const step = opts.step ?? 300;
  const t0 = opts.t0 ?? 1_700_000_000;
  return closes.map((c, i) => {
    const o = i === 0 ? c : closes[i - 1];
    const v = Array.isArray(opts.vol) ? opts.vol[i] : (opts.vol ?? 100);
    const l = opts.lows?.[i] ?? Math.min(o, c) * 0.998;
    return { t: t0 + i * step, o, h: Math.max(o, c) * 1.002, l, c, v };
  });
}

/** a unix time at 00:00 Asia/Bangkok (UTC+7) */
export const BKK_T0 = 1_699_981_200; // 2023-11-15 00:00 +07:00
export const STEP15 = 900;

/**
 * 15m candles from 00:00 Bangkok: `n` bars, gently choppy around 1.0, then the last closed bar
 * (n − 2) drops to `drop` × the earlier level — the canonical Drop 15m signal on a fresh day.
 * Bar n − 1 is the still-forming candle. `drop: null` = no drop (a Wait chart).
 */
export function dropSeries(opts: { n?: number; drop?: number | null; t0?: number } = {}): Candle[] {
  const n = opts.n ?? 400;
  const drop = opts.drop === undefined ? 0.85 : opts.drop;
  const closes: number[] = [];
  for (let i = 0; i < n - 2; i++) closes.push(1 + (i % 2 === 0 ? 0.002 : -0.002));
  const last = drop == null ? 1 : drop;
  closes.push(last, last * 1.001);
  return candlesFrom(closes, { step: STEP15, t0: opts.t0 ?? BKK_T0 });
}

/** 15m candles from 00:00 Bangkok swinging ±30% over 5 days — Drop 15m signals on many days (backtests) */
export function swingSeries(n = 2000): Candle[] {
  const closes = Array.from({ length: n }, (_, i) => 1 + 0.3 * Math.sin((2 * Math.PI * i) / 480) + (i % 2 ? 0.003 : -0.003));
  return candlesFrom(closes, { step: STEP15, t0: BKK_T0 });
}

/** Drop signal at index n−2 of dropSeries(), followed by scripted bars (the first one is the entry bar) */
export function scenario(after: Omit<Candle, 't'>[]): Candle[] {
  const base = dropSeries();
  base.pop(); // drop the forming bar; the entry bar is the first scripted one
  const t0 = base[base.length - 1].t;
  const out = [...base, ...after.map((b, k) => ({ ...b, t: t0 + (k + 1) * STEP15 }))];
  out.push({ ...out[out.length - 1], t: out[out.length - 1].t + STEP15 }); // trailing "forming" bar
  return out;
}
/** close of the signal bar in dropSeries() */
export const lastClose = () => { const b = dropSeries(); return b[b.length - 2].c; };
export const bar = (o: number, h: number, l: number, c: number): Omit<Candle, 't'> => ({ o, h, l, c, v: 100 });
