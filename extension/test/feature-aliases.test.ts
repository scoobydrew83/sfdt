import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { SettingsSchema, isFeatureEnabled } from '../lib/settings.js';
import { featureTogglesToSave } from '../lib/feature-aliases.js';
import { readKillSwitchCache, writeKillSwitchCache } from '../lib/killswitch-cache.js';
import { createBridgeClient } from '../lib/sfdt-bridge.js';
import { createFeatureRegistry } from '../lib/feature-registry.js';
import { createTriggerConflictsFeature } from '../features/trigger-conflicts.js';

const OLD = 'flow-trigger-explorer-enhancer';
const NEW = 'trigger-conflicts';
const settings = (features: Record<string, boolean>) => SettingsSchema.parse({ features });

const pingClient = (disabledFeatures: string[], extra = {}) =>
  createBridgeClient({
    sendMessageImpl: vi.fn(async () => ({
      ok: true,
      body: { ok: true, data: { serverVersion: '0', protocolVersion: '1.4', transport: 'localhost', disabledFeatures } },
    })),
    ...extra,
  } as never);

describe('the old id of the merged Trigger Conflicts tool', () => {
  it.each([
    [{}, true],
    [{ [OLD]: false }, false],
    [{ [NEW]: false }, false],
    [{ [OLD]: true }, true],
    // When the two disagree, off wins.
    [{ [OLD]: false, [NEW]: true }, false],
    [{ [OLD]: true, [NEW]: false }, false],
    [{ [OLD]: true, [NEW]: true }, true],
  ] as Array<[Record<string, boolean>, boolean]>)('V17: toggles %j leave the merged tool enabled: %s', (features, enabled) => {
    expect(isFeatureEnabled(settings(features), NEW)).toBe(enabled);
  });

  it('V17: the options page can switch the merged tool on again', () => {
    const stored = { [OLD]: false, 'setup-tabs': true };
    expect(featureTogglesToSave(stored, [{ id: NEW, enabled: true }])).toEqual({
      [OLD]: true, [NEW]: true, 'setup-tabs': true,
    });
    // The old id is not introduced where it was never stored.
    expect(featureTogglesToSave({}, [{ id: NEW, enabled: false }])).toEqual({ [NEW]: false });
    const options = readFileSync(path.join(import.meta.dirname, '../entrypoints/options/main.ts'), 'utf8');
    expect(options).toContain('featureTogglesToSave(');
  });

  it('V17: a kill-switch entry for the old id disables the merged tool', async () => {
    const info = await pingClient([OLD]).getServerInfo();
    expect(info!.disabledFeatures).toContain(NEW);

    await writeKillSwitchCache([OLD]);
    const disabledRemote = new Set(await readKillSwitchCache());
    expect(disabledRemote.has(NEW)).toBe(true);

    const registry = createFeatureRegistry();
    registry.register(createTriggerConflictsFeature({ api: {} as never }));
    expect([registry.has(NEW), registry.has(OLD)]).toEqual([true, false]);
  });

  it('V17: a kill-switch list without the old id is left alone', async () => {
    expect((await pingClient(['canvas-search']).getServerInfo())!.disabledFeatures).toEqual(['canvas-search']);
  });
});
