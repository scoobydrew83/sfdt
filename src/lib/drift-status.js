export const NOT_COMPARED = 'Not compared';

/**
 * The status of a drift check from its components: `drift` when one differs,
 * `incomplete` when none differs and one was not compared, else `clean`.
 * scripts/ops/drift.sh holds the same rule; test/lib/drift-script.test.js
 * compares the two.
 */
export function driftStatusOf(components) {
  if (components.some((c) => c.drift !== NOT_COMPARED)) return 'drift';
  return components.length > 0 ? 'incomplete' : 'clean';
}

/** The `data` of a drift snapshot from the parsed log lines of a drift run that ended with 0. */
export function driftDataOf({ components, drift }) {
  return { status: driftStatusOf(components), ...drift, components };
}
