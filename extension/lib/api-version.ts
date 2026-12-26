// GUARD(test: extension/test/api-version.test.ts::U135: the baseline): on some production orgs the newest version does not exist yet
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
      // GUARD(test: extension/test/lib-guards.test.ts::tells every listener about a new API version when one of them throws): one label must not stop the version change
    }
  }
}

/** True for a REST version segment such as "v68.0" (or a bare "68.0"). */
export function isApiVersion(value: unknown): value is string {
  return typeof value === 'string' && /^v?\d{2,3}\.\d$/.test(value);
}
