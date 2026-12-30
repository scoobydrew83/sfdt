import { execa } from './exec.js';

/**
 * The orgs the Salesforce CLI is signed in to, without their secrets.
 *
 * `sf org list --json` returns an access token, client id and instance URL for
 * every org. Only the fields below leave this function, and an error never
 * quotes what sf printed: execa puts stdout, and so the tokens, in `err.message`.
 *
 * `kind` says how sf lists the org. It is for display: whether a change needs
 * the person's confirmation is decided by `isProductionOrg()` alone.
 *
 * @param {{ cwd?: string }} [options] the project whose default org `isDefault` tells
 * @returns {Promise<Array<{alias: string|null, username: string, kind: 'sandbox'|'scratch'|'other',
 *   isDefault: boolean, isDevHub: boolean, expirationDate: string|null, isExpired: boolean,
 *   tracksSource: boolean|null}>>} `tracksSource` is null when sf has not recorded it for the org
 */
export async function listOrgs({ cwd } = {}) {
  let stdout;
  let failed = false;
  try {
    ({ stdout } = await execa('sf', ['org', 'list', '--json', '--skip-connection-status'], { timeout: 60_000, ...(cwd && { cwd }) }));
  } catch (err) {
    if (err.code === 'ENOENT') throw new Error('sf org list failed: the Salesforce CLI (sf) was not found');
    failed = true;
    stdout = err.stdout;
  }
  const parsed = safeParse(stdout);
  if (failed || !parsed?.result || typeof parsed.result !== 'object') {
    const reason = typeof parsed?.message === 'string' && parsed.message ? parsed.message : 'no readable answer';
    throw new Error(`sf org list failed: ${reason}`);
  }

  // GUARD(test: test/lib/org-list.test.js::keeps what an earlier group said about an org that is listed again): an org is listed in several groups that each know a part
  const byUsername = new Map();
  for (const [group, rows] of Object.entries(parsed.result)) {
    if (!Array.isArray(rows)) continue;
    for (const o of rows) {
      if (!o?.username) continue;
      const seen = byUsername.get(o.username);
      const kind = group === 'scratchOrgs' ? 'scratch' : o.isSandbox === true ? 'sandbox' : (seen?.kind ?? 'other');
      byUsername.set(o.username, {
        alias: o.alias || seen?.alias || null,
        username: o.username,
        kind,
        isDefault: o.isDefaultUsername === true || seen?.isDefault === true,
        isDevHub: o.isDevHub === true || seen?.isDevHub === true,
        expirationDate: o.expirationDate ?? seen?.expirationDate ?? null,
        isExpired: o.isExpired === true || seen?.isExpired === true,
        tracksSource: typeof o.tracksSource === 'boolean' ? o.tracksSource : (seen?.tracksSource ?? null),
      });
    }
  }
  return [...byUsername.values()];
}

function safeParse(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}
