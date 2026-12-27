import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'fs';

const fixture = JSON.parse(
  readFileSync(new URL('../fixtures/flow-map/tooling-records.json', import.meta.url), 'utf-8'),
);

const capturedDefinitions = fixture.FlowDefinition.filter((d) => fixture.Flow[d.ActiveVersionId]);

const RESULT_VERSIONS = { '2026-12-21T04:34:40.000+0000': 1, '2026-12-21T04:38:52.000+0000': 2 };
const resultsWithVersions = fixture.FlowTestResult.map((r) =>
  r.FlowDefinitionId === '300PLACEHOLDER0002' ? { ...r, FlowVersionNumber: RESULT_VERSIONS[r.TestStartDateTime] } : r,
);
const OLD_BEFORE_A = {
  attributes: { type: 'Flow' },
  Id: '301PLACEHOLDER0011',
  DefinitionId: '300PLACEHOLDER0002',
  VersionNumber: 1,
};

const calls = [];
let failing = new Set();
let failingField = null;
let flowTestById = {};
let overrides = {};
let flowVersions = [OLD_BEFORE_A];

function envelope(records, totalSize = records.length) {
  return { stdout: JSON.stringify({ status: 0, result: { records, totalSize, done: true }, warnings: [] }) };
}

function fail(message, name = 'INVALID_TYPE') {
  const err = new Error('Command failed');
  err.stdout = JSON.stringify({ status: 1, name, message });
  throw err;
}

function answer(soql) {
  const object = soql.match(/\bFROM\s+(\w+)/i)?.[1];
  if (failing.has(object)) fail(`sObject type '${object}' is not supported.`);
  if (failingField && failingField.re.test(soql)) {
    fail(`No such column '${failingField.field}' on entity '${object}'.`, 'INVALID_FIELD');
  }
  const id = soql.match(/WHERE Id = '([^']+)'/)?.[1];
  if (overrides[object]) return envelope(overrides[object].records, overrides[object].totalSize);
  if (object === 'FlowDefinition') return envelope(capturedDefinitions);
  if (object === 'Flow' && /WHERE Id IN \(/.test(soql)) {
    const ids = [...soql.matchAll(/'([^']+)'/g)].map((m) => m[1]);
    return envelope(flowVersions.filter((v) => ids.includes(v.Id)));
  }
  if (object === 'Flow') return envelope(fixture.Flow[id] ? [fixture.Flow[id]] : []);
  if (object === 'FlowTest' && id) {
    if (flowTestById[id] === 'fail') fail('INVALID_SESSION_ID: Session expired or invalid');
    return envelope([flowTestById[id] ?? fixture.FlowTest[id]]);
  }
  if (object === 'FlowTest') return envelope(fixture.FlowTestList);
  if (object === 'FlowTestResult') return envelope(resultsWithVersions);
  return envelope(fixture[object] ?? []);
}

vi.mock('execa', () => ({
  execa: vi.fn(async (cmd, args) => {
    const soql = args[args.indexOf('--query') + 1];
    calls.push({ cmd, args, soql });
    return answer(soql);
  }),
}));

import { runFlowMap } from '../../src/lib/flow-analyzer.js';

const NOW = new Date('2026-12-21T04:45:21.911Z');

beforeEach(() => {
  calls.length = 0;
  failing = new Set();
  failingField = null;
  flowTestById = {};
  overrides = {};
  flowVersions = [OLD_BEFORE_A];
});

const byName = (out, name) => out.flows.find((f) => f.developerName === name);

describe('G19: runFlowMap', () => {
  it('G19: gives the trigger orders, next runs, test results and coverage the live run printed for the five captured flows', async () => {
    const out = await runFlowMap('dev', { now: NOW });

    expect(calls.every((c) => c.cmd === 'sf')).toBe(true);
    const objects = calls.map((c) => c.soql.match(/\bFROM\s+(\w+)/i)[1]);
    expect(new Set(objects)).toEqual(
      new Set([
        'FlowDefinition', 'Flow', 'FlowTest', 'FlowTestResult', 'FlowTestCoverage', 'FlowElementTestCoverage', 'Organization',
      ]),
    );
    for (const c of calls) {
      expect(c.args.includes('--use-tooling-api')).toBe(!/FROM Organization/.test(c.soql));
    }

    expect(out.org).toBe('dev');
    expect(out.recordTriggered).toEqual([
      expect.objectContaining({
        objectApiName: 'Account',
        timing: 'AfterSave',
        flows: [expect.objectContaining({ developerName: 'X14_Acct_After_Sched', triggerOrder: 20, scheduledPaths: 2, hasTests: false })],
      }),
      expect.objectContaining({
        objectApiName: 'Account',
        timing: 'BeforeSave',
        unsetOrder: ['X14_Acct_Before_C'],
        duplicateOrders: [],
        flows: [
          expect.objectContaining({ developerName: 'X14_Acct_Before_A', triggerOrder: 30, event: 'Create', hasTests: true, coveragePercent: 100 }),
          expect.objectContaining({ developerName: 'X14_Acct_Before_C', triggerOrder: null, orderIssue: 'unset', hasTests: false }),
        ],
      }),
    ]);
    expect(out.scheduled.map((s) => [s.developerName, s.frequency, s.startTime, s.timeZone, s.nextRun, s.nextRunStatus])).toEqual([
      ['X14_Nightly', 'Daily', '03:30', 'America/Los_Angeles', '2026-12-22T03:30', 'scheduled'],
      ['X14_Wait_Sched', 'Daily', '05:00', 'America/Los_Angeles', '2026-12-22T05:00', 'scheduled'],
    ]);
    expect(out.scheduled[0]).not.toHaveProperty('timeZoneSidKey');
    expect(byName(out, 'X14_Acct_Before_A').tests).toEqual({
      count: 2,
      names: ['X14_A_Sets_Desc', 'X14_A_Wrong_Expect'],
      activeVersion: 2,
      latestResults: { X14_A_Sets_Desc: 'Pass', X14_A_Wrong_Expect: 'Fail' },
      latestResultVersions: { X14_A_Sets_Desc: 2, X14_A_Wrong_Expect: 2 },
      staleResults: [],
      lastRunAt: '2026-12-21T04:38:52.000+0000',
      coverage: { elementsCovered: 1, elementsTotal: 1, percent: 100 },
      staleCoverageVersions: [],
      unknown: [],
    });
    expect(byName(out, 'X14_Wait_Sched').trigger).toBe('Scheduled');
    expect(out.summary).toMatchObject({ activeFlows: 5, flowsWithTests: 1, flowsWithoutTests: 4, testDataAvailable: true });
    expect(out.errors).toEqual([]);
  });

  it('G19: reads FlowTestResult.FlowVersionNumber and marks a newest result from an earlier version', async () => {
    overrides = {
      FlowTestResult: {
        records: resultsWithVersions.filter((r) => r.TestStartDateTime === '2026-12-21T04:34:40.000+0000'),
      },
    };
    const out = await runFlowMap('dev', { now: NOW });
    expect(calls.find((c) => /FROM FlowTestResult/.test(c.soql)).soql).toMatch(/\bFlowVersionNumber\b/);
    expect(byName(out, 'X14_Acct_Before_A').tests).toMatchObject({
      activeVersion: 2,
      latestResultVersions: { X14_A_Sets_Desc: 1, X14_A_Wrong_Expect: 1 },
      staleResults: ['X14_A_Sets_Desc', 'X14_A_Wrong_Expect'],
    });
  });

  it('G19: says coverage sits only on an obsolete version after a new one is activated', async () => {
    overrides = {
      FlowTestCoverage: { records: fixture.FlowTestCoverage.filter((r) => r.FlowVersionId === '301PLACEHOLDER0011') },
      FlowElementTestCoverage: {
        records: fixture.FlowElementTestCoverage.filter((r) => r.FlowVersionId === '301PLACEHOLDER0011'),
      },
    };
    const out = await runFlowMap('dev', { now: NOW });
    const lookup = calls.find((c) => /FROM Flow WHERE Id IN/.test(c.soql));
    expect(lookup.soql).toBe("SELECT Id, DefinitionId, VersionNumber FROM Flow WHERE Id IN ('301PLACEHOLDER0011')");
    expect(lookup.args).toContain('--use-tooling-api');
    expect(byName(out, 'X14_Acct_Before_A').tests).toMatchObject({ coverage: null, staleCoverageVersions: [1], unknown: [] });
    expect(out.recordTriggered[1].flows[0]).toMatchObject({ developerName: 'X14_Acct_Before_A', coveragePercent: null });
  });

  it('G19: a coverage version lookup that fails leaves coverage unknown, with the reason', async () => {
    overrides = { FlowTestCoverage: { records: fixture.FlowTestCoverage.filter((r) => r.FlowVersionId === '301PLACEHOLDER0011') } };
    failingField = { re: /WHERE Id IN/, field: 'DefinitionId' };
    const out = await runFlowMap('dev', { now: NOW });
    expect(byName(out, 'X14_Acct_Before_A').tests).toMatchObject({ coverage: null, staleCoverageVersions: [], unknown: ['coverage'] });
    expect(out.errors).toEqual([expect.objectContaining({ source: 'Flow', message: expect.stringMatching(/DefinitionId/) })]);
  });

  it('G19: asks for no version lookup when every coverage row is on an active version', async () => {
    overrides = { FlowTestCoverage: { records: fixture.FlowTestCoverage.filter((r) => r.FlowVersionId === '301PLACEHOLDER0002') } };
    await runFlowMap('dev', { now: NOW });
    expect(calls.some((c) => /WHERE Id IN/.test(c.soql))).toBe(false);
  });

  it('G19: reads results without FlowVersionNumber when the org refuses the field, and says their version is unknown', async () => {
    failingField = { re: /FlowVersionNumber/, field: 'FlowVersionNumber' };
    overrides = { FlowTestResult: { records: fixture.FlowTestResult } };
    const out = await runFlowMap('dev', { now: NOW });
    const resultQueries = calls.filter((c) => /FROM FlowTestResult/.test(c.soql)).map((c) => c.soql);
    expect(resultQueries).toHaveLength(2);
    expect(resultQueries[1]).not.toMatch(/FlowVersionNumber/);
    expect(byName(out, 'X14_Acct_Before_A').tests).toMatchObject({
      latestResults: { X14_A_Sets_Desc: 'Pass', X14_A_Wrong_Expect: 'Fail' },
      latestResultVersions: { X14_A_Sets_Desc: null, X14_A_Wrong_Expect: null },
      staleResults: [],
      unknown: ['resultVersions'],
    });
    expect(out.errors).toEqual([
      expect.objectContaining({ source: 'FlowTestResult', message: expect.stringMatching(/FlowVersionNumber/) }),
    ]);
  });

  it('G19: reports tests as unknown, with the reason, when the org cannot list Flow tests', async () => {
    failing = new Set(['FlowTest']);
    const out = await runFlowMap('dev', { now: NOW });
    expect(out.summary.testDataAvailable).toBe(false);
    expect(out.flows.every((f) => f.tests === null)).toBe(true);
    expect(out.recordTriggered[0].flows[0].hasTests).toBeNull();
    expect(out.errors).toEqual([expect.objectContaining({ source: 'FlowTest', message: expect.stringMatching(/not supported/) })]);
  });

  it('G19: treats coverage rows that were cut off as unread, since a part would understate coverage', async () => {
    overrides = { FlowTestCoverage: { records: fixture.FlowTestCoverage, totalSize: fixture.FlowTestCoverage.length + 1 } };
    const out = await runFlowMap('dev');
    expect(byName(out, 'X14_Acct_Before_A').tests).toMatchObject({ count: 2, coverage: null, unknown: ['coverage'] });
  });

  it('G19: keeps tests but drops coverage when coverage rows cannot be read', async () => {
    failing = new Set(['FlowTestCoverage', 'FlowElementTestCoverage']);
    const out = await runFlowMap('dev', { now: NOW });
    expect(byName(out, 'X14_Acct_Before_A').tests).toMatchObject({ count: 2, coverage: null, unknown: ['coverage'] });
    expect(out.errors.map((e) => e.source).sort()).toEqual(['FlowElementTestCoverage', 'FlowTestCoverage']);
  });

  it('G19: reads the org time zone once and works out every next run on its wall clock', async () => {
    const now = new Date('2026-12-21T12:00:00Z');
    const la = await runFlowMap('dev', { now });
    expect(calls.filter((c) => /FROM Organization/.test(c.soql))).toHaveLength(1);
    expect(la.scheduled[0]).toMatchObject({ timeZone: 'America/Los_Angeles', nextRun: '2026-12-22T03:30' });

    overrides = { Organization: { records: [{ attributes: { type: 'Organization' }, TimeZoneSidKey: 'Asia/Tokyo' }] } };
    const tokyo = await runFlowMap('dev', { now: new Date('2026-12-22T12:00:00Z') });
    expect(tokyo.scheduled[0]).toMatchObject({ timeZone: 'Asia/Tokyo', nextRun: '2026-12-23T03:30' });
  });

  it('G19: reports the next run as unknown, with the reason in errors, when the org time zone cannot be read', async () => {
    failing = new Set(['Organization']);
    const out = await runFlowMap('dev', { now: NOW });
    expect(out.scheduled[0]).toMatchObject({ nextRun: null, nextRunStatus: 'unknown', timeZone: null });
    expect(out.errors).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ source: 'Organization', message: expect.stringMatching(/not supported/) }),
        expect.objectContaining({ source: 'Schedule', developerName: 'X14_Nightly', message: expect.stringMatching(/time zone/) }),
      ]),
    );
  });

  it('G19: a Flow test whose record cannot be read leaves every flow\'s tests unknown, not "no tests"', async () => {
    overrides = { FlowTestResult: { records: [] } };
    flowTestById = { '320PLACEHOLDER0001': 'fail' };
    const out = await runFlowMap('dev', { now: NOW });
    expect(out.flows.every((f) => f.tests === null)).toBe(true);
    const stamp = out.recordTriggered[1].flows.find((f) => f.developerName === 'X14_Acct_Before_C');
    expect(stamp.hasTests).toBeNull();
    expect(out.summary).toMatchObject({ flowsWithTests: null, flowsWithoutTests: null, testDataAvailable: false });
    expect(out.errors).toEqual([
      expect.objectContaining({ source: 'FlowTest', developerName: 'X14_A_Sets_Desc', message: expect.stringMatching(/INVALID_SESSION_ID/) }),
    ]);
  });

  it('G19: a Flow test with no flowApiName leaves every flow\'s tests unknown, with the reason', async () => {
    overrides = { FlowTestResult: { records: [] } };
    flowTestById = {
      '320PLACEHOLDER0001': { attributes: { type: 'FlowTest' }, Id: '320PLACEHOLDER0001', DeveloperName: 'X14_A_Sets_Desc', Metadata: null },
    };
    const out = await runFlowMap('dev', { now: NOW });
    expect(out.flows.every((f) => f.tests === null)).toBe(true);
    expect(out.errors).toEqual([
      expect.objectContaining({ source: 'FlowTest', developerName: 'X14_A_Sets_Desc', message: expect.stringMatching(/flowApiName/) }),
    ]);
  });

  it('G19: a Flow test that cannot be read but has results stays on the flow those results name', async () => {
    flowTestById = { '320PLACEHOLDER0001': 'fail' };
    const out = await runFlowMap('dev', { now: NOW });
    expect(out.summary.testDataAvailable).toBe(true);
    expect(byName(out, 'X14_Acct_Before_A').tests).toMatchObject({ names: ['X14_A_Sets_Desc', 'X14_A_Wrong_Expect'] });
    expect(byName(out, 'X14_Acct_Before_C').tests).toMatchObject({ count: 0 });
    expect(out.errors.map((e) => e.source)).toEqual(['FlowTest']);
  });

  it('G19: reads every FlowTestResult row (no LIMIT) and reports a cut-off instead of showing "never run"', async () => {
    overrides = { FlowTestResult: { records: [], totalSize: 60000 } };
    const out = await runFlowMap('dev', { now: NOW });
    const resultQuery = calls.find((c) => /FROM FlowTestResult/.test(c.soql)).soql;
    expect(resultQuery).not.toMatch(/LIMIT/i);
    expect(resultQuery).toMatch(/ORDER BY TestStartDateTime DESC/);
    expect(out.errors).toEqual([
      expect.objectContaining({ source: 'FlowTestResult', message: expect.stringMatching(/0 of 60000/) }),
    ]);
    expect(byName(out, 'X14_Acct_Before_A').tests).toMatchObject({ lastRunAt: null, unknown: ['results'] });
  });

  it('G19: results that cannot be read are unknown for tested flows, not "never run"', async () => {
    failing = new Set(['FlowTestResult']);
    const out = await runFlowMap('dev', { now: NOW });
    expect(byName(out, 'X14_Acct_Before_A').tests).toMatchObject({ count: 2, latestResults: null, unknown: ['results'] });
    expect(out.errors).toEqual([expect.objectContaining({ source: 'FlowTestResult', message: expect.stringMatching(/not supported/) })]);
  });

  it('G19: a flow whose active version comes back without metadata is listed in errors', async () => {
    overrides = { Flow: { records: [{ attributes: { type: 'Flow' }, Id: '301PLACEHOLDER0002', Metadata: null }] } };
    const out = await runFlowMap('dev', { now: NOW });
    expect(out.summary.activeFlows).toBe(0);
    expect(out.errors.filter((e) => e.source === 'Flow').map((e) => e.developerName).sort()).toEqual(
      capturedDefinitions.map((d) => d.DeveloperName).sort(),
    );
  });

  it('G19: refuses an org alias that could inject arguments', async () => {
    await expect(runFlowMap('; rm -rf /')).rejects.toThrow('Invalid org alias');
  });
});
