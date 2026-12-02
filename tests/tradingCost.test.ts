// @vitest-environment happy-dom
// v0.5.0 (owner, 2 Dec): the trading cost per buy or sell is a setting (0–10%, step 0.1, default 0.5). Installs that
// still hold the old default 1.5 get 0.5 once; any other stored value stays.
import { COST_PCT, DEFAULT_SETTINGS, normalizeSettings } from '../src/core/settings';
import { parseCostPct, settingsView } from '../src/sidepanel/pages/settings';
import { S } from '../src/sidepanel/store';
import { installChromeMock } from './chromeMock';

describe('setting: trading cost per buy or sell', () => {
  it('default 0.5%, 0–10%, step 0.1', () => {
    expect(COST_PCT).toEqual({ def: 0.5, min: 0, max: 10, step: 0.1 });
    expect(DEFAULT_SETTINGS.costPerLegPct).toBe(0.5);
    expect(normalizeSettings(undefined).costPerLegPct).toBe(0.5);
    expect(normalizeSettings({ costPerLegPct: 0.75 }).costPerLegPct).toBe(0.8); // step 0.1
    expect(normalizeSettings({ costPerLegPct: 12 }).costPerLegPct).toBe(10);
    expect(normalizeSettings({ costPerLegPct: -1 }).costPerLegPct).toBe(0);
    expect(normalizeSettings({ costPerLegPct: 'x' }).costPerLegPct).toBe(0.5);
    expect(normalizeSettings({ costPerLegPct: 1.5 }).costPerLegPct).toBe(1.5); // a chosen 1.5 is kept
  });
  it('the input accepts "0.7%", "0.7", " 2 % "; clamps; anything else is not a number', () => {
    expect(parseCostPct('0.7%')).toBe(0.7);
    expect(parseCostPct(' 2 % ')).toBe(2);
    expect(parseCostPct('0.25')).toBe(0.3);
    expect(parseCostPct('15')).toBe(10);
    expect(parseCostPct('abc')).toBeNaN();
    expect(parseCostPct('')).toBeNaN();
  });
});

describe('the old default 1.5 becomes 0.5 once', () => {
  beforeEach(() => vi.resetModules());
  it('1.5 → 0.5 and the flag is set; a second run does nothing', async () => {
    const env = installChromeMock();
    env.sync.settings = { ...DEFAULT_SETTINGS, costPerLegPct: 1.5, stopPct: 40 };
    const { migrateCostDefault } = await import('../src/background/storage');
    expect(await migrateCostDefault()).toBe(true);
    expect(env.sync.settings).toMatchObject({ costPerLegPct: 0.5, stopPct: 40 });
    expect(env.sync.costDefault05).toBe(true);
    // the owner later chooses 1.5 on purpose (or another computer updates later): it stays
    env.sync.settings = { ...(env.sync.settings as object), costPerLegPct: 1.5 };
    expect(await migrateCostDefault()).toBe(false);
    expect((env.sync.settings as { costPerLegPct: number }).costPerLegPct).toBe(1.5);
  });
  it('any other stored value stays; no settings yet → nothing to change', async () => {
    const env = installChromeMock();
    env.sync.settings = { ...DEFAULT_SETTINGS, costPerLegPct: 0.8 };
    const { migrateCostDefault } = await import('../src/background/storage');
    expect(await migrateCostDefault()).toBe(false);
    expect((env.sync.settings as { costPerLegPct: number }).costPerLegPct).toBe(0.8);
    expect(env.sync.costDefault05).toBe(true);
    const fresh = installChromeMock();
    expect(await migrateCostDefault()).toBe(false);
    expect(fresh.sync.settings).toBeUndefined();
  });
});

describe('Settings → Trading: "Trading cost per buy or sell"', () => {
  it('shows the stored value and saves a new one (sync)', async () => {
    const env = installChromeMock();
    S.settings = normalizeSettings({ costPerLegPct: 0.5 });
    const v = settingsView({ open() {}, refresh() {}, setTheme() {} });
    const label = [...v.root.querySelectorAll('label, .f-label')].find((l) => l.textContent === 'Trading cost per buy or sell');
    expect(label).toBeTruthy();
    const input = v.root.querySelector<HTMLInputElement>('#cost')!;
    expect(input.value).toBe('0.5%');
    expect(label!.closest('section')?.querySelector('h2')?.textContent).toBe('Trading');
    input.value = '0.8';
    input.dispatchEvent(new Event('change'));
    await Promise.resolve();
    expect(input.value).toBe('0.8%');
    expect((env.sync.settings as { costPerLegPct: number }).costPerLegPct).toBe(0.8);
  });
});
