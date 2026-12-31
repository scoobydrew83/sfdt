import manifests from './feature-manifests.json';

interface ManifestDefaultEntry {
  id: string;
  enabledByDefault?: boolean;
}

// GUARD(test: extension/test/feature-defaults.test.ts::falls back to enab): an unknown feature would be switched off
const UNKNOWN_FEATURE_DEFAULT = true;

const declaredDefaults = new Map<string, boolean>(
  (manifests as readonly ManifestDefaultEntry[]).map((m) => [
    m.id,
    m.enabledByDefault ?? UNKNOWN_FEATURE_DEFAULT,
  ]),
);

/**
 * Record a feature's manifest default. Called by the registry on `register()`;
 * an omitted `enabledByDefault` means enabled, matching the manifest contract.
 */
export function registerFeatureDefault(featureId: string, enabledByDefault?: boolean): void {
  declaredDefaults.set(featureId, enabledByDefault ?? UNKNOWN_FEATURE_DEFAULT);
}

/**
 * The feature's default enablement, ignoring any stored user preference and the
 * remote kill switch. Callers wanting the effective answer want
 * `isFeatureEnabled()` in settings.ts, which layers both on top of this.
 */
export function isEnabledByDefault(featureId: string): boolean {
  return declaredDefaults.get(featureId) ?? UNKNOWN_FEATURE_DEFAULT;
}

/** Every id with a recorded default — the manifest ids, plus any registered since. */
export function _knownFeatureDefaultIdsForTests(): string[] {
  return Array.from(declaredDefaults.keys());
}

/** Drops a runtime-registered default so a test cannot leak into the next one. */
export function _clearFeatureDefaultForTests(featureId: string): void {
  declaredDefaults.delete(featureId);
}

/**
 * Features that cannot function without the CLI bridge (`sfdt ui` running).
 *
 * Not derivable from a manifest — it is a statement about what each feature
 * DOES, so it is maintained by hand and baked into lib/feature-manifests.json
 * by the parity test.
 *
 * It lived in that test until the options page needed it to badge the feature
 * list. A test is the wrong home for a fact the product has to act on: the UI
 * could not reach it, so the page either duplicated the list or said nothing.
 *
 * - flow-deploy: deploy/deactivate runs entirely through the bridge.
 * - org-health: the CLI-only DEPTH. The five in-browser checks always run
 *   without it (features/org-health-checks.ts); the bridge adds `sfdt audit`'s
 *   twelve on top. Listed because the deeper half is what the entry promises.
 * - drift-check / metadata-scan / org-compare: bridge-tools.ts — they need
 *   `sfdt ui` running to answer the bridge at all.
 * - quality-results: C-P5-1. It shows the last `sfdt quality` run the CLI
 *   recorded on disk. There is no in-browser half — Salesforce Code Analyzer
 *   runs against the local source tree, which the extension cannot see.
 * - soql-nl-generate: C-P4-5. Unlike ai-assistant below, the AI run IS the
 *   whole feature — there is no in-browser half — so with no bridge the panel
 *   can only explain how to start one.
 *
 * NOT listed: ai-assistant (metadata clean/summarise/copy works in-browser;
 * only the optional AI run uses the bridge) and trigger-conflicts (both
 * views are live org queries; only Activate and Deactivate use the bridge).
 */
export const BRIDGE_REQUIRED: ReadonlySet<string> = new Set([
  'flow-deploy',
  'org-health',
  'drift-check',
  'metadata-scan',
  'org-compare',
  'quality-results',
  'soql-nl-generate',
]);
