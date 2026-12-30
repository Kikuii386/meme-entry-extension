// Watching page (side-panel spec §5, Watching.dc.html): "{n} of 50", a one-line paste form, and three
// accordion groups (Ready to buy · Waiting · No trade), one open at a time, remembered. The groups'
// column never scrolls; only the open group's list does. A row opens the pair; Unwatch replaces its
// right column on hover and keyboard focus.
//
// The form is built once and never touched by data updates (text, focus and caret stay); update()
// only changes counts and the rows (keyed, so a focused row keeps focus).
import { h, setAttr } from '../../shared/dom';
import { send } from '../../shared/messages';
import { HELD_TEXT } from '../../shared/trades';
import { MAX_WL } from '../../shared/watch';
import { watchGroups, withLive, type WRow } from '../model';
import type { View } from '../shell';
import { errText, rememberGroup, S, type Group } from '../store';
import { icon, ICON, syncList, text, titleRow } from '../ui';

const GROUP_META: [Group, string, string][] = [
  ['ready', 'Ready to buy', 'moss'],
  ['waiting', 'Waiting', 'ochre'],
  ['no', 'No trade', 'clay'],
];

function rowRight(r: WRow): HTMLElement[] {
  return [
    h('span', { class: `w-top num ${r.top.tone ?? ''}` }, r.top.text),
    r.sub ? h('span', { class: 'w-sub num' }, r.sub) : null,
  ].filter((x): x is HTMLElement => !!x);
}

function makeRow(r: WRow): HTMLElement {
  const right = h('span', { class: 'w-right' }, rowRight(r));
  return h('div', { class: 'wrow' },
    h('a', { class: 'w-link', href: r.url },
      h('span', { class: 'w-left' }, h('span', { class: 'w-pair' }, r.pair), h('span', { class: 'w-chain' }, r.chain)),
      right),
    h('button', { type: 'button', class: 'unwatch', attrs: { 'aria-label': `Unwatch ${r.pair}` }, on: { click: () => void send({ type: 'wl:remove', id: r.id }).catch(() => undefined) } }, 'Unwatch'));
}

function patchRow(el: HTMLElement, r: WRow): void {
  const link = el.querySelector<HTMLAnchorElement>('.w-link')!;
  if (link.getAttribute('href') !== r.url) link.setAttribute('href', r.url);
  text(el.querySelector('.w-pair')!, r.pair);
  text(el.querySelector('.w-chain')!, r.chain);
  el.querySelector('.w-right')!.replaceChildren(...rowRight(r));
  setAttr(el.querySelector('.unwatch')!, 'aria-label', `Unwatch ${r.pair}`);
}

export function watchingView(a: { refresh(): void }): View {
  const count = h('span', { class: 'right num' });

  // ---- the form (built once) ----
  const input = h('input', { type: 'text', placeholder: 'Paste Dexscreener pair links', attrs: { id: 'links', autocomplete: 'off', spellcheck: 'false' } });
  const clear = h('button', { type: 'button', class: 'clear', attrs: { 'aria-label': 'Clear' } }, icon(ICON.close));
  const add = h('button', { type: 'submit', class: 'fill' }, 'Add');
  const msg = h('p', { class: 'note', attrs: { 'aria-live': 'polite' } });
  const showClear = () => {
    const on = input.value.length > 0;
    clear.classList.toggle('show', on);
    setAttr(clear, 'tabindex', on ? '0' : '-1');
    setAttr(clear, 'aria-hidden', on ? 'false' : 'true');
  };
  input.addEventListener('input', showClear);
  clear.addEventListener('click', () => {
    input.value = '';
    showClear();
    input.focus();
  });
  const form = h('form', { class: 'add', on: {
    submit: (e) => {
      e.preventDefault();
      void submit();
    },
  } }, h('label', { class: 'sr', attrs: { for: 'links' } }, 'Dexscreener pair links'), h('div', { class: 'in-wrap' }, input, clear), add);
  async function submit(): Promise<void> {
    const v = input.value.trim();
    if (!v || add.disabled) return;
    try {
      const r = await send({ type: 'wl:addLinks', text: v });
      S.addMsg = r.rejected.length ? 'Paste a Dexscreener pair link' : [r.queued ? `Adding ${r.queued}` : '', r.held ? (r.queued || r.held > 1 ? `${r.held} already in Holding` : HELD_TEXT) : ''].filter(Boolean).join(', ');
      if (!r.rejected.length) input.value = '';
    } catch (e) {
      S.addMsg = errText(e);
    }
    showClear();
    a.refresh();
  }
  showClear();

  // ---- the groups ----
  const groups = GROUP_META.map(([g, name, tone]) => {
    const n = h('span', { class: 'g-count num' });
    const head = h('button', { type: 'button', class: 'g-head', attrs: { 'aria-controls': `g-${g}` }, on: { click: () => toggle(g) } },
      h('span', { class: `dot ${tone}` }), h('span', { class: 'g-name' }, name), n, icon(ICON.chevron, 'chev'));
    const rows = h('div', { class: 'g-rows' });
    const body = h('div', { class: 'g-body', attrs: { id: `g-${g}`, role: 'region', 'aria-label': name } }, rows);
    const el = h('div', { class: 'grp', data: { g } }, head, body);
    return { g, el, head, rows, n };
  });
  const groupBox = h('div', { class: 'groups' }, groups.map((x) => x.el));
  const empty = h('p', { class: 'empty' }, 'Nothing watched yet');

  function setOpen(): void {
    for (const x of groups) {
      const open = S.group === x.g;
      x.el.classList.toggle('open', open);
      setAttr(x.head, 'aria-expanded', open ? 'true' : 'false');
    }
  }
  function toggle(g: Group): void {
    S.group = S.group === g ? null : g;
    rememberGroup(S.group);
    setOpen();
  }

  const root = h('div', { class: 'page watching' }, titleRow('Watching', count), form, msg, groupBox, empty);
  const update = () => {
    const list = S.state ? withLive(S.state, S.live).list : [];
    text(count, `${list.length} of ${MAX_WL}`);
    add.disabled = list.length >= MAX_WL;
    text(msg, S.addMsg);
    msg.hidden = !S.addMsg;
    const m = watchGroups(list, S.settings.displayUnit);
    for (const x of groups) {
      const rows = m[x.g];
      text(x.n, String(rows.length));
      syncList(x.rows, rows, (r) => r.id, makeRow, patchRow);
    }
    setOpen();
    groupBox.hidden = !list.length;
    empty.hidden = !!list.length;
  };
  update();
  return { root, update, fixed: true };
}
