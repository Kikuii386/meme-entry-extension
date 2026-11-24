import { parsePairPath } from '../core/parse';
import type { TfKey, TfSetting } from '../core/types';
import { renderBacktest } from '../shared/backtestView';
import { h } from '../shared/dom';
import { send, type PairRef } from '../shared/messages';
import { Panel } from './panel';

const UI_KEY = 'panelUi';
const REFRESH_MS = 120_000;

let current: PairRef | null = null;
/** the pair whose data the panel is showing (may lag `current` while loading) */
let shown: PairRef | null = null;
let seq = 0;

const errText = (e: unknown): string => {
  const m = e instanceof Error ? e.message : String(e);
  return /context invalidated|Receiving end does not exist/i.test(m)
    ? 'extension ถูกอัปเดต/รีโหลด — รีเฟรชหน้านี้ (F5)'
    : m;
};

const panel = new Panel({
  onRefresh: () => current && void load(current),
  onTf: (tf) => {
    panel.set({ tf });
    void saveUi();
    if (current) void load(current);
  },
  onToggle: (collapsed) => {
    panel.set({ collapsed });
    void saveUi();
  },
  onWatch: () => void watch(),
  onBacktest: () => void backtest(),
});

async function saveUi(): Promise<void> {
  try {
    await chrome.storage.local.set({ [UI_KEY]: { collapsed: panel.state.collapsed, tf: panel.state.tf } });
  } catch {
    /* extension context gone */
  }
}

async function load(ref: PairRef): Promise<void> {
  const my = ++seq;
  const tf = panel.state.tf === 'auto' ? undefined : (panel.state.tf as TfKey);
  const keep = sameRef(ref, shown) ? {} : { safety: null, full: null, extra: null };
  panel.set({ visible: true, loading: 'safety', error: null, toast: null, ...keep });
  try {
    const safety = await send({ type: 'analyze:safety', ref });
    if (my !== seq) return;
    shown = ref;
    panel.set({ safety, loading: 'chart' });
    const full = await send({ type: 'analyze:full', ref, tf });
    if (my !== seq) return;
    panel.set({ full, loading: null });
  } catch (e) {
    if (my === seq) panel.set({ error: errText(e), loading: null });
  }
}

async function backtest(): Promise<void> {
  if (!current) return;
  const ref = current;
  const tf = panel.state.tf === 'auto' ? undefined : (panel.state.tf as TfKey);
  panel.set({ extra: h('div', { class: 'sec' }, h('span', { class: 'spin' }), ' กำลัง backtest (ดึง 300 แท่งจาก GeckoTerminal)…') });
  try {
    const saved = await send({ type: 'backtest:run', ref, tf });
    if (sameRef(ref, current)) panel.set({ extra: renderBacktest(saved) });
  } catch (e) {
    if (sameRef(ref, current)) panel.set({ extra: h('div', { class: 'sec err' }, `Backtest ไม่สำเร็จ: ${errText(e)}`) });
  }
}

async function watch(): Promise<void> {
  if (!current) return;
  try {
    const r = (await send({ type: 'wl:add', ref: current })) as { message: string };
    panel.set({ toast: r.message });
  } catch (e) {
    panel.set({ toast: errText(e) });
  }
}

const sameRef = (a: PairRef | null, b: PairRef | null) =>
  !!a && !!b && a.chain === b.chain && a.pair.toLowerCase() === b.pair.toLowerCase();

/** Dexscreener is a SPA: poll the URL instead of relying on page events (isolated world can't hook history). */
function checkUrl(): void {
  const ref = parsePairPath(location.pathname);
  if (sameRef(ref, current) || (!ref && !current)) return;
  current = ref;
  if (!ref) {
    seq++;
    shown = null;
    panel.set({ visible: false, safety: null, full: null, error: null });
    return;
  }
  void load(ref);
}

async function init(): Promise<void> {
  try {
    const r = await chrome.storage.local.get(UI_KEY);
    const ui = r[UI_KEY] as { collapsed?: boolean; tf?: TfSetting } | undefined;
    if (ui) panel.state = { ...panel.state, collapsed: !!ui.collapsed, tf: ui.tf ?? 'auto' };
  } catch {
    /* ignore */
  }
  checkUrl();
  setInterval(checkUrl, 800);
  window.addEventListener('popstate', checkUrl);
  // settings (position size, costs, strategy) affect the checklist and plan → re-run
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes.settings && current) void load(current);
  });
  setInterval(() => {
    if (current && document.visibilityState === 'visible' && !panel.state.collapsed && !panel.state.loading) void load(current);
  }, REFRESH_MS);
}

void init();
