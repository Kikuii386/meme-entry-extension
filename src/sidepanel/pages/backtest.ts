// Backtest page (side-panel spec §5, Backtest.dc.html). Follows the active tab: the pair card names the
// Dexscreener pair in front, or says "Open a pair on Dexscreener". The last result (lastBacktest, one
// result) shows when its pair is the pair in front (owner, 28 Nov). While a run is going the results
// fade; the exit bars grow once per new result.
import { h, setAttr } from '../../shared/dom';
import { send } from '../../shared/messages';
import type { SavedBacktest } from '../../shared/backtestView';
import {
  backtestRows, candleSource, chainFull, clock, costNote, exitBreakdown, fewTradesNote, runLabel, runStopPct, SET_15M_NOTE, thinNote,
} from '../model';
import type { View } from '../shell';
import { errText, S, samePairRef } from '../store';
import { text, titleRow } from '../ui';

/** the run whose bars already grew — coming back to the page shows them full, without growing again */
let grownAt: number | null = null;

const shortAddr = (a: string) => (a.length > 12 ? `${a.slice(0, 4)}…${a.slice(-4)}` : a);

/** the result sections of one saved run (built once per run) */
function resultBody(b: SavedBacktest, stopPct: number): HTMLElement[] {
  const r = b.report;
  const warn = fewTradesNote(r);
  const thin = thinNote(r);
  const rows = backtestRows(r);
  const ends = exitBreakdown(r, runStopPct(r, stopPct));
  return [
    h('section', { class: 'res' },
      h('h2', { class: 'sub-h' }, h('span', null, 'Result'), h('span', { class: 'ran num' })),
      warn ? h('div', { class: 'warn' }, h('span', { class: 'dot ochre' }), h('span', null, warn)) : null,
      thin ? h('div', { class: 'warn thin' }, h('span', { class: 'dot ochre' }), h('span', null, thin)) : null,
      h('div', { class: 'rows' }, rows.map((x) => h('div', { class: 'kv' }, h('span', { class: 'k' }, x.label), h('span', { class: `v num ${x.tone ?? ''}` }, x.value))))),
    h('section', { class: 'res' },
      h('h2', { class: 'sub-h' }, 'How trades ended'),
      h('div', { class: 'ends' }, ends.map((e) => h('div', { class: 'end' },
        h('div', { class: 'end-l num' }, h('span', null, e.label), h('span', { class: 'muted' }, `${e.pct}%`)),
        h('div', { class: 'track' }, h('div', { class: `fill-bar ${e.tone ?? ''}`, style: `width: ${e.pct}%` })))))),
    h('p', { class: 'note res-note' }, costNote(r)),
  ];
}

export function backtestView(a: { refresh(): void }): View {
  const label = h('span', { class: 'label' }, 'Open tab');
  const name = h('span', { class: 'pc-name' });
  const meta = h('span', { class: 'pc-meta num' });
  const info = h('div', { class: 'pc-info' }, label, name, meta);
  const none = h('p', { class: 'pc-none' }, 'Open a pair on Dexscreener');
  const run = h('button', { type: 'button', class: 'fill', on: { click: () => void start() } });
  const err = h('p', { class: 'note clay', attrs: { 'aria-live': 'polite' } });
  const tip = h('p', { class: 'note bt-tip' });
  const card = h('section', { class: 'pair-card' }, info, none, run, tip, err);
  const results = h('div', { class: 'results' });
  let shownAt: number | null = null;

  async function start(): Promise<void> {
    const ref = S.pair;
    if (!ref || S.btRunning) return;
    S.btRunning = true;
    S.btProgress = null;
    S.btError = '';
    a.refresh();
    try {
      S.backtest = await send({ type: 'backtest:run', ref });
    } catch (e) {
      S.btError = errText(e);
    }
    S.btRunning = false;
    S.btProgress = null;
    a.refresh();
  }

  const root = h('div', { class: 'page' }, titleRow('Backtest', h('span', { class: 'right' }, 'Drop 15m, RSI 80 exits')), card, results);
  const update = () => {
    const ref = S.pair;
    const saved = ref && samePairRef(ref, S.backtest) ? S.backtest : null;
    info.hidden = run.hidden = !ref;
    none.hidden = !!ref;
    if (ref) {
      text(name, S.pairName ?? saved?.symbol ?? shortAddr(ref.pair));
      text(meta, saved ? `${chainFull(ref.chain)}  ${candleSource(saved)}` : chainFull(ref.chain));
    }
    text(run, S.btRunning ? runLabel(S.btProgress) : 'Backtest this pair');
    // chart not on 15m: the run used GeckoTerminal — say how to make it faster (muted)
    const miss = S.btRunning ? S.btProgress?.miss : saved?.chartMiss;
    text(tip, ref && miss === 'interval' ? SET_15M_NOTE : '');
    tip.hidden = !tip.textContent;
    setAttr(run, 'aria-busy', S.btRunning ? 'true' : 'false');
    text(err, S.btError);
    err.hidden = !S.btError;

    if (!saved) {
      results.replaceChildren();
      shownAt = null;
    } else if (saved.at !== shownAt) {
      shownAt = saved.at;
      results.replaceChildren(...resultBody(saved, S.settings.stopPct));
      // the bars grow from the left once per new result (§6)
      if (grownAt === saved.at) results.classList.add('grown');
      else {
        results.classList.remove('grown');
        grownAt = saved.at;
        requestAnimationFrame(() => requestAnimationFrame(() => results.classList.add('grown')));
      }
    }
    results.classList.toggle('busy', S.btRunning);
    const ran = results.querySelector('.ran');
    if (ran && saved) text(ran, S.btRunning ? 'Running' : `Ran ${clock(saved.at)}`);
  };
  update();
  return { root, update };
}
