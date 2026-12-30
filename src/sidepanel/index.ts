// Dexie Entry side panel (side-panel spec, v0.4) — replaces the popup. Loaded in <head>: the theme is
// set before the body exists (no flash), the UI is built once the DOM is ready.
//
// The panel stays open while tabs change and data arrives, so a data update never rebuilds a page:
// storage changes → reload → shell.update() + view.update(), which touch list containers and text only.
// The scroll position of `main`, the paste box (text, focus, caret), the open Watching group and the
// open sub-page all survive. A new view is built only when the user changes page.
import type { ThemePref } from '../core/settings';
import { onOld } from '../shared/build';
import { reportError, send, type BtProgress } from '../shared/messages';
import { buildShell, type Shell, type View } from './shell';
import { startLive, type Live } from './live';
import { activePair, loadAll, pairName, rememberTab, S, samePairRef, saveSettings, type Tab } from './store';
import { applyTheme, bootTheme, currentSystemDark, flipTheme, followSystem, resolveTheme } from './theme';
import { holdingView } from './pages/holding';
import { watchingView } from './pages/watching';
import { backtestView } from './pages/backtest';
import { settingsView, subPageView } from './pages/settings';

bootTheme();

let shell: Shell;
let live: Live | null = null;
let view: View | null = null;

const shownTheme = () => resolveTheme(S.settings.theme, currentSystemDark());

function makeView(): View {
  if (S.tab === 'settings' && S.page) return subPageView(S.page, { back: () => openPage(null), refresh });
  if (S.tab === 'holding') return holdingView();
  if (S.tab === 'watching') return watchingView({ refresh });
  if (S.tab === 'backtest') return backtestView({ refresh });
  return settingsView({ open: openPage, refresh, setTheme });
}

/** build the page for the current tab / sub-page and fade `main` in (opacity only, §6) */
function mount(): void {
  view?.destroy?.();
  view = makeView();
  const main = shell.main;
  main.replaceChildren(view.root);
  main.classList.toggle('fixed', !!view.fixed);
  main.scrollTop = 0;
  main.classList.remove('fade');
  void main.offsetWidth; // restart the fade
  main.classList.add('fade');
}

/** data changed: update in place */
function refresh(): void {
  shell.update();
  view?.update();
}

/** Settings → Theme: save the choice and show it now */
function setTheme(t: ThemePref): void {
  void saveSettings({ theme: t });
  applyTheme(resolveTheme(t, currentSystemDark()));
  refresh();
}

function pick(t: Tab): void {
  if (t === S.tab && !S.page) return;
  S.tab = t;
  S.page = null;
  rememberTab(t);
  shell.update();
  mount();
  if (t === 'backtest') void followPair();
}

function openPage(p: typeof S.page): void {
  S.page = p;
  if (p === 'diag') void send({ type: 'diag:get' }).then((d) => { S.diag = d; refresh(); }, () => undefined);
  mount();
}

/** Backtest follows the active tab (§1): the pair of the tab in front, looked up once per change */
async function followPair(): Promise<void> {
  const r = await activePair();
  if (samePairRef(r, S.pair) || (!r && !S.pair)) return;
  S.pair = r;
  S.pairName = null;
  S.btError = '';
  refresh();
  if (r) {
    const name = await pairName(r);
    if (samePairRef(r, S.pair)) {
      S.pairName = name;
      refresh();
    }
  }
}

let timer: ReturnType<typeof setTimeout> | null = null;
function onStorage(): void {
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => {
    timer = null;
    void loadAll().then(() => {
      applyTheme(shownTheme());
      if (S.page === 'diag') void send({ type: 'diag:get' }).then((d) => { S.diag = d; refresh(); }, () => undefined);
      refresh();
      live?.now();
    }, (e) => reportError('side panel: reload', e));
  }, 120);
}

async function start(): Promise<void> {
  shell = buildShell({
    pick,
    scanNow: () => live?.now(),
    flipTheme: () => {
      const t = flipTheme(shownTheme());
      applyTheme(t);
      void saveSettings({ theme: t });
      refresh();
    },
  });
  document.body.replaceChildren(shell.root);
  try {
    await loadAll(true);
  } catch (e) {
    reportError('side panel: load', e);
  }
  applyTheme(shownTheme());
  shell.update();
  mount();
  live = startLive(() => S.state, () => send({ type: 'live:prices' }), (p) => {
    S.live = p;
    refresh();
  });
  onOld(refresh);
  followSystem(() => S.settings.theme, (t) => applyTheme(t));
  chrome.storage.onChanged.addListener(onStorage);
  chrome.tabs.onActivated.addListener(() => void followPair());
  chrome.tabs.onUpdated.addListener((_id, info, tab) => {
    if (tab.active && (info.url || info.status === 'complete')) void followPair();
  });
  chrome.windows?.onFocusChanged?.addListener(() => void followPair());
  // backtest progress from the background (v0.4.5); never answered here — the background answers requests
  chrome.runtime.onMessage.addListener((m: unknown) => {
    const p = m as BtProgress | null;
    if (p?.type !== 'bt:progress' || !S.btRunning || !samePairRef(S.pair, p)) return;
    S.btProgress = p;
    refresh();
  });
  // "Last scan" turns red by the clock alone when the scanner goes quiet (v0.8.3)
  setInterval(refresh, 30_000);
  void followPair();
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => void start());
else void start();
