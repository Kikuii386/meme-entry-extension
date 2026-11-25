import type { AsOf, FullResult, SafetyResult } from '../background/analyze';
import { explorerUrl, gmgnUrl, CHAIN_TO_HP } from '../core/chains';
import { ageText, fmtPrice, fmtUsd } from '../core/format';
import { SAFETY_LIMITATIONS } from '../core/safety';
import type { DexPair, TfSetting } from '../core/types';
import { h, pctSpan, replaceChildren, STATUS_ICON, type Child } from '../shared/dom';
import { reportError } from '../shared/messages';
import { renderSetup } from './setupView';
import { PANEL_CSS } from './styles';

export interface PanelState {
  visible: boolean;
  collapsed: boolean;
  tf: TfSetting;
  loading: null | 'safety' | 'chart';
  safety: SafetyResult | null;
  full: FullResult | null;
  error: string | null;
  /** transient message under the header (watchlist / backtest feedback) */
  toast: string | null;
  extra: Child;
}

export interface PanelCallbacks {
  onRefresh(): void;
  onTf(tf: TfSetting): void;
  onToggle(collapsed: boolean): void;
  onWatch(): void;
  onBacktest(): void;
}

/** "12 วิ" / "4 นาที" / "2 ชม." ago */
export function agoText(at: number, now = Date.now()): string {
  const s = Math.max(0, Math.round((now - at) / 1000));
  if (s < 60) return `${s} วิ`;
  if (s < 3600) return `${Math.round(s / 60)} นาที`;
  return `${(s / 3600).toFixed(1)} ชม.`;
}

export function asOfText(a: AsOf | undefined, now = Date.now()): string {
  if (!a) return '';
  const parts: [string, number | undefined][] = [['Dexscreener', a.pair], ['RugCheck', a.rug], ['Honeypot.is', a.hp], ['กราฟ', a.candles]];
  const got = parts.filter((x): x is [string, number] => typeof x[1] === 'number' && Number.isFinite(x[1]));
  return got.length ? 'อายุข้อมูล: ' + got.map(([k, t]) => `${k} ${agoText(t, now)}`).join(' · ') : '';
}

/** the custom element name; content/index.ts uses it to remove panels left by a reloaded extension */
export const PANEL_TAG = 'meme-entry-panel';

export class Panel {
  private host: HTMLElement;
  private root: ShadowRoot;
  private el: HTMLDivElement;
  state: PanelState = {
    visible: false, collapsed: false, tf: 'auto', loading: null, safety: null, full: null, error: null, toast: null, extra: null,
  };

  constructor(private cb: PanelCallbacks) {
    this.host = document.createElement(PANEL_TAG);
    this.root = this.host.attachShadow({ mode: 'closed' });
    this.root.appendChild(h('style', null, PANEL_CSS));
    this.el = h('div', { class: 'panel' });
    this.root.appendChild(this.el);
  }

  set(patch: Partial<PanelState>): void {
    Object.assign(this.state, patch);
    this.render();
  }

  private mount(): void {
    if (this.host.isConnected) return;
    // never two panels: drop any other instance (e.g. from a previous load of the extension)
    for (const el of document.querySelectorAll(PANEL_TAG)) if (el !== this.host) el.remove();
    document.documentElement.appendChild(this.host);
  }

  /** remove the panel for good (extension reloaded / context gone) */
  destroy(): void {
    this.state.visible = false;
    this.host.remove();
  }

  private render(): void {
    try {
      this.renderUnsafe();
    } catch (e) {
      reportError('content: render', e);
      try {
        replaceChildren(this.el, h('div', { class: 'verdict no' }, h('div', { class: 't' }, 'แสดงผลไม่ได้'), h('div', { class: 's' }, 'เกิดข้อผิดพลาดภายใน — ดูแท็บวินิจฉัยใน popup')));
      } catch {
        /* give up quietly */
      }
    }
  }

  private renderUnsafe(): void {
    const s = this.state;
    if (!s.visible) {
      this.host.remove();
      return;
    }
    this.mount();
    this.el.className = 'panel' + (s.collapsed ? ' collapsed' : '');
    const res = s.full ?? s.safety;
    replaceChildren(this.el, this.renderBar(res?.ctx.pair ?? null), h('div', { class: 'body' }, this.renderBody()));
  }

  private renderBar(pair: DexPair | null): HTMLElement {
    const s = this.state;
    const v = s.full?.verdict;
    const icon = s.loading ? h('span', { class: 'spin' }) : v ? v.title.split(' ')[0] : null;
    const tfSel = h('select', { title: 'Timeframe', on: { change: (e) => this.cb.onTf((e.target as HTMLSelectElement).value as TfSetting) } },
      ...(['auto', '5m', '15m', '1h', '4h', '1m'] as const).map((tf) => {
        const o = h('option', { value: tf }, tf === 'auto' ? 'TF อัตโนมัติ' : tf);
        o.selected = tf === s.tf;
        return o;
      }));
    return h('div', { class: 'bar' },
      h('div', { class: 'ttl' },
        pair?.info?.imageUrl ? h('img', { src: pair.info.imageUrl, on: { error: (e) => (e.target as HTMLElement).remove() } }) : null,
        pair ? h('b', null, pair.baseToken.symbol) : h('span', { class: 'brand' }, 'Meme Entry'),
        icon,
      ),
      s.collapsed ? null : tfSel,
      s.collapsed ? null : h('button', { title: 'เพิ่มเข้า Watchlist', on: { click: () => this.cb.onWatch() }, disabled: !pair }, '⭐'),
      s.collapsed ? null : h('button', { title: 'Backtest เหรียญนี้', on: { click: () => this.cb.onBacktest() }, disabled: !pair }, '🧪'),
      s.collapsed ? null : h('button', { title: 'โหลดใหม่', on: { click: () => this.cb.onRefresh() }, disabled: !!s.loading }, '⟳'),
      h('button', { title: s.collapsed ? 'ขยาย' : 'ย่อ', on: { click: () => this.cb.onToggle(!s.collapsed) } }, s.collapsed ? '▢' : '—'),
    );
  }

  private renderBody(): Child[] {
    const s = this.state;
    const res = s.full ?? s.safety;
    const out: Child[] = [];
    if (s.toast) out.push(h('div', { class: 'note' }, s.toast));
    if (s.error) {
      out.push(h('div', { class: 'verdict no' }, h('div', { class: 't' }, 'ดึงข้อมูลไม่ได้'), h('div', { class: 's' }, s.error)));
      if (!res) return out;
    }
    if (!res) {
      out.push(h('div', { class: 'verdict loading' }, h('span', { class: 'spin' }), ' กำลังดึงข้อมูลจาก Dexscreener…'));
      return out;
    }
    const pair = res.ctx.pair;
    out.push(h('div', { class: 'meta' },
      `${pair.baseToken.name} · ${pair.chainId} · ${pair.dexId}`,
      res.ctx.others > 0 ? ` · มีอีก ${res.ctx.others} pool` : '',
    ));
    if (s.full) {
      const v = s.full.verdict;
      out.push(h('div', { class: `verdict ${v.cls}` }, h('div', { class: 't' }, v.title), h('div', { class: 's' }, v.sub)));
      const missing = s.full.missing ?? [];
      if (missing.length) {
        out.push(h('div', { class: 'sec missing' },
          h('h3', null, `❔ ข้อมูลที่ขาด (${missing.length}) — จึงไม่ให้ ✅`),
          h('ul', null, missing.map((m) => h('li', null, m)))));
      }
      out.push(renderSetup(s.full));
      if (s.extra) out.push(s.extra);
    } else {
      out.push(h('div', { class: 'verdict loading' }, h('span', { class: 'spin' }), ' กำลังดึงแท่งเทียน (GeckoTerminal จำกัด ~10 ครั้ง/นาที)…'));
    }
    out.push(this.renderSafety(res));
    out.push(this.renderMarket(res));
    out.push(this.renderLinks(pair));
    const age = asOfText(res.asOf);
    if (age) out.push(h('div', { class: 'note' }, age));
    out.push(h('div', { class: 'note' }, '⚠️ ไม่ใช่คำแนะนำทางการเงิน — เครื่องมือนี้คัดกรองตามกฎ ไม่รับประกันกำไร เหรียญมีมเหลือศูนย์ได้'));
    return out;
  }

  private renderSafety(res: SafetyResult): HTMLElement {
    return h('div', { class: 'sec' },
      h('h3', null, '🛡️ ความปลอดภัย'),
      h('ul', { class: 'checks' }, res.safety.map((c) =>
        h('li', null, h('span', null, STATUS_ICON[c.status]), h('div', null, h('div', { class: 'l' }, c.label), h('div', { class: 'd' }, c.detail))))),
      h('details', null, h('summary', null, 'ข้อจำกัดของการเช็คนี้'), h('ul', null, SAFETY_LIMITATIONS.map((t) => h('li', null, t)))),
    );
  }

  private renderMarket(res: SafetyResult): HTMLElement {
    const p = res.ctx.pair;
    const t = p.txns || {};
    const ratio = (x?: { buys: number; sells: number }) => {
      const b = x?.buys || 0, sl = x?.sells || 0;
      const r = sl ? b / sl : null;
      return h('span', { class: r == null ? '' : r >= 1.5 ? 'pos' : r < 0.8 ? 'neg' : 'warnc' }, r == null ? (b ? '∞' : '–') : r.toFixed(2));
    };
    const rows: [string, Child][] = [
      ['ราคา', h('span', { class: 'mono' }, fmtPrice(p.priceUsd))],
      ['อายุ pool', ageText(res.ageH)],
      ['Market Cap', fmtUsd(p.marketCap || p.fdv)],
      ['Liquidity', fmtUsd(p.liquidity?.usd)],
      ['5m', pctSpan(p.priceChange?.m5)],
      ['1h', pctSpan(p.priceChange?.h1)],
      ['6h', pctSpan(p.priceChange?.h6)],
      ['24h', pctSpan(p.priceChange?.h24)],
      ['Vol 1h', fmtUsd(p.volume?.h1)],
      ['Vol 24h', fmtUsd(p.volume?.h24)],
      ['B/S 5m', ratio(t.m5)],
      ['B/S 1h', ratio(t.h1)],
    ];
    return h('div', { class: 'sec' }, h('h3', null, '📊 ข้อมูลตลาด'),
      h('div', { class: 'kv' }, rows.map(([k, v]) => h('div', null, h('span', null, k), h('span', null, v)))));
  }

  private renderLinks(p: DexPair): HTMLElement {
    const a = p.baseToken.address;
    const L: [string, string | null][] = [
      ['Dexscreener', p.url ?? `https://dexscreener.com/${p.chainId}/${p.pairAddress}`],
      ['RugCheck', p.chainId === 'solana' ? `https://rugcheck.xyz/tokens/${encodeURIComponent(a)}` : null],
      ['GMGN', gmgnUrl(p.chainId, a)],
      ['Honeypot.is', CHAIN_TO_HP[p.chainId] ? `https://honeypot.is/?address=${encodeURIComponent(a)}` : null],
      ['Explorer', explorerUrl(p.chainId, a)],
      ['ค้นใน X', `https://x.com/search?q=${encodeURIComponent(a)}&f=live`],
    ];
    return h('div', { class: 'sec' }, h('h3', null, '🔗 เช็คต่อ'),
      h('div', { class: 'links' }, L.filter(([, u]) => u).map(([n, u]) => h('a', { href: u }, `${n} ↗`))),
      h('div', { class: 'note' }, h('span', { class: 'mono' }, a)));
  }
}
