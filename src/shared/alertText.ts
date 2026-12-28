// Alert cards for Telegram — one format for every message (owner, v0.4.8):
//   <b><tier> <Action>  <PAIR></b>               line 1, never the chain
//   <blockquote><MC|Price> <b>value</b>   ±N%    vs the Entered price when known (0 decimals)
//   …the rule's own lines</blockquote>
//   an instruction line (optional, plain)
//   <Chain>   <30 Nov, bar 18:15 | 30 Nov 18:47, pressed>   #TAG
// Tiers (owner, 4 Dec, v0.8.1) — the title's first character says what the message asks for:
//   🟥 act now, sell side · 🟩 act now, entry · 🟨 heads-up (the forming bar reached a rule) — sound + button
//   ⚪ closed out, no action: the heads-up edited when its bar closes (closedOutCard), never a new message
//   ☑️ the owner's own presses — silent, no button
// Every value is escaped (& < >). Each builder also gives the plain text: what Chrome notifications show and
// what is sent if Telegram ever refuses the HTML. The tier is the only emoji. Values follow Settings → Show values
// as: market cap (3 significant digits, "$1.60M") when there is a supply, the price otherwise.

import { fmtSignedPct, fmtValue, type DisplayUnit } from '../core/format';
import { EXIT, stopPrice, WARN_WORD, type WarnKind } from '../core/exits';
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

/** the title's first character (owner, 4 Dec, v0.8.1) */
export const TIER = { sell: '🟥', entry: '🟩', heads: '🟨', closed: '⚪', mine: '☑️' } as const;
export type Tier = keyof typeof TIER;

/** the one layout: title (tier, action — struck through when it did not hold), quote (first line = the value), optional instruction, footer */
function layout(a: { tier: Tier; action: string; strike?: boolean; name: string; chain: string; quote: string[]; instruction?: string; when: string }): Card {
  const footer = [escHtml(chainName(a.chain)), a.when, hashtag(a.name)].filter(Boolean).join('   ');
  const action = a.strike ? `<s>${escHtml(a.action)}</s>` : escHtml(a.action);
  const lines = [`<b>${TIER[a.tier]} ${action}  ${escHtml(a.name)}</b>`, `<blockquote>${a.quote.join('\n')}</blockquote>`, a.instruction ?? '', footer];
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
    tier: 'entry', action: 'Entry now', name: a.name, chain: a.chain, when: barWhen(a.barT),
    quote: [
      valueLine(a.price, null, a),
      `3d ${fmtSignedPct(a.ch3d)}   24h ${fmtSignedPct(a.ch24h)}`,
      `Buy below ${val(a.buyBelow, a)}`,
      `Stop ${val(stopPrice(a.price, a.stopFrac), a)} (${stopPct(a.stopFrac)})`,
    ],
    instruction: a.checks?.length ? a.checks.map(escHtml).join('\n') : undefined,
  });
}

/** a signal seen late (v0.8.4): its bar closed more than 30 min ago, the price is still at or below Buy below. `price` = now */
export function entryOpenCard(a: CardBase & { barT: number; price: number; ch3d: number; ch24h: number; buyBelow: number; stopFrac: number; checks?: string[] }): Card {
  return layout({
    tier: 'entry', action: 'Entry still open', name: a.name, chain: a.chain, when: barWhen(a.barT),
    quote: [
      valueLine(a.price, null, a),
      `3d ${fmtSignedPct(a.ch3d)}   24h ${fmtSignedPct(a.ch24h)}`,
      `Buy below ${val(a.buyBelow, a)}`,
      `Stop ${val(stopPrice(a.price, a.stopFrac), a)} (${stopPct(a.stopFrac)})`,
    ],
    instruction: [`Signal ${bkkClock(a.barT)}`, ...(a.checks ?? []).map(escHtml)].join('\n'),
  });
}

/** v0.8.8: a sell card sent late ("Late: 13:02" = when the rule was due), or the n-th reminder of one that is still due */
export interface SellNote {
  /** unix s: when the rule was due */
  late?: number;
  remind?: number;
}
export const REMINDERS = 3;
const noted = (line: string, a: SellNote) =>
  [line, a.remind ? `Reminder ${a.remind} of ${REMINDERS}` : '', a.late ? `Late: ${bkkClock(a.late)}` : ''].filter(Boolean).join('\n');

/**
 * `sold` = Sold 10% presses so far (owner, 28 Nov); `of` = parts for sale with this sale counted (10 while the capital
 * is short, 9 once it is back — v0.6.0); the price is the close of the RSI bar
 */
export function sell1Card(a: CardBase & { barT: number; price: number; entry: number | null; rsi: number; sold: number; of: number } & SellNote): Card {
  const nth = Math.min(a.of, a.sold + 1);
  return layout({
    tier: 'sell', action: 'Sell 10% now', name: a.name, chain: a.chain, when: barWhen(a.barT),
    quote: [valueLine(a.price, a.entry, a), `RSI ${a.rsi.toFixed(0)}`],
    instruction: noted(`${ordinal(nth)} sale of ${a.of} (sold ${a.sold} so far)`, a),
  });
}

/** Sell All: a close at or below the floor */
export function sellAllCard(a: CardBase & { barT: number; price: number; entry: number | null; floor: number; keepLast: boolean } & SellNote): Card {
  return layout({
    tier: 'sell', action: 'Sell all now', name: a.name, chain: a.chain, when: barWhen(a.barT),
    quote: [valueLine(a.price, a.entry, a), `Closed below floor ${val(a.floor, a)}`],
    instruction: noted(exitInstruction(a.keepLast), a),
  });
}

/** the stop is a 15m close at or below it (v0.4.6) */
export function stopCard(a: CardBase & { barT: number; price: number; entry: number; stopFrac: number; keepLast: boolean } & SellNote): Card {
  return layout({
    tier: 'sell', action: 'Stop hit, sell now', name: a.name, chain: a.chain, when: barWhen(a.barT),
    quote: [valueLine(a.price, a.entry, a), `Closed below stop ${val(stopPrice(a.entry, a.stopFrac), a)} (${stopPct(a.stopFrac)})`],
    instruction: noted(exitInstruction(a.keepLast), a),
  });
}

/** one line (v0.8.8) */
const lineCard = (tier: Tier, action: string, name: string, after = '') => card(`<b>${TIER[tier]} ${escHtml(action)}  ${escHtml(name)}${after}</b>`);
/** Sell 10% bars nobody was told about and that are not due any more (bar times, unix s) */
export function missedCard(a: { name: string; from: number; to: number }): Card {
  const d = bkkDate(a.from) === bkkDate(a.to) ? '' : `${bkkDate(a.to)} `;
  return lineCard('closed', `Missed Sell 10% at ${bkkClock(a.from)}${a.to > a.from ? `–${d}${bkkClock(a.to)}` : ''}`, a.name);
}
/** neither candles nor a live price for 30 min; and the first check that works again */
export const cantCheckCard = (a: { name: string; since: number }): Card => lineCard('heads', "Can't check", a.name, ` since ${bkkClock(Math.floor(a.since / 1000))}`);
export const checkAgainCard = (a: { name: string }): Card => lineCard('closed', 'Checking again', a.name);

// ---------- warnings: the forming bar reached a rule, its close decides (sound + button) ----------

const closes = (closeT: number, then: string) => `Bar closes ${bkkClock(closeT)}. ${then}`;

export function stopReachedCard(a: CardBase & { barT: number; closeT: number; price: number; entry: number; stopFrac: number }): Card {
  return layout({
    tier: 'heads', action: 'Stop reached', name: a.name, chain: a.chain, when: barWhen(a.barT),
    quote: [valueLine(a.price, a.entry, a), `Stop ${val(stopPrice(a.entry, a.stopFrac), a)}`],
    instruction: closes(a.closeT, 'Stop Hit if it closes below.'),
  });
}

export function floorReachedCard(a: CardBase & { barT: number; closeT: number; price: number; entry: number; floor: number }): Card {
  return layout({
    tier: 'heads', action: 'Floor reached', name: a.name, chain: a.chain, when: barWhen(a.barT),
    quote: [valueLine(a.price, a.entry, a), `Floor ${val(a.floor, a)}`],
    instruction: closes(a.closeT, 'Sell All if it closes at or below.'),
  });
}

export function rsiReachedCard(a: CardBase & { barT: number; closeT: number; price: number; entry: number; rsi: number }): Card {
  return layout({
    tier: 'heads', action: 'RSI 80 reached', name: a.name, chain: a.chain, when: barWhen(a.barT),
    quote: [valueLine(a.price, a.entry, a), `RSI ${a.rsi.toFixed(0)}`],
    instruction: closes(a.closeT, `Sell 10% if it still closes at RSI ${EXIT.sellRsi} or more.`),
  });
}

/** no candles since the last close (v0.8.8): the live price is at the stop / floor; `at` = ms */
export function blindCard(a: CardBase & { kind: 'stop' | 'floor'; at: number; price: number; entry: number; level: number }): Card {
  const s = Math.floor(a.at / 1000);
  return layout({
    tier: 'heads', action: WARN_WORD[a.kind], name: a.name, chain: a.chain, when: `${bkkDate(s)} ${bkkClock(s)}`,
    quote: [valueLine(a.price, a.entry, a), `${a.kind === 'stop' ? 'Stop' : 'Floor'} ${val(a.level, a)}`],
    instruction: 'Candles unavailable, check the chart',
  });
}

/** the forming bar of a watched coin reached Buy below (owner, 3 Dec, v0.7.0): its close decides */
export function entryReachedCard(a: CardBase & { barT: number; closeT: number; price: number; buyBelow: number; ch3d: number; ch24h: number; checks?: string[] }): Card {
  return layout({
    tier: 'heads', action: 'Entry reached', name: a.name, chain: a.chain, when: barWhen(a.barT),
    quote: [valueLine(a.price, null, a), `Buy below ${val(a.buyBelow, a)}`, `3d ${fmtSignedPct(a.ch3d)}   24h ${fmtSignedPct(a.ch24h)}`],
    instruction: [...(a.checks ?? []).map(escHtml), `Decides at the ${bkkClock(a.closeT)} close`].join('\n'),
  });
}

// ---------- closed out: the heads-up edited when its bar closes (no action, no button) ----------

/** the heads-up a warned bar sent: stop / floor / RSI 80 (held trades) or Buy below (watched coins) */
export type WarnedKind = WarnKind | 'entry';
const WARNED_TITLE: Record<WarnedKind, string> = { ...WARN_WORD, entry: 'Entry reached' };
const CONFIRMED: Record<WarnedKind, string> = {
  stop: 'Closed below stop', floor: 'Closed at or below floor', rsi: '', entry: 'Closed below Buy below',
};
const NOT_HELD: Record<WarnedKind, string> = { stop: 'Closed above stop', floor: 'Closed above floor', rsi: '', entry: 'Closed above Buy below' };
const NOT_HELD_LINE: Record<WarnedKind, string> = { stop: 'Keep holding.', floor: 'Keep holding.', rsi: 'No sale. Keep holding.', entry: 'No entry.' };

/**
 * ⚪ a warned bar closed (v0.8.1). `held` = the rule held (the 🟥 / 🟩 card goes out as its own message):
 * "Closed at RSI 83 · confirmed". Not held: the heads-up struck through, "Closed at RSI 76 · MC …" and what to do
 * ("No sale. Keep holding."); `otherRule` = another rule acted on the same bar (a stop warning closed as Sell All):
 * no instruction line.
 */
export function closedOutCard(a: CardBase & { kind: WarnedKind; held: boolean; barT: number; price: number; entry: number | null; rsi?: number; otherRule?: boolean }): Card {
  const r = a.rsi != null && Number.isFinite(a.rsi) ? a.rsi.toFixed(0) : '–';
  const what = a.kind === 'rsi' ? `Closed at RSI ${r}` : (a.held ? CONFIRMED : NOT_HELD)[a.kind];
  return layout({
    tier: 'closed', action: WARNED_TITLE[a.kind], strike: !a.held, name: a.name, chain: a.chain, when: barWhen(a.barT),
    quote: [a.held ? `${what} · confirmed` : `${what} · ${valueLine(a.price, a.entry, a)}`],
    instruction: a.held || a.otherRule ? undefined : NOT_HELD_LINE[a.kind],
  });
}

// ---------- the owner's presses (silent, no button) ----------

/** the Entered press (`at` = ms) */
export function enteredCard(a: CardBase & { at: number; entry: number; stopFrac: number }): Card {
  return layout({
    tier: 'mine', action: 'You entered', name: a.name, chain: a.chain, when: pressWhen(a.at),
    quote: [valueLine(a.entry, null, a), `Stop ${val(stopPrice(a.entry, a.stopFrac), a)} (${stopPct(a.stopFrac)})`],
  });
}

/** the n-th Sold 10% press at its price; `of` = 10 while the capital is short, 9 once it is back (v0.6.0) */
export function soldCard(a: CardBase & { at: number; n: number; of: number; px: number | null; entry: number }): Card {
  return layout({
    tier: 'mine', action: `You sold ${a.n}/${a.of}`, name: a.name, chain: a.chain, when: pressWhen(a.at),
    quote: [a.px != null && a.px > 0 ? valueLine(a.px, a.entry, a) : `${label(a)} <b>–</b>`],
  });
}

/** Undo of the n-th Sold 10% press (v0.8.1): the sale that was taken back, at its price; `at` = when it was seen (ms) */
export function undoSoldCard(a: CardBase & { at: number; n: number; of: number; px: number | null; entry: number }): Card {
  return layout({
    tier: 'mine', action: `You undid sold ${a.n}/${a.of}`, name: a.name, chain: a.chain, when: pressWhen(a.at),
    quote: [a.px != null && a.px > 0 ? valueLine(a.px, a.entry, a) : `${label(a)} <b>–</b>`],
  });
}

/** the price of the n-th sale was corrected (v0.8.5): the new price; `at` = when it was seen (ms) */
export function editedSoldCard(a: CardBase & { at: number; n: number; of: number; px: number; entry: number }): Card {
  return layout({
    tier: 'mine', action: `You edited sold ${a.n}/${a.of}`, name: a.name, chain: a.chain, when: pressWhen(a.at), quote: [valueLine(a.px, a.entry, a)],
  });
}

/** the Closed press with the trade's net result (one decimal) */
export function closedCard(a: { name: string; chain: string; at: number; result: number | null }): Card {
  const r = a.result != null && Number.isFinite(a.result) ? fmtSignedPct(a.result) : '–';
  return layout({ tier: 'mine', action: 'You closed', name: a.name, chain: a.chain, when: pressWhen(a.at), quote: [`Result <b>${r}</b>`] });
}

/** Send test: who sends, and the topic when one is set */
export function testCard(threadId?: number | null): Card {
  return card(`<b>Test  Dexie Entry</b>\n<blockquote>Alerts are sent from this computer${threadId ? `\nTopic ${threadId}` : ''}</blockquote>`);
}

/**
 * Settings → Telegram → Send sample alerts (v0.8.1): one card of each tier for a made-up SAMPLE/SOL, footer "Sample"
 * instead of the bar / press time. `closed` is what `heads` is edited to.
 */
export function sampleCards(): Record<'heads' | 'closed' | 'sell' | 'entry' | 'sold', Card> {
  const v = { name: 'SAMPLE/SOL', chain: 'solana', supply: 1e9, unit: 'mcap' as const };
  const barT = 1_764_838_800; // any bar: its time is replaced by "Sample"
  const sample = (c: Card, when: string): Card => ({ html: c.html.replace(when, 'Sample'), text: c.text.replace(when, 'Sample') });
  const bar = (c: Card) => sample(c, barWhen(barT));
  return {
    heads: bar(rsiReachedCard({ ...v, barT, closeT: barT + 900, price: 0.00155, entry: 0.00066, rsi: 81 })),
    closed: bar(closedOutCard({ ...v, kind: 'rsi', held: false, barT, price: 0.00149, entry: 0.00066, rsi: 76 })),
    sell: bar(sell1Card({ ...v, barT, price: 0.0016, entry: 0.00066, rsi: 83, sold: 0, of: 10 })),
    entry: bar(entryCard({ ...v, barT, price: 0.00066, ch3d: -0.15, ch24h: -0.1, buyBelow: 0.0007, stopFrac: 0.5 })),
    sold: sample(soldCard({ ...v, at: barT * 1000, n: 1, of: 10, px: 0.0016, entry: 0.00066 }), pressWhen(barT * 1000)),
  };
}
