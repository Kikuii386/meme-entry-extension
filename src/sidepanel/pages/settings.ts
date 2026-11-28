// Settings page and its Diagnostics / About sub-pages (side-panel spec §5) — filled in by a later commit.
import { h } from '../../shared/dom';
import type { View } from '../shell';
import type { SubPage } from '../store';
import { titleRow } from '../ui';

export function settingsView(_a: { open(p: SubPage): void; refresh(): void }): View {
  return { root: h('div', { class: 'page' }, titleRow('Settings')), update() {} };
}

export function subPageView(p: NonNullable<SubPage>, a: { back(): void; refresh(): void }): View {
  return { root: h('div', { class: 'page' }, h('button', { type: 'button', on: { click: () => a.back() } }, 'Back'), titleRow(p === 'diag' ? 'Diagnostics' : 'About')), update() {} };
}
