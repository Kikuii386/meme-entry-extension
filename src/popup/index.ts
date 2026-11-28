// Popup (v0.3 spec §8.5): 320 px, three text tabs — Holding (opens first) · Watching · Settings —
// and small links at the bottom of Settings to Backtest / Diagnostics / About (each with Back).
// Settings → Chart holds the arrow switches; the card on Dexscreener follows them through storage.sync.
import { DEFAULT_TOGGLES, normalizeToggles, TOGGLES_KEY, type ArrowToggles } from '../content/arrows';
import { TOGGLE_ROWS } from '../content/overlay';
import { parsePairPath } from '../core/parse';
import { normalizeSettings, type Settings } from '../core/settings';
import type { DisplayUnit } from '../core/format';
import { renderBacktest, type SavedBacktest } from '../shared/backtestView';
import { diagText, type DiagInfo } from '../shared/diag';
import { h, replaceChildren, type Child } from '../shared/dom';
import { reportError, send, type PairRef, type PopupState, type TelegramView } from '../shared/messages';
import { MAX_WL } from '../shared/watch';
import { holdingRows, lastScanText, watchingRows, type PopRow } from './model';
import { renderAbout, renderSettings } from './settingsTab';

type Tab = 'holding' | 'watching' | 'settings';
type Page = 'backtest' | 'diag' | 'about' | null;
const TABS: [Tab, string][] = [['holding', 'Holding'], ['watching', 'Watching'], ['settings', 'Settings']];

const S = {
  tab: 'holding' as Tab,
  page: null as Page,
  state: null as PopupState | null,
  settings: normalizeSettings(undefined),
  tg: null as TelegramView | null,
  backtest: null as SavedBacktest | null,
  diag: null as DiagInfo | null,
  paste: '',
  msg: '',
  showNoTrade: false,
  toggles: DEFAULT_TOGGLES as ArrowToggles,
  /** the Dexscreener pair open in the active tab (Backtest page) */
  pair: null as PairRef | null,
  btRunning: false,
  btError: '',
};

const app = document.getElementById('app')!;

async function loadAll(): Promise<void> {
  const [state, sync, local, tg] = await Promise.all([
    send({ type: 'pop:state' }).catch(() => null),
    chrome.storage.sync.get(['settings', TOGGLES_KEY]),
    chrome.storage.local.get(['lastBacktest', 'popupTab']),
    send({ type: 'tg:get' }).catch(() => null),
  ]);
  S.state = state;
  S.settings = normalizeSettings(sync.settings);
  S.toggles = normalizeToggles(sync[TOGGLES_KEY]);
  S.tg = tg;
  S.backtest = (local.lastBacktest as SavedBacktest | undefined)?.report ? (local.lastBacktest as SavedBacktest) : null;
  if (!S.page && TABS.some(([t]) => t === local.popupTab)) S.tab = local.popupTab as Tab;
}

export async function saveSettings(patch: Partial<Settings>): Promise<void> {
  S.settings = normalizeSettings({ ...S.settings, ...patch });
  try {
    await chrome.storage.sync.set({ settings: S.settings });
  } catch (e) {
    S.msg = e instanceof Error ? e.message : String(e);
    reportError('popup: settings', e);
    render();
  }
}

const open = (url: string) => void chrome.tabs.create({ url });

function table(rows: PopRow[], opts: { unwatch?: boolean } = {}): HTMLElement {
  return h('table', null, rows.map((r) => h('tr', { class: 'row', on: { click: () => open(r.url) } },
    h('td', { title: r.name }, r.name),
    h('td', { class: 'c' }, r.chain),
    h('td', { class: `s ${r.status.tone ?? ''}` }, r.status.text),
    opts.unwatch && r.watchId
      ? h('td', { class: 'v' },
        h('span', { class: `${r.value.tone ?? ''}` }, r.value.text),
        h('button', { class: 'hover', style: 'margin-left:6px', on: { click: (e) => { e.stopPropagation(); void send({ type: 'wl:remove', id: r.watchId! }); } } }, 'Unwatch'))
      : h('td', { class: `v ${r.value.tone ?? ''}` }, r.value.text))));
}

function renderHolding(): Child {
  const rows = holdingRows(S.state?.holdings ?? []);
  return [
    rows.length ? table(rows) : h('p', { class: 'note' }, 'No trades held'),
    h('p', { class: 'note line' }, lastScanText(S.state?.lastScan ?? null)),
  ];
}

async function addLinks(): Promise<void> {
  try {
    const r = await send({ type: 'wl:addLinks', text: S.paste });
    S.msg = r.rejected.length ? 'Paste a Dexscreener pair link' : r.queued ? `Adding ${r.queued}` : '';
    if (!r.rejected.length) S.paste = '';
  } catch (e) {
    S.msg = e instanceof Error ? e.message : String(e);
  }
  render();
}

function renderWatching(): Child {
  const list = S.state?.list ?? [];
  const { rows, noTrade } = watchingRows(list, S.settings.displayUnit);
  const input = h('textarea', { rows: 1, placeholder: 'Paste Dexscreener pair links', value: S.paste, on: { input: (e) => (S.paste = (e.target as HTMLTextAreaElement).value) } });
  return [
    h('div', { class: 'add' }, input, h('button', { disabled: list.length >= MAX_WL, on: { click: () => void addLinks() } }, 'Add')),
    S.msg ? h('p', { class: 'note' }, S.msg) : null,
    rows.length || noTrade.length ? table(rows, { unwatch: true }) : h('p', { class: 'note' }, 'Nothing watched yet'),
    noTrade.length
      ? h('p', null, h('button', { on: { click: () => { S.showNoTrade = !S.showNoTrade; render(); } } }, `No trade (${noTrade.length})`))
      : null,
    S.showNoTrade && noTrade.length ? table(noTrade, { unwatch: true }) : null,
    h('p', { class: 'note line' }, `${list.length} of ${MAX_WL}`),
  ];
}

/** Settings → Chart: Entry signals / Sell signals / Closed trades, On / Off as text (same keys the card reads) */
export function chartGroup(t: ArrowToggles, onToggle: (k: keyof ArrowToggles) => void): HTMLElement[] {
  return [
    h('div', { class: 'sec' }, 'Chart'),
    h('div', { class: 'kv' }, TOGGLE_ROWS.flatMap(([k, label]) => [
      h('span', null, label),
      h('button', { class: t[k] ? 'on' : '', on: { click: () => onToggle(k) } }, t[k] ? 'On' : 'Off'),
    ])),
  ];
}

async function toggleArrows(k: keyof ArrowToggles): Promise<void> {
  S.toggles = { ...S.toggles, [k]: !S.toggles[k] };
  render();
  try {
    await chrome.storage.sync.set({ [TOGGLES_KEY]: S.toggles });
  } catch (e) {
    reportError('popup: toggles', e);
  }
}

/** the Dexscreener pair in the active tab, or null */
export async function activePair(): Promise<PairRef | null> {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    const u = tab?.url ? new URL(tab.url) : null;
    if (!u || !/(^|\.)dexscreener\.com$/.test(u.hostname)) return null;
    return parsePairPath(u.pathname);
  } catch {
    return null;
  }
}

/** Backtest page: "Backtest this pair" on a pair page, otherwise "Open a pair on Dexscreener"; the last result below */
export function backtestPage(pair: PairRef | null, saved: SavedBacktest | null, o: { running: boolean; error: string; run(): void }): Child {
  return [
    pair
      ? h('p', null, h('button', { disabled: o.running, on: { click: () => o.run() } }, o.running ? 'Running' : 'Backtest this pair'))
      : h('p', { class: 'note' }, 'Open a pair on Dexscreener'),
    o.error ? h('p', { class: 'note down' }, o.error) : null,
    saved ? h('div', { class: 'bt' }, renderBacktest(saved)) : null,
  ];
}

async function runBacktest(): Promise<void> {
  if (!S.pair) return;
  S.btRunning = true;
  S.btError = '';
  render();
  try {
    S.backtest = await send({ type: 'backtest:run', ref: S.pair });
  } catch (e) {
    S.btError = e instanceof Error ? e.message : String(e);
  }
  S.btRunning = false;
  render();
}

async function loadDiag(): Promise<void> {
  S.diag = await send({ type: 'diag:get' }).catch(() => null);
}

function renderPage(p: NonNullable<Page>): Child {
  const back = h('nav', null, h('button', { on: { click: () => { S.page = null; render(); } } }, 'Back'), h('span', { class: 'muted' }, p === 'backtest' ? 'Backtest' : p === 'diag' ? 'Diagnostics' : 'About'));
  let body: Child;
  if (p === 'backtest') {
    body = backtestPage(S.pair, S.backtest, { running: S.btRunning, error: S.btError, run: () => void runBacktest() });
  } else if (p === 'diag') {
    const d = S.diag;
    body = [
      h('div', { class: 'links' },
        h('button', { disabled: !d, on: { click: () => void copyDiag() } }, 'Copy'),
        h('button', { disabled: !d?.errors.length, on: { click: () => void send({ type: 'diag:clear' }).then(loadDiag).then(render) } }, 'Clear log'),
        S.msg ? h('span', { class: 'note' }, S.msg) : null),
      d ? h('p', { class: 'note' }, `${d.version}  schema ${d.schemaVersion ?? '?'}  watching ${d.watchlist.count}`) : h('p', { class: 'note' }, 'Loading'),
      d?.telegram ? h('p', { class: 'note' }, `Telegram ${d.telegram.ready ? 'set' : 'not set'}  from this computer ${d.telegram.sendFromHere ? 'On' : 'Off'}${d.telegram.status.lastError ? `  last error ${d.telegram.status.lastError}` : ''}`) : null,
      h('div', { class: 'log' }, (d?.errors ?? []).map((e) =>
        h('div', null, h('span', { class: 'muted' }, new Date(e.last).toLocaleString('en-GB')), ` ${e.source}  ${e.message}${e.count > 1 ? `  ×${e.count}` : ''}`))),
    ];
  } else body = renderAbout();
  return [back, h('main', null, body)];
}

async function copyDiag(): Promise<void> {
  await loadDiag();
  if (!S.diag) return;
  try {
    await navigator.clipboard.writeText(diagText(S.diag));
    S.msg = 'Copied';
  } catch {
    S.msg = 'Copy failed';
  }
  render();
}

function render(): void {
  if (S.page) {
    replaceChildren(app, ...([renderPage(S.page)].flat() as Node[]));
    return;
  }
  const nav = h('nav', null, TABS.map(([t, label]) => h('button', {
    class: S.tab === t ? 'on' : '',
    on: { click: () => { S.tab = t; S.msg = ''; void chrome.storage.local.set({ popupTab: t }).catch(() => undefined); render(); } },
  }, label)));
  const body = S.tab === 'holding' ? renderHolding() : S.tab === 'watching' ? renderWatching() : settingsBody();
  replaceChildren(app, nav, h('main', null, body));
}

/** the settings rows with the Chart group placed above the Backtest / Diagnostics / About links */
function settingsBody(): Child {
  const rows = [renderSettings(S.settings, S.tg, {
      save: (p) => void saveSettings(p),
      tg: (p) => void send({ type: 'tg:save', ...p }).then((v) => { S.tg = v; S.msg = ''; render(); }, (e: unknown) => { S.msg = String(e instanceof Error ? e.message : e); render(); }),
      test: () => void send({ type: 'tg:test' }).then((v) => { S.tg = v; S.msg = 'Test sent'; render(); }, (e: unknown) => { S.msg = String(e instanceof Error ? e.message : e); render(); }),
      page: (p) => {
        S.page = p;
        S.msg = '';
        if (p === 'diag') void loadDiag().then(render);
        if (p === 'backtest') void activePair().then((r) => { S.pair = r; render(); });
        render();
      },
    }, S.msg)].flat() as Child[];
  const links = rows.pop();
  return [unitRow(S.settings.displayUnit, (u) => void saveSettings({ displayUnit: u })), ...rows, ...chartGroup(S.toggles, (k) => void toggleArrows(k)), links];
}

/** Settings: "Show values as  Market cap / Price" (stored values stay prices; only the display changes) */
export function unitRow(unit: DisplayUnit, onPick: (u: DisplayUnit) => void): HTMLElement {
  const pick = (u: DisplayUnit, label: string) => h('button', { class: unit === u ? 'on' : '', on: { click: () => onPick(u) } }, label);
  return h('div', { class: 'kv' }, h('span', null, 'Show values as'), h('span', null, pick('mcap', 'Market cap'), ' / ', pick('price', 'Price')));
}

// Re-render on storage changes, never while the user is typing (it would steal focus).
let pending = false;
function rerender(): void {
  const a = document.activeElement;
  if (a && /^(INPUT|TEXTAREA)$/.test(a.tagName)) {
    pending = true;
    return;
  }
  pending = false;
  render();
}
document.addEventListener('focusout', () => setTimeout(() => pending && rerender(), 0));
chrome.storage.onChanged.addListener(() => void loadAll().then(rerender));

loadAll().then(render, (e) => {
  reportError('popup: load', e);
  render();
});
