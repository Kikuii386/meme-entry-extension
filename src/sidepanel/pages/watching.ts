// Watching page (side-panel spec §5) — filled in by a later commit.
import { h } from '../../shared/dom';
import type { View } from '../shell';
import { titleRow } from '../ui';

export function watchingView(_a: { refresh(): void }): View {
  return { root: h('div', { class: 'page' }, titleRow('Watching')), update() {} };
}
