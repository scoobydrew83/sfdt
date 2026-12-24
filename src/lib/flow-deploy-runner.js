// Flow deploy runner — invoked by the bridge `deploy` handler so the
// extension's Flow Builder "Deploy" button completes a real round-trip.
//
// Wraps `sf project deploy start --metadata Flow:<name>` via execa. This is
// the "deploy what's already in the local force-app" path: the user is
// responsible for having pulled the flow into source first (via sfdt pull
// or sf project retrieve start). A future enhancement is "fetch from source
// org → write locally → deploy" so the user doesn't have to pull first,
// but that's more state to manage.

import { execa } from 'execa';
import { loadConfig } from './config.js';
import { verifyBrowserOrg } from './bridge/org-guard.js';

// Defence in depth: the bridge contract already validates targetOrg, but this
// runner is also reachable from the CLI and tests. Independent
// validation here forecloses flag-injection (--target-org "--garbage") for
// every caller, not just bridge-routed ones. Mirrors ORG_ALIAS_RE in
// packages/flow-core/src/bridge-contract.ts and the gui-server's
// /api/session/org check; kept inline so this lib stays node-only with no
// flow-core dependency.
const ORG_ALIAS_RE = /^[A-Za-z0-9@][A-Za-z0-9_.\-@]*$/;
const ORG_ALIAS_MAX_LEN = 80;
function assertValidTargetOrg(value) {
  if (typeof value !== 'string' || value.length === 0 || value.length > ORG_ALIAS_MAX_LEN || !ORG_ALIAS_RE.test(value)) {
    return {
      ok: false,
      error: `targetOrg "${value}" is not a valid Salesforce org alias`,
      code: 'REQUEST_INVALID',
    };
  }
  return null;
}

/**
 * Run a Flow deploy via sf CLI.
 *
 * @param {object} options
 * @param {string} options.flowApiName       Developer name of the Flow to deploy.
 * @param {string} [options.targetOrg]       Org alias. Defaults to config.defaultOrg.
 * @param {string} options.orgId             Id of the org open in the browser. The deploy
 *   runs only when the target org is that org (ORG_MISMATCH / ORG_UNVERIFIED otherwise).
 * @param {boolean} [options.validateOnly]   When true, runs --dry-run (check-only).
 * @param {number} [options.timeoutMs]       Defaults to 5 minutes — sf CLI deploys can be slow.
 * @returns {Promise<{
 *   ok: true,
 *   data: {
 *     status: string,
 *     deployId: string|null,
 *     summary: string,
 *     numberComponentsTotal: number,
 *     numberComponentErrors: number,
 *     numberTestsCompleted: number,
 *     componentFailures: Array<{ fullName: string, problem: string, problemType: string }>,
 *     stdout: string,   // '' after a successful deploy; else the first 4000 characters of sf's output
 *   },
 * } | {
 *   ok: false,
 *   error: string,
 *   code?: string,
 * }>}
 */
export async function runFlowDeploy(options) {
  const flowApiName = options?.flowApiName;
  if (!flowApiName || typeof flowApiName !== 'string') {
    return { ok: false, error: 'flowApiName is required', code: 'REQUEST_INVALID' };
  }
  if (!/^[A-Za-z][A-Za-z0-9_]*$/.test(flowApiName)) {
    return {
      ok: false,
      error: `flowApiName "${flowApiName}" is not a valid Salesforce developer name`,
      code: 'REQUEST_INVALID',
    };
  }

  let config;
  try {
    config = await loadConfig();
  } catch (err) {
    return {
      ok: false,
      error: `Not inside an sfdt project (no .sfdt/ found). ${err.message}`,
      code: 'INTERNAL_ERROR',
    };
  }
  const targetOrg = options.targetOrg ?? config.defaultOrg;
  if (!targetOrg) {
    return {
      ok: false,
      error: 'No targetOrg specified and config.defaultOrg is not set',
      code: 'REQUEST_INVALID',
    };
  }
  const orgErr = assertValidTargetOrg(targetOrg);
  if (orgErr) return orgErr;

  // The click came from a browser tab on one org; `targetOrg` is whatever the
  // project points at. Deploy only when they are the same org — a check-only
  // deploy included, since its result would describe the wrong org.
  const checked = await verifyBrowserOrg({
    targetOrg,
    browserOrgId: options.orgId,
    action: 'deployed',
  });
  if (!checked.ok) return checked;

  const args = [
    'project',
    'deploy',
    'start',
    '--metadata',
    `Flow:${flowApiName}`,
    '--target-org',
    // The username the check resolved `targetOrg` to, not the alias again: an
    // alias re-pointed since the check must not move the deploy (org-guard.js).
    checked.username,
    '--json',
    '--wait',
    '10',
  ];
  if (options.validateOnly) args.push('--dry-run');

  let result;
  try {
    result = await execa('sf', args, {
      cwd: config._projectRoot,
      timeout: options.timeoutMs ?? 5 * 60 * 1000,
      reject: false, // We parse the JSON regardless of exit code so failures still surface useful info.
    });
  } catch (err) {
    return {
      ok: false,
      error: `sf CLI invocation failed: ${err instanceof Error ? err.message : String(err)}`,
      code: 'INTERNAL_ERROR',
    };
  }

  let parsed;
  try {
    parsed = JSON.parse(result.stdout);
  } catch (err) {
    return {
      ok: false,
      error: `sf CLI returned non-JSON output (exit ${result.exitCode}). stdout: ${result.stdout?.slice(0, 500) ?? ''}; stderr: ${result.stderr?.slice(0, 200) ?? ''}; parse error: ${err.message}`,
      code: 'INTERNAL_ERROR',
    };
  }

  // `sf project deploy start --json` shape: { status, result: { ... } }
  // when successful. When it fails, result still carries the diagnostic
  // payload (deployId, details.componentFailures, etc.).
  const r = parsed?.result ?? {};
  const details = r.details ?? {};
  const failures = Array.isArray(details.componentFailures)
    ? details.componentFailures.map((f) => ({
        fullName: String(f.fullName ?? ''),
        problem: String(f.problem ?? ''),
        problemType: String(f.problemType ?? ''),
      }))
    : [];

  const status = r.status ?? (result.exitCode === 0 ? 'Succeeded' : 'Failed');
  const succeeded = status === 'Succeeded' || (result.exitCode === 0 && failures.length === 0);

  return {
    ok: true,
    data: {
      status,
      deployId: r.id ?? null,
      summary: succeeded
        ? `Flow "${flowApiName}" deployed to ${targetOrg}`
        : `Deploy ${status.toLowerCase()} for "${flowApiName}" on ${targetOrg}`,
      numberComponentsTotal: r.numberComponentsTotal ?? 0,
      numberComponentErrors: r.numberComponentErrors ?? failures.length,
      numberTestsCompleted: r.numberTestsCompleted ?? 0,
      componentFailures: failures,
      // The raw output names the instance (deployUrl), the deploying user's
      // record id and absolute local paths. After a success the fields above
      // say everything; after anything else its start is kept, because the
      // CLI's own error message is nowhere else.
      stdout: !succeeded && typeof result.stdout === 'string' ? result.stdout.slice(0, 4000) : '',
    },
  };
}
