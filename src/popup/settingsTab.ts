// Settings tab (v0.3 spec §8.5): Stop, Telegram, card opacity — label left, value right, text buttons.
// Long explanations live only in About.
import { LIMITATIONS } from '../core/safety';
import { STOP_PCT, type Settings } from '../core/settings';
import { h, type Child } from '../shared/dom';
import type { TelegramView } from '../shared/messages';

export interface SettingsActions {
  save(p: Partial<Settings>): void;
  tg(p: { token?: string; chatId?: string; sendFromHere?: boolean }): void;
  test(): void;
  page(p: 'backtest' | 'diag' | 'about'): void;
}

function numInput(value: number, onSave: (v: number) => void, suffix = '%'): HTMLElement {
  const el = h('input', { type: 'text', value: String(+value.toFixed(0)) });
  el.inputMode = 'numeric';
  el.addEventListener('change', () => {
    const v = Number(el.value.replace(/[^\d.]/g, ''));
    if (Number.isFinite(v)) onSave(v);
  });
  return h('span', null, el, suffix);
}

export function renderSettings(s: Settings, tg: TelegramView | null, a: SettingsActions, msg = ''): Child {
  const token = h('input', { type: 'password', placeholder: tg?.token || 'Bot token', value: '' });
  token.addEventListener('change', () => token.value.trim() && a.tg({ token: token.value.trim() }));
  const chat = h('input', { type: 'text', placeholder: '-1002291…', value: tg?.chatId ?? '' });
  chat.addEventListener('change', () => a.tg({ chatId: chat.value.trim() }));
  const onOff = (on: boolean, fn: () => void) => h('button', { class: on ? 'on' : '', on: { click: fn } }, on ? 'On' : 'Off');
  return [
    h('div', { class: 'kv' },
      h('span', null, 'Stop'), numInput(s.stopPct, (v) => a.save({ stopPct: Math.min(STOP_PCT.max, Math.max(STOP_PCT.min, v)) })),
    ),
    h('div', { class: 'sec' }, 'Telegram'),
    h('div', { class: 'kv' },
      h('span', null, 'Bot token'), token,
      h('span', null, 'Chat ID'), chat,
      ...(tg?.threadId ? [h('span'), h('span', { class: 'muted' }, `Topic ${tg.threadId}`)] : []),
      h('span', null, 'Send from this computer'), onOff(!!tg?.sendFromHere, () => a.tg({ sendFromHere: !tg?.sendFromHere })),
      h('span'), h('button', { disabled: !tg?.ready, on: { click: () => a.test() } }, 'Send test'),
      h('span', null, 'Chrome notifications'), onOff(s.chromeNotify, () => a.save({ chromeNotify: !s.chromeNotify })),
    ),
    msg ? h('p', { class: 'note' }, msg) : null,
    h('div', { class: 'kv line' },
      h('span', null, 'Card opacity'), numInput(s.overlay.opacity * 100, (v) => a.save({ overlay: { ...s.overlay, opacity: v / 100 } })),
    ),
    h('div', { class: 'links line' },
      h('button', { on: { click: () => a.page('backtest') } }, 'Backtest'),
      h('button', { on: { click: () => a.page('diag') } }, 'Diagnostics'),
      h('button', { on: { click: () => a.page('about') } }, 'About'),
    ),
  ];
}

/** About: the only place for long text (v0.3 spec §8.5). */
export function renderAbout(): Child {
  return [
    h('p', null, 'Dexie Entry กรอง altcoin บน Dexscreener ด้วยข้อมูล Dexscreener (6 ข้อ), หาจุดเข้า Drop 15m และบอกจุดขายตามกฎ (ขาย 1/10 เมื่อ RSI > 80, คืนทุน, stop) — สถานะไม้มาจากการกดปุ่มของคุณเท่านั้น'),
    h('p', null, 'ข้อมูล: Dexscreener (ราคา/ตลาด), แท่งเทียนจากกราฟบนหน้าเหรียญหรือ GeckoTerminal 15m, ส่งแจ้งเตือนผ่าน Telegram Bot API เมื่อตั้งค่าไว้ — ไม่ต่อ wallet ไม่ส่งคำสั่งซื้อขาย'),
    h('p', { class: 'sec' }, 'ข้อจำกัด'),
    h('ul', null, LIMITATIONS.map((t) => h('li', null, t))),
    h('p', { class: 'note' }, 'ไม่ใช่คำแนะนำทางการเงิน ไม่รับประกันกำไร เหรียญมีมเหลือศูนย์ได้'),
  ];
}
