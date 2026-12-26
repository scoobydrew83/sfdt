// GUARD(test: test/lib/bridge-org-guard.test.js::U151: passes when the target alias resolves to the browser org): an alias can be re-pointed after the check, so act on the username

import { getOrgIdentity } from '../org-session.js';

// GUARD(test: test/lib/bridge-org-guard.test.js::accepts and rejects the same org ids as the bridge contract): must match the org id rule in the flow-core bridge contract
const ORG_ID_RE = /^00D[A-Za-z0-9]{12}(?:[A-Za-z0-9]{3})?$/;

/** A 15- or 18-character Salesforce org id. */
export function isOrgId(value) {
  return typeof value === 'string' && ORG_ID_RE.test(value);
}

/**
 * Same org? Compares the 15-character id, case sensitively (the last three
 * characters of the 18-character form are derived from the first 15).
 */
export function sameOrgId(a, b) {
  return isOrgId(a) && isOrgId(b) && a.slice(0, 15) === b.slice(0, 15);
}

// GUARD(test: test/lib/bridge-org-guard.test.js::U151: ORG_UNVERIFIED when the org matches but no usable username came with it): a username read as a flag or two arguments changes the sf command
const SF_USERNAME_RE = /^[^\s-]\S*$/;

/**
 * Check the browser's org against the org behind `targetOrg`.
 *
 * @param {object} args
 * @param {string} args.targetOrg     Alias or username the runner was asked to act on.
 * @param {unknown} args.browserOrgId `orgId` of the bridge request.
 * @param {string} [args.action]      What will not happen, for the message ("deployed", "changed").
 * @param {(alias: string) => Promise<{ id: string|null, username: string|null } | null>} [args.resolveOrg]
 *   Reads the id and the username behind an alias in one lookup; defaults to
 *   `sf org display` via org-session.
 * @returns {Promise<{ ok: true, username: string } | { ok: false, error: string, code: string }>}
 *   `ok: true` when the two are the same org, with the username to pass to
 *   `sf --target-org` in place of the alias; otherwise the error the runner returns.
 */
export async function verifyBrowserOrg({ targetOrg, browserOrgId, action = 'changed', resolveOrg = getOrgIdentity }) {
  if (browserOrgId === undefined || browserOrgId === null || browserOrgId === '') {
    return {
      ok: false,
      error:
        'orgId is required: the id of the org open in the browser. ' +
        `Without it sfdt cannot tell whether "${targetOrg}" is that org. Nothing was ${action}.`,
      code: 'REQUEST_INVALID',
    };
  }
  if (!isOrgId(browserOrgId)) {
    return {
      ok: false,
      error: `orgId is not a Salesforce org id (15 or 18 characters, starting 00D). Nothing was ${action}.`,
      code: 'REQUEST_INVALID',
    };
  }

  let target = null;
  try {
    target = await resolveOrg(targetOrg);
  } catch {
    target = null;
  }
  const targetOrgId = target?.id ?? null;
  if (!isOrgId(targetOrgId)) {
    return {
      ok: false,
      error:
        `Could not read the org id of "${targetOrg}", so sfdt cannot tell whether it is the org open in the browser. ` +
        `Nothing was ${action}. Check that the org is signed in: sf org display --target-org ${targetOrg}`,
      code: 'ORG_UNVERIFIED',
    };
  }

  if (!sameOrgId(browserOrgId, targetOrgId)) {
    return {
      ok: false,
      error:
        `The org open in the browser (${browserOrgId.slice(0, 15)}) is not the org sfdt would act on: ` +
        `"${targetOrg}" is org ${targetOrgId.slice(0, 15)}. Nothing was ${action}. ` +
        'Open the browser on that org, or point sfdt at the browser\'s org ' +
        '(defaultOrg in .sfdt/config.json, then restart sfdt ui).',
      code: 'ORG_MISMATCH',
    };
  }

  // GUARD(test: test/lib/bridge-org-guard.test.js::U151: ORG_UNVERIFIED when the org matches but no usable username came with it): without the username only the re-pointable alias is left
  const username = target?.username;
  if (typeof username !== 'string' || !SF_USERNAME_RE.test(username)) {
    return {
      ok: false,
      error:
        `Could not read the username "${targetOrg}" is signed in as, so sfdt cannot be sure the org it checked is the ` +
        `org it would act on. Nothing was ${action}. Check the org: sf org display --target-org ${targetOrg}`,
      code: 'ORG_UNVERIFIED',
    };
  }
  return { ok: true, username };
}
