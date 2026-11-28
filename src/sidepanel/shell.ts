// The frame of every page (side-panel spec §4): header (wordmark, Telegram on / off, theme button),
// four tabs with counts, the scrolling `main`, and the footer (Last scan · Stop n%). Built once;
// update() only changes text and states.
import { h, setAttr } from '../shared/dom';
import { lastScanText } from '../popup/model';
import { S, TABS, type Tab } from './store';
import { icon, ICON, text } from './ui';

export interface View {
  root: HTMLElement;
  update(): void;
  /** the page lays out its own scrolling (Watching): `main` itself does not scroll */
  fixed?: boolean;
  destroy?(): void;
}

const TAB_LABEL: Record<Tab, string> = { holding: 'Holding', watching: 'Watching', backtest: 'Backtest', settings: 'Settings' };

/** "Holding 12" / "Watching 25" / "Backtest" / "Settings" */
export function tabLabel(t: Tab): string {
  if (t === 'holding') return `${TAB_LABEL[t]} ${S.state?.holdings.length ?? 0}`;
  if (t === 'watching') return `${TAB_LABEL[t]} ${S.state?.list.length ?? 0}`;
  return TAB_LABEL[t];
}

/** Telegram counts as on when it is set up and this computer sends */
export const telegramOn = () => !!S.tg?.ready && !!S.tg.sendFromHere;

export interface Shell {
  root: HTMLElement;
  main: HTMLElement;
  update(): void;
}

export function buildShell(a: { pick(t: Tab): void; flipTheme(): void }): Shell {
  const tgDot = h('span', { class: 'dot' });
  const tgText = h('span');
  const tabs = TABS.map((t) => h('button', { type: 'button', class: 'tab', attrs: { role: 'tab' }, on: { click: () => a.pick(t) } }));
  const main = h('main', { attrs: { id: 'main' } });
  const scan = h('span');
  const stop = h('span');
  const root = h('div', { class: 'app' },
    h('header', { class: 'top' },
      h('div', { class: 'mark' }, 'Dexie Entry'),
      h('div', { class: 'top-r' },
        h('span', { class: 'tg' }, tgDot, tgText),
        h('button', { type: 'button', class: 'icon', attrs: { 'aria-label': 'Switch theme' }, on: { click: () => a.flipTheme() } }, icon(ICON.moon)))),
    h('nav', { class: 'tabs', attrs: { role: 'tablist', 'aria-label': 'Pages' } }, tabs),
    main,
    h('footer', null, scan, stop));
  const update = () => {
    const on = telegramOn();
    tgDot.classList.toggle('on', on);
    text(tgText, on ? 'Telegram on' : 'Telegram off');
    TABS.forEach((t, i) => {
      text(tabs[i], tabLabel(t));
      const sel = S.tab === t;
      tabs[i].classList.toggle('on', sel);
      setAttr(tabs[i], 'aria-selected', sel ? 'true' : 'false');
    });
    text(scan, lastScanText(S.state?.lastScan ?? null));
    text(stop, `Stop ${S.settings.stopPct}%`);
  };
  update();
  return { root, main, update };
}
