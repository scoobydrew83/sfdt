import { query, rawQuery } from './org-query.js';
import { detectTriggerConflicts, flowApiName, placeUnreadFlows, buildSubflowGraph, buildFlowMap } from '@sfdt/flow-core';
import { runFlowQuality } from './flow-quality.js';

const METADATA_FETCH_CONCURRENCY = 5;
const ORG_ALIAS_RE = /^[A-Za-z0-9@][A-Za-z0-9_.\-@]*$/;
const ORG_ALIAS_MAX_LEN = 80;

function assertValidOrgAlias(orgAlias) {
  if (
    typeof orgAlias !== 'string' ||
    orgAlias.length === 0 ||
    orgAlias.length > ORG_ALIAS_MAX_LEN ||
    !ORG_ALIAS_RE.test(orgAlias)
  ) {
    throw new Error(`Invalid org alias: "${orgAlias}"`);
  }
}

async function toolingQuery(orgAlias, soql) {
  assertValidOrgAlias(orgAlias);
  return query(orgAlias, soql, { tooling: true });
}

function escapeSoqlString(value) {
  return String(value).replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

export async function listFlowDefinitions(orgAlias) {
  const soql =
    'SELECT Id, DeveloperName, NamespacePrefix, ActiveVersionId FROM FlowDefinition ' +
    'WHERE ActiveVersionId != null ORDER BY DeveloperName ASC';
  return toolingQuery(orgAlias, soql);
}

export async function fetchActiveVersion(orgAlias, activeVersionId) {
  const soql =
    'SELECT Id, MasterLabel, Description, Status, VersionNumber, LastModifiedDate, Metadata ' +
    `FROM Flow WHERE Id = '${escapeSoqlString(activeVersionId)}'`;
  const records = await toolingQuery(orgAlias, soql);
  return records[0] ?? null;
}

async function inParallel(items, concurrency, worker) {
  const queue = [...items];
  const runners = Array.from({ length: Math.min(concurrency, queue.length) }, async () => {
    while (queue.length > 0) {
      const next = queue.shift();
      if (next === undefined) return;
      await worker(next);
    }
  });
  await Promise.all(runners);
}

/**
 * The message for an active version that the org returned without its
 * Metadata (or did not return at all). The flow was not read, so callers
 * record it in `errors` rather than dropping it.
 */
function missingMetadataMessage(record) {
  return record
    ? 'The active version came back without metadata'
    : 'The active version was not returned by the org';
}

export async function runFlowScan(orgAlias, currentApiVersion) {
  const definitions = await listFlowDefinitions(orgAlias);
  const reports = [];
  const errors = [];

  await inParallel(definitions, METADATA_FETCH_CONCURRENCY, async (def) => {
    try {
      const record = await fetchActiveVersion(orgAlias, def.ActiveVersionId);
      if (!record?.Metadata) throw new Error(missingMetadataMessage(record));

      const { meta, summary, issueFamilies } = runFlowQuality(record.Metadata, {
        flowVersionId: record.Id,
        flowApiName: def.DeveloperName,
        currentApiVersion,
      });

      reports.push({
        flowDefinitionId: def.Id,
        flowVersionId: record.Id,
        developerName: def.DeveloperName,
        label: record.MasterLabel ?? def.DeveloperName,
        flowType: meta.flowType,
        apiVersion: meta.apiVersion,
        status: meta.status,
        overallScore: summary.overallScore,
        rating: summary.rating,
        severityCounts: summary.severityCounts,
        categoryCounts: summary.categoryCounts,
        issueFamilyCount: issueFamilies.length,
        issueFamilies,
      });
    } catch (err) {
      errors.push({
        flowDefinitionId: def.Id,
        developerName: def.DeveloperName,
        message: err instanceof Error ? err.message : String(err),
      });
    }
  });

  reports.sort((a, b) => a.overallScore - b.overallScore);

  return {
    timestamp: new Date().toISOString(),
    org: orgAlias,
    totalFlows: reports.length,
    totalErrors: errors.length,
    averageScore:
      reports.length > 0
        ? Math.round(reports.reduce((sum, r) => sum + r.overallScore, 0) / reports.length)
        : null,
    reports,
    errors,
  };
}

const RECORD_TRIGGERED_VIEW_SOQL =
  'SELECT ApiName, NamespacePrefix, Label, TriggerType, RecordTriggerType, TriggerObjectOrEvent.QualifiedApiName, ' +
  'TriggerObjectOrEventLabel, TriggerOrder, ActiveVersionId ' +
  "FROM FlowDefinitionView WHERE IsActive = true AND TriggerType IN ('RecordBeforeSave', 'RecordAfterSave', 'RecordBeforeDelete')";

/**
 * Overlapping record-triggered flows, with each group's order. A flow whose
 * definition cannot be read (typically one from a managed package) is recorded
 * in `errors` and placed from its FlowDefinitionView row instead; one that
 * cannot be placed either is named in `unplacedFlows`. Flows are named by their
 * full API name, with the namespace.
 */
export async function runFlowConflicts(orgAlias) {
  const definitions = await listFlowDefinitions(orgAlias);
  const read = [];
  const unread = [];
  const errors = [];

  await inParallel(definitions, METADATA_FETCH_CONCURRENCY, async (def) => {
    const apiName = flowApiName(def.DeveloperName, def.NamespacePrefix);
    try {
      const record = await fetchActiveVersion(orgAlias, def.ActiveVersionId);
      if (!record?.Metadata) throw new Error(missingMetadataMessage(record));
      read.push({ flowId: apiName, label: record.MasterLabel ?? apiName, metadata: record.Metadata });
    } catch (err) {
      unread.push({ flowId: apiName, activeVersionId: def.ActiveVersionId });
      errors.push({
        flowDefinitionId: def.Id,
        developerName: def.DeveloperName,
        apiName,
        message: err instanceof Error ? err.message : String(err),
      });
    }
  });

  let placed = { candidates: [], unplaced: [] };
  if (unread.length > 0) {
    let rows = null;
    try {
      rows = await query(orgAlias, RECORD_TRIGGERED_VIEW_SOQL, { strict: true });
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      errors.push({
        flowDefinitionId: null,
        developerName: null,
        message: `FlowDefinitionView could not be read: ${reason}`,
      });
    }
    placed = placeUnreadFlows(unread, rows);
  }

  const groups = detectTriggerConflicts([...read, ...placed.candidates]);

  return {
    timestamp: new Date().toISOString(),
    org: orgAlias,
    totalGroups: groups.length,
    flaggedGroups: groups.filter((g) => g.flagged).length,
    totalFlowsInConflicts: groups.reduce((n, g) => n + g.flows.length, 0),
    groups,
    unplacedFlows: placed.unplaced,
    errors,
  };
}

export async function runFlowGraph(orgAlias) {
  const definitions = await listFlowDefinitions(orgAlias);
  const candidates = [];
  const errors = [];

  await inParallel(definitions, METADATA_FETCH_CONCURRENCY, async (def) => {
    try {
      const record = await fetchActiveVersion(orgAlias, def.ActiveVersionId);
      if (!record?.Metadata) return;
      candidates.push({
        id: def.DeveloperName,
        label: record.MasterLabel ?? def.DeveloperName,
        metadata: record.Metadata,
      });
    } catch (err) {
      errors.push({
        flowDefinitionId: def.Id,
        developerName: def.DeveloperName,
        message: err instanceof Error ? err.message : String(err),
      });
    }
  });

  const graph = buildSubflowGraph(candidates);

  // Compile Mermaid flowchart string
  const mermaidLines = ['flowchart TD'];
  const nodesMap = {};
  
  for (const [id, node] of graph.nodes.entries()) {
    // Escape backslashes before quotes so a label like `a\` can't break the
    // Mermaid `["..."]` string (CodeQL: incomplete string escaping).
    const cleanLabel = (node.label ?? id).replace(/\\/g, '\\\\').replace(/"/g, '\\"');
    mermaidLines.push(`  ${id}["${cleanLabel}"]`);
    nodesMap[id] = {
      id: node.id,
      label: node.label,
      outgoing: node.outgoing,
      incoming: node.incoming,
      maxDepth: graph.maxDepth.get(id) ?? 0,
      inCycle: graph.cycles.some(c => c.members.includes(id)),
    };
  }

  for (const [id, node] of graph.nodes.entries()) {
    for (const edge of node.outgoing) {
      if (edge.missing) {
        mermaidLines.push(`  ${id} -.-> ${edge.id}:::missing`);
      } else {
        mermaidLines.push(`  ${id} --> ${edge.id}`);
      }
    }
  }

  if (graph.cycles.length > 0) {
    const cycleNodes = new Set(graph.cycles.flatMap(c => c.members));
    for (const cycleNode of cycleNodes) {
      mermaidLines.push(`  style ${cycleNode} stroke:#ff0000,stroke-width:2px;`);
    }
  }

  mermaidLines.push('  classDef missing stroke:#ff3333,stroke-dasharray: 5 5;');

  return {
    timestamp: new Date().toISOString(),
    org: orgAlias,
    nodes: nodesMap,
    cycles: graph.cycles.map(c => c.members),
    unresolvedReferences: graph.unresolvedReferences,
    mermaid: mermaidLines.join('\n'),
    errors,
  };
}

function errorMessage(err) {
  return err instanceof Error ? err.message : String(err);
}

/**
 * A Tooling query that also says whether every row came back. `sf data query`
 * stops at its record cap (`org-max-query-limit`, 50,000 by default) and only
 * warns on stderr; `totalSize` still holds the full count, so compare.
 */
async function toolingQueryAll(orgAlias, soql) {
  assertValidOrgAlias(orgAlias);
  const { records, totalSize } = await rawQuery(orgAlias, soql, { tooling: true });
  return { records, complete: totalSize <= records.length, totalSize };
}

function cutOffMessage(read, total) {
  return (
    `Read ${read} of ${total} rows: the Salesforce CLI stopped at its record limit ` +
    '(raise org-max-query-limit or SF_ORG_MAX_QUERY_LIMIT to read them all)'
  );
}

const RESULT_FIELDS =
  'FlowDefinitionId, FlowDefinition.DeveloperName, FlowTest.DeveloperName, Result, TestStartDateTime';
// No LIMIT: newest first, so if the CLI's record cap cuts the list it keeps
// the latest run of every test it reaches, and the cut is reported.
const resultQuery = (fields) => `SELECT ${fields} FROM FlowTestResult ORDER BY TestStartDateTime DESC`;
const VERSION_LOOKUP_CHUNK = 200;

/**
 * The Flow version (definition and version number) behind each id: coverage
 * rows point at the version a run wrote them for, which is an obsolete one
 * once a newer version is activated. Returns the rows, or null when they
 * could not be read (the error goes in `errors`).
 */
async function readFlowVersions(orgAlias, ids, errors) {
  const rows = [];
  try {
    for (let i = 0; i < ids.length; i += VERSION_LOOKUP_CHUNK) {
      const list = ids
        .slice(i, i + VERSION_LOOKUP_CHUNK)
        .map((id) => `'${escapeSoqlString(id)}'`)
        .join(', ');
      rows.push(...(await toolingQuery(orgAlias, `SELECT Id, DefinitionId, VersionNumber FROM Flow WHERE Id IN (${list})`)));
    }
    return rows;
  } catch (err) {
    errors.push({
      source: 'Flow',
      message: `The versions behind coverage rows on no active version could not be read: ${errorMessage(err)}`,
    });
    return null;
  }
}

/**
 * Read what `buildFlowMap` needs to say whether flows have Flow tests and
 * coverage: every FlowTest with the flow it tests (Metadata.flowApiName),
 * FlowTestResult rows with the version each ran on, FlowTestCoverage /
 * FlowElementTestCoverage rows, and the Flow version behind coverage rows that
 * point at no active version. `activeVersionIds` are the active versions the
 * map covers. Returns `{ testData, errors }`. Nothing that failed to read is
 * passed on as empty: `testData` is null when the tests cannot be listed in
 * full, a test whose record cannot be read goes in `unresolvedTests`, a query
 * that failed passes null, and a cut-off result list is marked incomplete, so
 * the map reports "unknown" and never "no tests" or "never run".
 */
async function readFlowTestData(orgAlias, activeVersionIds = new Set()) {
  const errors = [];
  let testRows;
  try {
    const list = await toolingQueryAll(orgAlias, 'SELECT Id, DeveloperName FROM FlowTest ORDER BY DeveloperName ASC');
    if (!list.complete) {
      return {
        testData: null,
        errors: [{ source: 'FlowTest', message: cutOffMessage(list.records.length, list.totalSize) }],
      };
    }
    testRows = list.records;
  } catch (err) {
    return { testData: null, errors: [{ source: 'FlowTest', message: errorMessage(err) }] };
  }

  // One query per test. Salesforce's Tooling API is known to refuse a query
  // that selects Metadata and may return more than one row ("the query
  // qualifications must specify no more than one row for retrieval"). The
  // org this was tried on did accept a three-row Metadata query on FlowTest
  // (seen in the org check, not in the saved captures), but one org
  // and three rows do not show it is safe for every org and test count, so the
  // single-row read stays.
  const tests = [];
  const unresolvedTests = [];
  await inParallel(testRows, METADATA_FETCH_CONCURRENCY, async (row) => {
    try {
      const [record] = await toolingQuery(
        orgAlias,
        `SELECT Id, DeveloperName, Metadata FROM FlowTest WHERE Id = '${escapeSoqlString(row.Id)}'`,
      );
      const flowApiName = record?.Metadata?.flowApiName;
      if (typeof flowApiName !== 'string' || !flowApiName) {
        throw new Error(
          record
            ? 'The Flow test came back without Metadata.flowApiName, so the flow it tests is unknown'
            : 'The Flow test was not returned by the org',
        );
      }
      tests.push({ testName: row.DeveloperName, flowApiName });
    } catch (err) {
      unresolvedTests.push(row.DeveloperName);
      errors.push({ source: 'FlowTest', developerName: row.DeveloperName, message: errorMessage(err) });
    }
  });

  const optional = async (source, soql) => {
    try {
      const read = await toolingQueryAll(orgAlias, soql);
      if (!read.complete) errors.push({ source, message: cutOffMessage(read.records.length, read.totalSize) });
      return read;
    } catch (err) {
      errors.push({ source, message: errorMessage(err) });
      return null;
    }
  };
  // FlowVersionNumber says which version each run tested. The bundled
  // Salesforce type definitions list it on FlowTestResult; should an org
  // refuse it, the rows are read without it and their version is unknown.
  const readResults = async () => {
    let first;
    try {
      first = await toolingQueryAll(orgAlias, resultQuery(`${RESULT_FIELDS}, FlowVersionNumber`));
    } catch (err) {
      const read = await optional('FlowTestResult', resultQuery(RESULT_FIELDS));
      if (read) {
        errors.push({
          source: 'FlowTestResult',
          message:
            `FlowVersionNumber could not be read (${errorMessage(err)}), ` +
            'so the version each test result ran on is unknown',
        });
      }
      return read;
    }
    if (!first.complete) {
      errors.push({ source: 'FlowTestResult', message: cutOffMessage(first.records.length, first.totalSize) });
    }
    return first;
  };
  const [results, coverage, elementCoverage] = await Promise.all([
    readResults(),
    optional('FlowTestCoverage', 'SELECT FlowVersionId, NumElementsCovered, NumElementsNotCovered FROM FlowTestCoverage'),
    optional('FlowElementTestCoverage', 'SELECT FlowVersionId, ElementName FROM FlowElementTestCoverage'),
  ]);

  // Partial coverage rows could understate coverage: treat them as unread.
  const coverageRows = coverage?.complete ? coverage.records : null;
  const otherVersionIds = [
    ...new Set(
      (coverageRows ?? [])
        .map((r) => r.FlowVersionId)
        .filter((id) => typeof id === 'string' && id && !activeVersionIds.has(id)),
    ),
  ];
  const coverageVersions = otherVersionIds.length > 0 ? await readFlowVersions(orgAlias, otherVersionIds, errors) : [];

  return {
    testData: {
      tests,
      unresolvedTests,
      results: results ? results.records : null,
      resultsComplete: results ? results.complete : false,
      coverage: coverageRows,
      elementCoverage: elementCoverage?.complete ? elementCoverage.records : null,
      coverageVersions,
    },
    errors,
  };
}

/**
 * The org's time zone (Organization.TimeZoneSidKey), which every
 * schedule-triggered flow runs in: Salesforce Help bases the start time on the
 * org's default time zone. In the org check (not in the saved captures) the
 * org also refused `timeZoneSidKey` on a schedule-triggered flow, and the
 * activating user's zone did not count.
 * Organization is a data object, not a Tooling one. Returns
 * `{ timeZone, error }`; timeZone is null when unread.
 */
async function readOrgTimeZone(orgAlias) {
  try {
    const [org] = await query(orgAlias, 'SELECT TimeZoneSidKey FROM Organization');
    const timeZone = typeof org?.TimeZoneSidKey === 'string' && org.TimeZoneSidKey ? org.TimeZoneSidKey : null;
    return timeZone
      ? { timeZone, error: null }
      : { timeZone: null, error: { source: 'Organization', message: 'The org returned no TimeZoneSidKey' } };
  } catch (err) {
    return { timeZone: null, error: { source: 'Organization', message: errorMessage(err) } };
  }
}

function needsOrgTimeZone(candidates) {
  return candidates.some((c) => c.metadata?.start?.triggerType === 'Scheduled');
}

/**
 * `sfdt flow map`: record-triggered flows per object and timing with their
 * trigger order, schedule-triggered flows with their next run, and whether
 * each active flow has Flow tests and element coverage.
 */
export async function runFlowMap(orgAlias, { now = new Date() } = {}) {
  assertValidOrgAlias(orgAlias);
  const definitions = await listFlowDefinitions(orgAlias);
  const candidates = [];
  const errors = [];

  await inParallel(definitions, METADATA_FETCH_CONCURRENCY, async (def) => {
    const apiName = flowApiName(def.DeveloperName, def.NamespacePrefix);
    try {
      const record = await fetchActiveVersion(orgAlias, def.ActiveVersionId);
      if (!record?.Metadata) throw new Error(missingMetadataMessage(record));
      candidates.push({
        developerName: def.DeveloperName,
        apiName,
        label: record.MasterLabel ?? def.DeveloperName,
        flowDefinitionId: def.Id,
        flowVersionId: record.Id,
        versionNumber: typeof record.VersionNumber === 'number' ? record.VersionNumber : null,
        metadata: record.Metadata,
      });
    } catch (err) {
      errors.push({
        source: 'Flow',
        flowDefinitionId: def.Id,
        developerName: def.DeveloperName,
        apiName,
        message: errorMessage(err),
      });
    }
  });

  const activeVersionIds = new Set(definitions.map((d) => d.ActiveVersionId).filter(Boolean));
  const { testData, errors: testErrors } = await readFlowTestData(orgAlias, activeVersionIds);
  let orgTimeZone = null;
  if (needsOrgTimeZone(candidates)) {
    const read = await readOrgTimeZone(orgAlias);
    orgTimeZone = read.timeZone;
    if (read.error) errors.push(read.error);
  }
  const map = buildFlowMap(candidates, testData, now, { orgTimeZone });
  for (const f of map.scheduled) {
    if (f.nextRunStatus === 'unknown') {
      errors.push({ source: 'Schedule', developerName: f.developerName, message: f.nextRunUnknownReason });
    }
  }

  return {
    timestamp: now.toISOString(),
    org: orgAlias,
    ...map,
    errors: [...errors, ...testErrors],
  };
}

