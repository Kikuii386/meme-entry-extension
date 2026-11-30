// Alert texts (v0.3 spec §7) — plain text, no emoji, no middle dot. Every message about a bar carries
// the bar time (HH:MM, Asia/Bangkok) so it can be matched with the arrows on the chart.

import { fmtSignedPct, fmtValue, type DisplayUnit } from '../core/format';
import { stopPrice } from '../core/exits';
import { bkkClock } from '../core/strategy';

const CHAIN_NAME: Record<string, string> = {
  solana: 'Solana', ethereum: 'Ethereum', base: 'Base', bsc: 'BSC', tron: 'Tron', arbitrum: 'Arbitrum', polygon: 'Polygon',
  avalanche: 'Avalanche', ton: 'TON', sui: 'Sui', optimism: 'Optimism', blast: 'Blast', sonic: 'Sonic', abstract: 'Abstract',
  unichain: 'Unichain', hyperevm: 'HyperEVM', monad: 'Monad',
};
export const chainName = (id: string) => CHAIN_NAME[id] ?? id;
export const pairLink = (chain: string, pair: string) => `https://dexscreener.com/${encodeURIComponent(chain)}/${encodeURIComponent(pair)}`;

const stopPct = (stopFrac: number) => fmtSignedPct(-stopFrac, 0);

/** how values are written: market cap when the unit is 'mcap' and the supply is known, the price otherwise */
export interface ValueOpts {
  supply?: number | null;
  unit: DisplayUnit;
}
const PRICE: ValueOpts = { unit: 'price' };
const val = (price: number, v: ValueOpts) => fmtValue(price, v.supply, v.unit);
const asMc = (v: ValueOpts) => v.unit === 'mcap' && v.supply != null && v.supply > 0;

/** `Entry  RINGS/SOL  Solana` / `Bar 14:15  MC $1.24M  3d −15.2%  24h −10.4%` / `Stop $620K (−50%)` / link (Price … without a supply) */
export function entryText(a: { name: string; chain: string; pair: string; barT: number; price: number; ch3d: number; ch24h: number; stopFrac: number } & Partial<ValueOpts>): string {
  const v: ValueOpts = { supply: a.supply, unit: a.unit ?? 'price' };
  return [
    `Entry  ${a.name}  ${chainName(a.chain)}`,
    `Bar ${bkkClock(a.barT)}  ${asMc(v) ? 'MC' : 'Price'} ${val(a.price, v)}  3d ${fmtSignedPct(a.ch3d)}  24h ${fmtSignedPct(a.ch24h)}`,
    `Stop ${val(stopPrice(a.price, a.stopFrac), v)} (${stopPct(a.stopFrac)})`,
    pairLink(a.chain, a.pair),
  ].join('\n');
}

/** `Entered  RINGS/SOL  Entry 0.000731  Stop 0.000366` */
export const enteredText = (name: string, entry: number, stopFrac: number, v: ValueOpts = PRICE) =>
  `Entered  ${name}  Entry ${val(entry, v)}  Stop ${val(stopPrice(entry, stopFrac), v)}`;

/** `Sell 10%  RINGS/SOL  Bar 18:30  RSI 82  Sold 3/9` — Sold = presses so far (owner, 28 Nov) */
export const sell1Text = (name: string, barT: number, rsi: number, sold: number) =>
  `Sell 10%  ${name}  Bar ${bkkClock(barT)}  RSI ${rsi.toFixed(0)}  Sold ${sold}/9`;

/** `Sell All  RINGS/SOL  Bar 21:00  floor 0.000950` — the floor = half of the first gain */
export const sellAllText = (name: string, barT: number, floor: number, v: ValueOpts = PRICE) =>
  `Sell All  ${name}  Bar ${bkkClock(barT)}  floor ${val(floor, v)}`;

/** `Stop Hit  RINGS/SOL  0.000366 (−50%)` */
export const stopText = (name: string, entry: number, stopFrac: number, v: ValueOpts = PRICE) =>
  `Stop Hit  ${name}  ${val(stopPrice(entry, stopFrac), v)} (${stopPct(stopFrac)})`;

/** `Sold 4/9  RINGS/SOL` */
export const soldText = (name: string, sold: number) => `Sold ${sold}/9  ${name}`;

/** `Closed  RINGS/SOL  +18.2%` (the result when it can be worked out) */
export const closedText = (name: string, result: number | null) =>
  `Closed  ${name}${result != null && Number.isFinite(result) ? `  ${fmtSignedPct(result)}` : ''}`;

/** `Test  Dexie Entry` */
export const testText = () => 'Test  Dexie Entry  alerts from this computer';
