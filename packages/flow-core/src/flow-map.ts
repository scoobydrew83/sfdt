// One cross-object view of when flows run: record-triggered flows per object
// and timing with their trigger order, schedule-triggered flows with their
// next run, and whether each flow has Flow tests and element coverage.
// Pure shaping over Tooling API records the caller has already fetched.

import { compareTriggerOrder, findOrderIssues, readTriggerOrder } from './trigger-order.js';
import type { RawFlowMetadata } from './normalize.js';
import { FREQUENCY, parseSchedule, type FlowRecord, type ParsedSchedule } from './scheduled-calc.js';

export interface FlowMapCandidate {
  developerName: string;
  /** The flow's full API name (`namespace__Name`), which breaks ties. Defaults to `developerName`. */
  apiName?: string;
  label: string;
  flowDefinitionId?: string | null;
  /** Id of the active Flow version, which is what coverage rows point at. */
  flowVersionId?: string | null;
  /** VersionNumber of the active Flow version, which result rows name. */
  versionNumber?: number | null;
  metadata: RawFlowMetadata;
}

/** A FlowTest and the flow it tests (FlowTest Metadata.flowApiName). */
export interface FlowMapTest {
  testName: string;
  flowApiName: string;
}

/**
 * Tooling FlowTestResult row (FlowTest.DeveloperName, FlowDefinition.DeveloperName,
 * Result, TestStartDateTime, FlowVersionNumber). A row without FlowVersionNumber
 * says nothing about the version the test ran against.
 */
export interface FlowTestResultRow {
  FlowDefinitionId?: string | null;
  FlowDefinition?: { DeveloperName?: string | null } | null;
  FlowTest?: { DeveloperName?: string | null } | null;
  Result?: string | null;
  TestStartDateTime?: string | null;
  FlowVersionNumber?: number | null;
}

/** Tooling Flow (version) row: which flow and which version a FlowVersionId is. */
export interface FlowVersionRow {
  Id?: string | null;
  DefinitionId?: string | null;
  VersionNumber?: number | null;
}

/** Tooling FlowTestCoverage row: one per test and flow version. */
export interface FlowTestCoverageRow {
  FlowVersionId?: string | null;
  NumElementsCovered?: number | null;
  NumElementsNotCovered?: number | null;
}

/** Tooling FlowElementTestCoverage row: one per covered element and test. */
export interface FlowElementTestCoverageRow {
  FlowVersionId?: string | null;
  ElementName?: string | null;
}

export interface FlowMapTestData {
  tests: FlowMapTest[];
  /**
   * Names of Flow tests whose target flow could not be read (the per-test
   * read failed or had no `flowApiName`). A name that also appears in
   * `results` is placed on the flow those rows name; any other makes every
   * flow's tests unknown, because the test may cover any of them.
   */
  unresolvedTests?: string[];
  /** Null when the results could not be read: every flow's results are then unknown. */
  results?: FlowTestResultRow[] | null;
  /**
   * False when `results` holds only the newest rows (the query hit a row cap).
   * A tested flow with a test that has no row in what was read then shows its
   * results as unknown rather than "never run".
   */
  resultsComplete?: boolean;
  /** Null when the coverage rows could not be read: coverage is then unknown, not absent. */
  coverage?: FlowTestCoverageRow[] | null;
  /** Null when the element-level rows could not be read; coverage then uses the best single test. */
  elementCoverage?: FlowElementTestCoverageRow[] | null;
  /**
   * The Flow version rows behind every coverage row that points at no active
   * version. Coverage rows stay on the version a run wrote them for (seen in
   * the org check, not in the saved captures), so after a new version is
   * activated they name an obsolete one. A version missing
   * from the list no longer exists. Null or absent when they could not be
   * read: a tested flow with no coverage on its active version then shows its
   * coverage as unknown, because older rows may be its own.
   */
  coverageVersions?: FlowVersionRow[] | null;
}

export interface FlowMapOptions {
  /**
   * The org's time zone (Organization.TimeZoneSidKey). Every schedule-triggered
   * flow runs on this zone's wall clock: Salesforce Help bases the start time
   * on the org's default time zone. In the org check (not in the saved
   * captures) the org also refused `timeZoneSidKey` on a schedule-triggered
   * flow, and the activating user's zone did not count.
   * When it is not known the next run is reported as unknown.
   */
  orgTimeZone?: string | null;
}

export type FlowMapTiming = 'BeforeSave' | 'AfterSave' | 'BeforeDelete' | 'Unknown';

export interface FlowMapCoverage {
  elementsCovered: number;
  elementsTotal: number;
  percent: number;
}

export interface FlowMapTests {
  count: number;
  names: string[];
  /** VersionNumber of the active version; null when the org did not return it. */
  activeVersion: number | null;
  /**
   * The newest result of each test, whichever version it ran against (see
   * `latestResultVersions` and `staleResults`). Null when the results could
   * not be read at all.
   */
  latestResults: Record<string, string> | null;
  /** The version each newest result ran against; null for a row that does not say. */
  latestResultVersions: Record<string, number | null> | null;
  /** Tests whose newest result ran against a version other than the active one. */
  staleResults: string[];
  /** Start of the newest run of any of these tests, on any version. */
  lastRunAt: string | null;
  /** Element coverage of the active version only. */
  coverage: FlowMapCoverage | null;
  /**
   * Other versions of this flow that have coverage rows, listed only when the
   * active version has none: the tests last ran with coverage on those
   * versions, not on the one that runs now.
   */
  staleCoverageVersions: number[];
  /**
   * Parts that could not be read in full for this flow, so an empty or null
   * value there means "unknown", not "none": `results` (latestResults /
   * lastRunAt), `resultVersions` (the version a newest result ran against, or
   * the active version, is not known) and `coverage`.
   */
  unknown: Array<'results' | 'resultVersions' | 'coverage'>;
}

export interface FlowMapGroupFlow {
  developerName: string;
  /** The full API name, with the namespace. */
  apiName: string;
  label: string;
  event: string | null;
  triggerOrder: number | null;
  orderIssue: 'unset' | 'duplicate' | null;
  scheduledPaths: number;
  hasTests: boolean | null;
  coveragePercent: number | null;
}

export interface FlowMapGroup {
  objectApiName: string;
  timing: FlowMapTiming;
  flows: FlowMapGroupFlow[];
  /** API names, as in `duplicateOrders`. */
  unsetOrder: string[];
  duplicateOrders: Array<{ triggerOrder: number; flows: string[] }>;
}

export interface FlowMapScheduled {
  developerName: string;
  apiName: string;
  label: string;
  objectApiName: string | null;
  frequency: string | null;
  startDate: string | null;
  startTime: string | null;
  /** The org's time zone, which the next run was worked out in; null when it could not be read. */
  timeZone: string | null;
  /** Wall-clock time in `timeZone` (`YYYY-MM-DDTHH:mm`); null when it will not run again or is unknown. */
  nextRun: string | null;
  /** `scheduled` (nextRun set), `none` (it will not run again) or `unknown` (see nextRunUnknownReason). */
  nextRunStatus: 'scheduled' | 'none' | 'unknown';
  nextRunUnknownReason: string | null;
  hasTests: boolean | null;
  coveragePercent: number | null;
}

export interface FlowMapFlow {
  developerName: string;
  apiName: string;
  label: string;
  processType: string | null;
  trigger: 'Record' | 'Scheduled' | 'PlatformEvent' | 'None' | 'Other';
  /** Null when the test data could not be read: unknown, not absent. */
  tests: FlowMapTests | null;
}

export interface FlowMap {
  summary: {
    activeFlows: number;
    recordTriggeredGroups: number;
    groupsWithUnsetOrder: number;
    groupsWithDuplicateOrder: number;
    scheduledFlows: number;
    flowsWithTests: number | null;
    flowsWithoutTests: number | null;
    testDataAvailable: boolean;
  };
  recordTriggered: FlowMapGroup[];
  scheduled: FlowMapScheduled[];
  flows: FlowMapFlow[];
}

const TIMINGS: Record<string, FlowMapTiming> = {
  recordbeforesave: 'BeforeSave',
  recordaftersave: 'AfterSave',
  recordbeforedelete: 'BeforeDelete',
};

function str(v: unknown): string | null {
  return typeof v === 'string' && v ? v : null;
}

function triggerKind(meta: RawFlowMetadata): FlowMapFlow['trigger'] {
  const t = str(meta.start?.triggerType);
  if (!t) return 'None';
  if (t.startsWith('Record')) return 'Record';
  if (t === 'Scheduled') return 'Scheduled';
  if (t === 'PlatformEvent') return 'PlatformEvent';
  return 'Other';
}

function pad(n: number): string {
  return String(n).padStart(2, '0');
}

const DAY_MS = 86_400_000;

/**
 * The wall-clock time of `instant` in `timeZone`, as milliseconds of a UTC
 * date with the same fields (so date arithmetic on it has no daylight-saving
 * jumps and does not depend on the machine's own time zone). Throws a
 * RangeError for a time zone the runtime does not know.
 */
function wallClockIn(instant: Date, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
    second: 'numeric',
  }).formatToParts(instant);
  const get = (type: string): number => Number(parts.find((p) => p.type === type)?.value);
  return Date.UTC(get('year'), get('month') - 1, get('day'), get('hour') % 24, get('minute'), get('second'));
}

function formatWallClock(ms: number): string {
  const d = new Date(ms);
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}T${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
}

/**
 * The next run on the zone's wall clock, or null when a one-time schedule has
 * passed. Same rules as `calculateNextRun` with no activation date, but on
 * wall-clock values rather than the machine's local clock: the schedule
 * (`startDate`, `startTime`) is a wall-clock reading in the org's time zone,
 * whatever the `Z` on the stored time says (Salesforce Help bases the start
 * time on the org's default time zone; the org check agreed, but that is not
 * in the saved captures), so `now` must be too.
 */
function nextRunOnWallClock(parsed: ParsedSchedule, startDate: string, now: number): string | null {
  const [y, m, d] = startDate.split('-').map(Number) as [number, number, number];
  const start = Date.UTC(y, m - 1, d, parsed.startTimeHours, parsed.startTimeMinutes);
  if (parsed.frequency === FREQUENCY.ONCE) return start >= now ? formatWallClock(start) : null;
  const base = new Date(Math.max(start, now));
  let candidate = Date.UTC(
    base.getUTCFullYear(),
    base.getUTCMonth(),
    base.getUTCDate(),
    parsed.startTimeHours,
    parsed.startTimeMinutes,
  );
  let step = DAY_MS;
  if (parsed.frequency === FREQUENCY.WEEKLY) {
    const target = new Date(start).getUTCDay();
    candidate += ((target - new Date(candidate).getUTCDay() + 7) % 7) * DAY_MS;
    step = 7 * DAY_MS;
  }
  while (candidate < start || candidate < now) candidate += step;
  return formatWallClock(candidate);
}

function nextRunFor(
  parsed: ParsedSchedule | null,
  startDate: string | null,
  timeZone: string | null,
  now: Date,
): Pick<FlowMapScheduled, 'nextRun' | 'nextRunStatus' | 'nextRunUnknownReason'> {
  const unknown = (reason: string) => ({ nextRun: null, nextRunStatus: 'unknown' as const, nextRunUnknownReason: reason });
  if (!parsed || !startDate) return unknown('The schedule (frequency, start date and start time) could not be read');
  if (!timeZone) return unknown("The org's time zone is not known");
  let wallNow: number;
  try {
    wallNow = wallClockIn(now, timeZone);
  } catch {
    return unknown(`Unknown time zone "${timeZone}"`);
  }
  const next = nextRunOnWallClock(parsed, startDate, wallNow);
  return next
    ? { nextRun: next, nextRunStatus: 'scheduled', nextRunUnknownReason: null }
    : { nextRun: null, nextRunStatus: 'none', nextRunUnknownReason: null };
}

function versionOf(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

/**
 * `activeVersionIds` holds the active version of every candidate: coverage rows
 * on one of those belong to that flow, never to an older version of this one.
 */
function testsFor(candidate: FlowMapCandidate, data: FlowMapTestData, activeVersionIds: ReadonlySet<string>): FlowMapTests {
  const name = candidate.developerName.toLowerCase();
  const names = new Set<string>();
  for (const t of data.tests) if (t.flowApiName.toLowerCase() === name) names.add(t.testName);
  const activeVersion = versionOf(candidate.versionNumber);

  const latest = new Map<string, { result: string; at: string; version: number | null }>();
  let lastRunAt: string | null = null;
  for (const row of data.results ?? []) {
    const sameDefinition =
      (candidate.flowDefinitionId && row.FlowDefinitionId === candidate.flowDefinitionId) ||
      str(row.FlowDefinition?.DeveloperName)?.toLowerCase() === name;
    if (!sameDefinition) continue;
    const test = str(row.FlowTest?.DeveloperName);
    const at = str(row.TestStartDateTime) ?? '';
    if (test) {
      names.add(test);
      const prev = latest.get(test);
      if (!prev || at > prev.at) {
        latest.set(test, { result: str(row.Result) ?? 'Unknown', at, version: versionOf(row.FlowVersionNumber) });
      }
    }
    if (at && (!lastRunAt || at > lastRunAt)) lastRunAt = at;
  }

  const unknown: FlowMapTests['unknown'] = [];
  const resultsRead = Array.isArray(data.results);
  if (!resultsRead) {
    if (names.size > 0) unknown.push('results');
  } else if (data.resultsComplete === false && [...names].some((n) => !latest.has(n))) {
    unknown.push('results');
  }
  const newest = [...latest.values()];
  if (newest.length > 0 && (activeVersion === null || newest.some((r) => r.version === null))) {
    unknown.push('resultVersions');
  }

  let coverage: FlowMapCoverage | null = null;
  const staleCoverageVersions: number[] = [];
  const version = candidate.flowVersionId;
  const coverageRead = Array.isArray(data.coverage);
  if (names.size > 0 && !coverageRead) unknown.push('coverage');
  const rows = version ? (data.coverage ?? []).filter((r) => r.FlowVersionId === version) : [];
  if (rows.length > 0) {
    const totals = rows.map((r) => (r.NumElementsCovered ?? 0) + (r.NumElementsNotCovered ?? 0));
    const elementsTotal = Math.max(...totals);
    let elementsCovered = Math.max(...rows.map((r) => r.NumElementsCovered ?? 0));
    if (data.elementCoverage) {
      const distinct = new Set(
        data.elementCoverage.filter((r) => r.FlowVersionId === version && r.ElementName).map((r) => r.ElementName),
      );
      elementsCovered = Math.min(elementsTotal, Math.max(elementsCovered, distinct.size));
    }
    coverage = {
      elementsCovered,
      elementsTotal,
      percent: elementsTotal > 0 ? Math.round((elementsCovered / elementsTotal) * 100) : 0,
    };
  } else if (names.size > 0 && coverageRead) {
    // No rows on the active version: say whether the tests left rows on another one.
    const otherIds = new Set(
      (data.coverage ?? [])
        .map((r) => str(r.FlowVersionId))
        .filter((id): id is string => !!id && !activeVersionIds.has(id)),
    );
    if (otherIds.size > 0 && !Array.isArray(data.coverageVersions)) {
      unknown.push('coverage');
    } else {
      const found = new Set<number>();
      for (const v of data.coverageVersions ?? []) {
        const n = versionOf(v.VersionNumber);
        const own = candidate.flowDefinitionId && v.DefinitionId === candidate.flowDefinitionId;
        if (own && n !== null && otherIds.has(str(v.Id) ?? '') && n !== activeVersion) found.add(n);
      }
      staleCoverageVersions.push(...[...found].sort((a, b) => a - b));
    }
  }

  const sortedNames = [...names].sort();
  let latestResults: Record<string, string> | null = null;
  let latestResultVersions: Record<string, number | null> | null = null;
  const staleResults: string[] = [];
  if (resultsRead) {
    latestResults = {};
    latestResultVersions = {};
    for (const n of sortedNames) {
      const hit = latest.get(n);
      if (!hit) continue;
      latestResults[n] = hit.result;
      latestResultVersions[n] = hit.version;
      if (hit.version !== null && activeVersion !== null && hit.version !== activeVersion) staleResults.push(n);
    }
  }
  return {
    count: sortedNames.length,
    names: sortedNames,
    activeVersion,
    latestResults,
    latestResultVersions,
    staleResults,
    lastRunAt,
    coverage,
    staleCoverageVersions,
    unknown,
  };
}

/**
 * True when every Flow test is placed on a flow: each test whose own record
 * could not be read has at least one result row that names its flow.
 */
function everyTestPlaced(data: FlowMapTestData): boolean {
  const unresolved = data.unresolvedTests ?? [];
  if (unresolved.length === 0) return true;
  const placed = new Set<string>();
  for (const row of data.results ?? []) {
    const test = str(row.FlowTest?.DeveloperName);
    if (test && (str(row.FlowDefinitionId) || str(row.FlowDefinition?.DeveloperName))) placed.add(test);
  }
  return unresolved.every((n) => placed.has(n));
}

const apiNameOf = (c: FlowMapCandidate): string => c.apiName ?? c.developerName;

/**
 * Build the map. `testData` null means the test objects could not be read;
 * every test field is then null (unknown) rather than "no tests". The same
 * holds when a Flow test could not be read and no result row says which flow
 * it tests. `now` is an instant; each schedule's next run is worked out on the
 * wall clock of `options.orgTimeZone`.
 */
export function buildFlowMap(
  candidates: readonly FlowMapCandidate[],
  rawTestData: FlowMapTestData | null,
  now: Date = new Date(),
  options: FlowMapOptions = {},
): FlowMap {
  const testData = rawTestData && everyTestPlaced(rawTestData) ? rawTestData : null;
  const activeVersionIds = new Set(candidates.map((c) => str(c.flowVersionId)).filter((id): id is string => !!id));
  const flows: FlowMapFlow[] = candidates
    .map((c) => ({
      developerName: c.developerName,
      apiName: apiNameOf(c),
      label: c.label,
      processType: str(c.metadata.processType),
      trigger: triggerKind(c.metadata),
      tests: testData ? testsFor(c, testData, activeVersionIds) : null,
    }))
    .sort((a, b) => a.apiName.localeCompare(b.apiName));
  const byName = new Map(flows.map((f) => [f.apiName, f]));
  const hasTests = (n: string): boolean | null => {
    const t = byName.get(n)?.tests;
    return t ? t.count > 0 : null;
  };
  const coveragePercent = (n: string): number | null => byName.get(n)?.tests?.coverage?.percent ?? null;

  const groups = new Map<string, FlowMapGroup>();
  const scheduled: FlowMapScheduled[] = [];
  for (const c of candidates) {
    const start = c.metadata.start;
    const kind = triggerKind(c.metadata);
    if (kind === 'Record') {
      const objectApiName = str(start?.object) ?? 'Unknown';
      const timing = TIMINGS[String(start?.triggerType).toLowerCase()] ?? 'Unknown';
      const key = `${objectApiName}::${timing}`;
      let group = groups.get(key);
      if (!group) {
        group = { objectApiName, timing, flows: [], unsetOrder: [], duplicateOrders: [] };
        groups.set(key, group);
      }
      group.flows.push({
        developerName: c.developerName,
        apiName: apiNameOf(c),
        label: c.label,
        event: str(start?.recordTriggerType),
        triggerOrder: readTriggerOrder(c.metadata.triggerOrder).triggerOrder,
        orderIssue: null,
        scheduledPaths: Array.isArray(start?.scheduledPaths) ? start.scheduledPaths.length : 0,
        hasTests: hasTests(apiNameOf(c)),
        coveragePercent: coveragePercent(apiNameOf(c)),
      });
    } else if (kind === 'Scheduled') {
      const schedule = (start?.schedule ?? {}) as { frequency?: unknown; startDate?: unknown; startTime?: unknown };
      const parsed = parseSchedule({ Metadata: c.metadata } as FlowRecord);
      const timeZone = str(options.orgTimeZone);
      scheduled.push({
        developerName: c.developerName,
        apiName: apiNameOf(c),
        label: c.label,
        objectApiName: str(start?.object),
        frequency: str(schedule.frequency),
        startDate: str(schedule.startDate),
        startTime: parsed ? `${pad(parsed.startTimeHours)}:${pad(parsed.startTimeMinutes)}` : null,
        timeZone,
        ...nextRunFor(parsed, str(schedule.startDate), timeZone, now),
        hasTests: hasTests(apiNameOf(c)),
        coveragePercent: coveragePercent(apiNameOf(c)),
      });
    }
  }

  const recordTriggered = [...groups.values()]
    .map((group) => {
      const orderable = (f: FlowMapGroupFlow) => ({ name: f.apiName, triggerOrder: f.triggerOrder });
      group.flows.sort((a, b) => compareTriggerOrder(orderable(a), orderable(b)));
      const issues = findOrderIssues(group.flows.map(orderable));
      const shared = new Map<number, string[]>();
      group.flows.forEach((f, i) => {
        // Every value here was read or is null, so no issue is 'unreadable'.
        f.orderIssue = issues[i] as FlowMapGroupFlow['orderIssue'];
        if (f.orderIssue === 'unset') group.unsetOrder.push(f.apiName);
        if (f.orderIssue === 'duplicate') {
          shared.set(f.triggerOrder!, [...(shared.get(f.triggerOrder!) ?? []), f.apiName]);
        }
      });
      for (const [triggerOrder, names] of shared) group.duplicateOrders.push({ triggerOrder, flows: names });
      return group;
    })
    .sort(
      (a, b) => a.objectApiName.localeCompare(b.objectApiName) || a.timing.localeCompare(b.timing),
    );
  scheduled.sort((a, b) => a.apiName.localeCompare(b.apiName));

  const withTests = testData ? flows.filter((f) => (f.tests?.count ?? 0) > 0).length : null;
  return {
    summary: {
      activeFlows: flows.length,
      recordTriggeredGroups: recordTriggered.length,
      groupsWithUnsetOrder: recordTriggered.filter((g) => g.unsetOrder.length > 0).length,
      groupsWithDuplicateOrder: recordTriggered.filter((g) => g.duplicateOrders.length > 0).length,
      scheduledFlows: scheduled.length,
      flowsWithTests: withTests,
      flowsWithoutTests: withTests === null ? null : flows.length - withTests,
      testDataAvailable: testData !== null,
    },
    recordTriggered,
    scheduled,
    flows,
  };
}
