import type { ParsedInput } from '../core/parse';
import type { PairRef, Request, Response } from '../shared/messages';
import { runFull, runSafety } from './analyze';
import { queues } from './api';
import { errMsg } from './http';
import { KEYS, loadSettings } from './storage';
import { backtestPair } from './backtest';
import { addRef, ALARM, bulkAdd, clearList, onNotificationClick, removeItem, scan, syncAlarm, updateItem } from './watchlist';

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
    case 'wl:add':
      return addRef(req.ref);
    case 'wl:bulkAdd':
      return bulkAdd(req.text);
    case 'wl:update':
      return updateItem(req.id, req.patch as Parameters<typeof updateItem>[1]);
    case 'wl:remove':
      return removeItem(req.id);
    case 'wl:clear':
      return clearList();
    case 'backtest:run':
      return backtestPair(req.ref, req.tf);
    case 'wl:scanNow':
      void scan();
      return { started: true };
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

// ---- watchlist scheduling ----
chrome.alarms.onAlarm.addListener((a) => {
  if (a.name === ALARM) void scan();
});
chrome.notifications.onClicked.addListener(onNotificationClick);
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes[KEYS.settings]) void syncAlarm();
});
async function boot(): Promise<void> {
  // a worker killed mid-scan leaves the flag set
  const r = await chrome.storage.local.get(KEYS.wlMeta);
  const meta = r[KEYS.wlMeta] as { scanning?: boolean; bulk?: { running?: boolean } } | undefined;
  if (meta?.scanning || meta?.bulk?.running) {
    await chrome.storage.local.set({ [KEYS.wlMeta]: { ...meta, scanning: false, scanStatus: '', bulk: meta.bulk ? { ...meta.bulk, running: false } : null } });
  }
  await syncAlarm();
}
chrome.runtime.onInstalled.addListener(() => void boot());
chrome.runtime.onStartup.addListener(() => void boot());
