import { readFileSync } from 'node:fs';

describe('manifest', () => {
  const m = JSON.parse(readFileSync('static/manifest.json', 'utf8'));
  it('is MV3 with only the allowed host permissions', () => {
    expect(m.manifest_version).toBe(3);
    expect(m.permissions.sort()).toEqual(['alarms', 'notifications', 'storage']);
    expect(m.host_permissions.sort()).toEqual([
      'https://api.dexscreener.com/*',
      'https://api.geckoterminal.com/*',
      'https://api.honeypot.is/*',
      'https://api.rugcheck.xyz/*',
      'https://dexscreener.com/*',
    ]);
  });
});
