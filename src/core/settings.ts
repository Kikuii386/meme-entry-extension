import type { TfSetting } from './types';

/** Pullback Ladder parameters. All values are starting points for testing (SPEC §5). */
export interface StrategyParams {
  /** SL = min(zoneLow × (1 − zoneBuffer), entry − slAtrMult × ATR) */
  slAtrMult: number;
  zoneBuffer: number;
  /** warn when SL is further than this fraction (the SL itself is never moved) */
  maxSlFrac: number;
  /** stage 1: sell stage1Frac at stage1R × R, measured after round-trip costs */
  stage1R: number;
  stage1Frac: number;
  /** stage 2: sell stage2Frac at +stage2Frac (skipped if stage 1 is already further) */
  stage2Gain: number;
  stage2Frac: number;
  /** runner trails highestClose − trailAtrMult × ATR */
  trailAtrMult: number;
  /** exit if stage 1 is not reached within this many hours (converted to bars) */
  timeStopHours: number;
  /** pullback "touch" tolerance above max(EMA20, VWAP) */
  zoneTolerance: number;
}

export interface Settings {
  /** trading cost per leg in percent (fee + base slippage) */
  costPerLegPct: number;
  tf: TfSetting;
  scanIntervalMin: 1 | 2 | 5;
  /** backtest: extra bars between signal and fill */
  latencyBars: number;
  strategy: StrategyParams;
  /** chart overlay (Dexscreener page) */
  overlay: OverlaySettings;
}

export type TargetsDrawn = 't1' | 't1-3' | 'all';
export interface OverlaySettings {
  /** table background opacity, 0.4–1 */
  opacity: number;
  /** draw the signal arrow and entry / stop / target lines on the chart */
  draw: boolean;
  targets: TargetsDrawn;
}

export const DEFAULT_OVERLAY: OverlaySettings = { opacity: 0.82, draw: true, targets: 't1-3' };

export const DEFAULT_STRATEGY: StrategyParams = {
  slAtrMult: 1.5,
  zoneBuffer: 0.01,
  maxSlFrac: 0.3,
  stage1R: 1.5,
  stage1Frac: 1 / 3,
  stage2Gain: 0.3,
  stage2Frac: 1 / 3,
  trailAtrMult: 3,
  timeStopHours: 24,
  zoneTolerance: 0.015,
};

export const DEFAULT_SETTINGS: Settings = {
  costPerLegPct: 1.5,
  tf: 'auto',
  scanIntervalMin: 2,
  latencyBars: 0,
  strategy: DEFAULT_STRATEGY,
  overlay: DEFAULT_OVERLAY,
};

const num = (v: unknown, d: number, min = -Infinity, max = Infinity): number => {
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : d;
};

/** Merge stored (possibly partial / stale-schema) settings over the defaults. */
export function normalizeSettings(raw: unknown): Settings {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Partial<Settings>;
  const s = (r.strategy && typeof r.strategy === 'object' ? r.strategy : {}) as Partial<StrategyParams>;
  const d = DEFAULT_STRATEGY;
  const tfs: TfSetting[] = ['auto', '1m', '5m', '15m', '1h', '4h'];
  const iv = Number(r.scanIntervalMin);
  const ov = (r.overlay && typeof r.overlay === 'object' ? r.overlay : {}) as Partial<OverlaySettings>;
  const targets: TargetsDrawn[] = ['t1', 't1-3', 'all'];
  return {
    costPerLegPct: num(r.costPerLegPct, DEFAULT_SETTINGS.costPerLegPct, 0, 50),
    tf: tfs.includes(r.tf as TfSetting) ? (r.tf as TfSetting) : 'auto',
    scanIntervalMin: iv === 1 || iv === 2 || iv === 5 ? iv : DEFAULT_SETTINGS.scanIntervalMin,
    latencyBars: Math.round(num(r.latencyBars, 0, 0, 10)),
    strategy: {
      slAtrMult: num(s.slAtrMult, d.slAtrMult, 0, 20),
      zoneBuffer: num(s.zoneBuffer, d.zoneBuffer, 0, 0.5),
      maxSlFrac: num(s.maxSlFrac, d.maxSlFrac, 0.01, 0.99),
      stage1R: num(s.stage1R, d.stage1R, 0.1, 50),
      stage1Frac: num(s.stage1Frac, d.stage1Frac, 0, 1),
      stage2Gain: num(s.stage2Gain, d.stage2Gain, 0.01, 100),
      stage2Frac: num(s.stage2Frac, d.stage2Frac, 0, 1),
      trailAtrMult: num(s.trailAtrMult, d.trailAtrMult, 0.1, 50),
      timeStopHours: num(s.timeStopHours, d.timeStopHours, 0.1, 24 * 30),
      zoneTolerance: num(s.zoneTolerance, d.zoneTolerance, 0, 0.5),
    },
    overlay: {
      opacity: num(ov.opacity, DEFAULT_OVERLAY.opacity, 0.4, 1),
      draw: typeof ov.draw === 'boolean' ? ov.draw : DEFAULT_OVERLAY.draw,
      targets: targets.includes(ov.targets as TargetsDrawn) ? (ov.targets as TargetsDrawn) : DEFAULT_OVERLAY.targets,
    },
  };
}
