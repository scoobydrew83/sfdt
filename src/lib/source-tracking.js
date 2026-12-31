import { listOrgs } from './org-list.js';

const NOT_TRACKED_ERRORS = new Set(['NonSourceTrackedOrgError', 'noSourceTracking']);

/**
 * Whether an org uses source tracking, as the Salesforce CLI has recorded it
 * for the org (`tracksSource` in `sf org list`, read from local files without
 * connecting to any org): true, false, or null when that is not known. The
 * org is named by alias or by username.
 *
 * Null is no answer. The caller then lets the Salesforce CLI decide and reads
 * the name of its error with `isNotTrackedError`.
 *
 * A scratch org created with `--no-track-source` is false here, and so is a
 * production org. They differ in one thing: the scratch org still has the
 * `SourceMember` object, so `sf project retrieve preview` answers for it, while
 * for an org without that object it ends with `NonSourceTrackedOrgError`.
 *
 * @param {string} org
 * @param {{ cwd?: string }} [options]
 * @returns {Promise<boolean|null>}
 */
export async function orgTracksSource(org, options) {
  try {
    const found = (await listOrgs(options)).find((o) => o.username === org || String(o.alias ?? '').split(',').includes(org));
    return found?.tracksSource ?? null;
  } catch {
    return null;
  }
}

/**
 * Whether `name` is the name of the error the Salesforce CLI ends with when a
 * command needs source tracking and the org has none: `NonSourceTrackedOrgError`
 * from the previews (@salesforce/source-tracking 8.1.16), `noSourceTracking`
 * from `sf project retrieve start` without a selection
 * (@salesforce/plugin-deploy-retrieve 4.4.7).
 */
export const isNotTrackedError = (name) => NOT_TRACKED_ERRORS.has(name);
