import { readSandboxStatus } from './org-session.js';

/**
 * Facts about a target org that a command needs before it is allowed to change
 * anything.
 *
 * `detectIsProd` was written for `src/commands/deploy.js`, where it only ever
 * chose a test level — it never blocked, prompted, or warned. Promoted here
 * unchanged in behaviour so the write commands can use the same judgement, and
 * so there is one place to fix if the detection is ever wrong.
 */

/**
 * Is this org production?
 *
 * The org is asked (`Organization.IsSandbox`, see `readSandboxStatus` in
 * org-session.js): a sandbox and a scratch org answer `true` and are not
 * production.
 *
 * **Fails safe to production.** Only that literal `true` makes an org a
 * sandbox. An org that answers `false`, one that cannot be asked (not signed
 * in, no network, no answer in time) and one that gives an answer that cannot
 * be read are all production: reading "could not tell" as "not production"
 * would drop the guard on exactly the orgs where it matters most.
 *
 * @param {string} orgAlias
 * @param {object} [options]
 * @param {(message: string) => unknown} [options.onUnknown] called, and awaited,
 *   with one sentence when the org could not be asked or its answer could not be
 *   read: the caller decides where to show it. Not called for an org that answered.
 * @param {boolean} [options.fresh] ask the org again instead of using an answer kept
 *   from earlier in this process
 * @returns {Promise<boolean>}
 */
export async function isProductionOrg(orgAlias, { onUnknown, fresh = false } = {}) {
  const status = await sandboxStatus(orgAlias, { fresh });
  if (!status.known && onUnknown) {
    await onUnknown(`Could not tell whether "${orgAlias}" is a sandbox (${status.reason}). Treating it as production.`);
  }
  return !status.isSandbox;
}

/** `readSandboxStatus`, which does not throw; should it ever, that is "could not tell" too. */
async function sandboxStatus(orgAlias, options) {
  try {
    return await readSandboxStatus(orgAlias, options);
  } catch (err) {
    return { isSandbox: false, known: false, reason: err?.message || 'the lookup failed' };
  }
}

/**
 * Refuse an org-changing command against production unless it was asked for.
 *
 * Deliberately a hard refusal rather than a prompt: the commands that call this
 * run in CI as often as at a terminal, and a prompt in CI is either a hang or an
 * auto-yes. `--production` is a decision the caller records in their command
 * line, which is also what makes it visible in a CI diff.
 *
 * @param {string} orgAlias
 * @param {object} options - the command's parsed options (`--production`)
 * @param {string} what - what is about to change, named in the error
 */
export async function guardProduction(orgAlias, options, what) {
  if (options.production) return { isProduction: await isProductionOrg(orgAlias), acknowledged: true };
  const status = await sandboxStatus(orgAlias);
  if (!status.isSandbox) {
    const err = new Error(
      status.known
        ? `"${orgAlias}" is a production org (it says it is not a sandbox) and this would ${what}. ` +
          `Re-run with --production to confirm.`
        : `Could not tell whether "${orgAlias}" is a sandbox (${status.reason}), so it is treated as ` +
          `production, and this would ${what}. Re-run with --production to confirm.`,
    );
    err.exitCode = 1;
    throw err;
  }
  return { isProduction: false, acknowledged: false };
}
