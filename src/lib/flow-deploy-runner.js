import { execa } from './exec.js';
import { loadConfig } from './config.js';
import { verifyBrowserOrg } from './bridge/org-guard.js';

// GUARD(test: test/lib/flow-deploy-runner.test.js::rejects a malformed targetOrg before invoking sf): an alias that starts with a dash would reach sf as an option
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

  // GUARD(test: test/lib/flow-deploy-runner.test.js::U151: refuses with ORG_MISMATCH when the target org is another org, before any): the click came from a tab on another org; nothing may run there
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
    // GUARD(test: test/lib/flow-deploy-runner.test.js::spawns sf project deploy start with the right argv): an alias re-pointed since the check would move the deploy to another org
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
      // GUARD(test: test/lib/flow-deploy-runner.test.js::reads the failure from the JSON when sf exits non-zero): a failed deploy exits non-zero but its JSON holds the reason
      reject: false,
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
      // GUARD(test: test/lib/flow-deploy-runner.test.js::a successful deploy does not forward the raw sf output, which names the): the raw output names the instance, the user and local paths
      stdout: !succeeded && typeof result.stdout === 'string' ? result.stdout.slice(0, 4000) : '',
    },
  };
}
