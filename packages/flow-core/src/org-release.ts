// Pure logic. No DOM, no API, no chrome.*, no Node.
// Shared release-detection used by both the CLI (`src/lib/org-release.js`) and
// the Chrome extension's release badge — so both compute "preview instance"
// identically from an org's REST version list.

/** One entry from Salesforce's `/services/data` REST version list. */
export interface OrgApiVersionEntry {
  version: string; // e.g. "63.0"
  label: string; // e.g. "Summer '26"
  url?: string;
}

export interface OrgReleaseInfo {
  /** Release label, e.g. "Summer '26" (falls back to `API v${n}`). */
  release: string;
  /** Newest REST API version the org supports, e.g. 63. */
  apiVersion: number;
  /**
   * True for a preview instance: ahead of the calendar GA release AND an org
   * that can run a preview (a sandbox, a Developer Edition org — which covers
   * pre-release sign-up orgs — or a scratch/trial org). A production org ahead
   * of the calendar is on the new release (production waves start before the
   * calendar cut-over), so it is not a preview. When the org type is unknown
   * it is not called a preview either: `aheadOfCalendar` says what is known.
   */
  preview: boolean;
  /**
   * True when the org's newest API version is ahead of the calendar GA version.
   * Always set by releaseFromVersionList; optional so hand-built values written
   * before it existed still type-check.
   */
  aheadOfCalendar?: boolean;
}

/**
 * What decides whether an org ahead of the calendar is a preview. Field names
 * follow the `Organization` sObject (IsSandbox, OrganizationType,
 * TrialExpirationDate), lower-camel-cased.
 */
export interface OrgKind {
  isSandbox?: boolean | null;
  organizationType?: string | null;
  trialExpirationDate?: string | null;
}

/**
 * Whether an org of this kind can be on a preview release: sandboxes (sandbox
 * preview), Developer Edition orgs (pre-release orgs are Developer Edition
 * sign-ups) and scratch or trial orgs (which carry a TrialExpirationDate and
 * can be created on the preview release). Anything else is a production org.
 */
export function canRunPreview(org: OrgKind): boolean {
  if (org.isSandbox === true) return true;
  if (org.organizationType === 'Developer Edition') return true;
  return Boolean(org.trialExpirationDate);
}

/**
 * The API version Salesforce's currently-GA release should expose, derived from
 * the fixed three-releases-a-year cadence (Spring GA ~Feb, Summer GA ~June,
 * Winter GA ~Oct; anchor: Spring '23 = v57.0). A preview org's max supported
 * REST API version is ahead of the GA release.
 */
export function expectedGaApiVersion(date: Date = new Date()): number {
  const y = date.getUTCFullYear();
  const m = date.getUTCMonth() + 1;
  const spring = 57 + (y - 2023) * 3; // Spring '23 = v57
  if (m >= 10) return spring + 2; // Winter '(y+1)'
  if (m >= 6) return spring + 1; // Summer 'y'
  if (m >= 2) return spring; // Spring 'y'
  return spring - 1; // January: still the prior year's Winter release
}

/**
 * Reduce a `/services/data` version list to the current release info, or `null`
 * when the input isn't a usable version array. Best-effort: release info is
 * informational and must degrade gracefully. Pass the org's kind (from its
 * `Organization` row) to tell a preview (sandbox, Developer Edition, scratch
 * or trial org) from a production org on the new release. Without it an org
 * ahead of the calendar is reported as `aheadOfCalendar` only, never as a
 * preview.
 */
export function releaseFromVersionList(
  versions: unknown,
  now: Date = new Date(),
  org?: OrgKind | null,
): OrgReleaseInfo | null {
  if (!Array.isArray(versions) || versions.length === 0) return null;
  const latest = versions.reduce((a, b) =>
    Number.parseFloat((b as OrgApiVersionEntry)?.version) >
    Number.parseFloat((a as OrgApiVersionEntry)?.version)
      ? b
      : a,
  ) as OrgApiVersionEntry;
  const apiVersion = Number.parseFloat(latest?.version);
  if (!Number.isFinite(apiVersion)) return null;
  const aheadOfCalendar = apiVersion > expectedGaApiVersion(now);
  return {
    release: latest?.label ?? `API v${apiVersion}`,
    apiVersion,
    preview: aheadOfCalendar && org != null && canRunPreview(org),
    aheadOfCalendar,
  };
}

/**
 * Short qualifier for a release label: 'preview' for a preview instance,
 * 'ahead of the calendar' for an org on a release newer than the calendar GA
 * whose kind says it is not a preview (or whose kind is unknown), '' for a GA
 * release or no info. Shared so every surface words it the same way.
 */
export function releaseQualifier(
  info: Pick<OrgReleaseInfo, 'preview' | 'aheadOfCalendar'> | null | undefined,
): '' | 'preview' | 'ahead of the calendar' {
  if (!info) return '';
  if (info.preview) return 'preview';
  return info.aheadOfCalendar ? 'ahead of the calendar' : '';
}
