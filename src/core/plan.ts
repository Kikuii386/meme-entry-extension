import type { StrategyParams } from './settings';

export interface LadderPlan {
  entry: number;
  sl: number;
  /** (entry − sl) / entry */
  riskFrac: number;
  /** round-trip cost as a fraction (2 × cost per leg) */
  roundTrip: number;
  /** loss on the whole position if SL is hit, as a fraction incl. costs — this is "1R" */
  netRiskFrac: number;
  stage1R: number;
  stage1: { price: number; gainFrac: number; frac: number };
  /** null when stage 1 is already further than stage2Gain */
  stage2: { price: number; gainFrac: number; frac: number } | null;
  /** SL after stage 1: entry × (1 + round trip) */
  breakeven: number;
  trailAtrMult: number;
  atr: number;
  timeStopBars: number;
  /** SL is further than maxSlFrac — warning only, the SL is never moved */
  slTooFar: boolean;
  maxSlFrac: number;
}

/**
 * Hybrid ladder exits (SPEC §5).
 *  SL      = min(zoneLow × (1 − zoneBuffer), entry − slAtrMult × ATR)
 *  1R      = net loss at SL = riskFrac + roundTrip
 *  stage 1 = price where the net gain (after round trip) equals stage1R × 1R
 *  stage 2 = entry × (1 + stage2Gain), skipped if stage 1 is further
 *  runner  = trailing highestClose − trailAtrMult × ATR, no cap
 */
export function ladderPlan(
  entry: number,
  zoneLow: number,
  atr: number,
  tfSec: number,
  costPerLegFrac: number,
  p: StrategyParams,
): LadderPlan {
  if (!(entry > 0) || !Number.isFinite(entry)) throw new RangeError(`ladderPlan: entry ต้องเป็นราคา > 0 (ได้ ${entry})`);
  // numeric guards: a missing/NaN ATR or zone falls back to the fixed-% SL below
  if (!(atr >= 0) || !Number.isFinite(atr)) atr = 0;
  if (!(zoneLow > 0) || !Number.isFinite(zoneLow)) zoneLow = entry;
  if (!(tfSec > 0)) tfSec = 300;
  let sl = Math.min(zoneLow * (1 - p.zoneBuffer), entry - p.slAtrMult * atr);
  if (!(sl < entry) || !(sl > 0)) sl = entry * (1 - Math.min(0.15, p.maxSlFrac)); // degenerate ATR / zone
  const riskFrac = (entry - sl) / entry;
  const roundTrip = 2 * costPerLegFrac;
  const netRiskFrac = riskFrac + roundTrip;
  const s1Gain = roundTrip + p.stage1R * netRiskFrac;
  const stage1 = { price: entry * (1 + s1Gain), gainFrac: s1Gain, frac: p.stage1Frac };
  const stage2 = s1Gain < p.stage2Gain ? { price: entry * (1 + p.stage2Gain), gainFrac: p.stage2Gain, frac: p.stage2Frac } : null;
  const slTooFar = riskFrac > p.maxSlFrac;
  return {
    entry,
    sl,
    riskFrac,
    roundTrip,
    netRiskFrac,
    stage1R: p.stage1R,
    stage1,
    stage2,
    breakeven: entry * (1 + roundTrip),
    trailAtrMult: p.trailAtrMult,
    atr,
    timeStopBars: Math.max(1, Math.ceil((p.timeStopHours * 3600) / tfSec)),
    slTooFar,
    maxSlFrac: p.maxSlFrac,
  };
}
