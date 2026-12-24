// Everything lives in chrome.storage.local: 10 MB quota (vs. sync's 100 KB),
// and prompts shouldn't sync between browsers — they're local creative work,
// not preferences. zod validation surfaces corrupt writes as typed errors.

import { z } from 'zod';
import { isEnabledByDefault } from './feature-defaults.js';
import { aliasesOf } from './feature-aliases.js';
import { storageGet, storageSet, onStorageChange } from './storage.js';

export const SettingsSchema = z.object({
  // Only ids the user has explicitly toggled appear here. An absent entry falls
  // back to the feature's own manifest `enabledByDefault` (see
  // lib/feature-defaults.ts) — NOT a blanket "on". Legacy camelCase keys are
  // honoured via LEGACY_FEATURE_ID_MAP.
  features: z.record(z.string(), z.boolean()).default({}),

  // The four blocks below predate the registry-driven options page and
  // stay only for back-compat with already-stored data. New per-feature
  // settings go through registerSettingsShape() into featureSettings.<id>;
  // do NOT add new top-level keys here.

  // @deprecated — superseded by registerSettingsShape('setup-tabs', …).
  setupTabs: z
    .object({
      automationHomeEnabled: z.boolean().default(false),
      groupingEnabled: z.boolean().default(false),
    })
    .prefault({}),

  // @deprecated — superseded by registerSettingsShape('canvas-search', …).
  canvasSearch: z
    .object({
      shortcut: z.string().default('Ctrl+Shift+F'),
      highlightColour: z.string().default('#FFD700'),
    })
    .prefault({}),

  // @deprecated — superseded by registerSettingsShape('api-name-generator', …).
  apiNameGenerator: z
    .object({
      namingPattern: z.enum(['Snake_Case', 'PascalCase', 'camelCase']).default('camelCase'),
    })
    .prefault({}),

  // @deprecated — superseded by registerSettingsShape('scheduled-flow-explorer', …).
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

  // Local "Recent activity" log shown on the Workspace Overview (lib/activity-log.ts).
  // A global UI preference like telemetry/theme, not a kill-switchable content
  // feature. Defaults ON because it backs a visible panel — off, the Overview
  // ships permanently empty and nobody discovers it. Unlike telemetry (pure
  // counters) this store can contain Salesforce data: a SOQL statement's WHERE
  // clause. That's why `resource` is truncated at the write boundary, the log is
  // bounded and clearable, and this switch exists. See PRIVACY.md.
  activityLog: z
    .object({
      enabled: z.boolean().default(true),
    })
    .prefault({}),

  // Global UI preference (P0-2 dark mode) — like telemetry/bridge, a top-level
  // app setting, not a per-feature/kill-switchable content feature. 'auto'
  // follows the OS (prefers-color-scheme); 'light'/'dark' override it.
  theme: z.enum(['light', 'dark', 'auto']).default('auto'),

  // Where injected tools open by default when triggered from a Salesforce page
  // (P2-3 PR-2). 'modal' = the classic centered overlay (unchanged default, so
  // nothing changes unless opted in); 'panel' = prefer the docked side panel.
  // A global UI preference like `theme` — not a per-feature/kill-switchable one.
  // Honoured in this PR by the toolbar popup (it promotes "Open side panel" to
  // the primary action when set to 'panel'); deep present-view routing of an
  // on-page tool straight into the open panel is a follow-up.
  defaultSurface: z.enum(['modal', 'panel']).default('modal'),

  // Bridge config. `token` is the bearer credential the extension presents
  // to the sfdt CLI's localhost server (/api/bridge/*). Threat model: chrome.storage.local is origin-isolated
  // and not exposed to web pages. The token is, however, readable by any
  // script the extension itself runs — so a compromise of any extension
  // bundle (XSS via an upstream dep, malicious content script, etc.)
  // could exfiltrate the token. Rotate by deleting `~/.sfdt/bridge-token` and
  // restarting the bridge (`sfdt ui`), then re-pairing the extension, if you
  // suspect leakage. This is the standard chrome.storage.local
  // pattern for extension credentials; we accept it because the bridge
  // server only binds to localhost and the user can rotate at any time.
  bridge: z
    .object({
      token: z.string().default(''),
      // 'native' (the deprecated native messaging host only) is still accepted
      // on read and becomes 'auto', which in a custom build with the
      // `nativeMessaging` permission falls back to an installed host. A user
      // of such a build whose only connection is that host keeps it.
      preferredTransport: z
        .enum(['auto', 'localhost', 'native'])
        .transform((t): 'auto' | 'localhost' => (t === 'native' ? 'auto' : t))
        .default('auto'),
      localhostPort: z.number().int().positive().default(7654),
    })
    .prefault({}),

  // User-defined command-palette shortcuts (P2-2). A global preference like
  // theme/bridge — NOT a per-feature/kill-switchable content feature. `url` is
  // validated at the z.string().url() boundary so a malformed entry is rejected
  // on save rather than opened; the options page also enforces unique `name`s.
  customShortcuts: z
    .array(z.object({ name: z.string(), url: z.string().url() }))
    .default([]),
});

export type Settings = z.infer<typeof SettingsSchema> & {
  featureSettings?: Record<string, Record<string, unknown>>;
};

// Legacy keys are honoured on read; new writes always go to kebab-case ids.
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
  // No stored preference — the manifest decides.
  return isEnabledByDefault(featureId);
}

const STORAGE_KEY = 'sfdt.settings';

// Invalidated by the storage onChanged listener at the bottom.
let _cache: Settings | null = null;

// Features register at module top — by the time the first loadSettings()
// runs, the composed schema already knows every feature.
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
    // .optional() unconditionally — non-ZodObject schemas (ZodEffects from
    // .refine(), ZodIntersection) need the same undefined-when-missing
    // semantics that the legacy-fallback pattern in feature factories relies on.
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

// Merges one level deep — enough for the schema's shape.
export async function patchSettings(patch: Partial<Settings>): Promise<Settings> {
  const current = await loadSettings();
  const next = {
    ...current,
    ...patch,
  } as Settings;
  for (const key of Object.keys(patch) as Array<keyof Settings>) {
    const a = current[key];
    const b = patch[key];
    // Arrays (e.g. customShortcuts) replace wholesale — spread-merging two arrays
    // yields an index-keyed object, which fails schema validation. Only plain
    // objects (bridge, telemetry, …) merge one level deep.
    if (Array.isArray(a) || Array.isArray(b)) continue;
    if (typeof a === 'object' && a !== null && typeof b === 'object' && b !== null) {
      (next as Record<string, unknown>)[key] = { ...a, ...b };
    }
  }
  await saveSettings(next);
  return next;
}

// Returns an unsubscribe function.
export function onSettingsChange(callback: (settings: Settings) => void): () => void {
  return onStorageChange(STORAGE_KEY, (newValue) => {
    // Use the composed schema (same as loadSettings/saveSettings) so dynamically
    // registered featureSettings.<id> entries survive a storage round-trip. The
    // base SettingsSchema would strip them, silently clearing per-feature
    // preferences on every other tab's onChanged fire.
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
