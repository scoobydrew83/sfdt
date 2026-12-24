// G19: the cross-object map of triggered flows. Inputs mirror Tooling API
// records (Flow.Metadata and the FlowTest / FlowTestResult /
// FlowTestCoverage / FlowElementTestCoverage rows) with placeholder ids.

import { describe, it, expect } from 'vitest';
import { buildFlowMap, type FlowMapCandidate } from '../src/flow-map.js';

const recordFlow = (
  developerName: string,
  object: string,
  triggerType: string,
  recordTriggerType: string,
  triggerOrder: number | null,
): FlowMapCandidate => ({
  developerName,
  label: developerName.replace(/_/g, ' '),
  flowDefinitionId: `300_DEF_${developerName}`,
  flowVersionId: `301_VER_${developerName}`,
  versionNumber: 1,
  metadata: {
    processType: 'AutoLaunchedFlow',
    triggerOrder,
    start: { object, triggerType, recordTriggerType, connector: null, scheduledPaths: [] },
  },
});

const candidates: FlowMapCandidate[] = [
  recordFlow('Account_Set_Region', 'Account', 'RecordBeforeSave', 'CreateAndUpdate', 10),
  recordFlow('Account_Default_Owner', 'Account', 'RecordBeforeSave', 'Create', 10),
  recordFlow('Account_Stamp', 'Account', 'RecordBeforeSave', 'Update', null),
  recordFlow('Account_Notify', 'Account', 'RecordAfterSave', 'Update', 200),
  recordFlow('Case_Route', 'Case', 'RecordAfterSave', 'Create', null),
  recordFlow('Case_Cleanup', 'Case', 'RecordBeforeDelete', 'Delete', null),
  {
    developerName: 'Nightly_Close',
    label: 'Nightly close',
    flowDefinitionId: '300_DEF_Nightly_Close',
    flowVersionId: '301_VER_Nightly_Close',
    versionNumber: 1,
    metadata: {
      processType: 'AutoLaunchedFlow',
      start: {
        triggerType: 'Scheduled',
        object: 'Opportunity',
        schedule: { frequency: 'Daily', startDate: '2026-01-05', startTime: '02:00:00.000Z' },
        connector: null,
      },
    },
  },
  {
    developerName: 'Intake_Screen',
    label: 'Intake screen',
    flowDefinitionId: '300_DEF_Intake_Screen',
    flowVersionId: '301_VER_Intake_Screen',
    metadata: { processType: 'Flow', screens: [{ name: 'S1', label: 'S1' }] },
  },
];

const testData = {
  tests: [
    { testName: 'Region_Is_Set', flowApiName: 'Account_Set_Region' },
    { testName: 'Region_Blank', flowApiName: 'Account_Set_Region' },
    { testName: 'Closes_Old', flowApiName: 'Nightly_Close' },
  ],
  results: [
    {
      FlowDefinitionId: '300_DEF_Account_Set_Region',
      FlowDefinition: { DeveloperName: 'Account_Set_Region' },
      FlowTest: { DeveloperName: 'Region_Is_Set' },
      Result: 'Pass',
      TestStartDateTime: '2026-12-01T10:00:00.000+0000',
      FlowVersionNumber: 1,
    },
    {
      FlowDefinitionId: '300_DEF_Account_Set_Region',
      FlowDefinition: { DeveloperName: 'Account_Set_Region' },
      FlowTest: { DeveloperName: 'Region_Blank' },
      Result: 'Fail',
      TestStartDateTime: '2026-12-02T10:00:00.000+0000',
      FlowVersionNumber: 1,
    },
    {
      FlowDefinitionId: '300_DEF_Account_Set_Region',
      FlowDefinition: { DeveloperName: 'Account_Set_Region' },
      FlowTest: { DeveloperName: 'Region_Is_Set' },
      Result: 'Fail',
      TestStartDateTime: '2026-11-01T10:00:00.000+0000',
      FlowVersionNumber: 1,
    },
  ],
  coverage: [
    { FlowVersionId: '301_VER_Account_Set_Region', NumElementsCovered: 2, NumElementsNotCovered: 2 },
    { FlowVersionId: '301_VER_Account_Set_Region', NumElementsCovered: 1, NumElementsNotCovered: 3 },
    { FlowVersionId: '301_VER_OLD_Account_Set_Region', NumElementsCovered: 4, NumElementsNotCovered: 0 },
  ],
  // The Flow version behind each coverage row that points at no active version.
  coverageVersions: [
    { Id: '301_VER_OLD_Account_Set_Region', DefinitionId: '300_DEF_Account_Set_Region', VersionNumber: 2 },
  ],
  elementCoverage: [
    { FlowVersionId: '301_VER_Account_Set_Region', ElementName: 'Set_Region' },
    { FlowVersionId: '301_VER_Account_Set_Region', ElementName: 'Check_Country' },
    { FlowVersionId: '301_VER_Account_Set_Region', ElementName: 'Check_Country' },
    { FlowVersionId: '301_VER_Account_Set_Region', ElementName: 'Default_Region' },
  ],
};

// 2026-12-19 12:00 in Los Angeles (PST, UTC-8), whatever zone runs the test.
const NOW = new Date('2026-12-19T20:00:00Z');
const ORG = { orgTimeZone: 'America/Los_Angeles' };

describe('G19: flow map', () => {
  const map = buildFlowMap(candidates, testData, NOW, ORG);

  it('G19: groups record-triggered flows per object and timing, in trigger order', () => {
    expect(map.recordTriggered.map((g) => `${g.objectApiName}/${g.timing}`)).toEqual([
      'Account/AfterSave',
      'Account/BeforeSave',
      'Case/AfterSave',
      'Case/BeforeDelete',
    ]);
    const before = map.recordTriggered.find((g) => g.objectApiName === 'Account' && g.timing === 'BeforeSave')!;
    expect(before.flows.map((f) => [f.developerName, f.triggerOrder, f.event])).toEqual([
      ['Account_Default_Owner', 10, 'Create'],
      ['Account_Set_Region', 10, 'CreateAndUpdate'],
      ['Account_Stamp', null, 'Update'],
    ]);
  });

  it('G19: flags unset and duplicate trigger order values in a group', () => {
    const before = map.recordTriggered.find((g) => g.objectApiName === 'Account' && g.timing === 'BeforeSave')!;
    expect(before.unsetOrder).toEqual(['Account_Stamp']);
    expect(before.duplicateOrders).toEqual([
      { triggerOrder: 10, flows: ['Account_Default_Owner', 'Account_Set_Region'] },
    ]);
    expect(before.flows.map((f) => f.orderIssue)).toEqual(['duplicate', 'duplicate', 'unset']);
    // A flow alone in its group has nothing to be ordered against.
    const caseAfter = map.recordTriggered.find((g) => g.objectApiName === 'Case' && g.timing === 'AfterSave')!;
    expect(caseAfter.unsetOrder).toEqual([]);
    expect(caseAfter.flows[0]!.orderIssue).toBeNull();
    expect(map.summary).toMatchObject({ recordTriggeredGroups: 4, groupsWithUnsetOrder: 1, groupsWithDuplicateOrder: 1 });
  });

  it('U096: the map lists flows without a value between 1,000 and 1,001, as Salesforce runs them', () => {
    const flows = [
      recordFlow('Late', 'Lead', 'RecordAfterSave', 'Create', 1500),
      recordFlow('No_Order', 'Lead', 'RecordAfterSave', 'Create', null),
      recordFlow('Early', 'Lead', 'RecordAfterSave', 'Create', 1000),
    ];
    const group = buildFlowMap(flows, null).recordTriggered[0]!;
    expect(group.flows.map((f) => f.developerName)).toEqual(['Early', 'No_Order', 'Late']);
  });

  it('U096: ties and names in the map use the full API name, with the namespace', () => {
    const managed = (ns: string, name: string, triggerOrder: number | null): FlowMapCandidate => ({
      ...recordFlow(name, 'Lead', 'RecordAfterSave', 'Create', triggerOrder),
      apiName: `${ns}__${name}`,
      flowDefinitionId: `300_DEF_${ns}`,
    });
    const built = buildFlowMap(
      [
        managed('zz', 'Aaa', 10),
        recordFlow('Mid', 'Lead', 'RecordAfterSave', 'Create', 10),
        managed('bb', 'Sync', null),
        managed('aa', 'Sync', null),
      ],
      {
        tests: [],
        results: [{ FlowDefinitionId: '300_DEF_bb', FlowTest: { DeveloperName: 'T' }, Result: 'Pass', TestStartDateTime: '2026-12-01T10:00:00.000+0000' }],
      },
    );
    const group = built.recordTriggered[0]!;
    expect(group.flows.map((f) => f.apiName)).toEqual(['Mid', 'zz__Aaa', 'aa__Sync', 'bb__Sync']);
    expect(group.duplicateOrders).toEqual([{ triggerOrder: 10, flows: ['Mid', 'zz__Aaa'] }]);
    expect(group.unsetOrder).toEqual(['aa__Sync', 'bb__Sync']);
    // Two flows with one DeveloperName keep their own test data.
    expect(group.flows.map((f) => f.hasTests)).toEqual([false, false, false, true]);
    expect(built.flows.map((f) => f.apiName)).toEqual(['aa__Sync', 'bb__Sync', 'Mid', 'zz__Aaa']);
  });

  it('G19: lists schedule-triggered flows with their next run in the org time zone', () => {
    expect(map.scheduled).toEqual([
      expect.objectContaining({
        developerName: 'Nightly_Close',
        objectApiName: 'Opportunity',
        frequency: 'Daily',
        startDate: '2026-01-05',
        startTime: '02:00',
        timeZone: 'America/Los_Angeles',
        nextRun: '2026-12-20T02:00',
        nextRunStatus: 'scheduled',
        nextRunUnknownReason: null,
        hasTests: true,
      }),
    ]);
  });

  it('G19: says for every flow whether it has Flow tests, their latest results and element coverage', () => {
    const region = map.flows.find((f) => f.developerName === 'Account_Set_Region')!;
    expect(region.tests).toEqual({
      count: 2,
      names: ['Region_Blank', 'Region_Is_Set'],
      activeVersion: 1,
      latestResults: { Region_Blank: 'Fail', Region_Is_Set: 'Pass' },
      latestResultVersions: { Region_Blank: 1, Region_Is_Set: 1 },
      staleResults: [],
      lastRunAt: '2026-12-02T10:00:00.000+0000',
      coverage: { elementsCovered: 3, elementsTotal: 4, percent: 75 },
      staleCoverageVersions: [],
      unknown: [],
    });
    const screen = map.flows.find((f) => f.developerName === 'Intake_Screen')!;
    expect(screen.tests).toEqual({
      count: 0,
      names: [],
      activeVersion: null,
      latestResults: {},
      latestResultVersions: {},
      staleResults: [],
      lastRunAt: null,
      coverage: null,
      staleCoverageVersions: [],
      unknown: [],
    });
    expect(map.summary).toMatchObject({ activeFlows: 8, flowsWithTests: 2, flowsWithoutTests: 6, testDataAvailable: true });
  });

  it('G19: uses the best single test when element-level coverage rows are missing', () => {
    const noElements = buildFlowMap(candidates, { ...testData, elementCoverage: null }, NOW, ORG);
    const region = noElements.flows.find((f) => f.developerName === 'Account_Set_Region')!;
    expect(region.tests?.coverage).toEqual({ elementsCovered: 2, elementsTotal: 4, percent: 50 });
  });

  it('G19: reports tests as unknown, not absent, when the test data could not be read', () => {
    const unknown = buildFlowMap(candidates, null, NOW, ORG);
    expect(unknown.flows.every((f) => f.tests === null)).toBe(true);
    expect(unknown.summary).toMatchObject({ flowsWithTests: null, flowsWithoutTests: null, testDataAvailable: false });
    expect(unknown.recordTriggered[0]!.flows[0]!.hasTests).toBeNull();
  });
});

const scheduledFlow = (
  developerName: string,
  frequency: string,
  startDate: string,
  startTime: string,
  timeZoneSidKey: string | null = null,
): FlowMapCandidate => ({
  developerName,
  label: developerName,
  flowDefinitionId: `300_DEF_${developerName}`,
  flowVersionId: `301_VER_${developerName}`,
  metadata: {
    processType: 'AutoLaunchedFlow',
    timeZoneSidKey,
    start: { triggerType: 'Scheduled', schedule: { frequency, startDate, startTime }, connector: null },
  } as FlowMapCandidate['metadata'],
});

const nextRunOf = (c: FlowMapCandidate, now: Date, orgTimeZone: string | null) =>
  buildFlowMap([c], { tests: [] }, now, { orgTimeZone }).scheduled[0]!;

// These tests give "now" as an instant (UTC) and must pass whatever TZ the
// machine runs in: run this file under TZ=UTC, TZ=Asia/Tokyo and
// TZ=America/Los_Angeles.
describe('G19: next run in the org time zone, not the machine time zone', () => {
  it('G19: a Los Angeles org at 2026-12-18 19:00 local still runs today at 23:00', () => {
    const daily = scheduledFlow('LA_Daily', 'Daily', '2026-01-01', '23:00:00.000Z');
    const run = nextRunOf(daily, new Date('2026-12-19T03:00:00Z'), 'America/Los_Angeles');
    expect(run).toMatchObject({ nextRun: '2026-12-18T23:00', nextRunStatus: 'scheduled', timeZone: 'America/Los_Angeles' });
  });

  it('G19: a Tokyo org whose 08:00 run has passed today runs tomorrow', () => {
    // 2026-12-19T23:30Z is 2026-12-20 08:30 in Tokyo.
    const daily = scheduledFlow('Tokyo_Daily', 'Daily', '2026-01-01', '08:00:00.000Z');
    expect(nextRunOf(daily, new Date('2026-12-19T23:30:00Z'), 'Asia/Tokyo').nextRun).toBe('2026-12-21T08:00');
  });

  it("G19: a schedule always runs on the org's time zone: there is no per-flow zone to read", () => {
    // Salesforce Help bases a schedule's start time on the org's default time
    // zone. In the org check (not in the saved captures) the org refused
    // timeZoneSidKey on a schedule-triggered flow and the activating user's
    // zone did not matter. A value in the metadata is not used.
    const daily = scheduledFlow('Own_Zone', 'Daily', '2026-01-01', '08:00:00.000Z', 'Asia/Tokyo');
    const run = nextRunOf(daily, new Date('2026-12-19T23:30:00Z'), 'America/Los_Angeles');
    expect(run).toMatchObject({ nextRun: '2026-12-20T08:00', timeZone: 'America/Los_Angeles' });
    expect(run).not.toHaveProperty('timeZoneSidKey');
  });

  it('G19: weekly and one-time schedules use the org wall clock too', () => {
    // 2026-12-14 is a Monday. 2026-12-21T05:00Z is Sunday 21:00 in LA but Monday 14:00 in Tokyo.
    const weekly = scheduledFlow('Weekly', 'Weekly', '2026-12-14', '09:00:00.000Z');
    const now = new Date('2026-12-21T05:00:00Z');
    expect(nextRunOf(weekly, now, 'America/Los_Angeles').nextRun).toBe('2026-12-21T09:00');
    expect(nextRunOf(weekly, now, 'Asia/Tokyo').nextRun).toBe('2026-12-28T09:00');
    // Once on 2026-12-20 at 20:00: passed in LA (21:00), still ahead in Honolulu (19:00).
    const once = scheduledFlow('Once', 'Once', '2026-12-20', '20:00:00.000Z');
    expect(nextRunOf(once, now, 'America/Los_Angeles')).toMatchObject({ nextRun: null, nextRunStatus: 'none' });
    expect(nextRunOf(once, now, 'Pacific/Honolulu')).toMatchObject({
      nextRun: '2026-12-20T20:00',
      nextRunStatus: 'scheduled',
    });
  });

  it('G19: right on both sides of the spring daylight-saving change (Los Angeles, 2026-03-08)', () => {
    const daily = scheduledFlow('Spring', 'Daily', '2026-01-01', '03:00:00.000Z');
    // 09:30Z is 01:30 PST, before the change: today's 03:00 is still ahead.
    expect(nextRunOf(daily, new Date('2026-03-08T09:30:00Z'), 'America/Los_Angeles').nextRun).toBe('2026-03-08T03:00');
    // 10:30Z is 03:30 PDT, after the change (a fixed UTC-8 would say 02:30): today's run has passed.
    expect(nextRunOf(daily, new Date('2026-03-08T10:30:00Z'), 'America/Los_Angeles').nextRun).toBe('2026-03-09T03:00');
  });

  it('G19: right on both sides of the autumn daylight-saving change (Los Angeles, 2026-11-01)', () => {
    const daily = scheduledFlow('Autumn', 'Daily', '2026-01-01', '01:45:00.000Z');
    // 08:30Z is 01:30 PDT: today's 01:45 is ahead.
    expect(nextRunOf(daily, new Date('2026-11-01T08:30:00Z'), 'America/Los_Angeles').nextRun).toBe('2026-11-01T01:45');
    // 09:30Z is 01:30 PST, after the clocks went back (a fixed UTC-7 would say 02:30 and skip a day).
    expect(nextRunOf(daily, new Date('2026-11-01T09:30:00Z'), 'America/Los_Angeles').nextRun).toBe('2026-11-01T01:45');
    // 10:00Z is 02:00 PST: the run has passed.
    expect(nextRunOf(daily, new Date('2026-11-01T10:00:00Z'), 'America/Los_Angeles').nextRun).toBe('2026-11-02T01:45');
  });

  it('G19: reports the next run as unknown, with the reason, when no time zone can be read', () => {
    const daily = scheduledFlow('No_Zone', 'Daily', '2026-01-01', '08:00:00.000Z');
    const run = nextRunOf(daily, NOW, null);
    expect(run).toMatchObject({ nextRun: null, nextRunStatus: 'unknown', timeZone: null });
    expect(run.nextRunUnknownReason).toMatch(/time zone/i);
    const bad = nextRunOf(scheduledFlow('Bad_Zone', 'Daily', '2026-01-01', '08:00:00.000Z'), NOW, 'Not/A_Zone');
    expect(bad).toMatchObject({ nextRun: null, nextRunStatus: 'unknown' });
    expect(bad.nextRunUnknownReason).toMatch(/Not\/A_Zone/);
  });
});

describe('G19: a Flow test that could not be read is unknown, not absent', () => {
  it('G19: every flow shows unknown tests when a test with no known target could not be read', () => {
    const partial = buildFlowMap(candidates, { ...testData, unresolvedTests: ['Mystery_Test'] }, NOW, ORG);
    expect(partial.flows.every((f) => f.tests === null)).toBe(true);
    expect(partial.recordTriggered.flatMap((g) => g.flows).every((f) => f.hasTests === null)).toBe(true);
    expect(partial.scheduled[0]!.hasTests).toBeNull();
    expect(partial.summary).toMatchObject({ flowsWithTests: null, flowsWithoutTests: null, testDataAvailable: false });
  });

  it('G19: a test that could not be read but has results is placed on its flow from those results', () => {
    const placed = buildFlowMap(candidates, { ...testData, unresolvedTests: ['Region_Is_Set'] }, NOW, ORG);
    expect(placed.summary.testDataAvailable).toBe(true);
    expect(placed.flows.find((f) => f.developerName === 'Account_Set_Region')!.tests?.names).toContain('Region_Is_Set');
    expect(placed.flows.find((f) => f.developerName === 'Intake_Screen')!.tests?.count).toBe(0);
  });

  it('G19: results that could not be read are unknown, not "never run"', () => {
    const noResults = buildFlowMap(candidates, { ...testData, results: null }, NOW, ORG);
    const region = noResults.flows.find((f) => f.developerName === 'Account_Set_Region')!;
    expect(region.tests).toMatchObject({ count: 2, latestResults: null, lastRunAt: null, unknown: ['results'] });
  });

  it('G19: results cut off before a test appears leave that flow\'s results unknown', () => {
    const cut = buildFlowMap(
      candidates,
      // Only the newest row survived the cut-off (rows come newest first).
      { ...testData, results: [testData.results[1]!], resultsComplete: false },
      NOW,
      ORG,
    );
    const region = cut.flows.find((f) => f.developerName === 'Account_Set_Region')!;
    // Region_Is_Set has no row in what was read: its latest result is unknown.
    expect(region.tests?.unknown).toEqual(['results']);
    const night = cut.flows.find((f) => f.developerName === 'Nightly_Close')!;
    expect(night.tests).toMatchObject({ lastRunAt: null, unknown: ['results'] });
    // A flow with no tests has no results to miss.
    expect(cut.flows.find((f) => f.developerName === 'Intake_Screen')!.tests?.unknown).toEqual([]);
  });

  it('G19: coverage rows that could not be read are unknown, not "no coverage"', () => {
    const noCoverage = buildFlowMap(candidates, { ...testData, coverage: null }, NOW, ORG);
    const region = noCoverage.flows.find((f) => f.developerName === 'Account_Set_Region')!;
    expect(region.tests).toMatchObject({ coverage: null, unknown: ['coverage'] });
  });
});


describe('G19: results and coverage from a version other than the active one', () => {
  // Version 3 is active. Its Flow tests last ran, with coverage, on version 2:
  // coverage rows stay on the version they were written for (seen in the org
  // check, not in the capture), and the newest results name version 2.
  const versioned: FlowMapCandidate = {
    developerName: 'Lead_Score',
    label: 'Lead score',
    flowDefinitionId: '300_DEF_Lead_Score',
    flowVersionId: '301_VER_Lead_Score_v3',
    versionNumber: 3,
    metadata: {
      processType: 'AutoLaunchedFlow',
      triggerOrder: 10,
      start: { object: 'Lead', triggerType: 'RecordBeforeSave', recordTriggerType: 'Create', connector: null, scheduledPaths: [] },
    },
  };
  const row = (test: string, result: string, at: string, version: number | null) => ({
    FlowDefinitionId: '300_DEF_Lead_Score',
    FlowDefinition: { DeveloperName: 'Lead_Score' },
    FlowTest: { DeveloperName: test },
    Result: result,
    TestStartDateTime: at,
    FlowVersionNumber: version,
  });
  const data = {
    tests: [
      { testName: 'Scores_Hot', flowApiName: 'Lead_Score' },
      { testName: 'Scores_Cold', flowApiName: 'Lead_Score' },
    ],
    results: [
      row('Scores_Hot', 'Pass', '2026-12-10T10:00:00.000+0000', 3),
      row('Scores_Cold', 'Pass', '2026-12-01T10:00:00.000+0000', 2),
      row('Scores_Hot', 'Fail', '2026-12-01T10:00:00.000+0000', 2),
    ],
    resultsComplete: true,
    coverage: [{ FlowVersionId: '301_VER_Lead_Score_v2', NumElementsCovered: 3, NumElementsNotCovered: 0 }],
    elementCoverage: [{ FlowVersionId: '301_VER_Lead_Score_v2', ElementName: 'Score' }],
    coverageVersions: [{ Id: '301_VER_Lead_Score_v2', DefinitionId: '300_DEF_Lead_Score', VersionNumber: 2 }],
  };

  it('G19: marks a newest result that ran on another version, and says which version is active', () => {
    const tests = buildFlowMap([versioned], data, NOW, ORG).flows[0]!.tests!;
    expect(tests).toMatchObject({
      activeVersion: 3,
      latestResults: { Scores_Cold: 'Pass', Scores_Hot: 'Pass' },
      latestResultVersions: { Scores_Cold: 2, Scores_Hot: 3 },
      staleResults: ['Scores_Cold'],
    });
  });

  it('G19: marks coverage that sits only on an obsolete version instead of showing none', () => {
    const map = buildFlowMap([versioned], data, NOW, ORG);
    const tests = map.flows[0]!.tests!;
    // Never counted as the active version's coverage.
    expect(tests.coverage).toBeNull();
    expect(map.recordTriggered[0]!.flows[0]!.coveragePercent).toBeNull();
    expect(tests.staleCoverageVersions).toEqual([2]);
    expect(tests.unknown).toEqual([]);
  });

  it('G19: lists no stale coverage when the active version has rows of its own', () => {
    const current = {
      ...data,
      coverage: [...data.coverage, { FlowVersionId: '301_VER_Lead_Score_v3', NumElementsCovered: 1, NumElementsNotCovered: 1 }],
    };
    const tests = buildFlowMap([versioned], current, NOW, ORG).flows[0]!.tests!;
    expect(tests.coverage).toEqual({ elementsCovered: 1, elementsTotal: 2, percent: 50 });
    expect(tests.staleCoverageVersions).toEqual([]);
  });

  it('G19: coverage on a version that could not be looked up is unknown, not "none"', () => {
    const tests = buildFlowMap([versioned], { ...data, coverageVersions: null }, NOW, ORG).flows[0]!.tests!;
    expect(tests).toMatchObject({ coverage: null, staleCoverageVersions: [], unknown: ['coverage'] });
    // Rows on another flow's active version are that flow's, so they leave nothing unknown here.
    const other: FlowMapCandidate = { ...versioned, developerName: 'Other', flowDefinitionId: '300_DEF_Other', flowVersionId: '301_VER_Lead_Score_v2' };
    const both = buildFlowMap([versioned, other], { ...data, coverageVersions: null }, NOW, ORG);
    expect(both.flows.find((f) => f.developerName === 'Lead_Score')!.tests).toMatchObject({ coverage: null, unknown: [] });
  });

  it('G19: the version of a result that does not say which version it ran on is unknown', () => {
    const noVersion = {
      ...data,
      results: data.results.map((r) => {
        const { FlowVersionNumber: _drop, ...rest } = r;
        return rest;
      }),
    };
    const tests = buildFlowMap([versioned], noVersion, NOW, ORG).flows[0]!.tests!;
    expect(tests).toMatchObject({
      latestResultVersions: { Scores_Cold: null, Scores_Hot: null },
      staleResults: [],
      unknown: ['resultVersions'],
    });
  });
});
