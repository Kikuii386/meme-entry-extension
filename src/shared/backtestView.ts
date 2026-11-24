import type { BacktestReport, BtStats } from '../core/backtest';
import { fmtUsd } from '../core/format';
import type { TfKey } from '../core/types';
import { h } from './dom';

export interface SavedBacktest {
  at: number;
  symbol: string;
  chain: string;
  pair: string;
  tfKey: TfKey;
  liquidityUsd: number;
  positionUsd: number;
  latencyBars: number;
  report: BacktestReport;
}

const sgn = (x: number, d = 2) => `${x >= 0 ? '+' : ''}${x.toFixed(d)}`;
const cls = (x: number) => (x > 0 ? 'pos' : x < 0 ? 'neg' : '');
const REASON: Record<string, string> = {
  stop: 'SL', gap: 'gap ทะลุ SL', stage1: 'ขั้น 1', stage2: 'ขั้น 2', tp1: 'TP1', tp2: 'TP2',
  trail: 'trailing', breakeven: 'SL ทุน', time: 'time stop', eod: 'ยังถืออยู่',
};

function statCells(s: BtStats): HTMLElement[] {
  if (!s.trades) return [h('td', null, '0'), h('td', { style: 'text-align:center', class: 'meta' }, '–'), h('td'), h('td'), h('td'), h('td'), h('td')];
  return [
    h('td', null, String(s.trades)),
    h('td', null, h('b', { class: cls(s.avgPct) }, `${sgn(s.avgPct)}%`)),
    h('td', { class: cls(s.medianPct) }, `${sgn(s.medianPct)}%`),
    h('td', { class: cls(s.avgR) }, `${sgn(s.avgR)}R`),
    h('td', null, `${Math.round(s.winRate * 100)}%`),
    h('td', null, s.profitFactor == null ? '∞' : s.profitFactor.toFixed(2)),
    h('td', { class: 'neg' }, `−${s.maxDDPct.toFixed(1)}%`),
  ];
}

export function renderBacktest(b: SavedBacktest, opts: { showTrades?: boolean } = {}): HTMLElement {
  const r = b.report;
  const L = r.results[0].stats;
  const from = new Date(r.from * 1000).toLocaleString('th-TH', { dateStyle: 'short', timeStyle: 'short' });
  const to = new Date(r.to * 1000).toLocaleString('th-TH', { dateStyle: 'short', timeStyle: 'short' });
  const good = L.trades >= 10 && L.avgPct > 0 && (!r.random || (r.random.beatShare ?? 1) <= 0.1);

  const table = h('table', null,
    h('thead', null, h('tr', null,
      h('th', null, 'กลยุทธ์'), h('th', null, 'ไม้'), h('th', { title: 'กำไรเฉลี่ยต่อไม้หลังหักต้นทุน — ตัวชี้ขาด' }, 'เฉลี่ย'),
      h('th', null, 'มัธยฐาน'), h('th', null, 'R'), h('th', null, 'ชนะ'), h('th', { title: 'Profit factor' }, 'PF'), h('th', { title: 'Max drawdown (% ของไม้)' }, 'DD'))),
    h('tbody', null,
      r.results.map((x) => h('tr', null, h('td', { title: x.name }, x.key === 'ladder' ? h('b', null, x.short) : x.short), ...statCells(x.stats))),
      r.random
        ? h('tr', null,
          h('td', { title: `สุ่มจุดเข้า ${r.random.validRuns}/${r.random.runs} รอบ บนแท่งที่ผ่านตัวกรองเดียวกัน ทางออก ladder` }, 'Random'),
          h('td', null, '≈'),
          h('td', { class: cls(r.random.meanAvgPct) }, `${sgn(r.random.meanAvgPct)}%`),
          Object.assign(h('td', { class: 'meta' }, 'ดูช่วงด้านล่าง'), { colSpan: 5 }))
        : null,
    ));

  const wrap = h('div', { class: 'sec' },
    h('h3', null, `🧪 Backtest ${b.symbol}`, h('span', { class: 'pill' }, `TF ${b.tfKey} · ${r.bars} แท่ง`)),
    h('div', { class: good ? 'good' : L.trades >= 10 && L.avgPct <= 0 ? 'bad' : 'warnc', style: 'margin-bottom:6px' }, r.verdict),
    h('div', { style: 'overflow-x:auto' }, table),
    h('ul', { class: 'legend' },
      r.results.map((x) => h('li', null, h('b', null, x.short), ` — ${x.name}`)),
      r.random ? h('li', null, h('b', null, 'Random'), ` — สุ่มจุดเข้า ${r.random.runs} รอบ บนแท่งที่ไม่มีสัญญาณให้รอ ทางออก ladder · ช่วง 5–95% ของค่าเฉลี่ย: ${sgn(r.random.p5)}% … ${sgn(r.random.p95)}%`) : null,
      h('li', null, 'เฉลี่ย / มัธยฐาน = กำไรต่อไม้หลังหักต้นทุน · R = เทียบกับความเสี่ยงที่ SL (รวมต้นทุน)'),
    ),
    r.random && r.random.beatShare != null
      ? h('div', { class: 'note' }, `Random entry ทำได้ ≥ กลยุทธ์หลักใน ${Math.round(r.random.beatShare * 100)}% ของรอบ (ต่ำกว่า 10% ถึงเริ่มเรียกว่ามี edge)`)
      : null,
    h('div', { class: 'note' },
      `ช่วง ${from} – ${to} · ไม้ ${fmtUsd(b.positionUsd)} · ต้นทุนต่อขา ${r.legCostPct.toFixed(2)}% (รวม impact ${r.impactPct.toFixed(2)}% จาก liquidity ${fmtUsd(b.liquidityUsd)})` +
      (b.latencyBars ? ` · latency ${b.latencyBars} แท่ง` : '') + ' · fill ที่ open แท่งถัดไป'),
    h('div', { class: 'warnbox', style: 'margin-top:6px' }, '⚠️ ข้อจำกัด', h('ul', null, r.warnings.map((w) => h('li', null, w)))),
  );

  const trades = r.results[0].trades;
  if (opts.showTrades !== false && trades.length) {
    wrap.append(h('details', { style: 'margin-top:6px' }, h('summary', null, `ไม้ของกลยุทธ์หลัก (${trades.length})`),
      h('table', null,
        h('thead', null, h('tr', null, h('th', null, 'เข้า'), h('th', null, 'ออก'), h('th', null, 'ผล'), h('th', null, 'R'))),
        h('tbody', null, trades.slice(-40).reverse().map((t) => h('tr', null,
          h('td', null, new Date(t.entryT * 1000).toLocaleString('th-TH', { dateStyle: 'short', timeStyle: 'short' })),
          h('td', null, t.exits.map((x) => REASON[x.reason] ?? x.reason).join(' → ')),
          h('td', { class: cls(t.ret) }, `${sgn(t.ret * 100, 1)}%`),
          h('td', { class: cls(t.r) }, sgn(t.r))))))));
  }
  wrap.append(h('div', { class: 'note' }, `รันเมื่อ ${new Date(b.at).toLocaleString('th-TH')}`));
  return wrap;
}
