// Holding page (side-panel spec §5) — filled in by the next commit.
import { h } from '../../shared/dom';
import type { View } from '../shell';
import { titleRow } from '../ui';

export function holdingView(): View {
  return { root: h('div', { class: 'page' }, titleRow('My trades')), update() {} };
}
