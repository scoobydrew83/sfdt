import { execa } from './exec.js';
import { verifyBrowserOrg } from './bridge/org-guard.js';
import { loadConfig } from './config.js';

const DEVELOPER_NAME_RE = /^[A-Za-z][A-Za-z0-9_]*$/;

// GUARD(test: test/lib/flow-rollback-runner.test.js::rejects a malformed targetOrg before invoking sf): an alias that starts with a dash would reach sf as an option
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

function escapeSoql(value) {
  return String(value).replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

/**
 * Run a Flow rollback / activate / deactivate via sf CLI.
 *
 * @param {object} options
 * @param {string} options.flowApiName     FlowDefinition.DeveloperName.
 * @param {number} options.toVersion       Target activeVersionNumber. >=1 activates that version. 0 deactivates.
 * @param {string} [options.targetOrg]     Org alias. Defaults to config.defaultOrg.
 * @param {string} options.orgId           Id of the org open in the browser. The flow is
 *   changed only when the target org is that org (ORG_MISMATCH / ORG_UNVERIFIED otherwise).
 * @param {number} [options.timeoutMs]     Defaults to 60s — Tooling API round-trip is fast.
 * @returns {Promise<{
 *   ok: true,
 *   data: {
 *     status: string,
 *     flowDefinitionId: string,
 *     // The version that was active BEFORE this rollback ran, sourced from
 *     // FlowDefinition.ActiveVersion.VersionNumber. null when the flow had
 *     // no active version (i.e. ActiveVersionId was null). Callers use this
 *     // for "before → after" UI messaging and audit logging — it is NOT the
 *     // latest version ever created (LatestVersion.VersionNumber).
 *     previousActiveVersion: number|null,
 *     newActiveVersion: number,
 *     summary: string,
 *   },
 * } | {
 *   ok: false,
 *   error: string,
 *   code?: string,
 * }>}
 */
export async function runFlowRollback(options) {
  const flowApiName = options?.flowApiName;
  if (!flowApiName || typeof flowApiName !== 'string') {
    return { ok: false, error: 'flowApiName is required', code: 'REQUEST_INVALID' };
  }
  if (!DEVELOPER_NAME_RE.test(flowApiName)) {
    return {
      ok: false,
      error: `flowApiName "${flowApiName}" is not a valid Salesforce developer name`,
      code: 'REQUEST_INVALID',
    };
  }

  const toVersion = options.toVersion;
  if (!Number.isInteger(toVersion) || toVersion < 0) {
    return {
      ok: false,
      error: 'toVersion must be a non-negative integer (0 deactivates)',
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

  // GUARD(test: test/lib/flow-rollback-runner.test.js::U151: refuses to deactivate with ORG_MISMATCH when the target org is another org): the click came from a tab on another org; nothing may change there
  const checked = await verifyBrowserOrg({
    targetOrg,
    browserOrgId: options.orgId,
    action: 'changed',
  });
  if (!checked.ok) return checked;
  // GUARD(test: test/lib/flow-rollback-runner.test.js::spawns the right two sf invocations in the right order): an alias re-pointed since the check would move the update to another org
  const sfTargetOrg = checked.username;

  const timeout = options.timeoutMs ?? 60 * 1000;
  const cwd = config._projectRoot;

  const queryArgs = [
    'data',
    'query',
    '--use-tooling-api',
    '-q',
    // GUARD(test: test/lib/flow-rollback-runner.test.js::asks for the active version, not the latest one): the newest version is often not the active one
    `SELECT Id, NamespacePrefix, ActiveVersionId, ActiveVersion.VersionNumber FROM FlowDefinition WHERE DeveloperName = '${escapeSoql(flowApiName)}' LIMIT 2`,
    '--target-org',
    sfTargetOrg,
    '--json',
  ];

  let queryResult;
  try {
    queryResult = await execa('sf', queryArgs, { cwd, timeout, reject: false });
  } catch (err) {
    return {
      ok: false,
      error: `sf CLI invocation failed during FlowDefinition lookup: ${err instanceof Error ? err.message : String(err)}`,
      code: 'INTERNAL_ERROR',
    };
  }

  let queryParsed;
  try {
    queryParsed = JSON.parse(queryResult.stdout);
  } catch (err) {
    return {
      ok: false,
      error: `sf CLI returned non-JSON output during FlowDefinition lookup (exit ${queryResult.exitCode}). parse error: ${err.message}`,
      code: 'INTERNAL_ERROR',
    };
  }

  const records = queryParsed?.result?.records ?? [];
  if (records.length === 0) {
    return {
      ok: false,
      error: `No FlowDefinition with DeveloperName "${flowApiName}" found in ${targetOrg}`,
      code: 'NOT_FOUND',
    };
  }

  // GUARD(test: test/lib/flow-rollback-runner.test.js::U150: changes nothing when the name fits a flow of the org and one of a managed): a managed flow can share the name; guessing could stop the wrong flow
  if (records.length > 1) {
    const names = records.map((r) => (r.NamespacePrefix ? `${r.NamespacePrefix}__${flowApiName}` : flowApiName));
    return {
      ok: false,
      error: `More than one flow in ${targetOrg} has the developer name "${flowApiName}" (${names.join(', ')}). Nothing was changed. Activate or deactivate it in Setup > Flows.`,
      code: 'REQUEST_INVALID',
    };
  }

  const definition = records[0];
  const flowDefinitionId = definition.Id;
  const previousActiveVersion = definition.ActiveVersionId
    ? definition.ActiveVersion?.VersionNumber ?? null
    : null;

  // GUARD(test: test/lib/flow-rollback-runner.test.js::U150: the update passes Metadata as JSON inside single quotes, as one argument): sf reads the value as JSON only inside single quotes
  const metadataValue = `Metadata='{"activeVersionNumber":${toVersion}}'`;
  const updateArgs = [
    'data',
    'update',
    'record',
    '--use-tooling-api',
    '--sobject',
    'FlowDefinition',
    '--record-id',
    flowDefinitionId,
    '--values',
    metadataValue,
    '--target-org',
    sfTargetOrg,
    '--json',
  ];

  let updateResult;
  try {
    updateResult = await execa('sf', updateArgs, { cwd, timeout, reject: false });
  } catch (err) {
    return {
      ok: false,
      error: `sf CLI invocation failed during FlowDefinition update: ${err instanceof Error ? err.message : String(err)}`,
      code: 'INTERNAL_ERROR',
    };
  }

  let updateParsed;
  try {
    updateParsed = JSON.parse(updateResult.stdout);
  } catch (err) {
    return {
      ok: false,
      error: `sf CLI returned non-JSON output during FlowDefinition update (exit ${updateResult.exitCode}). parse error: ${err.message}`,
      code: 'INTERNAL_ERROR',
    };
  }

  if (updateParsed.status !== 0 && updateParsed.status !== undefined) {
    const errMsg = updateParsed.message ?? updateParsed.name ?? 'unknown sf data update failure';
    return {
      ok: false,
      error: `FlowDefinition update failed: ${errMsg}`,
      code: 'INTERNAL_ERROR',
    };
  }

  const action = toVersion === 0 ? 'deactivated' : `set active to v${toVersion}`;
  return {
    ok: true,
    data: {
      status: 'Succeeded',
      flowDefinitionId,
      previousActiveVersion,
      newActiveVersion: toVersion,
      summary: `Flow "${flowApiName}" ${action} on ${targetOrg}`,
    },
  };
}
