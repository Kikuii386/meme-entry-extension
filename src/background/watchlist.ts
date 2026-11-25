// Watchlist: add / edit, background scans on chrome.alarms, notifications.
// MV3 rules (SPEC "Stability requirements"): every piece of progress lives in
// chrome.storage, every handler can run twice without double effects:
//  - bulk add keeps its pending inputs in storage and resumes after a worker restart
//  - adding is de-duplicated by pool id / token
//  - setup alerts are de-duplicated by `setup@candleTime` (stored before notifying)
//  - price alerts are cleared in the same write that queues the notification
//  - notification ids are derived from the alert, so a repeat replaces instead of duplicating

import { pickTF, poolAgeHours } from '../core/chains';
import { fmtPrice } from '../core/format';
import { parseMany, type ParsedInput } from '../core/parse';
import { safetySummary } from '../core/safety';
import type { Settings } from '../core/settings';
import { analyzeChart, marketFlags } from '../core/strategy';
import type { DexPair, TfKey } from '../core/types';
import type { PairRef } from '../shared/messages';
import {
  chartsPerCycle, MAX_WL, normalizeList, normalizeMeta,
  type AlertLogEntry, type BulkProgress, type WatchItem, type WlMeta,
} from '../shared/watch';
import { fetchCandles, fetchPairs } from './api';
import { runSafety } from './analyze';
import { logError } from './errlog';
import { errMsg, HttpError } from './http';
import { ALERT_LOG_MAX, KEYS, loadSettings, safeSet } from './storage';

export const ALARM = 'wl-scan';

// ---------- storage with an async mutex (scan and UI edits interleave inside one worker) ----------

let chain: Promise<unknown> = Promise.resolve();
function locked<T>(fn: () => Promise<T>): Promise<T> {
  const run = chain.then(fn, fn);
  chain = run.catch(() => undefined);
  return run;
}

export async function getList(): Promise<WatchItem[]> {
  const r = await chrome.storage.local.get(KEYS.watchlist);
  return normalizeList(r[KEYS.watchlist]);
}
async function getMeta(): Promise<WlMeta> {
  const r = await chrome.storage.local.get(KEYS.wlMeta);
  return normalizeMeta(r[KEYS.wlMeta]);
}
function mutate<T>(fn: (list: WatchItem[]) => T): Promise<T> {
  return locked(async () => {
    const list = await getList();
    const out = fn(list);
    await safeSet({ [KEYS.watchlist]: list });
    await syncAlarm(list.length);
    return out;
  });
}
function patchMeta(p: Partial<WlMeta> | ((m: WlMeta) => Partial<WlMeta>)): Promise<void> {
  return locked(async () => {
    const m = await getMeta();
    await safeSet({ [KEYS.wlMeta]: { ...m, ...(typeof p === 'function' ? p(m) : p) } });
  });
}
const patchBulk = (fn: (b: BulkProgress) => BulkProgress) => patchMeta((m) => (m.bulk ? { bulk: fn(m.bulk) } : {}));

/**
 * Runs at every service-worker start: flags left "running" belong to a worker that was killed
 * (only one worker instance exists at a time), so clear them and resume unfinished work.
 */
export async function recoverAfterRestart(): Promise<void> {
  const m = await getMeta();
  if (m.scanning) await patchMeta({ scanning: false, scanStatus: 'สแกนรอบก่อนถูกขัดจังหวะ — จะสแกนใหม่รอบหน้า' });
  if (m.bulk?.pending.length) void processBulk();
  else if (m.bulk?.running) await patchBulk((b) => ({ ...b, running: false, current: '' }));
  await syncAlarm();
}

// ---------- alarms ----------

export async function syncAlarm(count?: number, settings?: Settings): Promise<void> {
  const n = count ?? (await getList()).length;
  if (!n) {
    await chrome.alarms.clear(ALARM);
    return;
  }
  const s = settings ?? (await loadSettings());
  const cur = await chrome.alarms.get(ALARM);
  if (!cur || cur.periodInMinutes !== s.scanIntervalMin) {
    await chrome.alarms.create(ALARM, { periodInMinutes: s.scanIntervalMin, delayInMinutes: cur ? s.scanIntervalMin : 0.1 });
  }
}

// ---------- notifications ----------

/** `key` identifies the alert (e.g. setup@candleTime); the same key → the same notification id. */
export function notificationId(ref: PairRef | undefined, key: string): string {
  const clean = (x: string) => x.replace(/\|/g, '/');
  return `wl|${ref ? `${clean(ref.chain)}|${clean(ref.pair)}` : '-|-'}|${clean(key)}`;
}

export async function notify(title: string, body: string, ref: PairRef | undefined, key: string): Promise<void> {
  try {
    await chrome.notifications.create(notificationId(ref, key), { type: 'basic', iconUrl: 'icons/icon128.png', title, message: body, priority: 2 });
  } catch (e) {
    void logError('notifications', e);
  }
  await locked(async () => {
    const r = await chrome.storage.local.get(KEYS.log);
    const log = (Array.isArray(r[KEYS.log]) ? r[KEYS.log] : []) as AlertLogEntry[];
    log.unshift({ at: Date.now(), title, body });
    await safeSet({ [KEYS.log]: log.slice(0, ALERT_LOG_MAX) });
  }).catch((e) => void logError('notifications', e));
}

export function onNotificationClick(id: string): void {
  const [kind, chainId, pair] = id.split('|');
  if (kind === 'wl' && chainId && pair && chainId !== '-') {
    void chrome.tabs.create({ url: `https://dexscreener.com/${encodeURIComponent(chainId)}/${encodeURIComponent(pair)}` });
  }
  void chrome.notifications.clear(id);
}

// ---------- add / edit ----------

function makeItem(pair: DexPair): WatchItem {
  const price = Number(pair.priceUsd);
  return {
    id: `${pair.chainId}:${pair.pairAddress}`,
    chain: pair.chainId,
    pair: pair.pairAddress,
    token: pair.baseToken.address,
    symbol: pair.baseToken.symbol,
    created: pair.pairCreatedAt ?? null,
    tf: 'auto',
    above: null,
    below: null,
    setup: true,
    last: Number.isFinite(price) && price > 0 ? price : null,
    ch24: pair.priceChange?.h24 ?? null,
    safe: null,
    safeNote: '',
    status: 'รอสแกน',
    hot: false,
    lastSetup: null,
    checked: null,
    addedAt: Date.now(),
  };
}

type AddOutcome = { kind: 'added' | 'dup' | 'full'; symbol: string };

async function addOne(inp: ParsedInput, settings: Settings): Promise<AddOutcome> {
  const { ctx, safety } = await runSafety(inp, settings, 'low');
  const item = makeItem(ctx.pair);
  Object.assign(item, safetySummary(safety));
  if (item.safe === 'fail') item.status = '❌ ไม่ผ่านความปลอดภัย — ไม่สแกนกราฟ';
  return mutate((list): AddOutcome => {
    if (list.some((w) => w.id === item.id || (item.token && w.token === item.token))) return { kind: 'dup', symbol: item.symbol };
    if (list.length >= MAX_WL) return { kind: 'full', symbol: item.symbol };
    list.push(item);
    return { kind: 'added', symbol: item.symbol };
  });
}

export type AddResult = { message: string; kind: 'added' | 'dup' | 'full' };

export async function addRef(ref: PairRef): Promise<AddResult> {
  const list = await getList();
  if (list.some((w) => w.chain === ref.chain && w.pair.toLowerCase() === ref.pair.toLowerCase())) {
    return { message: 'อยู่ใน Watchlist แล้ว', kind: 'dup' };
  }
  if (list.length >= MAX_WL) return { message: `Watchlist เต็ม (${MAX_WL} เหรียญ) — ลบบางตัวก่อน`, kind: 'full' };
  const r = await addOne({ type: 'pair', chain: ref.chain, addr: ref.pair }, await loadSettings());
  const msg = { added: `⭐ เพิ่ม ${r.symbol} เข้า Watchlist แล้ว`, dup: `${r.symbol} อยู่ใน Watchlist แล้ว`, full: `Watchlist เต็ม (${MAX_WL} เหรียญ)` }[r.kind];
  return { message: msg, kind: r.kind };
}

const short = (a: string) => a.slice(0, 6) + '…';

/** Queue a batch in storage and start working through it. */
export async function bulkAdd(text: string): Promise<{ queued: number }> {
  const inputs = parseMany(text);
  if (!inputs.length) throw new Error('ไม่พบ CA หรือลิงก์ที่ถูกต้อง');
  await locked(async () => {
    const m = await getMeta();
    if (m.bulk?.pending.length) throw new Error('กำลังเพิ่มชุดก่อนหน้าอยู่');
    const bulk: BulkProgress = { running: true, done: 0, total: inputs.length, added: 0, skipped: 0, failed: [], current: '', pending: inputs };
    await safeSet({ [KEYS.wlMeta]: { ...m, bulk } });
  });
  void processBulk();
  return { queued: inputs.length };
}

let bulkLoop = false;
/** Works through meta.bulk.pending one input at a time; safe to call again (or after a restart). */
export async function processBulk(): Promise<void> {
  if (bulkLoop) return;
  bulkLoop = true;
  let addedAny = false;
  try {
    const settings = await loadSettings();
    for (;;) {
      const b = (await getMeta()).bulk;
      const inp = b?.pending[0];
      if (!b || !inp) {
        if (b?.running) await patchBulk((x) => ({ ...x, running: false, current: '' }));
        break;
      }
      if ((await getList()).length >= MAX_WL) {
        await patchBulk((x) => ({ ...x, skipped: x.skipped + x.pending.length, done: x.total, pending: [], running: false, current: '' }));
        break;
      }
      await patchBulk((x) => ({ ...x, running: true, current: short(inp.addr) }));
      let kind: 'added' | 'skipped' | 'failed';
      try {
        kind = (await addOne(inp, settings)).kind === 'added' ? 'added' : 'skipped';
      } catch (e) {
        kind = 'failed';
        void logError('watchlist', e, `เพิ่ม ${inp.addr}`);
      }
      if (kind === 'added') addedAny = true;
      await patchBulk((x) => ({
        ...x,
        pending: x.pending[0]?.addr === inp.addr ? x.pending.slice(1) : x.pending,
        done: Math.min(x.total, x.done + 1),
        added: x.added + (kind === 'added' ? 1 : 0),
        skipped: x.skipped + (kind === 'skipped' ? 1 : 0),
        failed: kind === 'failed' ? [...x.failed, short(inp.addr)].slice(-50) : x.failed,
      }));
    }
  } catch (e) {
    void logError('watchlist', e, 'bulk add');
  } finally {
    bulkLoop = false;
  }
  if (addedAny) void scan();
}

export function updateItem(id: string, patch: Partial<Pick<WatchItem, 'above' | 'below' | 'setup' | 'tf'>>): Promise<void> {
  const price = (v: number | null | undefined) => (v == null || !Number.isFinite(v) || v <= 0 ? null : v);
  return mutate((list) => {
    const w = list.find((x) => x.id === id);
    if (!w) return;
    if ('above' in patch) w.above = price(patch.above);
    if ('below' in patch) w.below = price(patch.below);
    if (typeof patch.setup === 'boolean') w.setup = patch.setup;
    if (patch.tf) w.tf = patch.tf;
  });
}
export const removeItem = (id: string) => mutate((list) => {
  const i = list.findIndex((x) => x.id === id);
  if (i >= 0) list.splice(i, 1);
});
export const clearList = () => mutate((list) => void list.splice(0, list.length));

// ---------- scan ----------

let scanning = false;
type Alert = [title: string, body: string, ref: PairRef, key: string];

export async function scan(): Promise<void> {
  if (scanning) return; // this worker is already scanning (a killed worker's flag is cleared at start-up)
  scanning = true;
  try {
    const settings = await loadSettings();
    const list = await getList();
    if (!list.length) return;
    await patchMeta({ scanning: true, scanStatus: 'กำลังดึงราคา…' });

    // 1) prices for every coin via Dexscreener batch (≤ 30 per call, grouped by chain)
    const pairData = new Map<string, DexPair>();
    const byChain = new Map<string, string[]>();
    for (const w of list) byChain.set(w.chain, [...(byChain.get(w.chain) ?? []), w.pair]);
    for (const [c, addrs] of byChain) {
      try {
        for (const p of (await fetchPairs(c, addrs, 'low')).value) pairData.set(`${c}:${p.pairAddress.toLowerCase()}`, p);
      } catch {
        /* already logged by the API layer; prices for this chain stay as they were */
      }
    }
    const alerts: Alert[] = [];
    await mutate((items) => {
      for (const w of items) {
        const p = pairData.get(`${w.chain}:${w.pair.toLowerCase()}`);
        if (!p) continue;
        const price = Number(p.priceUsd);
        if (!Number.isFinite(price) || price <= 0) continue;
        w.last = price;
        w.ch24 = p.priceChange?.h24 ?? w.ch24;
        const ref = { chain: w.chain, pair: w.pair };
        if (w.above != null && price >= w.above) {
          alerts.push([`${w.symbol} ถึง ${fmtPrice(w.above)}`, `ราคาตอนนี้ ${fmtPrice(price)}`, ref, `above@${w.above}`]);
          w.above = null; // one-shot, cleared in the same write
        }
        if (w.below != null && price <= w.below) {
          alerts.push([`${w.symbol} ลงมาถึง ${fmtPrice(w.below)}`, `ราคาตอนนี้ ${fmtPrice(price)}`, ref, `below@${w.below}`]);
          w.below = null;
        }
      }
    });
    for (const a of alerts) await notify(...a);

    // 2) chart signals: rotate through eligible coins, limited by the GeckoTerminal budget per cycle
    const queue = list.filter((w) => w.setup && w.safe !== 'fail');
    const meta = await getMeta();
    const count = Math.min(chartsPerCycle(settings.scanIntervalMin), queue.length);
    for (let k = 0; k < count; k++) {
      const w = queue[(meta.chartPtr + k) % queue.length];
      await patchMeta({ scanStatus: `เช็คกราฟ ${w.symbol} (${k + 1}/${count})…` });
      const res = await checkChart(w, settings, pairData.get(`${w.chain}:${w.pair.toLowerCase()}`));
      const fresh = await mutate((items): Alert | null => {
        const x = items.find((i) => i.id === w.id);
        if (!x) return null;
        x.status = res.status;
        x.hot = res.hot;
        x.checked = Date.now();
        if (!res.setupKey || x.lastSetup === res.setupKey) return null; // de-dupe per setup@candle
        x.lastSetup = res.setupKey;
        return res.notify ? [...res.notify, { chain: x.chain, pair: x.pair }, res.setupKey] : null;
      });
      if (fresh) await notify(...fresh);
    }
    await patchMeta({
      chartPtr: queue.length ? (meta.chartPtr + count) % queue.length : 0,
      lastScan: Date.now(),
      scanning: false,
      scanStatus: '',
    });
  } catch (e) {
    void logError('scan', e);
    await patchMeta({ scanning: false, scanStatus: `สแกนผิดพลาด: ${errMsg(e)}` }).catch(() => undefined);
  } finally {
    scanning = false;
  }
}

interface ChartCheck {
  status: string;
  hot: boolean;
  setupKey?: string;
  notify?: [string, string];
}

export async function checkChart(w: WatchItem, settings: Settings, pair: DexPair | undefined): Promise<ChartCheck> {
  const ageH = poolAgeHours(w.created);
  const tfKey: TfKey | null = w.tf === 'auto' ? pickTF(ageH) : w.tf;
  if (!tfKey) return { status: Number.isFinite(ageH) ? 'pool อายุ < 2 ชม. — ยังไม่สแกนกราฟ' : '❔ ไม่ทราบอายุ pool — เลือก TF เองถ้าจะสแกน', hot: false };
  if (!Number.isFinite(ageH)) return { status: `${tfKey}: ❔ ไม่ทราบอายุ pool — ไม่แจ้ง setup`, hot: false };
  try {
    const { value: cs } = await fetchCandles(w.chain, w.pair, tfKey, 'low');
    if (!cs.length) return { status: `${tfKey}: ❔ ไม่มีแท่งเทียน`, hot: false };
    const ch = analyzeChart(cs, tfKey, { costPerLegFrac: settings.costPerLegPct / 100, strategy: settings.strategy });
    if (ch.insufficient) return { status: `${tfKey}: ข้อมูลไม่พอ (${ch.bars} แท่ง)`, hot: false };
    if (ch.stale) return { status: `${tfKey}: ไม่มีการเทรดช่วงหลัง`, hot: false };
    const waits = [...(ch.signal?.waits ?? []), ...(pair ? marketFlags(pair) : [])];
    if (ch.setup && !waits.length && ch.plan) {
      const P = ch.plan;
      // ✅ only when the safety summary passed and the chart data is complete; otherwise 🟡 (fail-safe)
      const cautions = [w.safe !== 'pass' ? 'มีข้อควรระวัง/ข้อมูลไม่ครบด้านความปลอดภัย' : '', ...(ch.dataWarnings ?? [])].filter(Boolean);
      const icon = cautions.length ? '🟡' : '✅';
      return {
        status: `${tfKey}: ${icon} ${ch.setup.name} · SL ${fmtPrice(P.sl)}`,
        hot: true,
        setupKey: `${ch.setup.name}@${ch.barTime}`,
        notify: [
          `${icon} ${w.symbol}: เกิด setup ${ch.setup.name} (${tfKey})`,
          `เข้า ~${fmtPrice(P.entry)} · SL ${fmtPrice(P.sl)} · T1 ${fmtPrice(P.targets[0]?.price)}${cautions.length ? ' · ⚠️ ' + cautions.join(', ') : ''}`,
        ],
      };
    }
    return { status: `${tfKey}: ${waits.length ? 'รอ — ' + waits[0] : 'ยังไม่มี setup'}`, hot: false };
  } catch (e) {
    return { status: e instanceof HttpError && e.status === 429 ? '❔ API กราฟเต็มโควต้า — รอรอบหน้า' : `❔ ดึงกราฟไม่ได้ (${errMsg(e)})`, hot: false };
  }
}
