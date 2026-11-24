import type { FullResult } from '../background/analyze';
import { fmtPrice } from '../core/format';
import { h } from '../shared/dom';

/** Setup section: timeframe, indicators and wait reasons. */
export function renderSetup(r: FullResult): HTMLElement {
  const sec = h('div', { class: 'sec' });
  const tfLabel = r.tfKey ? `TF ${r.tfKey}${r.tfAuto ? ' (auto)' : ''}` : 'ไม่เทรด';
  sec.append(h('h3', null, '🎯 Setup & แผน', h('span', { class: 'pill' }, tfLabel)));
  const c = r.chart;
  if (!c) {
    sec.append(h('div', { class: 'note' },
      r.candleError ? `ดึงแท่งเทียนไม่ได้ (${r.candleError}) — pool อาจยังไม่มีใน GeckoTerminal` :
      r.tfKey ? 'ไม่ได้ดึงกราฟ เพราะไม่ผ่านความปลอดภัย' : 'pool อายุ < 2 ชม. — ยังไม่ดึงกราฟ'));
    return sec;
  }
  if (c.insufficient || !c.info) {
    sec.append(h('div', { class: 'note' }, `มีแท่งเทียน ${c.bars} แท่ง (ต้อง ≥ 30)`));
    return sec;
  }
  const I = c.info;
  sec.append(h('div', { class: 'kv' },
    h('div', null, h('span', null, 'EMA 9'), h('span', { class: 'mono' }, fmtPrice(I.e9))),
    h('div', null, h('span', null, 'EMA 20'), h('span', { class: 'mono' }, fmtPrice(I.e20))),
    h('div', null, h('span', null, 'VWAP'), h('span', { class: 'mono' }, fmtPrice(I.vwap))),
    h('div', null, h('span', null, 'RSI 14'), h('span', { class: I.rsi != null && I.rsi > 80 ? 'neg' : '' }, I.rsi?.toFixed(1) ?? '–')),
    h('div', null, h('span', null, 'ATR 14'), h('span', { class: 'mono' }, fmtPrice(I.atr))),
    h('div', null, h('span', null, 'Vol/avg'), h('span', null, `${I.volRatio.toFixed(2)}×`)),
  ));
  return sec;
}
