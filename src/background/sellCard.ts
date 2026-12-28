// The Telegram card of a held trade's rule (v0.8.8): from the facts of the rule, so a late one is written again with the
// price of now.

import { CLOSE_GRACE_SEC } from '../core/candles';
import { EXIT, floorPrice, type PendingKind } from '../core/exits';
import type { DisplayUnit } from '../core/format';
import { missedCard, sell1Card, sellAllCard, stopCard } from '../shared/alertText';
import type { UserTrade } from '../shared/trades';
import { cardAlert, type Alert } from './alerts';

export interface SellInfo {
  /** the trade */
  id: string;
  /** `missed`: Sell 10% bars that are not due any more */
  kind: PendingKind | 'missed';
  /** the bar that hit the rule, and the first one nobody was told about (unix s) */
  t: number;
  first: number;
  /** the 15m close the decision was made after (closeSlot) */
  slot: number;
  /** Sold presses at that moment */
  sold: number;
  price: number;
  /** keys this card stands for */
  covers: string[];
  late?: boolean;
  rsi?: number;
  of?: number;
  keepLast?: boolean;
  /** the n-th reminder */
  remind?: number;
}
/** when a rule of the bar opening at `t` is due: its close and the grace for its last trades (unix s) */
export const dueAt = (t: number) => t + 900 + CLOSE_GRACE_SEC;

export function sellAlert(t: UserTrade, s: SellInfo, stopFrac: number, unit: DisplayUnit): Alert {
  const v = { name: t.symbol, chain: t.chain, supply: t.supply, unit, barT: s.t, price: s.price, entry: t.entry };
  const note = s.remind ? { remind: s.remind } : s.late ? { late: dueAt(s.first) } : {};
  const ref = { chain: t.chain, pair: t.pair };
  if (s.kind === 'missed') return cardAlert(`${t.pair}|${s.t}|missed`, missedCard({ name: t.symbol, from: s.first, to: s.t }), ref, { silent: true });
  const c = s.kind === 'sell1'
    ? sell1Card({ ...v, ...note, rsi: s.rsi ?? 0, sold: t.sold.length, of: s.of ?? EXIT.parts })
    : s.kind === 'sellAll'
      ? sellAllCard({ ...v, ...note, keepLast: s.keepLast !== false, floor: floorPrice(t.entry, t.sold[0]?.px) })
      : stopCard({ ...v, ...note, stopFrac, keepLast: s.keepLast !== false });
  return cardAlert(`${t.pair}|${s.t}|${s.kind}${s.remind ? `|r${s.remind}` : ''}`, c, ref, { button: true, barCloseT: s.t + 900 });
}
