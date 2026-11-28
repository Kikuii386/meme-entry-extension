// @vitest-environment happy-dom
// Side panel (side-panel spec): theme, tokens, fonts.
import { readFileSync } from 'node:fs';
import { DEFAULT_SETTINGS, normalizeSettings } from '../src/core/settings';
import type { UserTrade } from '../src/shared/trades';
import { chainShortName, holdingCards } from '../src/sidepanel/model';
import { applyTheme, bootTheme, flipTheme, followSystem, resolveTheme, THEME_LS_KEY } from '../src/sidepanel/theme';

const css = readFileSync('static/sidepanel.css', 'utf8');

describe('theme (spec §3)', () => {
  it('setting: system by default, light / dark kept, anything else → system', () => {
    expect(DEFAULT_SETTINGS.theme).toBe('system');
    expect(normalizeSettings({ theme: 'dark' }).theme).toBe('dark');
    expect(normalizeSettings({ theme: 'light' }).theme).toBe('light');
    expect(normalizeSettings({ theme: 'blue' }).theme).toBe('system');
    expect(normalizeSettings(undefined).theme).toBe('system');
  });
  it('resolution: system follows the OS, light / dark are fixed', () => {
    expect(resolveTheme('system', true)).toBe('dark');
    expect(resolveTheme('system', false)).toBe('light');
    expect(resolveTheme('light', true)).toBe('light');
    expect(resolveTheme('dark', false)).toBe('dark');
  });
  it('the header button sets the opposite of what is showing', () => {
    expect(flipTheme('dark')).toBe('light');
    expect(flipTheme('light')).toBe('dark');
  });
  it('no flash: the remembered theme is set before rendering; applyTheme remembers it', () => {
    const root = document.createElement('html');
    localStorage.setItem(THEME_LS_KEY, 'dark');
    expect(bootTheme(root)).toBe('dark');
    expect(root.dataset.theme).toBe('dark');
    applyTheme('light', root);
    expect(root.dataset.theme).toBe('light');
    expect(localStorage.getItem(THEME_LS_KEY)).toBe('light');
  });
  it('matchMedia change re-resolves only while the setting is system', () => {
    let listener: ((e: MediaQueryListEvent) => void) | null = null;
    const orig = globalThis.matchMedia;
    globalThis.matchMedia = (() => ({ matches: false, addEventListener: (_: string, f: typeof listener) => (listener = f), removeEventListener: () => (listener = null) })) as unknown as typeof matchMedia;
    try {
      let pref: 'system' | 'light' | 'dark' = 'system';
      const seen: string[] = [];
      const stop = followSystem(() => pref, (t) => seen.push(t));
      listener!({ matches: true } as MediaQueryListEvent);
      pref = 'light';
      listener!({ matches: false } as MediaQueryListEvent);
      expect(seen).toEqual(['dark']);
      stop();
      expect(listener).toBeNull();
    } finally {
      globalThis.matchMedia = orig;
    }
  });
});

describe('Terra tokens and fonts (spec §2)', () => {
  const block = (sel: string) => css.slice(css.indexOf(sel), css.indexOf('}', css.indexOf(sel)));
  it('every token has a light and a dark value', () => {
    const want: Record<string, [string, string]> = {
      s100: ['#f5f0e8', '#1c1915'], s200: ['#ebe3d6', '#26221d'], hover: ['#f0e9df', '#221e1a'], line: ['#d6cbb9', '#3d362e'],
      ink: ['#2a241e', '#f1ebe1'], muted: ['#6b5f52', '#b3a796'], clay: ['#9c4f30', '#d4815a'], 'clay-soft': ['#ead5c6', '#553a2b'],
      moss: ['#5f6b4a', '#9aa67c'], ochre: ['#c8963e', '#d9a957'],
    };
    const light = block(':root[data-theme="light"]'), dark = block(':root[data-theme="dark"]');
    for (const [k, [l, d]] of Object.entries(want)) {
      expect(light).toContain(`--${k}: ${l};`);
      expect(dark).toContain(`--${k}: ${d};`);
    }
  });
  it('fonts are bundled files with swap, never Google', () => {
    for (const f of ['fraunces-latin-400', 'fraunces-latin-500', 'dm-sans-latin-400', 'dm-sans-latin-600']) expect(css).toContain(`url(fonts/${f}-normal.woff2)`);
    expect(css.match(/font-display: swap/g)?.length).toBe(4);
    expect(css).not.toMatch(/googleapis|gstatic|@import/);
  });
  it('reduced motion turns every duration to 0', () => {
    expect(css).toMatch(/prefers-reduced-motion: reduce[\s\S]*transition-duration: 0ms !important/);
  });
});

describe('Holding (spec §5)', () => {
  const trade = (o: Partial<UserTrade> = {}): UserTrade => ({ id: 'u1', chain: 'solana', pair: 'P1', symbol: 'FLOAT/SOL', entry: 0.001, entryT: 1, sold: [], undo: null, ...o });
  it('chain short names: ETH, ARB, AVAX, POL, Robin; others as is', () => {
    expect(['ethereum', 'arbitrum', 'avalanche', 'polygon', 'robinhood', 'solana', 'base', 'bsc'].map(chainShortName))
      .toEqual(['ETH', 'ARB', 'AVAX', 'POL', 'Robin', 'Solana', 'Base', 'BSC']);
  });
  it('a card: pair, due rule label, P/L if closed now, entry / stop in the chosen unit, sold n/9; n up / n down by sign', () => {
    const m = holdingCards([
      { trade: trade({ supply: 1e9, sold: [{ t: 2, px: 0.002 }] }), state: { pending: 'sell1', price: 0.0015, at: 3 } },
      { trade: trade({ id: 'u2', chain: 'ethereum', symbol: 'PEPE/WETH' }), state: { pending: 'stop', price: 0.0004, at: 3 } },
      { trade: trade({ id: 'u3', symbol: 'NEW/SOL' }), state: null },
    ], 'mcap', 0.5);
    expect(m.up).toBe(1);
    expect(m.down).toBe(1);
    const [a, b, c] = m.cards;
    expect(a).toMatchObject({ pair: 'FLOAT/SOL', chain: 'Solana', action: { text: 'Sell 10%', tone: 'moss' }, entry: '$1M', stop: '$500K', sold: 1, url: 'https://dexscreener.com/solana/P1' });
    expect(a.pl.tone).toBe('moss');
    expect(a.pl.text).toMatch(/^\+\d+\.\d%$/);
    expect(b).toMatchObject({ chain: 'ETH', action: { text: 'Stop Hit', tone: 'clay' }, entry: '0.00100', stop: '0.000500' });
    expect(b.pl.text).toMatch(/^−\d+\.\d%$/);
    expect(c).toMatchObject({ action: null, pl: { text: '–', tone: 'muted' }, sign: 0 });
    expect(holdingCards([{ trade: trade(), state: { pending: 'sellAll', price: 0.001, at: 1 } }], 'price', 0.5).cards[0].action).toEqual({ text: 'Sell All', tone: 'clay' });
  });
});
