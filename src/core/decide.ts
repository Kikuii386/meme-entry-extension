import { MIN_AGE_HOURS } from './chains';
import { fmtPrice } from './format';
import type { ChartAnalysis } from './strategy';
import type { CheckItem, Verdict } from './types';

/**
 * Verdict priority (SPEC §4–5):
 *  ❌ any safety fail → overrides everything
 *  ⏳ pool < 2h, no/insufficient/stale chart, or any wait flag
 *  ✅ setup and every check passes · 🟡 setup with warnings/unknowns (smaller size)
 *  ⏳ otherwise (no setup yet)
 */
export function decide(safety: CheckItem[], chart: ChartAnalysis | null, ageH: number, mflags: string[]): Verdict {
  const fails = safety.filter((x) => x.status === 'fail');
  const warns = safety.filter((x) => x.status === 'warn' || x.status === 'unknown');
  if (fails.length) return { cls: 'no', title: '❌ ไม่ควรเข้า', sub: 'ไม่ผ่านเช็คความปลอดภัย: ' + fails.map((f) => f.label).join(', ') };
  if (ageH < MIN_AGE_HOURS) {
    return { cls: 'wait', title: '⏳ pool เพิ่งเปิด (< 2 ชม.)', sub: 'rug ส่วนใหญ่เกิดในช่วงนี้ — ยังไม่ให้สัญญาณ รอให้อายุเกิน 2 ชม.' };
  }
  if (!chart) return { cls: 'wait', title: '⏳ ไม่มีข้อมูลกราฟ', sub: 'ดึงแท่งเทียนจาก GeckoTerminal ไม่ได้ — ดูกราฟบน Dexscreener แทน' };
  if (chart.insufficient) {
    return { cls: 'wait', title: '⏳ ข้อมูลกราฟไม่พอ', sub: `มี ${chart.bars} แท่ง ต้องมีอย่างน้อย 30 แท่ง — ลองเปลี่ยนเป็น TF เล็กลง หรือรอให้เหรียญมีประวัติมากขึ้น` };
  }
  if (chart.stale) {
    return { cls: 'wait', title: '⏳ ไม่มีการเทรดช่วงหลัง', sub: `แท่งเทียนล่าสุดเมื่อ ~${chart.staleMin} นาทีที่แล้ว — ดูบน Dexscreener ว่ามี pool อื่นที่คึกกว่าไหม` };
  }
  const avoid = [...(chart.signal?.waits ?? []), ...mflags];
  if (avoid.length) return { cls: 'wait', title: '⏳ รอก่อน', sub: avoid.join(' • ') };
  if (chart.setup) {
    const extra = warns.length ? ' • ข้อควรระวัง: ' + warns.map((w) => w.label).join(', ') : '';
    return {
      cls: warns.length ? 'caution' : 'go',
      title: warns.length ? '🟡 เข้าได้ — แต่ไม้เล็ก' : '✅ เข้าได้ตาม setup',
      sub: `${chart.setup.name}: ${chart.setup.detail}${extra}`,
    };
  }
  return {
    cls: 'wait',
    title: '⏳ ยังไม่มี setup',
    sub: chart.alertAt ? `ตั้ง alert ที่โซน EMA20/VWAP ≈ ${fmtPrice(chart.alertAt)} แล้วรอ pullback` : 'รอให้ราคาย่อมาที่โซน EMA20/VWAP ด้วย volume ต่ำ แล้วปิดแท่งเขียว',
  };
}
