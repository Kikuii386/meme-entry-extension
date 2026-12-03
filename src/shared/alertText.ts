// Alert cards for Telegram — one format for every message (owner, v0.4.8):
//   <b><Action>  <PAIR></b>                      line 1, never the chain
//   <blockquote><MC|Price> <b>value</b>   ±N%    vs the Entered price when known (0 decimals)
//   …the rule's own lines</blockquote>
//   an instruction line (optional, plain)
//   <Chain>   <30 Nov, bar 18:15 | 30 Nov 18:47, pressed>   #TAG
// Signals and warnings ring and carry "Open on Dexscreener"; confirmations are silent without a button (alerts.ts).
// Every value is escaped (& < >). Each builder also gives the plain text: what Chrome notifications show and
// what is sent if Telegram ever refuses the HTML. No emoji, no middle dot. Values follow Settings → Show values
// as: market cap (3 significant digits, "$1.60M") when there is a supply, the price otherwise.

import { fmtSignedPct, fmtValue, type DisplayUnit } from '../core/format';
import { EXIT, stopPrice } from '../core/exits';
import { BKK_OFFSET_SEC, bkkClock } from '../core/strategy';

const CHAIN_NAME: Record<string, string> = {
  solana: 'Solana', ethereum: 'Ethereum', base: 'Base', bsc: 'BSC', tron: 'Tron', arbitrum: 'Arbitrum', polygon: 'Polygon',
  avalanche: 'Avalanche', ton: 'TON', sui: 'Sui', optimism: 'Optimism', blast: 'Blast', sonic: 'Sonic', abstract: 'Abstract',
  unichain: 'Unichain', hyperevm: 'HyperEVM', monad: 'Monad', robinhood: 'Robinhood',
};
export const chainName = (id: string) => CHAIN_NAME[id] ?? id;
export const pairLink = (chain: string, pair: string) => `https://dexscreener.com/${encodeURIComponent(chain)}/${encodeURIComponent(pair)}`;

/** one alert: Telegram HTML and the same message as plain text */
export interface Card {
  html: string;
  text: string;
}

/** Telegram HTML needs only & < > escaped */
export const escHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** the plain-text twin of a card: tags dropped, entities back to characters */
export const htmlToPlain = (html: string) =>
  html.replace(/<[^>]+>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');

const card = (html: string): Card => ({ html, text: htmlToPlain(html) });

/** how values are written: market cap when the unit is 'mcap' and the supply is known, the price otherwise */
export interface ValueOpts {
  supply?: number | null;
  unit: DisplayUnit;
}
const usd3 = new Intl.NumberFormat('en', { notation: 'compact', minimumSignificantDigits: 3, maximumSignificantDigits: 3 });
const isMc = (v: ValueOpts) => v.unit === 'mcap' && v.supply != null && v.supply > 0;
/** "$1.60M", "$663K" for market cap; the price as everywhere else */
const val = (price: number, v: ValueOpts) =>
  escHtml(isMc(v) && price > 0 && Number.isFinite(price) ? `$${usd3.format(price * v.supply!)}` : fmtValue(price, v.supply, v.unit));
const label = (v: ValueOpts) => (isMc(v) ? 'MC' : 'Price');
const stopPct = (stopFrac: number) => fmtSignedPct(-stopFrac, 0);

/** "#FIONA" from "FIONA/SOL": the base symbol with only [A-Za-z0-9_]; '' when no letter is left */
export function hashtag(name: string): string {
  const tag = (name.split('/')[0] ?? '').replace(/[^A-Za-z0-9_]/g, '');
  return /[A-Za-z]/.test(tag) ? `#${tag}` : '';
}

const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const bkkDate = (sec: number) => {
  const d = new Date((sec + BKK_OFFSET_SEC) * 1000);
  return `${d.getUTCDate()} ${MON[d.getUTCMonth()]}`;
};
/** "30 Nov, bar 18:30" — the bar's open time in Asia/Bangkok */
export const barWhen = (barT: number) => `${bkkDate(barT)}, bar ${bkkClock(barT)}`;
/** "30 Nov 18:47, pressed" — a button press (ms epoch) in Asia/Bangkok */
export const pressWhen = (ms: number) => `${bkkDate(Math.floor(ms / 1000))} ${bkkClock(Math.floor(ms / 1000))}, pressed`;

/** "1st", "2nd", "3rd", "4th" … "9th" */
export function ordinal(n: number): string {
  const s = n % 100 >= 11 && n % 100 <= 13 ? 'th' : ({ 1: 'st', 2: 'nd', 3: 'rd' } as Record<number, string>)[n % 10] ?? 'th';
  return `${n}${s}`;
}

/** what every card has: the pair, its chain and how values are shown */
export interface CardBase extends ValueOpts {
  name: string;
  chain: string;
}

/** "   +142%" vs the Entered price, no decimals; '' when there is no entry */
const vsEntry = (price: number, entry: number | null | undefined) =>
  entry != null && entry > 0 && price > 0 ? `   ${fmtSignedPct(price / entry - 1, 0)}` : '';

/** the one layout: title, quote (first line = the value), optional instruction, footer */
function layout(a: { action: string; name: string; chain: string; quote: string[]; instruction?: string; when: string }): Card {
  const footer = [escHtml(chainName(a.chain)), a.when, hashtag(a.name)].filter(Boolean).join('   ');
  const lines = [`<b>${escHtml(a.action)}  ${escHtml(a.name)}</b>`, `<blockquote>${a.quote.join('\n')}</blockquote>`, a.instruction ?? '', footer];
  return card(lines.filter((x) => x !== '').join('\n'));
}
const valueLine = (price: number, entry: number | null | undefined, v: ValueOpts) => `${label(v)} <b>${val(price, v)}</b>${vsEntry(price, entry)}`;

const KEEP_LAST = "Sell what's left, keep the last 10%";
/** Sell All / Stop Hit (owner, 2 Dec): keep the last 10% only when the capital is back */
const exitInstruction = (keepLast: boolean) => (keepLast ? KEEP_LAST : 'Sell everything');
/** "Capital back 95%" (0 decimals) */
export const capitalText = (capital: number) => `Capital back ${Math.round(capital * 100)}%`;

// ---------- signals (sound + Open on Dexscreener) ----------

/** the Entry card's line when a filter is still unknown after the recheck (v0.7.3); `names` = safeNote (Quote, Sells 24h…) */
export function safetyLine(names: string): string {
  const n = names.trim();
  return `Safety: ${n && !/[\u0E00-\u0E7F]/.test(n) ? n : 'some checks'} unknown, check before buying`;
}
export const CANDLES_LINE = 'Candles incomplete';

/** `checks`: lines for what to look at before buying (safetyLine, CANDLES_LINE — v0.7.3) */
export function entryCard(a: CardBase & { barT: number; price: number; ch3d: number; ch24h: number; buyBelow: number; stopFrac: number; checks?: string[] }): Card {
  return layout({
    action: 'Entry', name: a.name, chain: a.chain, when: barWhen(a.barT),
    quote: [
      valueLine(a.price, null, a),
      `3d ${fmtSignedPct(a.ch3d)}   24h ${fmtSignedPct(a.ch24h)}`,
      `Buy below ${val(a.buyBelow, a)}`,
      `Stop ${val(stopPrice(a.price, a.stopFrac), a)} (${stopPct(a.stopFrac)})`,
    ],
    instruction: a.checks?.length ? a.checks.map(escHtml).join('\n') : undefined,
  });
}

/**
 * `sold` = Sold 10% presses so far (owner, 28 Nov); `of` = parts for sale with this sale counted (10 while the capital
 * is short, 9 once it is back — v0.6.0); the price is the close of the RSI bar
 */
export function sell1Card(a: CardBase & { barT: number; price: number; entry: number | null; rsi: number; sold: number; of: number }): Card {
  const nth = Math.min(a.of, a.sold + 1);
  return layout({
    action: 'Sell 10%', name: a.name, chain: a.chain, when: barWhen(a.barT),
    quote: [valueLine(a.price, a.entry, a), `RSI ${a.rsi.toFixed(0)}`],
    instruction: `${ordinal(nth)} sale of ${a.of} (sold ${a.sold} so far)`,
  });
}

/** Sell All: a close at or below the floor */
export function sellAllCard(a: CardBase & { barT: number; price: number; entry: number | null; floor: number; keepLast: boolean }): Card {
  return layout({
    action: 'Sell All', name: a.name, chain: a.chain, when: barWhen(a.barT),
    quote: [valueLine(a.price, a.entry, a), `Closed below floor ${val(a.floor, a)}`],
    instruction: exitInstruction(a.keepLast),
  });
}

/** the stop is a 15m close at or below it (v0.4.6) */
export function stopCard(a: CardBase & { barT: number; price: number; entry: number; stopFrac: number; keepLast: boolean }): Card {
  return layout({
    action: 'Stop Hit', name: a.name, chain: a.chain, when: barWhen(a.barT),
    quote: [valueLine(a.price, a.entry, a), `Closed below stop ${val(stopPrice(a.entry, a.stopFrac), a)} (${stopPct(a.stopFrac)})`],
    instruction: exitInstruction(a.keepLast),
  });
}

// ---------- warnings: the forming bar reached a rule, its close decides (sound + button) ----------

const closes = (closeT: number, then: string) => `Bar closes ${bkkClock(closeT)}. ${then}`;

export function stopReachedCard(a: CardBase & { barT: number; closeT: number; price: number; entry: number; stopFrac: number }): Card {
  return layout({
    action: 'Stop reached', name: a.name, chain: a.chain, when: barWhen(a.barT),
    quote: [valueLine(a.price, a.entry, a), `Stop ${val(stopPrice(a.entry, a.stopFrac), a)}`],
    instruction: closes(a.closeT, 'Stop Hit if it closes below.'),
  });
}

export function floorReachedCard(a: CardBase & { barT: number; closeT: number; price: number; entry: number; floor: number }): Card {
  return layout({
    action: 'Floor reached', name: a.name, chain: a.chain, when: barWhen(a.barT),
    quote: [valueLine(a.price, a.entry, a), `Floor ${val(a.floor, a)}`],
    instruction: closes(a.closeT, 'Sell All if it closes at or below.'),
  });
}

export function rsiReachedCard(a: CardBase & { barT: number; closeT: number; price: number; entry: number; rsi: number }): Card {
  return layout({
    action: 'RSI 80 reached', name: a.name, chain: a.chain, when: barWhen(a.barT),
    quote: [valueLine(a.price, a.entry, a), `RSI ${a.rsi.toFixed(0)}`],
    instruction: closes(a.closeT, `Sell 10% if it still closes at RSI ${EXIT.sellRsi} or more.`),
  });
}

/** the forming bar of a watched coin reached Buy below (owner, 3 Dec, v0.7.0): its close decides */
export function entryReachedCard(a: CardBase & { barT: number; closeT: number; price: number; buyBelow: number; ch3d: number; ch24h: number; checks?: string[] }): Card {
  return layout({
    action: 'Entry reached', name: a.name, chain: a.chain, when: barWhen(a.barT),
    quote: [valueLine(a.price, null, a), `Buy below ${val(a.buyBelow, a)}`, `3d ${fmtSignedPct(a.ch3d)}   24h ${fmtSignedPct(a.ch24h)}`],
    instruction: [...(a.checks ?? []).map(escHtml), `Decides at the ${bkkClock(a.closeT)} close`].join('\n'),
  });
}

// ---------- confirmations (silent, no button) ----------

/** a bar that reached Buy below closed above it (v0.7.0): no signal */
export function noEntryCard(a: CardBase & { barT: number; price: number; buyBelow: number }): Card {
  return layout({ action: 'No entry', name: a.name, chain: a.chain, when: barWhen(a.barT), quote: [valueLine(a.price, null, a), `Buy below ${val(a.buyBelow, a)}`], instruction: 'Closed above Buy below' });
}

/** a warned bar closed without the rule holding: "Closed above stop / floor" */
export function keepHoldingCard(a: CardBase & { kind: 'stop' | 'floor'; barT: number; price: number; entry: number }): Card {
  return layout({ action: `Closed above ${a.kind}`, name: a.name, chain: a.chain, when: barWhen(a.barT), quote: [valueLine(a.price, a.entry, a)], instruction: 'Keep holding' });
}

/** a warned bar closed with RSI under 80: "RSI closed at 77" */
export function rsiNoSaleCard(a: CardBase & { barT: number; price: number; entry: number; rsi: number }): Card {
  const r = Number.isFinite(a.rsi) ? a.rsi.toFixed(0) : '–';
  return layout({ action: `RSI closed at ${r}`, name: a.name, chain: a.chain, when: barWhen(a.barT), quote: [valueLine(a.price, a.entry, a)], instruction: 'No sale' });
}

/** the Entered press (`at` = ms) */
export function enteredCard(a: CardBase & { at: number; entry: number; stopFrac: number }): Card {
  return layout({
    action: 'Entered', name: a.name, chain: a.chain, when: pressWhen(a.at),
    quote: [valueLine(a.entry, null, a), `Stop ${val(stopPrice(a.entry, a.stopFrac), a)} (${stopPct(a.stopFrac)})`],
  });
}

/** the n-th Sold 10% press at its price; `of` = 10 while the capital is short, 9 once it is back (v0.6.0) */
export function soldCard(a: CardBase & { at: number; n: number; of: number; px: number | null; entry: number }): Card {
  return layout({
    action: `Sold ${a.n}/${a.of}`, name: a.name, chain: a.chain, when: pressWhen(a.at),
    quote: [a.px != null && a.px > 0 ? valueLine(a.px, a.entry, a) : `${label(a)} <b>–</b>`],
  });
}

/** the Closed press with the trade's net result (one decimal) */
export function closedCard(a: { name: string; chain: string; at: number; result: number | null }): Card {
  const r = a.result != null && Number.isFinite(a.result) ? fmtSignedPct(a.result) : '–';
  return layout({ action: 'Closed', name: a.name, chain: a.chain, when: pressWhen(a.at), quote: [`Result <b>${r}</b>`] });
}

/** Send test: who sends, and the topic when one is set */
export function testCard(threadId?: number | null): Card {
  return card(`<b>Test  Dexie Entry</b>\n<blockquote>Alerts are sent from this computer${threadId ? `\nTopic ${threadId}` : ''}</blockquote>`);
}
