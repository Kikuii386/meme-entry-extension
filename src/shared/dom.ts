// Tiny DOM builder. Strings always become text nodes, so API data (token names
// can contain HTML) is never parsed as markup. href/src only accept http(s).

import { safeUrl } from '../core/format';

export type Child = Node | string | number | null | undefined | false | Child[];

export interface Props {
  class?: string;
  style?: string;
  title?: string;
  href?: string | null;
  src?: string | null;
  type?: string;
  value?: string;
  placeholder?: string;
  checked?: boolean;
  disabled?: boolean;
  rows?: number;
  step?: string;
  min?: string;
  max?: string;
  data?: Record<string, string>;
  /** plain attributes (role, aria-*, id, for, tabindex…) — never href / src / style / on* (those have their own paths) */
  attrs?: Record<string, string | number | boolean | null | undefined>;
  on?: Partial<{ [E in keyof HTMLElementEventMap]: (ev: HTMLElementEventMap[E]) => void }>;
}

export function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Props | null = null, ...children: Child[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (props) {
    if (props.class) el.className = props.class;
    if (props.style) el.setAttribute('style', props.style);
    if (props.title) el.title = props.title;
    if (props.href !== undefined) {
      const u = safeUrl(props.href);
      if (u) {
        el.setAttribute('href', u);
        el.setAttribute('target', '_blank');
        el.setAttribute('rel', 'noopener noreferrer');
      }
    }
    if (props.src !== undefined) {
      const u = safeUrl(props.src);
      if (u) el.setAttribute('src', u);
    }
    for (const k of ['type', 'value', 'placeholder', 'step', 'min', 'max'] as const) {
      if (props[k] != null) (el as unknown as Record<string, string>)[k] = props[k]!;
    }
    if (props.rows != null) el.setAttribute('rows', String(props.rows));
    if (props.checked != null) (el as HTMLInputElement).checked = props.checked;
    if (props.disabled != null) (el as HTMLButtonElement).disabled = props.disabled;
    if (props.data) for (const [k, v] of Object.entries(props.data)) el.dataset[k] = v;
    if (props.attrs) for (const [k, v] of Object.entries(props.attrs)) setAttr(el, k, v);
    if (props.on) for (const [ev, fn] of Object.entries(props.on)) el.addEventListener(ev, fn as EventListener);
  }
  append(el, children);
  return el;
}

const BLOCKED_ATTR = /^(on|href$|src$|style$|srcdoc$|formaction$)/i;
/** set or remove one plain attribute; true → "", false / null → removed */
export function setAttr(el: Element, k: string, v: string | number | boolean | null | undefined): void {
  if (BLOCKED_ATTR.test(k)) return;
  if (v == null || v === false) el.removeAttribute(k);
  else el.setAttribute(k, v === true ? '' : String(v));
}

function append(el: Node, children: Child[]): void {
  for (const c of children) {
    if (c == null || c === false) continue;
    if (Array.isArray(c)) append(el, c);
    else el.appendChild(typeof c === 'string' || typeof c === 'number' ? document.createTextNode(String(c)) : c);
  }
}

export function replaceChildren(el: Element, ...children: Child[]): void {
  el.replaceChildren();
  append(el, children);
}

export const STATUS_ICON: Record<string, string> = { pass: '✅', warn: '⚠️', fail: '❌', unknown: '❔' };

export function pctSpan(x: number | null | undefined): HTMLElement {
  if (x == null || !Number.isFinite(x)) return h('span', null, '–');
  return h('span', { class: x >= 0 ? 'pos' : 'neg' }, `${x >= 0 ? '+' : ''}${x.toFixed(1)}%`);
}
