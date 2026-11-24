import { normalizeSettings, type Settings } from '../core/settings';

export const KEYS = {
  settings: 'settings',
  watchlist: 'watchlist',
  wlMeta: 'watchlistMeta',
  backtest: 'lastBacktest',
  log: 'alertLog',
} as const;

export async function loadSettings(): Promise<Settings> {
  const r = await chrome.storage.local.get(KEYS.settings);
  return normalizeSettings(r[KEYS.settings]);
}
