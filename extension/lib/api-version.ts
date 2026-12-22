// Single source of truth for the Salesforce API version every surface uses.
//
// SF_API_VERSION is the baseline: the API version of the release BEFORE the
// currently-GA one, from the same release cadence the CLI and flow-core use
// (`expectedGaApiVersion` in @sfdt/flow-core), so it cannot lag a release the
// way a pinned literal did. It is one behind GA because the calendar GA moves
// on the 1st of February, June and October while Salesforce upgrades
// production instances over several release weekends, some of them after that
// date. On any date every production org serves the release before GA, and a
// call made before the org has answered must never ask for a version the org
// does not serve yet.
// Once per session the client reads the org's own highest version from
// `/services/data` (resolveSessionApiVersion in salesforce-api.ts) and records
// it here; from then on currentApiVersion() returns the org's version.
//
// Build REST paths with currentApiVersion() (or `api.apiVersion`) at call time,
// never with a hard-coded `vNN.0`.
import { expectedGaApiVersion } from '@sfdt/flow-core';

/** The baseline REST version segment before the org has answered: the release before GA, e.g. "v67.0" while 68.0 is GA. */
export const SF_API_VERSION = `v${expectedGaApiVersion() - 1}.0`;

let sessionApiVersion: string | null = null;

/** The REST version segment to use now: the org's highest version once known this session, else SF_API_VERSION. */
export function currentApiVersion(): string {
  return sessionApiVersion ?? SF_API_VERSION;
}

/** The bare version SOAP paths and package.xml take, e.g. "68.0". */
export function currentSoapApiVersion(): string {
  return currentApiVersion().replace(/^v/i, '');
}

const listeners = new Set<() => void>();

/**
 * Call `listener` whenever currentApiVersion() changes (the session read
 * answers, or an org switch starts a new session). For text rendered once at
 * mount, such as a "Salesforce API vNN.0" status line. Returns the unsubscribe.
 */
export function onApiVersionChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Record the org's highest API version for this session (`null` starts a new session). */
export function setSessionApiVersion(version: number | null): void {
  const next = version !== null && Number.isFinite(version) && version > 0 ? `v${version.toFixed(1)}` : null;
  if (next === sessionApiVersion) return;
  sessionApiVersion = next;
  for (const listener of [...listeners]) {
    try {
      listener();
    } catch {
      // A label that fails to update must not break the version change.
    }
  }
}

/** True for a REST version segment such as "v68.0" (or a bare "68.0"). */
export function isApiVersion(value: unknown): value is string {
  return typeof value === 'string' && /^v?\d{2,3}\.\d$/.test(value);
}
