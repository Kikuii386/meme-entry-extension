import type { FullResult } from '../background/analyze';
import { fmtPrice, fmtUsd } from '../core/format';
import type { LadderPlan } from '../core/plan';
import { describeConditions } from '../core/strategy';
import { h } from '../shared/dom';

const pct = (f: number, sign = '+') => `${sign}${(f * 100).toFixed(1)}%`;

/** Setup section: entry conditions, indicators and the hybrid ladder plan. */
export function renderSetup(r: FullResult): HTMLElement {
  const sec = h('div', { class: 'sec' });
  const tfLabel = r.tfKey ? `TF ${r.tfKey}${r.tfAuto ? ' (auto)' : ''}` : 'ไม่เทรด';
  sec.append(h('h3', null, '🎯 Pullback Ladder', h('span', { class: 'pill' }, tfLabel)));
  const c = r.chart;
  if (!c) {
    sec.append(h('div', { class: 'note' },
      r.candleError ? `ดึงแท่งเทียนไม่ได้ (${r.candleError}) — pool อาจยังไม่มีใน GeckoTerminal` :
      r.tfKey ? 'ไม่ได้ดึงกราฟ เพราะไม่ผ่านความปลอดภัย' : 'pool อายุ < 2 ชม. — ยังไม่ดึงกราฟ'));
    return sec;
  }
  if (c.insufficient || !c.info || !c.signal) {
    sec.append(h('div', { class: 'note' }, `มีแท่งเทียน ${c.bars} แท่ง (ต้อง ≥ 30)`));
    return sec;
  }

  // entry conditions — all four must hold on the last closed bar
  sec.append(h('ul', { class: 'checks' }, describeConditions(c.signal.conditions).map((x) =>
    h('li', null, h('span', null, x.ok ? '✅' : '▫️'), h('div', { class: x.ok ? '' : 'meta' }, x.label)))));
  const waits = [...c.signal.waits, ...r.mflags];
  if (waits.length) sec.append(h('div', { class: 'note warnc' }, 'สัญญาณให้รอ: ' + waits.join(' • ')));

  const I = c.info;
  sec.append(h('details', null, h('summary', null, 'อินดิเคเตอร์ (แท่งที่ปิดล่าสุด)'),
    h('div', { class: 'kv', style: 'margin-top:6px' },
      h('div', null, h('span', null, 'EMA 9'), h('span', { class: 'mono' }, fmtPrice(I.e9))),
      h('div', null, h('span', null, 'EMA 20'), h('span', { class: 'mono' }, fmtPrice(I.e20))),
      h('div', null, h('span', null, 'VWAP'), h('span', { class: 'mono' }, fmtPrice(I.vwap))),
      h('div', null, h('span', null, 'RSI 14'), h('span', { class: I.rsi != null && I.rsi > 80 ? 'neg' : '' }, I.rsi?.toFixed(1) ?? '–')),
      h('div', null, h('span', null, 'ATR 14'), h('span', { class: 'mono' }, fmtPrice(I.atr))),
      h('div', null, h('span', null, 'Vol/avg'), h('span', null, `${I.volRatio.toFixed(2)}×`)),
    )));

  if (c.plan) sec.append(renderPlan(c.plan, !!c.setup));
  return sec;
}

function renderPlan(P: LadderPlan, hasSetup: boolean): HTMLElement {
  const wrap = h('div');
  wrap.append(h('div', { class: 'plan' },
    h('div', null, h('small', null, 'เข้า (ราคาปัจจุบัน)'), h('b', null, fmtPrice(P.entry))),
    h('div', null, h('small', null, 'Stop loss'), h('b', { class: 'neg' }, fmtPrice(P.sl)), h('small', null, pct(P.riskFrac, '−'))),
    h('div', null,
      h('small', null, `ขั้น 1 · ขาย ⅓ ที่ ${P.stage1R}R สุทธิ`),
      h('b', { class: 'pos' }, fmtPrice(P.stage1.price)), h('small', null, pct(P.stage1.gainFrac))),
    P.stage2
      ? h('div', null, h('small', null, 'ขั้น 2 · ขาย ⅓'), h('b', { class: 'pos' }, fmtPrice(P.stage2.price)), h('small', null, pct(P.stage2.gainFrac)))
      : h('div', null, h('small', null, 'ขั้น 2'), h('b', { class: 'meta' }, 'ข้าม'), h('small', null, 'ขั้น 1 ไกลกว่า +30%')),
  ));
  wrap.append(h('ul', { class: 'checks', style: 'margin-top:6px' },
    h('li', null, h('span', null, '↪'), h('div', { class: 'd' }, `ถึงขั้น 1 แล้วย้าย SL ไปที่ ${fmtPrice(P.breakeven)} (ทุน + ต้นทุนไปกลับ ${pct(P.roundTrip, '')})`)),
    h('li', null, h('span', null, '🪜'), h('div', { class: 'd' }, `ส่วนที่เหลือ: trailing ราคาปิดสูงสุด − ${P.trailAtrMult}×ATR (ตอนนี้ ≈ ${fmtPrice(P.trailAtrMult * P.atr)}) ไม่มีเพดาน`)),
    h('li', null, h('span', null, '⏱'), h('div', { class: 'd' }, `Time stop: ไม่ถึงขั้น 1 ภายใน ${P.timeStopBars} แท่ง → ออก`)),
  ));
  const loss = h('div', { class: 'note' },
    `ไม้ ${fmtUsd(P.sizeUsd)} → ถ้าโดน SL เสียประมาณ ${fmtUsd(P.lossUsd)} (รวมต้นทุน, 1R = ${pct(P.netRiskFrac, '')})`);
  wrap.append(loss);
  if (P.slTooFar) {
    wrap.append(h('div', { class: 'note neg' }, `SL ห่าง ${pct(P.riskFrac, '')} เกินเพดาน — ลดขนาดไม้เหลือ ${fmtUsd(P.sizeUsd)} (ไม่ขยับ SL)`));
  }
  if (!hasSetup) wrap.append(h('div', { class: 'note' }, 'ยังไม่มี setup — แผนนี้แสดงไว้ดูเท่านั้น (SL จาก low 10 แท่งล่าสุด)'));
  return wrap;
}
