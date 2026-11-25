import { CHAIN_TO_HP, MIN_AGE_HOURS } from './chains';
import { ageText, fmtUsd } from './format';
import type {
  CheckItem, CheckStatus, DexPair, HoneypotResult, PoolContext, RugReport, RugResult,
} from './types';

/** Limits the user must see next to the checklist (SPEC §4). */
export const SAFETY_LIMITATIONS = [
  'เช็ค mint / freeze / LP กันได้แค่ราว 1 ใน 4 ของ rug บน Solana — อีก ~76% เป็น pump-and-dump ที่ผ่านเช็คพวกนี้ได้',
  'เกณฑ์ holder ดูทีละกระเป๋า — ถ้าแตกเหรียญไว้หลายกระเป๋าในเครือเดียวกันจะหลบได้',
  'pool แบบ concentrated (Orca / DLMM / CLMM / DAMM) ไม่มี LP token — เจ้าของ position ถอน liquidity ได้',
];

// ---------- RugCheck helpers ----------

function collectStrings(o: unknown, set: Set<string>, depth: number): void {
  if (!o || typeof o !== 'object' || depth < 0) return;
  for (const v of Object.values(o as Record<string, unknown>)) {
    if (typeof v === 'string' && v.length >= 32) set.add(v);
    else if (v && typeof v === 'object') collectStrings(v, set, depth - 1);
  }
}

/** LP lock % and market type for this pool, when RugCheck knows it. */
export function lpLocked(d: RugReport | null | undefined, pairAddr: string): { pct: number | null; marketType: string } | null {
  if (!d) return null;
  const ms = Array.isArray(d.markets) ? d.markets : [];
  const mine = ms.find((m) => m && m.pubkey === pairAddr);
  if (mine) {
    const pct = mine.lp?.lpLockedPct;
    return { pct: typeof pct === 'number' ? pct : null, marketType: mine.marketType || '' };
  }
  if (typeof d.lpLockedPct === 'number') return { pct: d.lpLockedPct, marketType: '' };
  return null;
}

/** Concentrated-liquidity pools have no LP token, so "LP locked" is meaningless there. */
export function isConcentrated(pair: Pick<DexPair, 'labels' | 'dexId'>, marketType?: string | null): boolean {
  const lbl = (pair.labels || []).join(' ');
  return (
    /\bwp\b|dlmm|clmm|damm|whirl/i.test(lbl) ||
    /orca|dlmm|clmm|whirl|damm/i.test(marketType || '') ||
    pair.dexId === 'orca'
  );
}

const POOL_ACCOUNT = /amm|pool|lp|curve|pump|raydium|meteora|orca/i;

/** Holder concentration excluding pool / AMM / bonding-curve accounts. pct in percent. */
export function holderStats(d: RugReport | null | undefined): { max: number; top10: number; insiders: number } | null {
  const hs = d?.topHolders;
  if (!Array.isArray(hs) || !hs.length) return null;
  const skip = new Set<string>();
  for (const m of d!.markets || []) collectStrings(m, skip, 2);
  const ka = d!.knownAccounts || {};
  const isPool = (x: string) => {
    const k = ka[x];
    return !!k && POOL_ACCOUNT.test(`${k.type || ''} ${k.name || ''}`);
  };
  const list = hs.filter((h) => {
    const ids = [h.address, h.owner].filter((x): x is string => !!x);
    return !ids.some((x) => skip.has(x) || isPool(x));
  });
  let pcts = list.map((h) => Number(h.pct) || 0);
  const totalAll = hs.reduce((a, h) => a + (Number(h.pct) || 0), 0);
  if (totalAll > 0 && totalAll <= 1.5) pcts = pcts.map((x) => x * 100); // fraction → percent
  pcts.sort((a, b) => b - a);
  return {
    max: pcts[0] || 0,
    top10: pcts.slice(0, 10).reduce((a, b) => a + b, 0),
    insiders: list.filter((h) => h.insider).length,
  };
}

// ---------- checklist ----------

const OLD_TOKEN_HOURS = 30 * 24;

/** chart-overlay copy: short English name/value, ≤ 3-word reason for a fail, missing source for an unknown */
type Ui = CheckItem['ui'];
type Add = (label: string, status: CheckStatus, detail: string, ui: Ui) => void;

const pctS = (x: number, d = 0) => `${+x.toFixed(d)}%`;

export function safetyChecks(
  ctx: PoolContext,
  rug: RugResult | null,
  hp: HoneypotResult | null,
  ageH: number,
): CheckItem[] {
  const { pair } = ctx;
  const it: CheckItem[] = [];
  const add: Add = (label, status, detail, ui) => it.push({ label, status, detail, ui });
  const liq = pair.liquidity?.usd || 0;
  const mc = pair.marketCap || pair.fdv || 0;

  if (Number.isFinite(ageH)) {
    add('อายุ pool', ageH < MIN_AGE_HOURS ? 'warn' : 'pass',
      ageH < MIN_AGE_HOURS ? `${ageText(ageH)} — ต่ำกว่า 2 ชม. ช่วงที่ rug บ่อยที่สุด` : ageText(ageH),
      { name: 'Pool age', value: ageShort(ageH) });
  } else {
    add('อายุ pool', 'unknown', 'Dexscreener ไม่ส่งเวลาสร้าง pool — ถือว่าอาจต่ำกว่า 2 ชม.', { name: 'Pool age', value: 'Unknown', source: 'Pool age' });
  }

  if (!liq) {
    add('สภาพคล่อง', 'fail', 'ไม่มีข้อมูล liquidity (อาจยังอยู่ใน bonding curve หรือ pool มีปัญหา)',
      { name: 'Liquidity', value: 'None', reason: 'No liquidity' });
  } else if (liq < 5000) {
    add('สภาพคล่อง', 'fail', `${fmtUsd(liq)} — ต่ำมาก ขายออกยาก`, { name: 'Liquidity', value: fmtUsd(liq), reason: `Liquidity ${fmtUsd(liq)}` });
  } else add('สภาพคล่อง', 'pass', fmtUsd(liq), { name: 'Liquidity', value: fmtUsd(liq) });

  const totLiq = ctx.totalLiq || liq;
  if (totLiq && mc) {
    const r = totLiq / mc;
    let s: CheckStatus = r < 0.05 ? 'fail' : r < 0.1 ? 'warn' : 'pass';
    let note = `${(r * 100).toFixed(1)}% (ควร ≥ 10%)`;
    if (s !== 'pass' && mc > 50e6) {
      s = 'warn';
      note += ' — เหรียญ MC ใหญ่ ratio ต่ำเป็นเรื่องปกติ';
    }
    const v = pctS(r * 100, 1);
    add('Liquidity / Market Cap', s, note + (ctx.poolCount > 1 ? ` · รวม ${ctx.poolCount} pool` : ''),
      { name: 'Liq / MC', value: v, reason: `Liq/MC ${v}` });
  } else if (totLiq) {
    add('Liquidity / Market Cap', 'unknown', 'ไม่มีข้อมูล Market Cap / FDV', { name: 'Liq / MC', value: 'Unknown', source: 'Market cap' });
  }

  const b24 = pair.txns?.h24?.buys || 0;
  const s24 = pair.txns?.h24?.sells || 0;
  if (!pair.txns?.h24) add('ขายได้จริงไหม', 'unknown', 'ไม่มีข้อมูลจำนวนซื้อ/ขาย 24 ชม.', { name: 'Sells 24h', value: 'Unknown', source: 'Txns' });
  else if (b24 > 30 && s24 === 0) add('ขายได้จริงไหม', 'fail', '24 ชม. มีแต่ซื้อ ไม่มีขาย — เสี่ยง honeypot', { name: 'Sells 24h', value: '0', reason: 'No sells 24h' });
  else if (b24 > 30 && s24 < b24 * 0.05) add('ขายได้จริงไหม', 'warn', `ขายน้อยผิดปกติ (${s24} ขาย / ${b24} ซื้อ)`, { name: 'Sells 24h', value: `${s24} of ${b24 + s24}` });
  else add('ขายได้จริงไหม', 'pass', `24h: ${b24} ซื้อ / ${s24} ขาย`, { name: 'Sells 24h', value: String(s24) });

  const soc = (pair.info?.socials?.length || 0) + (pair.info?.websites?.length || 0);
  add('โซเชียล / เว็บไซต์', soc ? 'pass' : 'warn',
    soc ? `มี ${soc} ลิงก์ (เข้าไปดูเองว่าคนจริงหรือบอท)` : 'ไม่มีลิงก์โซเชียลบน Dexscreener',
    { name: 'Socials', value: soc ? String(soc) : 'None' });

  // inputs of the market "wait" flags (Buy/Sell 1h) — Dexscreener always sends txns, so a gap means broken data
  if (!pair.txns?.h1) add('ข้อมูลตลาด 1 ชม.', 'unknown', 'ไม่มีจำนวนซื้อ/ขาย 1 ชม. — เช็คแรงขายไม่ได้', { name: 'Txns 1h', value: 'Unknown', source: 'Txns' });

  if (pair.chainId === 'solana') solanaChecks(add, pair, rug, ageH);
  else if (CHAIN_TO_HP[pair.chainId]) evmChecks(add, hp);
  else add('ตรวจสัญญา', 'unknown', 'ยังตรวจสัญญาบนเชนนี้ไม่ได้ — เช็คเอง', { name: 'Contract', value: 'Unknown', source: 'Contract' });
  return it;
}

function ageShort(h: number): string {
  if (h < 1) return `${Math.round(h * 60)}m`;
  if (h < 48) return `${+h.toFixed(1)}h`;
  return `${Math.floor(h / 24)}d`;
}

function solanaChecks(add: Add, pair: DexPair, rug: RugResult | null, ageH: number): void {
  if (!rug || 'error' in rug) {
    add('RugCheck', 'unknown', 'ดึงข้อมูลไม่ได้ — กดลิงก์ RugCheck เพื่อเช็คเอง', { name: 'RugCheck', value: 'Unavailable', source: 'RugCheck' });
    return;
  }
  const d = rug.data || {};
  if (d.rugged) add('สถานะ Rug', 'fail', 'RugCheck ระบุว่าเหรียญนี้ RUGGED แล้ว', { name: 'Rug status', value: 'Rugged', reason: 'Rugged' });
  if (rug.full) {
    add('Mint authority', d.mintAuthority ? 'fail' : 'pass', d.mintAuthority ? 'ยังเปิด — dev ผลิตเหรียญเพิ่มได้' : 'ปิดแล้ว',
      { name: 'Mint', value: d.mintAuthority ? 'Open' : 'Revoked', reason: 'Mint open' });
    add('Freeze authority', d.freezeAuthority ? 'fail' : 'pass', d.freezeAuthority ? 'ยังเปิด — dev แช่แข็งกระเป๋าได้' : 'ปิดแล้ว',
      { name: 'Freeze', value: d.freezeAuthority ? 'Open' : 'Revoked', reason: 'Freeze open' });
  } else {
    const why = 'RugCheck ส่งได้แค่ข้อมูลสรุป — เช็คเองใน RugCheck';
    add('Mint authority', 'unknown', why, { name: 'Mint', value: 'Unknown', source: 'RugCheck' });
    add('Freeze authority', 'unknown', why, { name: 'Freeze', value: 'Unknown', source: 'RugCheck' });
    add('การกระจายของ Holder', 'unknown', why, { name: 'Holders', value: 'Unknown', source: 'RugCheck' });
  }
  const lp = lpLocked(d, pair.pairAddress);
  if (isConcentrated(pair, lp?.marketType)) {
    add('LP ล็อก / เผา', 'unknown', 'pool แบบ concentrated (Orca/DLMM/CLMM/DAMM) ไม่มี LP token ให้ล็อก — ดู Liquidity และ Holder แทน',
      { name: 'LP locked', value: 'No LP token', source: 'LP lock' });
  } else if (lp && lp.pct != null) {
    const v = pctS(lp.pct);
    add('LP ล็อก / เผา', lp.pct < 50 ? 'fail' : lp.pct < 90 ? 'warn' : 'pass', `${lp.pct.toFixed(0)}%`, { name: 'LP locked', value: v, reason: `LP ${v}` });
  } else {
    add('LP ล็อก / เผา', 'unknown', 'ไม่มีข้อมูล — เช็คใน RugCheck', { name: 'LP locked', value: 'Unknown', source: 'LP lock' });
  }
  if (rug.full) {
    const h = holderStats(d);
    if (h) {
      const old = ageH > OLD_TOKEN_HOURS; // big wallets on old tokens are usually exchanges
      const oldNote = old ? ' — เหรียญเก่า มักเป็นกระเป๋า exchange ให้เช็คใน Solscan/GMGN' : '';
      const mx = pctS(h.max, 1);
      add('กระเป๋าใหญ่สุด (ไม่นับ pool)', h.max > 5 ? (old ? 'warn' : 'fail') : 'pass',
        `${h.max.toFixed(1)}% (ควร ≤ 5%)` + (h.max > 5 ? oldNote : ''), { name: 'Top holder', value: mx, reason: `Top holder ${pctS(h.max)}` });
      let s: CheckStatus = h.top10 > 30 ? 'fail' : h.top10 > 20 ? 'warn' : 'pass';
      if (s === 'fail' && old) s = 'warn';
      add('Top 10 ถือรวม', s, `${h.top10.toFixed(1)}% (ควร ≤ 20–30%)` + (h.top10 > 30 ? oldNote : ''),
        { name: 'Top 10', value: pctS(h.top10, 1), reason: `Top 10 ${pctS(h.top10)}` });
      if (h.insiders > 0) add('Insider wallets', 'warn', `พบ ${h.insiders} กระเป๋าที่ RugCheck จัดเป็น insider`, { name: 'Insiders', value: String(h.insiders) });
    } else {
      add('การกระจายของ Holder', 'unknown', 'ไม่มีข้อมูล — ดูใน GMGN / Bubblemaps', { name: 'Holders', value: 'Unknown', source: 'Holders' });
    }
  }
  const risks = Array.isArray(d.risks) ? d.risks : [];
  const dangers = risks.filter((r) => r.level === 'danger');
  const warns = risks.filter((r) => r.level === 'warn');
  if (dangers.length) add('RugCheck: ความเสี่ยงระดับอันตราย', 'fail', dangers.map((r) => r.name).join(', '), { name: 'RugCheck risks', value: `${dangers.length} danger`, reason: 'RugCheck danger' });
  else if (warns.length) add('RugCheck: ข้อควรระวัง', 'warn', warns.map((r) => r.name).join(', '), { name: 'RugCheck risks', value: `${warns.length} warning${warns.length > 1 ? 's' : ''}` });
  else add('RugCheck: ความเสี่ยง', 'pass', 'ไม่พบรายการอันตราย', { name: 'RugCheck risks', value: 'None' });
}

function evmChecks(add: Add, hp: HoneypotResult | null): void {
  if (!hp || 'error' in hp) {
    add('Honeypot check', 'unknown', 'ดึงข้อมูลไม่ได้ — เช็คเองที่ honeypot.is', { name: 'Honeypot', value: 'Unavailable', source: 'Honeypot.is' });
  } else {
    const d = hp.data || {};
    const isHP = d.honeypotResult?.isHoneypot;
    if (typeof isHP !== 'boolean' || d.simulationSuccess === false) {
      add('Honeypot', isHP === true ? 'fail' : 'unknown', isHP === true ? 'จำลองแล้วขายไม่ได้!' : 'จำลองซื้อ-ขายไม่สำเร็จ — เช็คเองที่ honeypot.is',
        isHP === true ? { name: 'Honeypot', value: 'Yes', reason: 'Honeypot' } : { name: 'Honeypot', value: 'Unknown', source: 'Honeypot.is' });
    } else {
      add('Honeypot', isHP ? 'fail' : 'pass', isHP ? 'จำลองแล้วขายไม่ได้!' : 'จำลองซื้อ-ขายได้', { name: 'Honeypot', value: isHP ? 'Yes' : 'No', reason: 'Honeypot' });
    }
    const bt = d.simulationResult?.buyTax;
    const st = d.simulationResult?.sellTax;
    if (st != null && Number.isFinite(st)) {
      const sv = pctS(Number(st), 1);
      add('ภาษีซื้อ / ขาย', st > 10 ? 'fail' : st > 5 ? 'warn' : 'pass',
        `ซื้อ ${(Number(bt) || 0).toFixed(1)}% / ขาย ${Number(st).toFixed(1)}%`,
        { name: 'Tax buy / sell', value: `${pctS(Number(bt) || 0, 1)} / ${sv}`, reason: `Sell tax ${pctS(Number(st))}` });
    } else {
      add('ภาษีซื้อ / ขาย', 'unknown', 'ไม่มีผลจำลองภาษี', { name: 'Tax buy / sell', value: 'Unknown', source: 'Sell tax' });
    }
    if (d.contractCode && d.contractCode.openSource === false) add('Source code', 'warn', 'สัญญาไม่เปิดเผย source code', { name: 'Source code', value: 'Closed' });
  }
  add('LP ล็อก / เผา', 'unknown', 'ตรวจ LP บนเชนนี้ไม่ได้ — ดูใน Token Sniffer / De.Fi', { name: 'LP locked', value: 'Unknown', source: 'LP lock' });
}

export type SafetyLevel = 'pass' | 'warn' | 'fail';
export function safetySummary(items: CheckItem[]): { safe: SafetyLevel; safeNote: string } {
  const fails = items.filter((x) => x.status === 'fail');
  const warns = items.filter((x) => x.status === 'warn' || x.status === 'unknown');
  if (fails.length) return { safe: 'fail', safeNote: fails.map((f) => f.label).join(', ') };
  if (warns.length) return { safe: 'warn', safeNote: warns.map((w) => w.label).join(', ') };
  return { safe: 'pass', safeNote: 'ผ่านทุกข้อ' };
}
