import type { ParsedInput } from '../core/parse';
import type { PairRef, Request, Response } from '../shared/messages';
import { runFull, runSafety } from './analyze';
import { queues } from './api';
import { errMsg } from './http';
import { loadSettings } from './storage';

const toInput = (ref: PairRef): ParsedInput => ({ type: 'pair', chain: ref.chain, addr: ref.pair });

// ---- keep the MV3 service worker alive while API queues have work ----
// (a queued GeckoTerminal call can wait tens of seconds; calling an extension API resets the idle timer)
let busy = 0;
let keepAlive: ReturnType<typeof setInterval> | undefined;
for (const q of Object.values(queues)) {
  q.onBusyChange = (b) => {
    busy += b ? 1 : -1;
    if (busy > 0 && !keepAlive) keepAlive = setInterval(() => void chrome.runtime.getPlatformInfo(), 20_000);
    if (busy <= 0 && keepAlive) {
      clearInterval(keepAlive);
      keepAlive = undefined;
      busy = 0;
    }
  };
}

async function handle(req: Request): Promise<unknown> {
  switch (req.type) {
    case 'analyze:safety':
      return runSafety(toInput(req.ref), await loadSettings());
    case 'analyze:full': {
      const { candles: _c, ...res } = await runFull(toInput(req.ref), await loadSettings(), 'high', req.tf);
      return res;
    }
    default:
      throw new Error(`unknown message ${(req as { type: string }).type}`);
  }
}

chrome.runtime.onMessage.addListener((req: Request, _sender, sendResponse: (r: Response<unknown>) => void) => {
  handle(req).then(
    (data) => sendResponse({ ok: true, data }),
    (e) => sendResponse({ ok: false, error: errMsg(e) }),
  );
  return true; // async response
});

chrome.runtime.onInstalled.addListener(() => console.log('[meme-entry] installed'));
