import { COIN_KIND_REASON, coinKind, quoteAccepted } from './coinType';
import { ageText, fmtUsd } from './format';
import type { CheckItem, CheckStatus, PoolContext } from './types';

/** Limits the user must see in About / Backtest (v0.3 spec §0, §1). */
export const LIMITATIONS = [
  'ผลทดสอบย้อนหลังใช้เหรียญที่ยังรอดถึงวันทดสอบ (survivorship bias) — stop กว้างและการถือนานจึงดูดีเกินจริง',
  'ตัวกรองใช้ข้อมูล Dexscreener อย่างเดียว ไม่ได้ตรวจสัญญา (mint, freeze, honeypot, LP lock, holder) — เช็คเองถ้าต้องการ',
];

/** v0.3 spec §1 — every one must pass, any fail → No trade */
export const FILTER = {
  minAgeHours: 4 * 24,
  minLiqUsd: 5000,
  minLiqMc: 0.05,
  /** above this market cap a low Liq / MC is not a fail */
  liqMcMaxCap: 50e6,
  noSellsMinBuys: 30,
} as const;

type Ui = NonNullable<CheckItem['ui']>;
const pctS = (x: number, d = 0) => `${+x.toFixed(d)}%`;

function poolAge(h: number): string {
  if (h < 1) return `${Math.round(h * 60)}m`;
  if (h < 48) return `${+h.toFixed(1)}h`;
  return `${Math.floor(h / 24)}d`;
}

/**
 * The six filters (v0.3 spec §1), Dexscreener pair data only, always in this order:
 * coin type · quote · pool age · liquidity · Liq / MC · sells 24h.
 * Missing data → `unknown` (shown as Incomplete data, never Entry).
 */
export function safetyChecks(ctx: PoolContext, ageH: number): CheckItem[] {
  const { pair } = ctx;
  const it: CheckItem[] = [];
  const add = (label: string, status: CheckStatus, detail: string, ui: Ui) => it.push({ label, status, detail, ui });

  // 1. coin type
  const kind = coinKind(pair.baseToken);
  if (kind) {
    const why = COIN_KIND_REASON[kind];
    add('ประเภทเหรียญ', 'fail', `${pair.baseToken.symbol} เป็น ${why}`, { name: 'Coin type', value: why, reason: why });
  } else add('ประเภทเหรียญ', 'pass', 'ไม่ใช่ stablecoin / wrapped / tokenized', { name: 'Coin type', value: 'Token' });

  // 2. quote token
  const q = pair.quoteToken?.symbol?.trim();
  const qOk = quoteAccepted(pair.chainId, q);
  if (qOk === null) {
    add('คู่เทรด', 'unknown', q ? `ไม่รู้จักเหรียญหลักของเชน ${pair.chainId}` : 'ไม่มีข้อมูล quote token', { name: 'Quote', value: q || 'Unknown', source: 'Quote' });
  } else if (!qOk) {
    add('คู่เทรด', 'fail', `quote เป็น ${q} — ไม่ใช่เหรียญหลักของเชนหรือ USDC / USDT / USD1`, { name: 'Quote', value: q!, reason: `Quote ${q!}` });
  } else add('คู่เทรด', 'pass', q!, { name: 'Quote', value: q! });

  // 3. pool age (the entry needs 3 days of history)
  if (!Number.isFinite(ageH)) {
    add('อายุ pool', 'unknown', 'Dexscreener ไม่ส่งเวลาสร้าง pool', { name: 'Pool age', value: 'Unknown', source: 'Pool age' });
  } else if (ageH < FILTER.minAgeHours) {
    add('อายุ pool', 'fail', `${ageText(ageH)} — ต้องอย่างน้อย 4 วัน`, { name: 'Pool age', value: poolAge(ageH), reason: 'Pool < 4d' });
  } else add('อายุ pool', 'pass', ageText(ageH), { name: 'Pool age', value: poolAge(ageH) });

  // 4. liquidity
  const liq = pair.liquidity?.usd;
  if (!(typeof liq === 'number' && liq > 0) || liq < FILTER.minLiqUsd) {
    const v = typeof liq === 'number' && liq > 0 ? fmtUsd(liq) : 'None';
    add('สภาพคล่อง', 'fail', typeof liq === 'number' && liq > 0 ? `${fmtUsd(liq)} — ต่ำกว่า $5K` : 'ไม่มีข้อมูล liquidity', { name: 'Liquidity', value: v, reason: 'Liq < $5K' });
  } else add('สภาพคล่อง', 'pass', fmtUsd(liq), { name: 'Liquidity', value: fmtUsd(liq) });

  // 5. liquidity of all the token's pools / market cap
  const mc = pair.marketCap || pair.fdv || 0;
  const totLiq = ctx.totalLiq || liq || 0;
  if (!(mc > 0)) {
    add('Liquidity / Market Cap', 'unknown', 'ไม่มีข้อมูล Market Cap / FDV', { name: 'Liq / MC', value: 'Unknown', source: 'Market cap' });
  } else {
    const r = totLiq / mc;
    const v = pctS(r * 100, 1);
    const pools = ctx.poolCount > 1 ? ` รวม ${ctx.poolCount} pool` : '';
    if (r < FILTER.minLiqMc && mc <= FILTER.liqMcMaxCap) add('Liquidity / Market Cap', 'fail', `${v} — ต่ำกว่า 5%${pools}`, { name: 'Liq / MC', value: v, reason: `Liq/MC ${v}` });
    else add('Liquidity / Market Cap', 'pass', `${v}${pools}`, { name: 'Liq / MC', value: v });
  }

  // 6. can it be sold
  const h24 = pair.txns?.h24;
  if (!h24) add('ขายได้จริงไหม', 'unknown', 'ไม่มีข้อมูลจำนวนซื้อ/ขาย 24 ชม.', { name: 'Sells 24h', value: 'Unknown', source: 'Txns' });
  else if (h24.buys > FILTER.noSellsMinBuys && h24.sells === 0) add('ขายได้จริงไหม', 'fail', `24 ชม. ซื้อ ${h24.buys} ครั้ง ไม่มีขาย`, { name: 'Sells 24h', value: '0', reason: 'No sells 24h' });
  else add('ขายได้จริงไหม', 'pass', `24h: ${h24.buys} ซื้อ / ${h24.sells} ขาย`, { name: 'Sells 24h', value: String(h24.sells) });

  return it;
}

export type SafetyLevel = 'pass' | 'warn' | 'fail';
export function safetySummary(items: CheckItem[]): { safe: SafetyLevel; safeNote: string } {
  const fails = items.filter((x) => x.status === 'fail');
  const unknown = items.filter((x) => x.status === 'warn' || x.status === 'unknown');
  // failed: the short English reasons (Pool < 4d, Liq < $5K…) — the side panel's No trade rows show them
  if (fails.length) return { safe: 'fail', safeNote: fails.map((f) => f.ui?.reason ?? f.label).join(', ') };
  // unknown: the English check names (Quote, Sells 24h…) — the Entry card's "Safety: … unknown" line (v0.7.3)
  if (unknown.length) return { safe: 'warn', safeNote: unknown.map((w) => w.ui?.name ?? w.label).join(', ') };
  return { safe: 'pass', safeNote: 'ผ่านทุกข้อ' };
}
