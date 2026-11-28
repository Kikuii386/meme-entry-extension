import type { TfKey } from './types';

/** v0.3: one timeframe for everything (no auto TF, no TF choice) */
export const STRATEGY_TF: TfKey = '15m';
export const STRATEGY_TF_SEC = 900;

/** Drop 15m entry (v0.3 spec §2) — fixed, not editable in the UI */
export interface EntryParams {
  /** close ≤ close 288 bars ago × drop3d */
  drop3d: number;
  /** close ≤ close 96 bars ago × drop24h */
  drop24h: number;
  bars3d: number;
  bars24h: number;
}
export const ENTRY: EntryParams = { drop3d: 0.87, drop24h: 0.91, bars3d: 288, bars24h: 96 };

export interface Settings {
  /** trading cost per leg in percent (fee + base slippage) */
  costPerLegPct: number;
  /** stop distance below entry in percent (v0.3 spec §3: default 50, 10–90) */
  stopPct: number;
  scanIntervalMin: 1 | 2 | 5;
  /** backtest: extra bars between signal and fill */
  latencyBars: number;
  /** chart overlay (Dexscreener page) */
  overlay: OverlaySettings;
}

export interface OverlaySettings {
  /** table background opacity, 0.4–1 */
  opacity: number;
  /** draw the signal arrow and entry / stop lines on the chart */
  draw: boolean;
  /** entry / exit markers of the last backtest's trades (off by default) */
  pastTrades: boolean;
}

export const DEFAULT_OVERLAY: OverlaySettings = { opacity: 0.82, draw: true, pastTrades: false };

export const STOP_PCT = { def: 50, min: 10, max: 90 } as const;

export const DEFAULT_SETTINGS: Settings = {
  costPerLegPct: 1.5,
  stopPct: STOP_PCT.def,
  scanIntervalMin: 2,
  latencyBars: 0,
  overlay: DEFAULT_OVERLAY,
};

const num = (v: unknown, d: number, min = -Infinity, max = Infinity): number => {
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : d;
};

/** Merge stored (possibly partial / stale-schema) settings over the defaults; old fields (ladder, TF…) are dropped. */
export function normalizeSettings(raw: unknown): Settings {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Partial<Settings>;
  const iv = Number(r.scanIntervalMin);
  const ov = (r.overlay && typeof r.overlay === 'object' ? r.overlay : {}) as Partial<OverlaySettings>;
  return {
    costPerLegPct: num(r.costPerLegPct, DEFAULT_SETTINGS.costPerLegPct, 0, 50),
    stopPct: num(r.stopPct, STOP_PCT.def, STOP_PCT.min, STOP_PCT.max),
    scanIntervalMin: iv === 1 || iv === 2 || iv === 5 ? iv : DEFAULT_SETTINGS.scanIntervalMin,
    latencyBars: Math.round(num(r.latencyBars, 0, 0, 10)),
    overlay: {
      opacity: num(ov.opacity, DEFAULT_OVERLAY.opacity, 0.4, 1),
      draw: typeof ov.draw === 'boolean' ? ov.draw : DEFAULT_OVERLAY.draw,
      pastTrades: typeof ov.pastTrades === 'boolean' ? ov.pastTrades : DEFAULT_OVERLAY.pastTrades,
    },
  };
}
