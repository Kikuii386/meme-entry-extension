// Side panel theme (side-panel spec §3). `system` follows prefers-color-scheme live; the header button
// sets the opposite of what is showing. The resolved theme is also kept in localStorage (synchronous in
// extension pages) so the first paint already has the right colours — no flash.
import type { ThemePref } from '../core/settings';

export type Theme = 'light' | 'dark';
export const THEME_LS_KEY = 'dexieTheme';
export const DARK_QUERY = '(prefers-color-scheme: dark)';

/** Pure: the colours to show for a setting. */
export const resolveTheme = (pref: ThemePref, systemDark: boolean): Theme => (pref === 'system' ? (systemDark ? 'dark' : 'light') : pref);

/** Pure: what the header button sets — always an explicit theme. */
export const flipTheme = (shown: Theme): Theme => (shown === 'dark' ? 'light' : 'dark');

const systemDark = () => typeof matchMedia === 'function' && matchMedia(DARK_QUERY).matches;

/** Set `data-theme` on <html> and remember it for the next open. */
export function applyTheme(t: Theme, root: HTMLElement = document.documentElement): void {
  root.dataset.theme = t;
  try {
    localStorage.setItem(THEME_LS_KEY, t);
  } catch {
    // private window / blocked storage: the next open may flash once
  }
}

/** Runs first in sidepanel.js, before any rendering: the remembered theme, else the system's. */
export function bootTheme(root: HTMLElement = document.documentElement): Theme {
  let t: Theme | null = null;
  try {
    const v = localStorage.getItem(THEME_LS_KEY);
    if (v === 'light' || v === 'dark') t = v;
  } catch {
    // ignore
  }
  t ??= systemDark() ? 'dark' : 'light';
  root.dataset.theme = t;
  return t;
}

/**
 * Keep `system` live: on a prefers-color-scheme change, re-resolve with the current setting.
 * Returns the function that stops listening.
 */
export function followSystem(getPref: () => ThemePref, onTheme: (t: Theme) => void): () => void {
  if (typeof matchMedia !== 'function') return () => undefined;
  const mq = matchMedia(DARK_QUERY);
  const fn = (e: MediaQueryListEvent) => {
    if (getPref() === 'system') onTheme(resolveTheme('system', e.matches));
  };
  mq.addEventListener('change', fn);
  return () => mq.removeEventListener('change', fn);
}

export const currentSystemDark = systemDark;
