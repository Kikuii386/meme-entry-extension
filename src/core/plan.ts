import type { StrategyParams } from './settings';

export interface Target {
  /** 1…8 */
  n: number;
  r: number;
  price: number;
  /** gross price move from entry; the net gain after round-trip costs is r × R */
  gainFrac: number;
  /** share of the position sold here */
  frac: number;
}

export interface LadderPlan {
  entry: number;
  sl: number;
  /** (entry − sl) / entry */
  riskFrac: number;
  /** round-trip cost as a fraction (2 × cost per leg) */
  roundTrip: number;
  /** loss on the whole position if SL is hit, as a fraction incl. costs — this is "1R" */
  netRiskFrac: number;
  /** T1…T8 */
  targets: Target[];
  /** SL after T1 for every unsold piece: entry × (1 + round trip) */
  breakeven: number;
  /** rungs 2–8 after T1: max(breakeven, highestClose − k × ATR), k = trailAtrMult or trailAtrMultHot when RSI > hotRsi */
  trailAtrMult: number;
  trailAtrMultHot: number;
  hotRsi: number;
  atr: number;
  moonbagFrac: number;
  /** moonbag stop = highest close × (1 − moonbagDrawdown) */
  moonbagDrawdown: number;
  timeStopBars: number;
  /** SL is further than maxSlFrac — warning only, the SL is never moved */
  slTooFar: boolean;
  maxSlFrac: number;
}

/** Price move from entry that nets `r` × R after the round-trip cost. */
export const targetGain = (r: number, roundTrip: number, netRiskFrac: number) => roundTrip + r * netRiskFrac;

/**
 * 9-piece R ladder (SPEC §5).
 *  SL      = min(zoneLow × (1 − zoneBuffer), entry − slAtrMult × ATR)
 *  1R      = net loss at SL = riskFrac + roundTrip
 *  T1…T8   = price where the net gain (after round trip) equals r × 1R; sell each rung's %
 *  after T1: SL = breakeven; unsold rungs trail max(breakeven, highestClose − k × ATR)
 *  moonbag = the rest; its own stop at highestClose × (1 − moonbagDrawdown)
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
  const targets = p.ladder.map((x, i) => {
    const gainFrac = targetGain(x.r, roundTrip, netRiskFrac);
    return { n: i + 1, r: x.r, price: entry * (1 + gainFrac), gainFrac, frac: x.frac };
  });
  return {
    entry,
    sl,
    riskFrac,
    roundTrip,
    netRiskFrac,
    targets,
    breakeven: entry * (1 + roundTrip),
    trailAtrMult: p.trailAtrMult,
    trailAtrMultHot: p.trailAtrMultHot,
    hotRsi: p.hotRsi,
    atr,
    moonbagFrac: p.moonbagFrac,
    moonbagDrawdown: p.moonbagDrawdown,
    timeStopBars: Math.max(1, Math.ceil((p.timeStopHours * 3600) / tfSec)),
    slTooFar: riskFrac > p.maxSlFrac,
    maxSlFrac: p.maxSlFrac,
  };
}

/** The trail multiplier that applies at an RSI reading. */
export const trailK = (p: Pick<LadderPlan, 'trailAtrMult' | 'trailAtrMultHot' | 'hotRsi'>, rsi: number | null | undefined) =>
  rsi != null && rsi > p.hotRsi ? p.trailAtrMultHot : p.trailAtrMult;
