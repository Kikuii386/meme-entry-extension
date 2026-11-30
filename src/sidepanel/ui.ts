// Small building blocks of the side panel (side-panel spec §4, §5): icons, the sticky page title,
// sections, switches and segmented controls. Each control is built once and updated in place.
import { h, setAttr, type Child } from '../shared/dom';

const SVG = 'http://www.w3.org/2000/svg';

/** 20 px line icon (1.5 stroke, currentColor), hidden from screen readers */
export function icon(d: string, cls = ''): SVGSVGElement {
  const s = document.createElementNS(SVG, 'svg');
  for (const [k, v] of Object.entries({ width: '20', height: '20', viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.5', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' })) s.setAttribute(k, v);
  if (cls) s.setAttribute('class', cls);
  const p = document.createElementNS(SVG, 'path');
  p.setAttribute('d', d);
  s.append(p);
  return s;
}
export const ICON = {
  moon: 'M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z',
  close: 'M6 6l12 12M18 6L6 18',
  chevron: 'M6 9l6 6 6-6',
};

/** the sticky title row at the top of `main` */
export function titleRow(title: string, right?: Child): HTMLElement {
  return h('div', { class: 'title' }, h('h1', null, title), right ?? null);
}

/** a section: 12/16 muted heading over an --s200 box */
export function section(heading: string, ...body: Child[]): HTMLElement {
  return h('section', { class: 'sec' }, h('h2', null, heading), h('div', { class: 'box' }, ...body));
}

export interface SwitchCtl {
  el: HTMLElement;
  set(on: boolean): void;
}
/** label (+ note) and a 40 × 24 switch, role="switch" */
export function switchRow(label: string, note: string | null, on: boolean, onFlip: () => void): SwitchCtl {
  const btn = h('button', { class: 'switch', type: 'button', attrs: { role: 'switch', 'aria-label': label }, on: { click: onFlip } }, h('span', { class: 'knob' }));
  const set = (v: boolean) => setAttr(btn, 'aria-checked', v ? 'true' : 'false');
  set(on);
  const el = h('div', { class: 'sw-row' }, h('span', { class: 'sw-label' }, h('span', null, label), note ? h('span', { class: 'note' }, note) : null), btn);
  return { el, set };
}

export interface SegCtl<V extends string> {
  el: HTMLElement;
  set(v: V): void;
}
/** segmented control: a sliding --s100 indicator behind the selected item, role="radiogroup" / "radio" */
export function segmented<V extends string>(label: string, opts: [V, string][], cur: V, onPick: (v: V) => void): SegCtl<V> {
  const ind = h('span', { class: 'seg-ind', attrs: { 'aria-hidden': 'true' } });
  const items = opts.map(([v, text]) => h('button', { type: 'button', attrs: { role: 'radio' }, on: { click: () => onPick(v) } }, text));
  const el = h('div', { class: 'seg', attrs: { role: 'radiogroup', 'aria-label': label }, style: `--n: ${opts.length}` }, ind, ...items);
  const set = (v: V) => {
    const i = Math.max(0, opts.findIndex(([x]) => x === v));
    items.forEach((b, k) => setAttr(b, 'aria-checked', k === i ? 'true' : 'false'));
    el.style.setProperty('--i', String(i));
  };
  set(cur);
  return { el, set };
}

/** a labelled field: 13/20 600 label over the control */
export function field(id: string, label: string, control: HTMLElement, ...after: Child[]): HTMLElement {
  setAttr(control, 'id', id);
  return h('div', { class: 'field' }, h('label', { attrs: { for: id } }, label), control, ...after);
}

/** set text only when it changed (keeps the node, never flickers) */
export function text(el: Element, t: string): void {
  if (el.textContent !== t) el.textContent = t;
}

/**
 * Keyed list update: reuse the node of each key, create new ones, drop the rest, and move a node only
 * when its place changed — so a focused row keeps focus through a scan update.
 */
export function syncList<T>(box: HTMLElement, items: T[], key: (x: T) => string, make: (x: T) => HTMLElement, patch: (el: HTMLElement, x: T) => void): void {
  const old = new Map<string, HTMLElement>();
  for (const c of [...box.children] as HTMLElement[]) if (c.dataset.key) old.set(c.dataset.key, c);
  const keep = new Set<string>();
  items.forEach((x, i) => {
    const k = key(x);
    keep.add(k);
    let el = old.get(k);
    if (el) patch(el, x);
    else {
      el = make(x);
      el.dataset.key = k;
    }
    const at = box.children[i];
    if (at !== el) box.insertBefore(el, at ?? null);
  });
  for (const [k, el] of old) if (!keep.has(k)) el.remove();
}
