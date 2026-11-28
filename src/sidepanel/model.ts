// What the side panel shows (side-panel spec §5), as plain data — pure, tested string by string.
// The numbers come from the same helpers as the card and the alerts (tradeResult, fmtValue, stopPrice).
import { EXIT, stopPrice } from '../core/exits';
import { fmtSignedPct, fmtValue, type DisplayUnit } from '../core/format';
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
