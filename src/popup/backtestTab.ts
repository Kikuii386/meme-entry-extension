import { renderBacktest, type SavedBacktest } from '../shared/backtestView';
import { h, type Child } from '../shared/dom';

export function renderBacktestTab(last: unknown): Child {
  const intro = h('div', { class: 'card' },
    h('h2', null, '🧪 Backtest'),
    h('div', { class: 'note' },
      'เปิดหน้า pair บน Dexscreener แล้วคลิกตารางมุมกราฟ → Run backtest — ทดสอบจุดเข้า Drop 15m บน 1000 แท่ง 15m ล่าสุดของเหรียญนั้น เทียบกับ TP ตายตัว, Breakout และ Random entry ',
      'ตัวชี้ขาดคือ "เฉลี่ย/ไม้" หลังหักต้นทุน ไม่ใช่อัตราชนะ'));
  const saved = last as SavedBacktest | null;
  if (!saved?.report) return [intro, h('div', { class: 'note' }, 'ยังไม่มีผล backtest')];
  return [intro, h('div', { class: 'card' }, renderBacktest(saved))];
}
