import { SAFETY_LIMITATIONS } from '../core/safety';
import { DEFAULT_SETTINGS, ladderProblem, ladderSum, type OverlaySettings, type Rung, type Settings, type StrategyParams, type TargetsDrawn } from '../core/settings';
import type { TfSetting } from '../core/types';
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
  const tfSel = h('select', { on: { change: (e) => void save({ tf: (e.target as HTMLSelectElement).value as TfSetting }) } },
    ...(['auto', '1m', '5m', '15m', '1h', '4h'] as const).map((t) => {
      const o = h('option', { value: t }, t === 'auto' ? 'อัตโนมัติ (ตามอายุ pool)' : t);
      o.selected = s.tf === t;
      return o;
    }));

  const st = s.strategy;
  const setS = (patch: Partial<StrategyParams>) => void save({ strategy: { ...st, ...patch } });
  type NumKey = { [K in keyof StrategyParams]: StrategyParams[K] extends number ? K : never }[keyof StrategyParams];
  // fractions are edited as percent
  const pctField = (label: string, hint: string, k: NumKey) =>
    numField(label, hint, st[k] * 100, (v) => setS({ [k]: v / 100 } as Partial<StrategyParams>));
  const rawField = (label: string, hint: string, k: NumKey) =>
    numField(label, hint, st[k], (v) => setS({ [k]: v } as Partial<StrategyParams>));

  const ov = s.overlay;
  const setO = (patch: Partial<OverlaySettings>) => void save({ overlay: { ...ov, ...patch } });
  const targetSel = h('select', { on: { change: (e) => setO({ targets: (e.target as HTMLSelectElement).value as TargetsDrawn }) } },
    ...([['t1', 'T1 อย่างเดียว'], ['t1-3', 'T1–T3'], ['all', 'ทั้งหมด']] as const).map(([v, t]) => {
      const o = h('option', { value: v }, t);
      o.selected = ov.targets === v;
      return o;
    }));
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
        h('label', { class: 'f' }, 'Timeframe', tfSel, h('small', null, '< 2 ชม. ไม่เทรด · 2–24 ชม. 5m · 1–7 วัน 15m · > 7 วัน 1h')),
      ),
    ),
    h('div', { class: 'card' },
      h('h2', null, '📈 บนกราฟ Dexscreener'),
      h('div', { class: 'grid3' },
        h('label', { class: 'f' }, h('span', null, drawBox, ' Draw on chart'), h('small', null, 'วาดลูกศรสัญญาณ เส้น Entry / Stop / Target บนกราฟ (เฉพาะตอนสถานะ Entry)')),
        h('label', { class: 'f' }, 'Targets drawn', targetSel, h('small', null, 'วาดเฉพาะ target ที่อยู่เหนือราคาปัจจุบัน')),
        h('label', { class: 'f' }, `ความทึบตาราง (${Math.round(ov.opacity * 100)}%)`, opacity, h('small', null, '40–100%')),
        h('label', { class: 'f' }, h('span', null, pastBox, ' Past trades on chart'), h('small', null, 'จุดเข้า/ออกของ backtest 20 เทรดล่าสุด (เฉพาะเมื่อ TF ของกราฟตรงกับ backtest) · backtest รันเองเบื้องหลัง 1 ครั้งต่อเหรียญ')),
      ),
    ),
    h('div', { class: 'card' },
      h('h2', null, '🪜 Pullback Ladder'),
      h('div', { class: 'note', style: 'margin-bottom:8px' }, 'ค่าทั้งหมดเป็นค่าเริ่มต้นเพื่อทดสอบ — เปลี่ยนแล้วตารางบนกราฟ Dexscreener จะคำนวณใหม่ทันที แนะนำให้ backtest ก่อนใช้จริง'),
      h('div', { class: 'grid3' },
        pctField('โซน pullback (+%)', 'low แตะได้สูงสุด max(EMA20,VWAP) + ค่านี้', 'zoneTolerance'),
        pctField('SL ใต้จุดย่อ (%)', 'SL = min(low จุดย่อ − ค่านี้, entry − k×ATR)', 'zoneBuffer'),
        rawField('SL: k × ATR', 'ค่าเริ่มต้น 1.5', 'slAtrMult'),
        pctField('SL ไกลสุด (%)', 'ถ้าเกิน → เตือน "SL ไกลเกิน" (ไม่ขยับ SL)', 'maxSlFrac'),
        rawField('Trailing: k × ATR', 'หลัง T1: ท่อน 2–8 ใช้ max(ทุน + ต้นทุน, ราคาปิดสูงสุด − k×ATR) · ค่าเริ่มต้น 3', 'trailAtrMult'),
        rawField('k เมื่อ RSI ร้อน', 'ใช้แทน k เมื่อ RSI(14) เกินเกณฑ์ · ค่าเริ่มต้น 2', 'trailAtrMultHot'),
        rawField('เกณฑ์ RSI ร้อน', 'ค่าเริ่มต้น 85', 'hotRsi'),
        pctField('Moonbag stop (−% จากราคาปิดสูงสุด)', 'ค่าเริ่มต้น 50', 'moonbagDrawdown'),
        rawField('Time stop (ชม.)', 'ไม่ถึง T1 ภายในเวลานี้ → ออกทั้งหมด', 'timeStopHours'),
        numField('Backtest latency (แท่ง)', 'หน่วงการ fill เพิ่มจาก open แท่งถัดไป', s.latencyBars, (v) => void save({ latencyBars: v })),
      ),
      renderLadderEditor(st, (ladder, moonbagFrac) => setS({ ladder, moonbagFrac })),
      h('div', { class: 'row', style: 'margin-top:10px' },
        h('button', { on: { click: () => void save({ strategy: DEFAULT_SETTINGS.strategy, latencyBars: 0 }) } }, 'คืนค่าเริ่มต้นของกลยุทธ์'),
      ),
    ),
    h('div', { class: 'card' },
      h('h2', null, 'ℹ️ เกี่ยวกับ'),
      h('div', { class: 'note' },
        'Dexscreener (ราคา/ตลาด) · แท่งเทียนจากกราฟบนหน้าเหรียญ (เทียบหน่วยกับราคา API ก่อนใช้) หรือ GeckoTerminal (~10 ครั้ง/นาที) · RugCheck (Solana) · Honeypot.is (ETH/BSC/Base) — ไม่ต่อ wallet ไม่ส่งคำสั่งซื้อขาย ข้อมูลทั้งหมดเก็บในเครื่องคุณ'),
      h('div', { class: 'note', style: 'margin-top:6px' }, 'ข้อจำกัดของเช็คความปลอดภัย:'),
      h('ul', { class: 'note' }, SAFETY_LIMITATIONS.map((t) => h('li', null, t))),
      h('div', { class: 'note' }, 'เครื่องมือนี้คัดกรองตามกฎ ไม่รับประกันกำไร เหรียญมีมเหลือศูนย์ได้ (คำเตือนอยู่ท้าย popup ทุกหน้า)'),
    ),
  ];
}

/**
 * T1…T8 (R target + % sold) and the moonbag %. Saved only with the button, and only when the
 * total is exactly 100% and R rises rung by rung — a half-edited ladder is never stored.
 */
export function renderLadderEditor(st: StrategyParams, onSave: (ladder: Rung[], moonbagFrac: number) => void): HTMLElement {
  const rIn = st.ladder.map((x) => h('input', { type: 'number', step: 'any', value: String(+x.r.toFixed(2)) }));
  const fIn = st.ladder.map((x) => h('input', { type: 'number', step: 'any', value: String(+(x.frac * 100).toFixed(2)) }));
  const mIn = h('input', { type: 'number', step: 'any', value: String(+(st.moonbagFrac * 100).toFixed(2)) });
  const status = h('small', { class: 'note' });
  const btn = h('button', { class: 'primary' }, 'บันทึก ladder');
  const read = () => ({
    ladder: rIn.map((r, i) => ({ r: Number(r.value), frac: Number(fIn[i].value) / 100 })),
    moon: Number(mIn.value) / 100,
  });
  const check = () => {
    const { ladder, moon } = read();
    const problem = ladderProblem(ladder, moon);
    status.textContent = problem ?? `รวม ${+(ladderSum(ladder, moon) * 100).toFixed(2)}% ✓`;
    status.className = problem ? 'note neg' : 'note';
    btn.disabled = !!problem;
    return { ladder, moon, problem };
  };
  for (const el of [...rIn, ...fIn, mIn]) el.addEventListener('input', check);
  btn.addEventListener('click', () => {
    const { ladder, moon, problem } = check();
    if (!problem) onSave(ladder, moon);
  });
  check();
  return h('div', { class: 'ladder', style: 'margin-top:10px' },
    h('div', { class: 'note', style: 'margin-bottom:6px' }, 'Ladder 9 ท่อน — เป้าวัดเป็น R สุทธิหลังหักต้นทุนไปกลับ (R = ระยะ SL + ต้นทุนไปกลับ) · % ทุกท่อน + moonbag ต้องรวม = 100%'),
    h('table', { class: 'ladder-t' },
      h('thead', null, h('tr', null, h('th', null, ''), ...st.ladder.map((_, i) => h('th', null, `T${i + 1}`)), h('th', null, 'Moonbag'))),
      h('tbody', null,
        h('tr', null, h('th', null, 'เป้า (R)'), ...rIn.map((x) => h('td', null, x)), h('td', null, '–')),
        h('tr', null, h('th', null, 'ขาย (%)'), ...fIn.map((x) => h('td', null, x)), h('td', null, mIn)))),
    h('div', { class: 'row', style: 'margin-top:6px' }, btn, status),
  );
}
