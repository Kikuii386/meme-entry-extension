import { pickTF, poolAgeHours } from '../core/chains';
import { fmtPrice } from '../core/format';
import { parseMany, type ParsedInput } from '../core/parse';
import { safetySummary } from '../core/safety';
import type { Settings } from '../core/settings';
import { analyzeChart, marketFlags } from '../core/strategy';
import type { DexPair, TfKey } from '../core/types';
import type { PairRef } from '../shared/messages';
import { chartsPerCycle, MAX_WL, type AlertLogEntry, type BulkProgress, type WatchItem, type WlMeta } from '../shared/watch';
import { fetchCandles, fetchPairs } from './api';
import { runSafety } from './analyze';
import { errMsg, HttpError } from './http';
import { KEYS, loadSettings } from './storage';

export const ALARM = 'wl-scan';

const DEFAULT_META: WlMeta = { chartPtr: 0, lastScan: null, scanning: false, scanStatus: '', bulk: null };

// ---------- storage with a simple async mutex (scan and UI edits interleave) ----------

let chain: Promise<unknown> = Promise.resolve();
function locked<T>(fn: () => Promise<T>): Promise<T> {
  const run = chain.then(fn, fn);
  chain = run.catch(() => undefined);
  return run;
}

export async function getList(): Promise<WatchItem[]> {
  const r = await chrome.storage.local.get(KEYS.watchlist);
  return Array.isArray(r[KEYS.watchlist]) ? (r[KEYS.watchlist] as WatchItem[]) : [];
}
async function getMeta(): Promise<WlMeta> {
  const r = await chrome.storage.local.get(KEYS.wlMeta);
  return { ...DEFAULT_META, ...(r[KEYS.wlMeta] as Partial<WlMeta> | undefined) };
}
function mutate<T>(fn: (list: WatchItem[]) => T): Promise<T> {
  return locked(async () => {
    const list = await getList();
    const out = fn(list);
    await chrome.storage.local.set({ [KEYS.watchlist]: list });
    await syncAlarm(list.length);
    return out;
  });
}
function patchMeta(p: Partial<WlMeta>): Promise<void> {
  return locked(async () => {
    const m = await getMeta();
    await chrome.storage.local.set({ [KEYS.wlMeta]: { ...m, ...p } });
  });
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

export async function notify(title: string, body: string, ref?: PairRef): Promise<void> {
  const id = `wl|${ref ? `${ref.chain}|${ref.pair}` : '-'}|${Date.now()}`;
  try {
    await chrome.notifications.create(id, { type: 'basic', iconUrl: 'icons/icon128.png', title, message: body, priority: 2 });
  } catch (e) {
    console.warn('[meme-entry] notification failed', e);
  }
  const r = await chrome.storage.local.get(KEYS.log);
  const log = (Array.isArray(r[KEYS.log]) ? r[KEYS.log] : []) as AlertLogEntry[];
  log.unshift({ at: Date.now(), title, body });
  await chrome.storage.local.set({ [KEYS.log]: log.slice(0, 100) });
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
    last: Number(pair.priceUsd) || null,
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
    if (list.some((w) => w.id === item.id || w.token === item.token)) return { kind: 'dup', symbol: item.symbol };
    if (list.length >= MAX_WL) return { kind: 'full', symbol: item.symbol };
    list.push(item);
    return { kind: 'added', symbol: item.symbol };
  });
}

export async function addRef(ref: PairRef): Promise<{ message: string }> {
  const list = await getList();
  if (list.some((w) => w.chain === ref.chain && w.pair.toLowerCase() === ref.pair.toLowerCase())) {
    return { message: 'อยู่ใน Watchlist แล้ว' };
  }
  if (list.length >= MAX_WL) return { message: `Watchlist เต็ม (${MAX_WL} เหรียญ) — ลบบางตัวก่อน` };
  const r = await addOne({ type: 'pair', chain: ref.chain, addr: ref.pair }, await loadSettings());
  const msg = { added: `⭐ เพิ่ม ${r.symbol} เข้า Watchlist แล้ว`, dup: `${r.symbol} อยู่ใน Watchlist แล้ว`, full: `Watchlist เต็ม (${MAX_WL} เหรียญ)` }[r.kind];
  return { message: msg };
}

let bulkBusy = false;
export async function bulkAdd(text: string): Promise<{ queued: number }> {
  const inputs = parseMany(text);
  if (!inputs.length) throw new Error('ไม่พบ CA หรือลิงก์ที่ถูกต้อง');
  if (bulkBusy) throw new Error('กำลังเพิ่มชุดก่อนหน้าอยู่');
  bulkBusy = true;
  void (async () => {
    const settings = await loadSettings();
    const p: BulkProgress = { running: true, done: 0, total: inputs.length, added: 0, skipped: 0, failed: [], current: '' };
    try {
      for (const inp of inputs) {
        p.current = inp.addr.slice(0, 6) + '…';
        await patchMeta({ bulk: { ...p } });
        if ((await getList()).length >= MAX_WL) {
          p.skipped += p.total - p.done;
          p.done = p.total;
          break;
        }
        try {
          const r = await addOne(inp, settings);
          if (r.kind === 'added') p.added++;
          else p.skipped++;
        } catch {
          p.failed.push(inp.addr.slice(0, 6) + '…');
        }
        p.done++;
      }
    } finally {
      p.running = false;
      p.current = '';
      bulkBusy = false;
      await patchMeta({ bulk: { ...p } });
      if (p.added) void scan();
    }
  })();
  return { queued: inputs.length };
}

export function updateItem(id: string, patch: Partial<Pick<WatchItem, 'above' | 'below' | 'setup' | 'tf'>>): Promise<void> {
  return mutate((list) => {
    const w = list.find((x) => x.id === id);
    if (!w) return;
    if ('above' in patch) w.above = patch.above == null || !Number.isFinite(patch.above) ? null : patch.above;
    if ('below' in patch) w.below = patch.below == null || !Number.isFinite(patch.below) ? null : patch.below;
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

export async function scan(): Promise<void> {
  if (scanning) return;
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
        for (const p of await fetchPairs(c, addrs, 'low')) pairData.set(`${c}:${p.pairAddress.toLowerCase()}`, p);
      } catch (e) {
        console.warn('[meme-entry] price batch failed', c, e);
      }
    }
    const alerts: [string, string, PairRef][] = [];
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
          alerts.push([`${w.symbol} ถึง ${fmtPrice(w.above)}`, `ราคาตอนนี้ ${fmtPrice(price)}`, ref]);
          w.above = null; // one-shot
        }
        if (w.below != null && price <= w.below) {
          alerts.push([`${w.symbol} ลงมาถึง ${fmtPrice(w.below)}`, `ราคาตอนนี้ ${fmtPrice(price)}`, ref]);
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
      const fresh = await mutate((items): [string, string, PairRef] | null => {
        const x = items.find((i) => i.id === w.id);
        if (!x) return null;
        x.status = res.status;
        x.hot = res.hot;
        x.checked = Date.now();
        if (!res.setupKey || x.lastSetup === res.setupKey) return null; // de-dupe per setup@candle
        x.lastSetup = res.setupKey;
        return res.notify ? [...res.notify, { chain: x.chain, pair: x.pair }] : null;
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
    await patchMeta({ scanning: false, scanStatus: `สแกนผิดพลาด: ${errMsg(e)}` });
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

async function checkChart(w: WatchItem, settings: Settings, pair: DexPair | undefined): Promise<ChartCheck> {
  const ageH = poolAgeHours(w.created);
  const tfKey: TfKey | null = w.tf === 'auto' ? pickTF(ageH) : w.tf;
  if (!tfKey) return { status: 'pool อายุ < 2 ชม. — ยังไม่สแกนกราฟ', hot: false };
  try {
    const cs = await fetchCandles(w.chain, w.pair, tfKey, 'low');
    if (!cs.length) return { status: `${tfKey}: ไม่มีแท่งเทียน`, hot: false };
    const ch = analyzeChart(cs, tfKey, { positionUsd: settings.positionUsd, costPerLegFrac: settings.costPerLegPct / 100, strategy: settings.strategy });
    if (ch.insufficient) return { status: `${tfKey}: ข้อมูลไม่พอ (${ch.bars} แท่ง)`, hot: false };
    if (ch.stale) return { status: `${tfKey}: ไม่มีการเทรดช่วงหลัง`, hot: false };
    const waits = [...(ch.signal?.waits ?? []), ...(pair ? marketFlags(pair) : [])];
    if (ch.setup && !waits.length && ch.plan) {
      const P = ch.plan;
      return {
        status: `${tfKey}: ✅ ${ch.setup.name} · SL ${fmtPrice(P.sl)}`,
        hot: true,
        setupKey: `${ch.setup.name}@${ch.barTime}`,
        notify: [
          `${w.symbol}: เกิด setup ${ch.setup.name} (${tfKey})`,
          `เข้า ~${fmtPrice(P.entry)} · SL ${fmtPrice(P.sl)} · ขั้น 1 ${fmtPrice(P.stage1.price)}${w.safe === 'warn' ? ' · ⚠️ มีข้อควรระวังด้านความปลอดภัย' : ''}`,
        ],
      };
    }
    return { status: `${tfKey}: ${waits.length ? 'รอ — ' + waits[0] : 'ยังไม่มี setup'}`, hot: false };
  } catch (e) {
    return { status: e instanceof HttpError && e.status === 429 ? 'API กราฟเต็มโควต้า — รอรอบหน้า' : 'ดึงกราฟไม่ได้', hot: false };
  }
}

