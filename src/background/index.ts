// Service worker entry. MV3 notes:
//  - listeners are registered synchronously at top level (the worker can be woken by any of them)
//  - nothing important is kept only in memory; `ready` migrates storage and recovers
//    unfinished work every time a new worker instance starts
import { parseChartPayload, type ChartPayload } from '../core/chartData';
import type { ParsedInput } from '../core/parse';
import type { DiagInfo } from '../shared/diag';
import type { PairRef, Request, Response } from '../shared/messages';
import { normalizeMeta } from '../shared/watch';
import { runFull, runSafety } from './analyze';
import { cache, fetchPriceNow, queues } from './api';
import { backtestPair } from './backtest';
import { clearErrors, logError } from './errlog';
import { errMsg } from './http';
import { KEYS, migrateCostDefault, runMigrations } from './storage';
import {
  addLinks, addRef, ALARM, bulkAdd, clearList, getList, notify, onNotificationClick, dropHeldWatching, fillTradeTokens, processBulk, recoverAfterRestart, removeItem, scanNow, scheduledScan, syncAlarm, unwatchToken, updateItem,
} from './watchlist';
import { pairAndToken } from './address';
import { applyTrade, closedTrades, mergeRecentIntoHistory, persistTradeMerges, TRADE_PREFIX, tradeFor } from './trades';
import { noteShareMeta, readShare, release, shareView } from './share';
import { netStats } from './netstats';
import { clearSlow, noteSlow, slowLoads } from './slow';
import { livePrices, popupState, preload, remember, storedCard, withLastKnown } from './stored';
import { SHARE_META, SHARE_PREFIX } from '../shared/share';
import { COPY_DELAY_MS, MIRROR_ALARM, reconcile, wipedAt } from './mirror';
import { BUILD } from '../shared/build';
import { MAX_WL, WATCH_PREFIX } from '../shared/watch';
import { RECENT_PREFIX } from '../shared/trades';
import { onStorageChange, quietOldAlerts } from './alerts';
import { emit, flush, OUTBOX_ALARM, setNotifier } from './outbox';
import { loadTelegram, maskToken, normalizeTelegram, parseChatTarget, sendSamples, sendsFromHere, sendTelegram, telegramReady, telegramStatus } from './telegram';
import { testCard } from '../shared/alertText';
import { samePair } from '../shared/trades';
import { clearArrowCaches, loadSettings, syncSet } from './storage';
import {
  applyRestore, autoBackup, BACKUP_DAILY, BACKUP_SOON, backupStatus, backupView, ensureDailyBackup, loadBackupConfig, previewRestore,
  runBackup, saveBackupConfig, scheduleBackup, touchesBackup,
} from './backup';
import { backupReady } from '../shared/backup';

const toInput = (ref: PairRef): ParsedInput => ({ type: 'pair', chain: ref.chain, addr: ref.pair });
setNotifier(notify);

// ---- start-up: migrate, then recover; handlers wait for it ----
const ready: Promise<void> = (async () => {
  try {
    await runMigrations();
  } catch (e) {
    void logError('migration', e);
  }
  try {
    await recoverAfterRestart();
  } catch (e) {
    void logError('startup', e);
  }
  await clearArrowCaches().catch((e) => void logError('startup', e));
  // trades closed on other computers while this one was off
  await mergeRecentIntoHistory().catch((e) => void logError('startup', e));
  // the old default trading cost 1.5% → 0.5%, once (owner, 2 Dec)
  await migrateCostDefault().catch((e) => void logError('startup', e));
  await persistTradeMerges().catch((e) => void logError('startup', e));
  await ensureDailyBackup().catch((e) => void logError('startup', e));
  // the local copy of what is synced; a wipe that happened while this computer was off is seen here (v0.8.9)
  await guard().catch((e) => void logError('sync guard', e));
})();

/** bring the local copy and sync together; after a wipe, say once that everything is back */
async function guard(o: { byHand?: boolean } = {}): Promise<void> {
  const ended = await reconcile(o);
  if (ended || (await wipedAt())) await syncAlarm(); // held trades of the copy keep the scan alarm on
  if (!ended) return;
  const n = ended.trades;
  await emit({ key: `wipe|${ended.at}`, text: `Synced data was deleted and put back: ${n} trade${n === 1 ? '' : 's'}` });
}
let copyTimer: ReturnType<typeof setTimeout> | undefined;
/** a removal is looked at at once (a wipe must be seen before anything reads); additions and edits after 5 s */
function watchSync(changes: Record<string, chrome.storage.StorageChange>): void {
  const keys = Object.keys(changes).filter((k) => !k.startsWith(SHARE_PREFIX));
  if (!keys.length) return;
  if (keys.some((k) => changes[k].newValue === undefined)) {
    void ready.then(() => guard()).catch((e) => void logError('sync guard', e));
    void ready.then(() => syncAlarm()); // held trades keep the scan alarm on while sync is wiped
    return;
  }
  clearTimeout(copyTimer);
  copyTimer = setTimeout(() => void ready.then(() => guard()).catch((e) => void logError('sync guard', e)), COPY_DELAY_MS);
}

// alerts the last worker could not send (v0.8.8)
void ready.then(flush);
// held coins do not belong in Watching (v0.8.4); not part of `ready`: older trades need their token looked up first
void ready.then(fillTradeTokens.bind(null, undefined)).then(dropHeldWatching).catch((e) => void logError('startup', e));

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

/** what the popup may see of the Telegram setup — the token only masked */
async function telegramView() {
  const c = await loadTelegram();
  return { token: maskToken(c.token), chatId: c.chatId, threadId: c.threadId, ready: telegramReady(c), sendFromHere: await sendsFromHere(), status: await telegramStatus() };
}

async function diagnostics(): Promise<DiagInfo> {
  const r = await chrome.storage.local.get([KEYS.schema, KEYS.wlMeta, KEYS.errors]);
  const list = await getList();
  const byChain: Record<string, number> = {};
  for (const w of list) byChain[w.chain] = (byChain[w.chain] ?? 0) + 1;
  const { bulk, ...meta } = normalizeMeta(r[KEYS.wlMeta]);
  return {
    version: chrome.runtime.getManifest().version,
    build: BUILD,
    schemaVersion: typeof r[KEYS.schema] === 'number' ? (r[KEYS.schema] as number) : null,
    userAgent: navigator.userAgent,
    settings: await loadSettings(),
    watchlist: { count: list.length, byChain, unsafe: list.filter((w) => w.safe === 'fail').length },
    meta: { ...meta, bulk: bulk ? { ...bulk, pending: bulk.pending.length } : null },
    queues: Object.fromEntries(Object.entries(queues).map(([k, q]) => [k, { pending: q.pending, waitMs: Math.round(q.waitMs) }])),
    cacheEntries: cache.size,
    ...(await readShare().then(async (s) => ({ share: { ...(await shareView(s)), at: s?.meta.at || null } }))),
    net: await netStats(),
    slow: await slowLoads(),
    telegram: await telegramView().then(({ token: _t, ...rest }) => rest),
    backup: await Promise.all([loadBackupConfig(), backupStatus()]).then(([c, s]) => ({ set: backupReady(c), lastOkAt: s.lastOkAt, lastError: s.lastError })),
    errors: Array.isArray(r[KEYS.errors]) ? r[KEYS.errors] : [],
  };
}

async function handle(req: Request, sender?: chrome.runtime.MessageSender): Promise<unknown> {
  if (req.type === 'card:stored') return storedCard(req.ref); // storage only: the card does not wait for the start-up work
  await ready;
  switch (req.type) {
    case 'analyze:safety':
      return runSafety(toInput(req.ref), await loadSettings());
    case 'analyze:full': {
      const settings = await loadSettings();
      // candles read from the page are untrusted: validated here, unit-checked in runFull
      let chart: ChartPayload | undefined;
      if (req.chart !== undefined) {
        try {
          chart = parseChartPayload(req.chart);
        } catch (e) {
          void logError('chart data', e);
        }
      }
      const held = await tradeFor(req.ref);
      const { candles: _c, ...res } = await runFull(toInput(req.ref), settings, 'high', chart, held, req.quick === 'pair' ? 'pair' : req.quick ? 'safety' : 'full');
      const w = (await getList()).find((x) => x.chain === res.ctx.pair.chainId && x.pair.toLowerCase() === res.ctx.pair.pairAddress.toLowerCase());
      const closedHere = (await closedTrades()).filter((c) => samePair(c, res.ctx.pair.chainId, res.ctx.pair.pairAddress));
      const out = { ...res, watchId: w?.id ?? null, closedHere, watchFull: !w && (await getList()).length >= MAX_WL };
      void remember(out);
      return withLastKnown(out);
    }
    case 'wl:add':
      return addRef(req.ref);
    case 'wl:list':
      return getList();
    case 'trade:act': {
      // Entered: the canonical pairAddress, never the address as typed in the URL (v0.8.2)
      // and its token address (v0.8.4)
      const act = req.action.kind === 'enter' ? { ...req.action, ...(await pairAndToken(req.action.ref)) } : req.action;
      const out = await applyTrade(act);
      const a = act;
      if (a.kind === 'enter') {
        // Watching → Holding: a held coin is not counted in the 50 (v0.3 spec §8.5)
        // every watched pool of the token goes (v0.8.4)
        await unwatchToken({ ...a.ref, token: a.token });
      }
      if (a.kind === 'close' && out.closed && a.rewatch !== false) {
        // back to Watching (the card asked first when it was full)
        await addRef({ chain: out.closed.chain, pair: out.closed.pair }).catch((e) => void logError('watchlist', e));
      }
      return out;
    }
    case 'pair:price':
      return fetchPriceNow(req.ref.chain, req.ref.pair);
    case 'wipe:putBack':
      return guard({ byHand: true });
    case 'live:prices':
      return livePrices();
    case 'pair:preload':
      return preload(req.ref);
    case 'pop:state':
      return popupState();
    case 'wl:addLinks':
      return addLinks(req.text);
    case 'tg:get':
      return telegramView();
    case 'tg:save': {
      const cur = await loadTelegram();
      let target = { chatId: cur.chatId, threadId: cur.threadId };
      if (req.chatId != null) {
        const raw = req.chatId.trim();
        const parsed = raw ? parseChatTarget(raw) : { chatId: '', threadId: null };
        if (!parsed) throw new Error('อ่าน Chat ID ไม่ได้ — ใส่ -100…, -100…_topic, ลิงก์ web.telegram.org หรือ @channel');
        target = parsed;
      }
      const next = normalizeTelegram({ token: req.token ?? cur.token, ...target });
      await syncSet({ [KEYS.telegram]: next });
      if (typeof req.sendFromHere === 'boolean') {
        // switched on here: rule alerts from more than an hour ago are old news (owner, 1 Dec)
        if (req.sendFromHere && !(await sendsFromHere())) await quietOldAlerts();
        await chrome.storage.local.set({ [KEYS.sendFromHere]: req.sendFromHere });
        // this switch also makes this computer the scanner (v0.8.3)
        if (!req.sendFromHere) await release();
        await syncAlarm();
      }
      return telegramView();
    }
    case 'tg:test':
      await sendTelegram(testCard((await loadTelegram()).threadId));
      return telegramView();
    case 'tg:samples':
      await sendSamples();
      return telegramView();
    case 'backup:get':
      return backupView();
    case 'backup:save':
      await saveBackupConfig({ url: req.url, key: req.key });
      return backupView();
    case 'backup:now': {
      const r = await runBackup(true, Date.now(), { confirmed: req.confirm === true });
      return { ...r, view: await backupView() };
    }
    case 'backup:preview':
      return previewRestore();
    case 'backup:restore':
      return applyRestore(req.savedAt);
    case 'wl:bulkAdd':
      return bulkAdd(req.text);
    case 'wl:update':
      return updateItem(req.id, req.patch);
    case 'wl:remove':
      return removeItem(req.id);
    case 'wl:clear':
      return clearList();
    case 'backtest:run':
      return backtestPair(req.ref, req.save !== false, sender?.tab?.id);
    case 'wl:scanNow':
      return scanNow();
    case 'diag:get':
      return diagnostics();
    case 'diag:clear':
      await clearSlow();
      return clearErrors();
    case 'diag:slow':
      return noteSlow(req.load);
    case 'diag:log':
      // errors from the content script / popup (their own code only), kept locally
      return logError(String(req.source).slice(0, 40), String(req.message).slice(0, 500), req.detail?.slice(0, 300));
    default:
      throw new Error(`unknown message ${(req as { type: string }).type}`);
  }
}

chrome.runtime.onMessage.addListener((req: Request, sender, sendResponse: (r: Response<unknown>) => void) => {
  handle(req, sender).then(
    (data) => sendResponse({ ok: true, data, build: BUILD }),
    (e) => {
      // diag:* failures are not logged: the popup re-reads the log on every change (would loop)
      if (!String(req?.type).startsWith('diag:')) void logError(`message ${req?.type}`, e);
      sendResponse({ ok: false, error: errMsg(e), build: BUILD });
    },
  );
  return true; // async response
});

// ---- watchlist scheduling (alarms survive worker restarts; the handler is idempotent) ----
function onAlarm(a: { name: string }): void {
  if (a.name === BACKUP_SOON || a.name === BACKUP_DAILY) {
    void ready.then(() => autoBackup());
    return;
  }
  if (a.name === OUTBOX_ALARM) return void ready.then(flush);
  if (a.name === MIRROR_ALARM) return void ready.then(() => guard()).catch((e) => void logError('sync guard', e));
  if (a.name !== ALARM) return;
  void ready.then(() => {
    void processBulk(); // resumes a batch a killed worker left behind (no-op otherwise)
    return scheduledScan();
  });
}
chrome.alarms.onAlarm.addListener(onAlarm);
chrome.notifications.onClicked.addListener(onNotificationClick);
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'sync') watchSync(changes); // first: what reads below see the wipe
  if (area === 'sync' && changes[KEYS.settings]) void ready.then(() => syncAlarm());
  // another computer publishing scan results: two scanners?
  if (area === 'sync' && changes[SHARE_META]) void noteShareMeta(changes[SHARE_META].newValue).catch((e) => void logError('share', e));
  // a trade closed here or elsewhere: fold the synced buffer into this computer's full history
  if (area === 'sync' && Object.keys(changes).some((k) => k.startsWith(RECENT_PREFIX))) void ready.then(() => mergeRecentIntoHistory()).catch((e) => void logError('sync', e));
  // button presses (here or, once synced, on another computer) → alerts; held trades keep the scan alarm on
  void ready.then(() => onStorageChange(changes)).catch((e) => void logError('alerts', e));
  // a coin watched on another computer: the scanner needs its alarm
  if (area === 'sync' && Object.keys(changes).some((k) => k.startsWith(WATCH_PREFIX))) void ready.then(() => syncAlarm());
  if (Object.keys(changes).some((k) => k.startsWith(TRADE_PREFIX))) {
    void ready.then(() => syncAlarm());
    // a new trade arrived: two on one pair (Entered on two computers) are merged into the first press
    if (area === 'sync' && Object.entries(changes).some(([k, c]) => k.startsWith(TRADE_PREFIX) && c.newValue && !c.oldValue)) {
      void ready.then(() => persistTradeMerges()).catch((e) => void logError('trades', e));
    }
  }
  // backup 30 s after the last change to what it carries (the alarm handler decides whether this computer writes)
  if (touchesBackup(changes, area)) void scheduleBackup().catch((e) => void logError('backup', e));
});
/** side panel instead of a popup (side-panel spec §1): the toolbar icon opens it */
function panelOnClick(): void {
  chrome.sidePanel?.setPanelBehavior({ openPanelOnActionClick: true }).catch((e: unknown) => void logError('side panel', e));
}
chrome.runtime.onInstalled.addListener((d) => {
  panelOnClick();
  // a new install (a new computer): the synced trades' old rule alerts are not sent (owner, 1 Dec)
  if (d?.reason === 'install') void quietOldAlerts().catch((e) => void logError('alerts', e));
  void ready;
});
chrome.runtime.onStartup.addListener(() => {
  panelOnClick();
  void ready;
});

// ---- anything that escapes a handler ends up in the local error log ----
const scope = globalThis as unknown as Partial<Pick<EventTarget, 'addEventListener'>>;
scope.addEventListener?.('unhandledrejection', (ev) => void logError('worker (unhandled)', (ev as PromiseRejectionEvent).reason));
scope.addEventListener?.('error', (ev) => void logError('worker (error)', (ev as ErrorEvent).error ?? (ev as ErrorEvent).message));

/** for tests: resolves once start-up (migration + recovery) is done */
export const whenReady = () => ready;
/** for tests: an alarm fires */
export const alarmForTests = (name: string) => onAlarm({ name });
/** for tests: the message handler */
export const handleForTests = handle;
