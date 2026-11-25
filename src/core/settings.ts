import type { TfSetting } from './types';

/** One rung of the exit ladder: sell `frac` of the position at a net gain of `r` × R. */
export interface Rung {
  r: number;
  frac: number;
}

/** Pullback Ladder parameters. All values are starting points for testing (SPEC §5). */
export interface StrategyParams {
  /** SL = min(zoneLow × (1 − zoneBuffer), entry − slAtrMult × ATR) */
  slAtrMult: number;
  zoneBuffer: number;
  /** warn when SL is further than this fraction (the SL itself is never moved) */
  maxSlFrac: number;
  /** T1…T8: R = SL distance + round-trip cost; targets are net gains after costs */
  ladder: Rung[];
  /** kept after the ladder stop; exits only on its own stop */
  moonbagFrac: number;
  /** moonbag stop = highest close × (1 − moonbagDrawdown) */
  moonbagDrawdown: number;
  /** after T1, unsold rungs trail max(breakeven, highestClose − k × ATR) */
  trailAtrMult: number;
  /** k when RSI(14) > hotRsi */
  trailAtrMultHot: number;
  hotRsi: number;
  /** exit if T1 is not reached within this many hours (converted to bars) */
  timeStopHours: number;
  /** pullback "touch" tolerance above max(EMA20, VWAP) */
  zoneTolerance: number;
}

export const RUNGS = 8;

/** fractions + moonbag must add up to 100% */
export function ladderSum(ladder: Rung[], moonbagFrac: number): number {
  return ladder.reduce((a, x) => a + x.frac, 0) + moonbagFrac;
}

/** Why a ladder can't be used (null = fine): 8 rungs, R rising, each % ≥ 0, total = 100%. */
export function ladderProblem(ladder: Rung[], moonbagFrac: number): string | null {
  if (ladder.length !== RUNGS) return `ต้องมี ${RUNGS} ท่อน`;
  if (ladder.some((x) => !Number.isFinite(x.r) || !Number.isFinite(x.frac))) return 'มีค่าที่ไม่ใช่ตัวเลข';
  if (ladder.some((x) => x.frac < 0) || moonbagFrac < 0) return '% ต้องไม่ติดลบ';
  if (ladder.some((x, i) => x.r <= 0 || (i > 0 && x.r <= ladder[i - 1].r))) return 'เป้า R ต้องมากกว่า 0 และเพิ่มขึ้นทีละท่อน';
  const sum = ladderSum(ladder, moonbagFrac);
  if (Math.abs(sum - 1) > 1e-6) return `ผลรวมต้อง = 100% (ตอนนี้ ${+(sum * 100).toFixed(2)}%)`;
  return null;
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
  /** entry / exit markers of the last backtest's trades (off by default) */
  pastTrades: boolean;
}

export const DEFAULT_OVERLAY: OverlaySettings = { opacity: 0.82, draw: true, targets: 't1-3', pastTrades: false };

export const DEFAULT_LADDER: Rung[] = [
  { r: 1.5, frac: 0.2 },
  { r: 2.5, frac: 0.1 },
  { r: 4, frac: 0.1 },
  { r: 6, frac: 0.1 },
  { r: 9, frac: 0.1 },
  { r: 12, frac: 0.1 },
  { r: 18, frac: 0.1 },
  { r: 25, frac: 0.1 },
];

export const DEFAULT_STRATEGY: StrategyParams = {
  slAtrMult: 1.5,
  zoneBuffer: 0.01,
  maxSlFrac: 0.3,
  ladder: DEFAULT_LADDER,
  moonbagFrac: 0.1,
  moonbagDrawdown: 0.5,
  trailAtrMult: 3,
  trailAtrMultHot: 2,
  hotRsi: 85,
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
      ...normalizeLadder(s.ladder, s.moonbagFrac),
      moonbagDrawdown: num(s.moonbagDrawdown, d.moonbagDrawdown, 0.05, 0.95),
      trailAtrMult: num(s.trailAtrMult, d.trailAtrMult, 0.1, 50),
      trailAtrMultHot: num(s.trailAtrMultHot, d.trailAtrMultHot, 0.1, 50),
      hotRsi: num(s.hotRsi, d.hotRsi, 50, 100),
      timeStopHours: num(s.timeStopHours, d.timeStopHours, 0.1, 24 * 30),
      zoneTolerance: num(s.zoneTolerance, d.zoneTolerance, 0, 0.5),
    },
    overlay: {
      opacity: num(ov.opacity, DEFAULT_OVERLAY.opacity, 0.4, 1),
      draw: typeof ov.draw === 'boolean' ? ov.draw : DEFAULT_OVERLAY.draw,
      targets: targets.includes(ov.targets as TargetsDrawn) ? (ov.targets as TargetsDrawn) : DEFAULT_OVERLAY.targets,
      pastTrades: typeof ov.pastTrades === 'boolean' ? ov.pastTrades : DEFAULT_OVERLAY.pastTrades,
    },
  };
}

/** A stored ladder that isn't valid (wrong length, R not rising, total ≠ 100%) falls back to the default. */
export function normalizeLadder(raw: unknown, moonbag: unknown): { ladder: Rung[]; moonbagFrac: number } {
  if (!Array.isArray(raw)) return { ladder: DEFAULT_LADDER, moonbagFrac: DEFAULT_STRATEGY.moonbagFrac };
  const ladder = raw.map((x) => {
    const o = (x && typeof x === 'object' ? x : {}) as Partial<Rung>;
    return { r: Number(o.r), frac: Number(o.frac) };
  });
  const mb = Number(moonbag);
  return ladderProblem(ladder, mb) ? { ladder: DEFAULT_LADDER, moonbagFrac: DEFAULT_STRATEGY.moonbagFrac } : { ladder, moonbagFrac: mb };
}
