import type { DisplayUnit } from './format';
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
  /** no entry when close < close 288 bars ago × floor3d (fell more than 50% in 3 days) */
  floor3d: number;
}
export const ENTRY: EntryParams = { drop3d: 0.87, drop24h: 0.91, bars3d: 288, bars24h: 96, floor3d: 0.5 };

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
  /** also show alerts as Chrome notifications (v0.3 spec §7: off by default) */
  chromeNotify: boolean;
  /** Telegram: warn when the forming bar's RSI reaches 80 (v0.4.6, off by default; stop / floor warnings are always on) */
  earlyRsi: boolean;
  /** Telegram: warn when a watched coin's forming bar reaches Buy below (v0.7.0, on by default) */
  earlyEntry: boolean;
  /** repeat an unanswered Stop / Sell all alert every 15 min, 3 times (v0.8.8, on by default) */
  remindSell: boolean;
  /** show values as market cap (default) or price — stored values stay USD prices */
  displayUnit: DisplayUnit;
  /** side panel colours (side-panel spec §3): follow the system (default) or fixed */
  theme: ThemePref;
}

export type ThemePref = 'system' | 'light' | 'dark';

export interface OverlaySettings {
  /** table background opacity, 0.4–1 */
  opacity: number;
  /** draw lines and arrows on the chart */
  draw: boolean;
}

export const DEFAULT_OVERLAY: OverlaySettings = { opacity: 0.82, draw: true };

export const STOP_PCT = { def: 50, min: 10, max: 90 } as const;
/** trading cost per buy or sell, % (owner, 2 Dec: default 0.5, was 1.5) */
export const COST_PCT = { def: 0.5, min: 0, max: 10, step: 0.1 } as const;
/** a cost in %: clamped to 0–10, rounded to the 0.1 step; null when it isn't a number */
export function costPct(v: unknown): number | null {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN;
  if (!Number.isFinite(n)) return null;
  const clamped = Math.min(COST_PCT.max, Math.max(COST_PCT.min, n));
  return Math.round(clamped * 10) / 10; // the 0.1 step
}

export const DEFAULT_SETTINGS: Settings = {
  costPerLegPct: COST_PCT.def,
  stopPct: STOP_PCT.def,
  scanIntervalMin: 2,
  latencyBars: 0,
  overlay: DEFAULT_OVERLAY,
  chromeNotify: false,
  earlyRsi: false,
  earlyEntry: true,
  remindSell: true,
  displayUnit: 'mcap',
  theme: 'system',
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
    costPerLegPct: costPct(r.costPerLegPct) ?? COST_PCT.def,
    stopPct: num(r.stopPct, STOP_PCT.def, STOP_PCT.min, STOP_PCT.max),
    scanIntervalMin: iv === 1 || iv === 2 || iv === 5 ? iv : DEFAULT_SETTINGS.scanIntervalMin,
    latencyBars: Math.round(num(r.latencyBars, 0, 0, 10)),
    overlay: {
      opacity: num(ov.opacity, DEFAULT_OVERLAY.opacity, 0.4, 1),
      draw: typeof ov.draw === 'boolean' ? ov.draw : DEFAULT_OVERLAY.draw,
    },
    chromeNotify: r.chromeNotify === true,
    earlyRsi: r.earlyRsi === true,
    earlyEntry: r.earlyEntry !== false,
    remindSell: r.remindSell !== false,
    displayUnit: r.displayUnit === 'price' ? 'price' : 'mcap',
    theme: r.theme === 'light' || r.theme === 'dark' ? r.theme : 'system',
  };
}
