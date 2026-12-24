// Groups record-triggered Flows that share the same object + timing + event,
// and says whether the flows in a group have a documented order. Pure data
// analysis: the CLI, the dashboard and the extension share this engine and its
// wording. The ordering rule and its Salesforce sources are in trigger-order.ts.

import { normalize, type NormalizedFlow, type RawFlowMetadata } from './normalize.js';
import { compareTriggerOrder, findOrderIssues, readTriggerOrder } from './trigger-order.js';

export interface FlowConflictCandidate {
  flowId: string;          // Whatever id the caller passes through — Flow's Id, DeveloperName, etc.
  label: string;           // Display label
  metadata: RawFlowMetadata;
  /** The flow's full API name, which breaks ties in trigger order. Defaults to `flowId`. */
  apiName?: string;
  /** False when `metadata` could not say what the trigger order is. */
  orderReadable?: boolean;
  /** False when `metadata` could not say what the entry criteria are. */
  entryCriteriaRead?: boolean;
  /** False when `metadata` could not say which paths the flow has. */
  pathsRead?: boolean;
}

export interface FlowConflictGroup {
  objectApiName: string;
  triggerTiming: NormalizedFlow['trigger']['timing'];
  triggerEvent: NormalizedFlow['trigger']['event'];
  // entryCriteriaSummary is informational — a null-or-broad summary often
  // turns out to be the real culprit, but two flows with different formulas
  // can still legitimately co-exist. Include the summaries so the user can
  // judge.
  flows: Array<{
    flowId: string;
    label: string;
    entryCriteriaSummary: string | null;
  }>;
}

/**
 * Why a flow has no order of its own in its group:
 * - `unset`: no trigger order value.
 * - `duplicate`: another flow in the group has the same value.
 * - `unreadable`: the value could not be read, so the flow counts as unordered.
 * - `noImmediatePath`: the flow has only scheduled or asynchronous paths.
 * - `pathsUnread`: the flow has a value of its own, but its paths were not
 *   read, so it may be a `noImmediatePath` flow. Never a before-save flow,
 *   which has an immediate path only.
 * - `unsupported`: not a before-save or after-save flow.
 */
export type FlowOrderIssue =
  | 'unset'
  | 'duplicate'
  | 'unreadable'
  | 'noImmediatePath'
  | 'pathsUnread'
  | 'unsupported';

export interface OrderedConflictFlow {
  flowId: string;
  label: string;
  entryCriteriaSummary: string | null;
  /** False when a null `entryCriteriaSummary` means "not read", not "none". */
  entryCriteriaRead: boolean;
  apiName: string;
  triggerOrder: number | null;
  orderIssue: FlowOrderIssue | null;
  /** Scheduled and asynchronous paths, on which trigger order has no direct effect. Null when not known. */
  scheduledPaths: number | null;
}

/** A `FlowConflictGroup` with the trigger order read; `flows` are in the documented sequence. */
export interface OrderedFlowConflictGroup extends FlowConflictGroup {
  flows: OrderedConflictFlow[];
  /** True when at least one flow has an `orderIssue`. */
  flagged: boolean;
}

/** The `FlowDefinitionView` fields `conflictCandidateFromFlowView` reads. */
export interface FlowDefinitionViewRow {
  ApiName?: string | null;
  NamespacePrefix?: string | null;
  Label?: string | null;
  TriggerType?: string | null;
  RecordTriggerType?: string | null;
  /** Leave the key out when it was not queried: the order then counts as unread. */
  TriggerOrder?: number | null;
  TriggerObjectOrEventLabel?: string | null;
  /** Null or without a name when the org does not say which object it is. */
  TriggerObjectOrEvent?: { QualifiedApiName?: string | null } | null;
  ActiveVersionId?: string | null;
}

type TriggerEvent = NormalizedFlow['trigger']['event'];

// The record events a flow actually fires on. A CreateOrUpdate flow
// (recordTriggerType "CreateAndUpdate") runs on BOTH create and update, so it
// overlaps — and can therefore conflict with — Create-only and Update-only
// flows on the same object + timing. Expanding it into both base events is what
// lets the detector catch that overlap while still keeping pure Create and pure
// Update flows in separate, non-conflicting buckets.
function firesOn(event: TriggerEvent): TriggerEvent[] {
  return event === 'CreateOrUpdate' ? ['Create', 'Update'] : [event];
}

function hasOnlyLaterPaths(metadata: RawFlowMetadata, scheduledPaths: number): boolean {
  const legacyStart = (metadata as { startElementReference?: unknown }).startElementReference;
  return scheduledPaths > 0 && !metadata.start?.connector?.targetReference && !legacyStart;
}

/** A flow's full API name: `namespace__Name`, or the name alone without a namespace. */
export function flowApiName(name: string, namespacePrefix: string | null | undefined): string {
  return !namespacePrefix || name.startsWith(`${namespacePrefix}__`) ? name : `${namespacePrefix}__${name}`;
}

/**
 * A candidate for a flow whose definition the org did not return (typically
 * one from a managed package), from its `FlowDefinitionView` row. The view does
 * not have the entry criteria or the paths. Only for a before-save flow are the
 * paths known without them: "You can use scheduled paths only when the flow uses
 * the Actions and Related Records option", which is after-save
 * (https://trailhead.salesforce.com/content/learn/modules/record-triggered-flows/add-a-scheduled-task-to-your-flow),
 * and an asynchronous path is a kind of scheduled path in the metadata.
 */
export function conflictCandidateFromFlowView(
  row: FlowDefinitionViewRow,
  objectApiName: string,
): FlowConflictCandidate {
  const apiName = flowApiName(row.ApiName ?? '', row.NamespacePrefix);
  return {
    flowId: apiName,
    apiName,
    label: row.Label || apiName,
    orderReadable: row.TriggerOrder !== undefined,
    entryCriteriaRead: false,
    pathsRead: row.TriggerType === 'RecordBeforeSave',
    metadata: {
      processType: 'AutoLaunchedFlow',
      triggerOrder: row.TriggerOrder ?? null,
      start: {
        object: objectApiName,
        triggerType: row.TriggerType ?? undefined,
        recordTriggerType:
          row.TriggerType === 'RecordBeforeDelete' ? 'Delete' : (row.RecordTriggerType ?? undefined),
      },
    },
  };
}

/** The record events of a view row, or null when the row does not name one. */
function viewEvents(row: FlowDefinitionViewRow): string[] | null {
  if (row.TriggerType === 'RecordBeforeDelete') return ['Delete'];
  switch (row.RecordTriggerType) {
    case 'CreateAndUpdate':
      return ['Create', 'Update'];
    case 'Create':
    case 'Update':
      return [row.RecordTriggerType];
    default:
      return null;
  }
}

/**
 * The rows of flows that can be in a conflict group: those that may share
 * object, timing and an event with another row. Two objects can have the same
 * label, so labels only rule a pair out when an API name is missing. What a
 * row does not say rules nothing out.
 */
export function flowsSharingATrigger<T extends FlowDefinitionViewRow>(rows: readonly T[]): T[] {
  const facts = rows.map((row) => ({
    timing: row.TriggerType,
    events: viewEvents(row),
    object: row.TriggerObjectOrEvent?.QualifiedApiName,
    label: row.TriggerObjectOrEventLabel,
  }));
  type Facts = (typeof facts)[number];
  const mayShare = (a: Facts, b: Facts): boolean => {
    if (a.timing !== b.timing) return false;
    if (a.events && b.events && !a.events.some((e) => b.events!.includes(e))) return false;
    if (a.object && b.object) return a.object === b.object;
    return !a.label || !b.label || a.label === b.label;
  };
  return rows.filter((_, i) => facts.some((other, j) => j !== i && mayShare(facts[i]!, other)));
}

/** The 15-character form, which is the same for both spellings of a record id. */
const shortId = (id: string): string => id.slice(0, 15);

/**
 * Candidates for active flows whose definition could not be read, from
 * `viewRows` (the active record-triggered rows of `FlowDefinitionView`, or null
 * when that query failed too). `flowId` is the flow's full API name.
 *
 * A flow is placed on the object whose API name its row gives, never by the
 * object's label, which two objects can share. Without that name (or without an
 * event) it is in `unplaced` when it may share a trigger with another flow: a
 * group may be missing it. A flow with no row is not record-triggered. With no
 * rows at all nothing can be said, so every flow is unplaced.
 */
export function placeUnreadFlows(
  unread: ReadonlyArray<{ flowId: string; activeVersionId?: string | null }>,
  viewRows: readonly FlowDefinitionViewRow[] | null,
): { candidates: FlowConflictCandidate[]; unplaced: string[] } {
  if (viewRows === null) return { candidates: [], unplaced: unread.map((f) => f.flowId).sort() };
  const byVersion = new Map<string, FlowDefinitionViewRow>();
  const byName = new Map<string, FlowDefinitionViewRow>();
  for (const row of viewRows) {
    if (row.ActiveVersionId) byVersion.set(shortId(row.ActiveVersionId), row);
    byName.set(flowApiName(row.ApiName ?? '', row.NamespacePrefix), row);
  }
  const shared = new Set(flowsSharingATrigger(viewRows));
  const candidates: FlowConflictCandidate[] = [];
  const unplaced: string[] = [];
  for (const { flowId, activeVersionId } of unread) {
    const row = (activeVersionId && byVersion.get(shortId(activeVersionId))) || byName.get(flowId);
    if (!row) continue;
    const object = row.TriggerObjectOrEvent?.QualifiedApiName;
    if (object && viewEvents(row)) candidates.push({ ...conflictCandidateFromFlowView(row, object), flowId });
    else if (shared.has(row)) unplaced.push(flowId);
  }
  return { candidates, unplaced: unplaced.sort() };
}

/**
 * Identify record-triggered flows that share the same object + timing + event,
 * the canonical "two flows fire on the same save" scenario. Returns one group
 * per overlap of 2 or more flows, with its flows in the sequence Salesforce
 * documents.
 *
 * `flagged` is false only when every flow in the group carries a trigger order
 * value of its own and is known to have an immediate path. A flow that only differs by entry criteria still belongs to
 * the group, because the criteria are evaluated AFTER the trigger fires. The
 * user is the right judge of whether the criteria are mutually exclusive enough
 * to make co-existence safe.
 */
export function detectTriggerConflicts(
  candidates: readonly FlowConflictCandidate[],
): OrderedFlowConflictGroup[] {
  type Member = OrderedConflictFlow & { readable: boolean; laterOnly: boolean };
  const buckets = new Map<string, Omit<OrderedFlowConflictGroup, 'flagged' | 'flows'> & { flows: Member[] }>();

  for (const candidate of candidates) {
    let normalized: NormalizedFlow;
    try {
      normalized = normalize(candidate.metadata, { flowApiName: candidate.flowId });
    } catch {
      continue;
    }
    if (normalized.meta.flowType !== 'RecordTriggered') continue;
    const obj = normalized.trigger.objectApiName;
    if (!obj) continue;

    const order = readTriggerOrder(candidate.metadata.triggerOrder);
    const paths = candidate.metadata.start?.scheduledPaths;
    const pathCount = Array.isArray(paths) ? paths.length : 0;
    const scheduledPaths = candidate.pathsRead === false ? null : pathCount;

    for (const event of firesOn(normalized.trigger.event)) {
      const key = [obj, normalized.trigger.timing, event].join('::');
      let bucket = buckets.get(key);
      if (!bucket) {
        bucket = {
          objectApiName: obj,
          triggerTiming: normalized.trigger.timing,
          triggerEvent: event,
          flows: [],
        };
        buckets.set(key, bucket);
      }
      bucket.flows.push({
        flowId: candidate.flowId,
        label: candidate.label,
        entryCriteriaSummary: normalized.trigger.entryCriteriaSummary,
        entryCriteriaRead: candidate.entryCriteriaRead !== false,
        apiName: candidate.apiName ?? candidate.flowId,
        triggerOrder: order.triggerOrder,
        orderIssue: null,
        scheduledPaths,
        readable: order.readable && candidate.orderReadable !== false,
        laterOnly: hasOnlyLaterPaths(candidate.metadata, pathCount),
      });
    }
  }

  // A group whose flows are all CreateOrUpdate lands identically under both the
  // Create and Update buckets — collapse those by exact flow-id set so a pair of
  // CreateAndUpdate flows reads as one conflict, not two.
  const seen = new Set<string>();
  return Array.from(buckets.values())
    .filter((bucket) => bucket.flows.length >= 2)
    .filter((bucket) => {
      const sig = bucket.flows.map((f) => f.flowId).sort().join('|');
      if (seen.has(sig)) return false;
      seen.add(sig);
      return true;
    })
    .map((bucket): OrderedFlowConflictGroup => {
      // Before-delete flows are normalized to BeforeSave timing, so the event
      // tells them apart.
      const supported =
        (bucket.triggerTiming === 'BeforeSave' || bucket.triggerTiming === 'AfterSave') &&
        bucket.triggerEvent !== 'Delete';
      const orderable = (f: Member) => ({ name: f.apiName, triggerOrder: f.triggerOrder, readable: f.readable });
      const members = [...bucket.flows].sort((a, b) =>
        supported ? compareTriggerOrder(orderable(a), orderable(b)) : a.apiName.localeCompare(b.apiName),
      );
      const issues = findOrderIssues(members.map(orderable));
      const flows = members.map(({ readable: _readable, laterOnly, ...flow }, i): OrderedConflictFlow => {
        const pathsIssue = flow.scheduledPaths === null ? 'pathsUnread' : null;
        const issue = !supported ? 'unsupported' : laterOnly ? 'noImmediatePath' : (issues[i] ?? pathsIssue);
        return { ...flow, orderIssue: issue };
      });
      return { ...bucket, flows, flagged: flows.some((f) => f.orderIssue !== null) };
    })
    .sort((a, b) => {
      if (a.objectApiName !== b.objectApiName) return a.objectApiName.localeCompare(b.objectApiName);
      if (a.triggerTiming !== b.triggerTiming) return a.triggerTiming.localeCompare(b.triggerTiming);
      return a.triggerEvent.localeCompare(b.triggerEvent);
    });
}

/** One flow's trigger order in words, for a table cell or a list line. */
export function describeFlowOrder(flow: Pick<OrderedConflictFlow, 'triggerOrder' | 'orderIssue'>): string {
  const value = flow.triggerOrder === null ? 'No trigger order' : `Trigger order ${flow.triggerOrder}`;
  switch (flow.orderIssue) {
    case 'unreadable':
      return 'Trigger order could not be read';
    case 'duplicate':
      return `${value}, shared with another flow`;
    case 'noImmediatePath':
      return `${value}, but only scheduled or asynchronous paths`;
    case 'pathsUnread':
      return `${value}, paths not read`;
    default:
      return value;
  }
}

/** What Salesforce documents about the order of a group's flows, in words. */
export function describeGroupOrder(group: Pick<OrderedFlowConflictGroup, 'flows' | 'flagged'>): string {
  const names = (matches: (flow: OrderedConflictFlow) => boolean) =>
    group.flows
      .filter(matches)
      .map((f) => f.apiName)
      .join(', ');
  const withIssue = (issue: FlowOrderIssue) => names((f) => f.orderIssue === issue);

  if (withIssue('unsupported')) {
    return 'Salesforce documents trigger order for before-save and after-save flows only, so these flows have no documented order.';
  }

  const parts: string[] = [];
  if (!group.flagged) {
    parts.push(
      'Every flow has its own trigger order value. Salesforce runs them in ascending order, as listed.',
    );
  }
  if (withIssue('unset')) {
    parts.push(
      `No trigger order set: ${withIssue('unset')}. Salesforce runs such flows after the values up to 1,000 and before those from 1,001, by activation date, which is not read here.`,
    );
  }
  if (withIssue('duplicate')) {
    parts.push(
      `Same trigger order value: ${withIssue('duplicate')}. Salesforce runs flows that share a value in alphabetical order of their API names.`,
    );
  }
  if (withIssue('unreadable')) {
    parts.push(
      `${withIssue('unreadable')}: the trigger order could not be read, so it counts as unordered.`,
    );
  }
  if (withIssue('noImmediatePath')) {
    parts.push(`Only scheduled or asynchronous paths: ${withIssue('noImmediatePath')}.`);
  }
  const pathsUnread = names((f) => f.scheduledPaths === null);
  if (pathsUnread) {
    parts.push(
      `Definition not read: ${pathsUnread}. Whether such a flow runs in this sequence is not known: it may have only scheduled or asynchronous paths. Check it in Salesforce's Flow Trigger Explorer.`,
    );
  }
  if (pathsUnread || group.flows.some((f) => (f.scheduledPaths ?? 0) > 0)) {
    parts.push('Trigger order has no direct effect on scheduled or asynchronous paths.');
  }
  return parts.join(' ');
}
