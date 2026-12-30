// A viewer's live prices (v0.8.9): while the side panel is shown, on open and every 30 s. Nothing when it is hidden or
// closed (a closed panel has no page), and nothing on the scanner, which has prices of its own.
import type { LivePrice, PopupState } from '../shared/messages';

export const LIVE_EVERY_MS = 30_000;

export interface Live {
  /** read now if a viewer is being looked at (on open, on "Scan now", when the role becomes viewer) */
  now(): void;
  stop(): void;
}

export function startLive(state: () => PopupState | null, read: () => Promise<Record<string, LivePrice>>, take: (p: Record<string, LivePrice>) => void): Live {
  let timer: ReturnType<typeof setInterval> | undefined;
  let busy = false;
  const wanted = () => document.visibilityState === 'visible' && state()?.share?.role === 'viewer';
  const now = () => {
    if (busy || !wanted()) return;
    busy = true;
    read().then(take, () => take({})).finally(() => (busy = false));
  };
  const onShow = () => {
    clearInterval(timer);
    timer = undefined;
    if (document.visibilityState !== 'visible') return;
    now();
    timer = setInterval(now, LIVE_EVERY_MS);
  };
  document.addEventListener('visibilitychange', onShow);
  onShow();
  return {
    now,
    stop() {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onShow);
    },
  };
}
