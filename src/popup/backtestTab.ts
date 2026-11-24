import { h, type Child } from '../shared/dom';

export function renderBacktestTab(_last: unknown): Child {
  return h('div', { class: 'card' }, h('h2', null, '🧪 Backtest'), h('div', { class: 'note' }, 'เปิดหน้า pair บน Dexscreener แล้วกด 🧪 บนแผง'));
}
