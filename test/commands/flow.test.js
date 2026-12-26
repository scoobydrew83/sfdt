import { describe, it, expect, vi, beforeEach } from 'vitest';
import { Command } from 'commander';

vi.mock('../../src/lib/config.js', () => ({ loadConfig: vi.fn() }));
vi.mock('../../src/lib/flow-analyzer.js', () => ({
  runFlowScan: vi.fn(),
  runFlowConflicts: vi.fn(),
  runFlowMap: vi.fn(),
}));
vi.mock('../../src/lib/exit-codes.js', () => ({ resolveExitCode: vi.fn(() => 1) }));
vi.mock('fs-extra', () => ({ default: { ensureDir: vi.fn(), writeJson: vi.fn() } }));
vi.mock('ora', () => ({
  default: vi.fn(() => ({ start: vi.fn().mockReturnThis(), succeed: vi.fn().mockReturnThis(), fail: vi.fn().mockReturnThis() })),
}));

import fs from 'fs-extra';
import ora from 'ora';
import { loadConfig } from '../../src/lib/config.js';
import { runFlowScan, runFlowConflicts, runFlowMap } from '../../src/lib/flow-analyzer.js';
import { registerFlowCommand } from '../../src/commands/flow.js';

function createProgram() {
  const program = new Command();
  program.exitOverride();
  registerFlowCommand(program);
  return program;
}

const scanOutput = {
  totalFlows: 2,
  averageScore: 80,
  totalErrors: 1,
  reports: [
    { overallScore: 50, rating: 'Poor', label: 'Flow A' },
    { overallScore: 90, rating: 'Good', label: 'Flow B' },
  ],
};
const conflictsOutput = {
  totalGroups: 1,
  totalFlowsInConflicts: 2,
  groups: [
    {
      objectApiName: 'Account',
      triggerTiming: 'before',
      triggerEvent: 'create',
      flows: [
        { label: 'Flow A', entryCriteriaSummary: 'IsActive = true' },
        { label: 'Flow B', entryCriteriaSummary: null },
      ],
    },
  ],
};

beforeEach(() => {
  vi.resetAllMocks();
  process.exitCode = undefined;
  loadConfig.mockResolvedValue({ _projectRoot: '/p', defaultOrg: 'dev', sourceApiVersion: '60.0' });
  runFlowScan.mockResolvedValue(scanOutput);
  runFlowConflicts.mockResolvedValue(conflictsOutput);
  fs.ensureDir.mockResolvedValue(undefined);
  fs.writeJson.mockResolvedValue(undefined);
});

describe('flow scan', () => {
  it('emits JSON to stdout in --json mode without writing a file', async () => {
    const writeSpy = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    await createProgram().parseAsync(['node', 'sfdt', 'flow', 'scan', '--json']);
    expect(runFlowScan).toHaveBeenCalledWith('dev', '60.0');
    expect(fs.writeJson).not.toHaveBeenCalled();
    const out = writeSpy.mock.calls.map((c) => c[0]).join('');
    expect(JSON.parse(out)).toMatchObject({ status: 0, result: { totalFlows: 2 } });
    writeSpy.mockRestore();
  });

  it('writes a report file and prints worst offenders in pretty mode', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    await createProgram().parseAsync(['node', 'sfdt', 'flow', 'scan']);
    expect(fs.writeJson).toHaveBeenCalledWith('/p/logs/flow-scan-latest.json', scanOutput, { spaces: 2 });
    const out = logSpy.mock.calls.map((c) => String(c[0])).join('\n');
    expect(out).toContain('Worst offenders');
    expect(out).toContain('Flow A');
    logSpy.mockRestore();
  });

  it('honors --org and --output overrides', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    await createProgram().parseAsync(['node', 'sfdt', 'flow', 'scan', '--org', 'qa', '--output', 'out/x.json']);
    expect(runFlowScan).toHaveBeenCalledWith('qa', '60.0');
    expect(fs.writeJson).toHaveBeenCalledWith(expect.stringContaining('out/x.json'), scanOutput, { spaces: 2 });
    logSpy.mockRestore();
  });

  it('errors as JSON when no org is configured', async () => {
    loadConfig.mockResolvedValue({ _projectRoot: '/p' });
    const writeSpy = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    await createProgram().parseAsync(['node', 'sfdt', 'flow', 'scan', '--json']);
    const out = writeSpy.mock.calls.map((c) => c[0]).join('');
    expect(JSON.parse(out)).toMatchObject({ status: 1, message: expect.stringMatching(/No org/) });
    writeSpy.mockRestore();
  });

  it('reports a scan failure to stderr and sets the exit code in pretty mode', async () => {
    runFlowScan.mockRejectedValue(new Error('list failed'));
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    await createProgram().parseAsync(['node', 'sfdt', 'flow', 'scan']);
    expect(errSpy).toHaveBeenCalledWith(expect.stringContaining('list failed'));
    expect(process.exitCode).toBe(1);
    errSpy.mockRestore();
  });
});

describe('flow conflicts', () => {
  it('emits JSON in --json mode', async () => {
    const writeSpy = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    await createProgram().parseAsync(['node', 'sfdt', 'flow', 'conflicts', '--json']);
    expect(runFlowConflicts).toHaveBeenCalledWith('dev');
    const out = writeSpy.mock.calls.map((c) => c[0]).join('');
    expect(JSON.parse(out)).toMatchObject({ status: 0, result: { totalGroups: 1 } });
    writeSpy.mockRestore();
  });

  it('writes a report and prints conflict groups in pretty mode', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    await createProgram().parseAsync(['node', 'sfdt', 'flow', 'conflicts']);
    expect(fs.writeJson).toHaveBeenCalledWith('/p/logs/flow-conflicts-latest.json', conflictsOutput, { spaces: 2 });
    const out = logSpy.mock.calls.map((c) => String(c[0])).join('\n');
    expect(out).toContain('Account');
    expect(out).toContain('Flow A');
    logSpy.mockRestore();
  });

  const orderedGroup = (over, flows) => ({
    objectApiName: 'Account',
    triggerTiming: 'AfterSave',
    triggerEvent: 'Create',
    flagged: over.flagged,
    flows: flows.map(([label, triggerOrder, orderIssue, extra]) => ({
      flowId: label,
      apiName: label,
      label,
      entryCriteriaSummary: null,
      entryCriteriaRead: true,
      triggerOrder,
      orderIssue,
      scheduledPaths: 0,
      ...extra,
    })),
  });
  const prettyRun = async (output) => {
    runFlowConflicts.mockResolvedValue(output);
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    await createProgram().parseAsync(['node', 'sfdt', 'flow', 'conflicts']);
    const out = logSpy.mock.calls.map((c) => String(c[0])).join('\n');
    logSpy.mockRestore();
    return out;
  };

  it('U096: prints the sequence and why a group is flagged', async () => {
    const out = await prettyRun({
      totalGroups: 1,
      flaggedGroups: 1,
      totalFlowsInConflicts: 2,
      groups: [orderedGroup({ flagged: true }, [['Flow A', 10, null], ['Flow B', null, 'unset']])],
      errors: [],
      unplacedFlows: [],
    });
    expect(out).toMatch(/Trigger order 10[\s\S]*No trigger order/);
    expect(out).toContain('No trigger order set: Flow B.');
  });

  it('U149: the headline also fits a group whose values are set but whose paths are unknown', async () => {
    const out = await prettyRun({
      totalGroups: 1,
      flaggedGroups: 1,
      totalFlowsInConflicts: 2,
      groups: [orderedGroup({ flagged: true }, [
        ['Flow A', 10, null],
        ['ns__M', 20, 'pathsUnread', { scheduledPaths: null, entryCriteriaRead: false }],
      ])],
      errors: [],
      unplacedFlows: [],
    });
    expect(ora.mock.results[0].value.succeed).toHaveBeenCalledWith(
      'Found 1 group of overlapping flows, 1 with trigger order not fully set or known',
    );
    expect(out).toContain("Check it in Salesforce's Flow Trigger Explorer.");
  });

  it('U149: says when every overlap has its order set, and does not call it a problem', async () => {
    const out = await prettyRun({
      totalGroups: 1,
      flaggedGroups: 0,
      totalFlowsInConflicts: 2,
      groups: [orderedGroup({ flagged: false }, [['Flow A', 10, null], ['Flow B', 20, null]])],
      errors: [],
      unplacedFlows: [],
    });
    expect(out).toContain('Every flow has its own trigger order value.');
    expect(out).not.toMatch(/guarantee|needs an order/i);
  });

  it('U096: prints the API name beside the label, which is what breaks a tie', async () => {
    const out = await prettyRun({
      totalGroups: 1,
      flaggedGroups: 1,
      totalFlowsInConflicts: 2,
      groups: [orderedGroup({ flagged: true }, [
        ['Sync', 10, 'duplicate', { apiName: 'aa__Sync' }],
        ['Sync', 10, 'duplicate', { apiName: 'bb__Sync' }],
      ])],
      errors: [],
      unplacedFlows: [],
    });
    expect(out).toMatch(/Sync \(aa__Sync\)[\s\S]*Sync \(bb__Sync\)/);
  });

  it('U096: names flows that could not be compared, also when no group was found', async () => {
    const out = await prettyRun({
      totalGroups: 0,
      flaggedGroups: 0,
      totalFlowsInConflicts: 0,
      groups: [],
      errors: [{ developerName: 'Managed', message: 'x' }],
      unplacedFlows: ['Managed'],
    });
    expect(out).toMatch(/could not be compared.*Managed/);
    expect(out).toContain('among the flows that could be read');
  });

  it('U096: does not print "no entry criteria" for a flow whose criteria were not read', async () => {
    const out = await prettyRun({
      totalGroups: 1,
      flaggedGroups: 0,
      totalFlowsInConflicts: 2,
      groups: [orderedGroup({ flagged: false }, [
        ['Flow A', 10, null, { entryCriteriaSummary: 'Formula criteria defined' }],
        ['Managed', 20, null, { entryCriteriaRead: false }],
      ])],
      errors: [],
      unplacedFlows: [],
    });
    expect(out).toContain('entry criteria not read');
    expect(out).not.toContain('no entry criteria');
  });

  it('prints the "no conflicts" line when there are none', async () => {
    runFlowConflicts.mockResolvedValue({ totalGroups: 0, totalFlowsInConflicts: 0, groups: [] });
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    await createProgram().parseAsync(['node', 'sfdt', 'flow', 'conflicts']);
    const out = logSpy.mock.calls.map((c) => String(c[0])).join('\n');
    expect(out).toContain('No record-triggered conflicts');
    logSpy.mockRestore();
  });

  it('reports a conflicts failure as JSON', async () => {
    runFlowConflicts.mockRejectedValue(new Error('boom'));
    const writeSpy = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    await createProgram().parseAsync(['node', 'sfdt', 'flow', 'conflicts', '--json']);
    const out = writeSpy.mock.calls.map((c) => c[0]).join('');
    expect(JSON.parse(out)).toMatchObject({ status: 1, message: 'boom' });
    writeSpy.mockRestore();
  });

  it('errors to stderr and sets the exit code when no org is configured (pretty mode)', async () => {
    loadConfig.mockResolvedValue({ _projectRoot: '/p' });
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    await createProgram().parseAsync(['node', 'sfdt', 'flow', 'conflicts']);
    expect(runFlowConflicts).not.toHaveBeenCalled();
    expect(errSpy).toHaveBeenCalledWith(expect.stringContaining('No org'));
    expect(process.exitCode).toBe(1);
    errSpy.mockRestore();
  });
});

describe('U098: flow scan --fail-on / --min-score', () => {
  const gatedOutput = {
    totalFlows: 2,
    averageScore: 70,
    totalErrors: 0,
    reports: [
      { developerName: 'Flow_A', overallScore: 45, rating: 'Very Poor', label: 'Flow A', issueFamilies: [{ title: 'DML inside loops', severity: 'high' }] },
      { developerName: 'Flow_B', overallScore: 95, rating: 'Excellent', label: 'Flow B', issueFamilies: [{ title: 'Elements missing descriptions', severity: 'low' }] },
    ],
    errors: [],
  };

  it('U098: exits 1 and reports the gate in the JSON envelope when a flow has a high-severity issue', async () => {
    runFlowScan.mockResolvedValue(gatedOutput);
    const writeSpy = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    await createProgram().parseAsync(['node', 'sfdt', 'flow', 'scan', '--json', '--fail-on', 'high']);
    const out = JSON.parse(writeSpy.mock.calls.map((c) => c[0]).join(''));
    writeSpy.mockRestore();
    expect(process.exitCode).toBe(1);
    expect(out.result.gate).toMatchObject({ passed: false, failOn: 'high', failures: [{ developerName: 'Flow_A' }] });
    expect(out.warnings[0]).toMatch(/1 flow/);
  });

  it('U098: leaves the exit code alone when every flow clears --min-score', async () => {
    runFlowScan.mockResolvedValue(gatedOutput);
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    await createProgram().parseAsync(['node', 'sfdt', 'flow', 'scan', '--min-score', '40']);
    logSpy.mockRestore();
    expect(process.exitCode).toBeUndefined();
    expect(fs.writeJson.mock.calls[0][1].gate).toMatchObject({ passed: true, minScore: 40 });
  });

  it('U098: prints the failing flows and exits 1 in pretty mode', async () => {
    runFlowScan.mockResolvedValue(gatedOutput);
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    await createProgram().parseAsync(['node', 'sfdt', 'flow', 'scan', '--min-score', '50']);
    const err = errSpy.mock.calls.map((c) => String(c[0])).join('\n');
    logSpy.mockRestore();
    errSpy.mockRestore();
    expect(process.exitCode).toBe(1);
    expect(err).toContain('Flow A');
    expect(err).toContain('45');
  });

  const unreadOutput = {
    totalFlows: 0,
    averageScore: null,
    totalErrors: 2,
    reports: [],
    errors: [
      { developerName: 'Clean_Flow', message: 'INVALID_SESSION_ID' },
      { developerName: 'Wait_Trigger', message: 'INVALID_SESSION_ID' },
    ],
  };

  it('U098: exits 1 with --json when no flow could be read, and says why', async () => {
    runFlowScan.mockResolvedValue(unreadOutput);
    const writeSpy = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    await createProgram().parseAsync(['node', 'sfdt', 'flow', 'scan', '--json', '--fail-on', 'high']);
    const out = JSON.parse(writeSpy.mock.calls.map((c) => c[0]).join(''));
    writeSpy.mockRestore();
    expect(process.exitCode).toBe(1);
    expect(out.result.gate).toMatchObject({ passed: false, checked: 0, unchecked: ['Clean_Flow', 'Wait_Trigger'] });
    expect(out.warnings.join('\n')).toMatch(/2 flows could not be read/);
  });

  it('U098: never prints "Every flow passed" when no flow could be read (pretty mode)', async () => {
    runFlowScan.mockResolvedValue(unreadOutput);
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    await createProgram().parseAsync(['node', 'sfdt', 'flow', 'scan', '--fail-on', 'high']);
    const all = [...logSpy.mock.calls, ...errSpy.mock.calls].map((c) => String(c[0])).join('\n');
    logSpy.mockRestore();
    errSpy.mockRestore();
    expect(process.exitCode).toBe(1);
    expect(all).not.toMatch(/Every flow passed/);
    expect(all).toMatch(/No flow could be read/);
    expect(all).toContain('Clean_Flow');
  });

  it('U098: exits 1 and names the unread flow when one of two flows could not be read', async () => {
    runFlowScan.mockResolvedValue({
      ...gatedOutput,
      reports: [gatedOutput.reports[1]],
      totalFlows: 1,
      totalErrors: 1,
      errors: [{ developerName: 'Wait_Trigger', message: 'INVALID_SESSION_ID' }],
    });
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    await createProgram().parseAsync(['node', 'sfdt', 'flow', 'scan', '--min-score', '40']);
    const all = [...logSpy.mock.calls, ...errSpy.mock.calls].map((c) => String(c[0])).join('\n');
    logSpy.mockRestore();
    errSpy.mockRestore();
    expect(process.exitCode).toBe(1);
    expect(all).not.toMatch(/Every flow passed/);
    expect(all).toMatch(/1 flow could not be read.*Wait_Trigger/);
  });

  it('U098: prints "Every flow passed" only when every flow was read and checked', async () => {
    runFlowScan.mockResolvedValue(gatedOutput);
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    await createProgram().parseAsync(['node', 'sfdt', 'flow', 'scan', '--min-score', '40']);
    const out = logSpy.mock.calls.map((c) => String(c[0])).join('\n');
    logSpy.mockRestore();
    expect(process.exitCode).toBeUndefined();
    expect(out).toMatch(/Every flow passed the flow scan gate \(2 checked\)/);
  });

  it('U098: refuses an unknown --fail-on value before querying the org', async () => {
    const writeSpy = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    await createProgram().parseAsync(['node', 'sfdt', 'flow', 'scan', '--json', '--fail-on', 'critical']);
    const out = JSON.parse(writeSpy.mock.calls.map((c) => c[0]).join(''));
    writeSpy.mockRestore();
    expect(runFlowScan).not.toHaveBeenCalled();
    expect(out).toMatchObject({ status: 1, message: expect.stringMatching(/--fail-on/) });
  });
});

describe('G19: flow map', () => {
  const mapOutput = {
    org: 'dev',
    summary: {
      activeFlows: 4, recordTriggeredGroups: 1, groupsWithUnsetOrder: 1, groupsWithDuplicateOrder: 1,
      scheduledFlows: 1, flowsWithTests: 1, flowsWithoutTests: 3, testDataAvailable: true,
    },
    recordTriggered: [
      {
        objectApiName: 'Account',
        timing: 'BeforeSave',
        unsetOrder: ['Account_Stamp'],
        duplicateOrders: [{ triggerOrder: 10, flows: ['Account_A', 'Account_B'] }],
        flows: [
          { developerName: 'Account_A', apiName: 'Account_A', label: 'Account A', event: 'Create', triggerOrder: 10, orderIssue: 'duplicate', hasTests: true, coveragePercent: 75 },
          { developerName: 'Account_B', apiName: 'Account_B', label: 'Account B', event: 'Update', triggerOrder: 10, orderIssue: 'duplicate', hasTests: false, coveragePercent: null },
          { developerName: 'Account_Stamp', apiName: 'Account_Stamp', label: 'Account stamp', event: 'Update', triggerOrder: null, orderIssue: 'unset', hasTests: false, coveragePercent: null },
        ],
      },
    ],
    scheduled: [{ developerName: 'Nightly_Close', apiName: 'Nightly_Close', label: 'Nightly close', frequency: 'Daily', nextRun: '2026-12-20T02:00', hasTests: false }],
    flows: [],
    errors: [],
  };

  it('G19: --json prints the map in the JSON envelope and writes no file', async () => {
    runFlowMap.mockResolvedValue(mapOutput);
    const writeSpy = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    await createProgram().parseAsync(['node', 'sfdt', 'flow', 'map', '--json', '--org', 'qa']);
    const out = JSON.parse(writeSpy.mock.calls.map((c) => c[0]).join(''));
    writeSpy.mockRestore();
    expect(runFlowMap).toHaveBeenCalledWith('qa');
    expect(fs.writeJson).not.toHaveBeenCalled();
    expect(out).toMatchObject({ status: 0, result: { recordTriggered: [{ objectApiName: 'Account' }] } });
  });

  it('G19: writes logs/flow-map-latest.json and prints order problems and next runs', async () => {
    runFlowMap.mockResolvedValue(mapOutput);
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    await createProgram().parseAsync(['node', 'sfdt', 'flow', 'map']);
    const out = logSpy.mock.calls.map((c) => String(c[0])).join('\n');
    logSpy.mockRestore();
    expect(fs.writeJson).toHaveBeenCalledWith('/p/logs/flow-map-latest.json', mapOutput, { spaces: 2 });
    expect(out).toContain('Account · BeforeSave');
    expect(out).toMatch(/Account_Stamp.*no trigger order/);
    expect(out).toMatch(/Account_A.*same trigger order/);
    expect(out).toMatch(/Nightly close.*2026-12-20T02:00/);
    expect(process.exitCode).toBeUndefined();
  });

  it('G19: prints a next run it could not work out as unknown, never as "no further run"', async () => {
    runFlowMap.mockResolvedValue({
      ...mapOutput,
      scheduled: [
        { developerName: 'Nightly_Close', apiName: 'Nightly_Close', label: 'Nightly close', frequency: 'Daily', timeZone: null, nextRun: null, nextRunStatus: 'unknown', hasTests: null },
        { developerName: 'Year_End', apiName: 'Year_End', label: 'Year end', frequency: 'Once', timeZone: 'Europe/Paris', nextRun: null, nextRunStatus: 'none', hasTests: false },
      ],
      errors: [{ source: 'Organization', message: 'INVALID_SESSION_ID' }],
    });
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    await createProgram().parseAsync(['node', 'sfdt', 'flow', 'map']);
    const out = logSpy.mock.calls.map((c) => String(c[0])).join('\n');
    logSpy.mockRestore();
    expect(out).toMatch(/Nightly close.*next run unknown/);
    expect(out).not.toMatch(/Nightly close.*no further run/);
    expect(out).toMatch(/Year end.*no further run/);
  });

  it('G19: prints results and coverage from another version as such, never as plain "tested"', async () => {
    const tests = (over) => ({
      count: 1, names: ['T'], activeVersion: 3, latestResults: { T: 'Pass' }, latestResultVersions: { T: 3 },
      staleResults: [], lastRunAt: '2026-12-01T10:00:00.000+0000', coverage: null, staleCoverageVersions: [], unknown: [],
      ...over,
    });
    const flow = (developerName) => ({
      developerName, apiName: developerName, label: developerName, event: 'Create', triggerOrder: 10, orderIssue: null, hasTests: true, coveragePercent: null,
    });
    runFlowMap.mockResolvedValue({
      ...mapOutput,
      recordTriggered: [
        {
          objectApiName: 'Lead', timing: 'BeforeSave', unsetOrder: [], duplicateOrders: [],
          flows: ['Lead_Old_Results', 'Lead_Old_Coverage', 'Lead_No_Coverage', 'Lead_Unknown'].map(flow),
        },
      ],
      scheduled: [],
      flows: [
        { developerName: 'Lead_Old_Results', apiName: 'Lead_Old_Results', tests: tests({ latestResultVersions: { T: 2 }, staleResults: ['T'], coverage: { elementsCovered: 1, elementsTotal: 2, percent: 50 } }) },
        { developerName: 'Lead_Old_Coverage', apiName: 'Lead_Old_Coverage', tests: tests({ staleCoverageVersions: [1, 2] }) },
        { developerName: 'Lead_No_Coverage', apiName: 'Lead_No_Coverage', tests: tests({}) },
        { developerName: 'Lead_Unknown', apiName: 'Lead_Unknown', tests: tests({ latestResultVersions: { T: null }, unknown: ['resultVersions', 'coverage'] }) },
      ],
    });
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    await createProgram().parseAsync(['node', 'sfdt', 'flow', 'map']);
    const lines = logSpy.mock.calls.map((c) => String(c[0]));
    logSpy.mockRestore();
    const line = (name) => lines.find((l) => l.includes(name));
    expect(line('Lead_Old_Results')).toMatch(/50% of elements.*newest result of T ran on version 2, not the active version 3/);
    expect(line('Lead_Old_Coverage')).toMatch(/coverage only on versions 1, 2, not the active version 3/);
    expect(line('Lead_No_Coverage')).toMatch(/no coverage on the active version 3/);
    expect(line('Lead_Unknown')).toMatch(/version of the newest results unknown.*coverage unknown/);
    for (const name of ['Lead_Old_Results', 'Lead_Old_Coverage', 'Lead_No_Coverage', 'Lead_Unknown']) {
      expect(line(name)).not.toMatch(/tested\s*$/);
    }
  });

  it('G19: reports a map failure as a JSON error envelope', async () => {
    runFlowMap.mockRejectedValue(new Error('query failed'));
    const writeSpy = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    await createProgram().parseAsync(['node', 'sfdt', 'flow', 'map', '--json']);
    const out = JSON.parse(writeSpy.mock.calls.map((c) => c[0]).join(''));
    writeSpy.mockRestore();
    expect(out).toMatchObject({ status: 1, message: 'query failed' });
  });
});

