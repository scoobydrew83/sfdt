// Portions adapted from Salesforce Code Analyzer's Flow engine
// (@salesforce/code-analyzer-flow-engine 0.42.0, FlowScanner queries
// UnusedResource, UnreachableElement, MissingNextValueConnector,
// TriggerCallout and TriggerWaitEvent), (c) 2024 Salesforce.com, Inc.,
// BSD 3-Clause License. See THIRD_PARTY_NOTICES.md.
//
// The engine works on Flow XML files; these checks are written fresh for the
// Tooling API Flow.Metadata JSON that sfdt reads from the org. What is adapted
// is the rule semantics: which element lists hold resources, which tags carry
// a reference to a resource, which lists are traversable elements, that a
// callout is an action of type externalService, and that the two trigger
// checks apply to every flow whose start has a trigger type.
//
// The trigger checks follow the engine on trigger types; limited to
// record-triggered flows, the wait check found nothing among the active flows
// of the org it was tried on (seen in the org check, not in the saved
// captures). The captures saved from that org (test/fixtures/flow-map) show an active
// schedule-triggered flow with a wait (Pause) element, and an after-save
// record-triggered flow with an External Services action on its immediate path,
// stored as an invalid draft. Seen in the org check but not in the saved
// captures: the org refused a wait in an after-save record-triggered flow and
// in a platform event-triggered flow, as Active and as Draft, and refused to
// activate that callout flow. No other trigger type was tried with a wait, and
// only an after-save flow was tried with a callout on its start path.
//
// `sfdt flow scan` reads active versions, so it does not see that invalid
// draft. The browser extension reads the version whose id it is given (from
// Flow Builder's URL), or the newest saved version when it is given a
// definition id or an API name (exactly 15 or 18 letters and digits are always
// taken as an id); no lookup filters on status, so it can read a draft. The finding titles name record-, schedule- and platform
// event-triggered flows; any other trigger type is called "a triggered flow".
//
// Deliberate difference, documented in docs/USAGE.md: the engine follows
// subflows; these checks see one flow at a time.
// Pure logic; no DOM, no API.

import type { Finding, FindingLocation, FindingMetadata, Severity, Category, Confidence } from './types.js';
import type { NormalizedFlow, RawFlowMetadata } from './normalize.js';

interface DraftFinding {
  ruleId: string;
  scoreFamily: string;
  title: string;
  severity: Severity;
  category: Category;
  confidence?: Confidence;
  message: string;
  recommendation?: string;
  location?: FindingLocation;
  metadata?: FindingMetadata;
}

type FindingFactory = (draft: DraftFinding) => Finding;

/** Lists of a Flow that hold resources (the engine's RESOURCE_TAGS). */
const RESOURCE_LISTS = [
  'variables',
  'constants',
  'formulas',
  'textTemplates',
  'choices',
  'dynamicChoiceSets',
] as const;

/** Keys whose string value is a reference to a resource (the engine's DIRECT_REF_HOLDERS). */
const REFERENCE_KEYS = new Set([
  'assignNextValueToReference',
  'assignToReference',
  'assignRecordIdToReference',
  'choiceReferences',
  'collectionReference',
  'defaultSelectedChoiceReference',
  'elementReference',
  'eventSource',
  'field',
  'inputReference',
  'leftValueReference',
  'objectFieldReference',
  'outputFieldApiName',
  'outputReference',
]);

/** Lists of a Flow that hold traversable elements (the engine's CTRL_FLOW_ELEM). */
const ELEMENT_LISTS = [
  'actionCalls',
  'apexPluginCalls',
  'assignments',
  'collectionProcessors',
  'customErrors',
  'decisions',
  'ends',
  'loops',
  'orchestratedStages',
  'recordCreates',
  'recordDeletes',
  'recordLookups',
  'recordRollbacks',
  'recordUpdates',
  'screens',
  'subflows',
  'transforms',
  'waits',
] as const;

const MERGE_FIELD = /\{!([^}]*)\}/g;

interface RawNamed {
  name?: string | null;
  label?: string | null;
  [key: string]: unknown;
}

function listOf(metadata: RawFlowMetadata, key: string): RawNamed[] {
  const value = (metadata as Record<string, unknown>)[key];
  return Array.isArray(value) ? (value.filter((v) => v && typeof v === 'object') as RawNamed[]) : [];
}

function elementLocation(el: RawNamed): FindingLocation {
  const apiName = el.name ?? null;
  return { elementLabel: el.label ?? apiName ?? 'unnamed element', elementApiName: apiName };
}

/** Every reference string and merge-field body anywhere under `node`. */
function collectReferences(node: unknown, out: string[]): void {
  if (node == null) return;
  if (typeof node === 'string') {
    for (const match of node.matchAll(MERGE_FIELD)) out.push(match[1] ?? '');
    return;
  }
  if (Array.isArray(node)) {
    node.forEach((item) => collectReferences(item, out));
    return;
  }
  if (typeof node === 'object') {
    for (const [key, value] of Object.entries(node as Record<string, unknown>)) {
      if (REFERENCE_KEYS.has(key)) {
        if (typeof value === 'string') out.push(value);
        else if (Array.isArray(value)) value.forEach((v) => typeof v === 'string' && out.push(v));
      }
      collectReferences(value, out);
    }
  }
}

/** Every connector target (`targetReference`) under `node`. */
function collectTargets(node: unknown, out: string[]): void {
  if (node == null || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    node.forEach((item) => collectTargets(item, out));
    return;
  }
  for (const [key, value] of Object.entries(node as Record<string, unknown>)) {
    if (key === 'targetReference' && typeof value === 'string' && value) out.push(value);
    else collectTargets(value, out);
  }
}

function elementGraph(metadata: RawFlowMetadata): Map<string, { el: RawNamed; targets: string[] }> {
  const graph = new Map<string, { el: RawNamed; targets: string[] }>();
  for (const list of ELEMENT_LISTS) {
    for (const el of listOf(metadata, list)) {
      if (!el.name) continue;
      const targets: string[] = [];
      collectTargets(el, targets);
      graph.set(el.name, { el, targets });
    }
  }
  return graph;
}

function reachableFrom(roots: string[], graph: Map<string, { targets: string[] }>): Set<string> {
  const seen = new Set<string>();
  const queue = [...roots];
  while (queue.length) {
    const next = queue.shift()!;
    if (seen.has(next)) continue;
    seen.add(next);
    for (const target of graph.get(next)?.targets ?? []) if (!seen.has(target)) queue.push(target);
  }
  return seen;
}

/** The start's trigger type, or null for a flow nothing triggers. */
function triggerTypeOf(metadata: RawFlowMetadata): string | null {
  const triggerType = metadata.start?.triggerType;
  return typeof triggerType === 'string' && triggerType ? triggerType : null;
}

interface TriggerWording {
  /** "record-triggered flow" and the like, without the article, for titles and messages. */
  flow: string;
  /** Where the start path runs, ending a sentence about a callout. */
  calloutWhen: string;
  calloutAdvice: string;
  waitAdvice: string;
}

const ASYNC_APEX_ADVICE =
  'Make the callout outside the transaction the trigger starts, for example from asynchronous Apex (a Queueable that allows callouts) called by an Apex action.';

const WAIT_ELSEWHERE_ADVICE =
  'Move the time-based work out of this flow: to a schedule-triggered flow, or to a scheduled path of an after-save record-triggered flow.';

/**
 * A before-save flow can only update the triggering record (Salesforce Help,
 * "Record-Triggered Flow Considerations"), so its advice points at an
 * after-save flow. For a before-delete flow, the "Scheduled Paths" page of
 * Salesforce Help lists "A record is deleted" among the record-triggered flows
 * that can have scheduled paths (marked under "A Condition Exists"). Whether
 * such a flow can have a scheduled or Run Asynchronously path was not
 * confirmed in an org, so its advice names neither.
 */
function recordTriggerAdvice(triggerType: string): Pick<TriggerWording, 'calloutAdvice' | 'waitAdvice'> {
  switch (triggerType) {
    case 'RecordAfterSave':
      return {
        calloutAdvice: 'Move the callout to a Run Asynchronously or scheduled path.',
        waitAdvice: 'Use a scheduled path for time-based work instead of a wait element.',
      };
    case 'RecordBeforeSave':
      return {
        calloutAdvice: 'Make the callout from the Run Asynchronously path of an after-save record-triggered flow instead.',
        waitAdvice: 'Do the time-based work on a scheduled path of an after-save record-triggered flow instead.',
      };
    case 'RecordBeforeDelete':
      return {
        calloutAdvice:
          'Make the callout from asynchronous Apex instead, for example a Queueable that allows callouts, enqueued by an Apex trigger when the record is deleted.',
        waitAdvice:
          'Save what the later work needs in another record, and do that work in a schedule-triggered flow instead.',
      };
    default:
      return { calloutAdvice: ASYNC_APEX_ADVICE, waitAdvice: WAIT_ELSEWHERE_ADVICE };
  }
}

function triggerWording(triggerType: string): TriggerWording {
  if (triggerType.startsWith('Record')) {
    return {
      flow: 'record-triggered flow',
      calloutWhen:
        triggerType === 'RecordBeforeDelete' ? 'while the record is being deleted' : 'while the record is being saved',
      ...recordTriggerAdvice(triggerType),
    };
  }
  if (triggerType === 'Scheduled') {
    return {
      flow: 'schedule-triggered flow',
      calloutWhen: 'on the path the schedule starts',
      calloutAdvice: ASYNC_APEX_ADVICE,
      waitAdvice:
        'Do the later work in its own schedule-triggered flow, set to run when that work is due, instead of pausing the interviews this schedule starts.',
    };
  }
  return {
    flow: triggerType === 'PlatformEvent' ? 'platform event-triggered flow' : 'triggered flow',
    calloutWhen: 'on the path the trigger starts',
    calloutAdvice: ASYNC_APEX_ADVICE,
    waitAdvice: WAIT_ELSEWHERE_ADVICE,
  };
}

export function checkUnusedResources(flow: NormalizedFlow, finding: FindingFactory): Finding[] {
  const refs: string[] = [];
  collectReferences(flow.metadata, refs);
  const used = new Set<string>();
  for (const ref of refs) {
    for (const segment of ref.split('.')) used.add(segment.trim().toLowerCase());
  }
  const findings: Finding[] = [];
  for (const list of RESOURCE_LISTS) {
    for (const resource of listOf(flow.metadata, list)) {
      const name = resource.name;
      if (!name || used.has(name.toLowerCase())) continue;
      findings.push(
        finding({
          ruleId: 'UNUSED_RESOURCE',
          scoreFamily: 'unused_resources',
          title: 'Unused resource',
          severity: 'medium',
          category: 'maintainability',
          message: `The resource "${name}" is not referenced anywhere in the flow.`,
          recommendation: 'Delete the resource, or use it where it was meant to be used.',
          location: { resourceName: name },
        }),
      );
    }
  }
  return findings;
}

export function checkUnreachableElements(flow: NormalizedFlow, finding: FindingFactory): Finding[] {
  const roots: string[] = [];
  collectTargets(flow.metadata.start ?? null, roots);
  const legacyStart = (flow.metadata as { startElementReference?: unknown }).startElementReference;
  if (typeof legacyStart === 'string' && legacyStart) roots.push(legacyStart);
  // With nothing to start from, every element would read as unreachable;
  // that says more about the metadata we were given than about the flow.
  if (roots.length === 0) return [];

  const graph = elementGraph(flow.metadata);
  const reached = reachableFrom(roots, graph);
  const findings: Finding[] = [];
  for (const [name, { el }] of graph) {
    if (reached.has(name)) continue;
    findings.push(
      finding({
        ruleId: 'UNREACHABLE_ELEMENT',
        scoreFamily: 'unreachable_elements',
        title: 'Unreachable element',
        severity: 'low',
        category: 'maintainability',
        message: `The element "${el.label ?? name}" cannot be reached from the start of the flow.`,
        recommendation: 'Connect the element to the flow or delete it.',
        location: elementLocation(el),
      }),
    );
  }
  return findings;
}

export function checkLoopsMissingNextValue(flow: NormalizedFlow, finding: FindingFactory): Finding[] {
  return listOf(flow.metadata, 'loops')
    .filter((loop) => {
      const next = loop.nextValueConnector as { targetReference?: unknown } | null | undefined;
      return !(next && typeof next.targetReference === 'string' && next.targetReference);
    })
    .map((loop) =>
      finding({
        ruleId: 'LOOP_MISSING_NEXT_VALUE',
        scoreFamily: 'loops_missing_next_value',
        title: 'Loop without a next-value connector',
        severity: 'high',
        category: 'reliability',
        message: `The loop "${loop.label ?? loop.name}" has no "For Each Item" (next value) connector.`,
        recommendation: 'Connect the loop to the elements that should run for each item.',
        location: elementLocation(loop),
      }),
    );
}

export function checkTriggerSyncCallouts(flow: NormalizedFlow, finding: FindingFactory): Finding[] {
  const triggerType = triggerTypeOf(flow.metadata);
  if (!triggerType) return [];
  const start = flow.metadata.start;
  const syncRoot = start?.connector?.targetReference;
  if (!syncRoot) return [];
  // Only the start's own connector is the path the trigger runs at once;
  // scheduledPaths (including Run Asynchronously) are async and may call out.
  const reached = reachableFrom([syncRoot], elementGraph(flow.metadata));
  const words = triggerWording(triggerType);
  const isRecord = triggerType.startsWith('Record');
  return listOf(flow.metadata, 'actionCalls')
    .filter((a) => a.actionType === 'externalService' && a.name && reached.has(a.name))
    .map((action) =>
      finding({
        ruleId: 'TRIGGER_SYNC_CALLOUT',
        scoreFamily: 'trigger_sync_callouts',
        title: isRecord
          ? 'Callout on the immediate path of a record-triggered flow'
          : `Callout on the start path of a ${words.flow}`,
        severity: 'high',
        category: 'performance',
        message: `The action "${action.label ?? action.name}" calls an external service ${words.calloutWhen}.`,
        recommendation: words.calloutAdvice,
        location: elementLocation(action),
      }),
    );
}

export function checkTriggerWaitEvents(flow: NormalizedFlow, finding: FindingFactory): Finding[] {
  const triggerType = triggerTypeOf(flow.metadata);
  if (!triggerType) return [];
  const words = triggerWording(triggerType);
  return listOf(flow.metadata, 'waits').map((wait) =>
    finding({
      ruleId: 'TRIGGER_WAIT_EVENT',
      scoreFamily: 'trigger_wait_events',
      title: `Wait element in a ${words.flow}`,
      severity: 'high',
      category: 'performance',
      message: `The wait element "${wait.label ?? wait.name}" is in a ${words.flow}.`,
      recommendation: words.waitAdvice,
      location: elementLocation(wait),
    }),
  );
}
