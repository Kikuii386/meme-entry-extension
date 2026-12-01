import { fmtPct, fmtPrice } from './format';
import type { ChartAnalysis } from './strategy';
import type { CheckItem, Verdict } from './types';

/**
 * Verdict priority (v0.3 spec §1–2):
 *  ❌ any filter fail → overrides everything
 *  ⏳ no / insufficient / stale chart
 *  ⏳ thin pool: > 25% of the last 288 bars had no trades (v0.4.6)
 *  ✅ the last closed 15m bar meets the Drop condition and nothing is missing
 *  🟡 the same with ❔ data (missing filter data or thin candles) — the overlay shows Incomplete data
 *  ⏳ fell more than 50% in 3 days (entry floor) — no entry
 *  ⏳ otherwise (price not low enough yet)
 *  Fail-safe: any missing / malformed data is a ❔ item — never ✅.
 */
export function decide(safety: CheckItem[], chart: ChartAnalysis | null): Verdict {
  const fails = safety.filter((x) => x.status === 'fail');
  const unknown = safety.filter((x) => x.status === 'warn' || x.status === 'unknown');
  if (fails.length) return { cls: 'no', title: '❌ ไม่ควรเข้า', sub: 'ไม่ผ่านตัวกรอง: ' + fails.map((f) => f.label).join(', ') };
  if (!chart) return { cls: 'wait', title: '⏳ ไม่มีข้อมูลกราฟ', sub: 'ดึงแท่งเทียน 15m ไม่ได้ — ดูกราฟบน Dexscreener แทน' };
  if (chart.insufficient) {
    return { cls: 'wait', title: '⏳ ข้อมูลกราฟไม่พอ', sub: `มี ${chart.bars} แท่ง 15m ต้องมีราคาย้อนหลัง 3 วัน (≥ 290 แท่ง)` };
  }
  if (chart.stale) {
    return { cls: 'wait', title: '⏳ ไม่มีการเทรดช่วงหลัง', sub: `แท่งเทียนล่าสุดเมื่อ ~${chart.staleMin} นาทีที่แล้ว` };
  }
  if (chart.thin) {
    return { cls: 'wait', title: '⏳ ซื้อขายบาง', sub: `ไม่มีการเทรด ${Math.round((chart.noTradeShare ?? 0) * 100)}% ของแท่ง 15m ใน 3 วันล่าสุด (เกิน 25%) — ไม่เข้า` };
  }
  const d = chart.drop;
  if (chart.entry && d) {
    const cautions = [...unknown.map((w) => w.label), ...(chart.dataWarnings ?? [])];
    const extra = cautions.length ? ' • ข้อมูลไม่ครบ: ' + cautions.join(', ') : '';
    return {
      cls: cautions.length ? 'caution' : 'go',
      title: cautions.length ? '🟡 Drop 15m — ข้อมูลไม่ครบ' : '✅ Drop 15m',
      sub: `3 วัน ${fmtPct(d.ch3d * 100)} · 24 ชม. ${fmtPct(d.ch24h * 100)} — เข้าที่ราคาเปิดแท่งถัดไป${extra}`,
    };
  }
  if (d?.tooDeep) {
    return { cls: 'wait', title: '⏳ ลงลึกเกิน', sub: `3 วัน ${fmtPct(d.ch3d * 100)} — ลงเกิน 50% ใน 3 วัน ไม่เข้า` };
  }
  return {
    cls: 'wait',
    title: '⏳ รอราคาลง',
    sub: d ? `Buy below ≈ ${fmtPrice(d.buyBelow)} (3 วัน ${fmtPct(d.ch3d * 100)} · 24 ชม. ${fmtPct(d.ch24h * 100)})` : 'รอให้ราคาต่ำกว่าเกณฑ์ 3 วัน −13% และ 24 ชม. −9%',
  };
}
