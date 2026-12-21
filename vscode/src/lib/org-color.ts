/**
 * Pure org-classification + window-tint mapping. Tinting the VS Code window by
 * org type (prod=red, sandbox=orange, scratch/dev=green) prevents wrong-org
 * mistakes. The extension applies the returned customizations via
 * `workbench.colorCustomizations`; this module holds the pure mapping.
 */

export type OrgType = 'production' | 'sandbox' | 'scratch' | 'developer' | 'other';

export interface OrgFacts {
  instanceUrl?: string;
  isSandbox?: boolean;
  isScratch?: boolean;
  /** Trial / Developer Edition org. */
  isDevEdition?: boolean;
}

/** Classify an org from the facts `sf org display --json` exposes. */
export function classifyOrg(facts: OrgFacts): OrgType {
  if (facts.isScratch) return 'scratch';
  if (facts.isSandbox) return 'sandbox';
  if (facts.isDevEdition) return 'developer';
  const url = facts.instanceUrl ?? '';
  if (/\.sandbox\.|\.cs\d+\.|--/.test(url)) return 'sandbox';
  if (/\.develop\.|scratch/.test(url)) return 'scratch';
  if (url) return 'production';
  return 'other';
}

const TINT: Record<OrgType, string | null> = {
  production: '#8b1a1a', // red — be careful
  sandbox: '#a8580f', // orange
  scratch: '#1f7a3d', // green
  developer: '#1f7a3d', // green
  other: null,
};

/**
 * Color customizations to merge into `workbench.colorCustomizations`, or null
 * when the org type should not be tinted (`other`).
 */
export function colorForOrg(type: OrgType): Record<string, string> | null {
  const base = TINT[type];
  if (!base) return null;
  return {
    'activityBar.background': base,
    'titleBar.activeBackground': base,
    'statusBar.background': base,
    'titleBar.activeForeground': '#ffffff',
    'statusBar.foreground': '#ffffff',
  };
}

type Colors = Record<string, string>;

/**
 * The tint an older version left in the workspace, recognised only when the value holds the
 * complete five-key tint of one org type (older versions always wrote all five together).
 * Anything less could be the user's own colours, so it is not claimed.
 */
function legacyTint(current: Colors): Colors | null {
  for (const type of Object.keys(TINT) as OrgType[]) {
    const tint = colorForOrg(type);
    if (tint && Object.entries(tint).every(([k, v]) => current[k] === v)) return tint;
  }
  return null;
}

/**
 * Merge the org tint into the workspace's existing `workbench.colorCustomizations`.
 *
 * `current` is the workspace value as it stands, `applied` the tint this
 * extension last wrote (null or `{}` when it wrote none, undefined when it has no
 * record: the first refresh in a workspace, or after an upgrade from a version
 * that replaced the whole value), and `next` the tint to show now (null when the
 * tint is off or the org is unclassified).
 *
 * Only tint keys this extension wrote are removed: a key whose value still
 * equals what was applied. With no record, only a complete five-key tint of one
 * org type (what older versions wrote) is removed; otherwise nothing is.
 * Everything else is the user's and is kept. `changed` is false when the
 * result equals `current`, so the caller can skip the settings write.
 */
export function mergeOrgTint(
  current: Colors | undefined,
  applied: Colors | null | undefined,
  next: Colors | null,
): { value: Colors | undefined; changed: boolean } {
  const before = current ?? {};
  const merged: Colors = { ...before };
  const ours = applied === undefined ? legacyTint(before) : applied;
  for (const [key, value] of Object.entries(ours ?? {})) {
    if (merged[key] === value) delete merged[key];
  }
  if (next) Object.assign(merged, next);
  const keys = Object.keys(merged);
  const changed =
    keys.length !== Object.keys(before).length || keys.some((k) => before[k] !== merged[k]);
  return { value: keys.length ? merged : undefined, changed };
}

/** Where the extension reads and writes the tint: the workspace setting and its own record. */
export interface OrgTintStore {
  /** The workspace value of `workbench.colorCustomizations`. */
  current(): Colors | undefined;
  /** What this extension last applied; undefined when it has no record. */
  applied(): Colors | null | undefined;
  writeColors(value: Colors | undefined): Promise<void>;
  writeApplied(value: Colors): Promise<void>;
}

/**
 * Apply `next` (null: no tint) to the workspace colours and record what was applied.
 *
 * The record is always an object (`{}` for no tint), so after the first refresh
 * "applied nothing" can never be read back as "no record". Returns whether the
 * workspace colours were written.
 */
export async function refreshOrgTint(store: OrgTintStore, next: Colors | null): Promise<boolean> {
  const { value, changed } = mergeOrgTint(store.current(), store.applied(), next);
  if (changed) await store.writeColors(value);
  await store.writeApplied(next ?? {});
  return changed;
}
