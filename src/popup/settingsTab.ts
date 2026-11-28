import { LIMITATIONS } from '../core/safety';
import { STOP_PCT, type OverlaySettings, type Settings } from '../core/settings';
import { h, replaceChildren, type Child } from '../shared/dom';
import { send, type TelegramView } from '../shared/messages';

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
        h('label', { class: 'f' }, h('span', null, drawBox, ' Draw on chart'), h('small', null, 'เส้น Buy below / Entry / Stop / Breakeven และลูกศร · สวิตช์ลูกศรอยู่ในส่วนขยายของการ์ด')),
        h('label', { class: 'f' }, `ความทึบตาราง (${Math.round(ov.opacity * 100)}%)`, opacity, h('small', null, '40–100%')),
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
    renderTelegramCard(s, save),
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

/**
 * Telegram (v0.3 spec §7): bot token (shown masked, never sent anywhere but api.telegram.org), chat id,
 * "Send alerts from this computer" (this computer only, not synced), Send test, Chrome notifications.
 */
export function renderTelegramCard(s: Settings, save: Save): HTMLElement {
  const body = h('div', null, h('div', { class: 'note' }, 'กำลังโหลด…'));
  const status = h('div', { class: 'note', style: 'margin-top:6px' });
  const show = (v: TelegramView, msg?: string) => {
    const token = h('input', { type: 'password', placeholder: v.token || '123456:ABC…', value: '' });
    const chat = h('input', { type: 'text', placeholder: '-1002291…', value: v.chatId });
    const here = h('input', { type: 'checkbox', checked: v.sendFromHere });
    const err = v.status.lastError ? `ส่งไม่สำเร็จล่าสุด: ${v.status.lastError}` : '';
    status.textContent = msg ?? (v.status.lastOkAt ? `ส่งสำเร็จล่าสุด ${new Date(v.status.lastOkAt).toLocaleString('th-TH')}${err ? ' · ' + err : ''}` : err);
    const act = async (fn: () => Promise<TelegramView>, done: string) => {
      try {
        show(await fn(), done);
      } catch (e) {
        status.textContent = e instanceof Error ? e.message : String(e);
      }
    };
    replaceChildren(body,
      h('div', { class: 'grid3' },
        h('label', { class: 'f' }, 'Bot token', token, h('small', null, v.token ? `ตั้งไว้แล้ว ${v.token} — ใส่ใหม่เพื่อเปลี่ยน` : 'จาก @BotFather')),
        h('label', { class: 'f' }, 'Chat ID', chat, h('small', null, 'ตัวเลข (กลุ่มขึ้นต้น -100) หรือ @channel')),
        h('label', { class: 'f' }, h('span', null, here, ' Send alerts from this computer'), h('small', null, 'เปิดไว้เครื่องเดียว — เปิดหลายเครื่องข้อความจะซ้ำ (ไม่ซิงค์ข้ามเครื่อง)')),
      ),
      h('div', { class: 'row', style: 'margin-top:8px' },
        h('button', { class: 'primary', on: { click: () => void act(() => send({ type: 'tg:save', token: token.value.trim() || undefined, chatId: chat.value.trim(), sendFromHere: here.checked }), 'บันทึกแล้ว') } }, 'บันทึก'),
        h('button', { disabled: !v.ready, on: { click: () => void act(() => send({ type: 'tg:test' }), 'ส่งข้อความทดสอบแล้ว') } }, 'Send test'),
      ),
      status,
    );
  };
  send({ type: 'tg:get' }).then((v) => show(v), () => replaceChildren(body, h('div', { class: 'note neg' }, 'โหลดการตั้งค่า Telegram ไม่ได้')));
  const notifyBox = h('input', { type: 'checkbox', checked: s.chromeNotify, on: { change: (e) => void save({ chromeNotify: (e.target as HTMLInputElement).checked }) } });
  return h('div', { class: 'card' },
    h('h2', null, 'Telegram'),
    body,
    h('label', { class: 'f', style: 'margin-top:8px' }, h('span', null, notifyBox, ' Chrome notifications'), h('small', null, 'แจ้งเตือนแบบ Chrome บนเครื่องนี้ด้วย (ค่าเริ่มต้นปิด)')),
  );
}

