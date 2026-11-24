import { DEFAULT_SETTINGS, type Settings, type StrategyParams } from '../core/settings';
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
  // fractions are edited as percent
  const pctField = (label: string, hint: string, k: keyof StrategyParams) =>
    numField(label, hint, st[k] * 100, (v) => setS({ [k]: v / 100 } as Partial<StrategyParams>));
  const rawField = (label: string, hint: string, k: keyof StrategyParams) =>
    numField(label, hint, st[k], (v) => setS({ [k]: v } as Partial<StrategyParams>));

  return [
    h('div', { class: 'card' },
      h('h2', null, '⚙️ ทั่วไป'),
      h('div', { class: 'grid3' },
        numField('ขนาดไม้ (USD)', 'ใช้เช็ค Liquidity/ไม้, เงินที่เสียถ้าโดน SL และ price impact ใน backtest', s.positionUsd, (v) => void save({ positionUsd: v })),
        numField('ต้นทุนต่อขา (%)', 'ค่าธรรมเนียม + slippage พื้นฐาน · Pump.fun 1.25% + slippage ≈ 1.5%', s.costPerLegPct, (v) => void save({ costPerLegPct: v })),
        h('label', { class: 'f' }, 'Timeframe', tfSel, h('small', null, '< 2 ชม. ไม่เทรด · 2–24 ชม. 5m · 1–7 วัน 15m · > 7 วัน 1h')),
      ),
    ),
    h('div', { class: 'card' },
      h('h2', null, '🪜 Pullback Ladder'),
      h('div', { class: 'note', style: 'margin-bottom:8px' }, 'ค่าทั้งหมดเป็นค่าเริ่มต้นเพื่อทดสอบ — เปลี่ยนแล้วแผงบนหน้า Dexscreener จะคำนวณใหม่ทันที แนะนำให้ backtest ก่อนใช้จริง'),
      h('div', { class: 'grid3' },
        pctField('โซน pullback (+%)', 'low แตะได้สูงสุด max(EMA20,VWAP) + ค่านี้', 'zoneTolerance'),
        pctField('SL ใต้จุดย่อ (%)', 'SL = min(low จุดย่อ − ค่านี้, entry − k×ATR)', 'zoneBuffer'),
        rawField('SL: k × ATR', 'ค่าเริ่มต้น 1.5', 'slAtrMult'),
        pctField('SL ไกลสุด (%)', 'ถ้าเกิน → ลดขนาดไม้ (ไม่ขยับ SL)', 'maxSlFrac'),
        rawField('ขั้น 1 ที่ (R สุทธิ)', 'วัดหลังหักต้นทุนไปกลับ · ค่าเริ่มต้น 1.5', 'stage1R'),
        pctField('ขั้น 1 ขาย (%)', 'สัดส่วนของไม้ · ค่าเริ่มต้น 33.3', 'stage1Frac'),
        pctField('ขั้น 2 ที่ (+%)', 'ข้ามถ้าขั้น 1 ไกลกว่า · ค่าเริ่มต้น 30', 'stage2Gain'),
        pctField('ขั้น 2 ขาย (%)', 'สัดส่วนของไม้ · ค่าเริ่มต้น 33.3', 'stage2Frac'),
        rawField('Trailing: k × ATR', 'ราคาปิดสูงสุด − k×ATR · ค่าเริ่มต้น 3', 'trailAtrMult'),
        rawField('Time stop (ชม.)', 'ไม่ถึงขั้น 1 ภายในเวลานี้ → ออก', 'timeStopHours'),
        numField('Backtest latency (แท่ง)', 'หน่วงการ fill เพิ่มจาก open แท่งถัดไป', s.latencyBars, (v) => void save({ latencyBars: v })),
      ),
      h('div', { class: 'row', style: 'margin-top:10px' },
        h('button', { on: { click: () => void save({ strategy: DEFAULT_SETTINGS.strategy, latencyBars: 0 }) } }, 'คืนค่าเริ่มต้นของกลยุทธ์'),
      ),
    ),
    h('div', { class: 'card' },
      h('h2', null, 'ℹ️ แหล่งข้อมูล'),
      h('div', { class: 'note' },
        'Dexscreener (ราคา/ตลาด) · GeckoTerminal (แท่งเทียน, ~10 ครั้ง/นาที) · RugCheck (Solana) · Honeypot.is (ETH/BSC/Base) — ไม่ต่อ wallet ไม่ส่งคำสั่งซื้อขาย ข้อมูลทั้งหมดเก็บในเครื่องคุณ'),
    ),
  ];
}
