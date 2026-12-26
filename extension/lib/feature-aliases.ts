export const FEATURE_ID_ALIASES: Readonly<Record<string, string>> = {
  'flow-trigger-explorer-enhancer': 'trigger-conflicts',
};

/** The ids that were merged into `featureId`. */
export function aliasesOf(featureId: string): string[] {
  return Object.keys(FEATURE_ID_ALIASES).filter((old) => FEATURE_ID_ALIASES[old] === featureId);
}

/** A kill-switch list plus the current id of every merged tool on it. */
export function expandFeatureAliases(ids: readonly string[]): string[] {
  const merged = ids.flatMap((id) => (Object.hasOwn(FEATURE_ID_ALIASES, id) ? [FEATURE_ID_ALIASES[id]!] : []));
  return [...new Set([...ids, ...merged])];
}

/**
 * The toggles to store for what the options page shows. A stored old id gets
 * the same value as its tool: off wins on read, so a leftover "off" would
 * otherwise undo the user switching the tool on.
 */
export function featureTogglesToSave(
  stored: Readonly<Record<string, boolean>>,
  shown: ReadonlyArray<{ id: string; enabled: boolean }>,
): Record<string, boolean> {
  const features = { ...stored };
  for (const { id, enabled } of shown) {
    features[id] = enabled;
    for (const old of aliasesOf(id)) if (Object.hasOwn(stored, old)) features[old] = enabled;
  }
  return features;
}
