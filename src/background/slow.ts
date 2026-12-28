// Card loads that took more than 10 s (v0.8.7, Diagnostics): which step was slow and what the chart gave. No pair, no address.

import type { SlowLoad } from '../shared/diag';

const KEY = 'slowLoads';
export const SLOW_KEEP = 20;
let chain: Promise<unknown> = Promise.resolve();

export async function slowLoads(): Promise<SlowLoad[]> {
  const v = (await chrome.storage.local.get(KEY))[KEY];
  return Array.isArray(v) ? (v as SlowLoad[]) : [];
}

/** newest first; what the page sends is cut to the fields we know */
export function noteSlow(x: SlowLoad, now = Date.now()): Promise<void> {
  const e: SlowLoad = {
    at: now, step: x.step === 'chart' ? 'chart' : 'dexscreener', ms: Math.round(Number(x.ms)) || 0,
    tf: x.tf == null ? null : String(x.tf).slice(0, 10), bars: Math.round(Number(x.bars)) || 0,
  };
  const run = chain.then(async () => chrome.storage.local.set({ [KEY]: [e, ...(await slowLoads())].slice(0, SLOW_KEEP) })).catch(() => undefined);
  chain = run;
  return run;
}
export const clearSlow = () => chrome.storage.local.remove(KEY);
