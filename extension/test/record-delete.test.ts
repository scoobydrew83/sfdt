import { describe, it, expect } from 'vitest';
import {
  RECORD_DELETE_ID,
  isRecordDeleteEnabled,
  createRecordDeleteFeature,
} from '../features/record-delete.js';
import { SettingsSchema, type Settings } from '../lib/settings.js';
import { registerFeatureDefault, _clearFeatureDefaultForTests } from '../lib/feature-defaults.js';

const settingsWith = (features: Record<string, boolean>): Settings =>
  SettingsSchema.parse({ features }) as Settings;

describe('createRecordDeleteFeature', () => {
  it('is metadata only — nothing to activate, no injected UI', () => {
    const f = createRecordDeleteFeature();
    expect(f.manifest.id).toBe('record-delete');
    expect(f.onActivate).toBeUndefined();
  });

  it('declares itself off by default — that flag IS the opt-in mechanism', () => {
    expect(createRecordDeleteFeature().manifest.enabledByDefault).toBe(false);
  });

  it('asks for no new permission', () => {
    expect(createRecordDeleteFeature().manifest.permissions).toBeUndefined();
  });
});

describe('isRecordDeleteEnabled — the truth table', () => {
  const withDefault = <T>(fn: () => T): T => {
    registerFeatureDefault(RECORD_DELETE_ID, false);
    try { return fn(); } finally { _clearFeatureDefaultForTests(RECORD_DELETE_ID); }
  };

  it('is OFF for a user with no stored preferences at all', () => {
    withDefault(() => {
      expect(isRecordDeleteEnabled(SettingsSchema.parse({}) as Settings, [])).toBe(false);
    });
  });

  it('is ON once the user opts in, and the kill switch is clear', () => {
    withDefault(() => {
      expect(isRecordDeleteEnabled(settingsWith({ [RECORD_DELETE_ID]: true }), [])).toBe(true);
    });
  });

  it('is OFF when the kill switch names it, even though the user opted in', () => {
    withDefault(() => {
      const on = settingsWith({ [RECORD_DELETE_ID]: true });
      expect(isRecordDeleteEnabled(on, [RECORD_DELETE_ID])).toBe(false);
      expect(isRecordDeleteEnabled(on, new Set([RECORD_DELETE_ID]))).toBe(false);
    });
  });

  it('is OFF when both say no', () => {
    withDefault(() => {
      expect(isRecordDeleteEnabled(settingsWith({ [RECORD_DELETE_ID]: false }), [RECORD_DELETE_ID]))
        .toBe(false);
    });
  });

  it('killing inspect-record does not kill delete, and vice versa', () => {
    withDefault(() => {
      const on = settingsWith({ [RECORD_DELETE_ID]: true, 'inspect-record': true });
      expect(isRecordDeleteEnabled(on, ['inspect-record'])).toBe(true);
      expect(isRecordDeleteEnabled(on, [RECORD_DELETE_ID])).toBe(false);
    });
  });

  it('accepts the kill list as an array or a Set — content.ts holds a Set', () => {
    withDefault(() => {
      const on = settingsWith({ [RECORD_DELETE_ID]: true });
      expect(isRecordDeleteEnabled(on, new Set<string>())).toBe(true);
      expect(isRecordDeleteEnabled(on, [])).toBe(true);
    });
  });
});
