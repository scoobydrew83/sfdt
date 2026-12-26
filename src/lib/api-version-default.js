/**
 * The one place the CLI, dashboard and bridge get a Salesforce API version
 * from when the project does not declare one (no `sourceApiVersion` in
 * sfdx-project.json and none in .sfdt/config.json).
 *
 * The value is the newest version the curated API-version registry
 * (src/lib/data/api-version-registry.json) knows that is also generally
 * available today: `min(registry.maxVersion, expectedGaApiVersion())`.
 * Capping at the expected GA version keeps a registry entry curated during a
 * preview window (a version only preview instances serve) from becoming the
 * default for orgs still on the GA release. The registry's freshness test
 * (test/lib/api-version-registry.test.js) fails when maxVersion falls behind
 * GA, so this default cannot silently lag a release the way hard-coded
 * literals did.
 *
 * Callers that know the org (an `sf org display` result, a REST version list)
 * should prefer the org's own version and use this only as the fallback.
 */

import fs from 'fs';
import { fileURLToPath } from 'url';
import { expectedGaApiVersion } from '@sfdt/flow-core';

// GUARD(test: test/lib/api-version-default.test.js::finds its registry when the CWD is outside the package): CWD-based registry path breaks installed packages
const REGISTRY_PATH = fileURLToPath(new URL('./data/api-version-registry.json', import.meta.url));

let registryMax;

/** The registry's newest curated API version as an integer (e.g. 68). Read once per process. */
export function registryMaxVersion() {
  if (registryMax === undefined) {
    const registry = JSON.parse(fs.readFileSync(REGISTRY_PATH, 'utf8'));
    registryMax = Number.parseInt(registry.maxVersion, 10);
  }
  return registryMax;
}

/** Default API version as an integer: the newest registry version that is GA on `now`. */
export function defaultApiVersionNumber(now = new Date()) {
  return Math.min(registryMaxVersion(), expectedGaApiVersion(now));
}

/** Default API version in package.xml / `sf` form, e.g. "68.0". */
export function defaultApiVersion(now = new Date()) {
  return `${defaultApiVersionNumber(now)}.0`;
}

/** Default API version as a REST path segment, e.g. "v68.0". */
export function defaultRestApiVersion(now = new Date()) {
  return `v${defaultApiVersion(now)}`;
}
