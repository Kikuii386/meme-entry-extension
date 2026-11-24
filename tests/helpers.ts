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

/**
 * A choppy uptrend (+3% / −1.5% alternating) followed by a 3-bar low-volume
 * pullback and a green bar — the canonical Pullback Ladder setup at index n−2.
 * The final bar is the still-forming candle.
 */
export function pullbackSeries(): Candle[] {
  const closes: number[] = [];
  let p = 1;
  for (let k = 0; k < 40; k++) {
    p *= k % 2 === 0 ? 1.03 : 0.985;
    closes.push(p);
  }
  // pullback: three red bars
  for (let k = 0; k < 3; k++) {
    p *= 0.985;
    closes.push(p);
  }
  p *= 1.02; // green signal bar (index n-2)
  closes.push(p);
  closes.push(p * 1.002); // forming bar
  const n = closes.length;
  const vol = closes.map((_, i) => (i >= n - 5 && i <= n - 3 ? 60 : 100));
  return candlesFrom(closes, { vol });
}

/** pullback setup at index n−2 of pullbackSeries(), followed by scripted bars (the first one is the entry bar) */
export function scenario(after: Omit<Candle, 't'>[]): Candle[] {
  const base = pullbackSeries();
  base.pop(); // drop the forming bar; the entry bar is the first scripted one
  const t0 = base[base.length - 1].t;
  const out = [...base, ...after.map((b, k) => ({ ...b, t: t0 + (k + 1) * 300 }))];
  out.push({ ...out[out.length - 1], t: out[out.length - 1].t + 300 }); // trailing "forming" bar
  return out;
}
/** close of the signal bar in pullbackSeries() */
export const lastClose = () => { const b = pullbackSeries(); return b[b.length - 2].c; };
export const bar = (o: number, h: number, l: number, c: number): Omit<Candle, 't'> => ({ o, h, l, c, v: 100 });
