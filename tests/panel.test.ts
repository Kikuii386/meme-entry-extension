// @vitest-environment happy-dom
import type { FullResult } from '../src/background/analyze';
import { Panel } from '../src/content/panel';
import { h } from '../src/shared/dom';
import { pickPool } from '../src/core/pool';
import { fixture } from './helpers';

const noop = { onRefresh() {}, onTf() {}, onToggle() {}, onWatch() {}, onBacktest() {} };

function evilResult(): FullResult {
  const ctx = pickPool(fixture('dex-tokens-pumpswap.json').pairs)!;
  ctx.pair.baseToken.name = '<img src=x onerror="window.pwned=1">';
  ctx.pair.baseToken.symbol = '<b>EVIL</b>';
  ctx.pair.url = 'javascript:alert(1)';
  return {
    ctx, ageH: 48,
    safety: [{ label: '<script>x</script>', status: 'pass', detail: '<i>d</i>' }],
    tfKey: '5m', tfAuto: true, chart: null, mflags: [],
    verdict: { cls: 'wait', title: '⏳ <u>t</u>', sub: '<a href=x>s</a>' },
  };
}

describe('Panel', () => {
  it('renders API strings as text, never as markup', () => {
    const p = new Panel(noop);
    const r = evilResult();
    p.set({ visible: true, safety: r, full: r });
    const host = document.querySelector('meme-entry-panel')!;
    expect(host).not.toBeNull();
    // closed shadow root: inspect through the panel's private element instead
    const el = (p as unknown as { el: HTMLElement }).el;
    expect(el.querySelector('img[onerror]')).toBeNull();
    expect(el.querySelector('script')).toBeNull();
    expect(el.querySelector('b')?.textContent).toBe('<b>EVIL</b>');
    expect(el.textContent).toContain('<img src=x onerror="window.pwned=1">');
    // javascript: URL from the API is dropped
    expect([...el.querySelectorAll('a')].some((a) => (a.getAttribute('href') || '').startsWith('javascript'))).toBe(false);
  });

  it('hides when not visible', () => {
    const p = new Panel(noop);
    p.set({ visible: true });
    const host = (p as unknown as { host: HTMLElement }).host;
    expect(host.isConnected).toBe(true);
    p.set({ visible: false });
    expect(host.isConnected).toBe(false);
  });
});

describe('h()', () => {
  it('drops non-http hrefs and sets safe link attributes', () => {
    expect(h('a', { href: 'javascript:alert(1)' }).hasAttribute('href')).toBe(false);
    const a = h('a', { href: 'https://rugcheck.xyz/x' });
    expect(a.getAttribute('rel')).toBe('noopener noreferrer');
  });
});
