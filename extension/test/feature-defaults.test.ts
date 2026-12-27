import { describe, it, expect, vi } from 'vitest';

vi.mock('../lib/feature-manifests.json', () => ({
  default: [
    { id: 'fixture-ships-off', name: 'x', contexts: [], enabledByDefault: false },
    { id: 'fixture-ships-on', name: 'y', contexts: [], enabledByDefault: true },
    { id: 'fixture-omitted', name: 'z', contexts: [] },
  ],
}));

describe('feature-defaults — the JSON seed carries each manifest value, not a constant', () => {
  it('honours enabledByDefault: false from the JSON seed', async () => {
    const { isEnabledByDefault } = await import('../lib/feature-defaults.js');
    expect(isEnabledByDefault('fixture-ships-off')).toBe(false);
  });

  it('honours enabledByDefault: true, and treats an omitted flag as true', async () => {
    const { isEnabledByDefault } = await import('../lib/feature-defaults.js');
    expect(isEnabledByDefault('fixture-ships-on')).toBe(true);
    expect(isEnabledByDefault('fixture-omitted')).toBe(true);
  });

  it('an id absent from the seed falls back to enabled', async () => {
    const { isEnabledByDefault } = await import('../lib/feature-defaults.js');
    expect(isEnabledByDefault('fixture-not-in-the-seed')).toBe(true);
  });

  it('a seeded enabledByDefault:false resolves to disabled through isFeatureEnabled', async () => {
    const { isFeatureEnabled, SettingsSchema } = await import('../lib/settings.js');
    const noStoredPreferences = SettingsSchema.parse({});
    expect(isFeatureEnabled(noStoredPreferences, 'fixture-ships-off')).toBe(false);
    expect(isFeatureEnabled(noStoredPreferences, 'fixture-ships-on')).toBe(true);
    expect(isFeatureEnabled(noStoredPreferences, 'fixture-omitted')).toBe(true);
  });

  it('a stored preference still overrides a seeded default in both directions', async () => {
    const { isFeatureEnabled, SettingsSchema } = await import('../lib/settings.js');
    const optedIn = SettingsSchema.parse({ features: { 'fixture-ships-off': true } });
    expect(isFeatureEnabled(optedIn, 'fixture-ships-off')).toBe(true);
    const optedOut = SettingsSchema.parse({ features: { 'fixture-ships-on': false } });
    expect(isFeatureEnabled(optedOut, 'fixture-ships-on')).toBe(false);
  });
});
