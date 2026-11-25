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
    tfKey: '5m', tfAuto: true, chart: null, mflags: [], missing: [], asOf: {},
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

describe('content script: one panel, URL only', () => {
  it('a second copy of the script does not start while the first is alive', async () => {
    const { claimInstance } = await import('../src/content/guard');
    const win: Record<string, unknown> = {};
    let firstAlive = true;
    expect(claimInstance(win, () => firstAlive)).toBe(true);
    expect(claimInstance(win, () => true)).toBe(false);
    firstAlive = false; // extension reloaded → the old copy's context is gone
    expect(claimInstance(win, () => true)).toBe(true);
  });

  it('mounting removes panels left by another instance; never two hosts', async () => {
    const { PANEL_TAG } = await import('../src/content/panel');
    document.documentElement.appendChild(document.createElement(PANEL_TAG)); // stale host
    const p = new Panel(noop);
    p.set({ visible: true });
    expect(document.querySelectorAll(PANEL_TAG)).toHaveLength(1);
    new Panel(noop).set({ visible: true });
    expect(document.querySelectorAll(PANEL_TAG)).toHaveLength(1);
    p.destroy();
  });

  it('shows what data is missing and how old each source is', async () => {
    const { asOfText } = await import('../src/content/panel');
    const r = evilResult();
    r.missing = ['RugCheck: ดึงข้อมูลไม่ได้', 'แท่งเทียน (GeckoTerminal): HTTP 503'];
    r.asOf = { pair: Date.now() - 12_000, candles: Date.now() - 125_000 };
    const p = new Panel(noop);
    p.set({ visible: true, safety: r, full: r });
    const el = (p as unknown as { el: HTMLElement }).el;
    expect(el.textContent).toContain('❔ ข้อมูลที่ขาด (2) — จึงไม่ให้ ✅');
    expect(el.textContent).toContain('แท่งเทียน (GeckoTerminal): HTTP 503');
    expect(asOfText(r.asOf, r.asOf.pair! + 12_000)).toBe('อายุข้อมูล: Dexscreener 12 วิ · กราฟ 2 นาที');
    p.destroy();
  });

  it('the content script reads no DOM of Dexscreener (only location / its own panel)', async () => {
    const { readFileSync } = await import('node:fs');
    const src = ['src/content/index.ts', 'src/content/guard.ts'].map((f) => readFileSync(f, 'utf8')).join('\n');
    // allowed: querySelectorAll(PANEL_TAG) to remove our own stale panels
    const queries = src.match(/document\.(querySelector\w*|getElement\w*)\([^)]*\)/g) ?? [];
    expect(queries.every((q) => q.includes('PANEL_TAG'))).toBe(true);
    expect(src).not.toMatch(/MutationObserver|innerHTML|document\.body\b/);
  });
});
