// What an alert is, and the alerts of button presses (v0.3 spec §7). How it goes out, once per key: outbox.ts (v0.8.8).
// Keys: `pair|barTime|kind` for rule signals, `pair|tradeId|press` for button presses.
// v0.8.1: a heads-up (`…Warn`) keeps where its Telegram message is; the close of its bar edits that message
// (`replaces`) instead of sending a new one — a new silent message only when the edit fails or the chat changed.

import { closedCard, editedSoldCard, enteredCard, soldCard, undoSoldCard, type Card } from '../shared/alertText';
import { salesOf } from '../core/exits';
import type { DisplayUnit } from '../core/format';
import { normalizeClosed, normalizeTrade, soldAlertKey, type ClosedTrade, type UserTrade } from '../shared/trades';
import type { PairRef } from '../shared/messages';
import { copiedTradeKeys } from './mirror';
import { emit, flush } from './outbox';
import { KEYS, loadSettings, safeSet } from './storage';
import { TRADE_PREFIX } from './trades';

export { emit, pruneSent, SENT_KEEP_MS, setNotifier } from './outbox';

export interface Alert {
  key: string;
  /** plain text: Chrome notifications, and Telegram when there is no card */
  text: string;
  /** the Telegram card (HTML); its plain text is `text` */
  html?: string;
  ref?: PairRef;
  /** signal alerts: an "Open on Dexscreener" button (needs `ref`) */
  button?: boolean;
  /** press confirmations: sent without sound */
  silent?: boolean;
  /** rule alerts: when their bar closes (unix s) — too old after a restore / new install / Send switched on → not sent */
  barCloseT?: number;
  /** a heads-up: keep where its Telegram message is, so its bar's close can edit it */
  track?: boolean;
  /** the close of a warned bar: edit the message of this alert key (no Chrome notification) */
  replaces?: string;
  /** with `replaces`: send the card as a new silent message when the edit cannot be made (default true) */
  fallback?: boolean;
}

/** an alert from a card */
export const cardAlert = (
  key: string, c: Card, ref: PairRef | undefined,
  o: { button?: boolean; silent?: boolean; barCloseT?: number; track?: boolean; replaces?: string; fallback?: boolean } = {},
): Alert =>
  ({
    key, text: c.text, html: c.html, ref, ...(o.button ? { button: true } : {}), ...(o.silent ? { silent: true } : {}),
    ...(o.barCloseT != null ? { barCloseT: o.barCloseT } : {}), ...(o.track ? { track: true } : {}),
    ...(o.replaces ? { replaces: o.replaces } : {}), ...(o.fallback === false ? { fallback: false } : {}),
  });

/**
 * After a restore, a new install or turning "Send from this computer" on (owner, 1 Dec): rule alerts whose bar
 * closed more than 1 hour before that moment are marked as sent without sending — no burst of days-old alerts.
 */
export const QUIET_OLDER_THAN_MS = 3600_000;
export function quietOldAlerts(now = Date.now()): Promise<void> {
  return safeSet({ [KEYS.alertQuietFrom]: now });
}
export async function quietBefore(): Promise<number | null> {
  const v = (await chrome.storage.local.get(KEYS.alertQuietFrom))[KEYS.alertQuietFrom];
  return typeof v === 'number' && Number.isFinite(v) ? v - QUIET_OLDER_THAN_MS : null;
}

// ---------- button presses, seen as storage changes (local now, synced later) ----------

type Change = { oldValue?: unknown; newValue?: unknown };

/** Pure: the press alerts a set of storage changes stands for. */
/** `known`: trades the local copy already holds (v0.8.9: put back after a wipe, not entered again) */
export function pressAlerts(changes: Record<string, Change>, stopFrac: number, unit: DisplayUnit = 'price', known: ReadonlySet<string> = new Set()): Alert[] {
  const out: Alert[] = [];
  for (const [k, ch] of Object.entries(changes)) {
    if (k.startsWith(TRADE_PREFIX)) {
      const before = normalizeTrade(ch.oldValue);
      const after = normalizeTrade(ch.newValue);
      if (!after || (!before && known.has(k))) continue;
      const ref = { chain: after.chain, pair: after.pair };
      const v = { name: after.symbol, chain: after.chain, supply: after.supply, unit };
      if (!before) out.push(cardAlert(`${after.pair}|${after.id}|entered`, enteredCard({ ...v, at: after.entryT, entry: after.entry, stopFrac }), ref, { silent: true }));
      else if (after.sold.length > before.sold.length) {
        const n = after.sold.length;
        const s = after.sold[n - 1];
        const { of } = salesOf(after.entry, after.sold.slice(0, n).map((x) => x.px));
        out.push(cardAlert(soldAlertKey(after, n, s?.t ?? 0), soldCard({ ...v, at: s?.t ?? Date.now(), n, of, px: s?.px ?? null, entry: after.entry }), ref, { silent: true }));
      } else if (after.sold.length < before.sold.length) {
        // Undo of a Sold 10% press (v0.8.1): one message per undone sale (its own time in the key)
        const n = before.sold.length;
        const s = before.sold[n - 1];
        const { of } = salesOf(before.entry, before.sold.map((x) => x.px));
        out.push(cardAlert(`${after.pair}|${after.id}|undo${n}|${s?.t ?? 0}`, undoSoldCard({ ...v, at: Date.now(), n, of, px: s?.px ?? null, entry: before.entry }), ref, { silent: true }));
      } else {
        // the price of a sale was corrected (v0.8.5)
        after.sold.forEach((s, i) => {
          const was = before.sold[i];
          if (was.t !== s.t || was.px === s.px) return;
          const { of } = salesOf(after.entry, after.sold.slice(0, i + 1).map((x) => x.px));
          out.push(cardAlert(`${after.pair}|${after.id}|editSold|${s.t}|${was.px}>${s.px}`, editedSoldCard({ ...v, at: Date.now(), n: i + 1, of, px: s.px, entry: after.entry }), ref, { silent: true }));
        });
      }
    }
    if (k === KEYS.history) {
      const old = new Set(list(ch.oldValue).map((c) => c.id));
      for (const c of list(ch.newValue)) {
        if (old.has(c.id)) continue;
        out.push(cardAlert(`${c.pair}|${c.id}|closed`, closedCard({ name: c.symbol, chain: c.chain, at: c.closedT, result: c.result }), { chain: c.chain, pair: c.pair }, { silent: true }));
      }
    }
  }
  return out;
}

const list = (v: unknown): ClosedTrade[] => (Array.isArray(v) ? v.map(normalizeClosed).filter((x): x is ClosedTrade => !!x) : []);

export async function onStorageChange(changes: Record<string, Change>): Promise<void> {
  const relevant = Object.keys(changes).some((k) => k.startsWith(TRADE_PREFIX) || k === KEYS.history);
  if (!relevant) return;
  const { stopPct, displayUnit } = await loadSettings();
  for (const a of pressAlerts(changes, stopPct / 100, displayUnit, await copiedTradeKeys())) await emit(a);
  await flush(); // Sold / Closed: a sell card still waiting for Telegram is not needed any more (v0.8.8)
}

export type { UserTrade };
