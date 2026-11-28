// What the popup shows (v0.3 spec §8.5), as plain rows — pure, tested string by string.

import { EXIT } from '../core/exits';
import { fmtSignedPct, fmtValue, type DisplayUnit } from '../core/format';
import { pairLink } from '../shared/alertText';
import type { HoldState, PopupState } from '../shared/messages';
import { tradeResult } from '../shared/trades';
import type { WatchItem } from '../shared/watch';

export type Tone = 'up' | 'down' | 'wait' | 'muted' | undefined;
export interface PopRow {
  key: string;
  name: string;
  chain: string;
  status: { text: string; tone?: Tone };
  value: { text: string; tone?: Tone };
  url: string;
  /** watchlist id (Watching rows: Unwatch on hover) */
  watchId?: string;
}

const CHAIN_SHORT: Record<string, string> = {
  solana: 'Sol', ethereum: 'Eth', base: 'Base', bsc: 'BSC', tron: 'Tron', arbitrum: 'Arb', polygon: 'Pol', avalanche: 'Avax',
  ton: 'Ton', sui: 'Sui', optimism: 'Op', blast: 'Blast', sonic: 'Sonic', abstract: 'Abs', unichain: 'Uni', hyperevm: 'Hype', monad: 'Mon',
};
export const chainShort = (id: string) => CHAIN_SHORT[id] ?? (id.slice(0, 1).toUpperCase() + id.slice(1, 4));

const PENDING: Record<NonNullable<HoldState['pending']>, { text: string; tone: Tone }> = {
  sell1: { text: 'Sell 1/10', tone: 'up' },
  sellAll: { text: 'Sell all', tone: 'down' },
  stop: { text: 'Stop hit', tone: 'down' },
};
const signTone = (x: number): Tone => (x > 0 ? 'up' : x < 0 ? 'down' : undefined);

/** Holding: `RINGS/SOL  Sol  Sold 3/9  +18.2%` — the pending rule replaces `Sold n/9`; % = result if closed now */
export function holdingRows(h: PopupState['holdings']): PopRow[] {
  return h.map(({ trade: t, state }) => {
    const sold = Math.min(EXIT.maxSells, t.sold.length);
    const res = state?.price ? tradeResult(t.entry, t.sold, state.price) : null;
    return {
      key: t.id,
      name: t.symbol,
      chain: chainShort(t.chain),
      status: state?.pending ? PENDING[state.pending] : { text: `Sold ${sold}/${EXIT.maxSells}` },
      value: res == null ? { text: '–', tone: 'muted' } : { text: fmtSignedPct(res), tone: signTone(res) },
      url: pairLink(t.chain, t.pair),
    };
  });
}

/** distance from the price down to Buy below (negative = still above it) */
const toBuy = (w: WatchItem) => (w.buyBelow && w.last ? w.buyBelow / w.last - 1 : null);
const noTrade = (w: WatchItem) => w.safe === 'fail' || w.sig === 'no-trade';

/**
 * Watching: Entry first, then Wait by the distance to Buy below (closest first), then coins whose data
 * is incomplete / not checked yet; No trade folds into one `No trade (n)` row. Entry shows the market cap
 * (default) or the price, by the setting; the price when the supply is unknown.
 */
export function watchingRows(list: WatchItem[], unit: DisplayUnit = 'mcap'): { rows: PopRow[]; noTrade: PopRow[] } {
  const row = (w: WatchItem, status: PopRow['status'], value: PopRow['value']): PopRow =>
    ({ key: w.id, name: w.name, chain: chainShort(w.chain), status, value, url: pairLink(w.chain, w.pair), watchId: w.id });
  const entry = list.filter((w) => !noTrade(w) && w.sig === 'entry');
  const wait = list.filter((w) => !noTrade(w) && w.sig === 'wait' && toBuy(w) != null)
    .sort((a, b) => Math.abs(toBuy(a)!) - Math.abs(toBuy(b)!));
  const rest = list.filter((w) => !noTrade(w) && !entry.includes(w) && !wait.includes(w));
  return {
    rows: [
      ...entry.map((w) => row(w, { text: 'Entry', tone: 'up' }, { text: w.last ? fmtValue(w.last, w.supply, unit) : '–' })),
      ...wait.map((w) => row(w, { text: 'Wait', tone: 'wait' }, { text: `${fmtSignedPct(toBuy(w))} to buy`, tone: 'muted' })),
      ...rest.map((w) => row(w, { text: w.checked ? 'Incomplete' : 'Checking', tone: 'muted' }, { text: '' })),
    ],
    noTrade: list.filter(noTrade).map((w) => row(w, { text: 'No trade', tone: 'down' }, { text: '' })),
  };
}

/** "Last scan 14:15" (local time of this computer) */
export const lastScanText = (t: number | null) =>
  t ? `Last scan ${new Date(t).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}` : 'Not scanned yet';
