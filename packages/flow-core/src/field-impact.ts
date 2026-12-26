import {
  extractFieldWrites,
  filterFieldWrites,
  FIELD_WRITE_KIND_LABELS,
  type FlowFieldWrite,
} from './field-writes.js';
import { escapeSoql, groupByType, type DependencyGroup } from './dependencies.js';

export type FieldImpactStatus = 'confirmed' | 'inferred';

export type FieldImpactSourceType = 'Flow' | 'WorkflowFieldUpdate' | 'ApexTrigger' | 'ApexClass';

/** Display label + ordering weight per source type. */
const SOURCE_TYPES: Record<FieldImpactSourceType, { label: string; order: number }> = {
  Flow: { label: 'Flow', order: 0 },
  WorkflowFieldUpdate: { label: 'Workflow Field Update', order: 1 },
  ApexTrigger: { label: 'Apex Trigger', order: 2 },
  ApexClass: { label: 'Apex Class', order: 3 },
};

/** Human sentence explaining each status — rendered verbatim in the legend. */
export const STATUS_LEGEND: Record<FieldImpactStatus, string> = {
  confirmed: 'the metadata states this write',
  inferred: 'a best-effort signal — not proof of a write',
};

export interface FlowCandidate {
  /** Tooling `Flow.Id` (the version) — what Flow Builder opens. */
  versionId: string;
  /** Flow API name (`Definition.DeveloperName`). */
  apiName: string;
  /** Display label (`MasterLabel`); falls back to the API name. */
  label?: string | null;
  /** Active / Obsolete / Draft — shown so an obsolete hit is obvious. */
  status?: string | null;
  /**
   * Tooling `Flow.Metadata`. `null` means the flow was NOT analysed — over the
   * scan cap, the metadata fetch threw, or the row came back with no `Metadata`.
   * Such a flow can never be a `confirmed` row; whether it is an `inferred` row
   * or no row at all depends on `discovery` (see below).
   */
  metadata: Parameters<typeof extractFieldWrites>[0];
  /**
   * HOW this candidate was found, which decides how much benefit of the doubt a
   * write gets:
   *
   * - `dependency` (default) — `MetadataComponentDependency` says this flow
   *   references the field. A write we cannot bind to an object is still a real
   *   lead, so it is kept and labelled `inferred`; so is a flow whose metadata
   *   could not be read, because the reference itself is established.
   * - `broad-scan` — the flow came from an untargeted sweep (no dependency edge
   *   exists, e.g. for a standard field). There is NO evidence this flow touches
   *   the field at all, so an unbindable write would be a pure NAME collision:
   *   a flow assigning `Status` into an untyped wrapper would be reported as
   *   writing your object's `Status`. Those writes are dropped, not downgraded —
   *   only writes bound to the queried object in the flow's own metadata count.
   *   For the same reason a flow whose metadata could not be read produces NO
   *   row: with neither an edge nor metadata there is nothing to report, and a
   *   row would assert a reference that was never established. Both drops are
   *   disclosed as scope notes by the feature, never silent.
   */
  discovery?: 'dependency' | 'broad-scan';
}

export interface WorkflowFieldUpdateCandidate {
  id: string;
  /** Developer name. */
  name: string;
  label?: string | null;
  /** Target object, taken from the `Object.UpdateName` prefix of `FullName`. */
  object?: string | null;
  /** Target field from its `Metadata.field`; `null` when unread. */
  field: string | null;
  /** Metadata could not be read for this update (skipped or failed). */
  unresolved?: boolean;
}

export interface ApexSearchHit {
  id: string;
  name: string;
  type: 'ApexClass' | 'ApexTrigger';
}

export interface FieldImpactInput {
  object: string;
  field: string;
  /** Lightning origin used to build open links, e.g. `https://acme.lightning.force.com`. */
  origin: string;
  flows?: readonly FlowCandidate[];
  workflowFieldUpdates?: readonly WorkflowFieldUpdateCandidate[];
  apexHits?: readonly ApexSearchHit[];
  /** Scope caveats to surface as a notice (what was not scanned, and why). */
  notes?: readonly string[];
}

export interface FieldImpactRow {
  sourceType: FieldImpactSourceType;
  /** Display label for the source type ("Flow", "Apex Class", …). */
  typeLabel: string;
  /** API name of the component. */
  name: string;
  /** Display label (falls back to the API name). */
  label: string;
  status: FieldImpactStatus;
  /** Why the row is here — the evidence, or what the inference rests on. */
  detail: string;
  /** Open link, or `null` when one cannot be built. */
  url: string | null;
}

export interface FieldImpactVM {
  object: string;
  field: string;
  /** WRITERS — components that change this field's value. */
  rows: FieldImpactRow[];
  counts: { confirmed: number; inferred: number; total: number };
  /**
   * OTHER REFERENCES — components that mention the field without writing it:
   * validation rules, page layouts, reports, email templates, list views,
   * formula fields, and anything else Salesforce records a dependency edge for.
   *
   * Deliberately a SEPARATE list from `rows`, not merged into it. "What writes
   * this field" and "where does this field appear" are different questions with
   * different consequences — a competitor that answers only the second will tell
   * you a validation rule "uses" the field, which is true and useless when you
   * are trying to work out what changed a value. Keeping them apart is what
   * lets one command answer both without either answer contaminating the other.
   *
   * Every entry here is an edge Salesforce itself recorded, so the REFERENCE is
   * confirmed. That says nothing about whether the component writes the field —
   * by construction, the writers are in `rows`.
   */
  references: DependencyGroup[];
  referenceCount: number;
  notes: string[];
}

function trimOrigin(origin: string): string {
  return origin.replace(/\/+$/, '');
}

/**
 * Flow Builder URL for a flow VERSION id (same shape flow-trigger-explorer uses).
 *
 * An empty `origin` yields null rather than a root-relative path: a headless
 * caller (the CLI, an MCP tool) may not know the org's host, and `/builder_…`
 * printed in a terminal is a broken link wearing the shape of a real one.
 */
export function flowBuilderUrl(origin: string, versionId: string): string | null {
  if (!origin || !versionId) return null;
  return `${trimOrigin(origin)}/builder_platform_interaction/flowBuilder.app?flowId=${encodeURIComponent(versionId)}`;
}

/** Setup deep link for a component id under a Setup node (`address=/<id>`). Empty origin ⇒ null. */
export function setupRecordUrl(origin: string, node: string, id: string): string | null {
  if (!origin || !id) return null;
  return `${trimOrigin(origin)}/lightning/setup/${node}/page?address=${encodeURIComponent(`/${id}`)}`;
}

const eq = (a: string | null | undefined, b: string | null | undefined): boolean =>
  (a ?? '').trim().toLowerCase() === (b ?? '').trim().toLowerCase();

/** Summarise one flow's matching writes into a single row detail string. */
function describeFlowWrites(writes: readonly FlowFieldWrite[]): string {
  return writes
    .map((w) => {
      const kind = FIELD_WRITE_KIND_LABELS[w.kind];
      const where = w.elementLabel || w.elementName || '(unnamed element)';
      const scope = w.object ? '' : ' (object could not be bound)';
      return `${kind} "${where}"${scope}`;
    })
    .join(', ');
}

function flowRow(
  candidate: FlowCandidate,
  input: FieldImpactInput,
): FieldImpactRow | null {
  const label = (candidate.label ?? '').trim() || candidate.apiName;
  const url = flowBuilderUrl(input.origin, candidate.versionId);
  const statusSuffix = candidate.status ? ` · ${candidate.status}` : '';

  // GUARD(test: packages/flow-core/test/field-impact.test.ts::an unreadable flow is a lead only when a dependency edge links it to the field): nothing links this flow to the field, so it is no lead
  if (candidate.metadata == null) {
    if (candidate.discovery === 'broad-scan') return null;
    return {
      sourceType: 'Flow',
      typeLabel: SOURCE_TYPES.Flow.label,
      name: candidate.apiName,
      label,
      status: 'inferred',
      detail: `References this field, but its metadata was not analysed${statusSuffix}`,
      url,
    };
  }

  // GUARD(test: packages/flow-core/test/field-impact.test.ts::a write to an unknown object counts only when a dependency edge links the flow): without an edge an unbound write is only a name that matches
  const broadScan = candidate.discovery === 'broad-scan';
  const matches = filterFieldWrites(extractFieldWrites(candidate.metadata), {
    field: input.field,
    object: input.object,
    requireResolvedObject: broadScan,
  });
  // GUARD(test: packages/flow-core/test/field-impact.test.ts::a linked flow that writes nothing): a flow that only reads the field is not a writer
  if (matches.length === 0) return null;

  const confirmed = matches.some((w) => w.status === 'confirmed');
  return {
    sourceType: 'Flow',
    typeLabel: SOURCE_TYPES.Flow.label,
    name: candidate.apiName,
    label,
    status: confirmed ? 'confirmed' : 'inferred',
    detail: `${describeFlowWrites(matches)}${statusSuffix}`,
    url,
  };
}

function workflowRow(
  candidate: WorkflowFieldUpdateCandidate,
  input: FieldImpactInput,
): FieldImpactRow | null {
  if (candidate.object && !eq(candidate.object, input.object)) return null;
  const label = (candidate.label ?? '').trim() || candidate.name;
  const url = setupRecordUrl(input.origin, 'WorkflowFieldUpdates', candidate.id);

  if (candidate.field && eq(candidate.field, input.field)) {
    return {
      sourceType: 'WorkflowFieldUpdate',
      typeLabel: SOURCE_TYPES.WorkflowFieldUpdate.label,
      name: candidate.name,
      label,
      status: 'confirmed',
      detail: `Field update targets ${input.object}.${input.field}`,
      url,
    };
  }
  if (candidate.unresolved) {
    return {
      sourceType: 'WorkflowFieldUpdate',
      typeLabel: SOURCE_TYPES.WorkflowFieldUpdate.label,
      name: candidate.name,
      label,
      status: 'inferred',
      detail: `Field update on ${input.object} whose target field could not be read`,
      url,
    };
  }
  return null;
}

function apexRow(hit: ApexSearchHit, input: FieldImpactInput): FieldImpactRow {
  const node = hit.type === 'ApexTrigger' ? 'ApexTriggers' : 'ApexClasses';
  return {
    sourceType: hit.type,
    typeLabel: SOURCE_TYPES[hit.type].label,
    name: hit.name,
    label: hit.name,
    // GUARD(test: packages/flow-core/test/field-impact.test.ts::puts confirmed rows before inferred ones): a text match may be a read or a comment
    status: 'inferred',
    detail: `Tooling text search matched "${input.field}" in the source — may read it, not write it`,
    url: setupRecordUrl(input.origin, node, hit.id),
  };
}

function compareRows(a: FieldImpactRow, b: FieldImpactRow): number {
  if (a.status !== b.status) return a.status === 'confirmed' ? -1 : 1;
  const order = SOURCE_TYPES[a.sourceType].order - SOURCE_TYPES[b.sourceType].order;
  if (order !== 0) return order;
  return a.label.localeCompare(b.label) || a.name.localeCompare(b.name);
}

/**
 * Build the "what writes this field" viewmodel from already-fetched org data.
 * Deterministic and side-effect free — the feature's tests drive it directly.
 */
export function buildFieldImpactVM(input: FieldImpactInput): FieldImpactVM {
  const rows: FieldImpactRow[] = [];

  for (const flow of input.flows ?? []) {
    const row = flowRow(flow, input);
    if (row) rows.push(row);
  }
  for (const update of input.workflowFieldUpdates ?? []) {
    const row = workflowRow(update, input);
    if (row) rows.push(row);
  }
  for (const hit of input.apexHits ?? []) {
    rows.push(apexRow(hit, input));
  }

  rows.sort(compareRows);
  const confirmed = rows.filter((r) => r.status === 'confirmed').length;

  return {
    object: input.object,
    field: input.field,
    rows,
    counts: { confirmed, inferred: rows.length - confirmed, total: rows.length },
    references: [],
    referenceCount: 0,
    notes: [...(input.notes ?? [])],
  };
}

/** Flows narrowed by a dependency edge before any metadata is read. */
export const FLOW_CANDIDATE_CAP = 50;
/** Flows whose `Metadata` we fetch — Tooling returns Metadata one row at a time. */
export const FLOW_ANALYSE_CAP = 15;
/** Field updates listed in one query (Id + Name only — the cheap projection). */
export const WORKFLOW_LIST_CAP = 200;
/** Field updates whose `FullName`/`Metadata` we fetch — one row per query. */
export const WORKFLOW_METADATA_CAP = 50;
/** Concurrent per-row detail fetches. */
export const WORKFLOW_DETAIL_CONCURRENCY = 5;
/** Apex text-search hits kept, per returned sObject type and in total. */
export const APEX_HIT_CAP = 25;
/** Non-Flow referencing components listed for one field. */
export const REFERENCE_CAP = 200;

/** Tooling SOQL resolving a CUSTOM field to its CustomField Id. */
export function customFieldIdQuery(object: string, field: string): string {
  const developerName = field.replace(/__c$/i, '');
  return (
    `SELECT Id FROM CustomField WHERE DeveloperName = '${escapeSoql(developerName)}'` +
    ` AND EntityDefinition.QualifiedApiName = '${escapeSoql(object)}' LIMIT 1`
  );
}

/** Flows that reference a component id at all (the candidate narrowing step). */
export function flowCandidateQuery(fieldId: string): string {
  return (
    `SELECT MetadataComponentId, MetadataComponentName FROM MetadataComponentDependency` +
    ` WHERE RefMetadataComponentId = '${escapeSoql(fieldId)}' AND MetadataComponentType = 'Flow'` +
    ` ORDER BY MetadataComponentName LIMIT ${FLOW_CANDIDATE_CAP}`
  );
}

/**
 * Fallback candidate set when no dependency edge exists (standard fields).
 *
 * Enumerated through `FlowDefinition.ActiveVersionId`, not `Flow WHERE Status =
 * 'Active'`. The two are not equivalent in practice: the `Flow` filter came back
 * empty against orgs that plainly have active flows, and the panel reported a
 * scan of "0 active flow(s)" as if that were a finding. `FlowDefinition` is the
 * enumeration every other flow feature here already uses (trigger-conflicts,
 * subflow-graph, scheduled-flow-explorer, the CLI's flow-analyzer), and it names
 * the active version id outright rather than inferring it from a status value.
 */
export function recentActiveFlowsQuery(): string {
  return (
    `SELECT Id, DeveloperName, ActiveVersionId FROM FlowDefinition WHERE ActiveVersionId != null` +
    ` ORDER BY LastModifiedDate DESC LIMIT ${FLOW_ANALYSE_CAP}`
  );
}

export function flowMetadataQuery(versionId: string): string {
  return (
    `SELECT Id, MasterLabel, Status, Definition.DeveloperName, Metadata FROM Flow` +
    ` WHERE Id = '${escapeSoql(versionId)}' LIMIT 1`
  );
}

/**
 * List every workflow field update — Id and Name only.
 *
 * The object filter CANNOT be pushed into this query. `TableEnumOrId` is a
 * column on `WorkflowRule`, not on `WorkflowFieldUpdate`; asking for it made
 * Salesforce reject the request outright ("No such column 'TableEnumOrId' on
 * entity 'WorkflowFieldUpdate'"), and because the previous per-row fallback
 * built its SOQL from the same builder it failed for the identical reason — so
 * workflow field updates were never covered on any org, while the panel claimed
 * it had read them individually.
 *
 * The target object lives in `FullName` (`Object.UpdateName`), and Tooling only
 * serves `FullName`/`Metadata` under a single-record filter. So the object is
 * resolved per row and matched client-side (`workflowRow` drops the rest).
 *
 * ponytail: org-wide list capped at WORKFLOW_LIST_CAP with an arbitrary (name)
 * ordering — on an org with more legacy field updates than the cap, which ones
 * get read is not relevance-driven. Both bounds are disclosed as scope notes. If
 * that truncation starts mattering, narrow first through
 * `WorkflowRule WHERE TableEnumOrId = '<object>'` and walk each rule's
 * `Metadata.actions[]` instead of listing the org.
 */
export function workflowFieldUpdateListQuery(): string {
  return `SELECT Id, Name FROM WorkflowFieldUpdate ORDER BY Name LIMIT ${WORKFLOW_LIST_CAP}`;
}

/** One field update's `FullName` (target object) and `Metadata` (target field). */
export function workflowFieldUpdateDetailQuery(id: string): string {
  return (
    `SELECT Id, FullName, Metadata FROM WorkflowFieldUpdate` +
    ` WHERE Id = '${escapeSoql(id)}' LIMIT 1`
  );
}

/**
 * Everything OTHER than a flow that references this field.
 *
 * One query buys validation rules, page layouts, reports, email templates, list
 * views and formula fields at once — every type Salesforce records an edge for.
 * Four bespoke per-type scans would each need its own list-then-read-Metadata
 * pass (Tooling serves compound `Metadata` one row at a time), cost an order of
 * magnitude more round trips, and still miss whatever type nobody thought to
 * add. Reports in particular have no queryable column list at all; the
 * dependency edge is the only cheap record that a report uses a field.
 *
 * Flows are excluded because they are analysed properly elsewhere — a flow that
 * merely READS the field must not appear as though it writes it.
 */
export function otherReferencesQuery(fieldId: string): string {
  return (
    `SELECT MetadataComponentName, MetadataComponentType FROM MetadataComponentDependency` +
    ` WHERE RefMetadataComponentId = '${escapeSoql(fieldId)}' AND MetadataComponentType != 'Flow'` +
    ` ORDER BY MetadataComponentType, MetadataComponentName LIMIT ${REFERENCE_CAP}`
  );
}

/** `Account.Set_Industry` → `Account`; anything without a prefix is unbindable. */
export function objectFromFullName(fullName: string | null | undefined): string | null {
  const dot = (fullName ?? '').indexOf('.');
  return dot > 0 ? fullName!.slice(0, dot) : null;
}

/**
 * SOSL for the Apex text search. Field API names are `[A-Za-z0-9_]` only, so an
 * unexpected character means we refuse to build a search rather than emit a
 * term with SOSL syntax in it.
 *
 * The cap is applied THREE ways on purpose, because a statement-trailing SOSL
 * `LIMIT` is not a reliable total: a per-object `LIMIT` inside each `RETURNING`
 * clause, the trailing `LIMIT`, and — the one that actually binds — a hard
 * client-side truncation by the caller. Relying on the trailing clause alone let
 * two returned sObject types yield `2 × APEX_HIT_CAP` rows while the constant
 * claimed one.
 */
export function apexSearchSosl(field: string): string | null {
  if (!/^[A-Za-z0-9_]+$/.test(field)) return null;
  return (
    `FIND {${field}} IN ALL FIELDS RETURNING ` +
    `ApexClass(Id, Name LIMIT ${APEX_HIT_CAP}), ApexTrigger(Id, Name LIMIT ${APEX_HIT_CAP})` +
    ` LIMIT ${APEX_HIT_CAP}`
  );
}

/**
 * The org access this scan needs. Two calls, both read-only.
 *
 * Implementations must let a REFUSAL throw. Returning an empty result for a
 * rejected query would tell this module "your org has none of these", which is
 * the one lie the whole confirmed/inferred vocabulary exists to prevent.
 */
export interface FieldImpactQueries {
  /** Tooling SOQL. Rejections MUST throw, never resolve empty. */
  toolingQuery<T>(soql: string): Promise<{ records: T[] }>;
  /** Tooling SOSL. Rejections MUST throw, never resolve empty. */
  toolingSearch(
    sosl: string,
  ): Promise<Array<{ Id?: string; Name?: string; attributes?: { type?: string } }>>;
}

export interface FieldImpactRequest {
  object: string;
  field: string;
  /**
   * Base URL for Setup / Flow Builder deep links, e.g.
   * `https://acme.lightning.force.com`. Omit it and rows come back with
   * `url: null` — correct for a headless caller that has no host to link to.
   */
  origin?: string;
}

/**
 * Run the full "what writes this field?" scan and return the viewmodel.
 *
 * Never throws for an org-side failure: each scan converts its own errors into
 * scope notes, so a partial answer is returned WITH the gap stated rather than
 * an exception that loses the parts that did work.
 */
export async function analyzeFieldImpact(
  q: FieldImpactQueries,
  { object, field, origin = '' }: FieldImpactRequest,
): Promise<FieldImpactVM> {
  
  /**
   * Resolve a CUSTOM field to its `CustomField` Id — the key the dependency
   * query needs.
   *
   * A refusal is NOT "not found". Swallowing it would make a permissions or
   * licence failure indistinguishable from an org that genuinely has no
   * dependency edge, and that difference is load-bearing twice over: it decides
   * what the Scan-scope panel asserts about the org, AND it silently switches
   * flow adjudication to the strict rule. So the error is returned, not eaten.
   */
  async function resolveCustomFieldId(
    object: string,
    field: string,
  ): Promise<{ id: string | null; error: string | null }> {
    if (!/__c$/i.test(field)) return { id: null, error: null };
    try {
      const result = await q.toolingQuery<{ Id?: string }>(customFieldIdQuery(object, field));
      return { id: result.records[0]?.Id ?? null, error: null };
    } catch (err) {
      return { id: null, error: message(err) };
    }
  }

  interface FlowFetch {
    candidates: FlowCandidate[];
    notes: string[];
  }

  async function fetchFlowCandidates(
    object: string,
    field: string,
    resolved: { id: string | null; error: string | null },
  ): Promise<FlowFetch> {
    const notes: string[] = [];
    // GUARD(test: packages/flow-core/test/field-impact.test.ts::resolves the CustomField id ONCE for both scans): two lookups cost twice and could disagree
    const { id: fieldId, error: fieldIdError } = resolved;
    let versionIds: string[] = [];
    let discovery: FlowCandidate['discovery'] = 'dependency';
    // GUARD(test: packages/flow-core/test/field-impact.test.ts::says the CustomField lookup was REFUSED rather than implying no edge exists): a refused query says nothing about the org
    let edgeLookupFailed = false;

    if (fieldIdError) {
      edgeLookupFailed = true;
      notes.push(
        `The CustomField lookup for ${object}.${field} was refused (${fieldIdError}), so its ` +
          `dependency edges could NOT be checked. Whether flows are linked to this field is ` +
          `unknown here — this is a failed query, not a finding about your org.`,
      );
    }

    if (fieldId) {
      try {
        const deps = await q.toolingQuery<{ MetadataComponentId?: string }>(
          flowCandidateQuery(fieldId),
        );
        versionIds = deps.records
          .map((r) => r.MetadataComponentId)
          .filter((id): id is string => typeof id === 'string' && id.length > 0);
      } catch (err) {
        edgeLookupFailed = true;
        notes.push(
          `Flow candidates could not be narrowed via MetadataComponentDependency (${message(err)}).`,
        );
      }
      if (versionIds.length > 0) {
        // GUARD(test: packages/flow-core/test/field-impact.test.ts::a write to an unknown object counts only when a dependency edge links the flow): results under the two rules cannot be compared
        notes.push(
          `${versionIds.length} flow(s) are linked to ${object}.${field} by a dependency edge, so ` +
            `writes in them that cannot be bound to an object are listed as inferred leads rather ` +
            `than dropped. A field with no such edge is scanned under a stricter rule, and results ` +
            `from the two are not directly comparable.`,
        );
      }
    }

    if (!fieldId || versionIds.length === 0) {
      discovery = 'broad-scan';
      // GUARD(test: packages/flow-core/test/field-impact.test.ts::says that no CustomField record was found, not that no dependency edge exists): only an empty dependency query proves that no edge exists
      const cause = edgeLookupFailed
        ? `Because the lookup above failed, the scan for ${object}.${field} could not be narrowed`
        : !/__c$/i.test(field)
          ? `${object}.${field} is a standard field, so it has no CustomField record for a ` +
            `dependency edge to point at`
          : !fieldId
            ? `No CustomField record was found for ${object}.${field}, so no dependency edge ` +
              `could be looked up`
            : `No dependency edge was found for ${object}.${field}`;
      try {
        const flows = await q.toolingQuery<{ ActiveVersionId?: string }>(recentActiveFlowsQuery());
        versionIds = flows.records
          .map((r) => r.ActiveVersionId)
          .filter((id): id is string => typeof id === 'string' && id.length > 0);
        // GUARD(test: packages/flow-core/test/field-impact.test.ts::does not present an empty broad scan as "nothing writes it"): zero flows scanned is no coverage, not a clean result
        notes.push(
          versionIds.length === 0
            ? `${cause}, so Flow coverage fell back to a broad scan — but that query returned no ` +
                `active flow versions, so NO flow was examined. Flow coverage here is empty: this ` +
                `says nothing about whether a flow writes ${object}.${field}.`
            : `${cause}, so Flow coverage is a broad scan of the ` +
                `${versionIds.length} most recently modified active flow(s) — not every flow in the org.`,
        );
        if (versionIds.length > 0) {
          notes.push(
            `On that broad scan a flow is only reported when its metadata binds the write to ` +
              `${object} itself. A write into an untyped or Apex-defined variable is SKIPPED rather ` +
              `than guessed at, because matching on the field name alone would attribute any flow ` +
              `writing some other object's "${field}" to this one. Flows that do write ${object}.${field} ` +
              `through such an unbindable reference are therefore missing from these results.`,
          );
        }
      } catch (err) {
        notes.push(`Flows could not be listed (${message(err)}).`);
      }
    }

    const analysed = versionIds.slice(0, FLOW_ANALYSE_CAP);
    const skipped = versionIds.slice(FLOW_ANALYSE_CAP);
    if (skipped.length > 0) {
      notes.push(
        `${skipped.length} further candidate flow(s) reference this field but were not analysed ` +
          `(cap ${FLOW_ANALYSE_CAP}); they are listed as inferred.`,
      );
    }

    const candidates: FlowCandidate[] = [];
    /** Analysed candidates that came back with no usable `Metadata`. */
    let unreadable = 0;
    for (const versionId of analysed) {
      try {
        const result = await q.toolingQuery<{
          Id?: string;
          MasterLabel?: string;
          Status?: string;
          Definition?: { DeveloperName?: string };
          Metadata?: unknown;
        }>(flowMetadataQuery(versionId));
        const record = result.records[0];
        // GUARD(test: packages/flow-core/test/field-impact.test.ts::an unreadable flow is a lead only when a dependency edge links it to the field): a flow without a row or metadata must still be counted
        if (record?.Metadata == null) unreadable++;
        candidates.push({
          versionId,
          apiName: record?.Definition?.DeveloperName ?? record?.MasterLabel ?? versionId,
          label: record?.MasterLabel ?? null,
          status: record?.Status ?? null,
          metadata: (record?.Metadata ?? null) as FlowCandidate['metadata'],
          discovery,
        });
      } catch {
        unreadable++;
        candidates.push({
          versionId,
          apiName: versionId,
          label: null,
          status: null,
          metadata: null,
          discovery,
        });
      }
    }
    // GUARD(test: packages/flow-core/test/field-impact.test.ts::an unreadable flow is a lead only when a dependency edge links it to the field): a dropped flow leaves no other trace
    if (unreadable > 0) {
      notes.push(
        discovery === 'broad-scan'
          ? `${unreadable} flow(s) in the scanned set could not be read (their metadata was ` +
              `unavailable) and are NOT listed. Nothing linked them to ${object}.${field} in the ` +
              `first place, so there is no reference to report — but any of them could write it.`
          : `${unreadable} flow(s) linked to ${object}.${field} could not be read (their metadata ` +
              `was unavailable); each is listed as an inferred lead rather than dropped.`,
      );
    }
    // GUARD(test: packages/flow-core/test/field-impact.test.ts::linked flows beyond the analysis cap are still listed, as inferred): their dependency edge is proof of a reference
    for (const versionId of skipped) {
      candidates.push({
        versionId,
        apiName: versionId,
        label: null,
        status: null,
        metadata: null,
        discovery,
      });
    }
    // GUARD(test: packages/flow-core/test/field-impact.test.ts::always discloses the Flow parser's own unmodelled constructs once it parsed): writes through other elements are missing without any other sign
    if (candidates.some((c) => c.metadata != null)) {
      notes.push(
        `Flow analysis covers Create/Update Records field assignments and ` +
          `\`<record>.${field}\`-style Assignment elements. Transform elements, invocable and quick ` +
          `actions, and the bodies of called subflows are NOT parsed, so a flow that writes ` +
          `${object}.${field} only through one of those is missing from these results.`,
      );
    }
    return { candidates, notes };
  }

  interface WorkflowFetch {
    candidates: WorkflowFieldUpdateCandidate[];
    notes: string[];
  }

  /**
   * A field update whose `Metadata` came back unreadable becomes an `inferred`
   * row against WHATEVER field the user asked about — pure noise unless its
   * cause is stated. Neither path may return it silently.
   */
  function noteUnreadableFieldUpdates(
    candidates: readonly WorkflowFieldUpdateCandidate[],
    object: string,
    notes: string[],
  ): void {
    const unreadable = candidates.filter((c) => c.unresolved).length;
    if (unreadable === 0) return;
    notes.push(
      `${unreadable} workflow field update(s) on ${object} returned no readable Metadata, so the ` +
        `field each one targets is unknown. They are listed as inferred rows — that is a gap in ` +
        `what could be read, not evidence they write this field.`,
    );
  }

  async function fetchWorkflowFieldUpdates(object: string): Promise<WorkflowFetch> {
    const notes: string[] = [];

    let listed: Array<{ Id?: string; Name?: string }> = [];
    try {
      const list = await q.toolingQuery<{ Id?: string; Name?: string }>(
        workflowFieldUpdateListQuery(),
      );
      listed = list.records.filter((r) => typeof r.Id === 'string' && r.Id.length > 0);
    } catch (err) {
      notes.push(
        `Workflow field updates could not be listed (${message(err)}), so NONE were checked — ` +
          `that is a failed query, not a finding that nothing updates ${object}.`,
      );
      return { candidates: [], notes };
    }
    if (listed.length === 0) return { candidates: [], notes };

    // GUARD(test: packages/flow-core/test/field-impact.test.ts::says how many workflow updates were not read): the user must know which updates were not read
    const read = listed.slice(0, WORKFLOW_METADATA_CAP);
    const unread = listed.length - read.length;
    if (unread > 0 || listed.length >= WORKFLOW_LIST_CAP) {
      const listCap =
        listed.length >= WORKFLOW_LIST_CAP ? ` (list cap ${WORKFLOW_LIST_CAP} — there may be more)` : '';
      notes.push(
        `Workflow field updates cannot be filtered by object in a query, so all ${listed.length} in ` +
          `the org were listed${listCap} and the first ${read.length} read individually (cap ` +
          `${WORKFLOW_METADATA_CAP}). ${unread} were not read at all; any of them could target ${object}.`,
      );
    }

    const candidates: WorkflowFieldUpdateCandidate[] = [];
    /** Read, but `FullName` was unavailable — the target object stays unknown. */
    let unbound = 0;
    const queue = [...read];
    await Promise.all(
      Array.from({ length: Math.min(WORKFLOW_DETAIL_CONCURRENCY, queue.length) }, async () => {
        while (queue.length > 0) {
          const row = queue.shift();
          if (!row?.Id) continue;
          let detail: { FullName?: string; Metadata?: { field?: string } } | undefined;
          try {
            const result = await q.toolingQuery<{
              FullName?: string;
              Metadata?: { field?: string };
            }>(workflowFieldUpdateDetailQuery(row.Id));
            detail = result.records[0];
          } catch {
            detail = undefined;
          }
          const target = objectFromFullName(detail?.FullName);
          // GUARD(test: packages/flow-core/test/field-impact.test.ts::a workflow update whose object is unknown is counted in a note, not listed): an update without an object may belong to any object
          if (!target) {
            unbound++;
            continue;
          }
          candidates.push({
            id: row.Id,
            name: detail?.FullName ?? row.Name ?? row.Id,
            label: row.Name ?? null,
            object: target,
            field: detail?.Metadata?.field ?? null,
            unresolved: !detail?.Metadata?.field,
          });
        }
      }),
    );

    if (unbound > 0) {
      notes.push(
        `${unbound} workflow field update(s) were read but carried no FullName, so the object each ` +
          `one targets is unknown. They are NOT listed — nothing tied them to ${object} — but any ` +
          `of them could update it.`,
      );
    }
    // GUARD(test: packages/flow-core/test/field-impact.test.ts::an unreadable workflow update on another object is not mentioned): updates on other objects are not in the results
    noteUnreadableFieldUpdates(
      candidates.filter((c) => (c.object ?? '').toLowerCase() === object.toLowerCase()),
      object,
      notes,
    );
    return { candidates, notes };
  }

  interface ApexFetch {
    hits: ApexSearchHit[];
    notes: string[];
  }

  async function fetchApexHits(field: string): Promise<ApexFetch> {
    const sosl = apexSearchSosl(field);
    if (!sosl) {
      return {
        hits: [],
        notes: [`Apex search skipped — "${field}" is not a plain API name.`],
      };
    }
    try {
        const searchRecords = await q.toolingSearch(sosl);
        const hits: ApexSearchHit[] = [];
        for (const record of searchRecords) {
        const type = record.attributes?.type;
        if (type !== 'ApexClass' && type !== 'ApexTrigger') continue;
        if (!record.Id || !record.Name) continue;
        hits.push({ id: record.Id, name: record.Name, type });
      }
      // GUARD(test: packages/flow-core/test/field-impact.test.ts::a capped Apex list is the same whatever order the search returns, and its count): the search returns no fixed order, so the cut must
      hits.sort((a, b) => a.type.localeCompare(b.type) || a.name.localeCompare(b.name));
      if (hits.length > APEX_HIT_CAP) {
        const total = hits.length;
        hits.length = APEX_HIT_CAP;
        return {
          hits,
          notes: [
            // GUARD(test: packages/flow-core/test/field-impact.test.ts::a capped Apex list is the same whatever order the search returns, and its count): the search itself is limited, so this is no total
            `The Apex text search RETURNED ${total} classes/triggers — itself a capped result, ` +
              `not the true number of matches; the first ${APEX_HIT_CAP} (by type, then name) are ` +
              `listed. More may exist.`,
          ],
        };
      }
      return { hits, notes: [] };
    } catch (err) {
      return { hits: [], notes: [`Apex text search unavailable (${message(err)}).`] };
    }
  }

  function message(err: unknown): string {
    return err instanceof Error ? err.message : String(err);
  }

    /**
     * Fetch everything, then hand it to the pure viewmodel.
     *
     * The three scans are independent and run concurrently; each one converts its
     * own failures into notes rather than throwing, so a refused Apex search still
     * returns Flow and workflow results — with the gap stated — instead of losing
     * the whole answer.
     */
  interface ReferenceFetch {
    groups: DependencyGroup[];
    total: number;
    notes: string[];
  }

  /**
   * Everything other than a flow that references the field.
   *
   * Answers "where does this field appear?" — a DIFFERENT question from "what
   * writes it", and kept in its own section for that reason. A validation rule
   * referencing the field is true and useless when you are working out what
   * changed a value; it is exactly what you want when you are working out what
   * a change would break.
   */
  async function fetchOtherReferences(fieldId: string | null): Promise<ReferenceFetch> {
    // GUARD(test: packages/flow-core/test/field-impact.test.ts::without a field id the reference scan adds no second failure note): the flow scan already reports the missing id
    if (!fieldId) return { groups: [], total: 0, notes: [] };
    try {
      const result = await q.toolingQuery<{
        MetadataComponentName?: string;
        MetadataComponentType?: string;
      }>(otherReferencesQuery(fieldId));
      const rows = result.records as unknown as Array<Record<string, unknown>>;
      const notes: string[] = [];
      if (rows.length >= REFERENCE_CAP) {
        notes.push(
          `The reference list hit its cap (${REFERENCE_CAP}); more components reference ` +
            `${object}.${field} than are shown.`,
        );
      }
      if (rows.length > 0) {
        notes.push(
          `${rows.length} component(s) REFERENCE ${object}.${field} without necessarily writing ` +
            `it — validation rules, layouts, reports, email templates and list views appear here. ` +
            `They are listed separately from writers on purpose: a reference tells you what a ` +
            `change to this field would affect, not what changes its value.`,
        );
      }
      return {
        groups: groupByType(rows, 'MetadataComponentName', 'MetadataComponentType'),
        total: rows.length,
        notes,
      };
    } catch (err) {
      return {
        groups: [],
        total: 0,
        notes: [
          `Other references could not be listed (${message(err)}), so NONE were checked — that is ` +
            `a failed query, not a finding that nothing else uses ${object}.${field}.`,
        ],
      };
    }
  }

  const resolved = await resolveCustomFieldId(object, field);

  const [flows, workflows, apex, refs] = await Promise.all([
    fetchFlowCandidates(object, field, resolved),
    fetchWorkflowFieldUpdates(object),
    fetchApexHits(field),
    fetchOtherReferences(resolved.id),
  ]);
  const vm = buildFieldImpactVM({
    object,
    field,
    origin,
    flows: flows.candidates,
    workflowFieldUpdates: workflows.candidates,
    apexHits: apex.hits,
    notes: [...flows.notes, ...workflows.notes, ...apex.notes, ...refs.notes],
  });
  vm.references = refs.groups;
  vm.referenceCount = refs.total;
  return vm;
}
