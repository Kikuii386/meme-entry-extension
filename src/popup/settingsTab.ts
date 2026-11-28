import { LIMITATIONS } from '../core/safety';
import { STOP_PCT, type OverlaySettings, type Settings } from '../core/settings';
import { h, type Child } from '../shared/dom';

type Save = (p: Partial<Settings>) => Promise<void>;

function numField(label: string, hint: string, value: number, onSave: (v: number) => void): HTMLElement {
  return h('label', { class: 'f' }, label,
    h('input', {
      type: 'number', step: 'any', value: String(+value.toFixed(2)),
      on: { change: (e) => { const v = Number((e.target as HTMLInputElement).value); if (Number.isFinite(v)) onSave(v); } },
    }),
    h('small', null, hint));
}

export function renderSettingsTab(s: Settings, save: Save): Child {
  const ov = s.overlay;
  const setO = (patch: Partial<OverlaySettings>) => void save({ overlay: { ...ov, ...patch } });
  const drawBox = h('input', { type: 'checkbox', checked: ov.draw, on: { change: (e) => setO({ draw: (e.target as HTMLInputElement).checked }) } });
  const pastBox = h('input', { type: 'checkbox', checked: ov.pastTrades, on: { change: (e) => setO({ pastTrades: (e.target as HTMLInputElement).checked }) } });
  const opacity = h('input', {
    type: 'range', min: '0.4', max: '1', step: '0.02', value: String(ov.opacity),
    on: { change: (e) => setO({ opacity: Number((e.target as HTMLInputElement).value) }) },
  });

  return [
    h('div', { class: 'card' },
      h('h2', null, '⚙️ ทั่วไป'),
      h('div', { class: 'grid3' },
        numField('ต้นทุนต่อขา (%)', 'ค่าธรรมเนียม + slippage พื้นฐาน คงที่ทุกไม้ · Pump.fun 1.25% + slippage ≈ 1.5%', s.costPerLegPct, (v) => void save({ costPerLegPct: v })),
      ),
    ),
    h('div', { class: 'card' },
      h('h2', null, '📈 บนกราฟ Dexscreener'),
      h('div', { class: 'grid3' },
        h('label', { class: 'f' }, h('span', null, drawBox, ' Draw on chart'), h('small', null, 'วาดลูกศรสัญญาณ เส้น Entry / Stop บนกราฟ (เฉพาะตอนสถานะ Entry)')),
        h('label', { class: 'f' }, `ความทึบตาราง (${Math.round(ov.opacity * 100)}%)`, opacity, h('small', null, '40–100%')),
        h('label', { class: 'f' }, h('span', null, pastBox, ' Past trades on chart'), h('small', null, 'จุดเข้า/ออกของ backtest 20 เทรดล่าสุด (เฉพาะเมื่อ TF ของกราฟตรงกับ backtest) · backtest รันเองเบื้องหลัง 1 ครั้งต่อเหรียญ')),
      ),
    ),
    h('div', { class: 'card' },
      h('h2', null, '🚪 ทางออก'),
      h('div', { class: 'note', style: 'margin-bottom:8px' }, 'ขาย 1/10 ทุกแท่ง 15m ที่ปิด RSI(14) > 80 (สูงสุด 9 ครั้ง) · ขายแล้ว ≥ 1 ครั้งและแท่งปิด ≤ ราคาเข้า → ขายที่เหลือ · ราคาแตะ stop → ขายที่เหลือ · 1/10 สุดท้าย (moonbag) ไม่ขายด้วยกฎใด'),
      h('div', { class: 'grid3' },
        numField(`Stop (−% จากราคาเข้า)`, `ค่าเริ่มต้น ${STOP_PCT.def} · ${STOP_PCT.min}–${STOP_PCT.max}`, s.stopPct, (v) => void save({ stopPct: v })),
        numField('Backtest latency (แท่ง)', 'หน่วงการ fill เพิ่มจาก open แท่งถัดไป', s.latencyBars, (v) => void save({ latencyBars: v })),
      ),
    ),
    h('div', { class: 'card' },
      h('h2', null, 'ℹ️ เกี่ยวกับ'),
      h('div', { class: 'note' },
        'Dexscreener (ราคา/ตลาด) · แท่งเทียนจากกราฟบนหน้าเหรียญ (เทียบหน่วยกับราคา API ก่อนใช้) หรือ GeckoTerminal (~10 ครั้ง/นาที) — ไม่ต่อ wallet ไม่ส่งคำสั่งซื้อขาย ข้อมูลทั้งหมดเก็บในเครื่องคุณ'),
      h('div', { class: 'note', style: 'margin-top:6px' }, 'ข้อจำกัด:'),
      h('ul', { class: 'note' }, LIMITATIONS.map((t) => h('li', null, t))),
      h('div', { class: 'note' }, 'เครื่องมือนี้คัดกรองตามกฎ ไม่รับประกันกำไร เหรียญมีมเหลือศูนย์ได้ (คำเตือนอยู่ท้าย popup ทุกหน้า)'),
    ),
  ];
}
