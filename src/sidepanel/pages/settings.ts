// Settings page (side-panel spec §5, Settings.dc.html): Trading · Chart · Appearance · Backup · Telegram (last),
// then Diagnostics / About as sub-pages with Back. The form is built once; update() sets values and
// states in place and never overwrites a field the user is typing in.
import { TOGGLE_ROWS } from '../../content/overlay';
import { costPct, STOP_PCT, type ThemePref } from '../../core/settings';
import type { DisplayUnit } from '../../core/format';
import { BUILD } from '../../shared/build';
import { browserName, cycleLine, diagText, netLine, shareLine, slowText } from '../../shared/diag';
import { h, setAttr, type Child } from '../../shared/dom';
import { send } from '../../shared/messages';
import { LIMITATIONS } from '../../core/safety';
import type { View } from '../shell';
import { errText, S, saveSettings, saveToggles, type SubPage } from '../store';
import { field, section, segmented, switchRow, text, titleRow } from '../ui';
import { backupLine } from '../model';

/** "50%", "50", " 50 % " → 50 (clamped to the stop limits); NaN when it isn't a number */
export function parseStopPct(v: string): number {
  const n = Number(v.replace(/[%\s]/g, ''));
  return Number.isFinite(n) && v.trim() !== '' ? Math.min(STOP_PCT.max, Math.max(STOP_PCT.min, Math.round(n))) : NaN;
}

/** "0.7%", "0.7", " 2 % " → 0.7 / 2 (clamped to 0–10, step 0.1); NaN when it isn't a number */
export function parseCostPct(v: string): number {
  return costPct(v.replace(/[%\s]/g, '')) ?? NaN;
}

const focused = (el: Element) => document.activeElement === el;

export function settingsView(a: { open(p: SubPage): void; refresh(): void; setTheme(t: ThemePref): void }): View {
  // ---- Trading ----
  const stop = h('input', { type: 'text', class: 'num', attrs: { inputmode: 'numeric', autocomplete: 'off' } });
  stop.addEventListener('change', () => {
    const n = parseStopPct(stop.value);
    if (Number.isFinite(n)) void saveSettings({ stopPct: n }).then(a.refresh);
    stop.value = `${Number.isFinite(n) ? n : S.settings.stopPct}%`;
  });
  // trading cost per buy or sell (owner, 2 Dec): the backtest uses it, the note shows the value used
  const cost = h('input', { type: 'text', class: 'num', attrs: { inputmode: 'decimal', autocomplete: 'off' } });
  cost.addEventListener('change', () => {
    const n = parseCostPct(cost.value);
    if (Number.isFinite(n)) void saveSettings({ costPerLegPct: n }).then(a.refresh);
    cost.value = `${Number.isFinite(n) ? n : S.settings.costPerLegPct}%`;
  });
  const unit = segmented<DisplayUnit>('Show values as', [['mcap', 'Market cap'], ['price', 'Price']], S.settings.displayUnit, (u) => {
    void saveSettings({ displayUnit: u }).then(a.refresh);
    unit.set(u);
  });

  // ---- Chart (the card on Dexscreener reads the same switches) ----
  const chart = TOGGLE_ROWS.map(([k, label]) => {
    const sw = switchRow(label, null, S.toggles[k], () => {
      void saveToggles({ ...S.toggles, [k]: !S.toggles[k] });
      sw.set(S.toggles[k]);
    });
    return { k, sw };
  });

  // ---- Appearance ----
  const theme = segmented<ThemePref>('Theme', [['system', 'System'], ['light', 'Light'], ['dark', 'Dark']], S.settings.theme, (t) => {
    a.setTheme(t);
    theme.set(t);
  });

  // ---- Telegram ----
  const token = h('input', { type: 'password', class: 'num', attrs: { autocomplete: 'off', spellcheck: 'false' } });
  const chat = h('input', { type: 'text', class: 'num', attrs: { autocomplete: 'off', spellcheck: 'false' } });
  const topic = h('span', { class: 'note' });
  const tgSave = (p: { token?: string; chatId?: string; sendFromHere?: boolean }) =>
    send({ type: 'tg:save', ...p }).then((v) => { S.tg = v; S.tgError = ''; a.refresh(); }, (e: unknown) => { S.tgError = errText(e); a.refresh(); });
  token.addEventListener('change', () => {
    const v = token.value.trim();
    if (!v) return;
    token.value = '';
    void tgSave({ token: v });
  });
  chat.addEventListener('change', () => void tgSave({ chatId: chat.value.trim() }));
  const sendHere = switchRow('Send from this computer', 'This computer scans and sends. Turn it on for one only', !!S.tg?.sendFromHere, () => void tgSave({ sendFromHere: !S.tg?.sendFromHere }));
  // v0.4.6: warn when the forming bar's RSI reaches 80 (stop / floor warnings are always on); synced setting
  const earlyRsi = switchRow('Early RSI alerts', 'Stop and Floor warnings are always on', S.settings.earlyRsi, () => {
    void saveSettings({ earlyRsi: !S.settings.earlyRsi }).then(a.refresh);
    earlyRsi.set(S.settings.earlyRsi); // saveSettings updates S.settings before its first await
  });
  // v0.7.0 (owner, 3 Dec): "Entry reached" when a watched coin's forming bar reaches Buy below; synced, on by default
  const earlyEntry = switchRow('Warn when price reaches Buy below', 'The bar close decides', S.settings.earlyEntry, () => {
    void saveSettings({ earlyEntry: !S.settings.earlyEntry }).then(a.refresh);
    earlyEntry.set(S.settings.earlyEntry);
  });
  // v0.8.8: an unanswered Stop / Sell all is said again; synced, on by default
  const remind = switchRow('Repeat Stop and Sell all alerts', 'Every 15 min until Closed, 3 times at most', S.settings.remindSell, () => {
    void saveSettings({ remindSell: !S.settings.remindSell }).then(a.refresh);
    remind.set(S.settings.remindSell);
  });
  const test = h('button', { type: 'button', class: 'ghost outline', on: { click: () => void sendTest() } });
  const tgErr = h('p', { class: 'note clay', attrs: { 'aria-live': 'polite' } });
  let sentTimer: ReturnType<typeof setTimeout> | null = null;
  async function sendTest(): Promise<void> {
    if (S.test !== 'idle' || !S.tg?.ready) return;
    S.test = 'sending';
    S.tgError = '';
    a.refresh();
    try {
      S.tg = await send({ type: 'tg:test' });
      S.test = 'sent';
      if (sentTimer) clearTimeout(sentTimer);
      sentTimer = setTimeout(() => { S.test = 'idle'; a.refresh(); }, 2000);
    } catch (e) {
      S.test = 'idle';
      S.tgError = errText(e);
    }
    a.refresh();
  }

  // v0.8.1: one alert of each tier to the chat (🟨 edited to ⚪ after 10 s, 🟥, 🟩, ☑️) — any computer with the token
  const samples = h('button', { type: 'button', class: 'ghost outline', on: { click: () => void sendSamples() } });
  let samplesTimer: ReturnType<typeof setTimeout> | null = null;
  async function sendSamples(): Promise<void> {
    if (S.samples !== 'idle' || !S.tg?.ready) return;
    S.samples = 'sending';
    S.tgError = '';
    a.refresh();
    try {
      S.tg = await send({ type: 'tg:samples' });
      S.samples = 'sent';
      if (samplesTimer) clearTimeout(samplesTimer);
      samplesTimer = setTimeout(() => { S.samples = 'idle'; a.refresh(); }, 2000);
    } catch (e) {
      S.samples = 'idle';
      S.tgError = errText(e);
    }
    a.refresh();
  }

  // ---- Backup (v0.4.2): URL and key masked like the bot token; Back up now / Restore with a confirm step ----
  const bkUrl = h('input', { type: 'text', class: 'num', attrs: { autocomplete: 'off', spellcheck: 'false', inputmode: 'url' } });
  const bkKey = h('input', { type: 'password', class: 'num', attrs: { autocomplete: 'off', spellcheck: 'false' } });
  const bkLine = h('p', { class: 'note', attrs: { 'aria-live': 'polite' } });
  const bkErr = h('p', { class: 'note clay', attrs: { 'aria-live': 'polite' } });
  const bkMsg = h('p', { class: 'note' });
  const bkSave = (p: { url?: string; key?: string }) =>
    send({ type: 'backup:save', ...p }).then((v) => { S.backup = v; S.bkError = ''; a.refresh(); }, (e: unknown) => { S.bkError = errText(e); a.refresh(); });
  for (const [input, k] of [[bkUrl, 'url'], [bkKey, 'key']] as const) {
    input.addEventListener('change', () => {
      const v = input.value.trim();
      if (!v) return;
      input.value = '';
      void bkSave({ [k]: v });
    });
  }
  const bkNow = h('button', { type: 'button', class: 'ghost outline', on: { click: () => void backUpNow() } });
  const bkRestore = h('button', { type: 'button', class: 'ghost outline', on: { click: () => void checkRestore() } });
  const bkSummary = h('p', { class: 'note' });
  const bkYes = h('button', { type: 'button', class: 'fill', on: { click: () => void doRestore() } }, 'Restore');
  const bkNo = h('button', { type: 'button', class: 'ghost', on: { click: () => { S.bkConfirm = null; a.refresh(); } } }, 'Cancel');
  const bkConfirm = h('div', { class: 'bk-confirm', attrs: { role: 'group', 'aria-label': 'Restore from backup' } }, bkSummary, h('div', { class: 'row' }, bkNo, bkYes));
  // v0.7.1: Back up now with an empty backup or less than half of the last one asks first
  const bkReplaceText = h('p', { class: 'note' });
  const bkReplaceYes = h('button', { type: 'button', class: 'fill', on: { click: () => { S.bkReplace = null; void backUpNow(true); } } }, 'Replace');
  const bkReplaceNo = h('button', { type: 'button', class: 'ghost', on: { click: () => { S.bkReplace = null; a.refresh(); } } }, 'Cancel');
  const bkReplace = h('div', { class: 'bk-confirm bk-replace', attrs: { role: 'group', 'aria-label': 'Replace the backup' } }, bkReplaceText, h('div', { class: 'row' }, bkReplaceNo, bkReplaceYes));
  async function busy(kind: typeof S.bkBusy, fn: () => Promise<void>): Promise<void> {
    if (S.bkBusy !== 'idle') return;
    S.bkBusy = kind;
    S.bkError = '';
    S.bkMsg = '';
    a.refresh();
    try {
      await fn();
    } catch (e) {
      S.bkError = errText(e);
    }
    S.bkBusy = 'idle';
    a.refresh();
  }
  const backUpNow = (confirm = false) => busy('saving', async () => {
    S.bkReplace = null;
    const r = await send({ type: 'backup:now', ...(confirm ? { confirm: true } : {}) });
    S.backup = r.view;
    if (r.outcome === 'confirm') S.bkReplace = r.message ?? 'Replace the backup?';
  });
  const checkRestore = () => busy('checking', async () => {
    S.bkConfirm = null;
    S.bkConfirm = await send({ type: 'backup:preview' });
  });
  const doRestore = () => {
    const c = S.bkConfirm;
    if (!c) return Promise.resolve();
    return busy('restoring', async () => {
      try {
        const r = await send({ type: 'backup:restore', savedAt: c.savedAt });
        const parts = [`Restored ${r.trades} trade${r.trades === 1 ? '' : 's'}, ${r.closed} closed, ${r.watching} watching`];
        if (r.watchFull) parts.push(`${r.watchFull} not added, Watching is full`);
        if (r.tokenMissing) parts.push('Enter the bot token again');
        S.bkMsg = parts.join('. ');
      } finally {
        S.bkConfirm = null;
      }
    });
  };

  const bkBtns = h('div', { class: 'field bk-btns' }, bkNow, bkRestore, bkConfirm, bkReplace, bkMsg, bkErr);
  const root = h('div', { class: 'page settings' },
    titleRow('Settings'),
    section('Trading', field('stop', 'Stop loss', stop), field('cost', 'Trading cost per buy or sell', cost), h('div', { class: 'field' }, h('span', { class: 'f-label' }, 'Show values as'), unit.el)),
    section('Chart', chart.map((c) => c.sw.el)),
    section('Appearance', h('div', { class: 'field' }, h('span', { class: 'f-label' }, 'Theme'), theme.el)),
    section('Backup',
      field('bk-url', 'Backup URL', bkUrl),
      field('bk-key', 'Backup key', bkKey, bkLine),
      bkBtns,
      browserName(navigator.userAgent) === 'Edge' ? h('p', { class: 'note bk-edge' }, 'Edge syncs with the Microsoft account, not Google') : null),
    section('Telegram',
      field('token', 'Bot token', token),
      field('chat', 'Group chat ID', chat, topic),
      sendHere.el,
      earlyEntry.el,
      earlyRsi.el,
      remind.el,
      h('div', { class: 'field' }, test, samples, tgErr)),
    h('nav', { class: 'links' },
      h('button', { type: 'button', class: 'ghost', on: { click: () => a.open('diag') } }, 'Diagnostics'),
      h('button', { type: 'button', class: 'ghost', on: { click: () => a.open('about') } }, 'About')));

  const update = () => {
    const s = S.settings;
    if (!focused(stop)) stop.value = `${s.stopPct}%`;
    if (!focused(cost)) cost.value = `${s.costPerLegPct}%`;
    unit.set(s.displayUnit);
    theme.set(s.theme);
    for (const c of chart) c.sw.set(S.toggles[c.k]);
    token.placeholder = S.tg?.token || 'Bot token';
    if (!focused(chat)) chat.value = S.tg?.chatId ?? '';
    text(topic, S.tg?.threadId ? `Topic ${S.tg.threadId}` : '');
    topic.hidden = !S.tg?.threadId;
    sendHere.set(!!S.tg?.sendFromHere);
    earlyRsi.set(S.settings.earlyRsi);
    earlyEntry.set(S.settings.earlyEntry);
    remind.set(S.settings.remindSell);
    text(test, S.test === 'sending' ? 'Sending test message' : S.test === 'sent' ? 'Test message sent' : 'Send test message');
    setAttr(test, 'aria-busy', S.test === 'sending' ? 'true' : 'false');
    test.disabled = !S.tg?.ready;
    text(samples, S.samples === 'sending' ? 'Sending sample alerts' : S.samples === 'sent' ? 'Sample alerts sent' : 'Send sample alerts');
    setAttr(samples, 'aria-busy', S.samples === 'sending' ? 'true' : 'false');
    samples.disabled = !S.tg?.ready;
    text(tgErr, S.tgError);
    tgErr.hidden = !S.tgError;

    const b = S.backup;
    bkUrl.placeholder = b?.url || 'https://script.google.com/macros/s/…/exec';
    bkKey.placeholder = b?.key || 'Backup key';
    const line = backupLine(b);
    text(bkLine, line.text);
    bkLine.className = `note ${line.tone === 'muted' ? '' : line.tone}`.trim();
    bkLine.hidden = !b?.set || !line.text;
    text(bkNow, S.bkBusy === 'saving' ? 'Backing up' : 'Back up now');
    text(bkRestore, S.bkBusy === 'checking' ? 'Reading backup' : S.bkBusy === 'restoring' ? 'Restoring' : 'Restore from backup');
    setAttr(bkNow, 'aria-busy', S.bkBusy === 'saving' ? 'true' : 'false');
    setAttr(bkRestore, 'aria-busy', S.bkBusy === 'checking' || S.bkBusy === 'restoring' ? 'true' : 'false');
    bkNow.disabled = bkRestore.disabled = !b?.set || S.bkBusy !== 'idle';
    bkConfirm.hidden = !S.bkConfirm;
    bkReplace.hidden = !S.bkReplace;
    text(bkReplaceText, S.bkReplace ?? '');
    bkReplaceYes.disabled = S.bkBusy !== 'idle';
    // a computer that never wrote or restored a backup: Restore first (v0.7.1)
    if (b?.fresh && bkBtns.firstChild !== bkRestore) bkBtns.insertBefore(bkRestore, bkNow);
    else if (!b?.fresh && bkBtns.firstChild !== bkNow) bkBtns.insertBefore(bkNow, bkRestore);
    text(bkSummary, S.bkConfirm ? `Restore ${S.bkConfirm.summary}? Trades and Watching are added, settings are replaced.` : '');
    bkYes.disabled = S.bkBusy !== 'idle';
    text(bkMsg, S.bkMsg);
    bkMsg.hidden = !S.bkMsg;
    text(bkErr, S.bkError);
    bkErr.hidden = !S.bkError;
  };
  update();
  return { root, update, destroy: () => { if (sentTimer) clearTimeout(sentTimer); S.bkConfirm = null; S.bkReplace = null; S.bkMsg = ''; } };
}

/** About: the only place for long text (Thai, as before) */
export function aboutBody(): Child {
  return [
    h('p', null, 'Dexie Entry กรอง altcoin บน Dexscreener ด้วยข้อมูล Dexscreener (6 ข้อ), หาจุดเข้า Drop 15m (ไม่เข้าเมื่อลงเกิน 50% ใน 3 วัน หรือเมื่อซื้อขายบาง: แท่งไม่มีการเทรดเกิน 25% ใน 3 วัน) และบอกจุดขายตามกฎที่ตัดสินตอนแท่ง 15m ปิด (ขาย 10% เมื่อ RSI ≥ 80 และราคาปิดเหนือราคาเข้า — RSI แบบเดียวกับกราฟ นับเฉพาะแท่งที่มีการเทรด, ขายหมดเมื่อปิดที่ floor = ครึ่งหนึ่งของกำไรตอนขายครั้งแรก หรือต่ำกว่า, stop เมื่อปิดที่ stop หรือต่ำกว่า; ทุนยังไม่คืนขายได้ทั้ง 10 ส่วน ทุนคืนแล้ว 10% สุดท้ายเก็บไว้) พร้อมเตือนก่อนแท่งปิดเมื่อราคาแตะ stop / floor — สถานะไม้มาจากการกดปุ่มของคุณเท่านั้น'),
    h('p', null, 'Telegram: สัญลักษณ์หน้าหัวข้อบอกว่าต้องทำอะไร — สี่เหลี่ยมแดง ขายเลย, สี่เหลี่ยมเขียว เข้าเลย, สี่เหลี่ยมเหลือง เตือนล่วงหน้า (แท่งยังไม่ปิด), วงกลมขาว จบแล้วไม่ต้องทำอะไร (ข้อความเตือนเดิมถูกแก้ตอนแท่งปิด ไม่ส่งใหม่), เครื่องหมายถูก ปุ่มที่คุณกดเอง (เงียบ) — ลองดูได้ที่ Settings → Telegram → Send sample alerts'),
    h('p', null, 'ข้อมูล: Dexscreener (ราคา/ตลาด), แท่งเทียนจากกราฟบนหน้าเหรียญหรือ GeckoTerminal 15m, ส่งแจ้งเตือนผ่าน Telegram Bot API เมื่อตั้งค่าไว้ — ไม่ต่อ wallet ไม่ส่งคำสั่งซื้อขาย'),
    h('p', { class: 'sec' }, 'ข้อจำกัด'),
    h('ul', null, LIMITATIONS.map((t) => h('li', null, t))),
    h('p', { class: 'note' }, 'ไม่ใช่คำแนะนำทางการเงิน ไม่รับประกันกำไร เหรียญมีมเหลือศูนย์ได้'),
  ];
}

/** Diagnostics / About: the existing content, with Back */
export function subPageView(p: NonNullable<SubPage>, a: { back(): void; refresh(): void }): View {
  const back = h('button', { type: 'button', class: 'ghost back', on: { click: () => a.back() } }, 'Back');
  const title = titleRow(p === 'diag' ? 'Diagnostics' : 'About', back);
  if (p === 'about') return { root: h('div', { class: 'page about' }, title, h('div', { class: 'prose' }, aboutBody())), update() {} };

  const copy = h('button', { type: 'button', class: 'ghost', on: { click: () => void doCopy() } }, 'Copy');
  const clear = h('button', { type: 'button', class: 'ghost', on: { click: () => void send({ type: 'diag:clear' }).then(() => send({ type: 'diag:get' })).then((d) => { S.diag = d; a.refresh(); }, () => undefined) } }, 'Clear log');
  const msg = h('span', { class: 'note' });
  const info = h('div', { class: 'diag-info' });
  const log = h('div', { class: 'log' });
  async function doCopy(): Promise<void> {
    const d = await send({ type: 'diag:get' }).catch(() => null);
    if (d) S.diag = d;
    try {
      if (!S.diag) throw new Error('no data');
      await navigator.clipboard.writeText(diagText(S.diag));
      S.diagMsg = 'Copied';
    } catch {
      S.diagMsg = 'Copy failed';
    }
    a.refresh();
  }
  const update = () => {
    const d = S.diag;
    copy.disabled = !d;
    clear.disabled = !d?.errors.length && !d?.slow?.length;
    text(msg, S.diagMsg);
    info.replaceChildren(...[
      h('p', { class: 'note' }, d ? `${d.version}  schema ${d.schemaVersion ?? '?'}  watching ${d.watchlist.count}  panel ${BUILD}  background ${d.build ?? '?'}` : 'Loading'),
      d ? h('p', { class: 'note' }, `browser: ${browserName(d.userAgent)}`) : null,
      d ? h('p', { class: 'note' }, shareLine(d.share, Date.now())) : null,
      d ? h('p', { class: 'note' }, cycleLine(d.meta)) : null,
      d ? h('p', { class: 'note' }, netLine(d.net)) : null,
      d?.telegram ? h('p', { class: 'note' }, `Telegram ${d.telegram.ready ? 'set' : 'not set'}  from this computer ${d.telegram.sendFromHere ? 'On' : 'Off'}${d.telegram.status.lastError ? `  last error ${d.telegram.status.lastError}` : ''}`) : null,
      d?.backup ? h('p', { class: 'note' }, `Backup ${d.backup.set ? 'set' : 'not set'}  last ok ${d.backup.lastOkAt ? new Date(d.backup.lastOkAt).toLocaleString('en-GB') : 'never'}${d.backup.lastError ? `  last error ${d.backup.lastError}` : ''}`) : null,
      ...(d?.slow ?? []).map((s) => h('p', { class: 'note' }, `slow load ${new Date(s.at).toLocaleString('en-GB')}  ${slowText(s)}`)),
    ].filter((x): x is HTMLParagraphElement => !!x));
    log.replaceChildren(...(d?.errors ?? []).map((e) =>
      h('div', { class: 'log-e' }, h('span', { class: 'muted num' }, new Date(e.last).toLocaleString('en-GB')), h('span', null, `${e.source}  ${e.message}${e.count > 1 ? `  ×${e.count}` : ''}`))));
    log.hidden = !d?.errors.length;
  };
  update();
  return { root: h('div', { class: 'page diag' }, title, h('div', { class: 'links' }, copy, clear, msg), info, log), update, destroy: () => { S.diagMsg = ''; } };
}
