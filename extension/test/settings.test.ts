import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { z } from 'zod';
import { storageGet, storageSet } from '../lib/storage.js';
import {
  _clearSettingsCacheForTests,
  _resetSettingsShapesForTests,
  isFeatureEnabled,
  loadSettings,
  onSettingsChange,
  patchSettings,
  registerSettingsShape,
  saveSettings,
  SettingsSchema,
} from '../lib/settings.js';
import {
  _clearFeatureDefaultForTests,
  registerFeatureDefault,
} from '../lib/feature-defaults.js';

describe('extension/lib/settings', () => {
  beforeEach(() => {
    _clearSettingsCacheForTests();
  });

  it('returns defaults on first load when nothing is stored', async () => {
    const s = await loadSettings();
    // With the open record, unset feature ids return true (enabled by default).
    expect(isFeatureEnabled(s, 'scheduled-flow-explorer')).toBe(true);
    expect(isFeatureEnabled(s, 'setup-tabs')).toBe(true);
    expect(s.canvasSearch.shortcut).toBe('Ctrl+Shift+F');
    expect(s.apiNameGenerator.namingPattern).toBe('camelCase');
    expect(s.bridge.preferredTransport).toBe('auto');
    expect(s.bridge.localhostPort).toBe(7654);
  });

  it('SettingsSchema fills in defaults for partial input', () => {
    const parsed = SettingsSchema.parse({ features: { setupTabs: true } });
    // setupTabs is stored as a camelCase legacy key; access via isFeatureEnabled.
    expect(isFeatureEnabled(parsed, 'setup-tabs')).toBe(true);
    // missing-descriptions not in the record — defaults to enabled.
    expect(isFeatureEnabled(parsed, 'missing-descriptions')).toBe(true);
    expect(parsed.bridge.localhostPort).toBe(7654);
  });

  it('saveSettings persists and re-loads', async () => {
    const next = SettingsSchema.parse({ features: { missingDescriptions: true } });
    await saveSettings(next);
    _clearSettingsCacheForTests();
    const reloaded = await loadSettings();
    expect(isFeatureEnabled(reloaded, 'missing-descriptions')).toBe(true);
  });

  it('patchSettings deep-merges section objects', async () => {
    await loadSettings();
    const merged = await patchSettings({ bridge: { token: 'abc' } } as never);
    expect(merged.bridge.token).toBe('abc');
    expect(merged.bridge.localhostPort).toBe(7654);
  });

  it("V18: a stored 'native' transport loads as 'auto' and keeps the rest of the bridge settings", async () => {
    await storageSet('sfdt.settings', {
      bridge: { token: 't', preferredTransport: 'native', localhostPort: 7777 },
    });
    const s = await loadSettings();
    expect(s.bridge).toEqual({ token: 't', preferredTransport: 'auto', localhostPort: 7777 });
    // The next save writes the migrated value back.
    await patchSettings({ theme: 'dark' } as never);
    expect((await storageGet<{ bridge: unknown }>('sfdt.settings'))?.bridge).toEqual({
      token: 't',
      preferredTransport: 'auto',
      localhostPort: 7777,
    });
  });

  it("V18: 'auto' and 'localhost' are left alone", () => {
    for (const preferredTransport of ['auto', 'localhost'] as const) {
      expect(SettingsSchema.parse({ bridge: { preferredTransport } }).bridge.preferredTransport).toBe(preferredTransport);
    }
  });

  it('onSettingsChange fires when another surface writes', async () => {
    let received: unknown = null;
    const unsubscribe = onSettingsChange((s) => {
      received = isFeatureEnabled(s, 'setup-tabs');
    });
    await saveSettings(SettingsSchema.parse({ features: { setupTabs: true } }));
    // Listeners fire via queueMicrotask in the test shim — wait a tick.
    await new Promise((r) => setTimeout(r, 0));
    expect(received).toBe(true);
    unsubscribe();
  });

  it('rejects writes that violate the schema', async () => {
    // saveSettings is async, so the schema error surfaces as a rejected promise.
    await expect(
      saveSettings({ bridge: { localhostPort: -1 } } as never),
    ).rejects.toThrow();
  });

  describe('customShortcuts', () => {
    it('defaults to an empty array', async () => {
      const s = await loadSettings();
      expect(s.customShortcuts).toEqual([]);
    });

    it('parses a valid {name,url} entry', () => {
      const parsed = SettingsSchema.parse({
        customShortcuts: [{ name: 'Docs', url: 'https://sfdt.dev/' }],
      });
      expect(parsed.customShortcuts).toEqual([{ name: 'Docs', url: 'https://sfdt.dev/' }]);
    });

    it('rejects a malformed URL at the schema boundary', () => {
      expect(
        SettingsSchema.safeParse({ customShortcuts: [{ name: 'Bad', url: 'not-a-url' }] }).success,
      ).toBe(false);
    });

    it('patchSettings replaces the array wholesale (does not index-merge)', async () => {
      await saveSettings(
        SettingsSchema.parse({ customShortcuts: [{ name: 'A', url: 'https://a.example/' }] }),
      );
      const merged = await patchSettings({
        customShortcuts: [{ name: 'B', url: 'https://b.example/' }],
      } as never);
      // Wholesale replacement — not { 0: {A}, ...{B} } index-keyed object.
      expect(Array.isArray(merged.customShortcuts)).toBe(true);
      expect(merged.customShortcuts).toEqual([{ name: 'B', url: 'https://b.example/' }]);
    });
  });

  describe('defaultSurface (P2-3 PR-2)', () => {
    it("defaults to 'modal' (classic overlay — nothing changes unless opted in)", async () => {
      const s = await loadSettings();
      expect(s.defaultSurface).toBe('modal');
    });

    it("parses 'panel'", () => {
      expect(SettingsSchema.parse({ defaultSurface: 'panel' }).defaultSurface).toBe('panel');
    });

    it('rejects an unknown surface at the schema boundary', () => {
      expect(SettingsSchema.safeParse({ defaultSurface: 'sidebar' }).success).toBe(false);
    });
  });
});

describe('settings.features legacy id adapter', () => {
  beforeEach(() => {
    _clearSettingsCacheForTests();
    chrome.storage.local.clear();
  });

  it('reads kebab-case ids when written kebab-case', async () => {
    chrome.storage.local.set({
      'sfdt.settings': {
        features: { 'canvas-search': true, 'flow-deploy': false },
      },
    } as any);
    const s = await loadSettings();
    expect(isFeatureEnabled(s, 'canvas-search')).toBe(true);
    expect(isFeatureEnabled(s, 'flow-deploy')).toBe(false);
  });

  it('treats legacy camelCase keys as the canonical kebab-case ids', async () => {
    chrome.storage.local.set({
      'sfdt.settings': {
        features: { setupTabs: true, missingDescriptions: false },
      },
    } as any);
    const s = await loadSettings();
    expect(isFeatureEnabled(s, 'setup-tabs')).toBe(true);
    expect(isFeatureEnabled(s, 'missing-descriptions')).toBe(false);
  });

  it('defaults an id with no manifest entry to enabled', async () => {
    // An id we have no manifest for is a stale/legacy storage key, not a
    // feature that asked to ship off. Enabled is the safe answer.
    chrome.storage.local.set({ 'sfdt.settings': { features: {} } } as any);
    const s = await loadSettings();
    expect(isFeatureEnabled(s, 'never-toggled')).toBe(true);
  });
});

describe('isFeatureEnabled honours manifest enabledByDefault', () => {
  const OFF_ID = '__test-off-by-default__';
  const ON_ID = '__test-on-by-default__';

  beforeEach(() => {
    _clearSettingsCacheForTests();
    chrome.storage.local.clear();
    registerFeatureDefault(OFF_ID, false);
    registerFeatureDefault(ON_ID, true);
  });

  afterEach(() => {
    _clearFeatureDefaultForTests(OFF_ID);
    _clearFeatureDefaultForTests(ON_ID);
  });

  it('resolves an enabledByDefault:false feature to disabled with no stored preference', async () => {
    chrome.storage.local.set({ 'sfdt.settings': { features: {} } } as any);
    const s = await loadSettings();
    expect(isFeatureEnabled(s, OFF_ID)).toBe(false);
  });

  it('resolves an enabledByDefault:true feature to enabled with no stored preference', async () => {
    chrome.storage.local.set({ 'sfdt.settings': { features: {} } } as any);
    const s = await loadSettings();
    expect(isFeatureEnabled(s, ON_ID)).toBe(true);
  });

  it('treats an omitted enabledByDefault as enabled', async () => {
    const IMPLICIT_ID = '__test-implicit-default__';
    registerFeatureDefault(IMPLICIT_ID, undefined);
    chrome.storage.local.set({ 'sfdt.settings': { features: {} } } as any);
    const s = await loadSettings();
    expect(isFeatureEnabled(s, IMPLICIT_ID)).toBe(true);
    _clearFeatureDefaultForTests(IMPLICIT_ID);
  });

  // The main regression risk of making the flag authoritative: a stored choice
  // must keep beating the manifest, in BOTH directions.
  it('a stored `true` turns on a feature that ships off by default', async () => {
    chrome.storage.local.set({
      'sfdt.settings': { features: { [OFF_ID]: true } },
    } as any);
    const s = await loadSettings();
    expect(isFeatureEnabled(s, OFF_ID)).toBe(true);
  });

  it('a stored `false` keeps off a feature that ships on by default', async () => {
    chrome.storage.local.set({
      'sfdt.settings': { features: { [ON_ID]: false } },
    } as any);
    const s = await loadSettings();
    expect(isFeatureEnabled(s, ON_ID)).toBe(false);
  });

  it('a legacy camelCase stored preference still beats the manifest default', async () => {
    registerFeatureDefault('setup-tabs', false);
    try {
      chrome.storage.local.set({
        'sfdt.settings': { features: { setupTabs: true } },
      } as any);
      const s = await loadSettings();
      expect(isFeatureEnabled(s, 'setup-tabs')).toBe(true);
    } finally {
      // Must restore even if the expect above throws — otherwise 'setup-tabs'
      // stays seeded false and cascades into unrelated failures later in the file.
      registerFeatureDefault('setup-tabs', true);
    }
  });

  it('a legacy camelCase stored `false` also beats an on-by-default manifest', async () => {
    chrome.storage.local.set({
      'sfdt.settings': { features: { setupTabs: false } },
    } as any);
    const s = await loadSettings();
    expect(isFeatureEnabled(s, 'setup-tabs')).toBe(false);
  });

  it('a canonical stored preference wins over a conflicting legacy one', async () => {
    // hasOwnProperty on the canonical id short-circuits before the legacy loop,
    // so this is deterministic rather than dependent on Object.entries order.
    chrome.storage.local.set({
      'sfdt.settings': { features: { 'setup-tabs': false, setupTabs: true } },
    } as any);
    const s = await loadSettings();
    expect(isFeatureEnabled(s, 'setup-tabs')).toBe(false);
  });
});

describe('registerSettingsShape', () => {
  beforeEach(() => {
    _clearSettingsCacheForTests();
    _resetSettingsShapesForTests();
    chrome.storage.local.clear();
  });

  it('exposes contributed feature settings under featureSettings.<id>', async () => {
    registerSettingsShape('canvas-search', z.object({
      shortcut: z.string().default('Ctrl+Shift+F'),
    }));
    // When nothing is stored yet, the entry is undefined (allows legacy fallback).
    const sEmpty = await loadSettings();
    expect(sEmpty.featureSettings?.['canvas-search']).toBeUndefined();
    // Once values are explicitly stored, they are returned.
    chrome.storage.local.set({
      'sfdt.settings': { featureSettings: { 'canvas-search': { shortcut: 'Ctrl+Shift+F' } } },
    } as any);
    _clearSettingsCacheForTests();
    const s = await loadSettings();
    expect(s.featureSettings?.['canvas-search']).toEqual({
      shortcut: 'Ctrl+Shift+F',
    });
  });

  it('honours stored values for contributed shapes', async () => {
    registerSettingsShape('api-name-generator', z.object({
      pattern: z.enum(['a', 'b']).default('a'),
    }));
    chrome.storage.local.set({
      'sfdt.settings': {
        featureSettings: { 'api-name-generator': { pattern: 'b' } },
      },
    } as any);
    const s = await loadSettings();
    expect(s.featureSettings?.['api-name-generator']).toEqual({ pattern: 'b' });
  });

  it('contributing a new shape after loadSettings() invalidates the cache', async () => {
    const s1 = await loadSettings();
    expect(s1.featureSettings?.alpha).toBeUndefined();
    registerSettingsShape('alpha', z.object({ x: z.boolean().default(true) }));
    // After registration, the cache is invalidated; featureSettings.alpha is
    // undefined until explicitly stored (optional rather than defaulted).
    const s2 = await loadSettings();
    expect(s2.featureSettings?.alpha).toBeUndefined();
    // Verify the shape IS honoured when a value is stored.
    chrome.storage.local.set({
      'sfdt.settings': { featureSettings: { alpha: { x: false } } },
    } as any);
    _clearSettingsCacheForTests();
    const s3 = await loadSettings();
    expect(s3.featureSettings?.alpha).toEqual({ x: false });
  });
});
