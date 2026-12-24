// Is the org the bridge is about to change the org the user is looking at?
//
// A bridge request for a deploy or a flow activation starts with a click in a
// browser tab, signed in to one org. The bridge then runs `sf` against the
// project's target org (`targetOrg` of the request, else `defaultOrg`). Those
// are two independent facts, and nothing made them agree: with the tab on a
// sandbox and the project pointing at production, "Deactivate" deactivated the
// flow in production.
//
// The request now carries the browser org's id (`orgId`, required by the
// contract). Before a runner runs anything that changes an org, it resolves the
// id of the org behind its target alias and stops unless the two are the same
// org. It fails closed: an id that is missing, malformed or unreadable is a
// refusal, never a pass.
//
// The check and the action are separate `sf` processes, and an alias can be
// re-pointed between them. So the check also returns the USERNAME that `sf org
// display` resolved the alias to, from the same call that gave the id, and the
// runner passes that username to `--target-org` from then on: the org that was
// checked is the org that is acted on, whatever the alias names a moment later.
// (The Salesforce CLI reads a `--target-org` value as an alias first and as a
// username second — @salesforce/core `resolveUsername`, CLI 2.161.16 — so what
// remains is an alias that someone names exactly like that username.)

import { getOrgIdentity } from '../org-session.js';

// Mirrors ORG_ID_RE / sameOrgId in packages/flow-core/src/bridge-contract.ts.
// Kept inline for the same reason the runners keep their own alias check: this
// lib stays node-only with no flow-core dependency, and it guards every caller
// of the runners, not only requests that came through the contract validator.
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

// What `sf org display` reports as the username goes on a `sf` command line
// (as one argv element, never through a shell). It only has to be something
// that cannot be read as a flag or split into two arguments.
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

  // Same org. Without the username the runner could only name the alias again,
  // which is the gap this closes, so that is a refusal too.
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
