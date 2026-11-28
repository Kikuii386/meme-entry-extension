// What the side panel shows (side-panel spec §5), as plain data — pure, tested string by string.
// The numbers come from the same helpers as the card and the alerts (tradeResult, fmtValue, stopPrice).
import { EXIT, stopPrice } from '../core/exits';
import { fmtSignedPct, fmtValue, type DisplayUnit } from '../core/format';
import type { WatchItem } from '../shared/watch';
import { chainName, pairLink } from '../shared/alertText';
import type { HoldState, PopupState } from '../shared/messages';
import { tradeResult } from '../shared/trades';

export type Tone = 'moss' | 'clay' | 'ochre' | 'muted' | null;
export interface Txt {
  text: string;
  tone: Tone;
}

const SHORT: Record<string, string> = { Ethereum: 'ETH', Arbitrum: 'ARB', Avalanche: 'AVAX', Polygon: 'POL', Robinhood: 'Robin' };

/** "Solana", "Base", "BSC"… — the chain's name, capitalised when we have no name for it */
export function chainFull(id: string): string {
  const n = chainName(id);
  return n === id ? id.slice(0, 1).toUpperCase() + id.slice(1) : n;
}
/** Holding cards: Ethereum→ETH, Arbitrum→ARB, Avalanche→AVAX, Polygon→POL, Robinhood→Robin, others as is */
export const chainShortName = (id: string) => SHORT[chainFull(id)] ?? chainFull(id);

const signTone = (x: number): Tone => (x > 0 ? 'moss' : x < 0 ? 'clay' : null);

/** the rule that is due on a held trade — label only, never a button */
export const ACTION: Record<NonNullable<HoldState['pending']>, Txt> = {
  sell1: { text: 'Sell 10%', tone: 'moss' },
  sellAll: { text: 'Sell All', tone: 'clay' },
  stop: { text: 'Stop Hit', tone: 'clay' },
};

export interface HoldCard {
  key: string;
  pair: string;
  chain: string;
  action: Txt | null;
  /** result if closed now, signed */
  pl: Txt;
  /** sign of the open P/L (for the "n up / n down" count); 0 when unknown */
  sign: -1 | 0 | 1;
  entry: string;
  stop: string;
  sold: number;
  url: string;
}

/** Holding: one card per held trade, in the order of the trades */
export function holdingCards(h: PopupState['holdings'], unit: DisplayUnit, stopFrac: number): { cards: HoldCard[]; up: number; down: number } {
  const cards = h.map(({ trade: t, state }): HoldCard => {
    const res = state?.price ? tradeResult(t.entry, t.sold, state.price) : null;
    const v = (px: number) => fmtValue(px, t.supply, unit);
    return {
      key: t.id,
      pair: t.symbol,
      chain: chainShortName(t.chain),
      action: state?.pending ? ACTION[state.pending] : null,
      pl: res == null ? { text: '–', tone: 'muted' } : { text: fmtSignedPct(res), tone: signTone(res) },
      sign: res == null || res === 0 ? 0 : res > 0 ? 1 : -1,
      entry: v(t.entry),
      stop: v(stopPrice(t.entry, stopFrac)),
      sold: Math.min(EXIT.maxSells, t.sold.length),
      url: pairLink(t.chain, t.pair),
    };
  });
  return { cards, up: cards.filter((c) => c.sign > 0).length, down: cards.filter((c) => c.sign < 0).length };
}

// ---------- Watching ----------

export interface WRow {
  /** watchlist id (Unwatch) */
  id: string;
  pair: string;
  chain: string;
  /** right column: top line and the small line under it */
  top: Txt;
  sub: string;
  url: string;
}
export interface WGroups {
  ready: WRow[];
  waiting: WRow[];
  no: WRow[];
}

/** distance from the price down to Buy below (negative = still above it) */
const toBuy = (w: WatchItem) => (w.buyBelow && w.last ? w.buyBelow / w.last - 1 : null);
const isNoTrade = (w: WatchItem) => w.safe === 'fail' || w.sig === 'no-trade';
/** the first short reason (Pool < 4d, Liq < $5K…); notes saved before v0.4 hold Thai labels → "No trade" */
export function noTradeReason(w: WatchItem): string {
  const first = w.safe === 'fail' ? w.safeNote.split(', ')[0]?.trim() : '';
  return first && !/[\u0E00-\u0E7F]/.test(first) ? first : 'No trade';
}
const mcShown = (w: WatchItem, unit: DisplayUnit) => unit === 'mcap' && w.supply != null && w.supply > 0 && !!w.last;

/**
 * Watching groups: Ready to buy (Entry) · Waiting by the distance to Buy below, closest first, then the
 * coins with incomplete data or not checked yet (owner, 28 Nov) · No trade with its reason.
 */
export function watchGroups(list: WatchItem[], unit: DisplayUnit): WGroups {
  const row = (w: WatchItem, top: Txt, sub: string): WRow => ({ id: w.id, pair: w.name, chain: chainFull(w.chain), top, sub, url: pairLink(w.chain, w.pair) });
  const live = list.filter((w) => !isNoTrade(w));
  const entry = live.filter((w) => w.sig === 'entry');
  const wait = live.filter((w) => w.sig === 'wait' && toBuy(w) != null).sort((a, b) => Math.abs(toBuy(a)!) - Math.abs(toBuy(b)!));
  const rest = live.filter((w) => !entry.includes(w) && !wait.includes(w));
  return {
    ready: entry.map((w) => row(w, { text: 'Entry', tone: 'moss' }, w.last ? `${mcShown(w, unit) ? 'MC ' : ''}${fmtValue(w.last, w.supply, unit)}` : '–')),
    waiting: [
      ...wait.map((w) => row(w, { text: fmtSignedPct(toBuy(w)), tone: null }, `Buy below ${fmtValue(w.buyBelow, w.supply, unit)}`)),
      ...rest.map((w) => row(w, { text: w.checked ? 'Incomplete data' : 'Checking', tone: 'muted' }, '')),
    ],
    no: list.filter(isNoTrade).map((w) => row(w, { text: noTradeReason(w), tone: 'clay' }, '')),
  };
}
