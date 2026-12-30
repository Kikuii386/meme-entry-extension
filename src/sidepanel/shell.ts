// The frame of every page (side-panel spec §4): header (wordmark, Telegram on / off, theme button),
// four tabs with counts, the scrolling `main`, and the footer (Last scan · Scan now · Stop n%). Built once;
// update() only changes text and states.
import { h, setAttr } from '../shared/dom';
import { isOld, OLD_TEXT } from '../shared/build';
import { send } from '../shared/messages';
import { canPutBack, lastScanText, scanIsOld, scanNotice, unsentNotice, WIPED_TEXT } from './model';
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

/** Scan now stays off this long after a press (GeckoTerminal limits, v0.7.5) */
export const SCAN_NOW_PAUSE_MS = 30_000;

export interface Shell {
  root: HTMLElement;
  main: HTMLElement;
  update(): void;
}

export function buildShell(a: { pick(t: Tab): void; flipTheme(): void; scanNow?(): void }): Shell {
  const tgDot = h('span', { class: 'dot' });
  const tgText = h('span');
  const tabs = TABS.map((t) => h('button', { type: 'button', class: 'tab', attrs: { role: 'tab' }, on: { click: () => a.pick(t) } }));
  const main = h('main', { attrs: { id: 'main' } });
  const scan = h('span', { class: 'last' });
  const notice = h('p', { class: 'notice', attrs: { role: 'status' } });
  const unsent = h('p', { class: 'notice', attrs: { role: 'alert' } });
  const stale = h('p', { class: 'notice', attrs: { role: 'alert' } });
  const wiped = h('p', { class: 'notice', attrs: { role: 'alert' } });
  const wipedText = h('span');
  const putBack = h('button', { type: 'button', class: 'put-back', on: { click: () => void send({ type: 'wipe:putBack' }).catch(() => undefined) } }, 'Put back');
  wiped.append(wipedText, putBack);
  let pausedUntil = 0;
  const scanNow = h('button', {
    type: 'button',
    class: 'scan-now',
    on: {
      click: () => {
        if (Date.now() < pausedUntil) return;
        pausedUntil = Date.now() + SCAN_NOW_PAUSE_MS;
        update();
        setTimeout(() => update(), SCAN_NOW_PAUSE_MS);
        void send({ type: 'wl:scanNow' }).catch(() => undefined);
        a.scanNow?.(); // a viewer: the live prices instead of a scan (v0.8.9)
      },
    },
  }, 'Scan now');
  const stop = h('span');
  const root = h('div', { class: 'app' },
    h('header', { class: 'top' },
      h('div', { class: 'mark' }, 'Dexie Entry'),
      h('div', { class: 'top-r' },
        h('span', { class: 'tg' }, tgDot, tgText),
        h('button', { type: 'button', class: 'icon', attrs: { 'aria-label': 'Switch theme' }, on: { click: () => a.flipTheme() } }, icon(ICON.moon)))),
    h('nav', { class: 'tabs', attrs: { role: 'tablist', 'aria-label': 'Pages' } }, tabs),
    notice,
    unsent,
    stale,
    wiped,
    main,
    h('footer', null, h('span', { class: 'scan' }, scan, scanNow), stop));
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
    text(scan, S.state?.scanning ? 'Scanning…' : lastScanText(S.state?.lastScan ?? null));
    scan.classList.toggle('clay', !S.state?.scanning && scanIsOld(S.state?.lastScan));
    for (const [el, line] of [[stale, isOld() ? OLD_TEXT : ''], [unsent, unsentNotice(S.state?.unsent)], [notice, scanNotice(S.state?.share)]] as const) {
      text(el, line);
      el.hidden = !line;
    }
    text(wipedText, S.state?.wiped ? WIPED_TEXT : '');
    wiped.hidden = !S.state?.wiped;
    putBack.hidden = !canPutBack(S.state);
    scanNow.disabled = Date.now() < pausedUntil;
    text(stop, `Stop ${S.settings.stopPct}%`);
  };
  update();
  return { root, main, update };
}
