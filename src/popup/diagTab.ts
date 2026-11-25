import { diagText, type DiagInfo } from '../shared/diag';
import { h, type Child } from '../shared/dom';

export interface DiagState {
  info: DiagInfo | null;
  error: string;
  msg: string;
}

export function renderDiagTab(st: DiagState, actions: { copy(): void; clear(): void; reload(): void }): Child {
  const info = st.info;
  const errors = info?.errors ?? [];
  return [
    h('div', { class: 'card' },
      h('h2', null, '🩺 วินิจฉัย'),
      h('div', { class: 'note', style: 'margin-bottom:8px' },
        'เก็บ error ล่าสุด 100 รายการไว้ในเครื่องนี้เท่านั้น — ไม่มีการส่งข้อมูลออกนอกเครื่อง ',
        'ถ้าต้องการให้คนอื่นช่วยดู ให้กดคัดลอกแล้ววางเอง (ไม่มีข้อมูล wallet หรือข้อมูลส่วนตัว)'),
      h('div', { class: 'row' },
        h('button', { class: 'primary', disabled: !info, on: { click: actions.copy } }, '📋 คัดลอกข้อมูลวินิจฉัย'),
        h('button', { disabled: !errors.length, on: { click: actions.clear } }, 'ล้าง log'),
        h('button', { on: { click: actions.reload } }, '⟳'),
        st.msg ? h('span', { class: 'note' }, st.msg) : null,
      ),
      st.error ? h('div', { class: 'note neg', style: 'margin-top:6px' }, st.error) : null,
      info
        ? h('div', { class: 'note', style: 'margin-top:6px' },
          `เวอร์ชัน ${info.version} · schema ${info.schemaVersion ?? '?'} · watchlist ${info.watchlist.count} · cache ${info.cacheEntries} · คิว: `,
          Object.entries(info.queues).map(([k, q]) => `${k} ${q.pending}${q.waitMs ? ` (รอ ${Math.ceil(q.waitMs / 1000)} วิ)` : ''}`).join(' · '))
        : null,
    ),
    h('div', { class: 'card' },
      h('h2', null, `บันทึกล่าสุด — error และเหตุการณ์สำคัญ (${errors.length})`),
      errors.length
        ? h('div', { class: 'log' }, errors.map((e) =>
          h('div', null,
            h('span', { class: 'note' }, new Date(e.last).toLocaleString('th-TH')), ' ',
            h('b', null, e.source), ' — ', e.message,
            e.count > 1 ? h('span', { class: 'note' }, ` ×${e.count}`) : null,
            e.detail ? h('div', { class: 'note mono' }, e.detail) : null)))
        : h('div', { class: 'note' }, info ? 'ไม่มี error 🎉' : 'กำลังโหลด…'),
    ),
  ];
}

export { diagText };
