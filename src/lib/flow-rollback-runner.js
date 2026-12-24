// Flow rollback runner — invoked by the bridge `rollback` handler.
//
// Salesforce represents the "active" version of a Flow via the
// FlowDefinition.Metadata.activeVersionNumber field. Changing this field
// activates / deactivates / rolls back without re-deploying any source:
//
//   - activeVersionNumber = N (N >= 1)  → version N is active
//   - activeVersionNumber = 0           → the Flow is deactivated (no active
//                                         version). This is what the
//                                         Tooling API expects when callers
//                                         pass toVersion=0 from the bridge.
//
// The implementation is two `sf` CLI calls:
//
//   1. `sf data query --use-tooling-api` to resolve FlowDefinition.Id from
//      its DeveloperName (the bridge gives us the developer name).
//   2. `sf data update record --use-tooling-api --sobject FlowDefinition
//      --record-id <id> --values "Metadata='{\"activeVersionNumber\":<n>}'"`
//      to write the new active version. The single quotes around the JSON
//      are part of the value: see the note at the call.
//
// Both are JSON-mode so we can parse exit codes + error payloads
// deterministically and bubble them back through the bridge contract.

import { execa } from 'execa';
import { verifyBrowserOrg } from './bridge/org-guard.js';
import { loadConfig } from './config.js';

const DEVELOPER_NAME_RE = /^[A-Za-z][A-Za-z0-9_]*$/;

// Defence in depth: the bridge contract already validates targetOrg, but this
// runner is also reachable from the CLI and tests. Mirrors
// ORG_ALIAS_RE in packages/flow-core/src/bridge-contract.ts.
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

// SOQL string-literal escape. SOQL only treats `\` and `'` as special inside
// single-quoted string literals — and backslash MUST be escaped first so the
// quote's escape isn't itself double-escaped on the second pass. Defense in
// depth: the caller is already gated by DEVELOPER_NAME_RE which forbids both
// characters, so this is structural correctness rather than exploit
// mitigation, but it satisfies the CodeQL string-escape rule too.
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

  // Activate / deactivate only in the org the user is looking at: the click
  // came from a browser tab on one org, `targetOrg` is whatever the project
  // points at. Checked before the lookup, so nothing is read from or written
  // to any other org.
  const checked = await verifyBrowserOrg({
    targetOrg,
    browserOrgId: options.orgId,
    action: 'changed',
  });
  if (!checked.ok) return checked;
  // Both `sf` calls below name the username the check resolved `targetOrg` to,
  // not the alias again: an alias re-pointed since the check must not move the
  // lookup or the update to another org (org-guard.js).
  const sfTargetOrg = checked.username;

  const timeout = options.timeoutMs ?? 60 * 1000;
  const cwd = config._projectRoot;

  // ─── Step 1: resolve FlowDefinition.Id + current active version. ─────────
  const queryArgs = [
    'data',
    'query',
    '--use-tooling-api',
    '-q',
    // ActiveVersion.VersionNumber (NOT LatestVersion.VersionNumber) — we need
    // the version that is currently active so the extension can render a
    // truthful "before → after" toast. After a prior rollback the latest
    // version may be higher than the active one (e.g. v3 active, v5 latest),
    // and reporting v5 as the pre-rollback baseline would silently corrupt
    // audit trails downstream.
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

  // A developer name is unique only within a namespace: a flow of the org and a
  // flow of a managed package can share it. The request does not say which one
  // was clicked, so guessing could stop the wrong flow.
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
  // Pre-rollback active version, surfaced back so the extension can show a
  // "before → after" message in the toast.
  const previousActiveVersion = definition.ActiveVersionId
    ? definition.ActiveVersion?.VersionNumber ?? null
    : null;

  // ─── Step 2: PATCH FlowDefinition.Metadata.activeVersionNumber. ──────────
  // The Metadata field of FlowDefinition is a complex value, so the org needs
  // an object, and `sf data update record --values` only makes one out of
  // JSON that is still JSON after its own quote handling: it treats paired
  // quote characters as delimiters and drops them. Bare
  // `Metadata={"activeVersionNumber":0}` therefore reaches the org as the
  // text `{activeVersionNumber:0}`, which it refuses ("Cannot deserialize
  // instance of complexvalue from VALUE_STRING value"). Inside single quotes
  // the double quotes survive and the value is parsed as JSON. Read from
  // plugin-data 5.1.32 (lib/dataUtils.js, Salesforce CLI 2.161.16); both
  // forms were tried against an org at API 68.0. execa passes this as one
  // argument, with no shell, so the single quotes arrive as written.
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
    // sf CLI sets status=1 on failure; the error message lives in
    // updateParsed.message or updateParsed.name.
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
