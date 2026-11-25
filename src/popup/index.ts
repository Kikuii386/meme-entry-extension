import { fmtPrice } from '../core/format';
import { normalizeSettings, type Settings } from '../core/settings';
import type { TfSetting } from '../core/types';
import { h, replaceChildren, type Child } from '../shared/dom';
import { reportError, send } from '../shared/messages';
import { chartCycleInfo, MAX_WL, normalizeList, normalizeMeta, type AlertLogEntry, type WatchItem, type WlMeta } from '../shared/watch';
import { renderBacktestTab } from './backtestTab';
import { diagText, renderDiagTab, type DiagState } from './diagTab';
import { renderSettingsTab } from './settingsTab';

type Tab = 'watch' | 'backtest' | 'settings' | 'diag';
const TABS: Tab[] = ['watch', 'backtest', 'settings', 'diag'];

const S = {
  tab: 'watch' as Tab,
  settings: normalizeSettings(undefined),
  list: [] as WatchItem[],
  meta: null as WlMeta | null,
  log: [] as AlertLogEntry[],
  backtest: null as unknown,
  bulkText: '',
  msg: '' as string,
  msgIsBulk: false,
  clearArmed: false,
  diag: { info: null, error: '', msg: '' } as DiagState,
};

const app = document.getElementById('app')!;

async function loadAll(): Promise<void> {
  const r = await chrome.storage.local.get(['settings', 'watchlist', 'watchlistMeta', 'alertLog', 'lastBacktest', 'popupTab']);
  S.settings = normalizeSettings(r.settings);
  S.list = normalizeList(r.watchlist);
  S.meta = r.watchlistMeta ? normalizeMeta(r.watchlistMeta) : null;
  S.log = Array.isArray(r.alertLog) ? r.alertLog : [];
  S.backtest = r.lastBacktest ?? null;
  if (TABS.includes(r.popupTab as Tab)) S.tab = r.popupTab as Tab;
  if (S.tab === 'diag') await loadDiag();
  if (S.msgIsBulk && S.meta?.bulk && !S.meta.bulk.running) {
    S.msg = ''; // the progress line now shows the final result
    S.msgIsBulk = false;
  }
}

async function loadDiag(): Promise<void> {
  try {
    S.diag.info = await send({ type: 'diag:get' });
    S.diag.error = '';
  } catch (e) {
    S.diag.error = `โหลดข้อมูลวินิจฉัยไม่ได้: ${e instanceof Error ? e.message : String(e)}`;
  }
}

async function copyDiag(): Promise<void> {
  await loadDiag();
  if (!S.diag.info) return render();
  const txt = diagText(S.diag.info);
  try {
    await navigator.clipboard.writeText(txt);
    S.diag.msg = 'คัดลอกแล้ว — วางในแชท/issue ได้เลย';
  } catch {
    S.bulkText = txt;
    S.diag.msg = 'คัดลอกอัตโนมัติไม่ได้ — ใส่ไว้ในช่อง "เพิ่มหลายเหรียญ" ของแท็บ Watchlist แล้ว';
  }
  render();
}

export async function saveSettings(patch: Partial<Settings>): Promise<void> {
  S.settings = normalizeSettings({ ...S.settings, ...patch });
  try {
    await chrome.storage.local.set({ settings: S.settings });
  } catch (e) {
    S.msg = `บันทึกการตั้งค่าไม่ได้: ${e instanceof Error ? e.message : String(e)}`;
    reportError('popup: settings', e);
    render();
  }
}

// Re-render on storage changes, but never while the user is typing (it would steal focus).
let pending = false;
function rerender(): void {
  const a = document.activeElement;
  if (a && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName) && a !== document.body) {
    pending = true;
    return;
  }
  pending = false;
  render();
}
document.addEventListener('focusout', () => setTimeout(() => pending && rerender(), 0));
chrome.storage.onChanged.addListener((_c, area) => {
  if (area !== 'local') return;
  void loadAll().then(rerender);
});

function render(): void {
  const tabBtn = (t: Tab, label: string) =>
    h('button', {
      class: S.tab === t ? 'on' : '',
      on: {
        click: () => {
          S.tab = t;
          void chrome.storage.local.set({ popupTab: t }).catch(() => undefined);
          if (t === 'diag') void loadDiag().then(render);
          render();
        },
      },
    }, label);
  let body: Child;
  if (S.tab === 'watch') body = renderWatch();
  else if (S.tab === 'backtest') body = renderBacktestTab(S.backtest);
  else if (S.tab === 'diag') {
    body = renderDiagTab(S.diag, {
      copy: () => void copyDiag(),
      clear: () => void send({ type: 'diag:clear' }).then(loadDiag).then(render),
      reload: () => void loadDiag().then(render),
    });
  } else body = renderSettingsTab(S.settings, saveSettings);
  replaceChildren(app,
    h('header', null,
      Object.assign(h('img'), { src: 'icons/icon32.png', alt: '' }),
      h('b', null, 'Meme ', h('span', null, 'Entry')),
      h('nav', null, tabBtn('watch', '⭐ Watchlist'), tabBtn('backtest', '🧪 Backtest'), tabBtn('settings', '⚙️ ตั้งค่า'), tabBtn('diag', '🩺 วินิจฉัย')),
    ),
    h('main', null, body, h('div', { class: 'note' }, '⚠️ ไม่ใช่คำแนะนำทางการเงิน — ใช้เงินที่เสียได้เท่านั้น')),
  );
}

// ---------------- watchlist tab ----------------

function renderWatch(): Child {
  const m = S.meta;
  const iv = S.settings.scanIntervalMin;
  const eligible = S.list.filter((w) => w.setup && w.safe !== 'fail').length;
  const bulk = m?.bulk;
  const scanLine = m?.scanning
    ? [h('span', { class: 'spin' }), ' ', m.scanStatus || 'กำลังสแกน…']
    : m?.scanStatus
      ? m.scanStatus
      : m?.lastScan
        ? `สแกนล่าสุด ${new Date(m.lastScan).toLocaleTimeString('th-TH')}`
        : 'ยังไม่ได้สแกน';

  const ivSel = h('select', { on: { change: (e) => void saveSettings({ scanIntervalMin: Number((e.target as HTMLSelectElement).value) as 1 | 2 | 5 }) } },
    ...[1, 2, 5].map((n) => {
      const o = h('option', { value: String(n) }, `${n} นาที`);
      o.selected = n === iv;
      return o;
    }));

  return [
    h('div', { class: 'card' },
      h('h2', null, '➕ เพิ่มหลายเหรียญ'),
      h('textarea', {
        rows: 3, value: S.bulkText,
        placeholder: 'วาง CA หรือลิงก์ Dexscreener — บรรทัดละตัว หรือคั่นด้วยเว้นวรรค / จุลภาค',
        on: { input: (e) => (S.bulkText = (e.target as HTMLTextAreaElement).value) },
      }),
      h('div', { class: 'row', style: 'margin-top:6px' },
        h('button', { class: 'primary', disabled: !!bulk?.running, on: { click: () => void doBulk() } }, 'เพิ่มทั้งหมด + เช็คความปลอดภัย'),
        bulk?.running
          ? h('span', { class: 'note' }, h('span', { class: 'spin' }), ` ${bulk.done}/${bulk.total} กำลังเช็ค ${bulk.current}`)
          : bulk && bulk.total
            ? h('span', { class: 'note' }, `เพิ่ม ${bulk.added}` + (bulk.skipped ? ` · ข้าม ${bulk.skipped} (ซ้ำ/เต็ม)` : '') + (bulk.failed.length ? ` · หาไม่เจอ ${bulk.failed.length}: ${bulk.failed.join(', ')}` : ''))
            : null,
        S.msg ? h('span', { class: 'note' }, S.msg) : null,
      ),
    ),
    h('div', { class: 'card' },
      h('h2', null, `⭐ Watchlist (${S.list.length}/${MAX_WL})`),
      h('div', { class: 'row', style: 'margin-bottom:6px' },
        h('label', { class: 'note' }, 'สแกนทุก '), ivSel,
        h('button', { disabled: !!m?.scanning || !S.list.length, on: { click: () => void send({ type: 'wl:scanNow' }) } }, 'สแกนตอนนี้'),
        h('button', { disabled: !S.list.length, on: { click: () => void copyCAs() } }, '📋 คัดลอกรายชื่อ CA'),
        h('button', { disabled: !S.list.length, on: { click: () => void clearAll() } }, S.clearArmed ? 'กดอีกครั้งเพื่อยืนยัน' : 'ล้าง'),
        h('span', { class: 'note' }, scanLine),
      ),
      h('div', { class: 'note', style: 'margin-bottom:6px' }, chartCycleInfo(S.list.length, eligible, iv)),
      S.list.length ? renderTable() : h('div', { class: 'note' }, 'ยังไม่มีเหรียญ — วาง CA ด้านบน หรือกด Add to watchlist ในตารางมุมกราฟบนหน้า Dexscreener'),
    ),
    h('div', { class: 'card' },
      h('h2', null, '🔔 แจ้งเตือนล่าสุด'),
      S.log.length
        ? h('div', { class: 'log' }, S.log.slice(0, 50).map((x) =>
          h('div', null, h('span', { class: 'note' }, new Date(x.at).toLocaleString('th-TH')), ' ', h('b', null, x.title), ' — ', x.body)))
        : h('div', { class: 'note' }, 'ยังไม่มี'),
      h('div', { class: 'note', style: 'margin-top:6px' },
        'สแกนเบื้องหลังแม้ปิด popup (ต้องเปิด Chrome ไว้) · แจ้งเตือนราคาเด้งครั้งเดียวแล้วล้างค่า · สัญญาณกราฟเช็ควนทีละเหรียญเพราะ GeckoTerminal จำกัด ~10 ครั้ง/นาที'),
    ),
  ];
}

function renderTable(): HTMLElement {
  const sIcon: Record<string, string> = { pass: '✅', warn: '⚠️', fail: '❌' };
  const num = (w: WatchItem, k: 'above' | 'below') =>
    h('input', {
      type: 'number', step: 'any', placeholder: 'ราคา', value: w[k] == null ? '' : String(w[k]),
      on: {
        change: (e) => {
          const v = (e.target as HTMLInputElement).value;
          void send({ type: 'wl:update', id: w.id, patch: { [k]: v === '' ? null : Number(v) } });
        },
      },
    });
  const tfSel = (w: WatchItem) => h('select', {
    style: 'padding:2px', on: { change: (e) => void send({ type: 'wl:update', id: w.id, patch: { tf: (e.target as HTMLSelectElement).value as TfSetting } }) },
  }, ...(['auto', '5m', '15m', '1h', '4h'] as const).map((t) => {
    const o = h('option', { value: t }, t === 'auto' ? 'auto' : t);
    o.selected = w.tf === t;
    return o;
  }));
  return h('div', { style: 'overflow-x:auto' }, h('table', null,
    h('thead', null, h('tr', null,
      h('th', null, 'เหรียญ'), h('th', { class: 'num' }, 'ราคา'), h('th', { class: 'num' }, '24h'), h('th', null, 'ปลอดภัย'),
      h('th', null, 'สัญญาณกราฟ'), h('th', null, 'TF'), h('th', null, 'แจ้ง ≥'), h('th', null, 'แจ้ง ≤'), h('th', { title: 'แจ้งเมื่อเกิด setup' }, '🔔'), h('th', null, ''))),
    h('tbody', null, S.list.map((w) => h('tr', { class: w.safe === 'fail' ? 'unsafe' : w.hot ? 'hot' : '' },
      h('td', { class: 'sym' }, h('a', { class: 'sym', href: `https://dexscreener.com/${encodeURIComponent(w.chain)}/${encodeURIComponent(w.pair)}` }, w.symbol), h('span', { class: 'note' }, w.chain)),
      h('td', { class: 'num mono' }, w.last ? fmtPrice(w.last) : '–'),
      h('td', { class: 'num' }, w.ch24 == null ? '–' : h('span', { class: w.ch24 >= 0 ? 'pos' : 'neg' }, `${w.ch24 >= 0 ? '+' : ''}${Math.round(w.ch24)}%`)),
      h('td', { title: w.safeNote }, w.safe ? sIcon[w.safe] : '…'),
      h('td', { class: 'status', title: w.checked ? `เช็คล่าสุด ${new Date(w.checked).toLocaleTimeString('th-TH')}` : '' }, w.status || '–'),
      h('td', null, tfSel(w)),
      h('td', null, num(w, 'above')),
      h('td', null, num(w, 'below')),
      h('td', null, h('input', { type: 'checkbox', checked: w.setup, on: { change: (e) => void send({ type: 'wl:update', id: w.id, patch: { setup: (e.target as HTMLInputElement).checked } }) } })),
      h('td', null, h('button', { class: 'small', title: 'ลบ', on: { click: () => void send({ type: 'wl:remove', id: w.id }) } }, '✕')),
    )))));
}

async function doBulk(): Promise<void> {
  try {
    const r = await send({ type: 'wl:bulkAdd', text: S.bulkText });
    S.bulkText = '';
    S.msg = `รับ ${r.queued} รายการ — กำลังเช็คทีละตัว (ปิด popup ได้)`;
    S.msgIsBulk = true;
  } catch (e) {
    S.msg = e instanceof Error ? e.message : String(e);
  }
  render();
}

async function copyCAs(): Promise<void> {
  S.msgIsBulk = false;
  const txt = S.list.map((w) => w.token).join('\n');
  try {
    await navigator.clipboard.writeText(txt);
    S.msg = `คัดลอก ${S.list.length} CA แล้ว`;
  } catch {
    S.bulkText = txt;
    S.msg = 'คัดลอกอัตโนมัติไม่ได้ — ใส่รายชื่อไว้ในช่องด้านบนให้แล้ว';
  }
  render();
}

async function clearAll(): Promise<void> {
  if (!S.clearArmed) {
    S.clearArmed = true;
    render();
    setTimeout(() => { S.clearArmed = false; render(); }, 4000);
    return;
  }
  S.clearArmed = false;
  await send({ type: 'wl:clear' });
}

window.addEventListener('error', (ev) => reportError('popup', ev.error ?? ev.message));
window.addEventListener('unhandledrejection', (ev) => reportError('popup (unhandled)', ev.reason));
void loadAll().then(render, (e) => {
  reportError('popup: load', e);
  render();
});
