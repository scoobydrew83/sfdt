import { z } from 'zod';
import { isEnabledByDefault } from './feature-defaults.js';
import { aliasesOf } from './feature-aliases.js';
import { storageGet, storageSet, onStorageChange } from './storage.js';

export const SettingsSchema = z.object({
  features: z.record(z.string(), z.boolean()).default({}),

  setupTabs: z
    .object({
      automationHomeEnabled: z.boolean().default(false),
      groupingEnabled: z.boolean().default(false),
    })
    .prefault({}),

  canvasSearch: z
    .object({
      shortcut: z.string().default('Ctrl+Shift+F'),
      highlightColour: z.string().default('#FFD700'),
    })
    .prefault({}),

  apiNameGenerator: z
    .object({
      namingPattern: z.enum(['Snake_Case', 'PascalCase', 'camelCase']).default('camelCase'),
    })
    .prefault({}),

  scheduledFlowExplorer: z
    .object({
      defaultView: z.enum(['list', 'calendar']).default('list'),
    })
    .prefault({}),

  telemetry: z
    .object({
      enabled: z.boolean().default(false),
    })
    .prefault({}),

  activityLog: z
    .object({
      enabled: z.boolean().default(true),
    })
    .prefault({}),

  theme: z.enum(['light', 'dark', 'auto']).default('auto'),

  // GUARD(test: extension/test/settings.test.ts::classic overlay — nothing changes unless opted in): the place where tools open would change for everyone
  defaultSurface: z.enum(['modal', 'panel']).default('modal'),

  bridge: z
    .object({
      token: z.string().default(''),
      // GUARD(test: extension/test/settings.test.ts::V18: a stored 'native' transport loads as 'auto' and keeps the rest of the): a stored setting of an older version would be lost
      preferredTransport: z
        .enum(['auto', 'localhost', 'native'])
        .transform((t): 'auto' | 'localhost' => (t === 'native' ? 'auto' : t))
        .default('auto'),
      localhostPort: z.number().int().positive().default(7654),
    })
    .prefault({}),

  // GUARD(test: extension/test/settings.test.ts::rejects a malformed URL at the schema boundary): the palette would open an invalid URL
  customShortcuts: z
    .array(z.object({ name: z.string(), url: z.string().url() }))
    .default([]),
});

export type Settings = z.infer<typeof SettingsSchema> & {
  featureSettings?: Record<string, Record<string, unknown>>;
};

// GUARD(test: extension/test/settings.test.ts::treats legacy camelCase keys): choices stored under the old names would be lost
const LEGACY_FEATURE_ID_MAP: Record<string, string> = {
  setupTabs: 'setup-tabs',
  missingDescriptions: 'missing-descriptions',
  scheduledFlowExplorer: 'scheduled-flow-explorer',
};

/**
 * Effective enablement for a feature, ignoring the remote kill switch (callers
 * layer that on top — see the `InitGate` in lib/feature-registry.ts).
 *
 * Precedence, highest first:
 *   1. An explicit stored preference under the canonical kebab-case id.
 *   2. An explicit stored preference under a legacy camelCase id.
 *   3. The feature manifest's `enabledByDefault` (defaulting to true when the
 *      manifest omits it, or when the id is unknown).
 *
 * One exception: "off" stored under the id of a tool that was merged into this
 * one wins over everything (lib/feature-aliases.ts).
 *
 * A user's choice always beats the manifest default, in BOTH directions: a
 * feature the user switched off stays off even if it ships on by default, and a
 * feature the user switched on stays on even if it ships off by default.
 */
export function isFeatureEnabled(settings: Settings, featureId: string): boolean {
  if (aliasesOf(featureId).some((old) => settings.features[old] === false)) return false;
  if (Object.prototype.hasOwnProperty.call(settings.features, featureId)) {
    return settings.features[featureId] !== false;
  }
  for (const [legacy, canonical] of Object.entries(LEGACY_FEATURE_ID_MAP)) {
    if (canonical === featureId && Object.prototype.hasOwnProperty.call(settings.features, legacy)) {
      return settings.features[legacy] !== false;
    }
  }
  return isEnabledByDefault(featureId);
}

const STORAGE_KEY = 'sfdt.settings';

// GUARD(test: extension/test/lib-guards.test.ts::keeps the settings of a feature when another tab saves, and returns them on the): a change in another tab would not arrive
let _cache: Settings | null = null;

// GUARD(test: extension/test/settings.test.ts::contributing a new shape): a feature registered later would lose its settings
const featureShapes = new Map<string, z.ZodTypeAny>();
let _composedSchema: z.ZodTypeAny | null = null;

export function registerSettingsShape(featureId: string, schema: z.ZodTypeAny): void {
  featureShapes.set(featureId, schema);
  _cache = null;
  _composedSchema = null;
}

function getComposedSchema(): z.ZodTypeAny {
  if (_composedSchema) return _composedSchema;
  const shapeFields: Record<string, z.ZodTypeAny> = {};
  for (const [id, schema] of featureShapes.entries()) {
    // GUARD(test: extension/test/lib-guards.test.ts::loads although nothing is stored for a feature with a required setting): a feature without stored settings would reset all settings
    shapeFields[id] = schema.optional();
  }
  _composedSchema = SettingsSchema.extend({
    featureSettings: z.object(shapeFields).default({}),
  });
  return _composedSchema;
}

export function _resetSettingsShapesForTests(): void {
  featureShapes.clear();
  _composedSchema = null;
  _cache = null;
}

function defaultSettings(): Settings {
  return getComposedSchema().parse({}) as Settings;
}

async function readRaw(): Promise<unknown> {
  return storageGet(STORAGE_KEY);
}

async function writeRaw(value: Settings): Promise<void> {
  await storageSet(STORAGE_KEY, value);
}

export async function loadSettings(): Promise<Settings> {
  if (_cache) return _cache;
  const raw = await readRaw();
  const schema = getComposedSchema();
  const parsed = schema.safeParse(raw ?? {});
  _cache = parsed.success ? (parsed.data as Settings) : defaultSettings();
  return _cache;
}

export async function saveSettings(next: Settings): Promise<void> {
  const validated = getComposedSchema().parse(next) as Settings;
  await writeRaw(validated);
  _cache = validated;
}

export async function patchSettings(patch: Partial<Settings>): Promise<Settings> {
  const current = await loadSettings();
  const next = {
    ...current,
    ...patch,
  } as Settings;
  for (const key of Object.keys(patch) as Array<keyof Settings>) {
    const a = current[key];
    const b = patch[key];
    // GUARD(test: extension/test/settings.test.ts::patchSettings replaces the array wholesale): merging two arrays gives an object
    if (Array.isArray(a) || Array.isArray(b)) continue;
    if (typeof a === 'object' && a !== null && typeof b === 'object' && b !== null) {
      (next as Record<string, unknown>)[key] = { ...a, ...b };
    }
  }
  await saveSettings(next);
  return next;
}

export function onSettingsChange(callback: (settings: Settings) => void): () => void {
  return onStorageChange(STORAGE_KEY, (newValue) => {
    // GUARD(test: extension/test/lib-guards.test.ts::keeps the settings of a feature when another tab saves, and returns them on the): the settings of features would be lost in other tabs
    const next = getComposedSchema().safeParse(newValue ?? {});
    if (next.success) {
      _cache = next.data as Settings;
      callback(next.data as Settings);
    }
  });
}

export function _clearSettingsCacheForTests(): void {
  _cache = null;
}
