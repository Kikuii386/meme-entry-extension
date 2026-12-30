// @vitest-environment happy-dom
// v0.8.9 B (owner, 30 Dec): files overwritten and the browser restarted without Reload → the old background kept running.
// The build names the background file per version, every answer carries its build, and a page that differs says so.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { installChromeMock } from './chromeMock';

const version = (JSON.parse(readFileSync('package.json', 'utf8')) as { version: string }).version;
const OLD = 'Old version still running. Press Reload at edge://extensions';

describe('the build', () => {
  it('dist holds one background file, named by its version, and the manifest points at it', () => {
    const out = mkdtempSync(join(tmpdir(), 'me-build-'));
    try {
      execFileSync('node', ['scripts/build.mjs'], { env: { ...process.env, OUTDIR: out }, stdio: 'pipe' });
      expect(readdirSync(out).filter((f) => f.startsWith('background'))).toEqual([`background-${version}.js`]);
      expect(JSON.parse(readFileSync(join(out, 'manifest.json'), 'utf8')).background.service_worker).toBe(`background-${version}.js`);
      for (const f of [`background-${version}.js`, 'content.js', 'sidepanel.js']) expect(readFileSync(join(out, f), 'utf8')).toContain(`"${version}"`);
    } finally {
      rmSync(out, { recursive: true, force: true });
    }
  });
});

describe('a page and a background of different builds', () => {
  beforeEach(() => {
    vi.resetModules();
    (globalThis as unknown as { __BUILD__?: string }).__BUILD__ = '0.8.9';
    installChromeMock();
  });
  afterEach(() => { delete (globalThis as unknown as { __BUILD__?: string }).__BUILD__; });
  const answer = (v: unknown) => { (chrome.runtime as unknown as { sendMessage: unknown }).sendMessage = async () => { if (v instanceof Error) throw v; return v; }; };

  it.each([
    ['the same build', { ok: true, data: null, build: '0.8.9' }, false],
    ['an older build', { ok: true, data: null, build: '0.8.8' }, true],
    ['one from before 0.8.9, which names none', { ok: true, data: null }, true],
    ['an error answer of an old background', { ok: false, error: 'unknown message' }, true],
    ['no answer at all', undefined, true],
    ['the worker cannot start', new Error('Could not establish connection'), true],
  ])('%s → old: %s', async (_n, res, old) => {
    const { send } = await import('../src/shared/messages');
    const { isOld } = await import('../src/shared/build');
    answer(res);
    await send({ type: 'pop:state' }).catch(() => undefined);
    expect(isOld()).toBe(old);
  });

  it('the side panel shows the line in red, and it goes away once the builds match', async () => {
    const { send } = await import('../src/shared/messages');
    const { buildShell } = await import('../src/sidepanel/shell');
    const shell = buildShell({ pick: () => undefined, flipTheme: () => undefined });
    const lines = () => [...shell.root.querySelectorAll<HTMLElement>('.notice')].filter((p) => !p.hidden).map((p) => p.textContent);
    answer({ ok: true, data: null, build: '0.8.8' });
    await send({ type: 'pop:state' });
    shell.update();
    expect(lines()).toContain(OLD);
    answer({ ok: true, data: null, build: '0.8.9' });
    await send({ type: 'pop:state' });
    shell.update();
    expect(lines()).not.toContain(OLD);
  });

  it('the card shows the line', async () => {
    const { send } = await import('../src/shared/messages');
    const { Overlay } = await import('../src/content/overlay');
    const { errorModel } = await import('../src/content/model');
    const o = new Overlay({ onAction: () => undefined, onToggle: () => undefined });
    answer(undefined);
    await send({ type: 'pop:state' }).catch(() => undefined);
    o.set({ model: errorModel(), fallback: true, anchor: null });
    expect(o.element.textContent).toContain(OLD);
  });

  it('Diagnostics names both builds; the shared result carries the scanner’s, and a viewer warns when it is older', async () => {
    const { diagText } = await import('../src/shared/diag');
    const { decodeShare, encodeShare, olderThan } = await import('../src/shared/share');
    const d = { version: '0.8.9', build: '0.8.8', schemaVersion: 3, userAgent: '', settings: {}, watchlist: { count: 0, byChain: {}, unsafe: 0 }, meta: {}, queues: {}, cacheEntries: 0, errors: [] };
    expect(diagText(d, 0)).toContain('build: panel 0.8.9 · background 0.8.8');
    expect(decodeShare(encodeShare('a', 1, {}, []))!.meta.build).toBe('0.8.9');
    expect(olderThan(undefined, '0.8.9')).toBe(true);
    expect(olderThan('0.8.8', '0.8.9')).toBe(true);
    expect(olderThan('0.10.0', '0.9.1')).toBe(false);
    expect(olderThan('0.8.9', '0.8.9')).toBe(false);
    const { scanNotice } = await import('../src/sidepanel/model');
    expect(scanNotice({ role: 'viewer', none: false, clash: false, oldScanner: '0.8.8' })).toBe('The scanner runs an older version (0.8.8). Update that computer');
  });
});
