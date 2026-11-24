import type { Settings } from '../core/settings';
import type { TfSetting } from '../core/types';
import { h, type Child } from '../shared/dom';

export function renderSettingsTab(s: Settings, save: (p: Partial<Settings>) => Promise<void>): Child {
  const numField = (label: string, hint: string, value: number, onSave: (v: number) => void, step = 'any') =>
    h('label', { class: 'f' }, label,
      h('input', { type: 'number', step, value: String(value), on: { change: (e) => onSave(Number((e.target as HTMLInputElement).value)) } }),
      h('small', null, hint));
  const tfSel = h('select', { on: { change: (e) => void save({ tf: (e.target as HTMLSelectElement).value as TfSetting }) } },
    ...(['auto', '1m', '5m', '15m', '1h', '4h'] as const).map((t) => {
      const o = h('option', { value: t }, t === 'auto' ? 'อัตโนมัติ (ตามอายุ pool)' : t);
      o.selected = s.tf === t;
      return o;
    }));
  return h('div', { class: 'card' },
    h('h2', null, '⚙️ ตั้งค่าทั่วไป'),
    h('div', { class: 'grid3' },
      numField('ขนาดไม้ (USD)', 'ใช้เช็ค Liquidity/ไม้ และคำนวณเงินที่เสียถ้าโดน SL', s.positionUsd, (v) => void save({ positionUsd: v })),
      numField('ต้นทุนต่อขา (%)', 'ค่าธรรมเนียม + slippage พื้นฐาน (Pump.fun 1.25% + slippage)', s.costPerLegPct, (v) => void save({ costPerLegPct: v })),
      h('label', { class: 'f' }, 'Timeframe ค่าเริ่มต้น', tfSel, h('small', null, '< 2 ชม. ไม่เทรด · 2–24 ชม. 5m · 1–7 วัน 15m · > 7 วัน 1h')),
    ),
  );
}
