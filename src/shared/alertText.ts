// Alert cards for Telegram (v0.4.3, owner picked "quote card + button"): Telegram HTML — a bold title line,
// the numbers in a <blockquote>, a footer with the bar date / time (Asia/Bangkok) and the coin hashtag.
// Every value is escaped (& < >). Each builder also gives the plain text: what Chrome notifications show
// and what is sent if Telegram ever refuses the HTML. No emoji, no middle dot.
// Values follow Settings → Show values as: market cap when there is a supply, the price otherwise.

import { fmtSignedPct, fmtSignedPct0, fmtValue, type DisplayUnit } from '../core/format';
import { EXIT, stopPrice } from '../core/exits';
import { BKK_OFFSET_SEC, bkkClock } from '../core/strategy';

const CHAIN_NAME: Record<string, string> = {
  solana: 'Solana', ethereum: 'Ethereum', base: 'Base', bsc: 'BSC', tron: 'Tron', arbitrum: 'Arbitrum', polygon: 'Polygon',
  avalanche: 'Avalanche', ton: 'TON', sui: 'Sui', optimism: 'Optimism', blast: 'Blast', sonic: 'Sonic', abstract: 'Abstract',
  unichain: 'Unichain', hyperevm: 'HyperEVM', monad: 'Monad',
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
const val = (price: number, v: ValueOpts) => escHtml(fmtValue(price, v.supply, v.unit));
const label = (v: ValueOpts) => (v.unit === 'mcap' && v.supply != null && v.supply > 0 ? 'MC' : 'Price');
const stopPct = (stopFrac: number) => fmtSignedPct(-stopFrac, 0);

/** "#FIONA" from "FIONA/SOL": the base symbol with only [A-Za-z0-9_]; '' when no letter is left */
export function hashtag(name: string): string {
  const tag = (name.split('/')[0] ?? '').replace(/[^A-Za-z0-9_]/g, '');
  return /[A-Za-z]/.test(tag) ? `#${tag}` : '';
}

const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** "30 Nov, bar 18:30" — the bar's open time in Asia/Bangkok */
export function barWhen(barT: number): string {
  const d = new Date((barT + BKK_OFFSET_SEC) * 1000);
  return `${d.getUTCDate()} ${MON[d.getUTCMonth()]}, bar ${bkkClock(barT)}`;
}

/** "1st", "2nd", "3rd", "4th" … "9th" */
export function ordinal(n: number): string {
  const s = n % 100 >= 11 && n % 100 <= 13 ? 'th' : ({ 1: 'st', 2: 'nd', 3: 'rd' } as Record<number, string>)[n % 10] ?? 'th';
  return `${n}${s}`;
}

/** the result vs the Entered price ("+142%"); '' when there is no entry */
const vsEntry = (price: number, entry: number | null | undefined) =>
  entry != null && entry > 0 && price > 0 ? `   ${fmtSignedPct0(price / entry - 1)}` : '';

/** footer: "30 Nov, bar 00:00   #FIONA" (either part may be missing) */
const footer = (name: string, barT: number | null) => [barT != null ? barWhen(barT) : '', hashtag(name)].filter(Boolean).join('   ');

const lines = (...xs: string[]) => xs.filter((x) => x !== '').join('\n');

/**
 * <b>Entry  FIONA/SOL</b>  Solana
 * <blockquote>MC <b>$663K</b>
 * 3d −52.9%   24h −39.3%
 * Buy below $700K
 * Stop $331K (−50%)</blockquote>
 * 30 Nov, bar 00:00   #FIONA
 */
export function entryCard(a: { name: string; chain: string; barT: number; price: number; ch3d: number; ch24h: number; buyBelow: number; stopFrac: number } & ValueOpts): Card {
  return card(lines(
    `<b>Entry  ${escHtml(a.name)}</b>  ${escHtml(chainName(a.chain))}`,
    `<blockquote>${label(a)} <b>${val(a.price, a)}</b>`,
    `3d ${fmtSignedPct(a.ch3d)}   24h ${fmtSignedPct(a.ch24h)}`,
    `Buy below ${val(a.buyBelow, a)}`,
    `Stop ${val(stopPrice(a.price, a.stopFrac), a)} (${stopPct(a.stopFrac)})</blockquote>`,
    footer(a.name, a.barT),
  ));
}

/**
 * <b>Sell 10%  FIONA/SOL</b>
 * <blockquote>MC <b>$1.60M</b>   +142%
 * RSI 83</blockquote>
 * 5th sale of 9 (sold 4 so far)
 * 30 Nov, bar 18:30   #FIONA
 * `sold` = Sold 10% presses so far (owner, 28 Nov); the price is the close of the RSI bar.
 */
export function sell1Card(a: { name: string; barT: number; price: number; entry: number | null; rsi: number; sold: number } & ValueOpts): Card {
  const nth = Math.min(EXIT.maxSells, a.sold + 1);
  return card(lines(
    `<b>Sell 10%  ${escHtml(a.name)}</b>`,
    `<blockquote>${label(a)} <b>${val(a.price, a)}</b>${vsEntry(a.price, a.entry)}`,
    `RSI ${a.rsi.toFixed(0)}</blockquote>`,
    `${ordinal(nth)} sale of ${EXIT.maxSells} (sold ${a.sold} so far)`,
    footer(a.name, a.barT),
  ));
}

const KEEP_LAST = "Sell what's left, keep the last 10%";

/**
 * <b>Sell All  FIONA/SOL</b>
 * <blockquote>Closed below floor $1.30M
 * MC <b>$1.25M</b>   +89%</blockquote>
 * Sell what's left, keep the last 10%
 * 30 Nov, bar 21:00   #FIONA
 */
export function sellAllCard(a: { name: string; barT: number; price: number; entry: number | null; floor: number } & ValueOpts): Card {
  return card(lines(
    `<b>Sell All  ${escHtml(a.name)}</b>`,
    `<blockquote>Closed below floor ${val(a.floor, a)}`,
    `${label(a)} <b>${val(a.price, a)}</b>${vsEntry(a.price, a.entry)}</blockquote>`,
    KEEP_LAST,
    footer(a.name, a.barT),
  ));
}

/**
 * <b>Stop Hit  FIONA/SOL</b>
 * <blockquote>Closed below $331K (−50%)
 * MC <b>$318K</b>   −52%</blockquote>
 * Sell what's left, keep the last 10%
 * 30 Nov, bar 18:15   #FIONA
 * v0.4.6: the stop is the 15m close at or below it (was: the low touching it).
 */
export function stopCard(a: { name: string; barT?: number | null; price: number; entry: number; stopFrac: number } & ValueOpts): Card {
  return card(lines(
    `<b>Stop Hit  ${escHtml(a.name)}</b>`,
    `<blockquote>Closed below ${val(stopPrice(a.entry, a.stopFrac), a)} (${stopPct(a.stopFrac)})`,
    `${label(a)} <b>${val(a.price, a)}</b>${vsEntry(a.price, a.entry)}</blockquote>`,
    KEEP_LAST,
    footer(a.name, a.barT ?? null),
  ));
}

// ---------- two-step alerts (v0.4.6): the forming bar reached a rule, then its close decides ----------

/** "Bar closes 18:30. Stop Hit if it closes below.   #FIONA" */
const closesLine = (name: string, closeT: number, then: string) => [`Bar closes ${bkkClock(closeT)}. ${then}`, hashtag(name)].filter(Boolean).join('   ');

/** price now vs entry, one decimal ("−50.2%") */
const vsEntry1 = (price: number, entry: number) => (entry > 0 && price > 0 ? `   ${fmtSignedPct(price / entry - 1)}` : '');

/**
 * <b>Stop reached  FIONA/SOL</b>
 * <blockquote>MC <b>$330K</b>   −50.2%
 * Stop $331K</blockquote>
 * Bar closes 18:30. Stop Hit if it closes below.   #FIONA
 */
export function stopReachedCard(a: { name: string; closeT: number; price: number; entry: number; stopFrac: number } & ValueOpts): Card {
  return card(lines(
    `<b>Stop reached  ${escHtml(a.name)}</b>`,
    `<blockquote>${label(a)} <b>${val(a.price, a)}</b>${vsEntry1(a.price, a.entry)}`,
    `Stop ${val(stopPrice(a.entry, a.stopFrac), a)}</blockquote>`,
    closesLine(a.name, a.closeT, 'Stop Hit if it closes below.'),
  ));
}

/**
 * <b>Floor reached  FIONA/SOL</b>
 * <blockquote>MC <b>$1.29M</b>   +78.0%
 * Floor $1.3M</blockquote>
 * Bar closes 18:30. Sell All if it closes at or below.   #FIONA
 */
export function floorReachedCard(a: { name: string; closeT: number; price: number; entry: number; floor: number } & ValueOpts): Card {
  return card(lines(
    `<b>Floor reached  ${escHtml(a.name)}</b>`,
    `<blockquote>${label(a)} <b>${val(a.price, a)}</b>${vsEntry1(a.price, a.entry)}`,
    `Floor ${val(a.floor, a)}</blockquote>`,
    closesLine(a.name, a.closeT, 'Sell All if it closes at or below.'),
  ));
}

/**
 * <b>RSI 80 reached  FIONA/SOL</b>
 * <blockquote>MC <b>$1.6M</b>   +142.0%
 * RSI 82</blockquote>
 * Bar closes 18:30. Sell 10% if it still closes at RSI 80 or more.   #FIONA
 */
export function rsiReachedCard(a: { name: string; closeT: number; price: number; entry: number; rsi: number } & ValueOpts): Card {
  return card(lines(
    `<b>RSI 80 reached  ${escHtml(a.name)}</b>`,
    `<blockquote>${label(a)} <b>${val(a.price, a)}</b>${vsEntry1(a.price, a.entry)}`,
    `RSI ${a.rsi.toFixed(0)}</blockquote>`,
    closesLine(a.name, a.closeT, `Sell 10% if it still closes at RSI ${EXIT.sellRsi} or more.`),
  ));
}

/** <b>Closed above stop  FIONA/SOL</b>   MC $340K, keep holding (sent silently) */
export const stopOkCard = (name: string, price: number, v: ValueOpts): Card =>
  card(`<b>Closed above stop  ${escHtml(name)}</b>   ${label(v)} ${val(price, v)}, keep holding`);

/** <b>Closed above floor  FIONA/SOL</b>   MC $1.31M, keep holding (sent silently) */
export const floorOkCard = (name: string, price: number, v: ValueOpts): Card =>
  card(`<b>Closed above floor  ${escHtml(name)}</b>   ${label(v)} ${val(price, v)}, keep holding`);

/** <b>RSI closed at 77  FIONA/SOL</b>   no sale (sent silently) */
export const rsiOkCard = (name: string, rsi: number): Card =>
  card(`<b>RSI closed at ${Number.isFinite(rsi) ? rsi.toFixed(0) : '–'}  ${escHtml(name)}</b>   no sale`);

/** <b>Entered  FIONA/SOL</b>   MC $663K   Stop $331K (sent silently) */
export const enteredCard = (name: string, entry: number, stopFrac: number, v: ValueOpts = { unit: 'price' }): Card =>
  card(`<b>Entered  ${escHtml(name)}</b>   ${label(v)} ${val(entry, v)}   Stop ${val(stopPrice(entry, stopFrac), v)}`);

/** <b>Sold 5/9  FIONA/SOL</b>   MC $1.60M — the price of that press (sent silently) */
export const soldCard = (name: string, n: number, px: number | null, v: ValueOpts = { unit: 'price' }): Card =>
  card(`<b>Sold ${n}/${EXIT.maxSells}  ${escHtml(name)}</b>${px != null && px > 0 ? `   ${label(v)} ${val(px, v)}` : ''}`);

/** <b>Closed  FIONA/SOL</b>   +31.4% — the result when it can be worked out (sent silently) */
export const closedCard = (name: string, result: number | null): Card =>
  card(`<b>Closed  ${escHtml(name)}</b>${result != null && Number.isFinite(result) ? `   ${fmtSignedPct(result)}` : ''}`);

/** <b>Test  Dexie Entry</b> / Alerts are sent from this computer */
export const testCard = (): Card => card('<b>Test  Dexie Entry</b>\nAlerts are sent from this computer');
