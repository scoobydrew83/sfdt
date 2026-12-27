import type { Feature } from '../lib/feature-registry.js';
import { CONTEXTS } from '../lib/context-detector.js';
import { isFeatureEnabled, type Settings } from '../lib/settings.js';

export const RECORD_DELETE_ID = 'record-delete';

/**
 * Pure gate: delete is available only when the user has opted in AND the remote
 * kill switch has not disabled it.
 *
 * Pure (no storage reads) so the truth table is testable without a browser, and
 * so the two conditions cannot drift apart in a caller that remembers one.
 */
export function isRecordDeleteEnabled(
  settings: Settings,
  disabledRemote: readonly string[] | ReadonlySet<string>,
): boolean {
  // GUARD(test: extension/test/record-delete.test.ts::is OFF when the kill switch names it, even though the user opted in): some callers hold an array, others a Set
  const killed = Array.isArray(disabledRemote)
    ? disabledRemote.includes(RECORD_DELETE_ID)
    : (disabledRemote as ReadonlySet<string>).has(RECORD_DELETE_ID);
  return isFeatureEnabled(settings, RECORD_DELETE_ID) && !killed;
}

/**
 * Registry feature — metadata only.
 *
 * No `onActivate`: there is nothing to activate. It contributes no icon either,
 * which keeps it out of the ⚡ menu and the command palette for free, since both
 * filter their candidates through FEATURE_ICONS. The only thing that reads this
 * feature is the inspector, through the gate above.
 */
export function createRecordDeleteFeature(): Feature {
  return {
    manifest: {
      id: RECORD_DELETE_ID,
      name: 'Delete records (opt-in)',
      contexts: [
        CONTEXTS.SETUP_FLOWS,
        CONTEXTS.SETUP_OTHER,
        CONTEXTS.FLOW_BUILDER,
        CONTEXTS.FLOW_TRIGGER_EXPLORER,
        CONTEXTS.RECORD_PAGE,
      ],
      enabledByDefault: false,
    },
  };
}
