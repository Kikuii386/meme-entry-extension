// Side panel state (side-panel spec §1): the same data, messages and actions the popup used — only the
// rendering is new. The panel stays open, so everything here is reloaded on storage changes and the
// views update in place (index.ts).
import { DEFAULT_TOGGLES, normalizeToggles, TOGGLES_KEY, type ArrowToggles } from '../content/arrows';
import { parsePairPath } from '../core/parse';
import { normalizeSettings, type Settings } from '../core/settings';
import type { SavedBacktest } from '../shared/backtestView';
import type { DiagInfo } from '../shared/diag';
import { reportError, send, type BtProgress, type LivePrice, type PairRef, type PopupState, type TelegramView } from '../shared/messages';
import type { BackupView } from '../background/backup';

export type Tab = 'holding' | 'watching' | 'backtest' | 'settings';
export type SubPage = 'diag' | 'about' | null;
export type Group = 'ready' | 'waiting' | 'no';
export const TABS: Tab[] = ['holding', 'watching', 'backtest', 'settings'];
export const GROUPS: Group[] = ['ready', 'waiting', 'no'];

/** chrome.storage.local keys of the panel: the last tab (the popup's key, kept) and the open Watching group */
export const TAB_KEY = 'popupTab';
export const GROUP_KEY = 'watchGroup';

export const S = {
  tab: 'holding' as Tab,
  page: null as SubPage,
  state: null as PopupState | null,
  /** a viewer's live prices (v0.8.9), laid over the state */
  live: {} as Record<string, LivePrice>,
  settings: normalizeSettings(undefined),
  toggles: DEFAULT_TOGGLES as ArrowToggles,
  tg: null as TelegramView | null,
  backtest: null as SavedBacktest | null,
  diag: null as DiagInfo | null,
  /** the open Watching group; null = all closed */
  group: 'ready' as Group | null,
  /** the Dexscreener pair in the active tab (Backtest page) and its name once looked up */
  pair: null as PairRef | null,
  pairName: null as string | null,
  btRunning: false,
  /** where the running backtest is (v0.4.5): reading the chart, GeckoTerminal page k of n, running */
  btProgress: null as BtProgress | null,
  btError: '',
  /** message under the Watching form */
  addMsg: '',
  test: 'idle' as 'idle' | 'sending' | 'sent',
  /** Settings → Telegram → Send sample alerts (v0.8.1) */
  samples: 'idle' as 'idle' | 'sending' | 'sent',
  tgError: '',
  diagMsg: '',
  /** Settings → Backup (masked URL / key, last result) */
  backup: null as BackupView | null,
  bkBusy: 'idle' as 'idle' | 'saving' | 'checking' | 'restoring',
  /** the backup the user is asked to confirm before Restore */
  bkConfirm: null as { savedAt: number; summary: string } | null,
  /** Back up now would send less than the last backup: the question to confirm (v0.7.1) */
  bkReplace: null as string | null,
  bkMsg: '',
  bkError: '',
};

export const isTab = (v: unknown): v is Tab => TABS.includes(v as Tab);
export const isGroup = (v: unknown): v is Group => GROUPS.includes(v as Group);

/** Everything the panel shows. `first` also restores the remembered tab and group. */
export async function loadAll(first = false): Promise<void> {
  const [state, sync, local, tg, backup] = await Promise.all([
    send({ type: 'pop:state' }).catch(() => null),
    chrome.storage.sync.get(['settings', TOGGLES_KEY]),
    chrome.storage.local.get(['lastBacktest', TAB_KEY, GROUP_KEY]),
    send({ type: 'tg:get' }).catch(() => null),
    send({ type: 'backup:get' }).catch(() => null),
  ]);
  S.backup = backup;
  S.state = state;
  S.settings = normalizeSettings(sync.settings);
  S.toggles = normalizeToggles(sync[TOGGLES_KEY]);
  S.tg = tg;
  const bt = local.lastBacktest as SavedBacktest | undefined;
  S.backtest = bt?.report ? bt : null;
  if (first) {
    if (isTab(local[TAB_KEY])) S.tab = local[TAB_KEY];
    const g = local[GROUP_KEY];
    S.group = g === 'none' ? null : isGroup(g) ? g : 'ready';
  }
}

const remember = (items: Record<string, unknown>) => void chrome.storage.local.set(items).catch(() => undefined);
export const rememberTab = (t: Tab) => remember({ [TAB_KEY]: t });
export const rememberGroup = (g: Group | null) => remember({ [GROUP_KEY]: g ?? 'none' });

export async function saveSettings(patch: Partial<Settings>): Promise<void> {
  S.settings = normalizeSettings({ ...S.settings, ...patch });
  try {
    await chrome.storage.sync.set({ settings: S.settings });
  } catch (e) {
    reportError('side panel: settings', e);
  }
}

export async function saveToggles(t: ArrowToggles): Promise<void> {
  S.toggles = t;
  try {
    await chrome.storage.sync.set({ [TOGGLES_KEY]: t });
  } catch (e) {
    reportError('side panel: toggles', e);
  }
}

/** the active tab's url when it is on dexscreener.com; tabs without a url are ignored */
function dexUrl(tabs: chrome.tabs.Tab[] | undefined): URL | null {
  for (const t of tabs ?? []) {
    if (!t?.url) continue;
    try {
      const u = new URL(t.url);
      if (/(^|\.)dexscreener\.com$/.test(u.hostname)) return u;
    } catch {
      // not a url
    }
  }
  return null;
}

/** each way of finding the tab in front; Edge's side panel has no "current window" for the first one (v0.4.4) */
const TAB_LOOKUPS: (() => Promise<chrome.tabs.Tab[]>)[] = [
  () => chrome.tabs.query({ active: true, currentWindow: true }),
  () => chrome.tabs.query({ active: true, lastFocusedWindow: true }),
  async () => {
    const w = await chrome.windows.getLastFocused({ windowTypes: ['normal'] });
    return w?.id != null ? chrome.tabs.query({ active: true, windowId: w.id }) : [];
  },
];

/** the Dexscreener pair in the active tab, or null — tries each lookup in order until a dexscreener.com tab is found */
export async function activePair(): Promise<PairRef | null> {
  for (const look of TAB_LOOKUPS) {
    try {
      const u = dexUrl(await look());
      if (u) return parsePairPath(u.pathname);
    } catch {
      // try the next way
    }
  }
  return null;
}

export const samePairRef = (a: PairRef | null, b: { chain: string; pair: string } | null) =>
  !!a && !!b && a.chain === b.chain && a.pair.toLowerCase() === b.pair.toLowerCase();

/** "FLOAT/SOL" for the pair card — from the cached Dexscreener lookup (no GeckoTerminal call) */
export async function pairName(ref: PairRef): Promise<string | null> {
  try {
    const r = await send({ type: 'analyze:safety', ref });
    const p = r.ctx.pair;
    return p.quoteToken?.symbol ? `${p.baseToken.symbol}/${p.quoteToken.symbol}` : p.baseToken.symbol;
  } catch {
    return null;
  }
}

export const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));
