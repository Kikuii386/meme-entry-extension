// Single-instance guard for the content script (testable without a page).

const INSTANCE_KEY = '__memeEntryContent';

/** False once the extension was reloaded/uninstalled — this script's chrome.* calls would throw. */
export function contextAlive(): boolean {
  try {
    return !!chrome.runtime?.id;
  } catch {
    return false;
  }
}

/** Claim the page for this script instance. False when a live instance already runs here. */
export function claimInstance(win: Record<string, unknown>, alive: () => boolean): boolean {
  const prev = win[INSTANCE_KEY] as { alive(): boolean } | undefined;
  if (prev && typeof prev.alive === 'function' && prev.alive()) return false;
  win[INSTANCE_KEY] = { alive };
  return true;
}
