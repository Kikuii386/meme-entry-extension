// Holding page (side-panel spec §5, Main.dc.html): "My trades", n up / n down, one compact card per
// held trade. A card is a link to the pair — no buttons; the due rule is a label.
import { EXIT } from '../../core/exits';
import { h } from '../../shared/dom';
import { holdingCards, withLive, type HoldCard } from '../model';
import type { View } from '../shell';
import { S } from '../store';
import { syncList, text, titleRow } from '../ui';

function cardBody(c: HoldCard): HTMLElement[] {
  const out = [
    h('div', { class: 'l1' },
      h('span', { class: 'pair' }, c.pair),
      c.action ? h('span', { class: `act ${c.action.tone}` }, h('span', { class: `dot ${c.action.tone}` }), c.action.text) : null,
      h('span', { class: `pl num ${c.pl.tone ?? ''}` }, c.pl.text)),
    h('div', { class: 'l2' },
      h('span', { class: 'facts num' }, h('span', { class: 'chain' }, c.chain), h('span', null, `Entry ${c.entry}`), h('span', null, `Stop ${c.stop}`),
        c.capital ? h('span', null, c.capital) : null),
      h('span', { class: `bar9${c.of > EXIT.maxSells ? ' of10' : ''}`, attrs: { 'aria-hidden': 'true' } }, Array.from({ length: c.of }, (_, i) => h('span', { class: i < c.sold ? 'on' : '' }))),
      h('span', { class: 'sold num' }, `${c.sold}/${c.of}`)),
  ];
  // the forming bar is past the stop / floor / RSI 80 (v0.4.6): "Stop reached, closes 18:30" in ochre
  // the scanner went quiet: whatever the card says is from then (v0.8.3)
  if (c.old) out.push(h('div', { class: 'l3 clay' }, c.old));
  else if (c.warn) out.push(h('div', { class: 'l3 ochre' }, c.warn));
  return out;
}

const cardClass = (c: HoldCard) => `card${c.action ? ` due ${c.action.tone}` : ''}`;

export function holdingView(): View {
  const up = h('b', { class: 'moss' });
  const down = h('b', { class: 'clay' });
  const list = h('div', { class: 'cards' });
  const empty = h('p', { class: 'empty' }, 'No trades held');
  const root = h('div', { class: 'page' }, titleRow('My trades', h('span', { class: 'right num' }, up, down)), list, empty);
  const update = () => {
    const m = holdingCards(S.state ? withLive(S.state, S.live).holdings : [], S.settings.displayUnit, S.settings.stopPct / 100, S.settings.costPerLegPct / 100, Date.now(), S.state?.lastScan ?? null);
    text(up, `${m.up} up`);
    text(down, `${m.down} down`);
    syncList(list, m.cards, (c) => c.key,
      (c) => h('a', { class: cardClass(c), href: c.url }, cardBody(c)),
      (el, c) => {
        el.className = cardClass(c);
        el.replaceChildren(...cardBody(c));
      });
    list.hidden = !m.cards.length;
    empty.hidden = !!m.cards.length;
  };
  update();
  return { root, update };
}
