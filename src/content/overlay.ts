// The chart overlay: a table in the chart's top-right corner (skill §1, §3), or a one-line badge
// bottom-right when the chart can't be found or the table can't be placed (§5).
// It only places and renders; what it shows comes from model.ts.
import type { FullResult } from '../background/analyze';
import { h, replaceChildren, type Child } from '../shared/dom';
import { isOld, OLD_TEXT } from '../shared/build';
import { reportError } from '../shared/messages';
import { LAYOUT } from './anchors';
import { ACTION_LABEL, expandedActions, expandedRows, topActions, type Action, type ExpandedContext, type Row, type TableModel, type Tone } from './model';
import { OVERLAY_CSS } from './styles';
import { inputValue, parseCompact, supplyOf } from '../core/format';
import { bkkClock, bkkDay } from '../core/strategy';
import { DEFAULT_TOGGLES, type ArrowToggles } from './arrows';

export const HOST_TAG = 'meme-entry-overlay';
/** The card is this wide collapsed and expanded — it never resizes to its content (no layout shift). */
export const CARD_WIDTH = 320;
/** The fallback badge's corner; the expanded card keeps the same right / bottom edges and grows upward. */
export const BADGE_INSET = 16;

export interface OverlayCallbacks {
  /** a button was pressed; `value` = the price typed for Entered / Edit entry / Edit of a sale (`soldT` = which one) */
  onAction(action: Action, value?: number, soldT?: number): void;
  /** the Entered box opened (v0.8.7): the price of now, or null when there is none in time */
  onEnter?(): Promise<number | null>;
  /** an arrow switch in the expanded card was pressed */
  onToggle(kind: keyof ArrowToggles): void;
}

/** the three arrow switches (v0.3 spec §6), in this order — shown in the popup's Settings → Chart */
export const TOGGLE_ROWS: [keyof ArrowToggles, string][] = [['entry', 'Entry signals'], ['sell', 'Sell signals'], ['closed', 'Closed trades']];

/** the entry-price box shown in place of the shortcut row (Entered / Edit entry) */
export interface Editing {
  /** `confirm-close`: Watching is full — closing would drop the coin, so ask first (v0.3 spec §8.5) */
  kind: 'entered' | 'edit' | 'editSold' | 'confirm-close';
  /** Edit of a sale (v0.8.5): its press time and the name shown before the box ("Sold 1") */
  soldT?: number;
  label?: string;
  value: string;
  /** the price is being read */
  reading?: boolean;
  /** what the user typed so far: a re-render keeps it, a price that comes late does not replace it (v0.8.7) */
  typed?: string;
  /** the USD price behind the prefilled value (kept exactly when the box is confirmed unchanged) */
  exact?: number;
  /** the box takes a market cap (K / M / B) and divides by this supply; absent = it takes a price */
  supply?: number;
}

export interface OverlayState {
  model: TableModel | null;
  full: FullResult | null;
  expanded: boolean;
  /** the chart iframe; null = not found (→ badge) */
  anchor: HTMLIFrameElement | null;
  /** true once we gave up looking for the chart (→ badge even without an anchor) */
  fallback: boolean;
  opacity: number;
  drawIssue: string | null;
  backtest: ExpandedContext['backtest'];
  /** feedback for the last action ("Added to watchlist") */
  note: string | null;
  editing: Editing | null;
  toggles: ArrowToggles;
  /** stored data (v0.8.6), or the last refresh failed: the card shows data from then (ms), "Data from 08:52" (v0.8.4) */
  dataFrom: number | null;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** "13:50", or "27 Dec" for data of another Bangkok day (ms) */
export function dataTime(t: number, now = Date.now()): string {
  if (bkkDay(t / 1000) === bkkDay(now / 1000)) return bkkClock(t / 1000);
  const d = new Date(t + 7 * 3600_000);
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`;
}

const cls = (t?: Tone) => (t ? ` ${t}` : '');

export type Placement = { mode: 'table'; top: number; right: number; maxHeight: number } | { mode: 'badge' } | { mode: 'hidden' };

/** Where the table goes for a chart iframe rect (pure). */
export function placeTable(
  rect: Pick<DOMRect, 'top' | 'right' | 'bottom' | 'width' | 'height'> | null,
  view: { width: number; height: number },
  fallback: boolean,
): Placement {
  if (!rect) return fallback ? { mode: 'badge' } : { mode: 'hidden' };
  if (rect.width < LAYOUT.minWidth || rect.height < LAYOUT.minHeight) return { mode: 'badge' };
  const top = rect.top + LAYOUT.toolbar + LAYOUT.inset;
  const bottom = Math.min(rect.bottom, view.height) - LAYOUT.bottom - LAYOUT.inset;
  // the chart is scrolled (mostly) out of view: the table can't sit in its corner
  if (top < 0 || bottom - top < 60) return { mode: 'badge' };
  return { mode: 'table', top, right: view.width - rect.right + LAYOUT.priceScale + LAYOUT.inset, maxHeight: bottom - top };
}

export class Overlay {
  private host: HTMLElement;
  private root: ShadowRoot;
  private wrap: HTMLDivElement;
  private ro: ResizeObserver | null = null;
  private raf = 0;
  state: OverlayState = {
    model: null, full: null, expanded: false, anchor: null, fallback: false, opacity: 0.82,
    drawIssue: null, backtest: null, note: null, editing: null, toggles: DEFAULT_TOGGLES, dataFrom: null,
  };

  constructor(private cb: OverlayCallbacks, private doc: Document = document) {
    this.host = doc.createElement(HOST_TAG);
    this.root = this.host.attachShadow({ mode: 'closed' });
    this.root.appendChild(h('style', null, OVERLAY_CSS));
    this.wrap = h('div', { class: 'root' });
    this.root.appendChild(this.wrap);
    const win = doc.defaultView;
    win?.addEventListener('scroll', this.schedule, { capture: true, passive: true });
    win?.addEventListener('resize', this.schedule, { passive: true });
    doc.addEventListener('keydown', this.onKey, true);
  }

  set(patch: Partial<OverlayState>): void {
    if ('anchor' in patch && patch.anchor !== this.state.anchor) this.observe(patch.anchor ?? null);
    Object.assign(this.state, patch);
    this.render();
  }

  /** what is on screen now (tests / check scripts) */
  get mode(): 'table' | 'badge' | 'hidden' {
    if (!this.host.isConnected) return 'hidden';
    if (this.wrap.querySelector('.tbl')) return 'table';
    return this.wrap.querySelector('.badge') ? 'badge' : 'hidden';
  }

  /** rendered text, for tests */
  get text(): string {
    return this.wrap.textContent ?? '';
  }

  /** the shadow content, for tests (the shadow root itself is closed) */
  get element(): HTMLElement {
    return this.wrap;
  }

  destroy(): void {
    this.ro?.disconnect();
    const win = this.doc.defaultView;
    win?.removeEventListener('scroll', this.schedule, { capture: true });
    win?.removeEventListener('resize', this.schedule);
    this.doc.removeEventListener('keydown', this.onKey, true);
    this.host.remove();
  }

  private observe(el: HTMLIFrameElement | null): void {
    this.ro?.disconnect();
    this.ro = null;
    if (el && typeof ResizeObserver !== 'undefined') {
      this.ro = new ResizeObserver(this.schedule);
      this.ro.observe(el);
    }
  }

  private schedule = (): void => {
    if (this.raf) return;
    const win = this.doc.defaultView;
    const run = () => {
      this.raf = 0;
      this.reposition();
    };
    this.raf = win?.requestAnimationFrame ? win.requestAnimationFrame(run) : (setTimeout(run, 16) as unknown as number);
  };

  private onKey = (e: KeyboardEvent): void => {
    if (e.key === 'Escape' && this.state.expanded) {
      this.set({ expanded: false });
    }
  };

  private toggle = (e: Event): void => {
    // buttons and the price box never expand / collapse the card
    if ((e.target as HTMLElement | null)?.closest?.('button, input')) return;
    this.set({ expanded: !this.state.expanded });
  };

  private mount(): void {
    if (this.host.isConnected) return;
    for (const el of this.doc.querySelectorAll(HOST_TAG)) if (el !== this.host) el.remove();
    this.doc.documentElement.appendChild(this.host);
  }

  /** scroll / resize / chart resize: move the table; rebuild only when the surface changes */
  private reposition(): void {
    const box = this.wrap.querySelector<HTMLElement>('.tbl');
    const p = this.placement();
    if (!box || p.mode !== 'table' || !this.host.isConnected || this.state.expanded !== box.classList.contains('expanded') || box.dataset.at !== 'chart') {
      this.render();
      return;
    }
    box.style.top = `${Math.round(p.top)}px`;
    box.style.right = `${Math.round(p.right)}px`;
    box.style.maxHeight = `${Math.max(60, Math.round(p.maxHeight))}px`;
    box.style.width = `${CARD_WIDTH}px`;
  }

  private placement(): Placement {
    const win = this.doc.defaultView;
    const anchor = this.state.anchor?.isConnected ? this.state.anchor : null;
    return placeTable(anchor ? anchor.getBoundingClientRect() : null, { width: win?.innerWidth ?? 0, height: win?.innerHeight ?? 0 }, this.state.fallback);
  }

  private render(): void {
    try {
      this.renderUnsafe();
    } catch (e) {
      reportError('content: overlay', e);
    }
  }

  private renderUnsafe(): void {
    const s = this.state;
    if (!s.model) {
      this.host.remove();
      return;
    }
    const win = this.doc.defaultView;
    const p = this.placement();
    if (p.mode === 'hidden') {
      this.host.remove();
      return;
    }
    this.mount();
    // visible state for scripts (check:anchors, screenshots); carries nothing beyond the verdict word
    this.host.dataset.state = s.model.loading ? 'loading' : s.model.state;
    this.host.dataset.surface = p.mode;
    this.host.dataset.stage = !s.full ? 'loading' : s.full.stored ? 'stored' : s.full.waiting || s.full.checking ? 'partial' : 'complete';
    this.wrap.style.setProperty('--opacity', String(s.opacity));
    if (p.mode === 'badge') {
      // expanded from the badge: same right / bottom edges as the badge, grows upward
      replaceChildren(this.wrap, s.expanded
        ? this.renderTable({ bottom: BADGE_INSET, right: BADGE_INSET, maxHeight: (win?.innerHeight ?? 600) - 2 * BADGE_INSET }, 'corner')
        : this.renderBadge());
      return;
    }
    const prev = this.wrap.querySelector<HTMLElement>('.tbl');
    const keepScroll = prev?.scrollTop ?? 0;
    replaceChildren(this.wrap, this.renderTable({ top: p.top, right: p.right, maxHeight: p.maxHeight }, 'chart'));
    if (keepScroll) this.wrap.querySelector<HTMLElement>('.tbl')!.scrollTop = keepScroll;
  }

  /** fixed columns (label / value / %); long text is cut with … (no tooltips on Dexscreener) */
  private rowsTable(rows: Row[]): HTMLTableElement {
    const cell = (c: string, text: string) => h('td', { class: c }, text);
    return h('table', null,
      h('colgroup', null, h('col', { class: 'cl' }), h('col', { class: 'cv' }), h('col', { class: 'cx' })),
      rows.map((r) => {
        const label = cell('l' + cls(r.labelTone), r.label);
        if (r.soldT != null) label.append(h('button', { class: 'in', on: { click: () => this.openBox('editSold', r) } }, ACTION_LABEL.editSold));
        if (r.act) label.append(h('button', { class: 'in', on: { click: () => this.press(r.act!) } }, ACTION_LABEL[r.act]));
        if (r.value === '' && r.extra == null && !r.head) {
          label.colSpan = 3; // a label-only row ("Chart lines unavailable") gets the whole width
          return h('tr', null, label);
        }
        const value = cell('v' + cls(r.valueTone), r.value);
        if (r.extra == null) {
          value.colSpan = 2;
          return h('tr', { class: r.head ? 'head' : '' }, label, value);
        }
        return h('tr', { class: r.head ? 'head' : '' }, label, value, cell('x' + cls(r.extraTone), r.extra));
      }));
  }

  private renderTable(pos: { top?: number; bottom?: number; right: number; maxHeight: number }, at: 'chart' | 'corner'): HTMLElement {
    const s = this.state;
    const style = [
      pos.top != null ? `top:${Math.round(pos.top)}px` : '',
      pos.bottom != null ? `bottom:${pos.bottom}px` : '',
      `right:${Math.round(pos.right)}px`,
      `width:${CARD_WIDTH}px`,
      `max-height:${Math.max(60, Math.round(pos.maxHeight))}px`,
    ].filter(Boolean).join(';');
    const box = h('div', {
      class: 'tbl' + (s.expanded ? ' expanded' : ''),
      style,
      on: { click: this.toggle, keydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); this.toggle(e); } } },
    }, this.rowsTable([...s.model!.rows, ...this.dataFromRow()]), this.renderShortcut(), s.note ? h('div', { class: 'acts note muted' }, s.note) : null, isOld() ? h('div', { class: 'old down' }, OLD_TEXT) : null);
    box.tabIndex = 0;
    box.dataset.at = at;
    box.setAttribute('role', 'button');
    box.setAttribute('aria-expanded', String(s.expanded));
    if (s.expanded) box.append(this.renderMore());
    return box;
  }

  private button(a: Action, disabled = false): HTMLButtonElement {
    const running = a === 'backtest' && this.state.backtest === 'running';
    return h('button', { disabled: disabled || running, on: { click: () => this.press(a) } }, ACTION_LABEL[a]);
  }

  private press(a: Action): void {
    if (a === 'closed' && this.state.full?.watchFull) {
      this.set({ editing: { kind: 'confirm-close', value: '' } });
      return;
    }
    if (a === 'entered' || a === 'edit') return this.openBox(a);
    // the result is drawn in the expanded section
    if (a === 'backtest') this.set({ expanded: true });
    this.cb.onAction(a);
  }

  /** the price box for Entered, Edit entry, or Edit of a sale (its row) */
  private openBox(a: 'entered' | 'edit' | 'editSold', row?: Row): void {
    const s = this.state;
    const sale = s.full?.trade?.sold.find((x) => x.t === row?.soldT);
    if (a === 'editSold' && !sale) return;
    // Entered starts empty and gets the price of now (v0.8.7), never the card's
    const px = (sale ? sale.px : a === 'edit' ? s.full?.trade?.entry : 0) ?? 0;
    const supply = (a === 'entered' ? undefined : s.full?.trade?.supply) ?? supplyOf(s.full?.ctx.pair);
    const mc = (s.full?.displayUnit ?? 'mcap') === 'mcap' && supply != null && supply > 0;
    const ed: Editing = { kind: a, value: px > 0 ? inputValue(px, supply, mc ? 'mcap' : 'price') : '', exact: px > 0 ? px : undefined, supply: mc ? supply! : undefined, soldT: sale?.t, label: sale ? row!.label : undefined };
    const read = a === 'entered' ? this.cb.onEnter?.() : undefined;
    ed.reading = !!read;
    this.set({ editing: ed });
    void read?.catch(() => null).then((now) => {
      if (this.state.editing !== ed) return; // closed, or another box
      ed.reading = false;
      if (now && ed.typed == null) {
        ed.value = inputValue(now, supply, mc ? 'mcap' : 'price');
        ed.exact = now;
      }
      this.render();
    });
  }

  /** the row under Safety (topActions); the price box or the "Watching full" question replaces it while open */
  private renderShortcut(): HTMLElement | null {
    const s = this.state;
    if (!s.model || !s.full) return null;
    if (s.editing?.kind === 'confirm-close') {
      return h('div', { class: 'acts edit' },
        h('span', { class: 'muted' }, 'Watching full'),
        h('button', { on: { click: () => { this.set({ editing: null }); this.cb.onAction('closeDrop'); } } }, ACTION_LABEL.closeDrop),
        h('button', { on: { click: () => this.set({ editing: null }) } }, 'Cancel'));
    }
    if (s.editing) return this.priceBox();
    return h('div', { class: 'acts end' }, topActions(s.full, s.model.state).map((x) => this.button(x.action, x.disabled)));
  }

  private priceBox(): HTMLElement {
    const ed = this.state.editing!;
    const input = h('input', { type: 'text', value: ed.typed ?? ed.value });
    if (ed.reading) input.placeholder = 'Reading the price';
    input.addEventListener('input', () => { ed.typed = input.value; });
    input.setAttribute('aria-label', `${ed.label ?? 'Entry'} ${ed.supply ? 'MC' : 'price'}`);
    input.inputMode = 'decimal';
    const confirm = () => {
      const raw = input.value.trim();
      // unchanged → the exact price behind it; otherwise a market cap (1.24M) → price, or a price as typed
      const n = parseCompact(raw);
      const v = raw === ed.value && ed.exact ? ed.exact : ed.supply ? n / ed.supply : n;
      if (!(v > 0) || !Number.isFinite(v)) {
        input.classList.add('bad');
        return;
      }
      this.set({ editing: null });
      this.cb.onAction(ed.kind as 'entered' | 'edit' | 'editSold', v, ed.soldT);
    };
    input.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') confirm();
      if (e.key === 'Escape') this.set({ editing: null });
    });
    setTimeout(() => {
      input.focus();
      input.setSelectionRange(input.value.length, input.value.length);
    }, 0);
    return h('div', { class: ed.label ? 'acts edit named' : 'acts edit' },
      ed.label ? h('span', { class: 'muted' }, ed.label) : null,
      input,
      h('button', { on: { click: confirm } }, 'Confirm'),
      h('button', { on: { click: () => this.set({ editing: null }) } }, 'Cancel'));
  }

  private renderMore(): HTMLElement {
    const s = this.state;
    const parts: Child[] = [];
    if (s.full && s.model) {
      parts.push(this.rowsTable(expandedRows(s.full, { drawIssue: s.drawIssue, backtest: s.backtest })));
      const more = expandedActions(s.full, s.model.state);
      if (more.length) parts.push(h('div', { class: 'acts three' }, more.map((x) => this.button(x.action, x.disabled))));
    }
    // the arrow switches live in the popup (Settings → Chart); the card follows them through storage
    return h('div', { class: 'more' }, parts);
  }

  /** "Data from 08:52" in the warn colour while the last refresh failed */
  private dataFromRow(): Row[] {
    const t = this.state.dataFrom;
    return t == null ? [] : [{ label: `Data from ${dataTime(t)}`, value: '', labelTone: 'wait' }];
  }

  private renderBadge(): HTMLElement {
    const b = h('div', { class: 'badge', style: `right:${BADGE_INSET}px;bottom:${BADGE_INSET}px`, on: { click: this.toggle } },
      [...this.state.model!.badge, ...this.dataFromRow().map((r) => ({ text: r.label, tone: r.labelTone })), ...(isOld() ? [{ text: OLD_TEXT, tone: 'down' as Tone }] : [])].map((seg) => h('span', { class: 'seg' + cls(seg.tone) }, seg.text)));
    b.tabIndex = 0;
    b.setAttribute('role', 'button');
    return b;
  }
}
