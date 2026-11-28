import { readFileSync } from 'node:fs';

describe('manifest', () => {
  const m = JSON.parse(readFileSync('static/manifest.json', 'utf8'));
  it('is MV3 with only the allowed host permissions', () => {
    expect(m.manifest_version).toBe(3);
    expect(m.permissions.sort()).toEqual(['alarms', 'notifications', 'sidePanel', 'storage']);
  });
  it('the toolbar icon opens the side panel, not a popup (side-panel spec §1)', () => {
    expect(m.side_panel).toEqual({ default_path: 'sidepanel.html' });
    expect(m.action.default_popup).toBeUndefined();
    expect(m.action.default_icon).toBeTruthy();
    expect(m.host_permissions.sort()).toEqual([
      'https://api.dexscreener.com/*',
      'https://api.geckoterminal.com/*',
      'https://api.telegram.org/*', // v0.3 spec §7 (agreed with the owner)
      'https://dexscreener.com/*',
    ]);
  });
});

describe('release hygiene', () => {
  const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
  const lock = JSON.parse(readFileSync('package-lock.json', 'utf8'));
  const man = JSON.parse(readFileSync('static/manifest.json', 'utf8'));

  it('one version everywhere (package.json, lockfile, manifest)', () => {
    expect(man.version).toBe(pkg.version);
    expect(lock.version).toBe(pkg.version);
    expect(lock.packages[''].version).toBe(pkg.version);
  });
  it('no runtime dependencies; dev dependencies pinned to exact versions', () => {
    expect(pkg.dependencies ?? {}).toEqual({});
    for (const [name, v] of Object.entries(pkg.devDependencies as Record<string, string>)) {
      expect(`${name}@${v}`).toMatch(/@\d+\.\d+\.\d+$/);
    }
  });
  it('the CHANGELOG has an entry for the current version', () => {
    expect(readFileSync('CHANGELOG.md', 'utf8')).toContain(`## [${pkg.version}]`);
  });
  it('no remote code: CSP allows only bundled scripts', () => {
    expect(man.content_security_policy.extension_pages).toMatch(/^script-src 'self'; object-src 'self'$/);
  });
});
