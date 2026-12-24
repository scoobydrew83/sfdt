import { describe, it, expect } from 'vitest';
import {
  readSfDeployJson,
  buildQuickDeployArgs,
  quickDeployFor,
  smartDeployOutcome,
  sfDeployFailureReason,
  smartDeployDetailLines,
  smartInertFlagsWarning,
  sfMessageLines,
} from '../../src/lib/smart-deploy-result.js';
import { CONTROL_CHARS } from '../../src/lib/control-chars.js';
import { sfArgvProblem, sfFixture } from '../helpers/sf-flags.js';

describe('readSfDeployJson (sf project deploy validate --json, CLI 2.161.16)', () => {
  it('U006: reads the job id and status from a passed validation', () => {
    expect(readSfDeployJson(sfFixture('project-deploy-validate-succeeded.json'))).toMatchObject({
      jobId: '0Af000000000001AAA',
      sfStatus: 'Succeeded',
      success: true,
      message: null,
      name: null,
    });
  });

  it('U006: reads the job id from data.deployId and the reason from a failed validation', () => {
    const sf = readSfDeployJson(sfFixture('project-deploy-validate-failed.json'));
    expect(sf.jobId).toBe('0Af000000000002AAA');
    expect(sf.success).toBe(false);
    expect(sf.name).toBe('FailedValidationError');
    expect(sf.message).toContain('N1FixATest.testA');
  });

  it('U006: an sf error before any deploy (unknown org) has no job id', () => {
    const sf = readSfDeployJson(sfFixture('project-deploy-validate-no-org.json'));
    expect(sf.jobId).toBeNull();
    expect(sf.name).toBe('NamedOrgNotFoundError');
    expect(sf.success).toBe(false);
  });

  it('U006: human output and empty output are not read as a result', () => {
    expect(readSfDeployJson('')).toBeNull();
    expect(readSfDeployJson('Successfully validated the deployment (0Af000000000009AAA).')).toBeNull();
  });
});

// What sf printed, as the reasons and results a smart deploy reports (U006). The
// shapes are the installed CLI's: see test/fixtures/sf-2.161.16/README.md.
describe('the sf deploy JSON details a smart deploy reports', () => {
  const withEnvelope = (name, change) => {
    const envelope = JSON.parse(sfFixture(name));
    change(envelope);
    return JSON.stringify(envelope);
  };
  const texts = (lines) => lines.map((l) => l.text);

  it('U006: a failed sf project deploy start --dry-run (no message) is read from its component failures', () => {
    const sf = readSfDeployJson(sfFixture('project-deploy-start-dry-run-failed.json'));
    expect(sf).toMatchObject({ jobId: '0Af000000000003AAA', sfStatus: 'Failed', success: false, message: null });
    expect(sf.details.componentFailures).toEqual([
      { type: 'ApexClass', name: 'N1FixA', problem: 'Variable does not exist: missingValue', problemType: 'Error', line: 3, column: 16 },
      {
        type: 'CustomObject',
        name: 'Example__c',
        problem: 'Must specify a non-empty label for the CustomObject',
        problemType: 'Error',
        line: null,
        column: null,
      },
    ]);
    expect(sf.details.deployUrl).toBe('<deploy-url>');
    expect(sf.details.tests).toBeNull();
    expect(sfDeployFailureReason(sf)).toBe(
      'Deploy failed with 2 component error(s): ApexClass N1FixA: Variable does not exist: missingValue (line 3:16); CustomObject Example__c: Must specify a non-empty label for the CustomObject',
    );
  });

  it('U006: the human lines give each component failure its type, name, problem and line:column', () => {
    const sf = readSfDeployJson(sfFixture('project-deploy-start-dry-run-failed.json'));
    const lines = smartDeployDetailLines({ details: sf.details, validation: true, ok: false, jobId: sf.jobId, org: 'dev' });
    expect(lines).toContainEqual({ level: 'error', text: 'Component failures [2]:' });
    expect(lines).toContainEqual({ level: 'error', text: '  ApexClass N1FixA: Variable does not exist: missingValue (line 3:16)' });
    expect(lines).toContainEqual({
      level: 'error',
      text: '  CustomObject Example__c: Must specify a non-empty label for the CustomObject',
    });
    expect(lines).toContainEqual({ level: 'info', text: 'Deploy URL: <deploy-url>' });
  });

  it('U006: without componentFailures the failed files are read, without the location sf appends twice', () => {
    const stdout = withEnvelope('project-deploy-start-dry-run-failed.json', (e) => {
      delete e.result.details.componentFailures;
    });
    expect(readSfDeployJson(stdout).details.componentFailures).toEqual([
      {
        type: 'CustomObject',
        name: 'Example__c',
        problem: 'Must specify a non-empty label for the CustomObject',
        error: 'Must specify a non-empty label for the CustomObject',
        problemType: 'Error',
        line: null,
        column: null,
      },
      {
        type: 'ApexClass',
        name: 'N1FixA',
        problem: 'Variable does not exist: missingValue',
        error: 'Variable does not exist: missingValue (3:16)',
        problemType: 'Error',
        line: 3,
        column: 16,
      },
    ]);
  });

  it('U006: every text in details is one sf sent, but for the two sfdt derives, and those have what sf sent beside them', () => {
    // docs/USAGE.md: `problem` of a failure sf lists only under `files` (sf's `error` without the
    // " (line:column)" it ends with) and `name` of a test failure (class.method) are derived.
    const doc = {
      status: 1,
      warnings: ['w\u001b[2J'],
      result: {
        id: '0Af000000000001AAA',
        status: 'Failed',
        success: false,
        files: [
          { fullName: 'A\u0007', type: 'ApexClass', state: 'Failed', filePath: 'a.cls', error: 'bad\u001b[2J thing (1:2)', problemType: 'Error', lineNumber: 1, columnNumber: 2 },
          { fullName: 'B', type: 'ApexClass', state: 'Failed', filePath: 'b.cls', error: 'no location', problemType: 'Error' },
          { fullName: 'C', type: 'ApexClass', state: 'Changed', filePath: 'c.cls' },
        ],
        details: {
          runTestResult: {
            failures: [
              { name: 'T\rest', methodName: 'm\nethod', message: 'boom', stackTrace: 'Class.T' },
              { methodName: 'methodOnly' },
              { name: 'ClassOnly' },
            ],
          },
        },
      },
    };
    const details = readSfDeployJson(JSON.stringify(doc)).details;

    const sent = new Set();
    const collect = (value) => {
      if (typeof value === 'string') sent.add(value);
      else if (value && typeof value === 'object') Object.values(value).forEach(collect);
    };
    collect(doc);
    const derived = [];
    const walk = (value, at) => {
      if (typeof value === 'string' && !sent.has(value)) derived.push(at);
      else if (value && typeof value === 'object') for (const [key, inner] of Object.entries(value)) walk(inner, `${at}.${key}`);
    };
    walk(details, 'details');
    expect(derived).toEqual(['details.componentFailures.0.problem', 'details.testFailures.0.name']);

    // Beside each derived text, the text sf sent.
    expect(details.componentFailures).toEqual([
      { type: 'ApexClass', name: 'A\u0007', problem: 'bad\u001b[2J thing', error: 'bad\u001b[2J thing (1:2)', problemType: 'Error', line: 1, column: 2 },
      { type: 'ApexClass', name: 'B', problem: 'no location', error: 'no location', problemType: 'Error', line: null, column: null },
    ]);
    expect(details.testFailures).toEqual([
      { name: 'T\rest.m\nethod', className: 'T\rest', methodName: 'm\nethod', message: 'boom', stackTrace: 'Class.T' },
      { name: 'methodOnly', className: null, methodName: 'methodOnly', message: null, stackTrace: null },
      { name: 'ClassOnly', className: 'ClassOnly', methodName: null, message: null, stackTrace: null },
    ]);

    // A failure sf lists under details.componentFailures has no `error`: sf sends none there, and its problem is as sent.
    const listed = JSON.parse(sfFixture('project-deploy-start-dry-run-failed.json'));
    const read = readSfDeployJson(JSON.stringify(listed)).details.componentFailures;
    expect(read.map((f) => f.problem)).toEqual(listed.result.details.componentFailures.map((f) => f.problem));
    expect(read.some((f) => 'error' in f)).toBe(false);
  });

  it('U006: test failures keep class.method, message and stack trace; coverage warnings and errorMessage are kept', () => {
    // runTestResult.failures and codeCoverageWarnings as DeployResultFormatter prints them
    // (lib/formatters/testResultsFormatter.js reads name, methodName, message, stackTrace).
    const stdout = withEnvelope('project-deploy-validate-succeeded.json', (e) => {
      e.status = 1;
      Object.assign(e.result, { status: 'Failed', success: false, numberTestErrors: 1, numberTestsCompleted: 0, errorMessage: 'Deploy failed: 1 test failure' });
      e.result.details.runTestResult.numFailures = 1;
      e.result.details.runTestResult.failures = [
        {
          id: '<id>',
          message: 'System.AssertException: Assertion Failed',
          methodName: 'says',
          name: 'N1FixATest',
          namespace: null,
          stackTrace: 'Class.N1FixATest.says: line 7, column 1\nAnonymousBlock: line 1, column 1',
          time: 35,
          type: 'Class',
        },
      ];
      e.result.details.runTestResult.codeCoverageWarnings = [{ id: '<id>', message: 'Average test coverage across all Apex Classes and Triggers is 61%, at least 75% test coverage is required.', name: null, namespace: null }];
    });
    const sf = readSfDeployJson(stdout);
    expect(sf.details.testFailures).toEqual([
      {
        name: 'N1FixATest.says',
        className: 'N1FixATest',
        methodName: 'says',
        message: 'System.AssertException: Assertion Failed',
        stackTrace: 'Class.N1FixATest.says: line 7, column 1\nAnonymousBlock: line 1, column 1',
      },
    ]);
    expect(sf.details.errorMessage).toBe('Deploy failed: 1 test failure');
    expect(sf.details.tests).toEqual({ passing: 0, failing: 1, total: 1, timeMs: 52 });
    const lines = texts(smartDeployDetailLines({ details: sf.details, validation: false, ok: false, jobId: sf.jobId, org: 'dev' }));
    expect(lines).toEqual(
      expect.arrayContaining([
        'sf: Deploy failed: 1 test failure',
        'Test failures [1]:',
        '  N1FixATest.says: System.AssertException: Assertion Failed',
        '    Class.N1FixATest.says: line 7, column 1',
        '    AnonymousBlock: line 1, column 1',
        'sf coverage warning: Average test coverage across all Apex Classes and Triggers is 61%, at least 75% test coverage is required.',
        'Tests: 0 passing, 1 failing, 1 total (52 ms)',
      ]),
    );
    expect(sfDeployFailureReason(sf)).toBe('Deploy failed: 1 test failure');
  });

  it('U006: a passed validation keeps the test summary, sf warnings and the deploy URL', () => {
    const stdout = withEnvelope('project-deploy-validate-succeeded.json', (e) => {
      e.warnings = ['A warning sf collected.', { message: 'A structured warning.' }];
    });
    const sf = readSfDeployJson(stdout);
    expect(sf.details).toMatchObject({ tests: { passing: 1, failing: 0, total: 1, timeMs: 52 }, deployUrl: '<deploy-url>' });
    const lines = smartDeployDetailLines({ details: sf.details, validation: true, ok: true, jobId: sf.jobId, org: 'dev' });
    // After the validated files (their lines are checked further down).
    expect(lines.slice(7)).toEqual([
      { level: 'info', text: 'Tests: 1 passing, 0 failing, 1 total (52 ms)' },
      { level: 'warning', text: 'sf warning: A warning sf collected.' },
      { level: 'warning', text: 'sf warning: A structured warning.' },
      { level: 'info', text: 'Deploy URL: <deploy-url>' },
    ]);
  });

  it("U006: an unknown org keeps sf's suggestion (the error envelope's actions)", () => {
    const sf = readSfDeployJson(sfFixture('project-deploy-validate-no-org.json'));
    expect(sf.details.actions).toEqual(['It looks like you mistyped the username or alias. Did you mean "<username>"?']);
    expect(texts(smartDeployDetailLines({ details: sf.details, validation: true, ok: false, jobId: null, org: 'x' }))).toEqual([
      'Try this: It looks like you mistyped the username or alias. Did you mean "<username>"?',
    ]);
  });

  it('U006: a failed validation (sf sends only the message) names sf project deploy report for the per-component detail', () => {
    const sf = readSfDeployJson(sfFixture('project-deploy-validate-failed.json'));
    const lines = smartDeployDetailLines({ details: sf.details, validation: true, ok: false, jobId: sf.jobId, org: 'dev' });
    expect(lines).toEqual([
      {
        level: 'info',
        text: 'For each component and test failure with its stack trace: sf project deploy report --job-id 0Af000000000002AAA --target-org dev',
      },
    ]);
    expect(sfArgvProblem(['project', 'deploy', 'report', '--job-id', '0Af000000000002AAA', '--target-org', 'dev'])).toBeNull();
    expect(sfDeployFailureReason(sf)).toBe(sf.message);
  });
});

// What sf printed for a job that passed: the "Validated Source" and "Deleted
// Source" tables (lib/formatters/deployResultFormatter.js of the installed
// @salesforce/plugin-deploy-retrieve 4.4.7, displaySuccesses and displayDeletes),
// read from `result.files` of the same JSON.
describe('the files a passed validation or check reports (U006)', () => {
  const CWD = '/example-project';
  const withEnvelope = (name, change) => {
    const envelope = JSON.parse(sfFixture(name));
    change(envelope);
    return JSON.stringify(envelope);
  };
  const texts = (lines) => lines.map((l) => l.text);
  const linesOf = (sf, extra = {}) =>
    smartDeployDetailLines({ details: sf.details, validation: true, ok: sf.success, sfStatus: sf.sfStatus, jobId: sf.jobId, org: 'dev', cwd: CWD, ...extra });

  it('U006: reads every file sf validated (state, type, name, path) from a passed sf project deploy validate', () => {
    const sf = readSfDeployJson(sfFixture('project-deploy-validate-succeeded.json'));
    expect(sf.details.files).toEqual([
      { state: 'Changed', type: 'ApexClass', name: 'N1FixA', path: '/example-project/force-app/main/default/classes/N1FixA.cls' },
      { state: 'Changed', type: 'ApexClass', name: 'N1FixA', path: '/example-project/force-app/main/default/classes/N1FixA.cls-meta.xml' },
      { state: 'Unchanged', type: 'ApexClass', name: 'N1FixATest', path: '/example-project/force-app/main/default/classes/N1FixATest.cls' },
      { state: 'Unchanged', type: 'ApexClass', name: 'N1FixATest', path: '/example-project/force-app/main/default/classes/N1FixATest.cls-meta.xml' },
      { state: 'Changed', type: 'ApexClass', name: 'N1FixB', path: '/example-project/force-app/main/default/classes/N1FixB.cls' },
      { state: 'Changed', type: 'ApexClass', name: 'N1FixB', path: '/example-project/force-app/main/default/classes/N1FixB.cls-meta.xml' },
    ]);
  });

  it('U006: a passed validation prints one line per validated file, with its state, before the test summary', () => {
    const sf = readSfDeployJson(sfFixture('project-deploy-validate-succeeded.json'));
    expect(linesOf(sf)).toEqual([
      { level: 'info', text: 'Validated Source [6]:' },
      { level: 'info', text: '  Changed ApexClass N1FixA (force-app/main/default/classes/N1FixA.cls)' },
      { level: 'info', text: '  Changed ApexClass N1FixA (force-app/main/default/classes/N1FixA.cls-meta.xml)' },
      { level: 'info', text: '  Unchanged ApexClass N1FixATest (force-app/main/default/classes/N1FixATest.cls)' },
      { level: 'info', text: '  Unchanged ApexClass N1FixATest (force-app/main/default/classes/N1FixATest.cls-meta.xml)' },
      { level: 'info', text: '  Changed ApexClass N1FixB (force-app/main/default/classes/N1FixB.cls)' },
      { level: 'info', text: '  Changed ApexClass N1FixB (force-app/main/default/classes/N1FixB.cls-meta.xml)' },
      { level: 'info', text: 'Tests: 1 passing, 0 failing, 1 total (52 ms)' },
      { level: 'info', text: 'Deploy URL: <deploy-url>' },
    ]);
  });

  it('U006: a passed NoTestRun check (sf project deploy start --dry-run) prints the created, changed and unchanged files, then the deleted ones', () => {
    const sf = readSfDeployJson(sfFixture('project-deploy-start-dry-run-succeeded.json'));
    expect(sf).toMatchObject({ jobId: '0Af000000000004AAA', sfStatus: 'Succeeded', success: true });
    expect(sf.details.files.map((f) => f.state)).toEqual(['Changed', 'Changed', 'Unchanged', 'Unchanged', 'Deleted', 'Deleted', 'Created']);
    expect(sf.details.tests).toBeNull();
    expect(texts(linesOf(sf))).toEqual([
      'Validated Source [5]:',
      '  Changed ApexClass N1FixA (force-app/main/default/classes/N1FixA.cls)',
      '  Changed ApexClass N1FixA (force-app/main/default/classes/N1FixA.cls-meta.xml)',
      '  Unchanged ApexClass N1FixB (force-app/main/default/classes/N1FixB.cls)',
      '  Unchanged ApexClass N1FixB (force-app/main/default/classes/N1FixB.cls-meta.xml)',
      '  Created CustomObject Example__c (force-app/main/default/objects/Example__c/Example__c.object-meta.xml)',
      'Deleted Source [2]:',
      '  ApexClass OldHelper (force-app/main/default/classes/OldHelper.cls)',
      '  ApexClass OldHelper (force-app/main/default/classes/OldHelper.cls-meta.xml)',
      'Deploy URL: <deploy-url>',
    ]);
  });

  it('U006: paths are printed relative to the folder sf ran in, as sf prints them; a file without a path keeps its line', () => {
    const stdout = withEnvelope('project-deploy-start-dry-run-succeeded.json', (e) => {
      e.result.files = [
        { fullName: 'N1FixA', type: 'ApexClass', state: 'Changed', filePath: '/example-project/force-app/main/default/classes/N1FixA.cls' },
        { fullName: 'Lost', type: 'ApexClass', state: 'Deleted' },
        { fullName: 'Rel', type: 'ApexClass', state: 'Created', filePath: 'force-app/main/default/classes/Rel.cls' },
      ];
    });
    const sf = readSfDeployJson(stdout);
    expect(sf.details.files[1]).toEqual({ state: 'Deleted', type: 'ApexClass', name: 'Lost', path: null });
    expect(texts(linesOf(sf, { cwd: '/example-project/force-app' }))).toEqual([
      'Validated Source [2]:',
      '  Changed ApexClass N1FixA (main/default/classes/N1FixA.cls)',
      '  Created ApexClass Rel (force-app/main/default/classes/Rel.cls)',
      'Deleted Source [1]:',
      '  ApexClass Lost',
      'Deploy URL: <deploy-url>',
    ]);
  });

  it('U006: a large job prints every file and carries every file: nothing is capped', () => {
    const stdout = withEnvelope('project-deploy-validate-succeeded.json', (e) => {
      e.result.files = Array.from({ length: 2500 }, (_, i) => ({
        fullName: `Class${i}`,
        type: 'ApexClass',
        state: i % 5 === 0 ? 'Deleted' : 'Changed',
        filePath: `/example-project/force-app/main/default/classes/Class${i}.cls`,
      }));
    });
    const sf = readSfDeployJson(stdout);
    expect(sf.details.files).toHaveLength(2500);
    const lines = texts(linesOf(sf));
    expect(lines).toContain('Validated Source [2000]:');
    expect(lines).toContain('Deleted Source [500]:');
    expect(lines.filter((l) => /^ {2}Changed ApexClass Class\d+ /.test(l))).toHaveLength(2000);
    expect(lines.filter((l) => /^ {2}ApexClass Class\d+ /.test(l))).toHaveLength(500);
    expect(lines).toContain('  Changed ApexClass Class2499 (force-app/main/default/classes/Class2499.cls)');
  });

  it('U006: a failed job keeps the failures first and lists no validated source (sf prints that table only for a job that did not fail), but still the deleted files', () => {
    const stdout = withEnvelope('project-deploy-start-dry-run-failed.json', (e) => {
      e.result.files.push(
        { fullName: 'N1FixB', type: 'ApexClass', state: 'Changed', filePath: '/example-project/force-app/main/default/classes/N1FixB.cls' },
        { fullName: 'OldHelper', type: 'ApexClass', state: 'Deleted', filePath: '/example-project/force-app/main/default/classes/OldHelper.cls' },
      );
    });
    const sf = readSfDeployJson(stdout);
    // Failed files stay component failures; the others are carried as files.
    expect(sf.details.componentFailures).toHaveLength(2);
    expect(sf.details.files).toEqual([
      { state: 'Changed', type: 'ApexClass', name: 'N1FixB', path: '/example-project/force-app/main/default/classes/N1FixB.cls' },
      { state: 'Deleted', type: 'ApexClass', name: 'OldHelper', path: '/example-project/force-app/main/default/classes/OldHelper.cls' },
    ]);
    expect(texts(linesOf(sf))).toEqual([
      'Component failures [2]:',
      '  ApexClass N1FixA: Variable does not exist: missingValue (line 3:16)',
      '  CustomObject Example__c: Must specify a non-empty label for the CustomObject',
      'Deleted Source [1]:',
      '  ApexClass OldHelper (force-app/main/default/classes/OldHelper.cls)',
      'Deploy URL: <deploy-url>',
    ]);
  });

  it('U006: a deploy that is not a validation titles the list Deployed Source', () => {
    const sf = readSfDeployJson(sfFixture('project-deploy-start-dry-run-succeeded.json'));
    expect(texts(linesOf(sf, { validation: false }))[0]).toBe('Deployed Source [5]:');
  });

  it('U006: the pre- and post-deploy operations, notifications and deploy extensions sf prints are read from the same JSON', () => {
    // DeployResultFormatter.displayTransportOperations, displayNotifications and
    // displayDeployExtensions; getJson() adds `transportOperations` to the result.
    const stdout = withEnvelope('project-deploy-start-dry-run-succeeded.json', (e) => {
      e.result.transportOperations = [
        { transportLabel: 'Example Provider', operation: 'check', status: 'Succeeded', message: 'A dry run checks the files and uploads nothing.' },
        { transportLabel: 'Example Provider', operation: 'upload', status: 'Skipped', message: 'A dry run checks the files and uploads nothing.' },
      ];
      e.result.notifications = { messageCode: 'EXAMPLE_CODE', messageText: 'An example notification.' };
      e.result.deployExtensionResults = [
        { type: 'ExampleExtension', status: 'Succeeded' },
        { type: 'OtherExtension', status: 'Failed', message: 'The extension failed.' },
        { status: 'Succeeded' },
      ];
    });
    const sf = readSfDeployJson(stdout);
    expect(sf.details.operations).toEqual([
      { provider: 'Example Provider', operation: 'check', status: 'Succeeded', message: 'A dry run checks the files and uploads nothing.' },
      { provider: 'Example Provider', operation: 'upload', status: 'Skipped', message: 'A dry run checks the files and uploads nothing.' },
    ]);
    expect(sf.details.notifications).toEqual([{ code: 'EXAMPLE_CODE', message: 'An example notification.' }]);
    expect(sf.details.extensions).toEqual([
      { type: 'ExampleExtension', status: 'Succeeded', message: null },
      { type: 'OtherExtension', status: 'Failed', message: 'The extension failed.' },
    ]);
    expect(linesOf(sf)).toEqual(
      expect.arrayContaining([
        { level: 'info', text: 'Pre- and post-deploy operations [2]:' },
        { level: 'info', text: '  Example Provider: check Succeeded' },
        { level: 'info', text: '  Example Provider: upload Skipped' },
        { level: 'info', text: '  A dry run checks the files and uploads nothing.' },
        { level: 'info', text: 'Notifications [1]:' },
        { level: 'info', text: '  EXAMPLE_CODE: An example notification.' },
        { level: 'info', text: 'Deploy extensions [2]:' },
        { level: 'info', text: '  ExampleExtension: Succeeded' },
        { level: 'error', text: '  OtherExtension: Failed: The extension failed.' },
      ]),
    );
    // Each distinct note once, as sf prints it.
    expect(texts(linesOf(sf)).filter((l) => l.includes('uploads nothing'))).toHaveLength(1);
  });

  it('U006: sf JSON without files (an error envelope, an older shape) reads as empty lists', () => {
    const sf = readSfDeployJson(sfFixture('project-deploy-validate-failed.json'));
    expect(sf.details).toMatchObject({ files: [], operations: [], notifications: [], extensions: [] });
  });

  it('U006: the envelope outcome carries the files in details and their lines in report', () => {
    const sf = readSfDeployJson(sfFixture('project-deploy-start-dry-run-succeeded.json'));
    const outcome = smartDeployOutcome({
      options: { dryRun: true },
      org: 'dev',
      isProd: false,
      base: 'main',
      head: 'HEAD',
      prep: { addCount: 3, delCount: 1, removed: [], unknown: [], tests: [], testLevel: 'NoTestRun', testReason: 'r' },
      sfArgs: [],
      sf,
      ok: true,
      cwd: CWD,
    });
    expect(outcome.details.files).toHaveLength(7);
    expect(texts(outcome.report)).toEqual(texts(linesOf(sf)));
    expect(texts(outcome.report)).toContain('  Created CustomObject Example__c (force-app/main/default/objects/Example__c/Example__c.object-meta.xml)');
  });
});

// Text from sf's JSON never reaches a terminal raw (U006): a control character in
// it is printed in a visible form, a one-value field stays on one line, and the
// later lines of a message are indented deeper than any line sfdt writes itself.
describe('control characters in what sf reported (U006)', () => {
  const CWD = '/example-project';
  const DIR = `${CWD}/force-app/main/default/classes/`;
  const withEnvelope = (name, change) => {
    const envelope = JSON.parse(sfFixture(name));
    change(envelope);
    return JSON.stringify(envelope);
  };
  const texts = (lines) => lines.map((l) => l.text);
  const linesOf = (sf, extra = {}) =>
    smartDeployDetailLines({ details: sf.details, validation: true, ok: sf.success, sfStatus: sf.sfStatus, jobId: sf.jobId, org: 'dev', cwd: CWD, ...extra });
  const RAW = new RegExp(CONTROL_CHARS.source, 'u');
  const FORGED = '  Validation job: 0Af000000000009AAA';
  // C0, DEL, C1, the separators, the bidirectional overrides and isolates: 76 characters.
  const EVERY = [
    ...Array.from({ length: 0xa0 }, (_, i) => i).filter((c) => c < 0x20 || c >= 0x7f),
    ...[0x2028, 0x2029, 0x202a, 0x202b, 0x202c, 0x202d, 0x202e, 0x2066, 0x2067, 0x2068, 0x2069],
  ].map((c) => String.fromCodePoint(c));

  it('U006: a file name and a path with escape sequences, BEL, CR and a newline with a forged line stay one visible line each', () => {
    const hostilePath = `${DIR}\u001b[2J\u001b[H\u001b]0;owned\u0007sub\n${FORGED}/A.cls`;
    const stdout = withEnvelope('project-deploy-start-dry-run-succeeded.json', (e) => {
      e.result.files = [
        { fullName: 'A', type: 'ApexClass', state: 'Created', filePath: hostilePath },
        { fullName: `Line\n${FORGED}\r\n  FORGED LINE`, type: 'ApexClass', state: 'Changed', filePath: `${DIR}Cr\rOVERWRITE.cls` },
        { fullName: 'Osc\u001b]0;title\u0007x', type: 'Apex\u001b[31mClass', state: 'Deleted', filePath: `${DIR}Bell\u0007.cls` },
      ];
    });
    const sf = readSfDeployJson(stdout);
    // The envelope's details keep each value as sf sent it.
    expect(sf.details.files[0].path).toBe(hostilePath);
    expect(sf.details.files[1].name).toBe(`Line\n${FORGED}\r\n  FORGED LINE`);
    const lines = texts(linesOf(sf));
    expect(lines).toEqual([
      'Validated Source [2]:',
      `  Created ApexClass A (force-app/main/default/classes/\\x1b[2J\\x1b[H\\x1b]0;owned\\x07sub\\n${FORGED}/A.cls)`,
      `  Changed ApexClass Line\\n${FORGED}\\r\\n  FORGED LINE (force-app/main/default/classes/Cr\\rOVERWRITE.cls)`,
      'Deleted Source [1]:',
      '  Apex\\x1b[31mClass Osc\\x1b]0;title\\x07x (force-app/main/default/classes/Bell\\x07.cls)',
      'Deploy URL: <deploy-url>',
    ]);
    for (const line of lines) expect(RAW.test(line), line).toBe(false);
  });

  it('U006: a deploy extension type, an operation, a notification code and a state with an escape stay one visible line each', () => {
    const stdout = withEnvelope('project-deploy-start-dry-run-succeeded.json', (e) => {
      e.result.files = [{ fullName: 'A', type: 'ApexClass', state: `Changed\n${FORGED}`, filePath: `${DIR}A.cls` }];
      e.result.deployExtensionResults = [
        { type: 'T\u001b[31m', status: 'Succeeded\u0007' },
        { type: `Ext\n${FORGED}`, status: 'Failed', message: `first\n${FORGED}\u001b[2J` },
      ];
      e.result.transportOperations = [{ transportLabel: 'Prov\u001b[H', operation: `check\n${FORGED}`, status: 'Done\r', message: `note\n${FORGED}` }];
      e.result.notifications = [{ messageCode: `N\u009b1\n${FORGED}`, messageText: `text\n${FORGED}` }];
      e.result.deployUrl = `https://example.invalid/\u001b]0;t\u0007\n${FORGED}`;
    });
    const lines = texts(linesOf(readSfDeployJson(stdout)));
    expect(lines).toEqual([
      'Pre- and post-deploy operations [1]:',
      `  Prov\\x1b[H: check\\n${FORGED} Done\\r`,
      '  note',
      '    Validation job: 0Af000000000009AAA',
      'Validated Source [1]:',
      `  Changed\\n${FORGED} ApexClass A (force-app/main/default/classes/A.cls)`,
      'Notifications [1]:',
      `  N\\x9b1\\n${FORGED}: text`,
      '    Validation job: 0Af000000000009AAA',
      'Deploy extensions [2]:',
      '  T\\x1b[31m: Succeeded\\x07',
      `  Ext\\n${FORGED}: Failed: first`,
      '    Validation job: 0Af000000000009AAA\\x1b[2J',
      `Deploy URL: https://example.invalid/\\x1b]0;t\\x07\\n${FORGED}`,
    ]);
  });

  it('U006: a failure message of several lines keeps its line breaks, with an escape in its second line shown and every later line indented', () => {
    const stdout = withEnvelope('project-deploy-validate-succeeded.json', (e) => {
      e.status = 1;
      Object.assign(e.result, { status: 'Failed', success: false, numberTestErrors: 1, numberTestsCompleted: 0, errorMessage: `Deploy failed\n${FORGED}\u001b[2J` });
      e.result.details.runTestResult.failures = [
        {
          name: 'N1FixATest',
          methodName: 'says',
          message: `System.AssertException: Assertion Failed\n\u001b[2J${FORGED}\r\nthird\tline`,
          stackTrace: `Class.N1FixATest.says: line 7, column 1\n${FORGED}\u0007`,
        },
      ];
      e.result.details.componentFailures = [
        { componentType: 'ApexClass', fullName: 'N1FixA', problem: `Unexpected token\n${FORGED}`, problemType: 'Error', lineNumber: 3, columnNumber: 16 },
      ];
      e.result.details.runTestResult.codeCoverageWarnings = [{ name: 'N1FixA', message: `Coverage is 10%\n${FORGED}` }];
      e.warnings = [`A warning\n${FORGED}`];
      e.actions = [`Do this\n${FORGED}`];
    });
    const sf = readSfDeployJson(stdout);
    const lines = linesOf(sf);
    expect(texts(lines)).toEqual([
      'sf: Deploy failed',
      '    Validation job: 0Af000000000009AAA\\x1b[2J',
      'Component failures [1]:',
      '  ApexClass N1FixA: Unexpected token (line 3:16)',
      '    Validation job: 0Af000000000009AAA',
      'Test failures [1]:',
      '  N1FixATest.says: System.AssertException: Assertion Failed',
      '    \\x1b[2J  Validation job: 0Af000000000009AAA',
      '    third\\tline',
      '    Class.N1FixATest.says: line 7, column 1',
      '    Validation job: 0Af000000000009AAA\\x07',
      'sf coverage warning: N1FixA - Coverage is 10%',
      '    Validation job: 0Af000000000009AAA',
      'Tests: 0 passing, 1 failing, 1 total (52 ms)',
      'sf warning: A warning',
      '    Validation job: 0Af000000000009AAA',
      'Try this: Do this',
      '    Validation job: 0Af000000000009AAA',
      'Deploy URL: <deploy-url>',
    ]);
    // A later line keeps the level of its first line.
    expect(lines[1]).toEqual({ level: 'error', text: '    Validation job: 0Af000000000009AAA\\x1b[2J' });
    expect(lines[15]).toEqual({ level: 'warning', text: '    Validation job: 0Af000000000009AAA' });
    // The one-line reason keeps the line breaks of sf's text, each line cleaned.
    expect(sfDeployFailureReason(sf)).toBe('Deploy failed\nValidation job: 0Af000000000009AAA\\x1b[2J');
  });

  it("U006: sf's own message is printed line by line, cleaned, its later lines indented", () => {
    const stdout = withEnvelope('project-deploy-validate-failed.json', (e) => {
      e.message = `Failed to validate the deployment (0Af000000000002AAA). Due To:\nN1FixATest.testA - boom\u001b[2J\n${FORGED}\r\n\tlast\u0007`;
    });
    const sf = readSfDeployJson(stdout);
    expect(sfMessageLines(sf)).toEqual([
      { level: 'error', text: 'sf: Failed to validate the deployment (0Af000000000002AAA). Due To:' },
      { level: 'error', text: '    N1FixATest.testA - boom\\x1b[2J' },
      { level: 'error', text: '    Validation job: 0Af000000000009AAA' },
      { level: 'error', text: '    last\\x07' },
    ]);
    expect(sfDeployFailureReason(sf)).toBe(
      'Failed to validate the deployment (0Af000000000002AAA). Due To:\nN1FixATest.testA - boom\\x1b[2J\nValidation job: 0Af000000000009AAA\nlast\\x07',
    );
    expect(sfMessageLines(null)).toEqual([]);
    expect(sfMessageLines(readSfDeployJson(sfFixture('project-deploy-validate-succeeded.json')))).toEqual([]);
    // The captured fixtures read as before.
    expect(texts(sfMessageLines(readSfDeployJson(sfFixture('project-deploy-validate-failed.json'))))).toEqual([
      'sf: Failed to validate the deployment (0Af000000000002AAA). Due To:',
      '    N1FixATest.testA - System.AssertException: Assertion Failed',
    ]);
    expect(texts(sfMessageLines(readSfDeployJson(sfFixture('project-deploy-validate-no-org.json'))))).toEqual([
      'sf: Parsing --target-org',
      '    No authorization information found for no-such-alias-placeholder.',
      '    See more help with --help',
    ]);
  });

  it("U006: the first line of a text of sf's that stands under no line of sfdt's carries a label, so it cannot read as one of sfdt's own", () => {
    // sf's message, its error message, a warning and a coverage warning, each starting with the words of a line sfdt prints.
    const stdout = JSON.stringify({
      status: 1,
      message: FORGED.trim(),
      warnings: [FORGED.trim(), { message: `${FORGED.trim()}\nsecond line` }],
      result: {
        id: '0Af000000000001AAA',
        status: 'Failed',
        success: false,
        errorMessage: FORGED.trim(),
        details: { runTestResult: { codeCoverageWarnings: [{ message: FORGED.trim() }, { name: FORGED.trim(), message: 'Coverage is 10%' }] } },
      },
    });
    const sf = readSfDeployJson(stdout);
    const lines = texts([...sfMessageLines(sf), ...linesOf(sf)]);
    expect(lines.slice(0, 7)).toEqual([
      'sf: Validation job: 0Af000000000009AAA',
      'sf: Validation job: 0Af000000000009AAA',
      'sf coverage warning: Validation job: 0Af000000000009AAA',
      'sf coverage warning: Validation job: 0Af000000000009AAA - Coverage is 10%',
      'sf warning: Validation job: 0Af000000000009AAA',
      'sf warning: Validation job: 0Af000000000009AAA',
      '    second line',
    ]);
    // Nowhere do the forged words start a line at the depth of sfdt's own lines (none or two spaces).
    expect(lines.filter((line) => /^ {0,3}Validation job:/.test(line))).toEqual([]);
    // The envelope's `failure` is a field, not a line: it stays sf's own words.
    expect(sfDeployFailureReason(sf)).toBe('Validation job: 0Af000000000009AAA');
  });

  it('U006: no line sfdt builds holds a raw control character, whichever field of the sf JSON carries one, and a forged line is never at the depth of one of its own', () => {
    // Every string sf sends, each with all 76 characters and a forged line after a newline.
    const evil = (label) => `[${label}]${EVERY.join('')}end\n${FORGED}`;
    const build = (status) =>
      JSON.stringify({
        status: status === 'Failed' ? 1 : 0,
        name: evil('name'),
        message: evil('message'),
        warnings: [evil('warning'), { message: evil('warning2') }],
        actions: [evil('action')],
        result: {
          id: '0Af000000000001AAA',
          status,
          success: status !== 'Failed',
          runTestsEnabled: true,
          numberTestsTotal: 1,
          numberTestErrors: 1,
          numberTestsCompleted: 0,
          errorMessage: evil('errorMessage'),
          deployUrl: evil('deployUrl'),
          files: [
            { fullName: evil('fullName'), type: evil('type'), state: evil('state'), filePath: `${DIR}${evil('filePath')}` },
            { fullName: evil('deletedName'), type: evil('deletedType'), state: 'Deleted', filePath: evil('relativePath') },
            { fullName: evil('noState'), type: evil('noStateType'), filePath: evil('noStatePath') },
          ],
          details: {
            componentFailures: [
              { componentType: evil('componentType'), fullName: evil('componentName'), problem: evil('problem'), problemType: evil('problemType'), lineNumber: 1, columnNumber: 2 },
              { componentType: evil('warnType'), fullName: evil('warnName'), problem: evil('warnProblem'), problemType: 'Warning' },
            ],
            runTestResult: {
              totalTime: 5,
              failures: [{ name: evil('testClass'), methodName: evil('testMethod'), message: evil('testMessage'), stackTrace: evil('stackTrace') }],
              codeCoverageWarnings: [{ name: evil('coverageName'), message: evil('coverageMessage') }],
            },
          },
          transportOperations: [{ transportLabel: evil('provider'), operation: evil('operation'), status: evil('opStatus'), message: evil('opMessage') }],
          notifications: [{ messageCode: evil('code'), messageText: evil('notification') }],
          deployExtensionResults: [
            { type: evil('extType'), status: evil('extStatus'), message: evil('extMessage') },
            { type: evil('failedExtType'), status: 'Failed', message: evil('failedExtMessage') },
          ],
        },
      });
    let checked = 0;
    for (const status of ['Succeeded', 'Failed']) {
      const sf = readSfDeployJson(build(status));
      const ok = status !== 'Failed';
      const report = [
        ...sfMessageLines(sf),
        ...smartDeployDetailLines({ details: sf.details, validation: true, ok, sfStatus: sf.sfStatus, jobId: sf.jobId, org: 'dev', cwd: CWD }),
        ...smartDeployDetailLines({ details: sf.details, validation: false, ok, sfStatus: null, jobId: null, org: 'dev', cwd: CWD }),
      ];
      const outcome = smartDeployOutcome({
        options: { dryRun: true },
        org: 'dev',
        isProd: false,
        base: 'main',
        head: 'HEAD',
        prep: { addCount: 1, delCount: 0, removed: [], unknown: [], tests: [], testLevel: 'RunLocalTests', testReason: 'r' },
        sfArgs: [],
        sf,
        ok,
        failure: ok ? null : sfDeployFailureReason(sf),
        cwd: CWD,
      });
      const all = [...texts(report), ...texts(outcome.report), ...(outcome.failure ?? '').split('\n')];
      // Every field reached a line (the labels are all there) ...
      const joined = all.join('\n');
      const labels = ['deletedName', 'deletedType', 'relativePath', 'provider', 'operation', 'opStatus', 'opMessage', 'code', 'notification'];
      labels.push('extType', 'extStatus', 'failedExtType', 'failedExtMessage', 'deployUrl', 'warning', 'warning2', 'action', 'message');
      labels.push('coverageName', 'coverageMessage', 'componentType', 'componentName', 'problem', 'warnType', 'warnName', 'warnProblem');
      labels.push('testClass', 'testMethod', 'testMessage', 'stackTrace');
      // sf's error message is for a failed job; the validated files are for one that did not fail.
      if (ok) labels.push('fullName', 'type', 'state', 'filePath', 'noState', 'noStateType', 'noStatePath');
      else labels.push('errorMessage');
      for (const label of labels) expect(joined, `${status}: ${label}`).toContain(`[${label}]\\x00\\x01`);
      // ... and none holds a raw control character.
      for (const line of all) {
        expect(RAW.test(line), line).toBe(false);
        checked += 1;
      }
      // A forged line stands only where no line of sfdt's own does: four or more
      // spaces deep in a report (sfdt's own are at none or two), or inside a line.
      for (const line of [...texts(report), ...texts(outcome.report)]) {
        expect(line.trimStart().startsWith('Validation job:') && !/^ {4}/.test(line), line).toBe(false);
      }
      // The envelope's details still hold what sf sent.
      expect(outcome.details.files[0].name).toBe(evil('fullName'));
      expect(outcome.details.testFailures[0].message).toBe(evil('testMessage'));
    }
    expect(checked).toBeGreaterThan(100);
  });
});

// docs/USAGE.md: every file that did not fail is listed (U006).
describe('files sf reports without a usable state (U006)', () => {
  const CWD = '/example-project';
  const P = `${CWD}/force-app/main/default/classes/`;

  it('U006: a file whose state is missing or not a text is listed as Unknown under the validated files, and carried in details.files', () => {
    const envelope = JSON.parse(sfFixture('project-deploy-start-dry-run-succeeded.json'));
    envelope.result.files = [
      { fullName: 'S1', type: 'ApexClass', state: 'Weird', filePath: `${P}S1.cls` },
      { fullName: 'S2', type: 'ApexClass', filePath: `${P}S2.cls` },
      { fullName: 'S3', type: 'ApexClass', state: null, filePath: `${P}S3.cls` },
      { fullName: 'S4', type: 'ApexClass', state: 7, filePath: `${P}S4.cls` },
      { fullName: 'S5', type: 'ApexClass', state: 'Deleted', filePath: `${P}S5.cls` },
      { fullName: 'S6', type: 'ApexClass', state: 'Failed', filePath: `${P}S6.cls` },
      { fullName: 'S7', type: 'ApexClass', state: ' ', filePath: `${P}S7.cls` },
      { fullName: 'S8', type: 'ApexClass', state: { x: 1 }, filePath: `${P}S8.cls` },
      { fullName: 'S9', type: 'ApexClass', state: 'Changed', filePath: `${P}S9.cls` },
      null,
      'str',
      5,
      [{ fullName: 'Nested', type: 'ApexClass', state: 'Changed' }],
    ];
    const sf = readSfDeployJson(JSON.stringify(envelope));
    // Every object entry that did not fail: eight of the nine (S6 failed).
    expect(sf.details.files.map((f) => [f.name, f.state])).toEqual([
      ['S1', 'Weird'],
      ['S2', null],
      ['S3', null],
      ['S4', null],
      ['S5', 'Deleted'],
      ['S7', null],
      ['S8', null],
      ['S9', 'Changed'],
    ]);
    expect(sf.details.files[1]).toEqual({ state: null, type: 'ApexClass', name: 'S2', path: `${P}S2.cls` });
    const lines = smartDeployDetailLines({ details: sf.details, validation: true, ok: true, sfStatus: 'Succeeded', jobId: sf.jobId, org: 'dev', cwd: CWD }).map((l) => l.text);
    expect(lines).toEqual([
      'Component failures [1]:',
      '  ApexClass S6: no problem text',
      'Validated Source [7]:',
      '  Weird ApexClass S1 (force-app/main/default/classes/S1.cls)',
      '  Unknown ApexClass S2 (force-app/main/default/classes/S2.cls)',
      '  Unknown ApexClass S3 (force-app/main/default/classes/S3.cls)',
      '  Unknown ApexClass S4 (force-app/main/default/classes/S4.cls)',
      '  Unknown ApexClass S7 (force-app/main/default/classes/S7.cls)',
      '  Unknown ApexClass S8 (force-app/main/default/classes/S8.cls)',
      '  Changed ApexClass S9 (force-app/main/default/classes/S9.cls)',
      'Deleted Source [1]:',
      '  ApexClass S5 (force-app/main/default/classes/S5.cls)',
      'Deploy URL: <deploy-url>',
    ]);
  });
});

describe('smartInertFlagsWarning', () => {
  it('U006: names the flags a smart deploy ignores, for the human run and the --json envelope alike', () => {
    expect(smartInertFlagsWarning({ tag: true, createPr: true })).toBe(
      '--tag, --create-pr only apply to the standard manifest deploy — ignored with --smart.',
    );
    expect(smartInertFlagsWarning({ tag: true })).toBe('--tag only applies to the standard manifest deploy — ignored with --smart.');
    expect(smartInertFlagsWarning({ createPr: true })).toBe('--create-pr only applies to the standard manifest deploy — ignored with --smart.');
    expect(smartInertFlagsWarning({ notify: true })).toBeNull();
  });
});

describe('quickDeployFor', () => {
  const base = { validation: true, ok: true, production: true, testLevel: 'RunLocalTests', jobId: '0Af000000000001AAA', org: 'uat' };

  it('U177: a passed validation is promoted with sf project deploy quick --job-id, flags the installed CLI accepts', () => {
    const quick = quickDeployFor(base);
    expect(quick.eligible).toBe(true);
    expect(quick.args).toEqual(['project', 'deploy', 'quick', '--job-id', '0Af000000000001AAA', '--target-org', 'uat']);
    expect(sfArgvProblem(quick.args)).toBeNull();
    expect(quick.command).toBe('sf project deploy quick --job-id 0Af000000000001AAA --target-org uat');
    expect(buildQuickDeployArgs('0Af000000000001AAA', 'uat')).toEqual(quick.args);
  });

  it('U177: a failed validation, a sandbox, a NoTestRun check, a real deploy or a missing job id is not promoted', () => {
    expect(quickDeployFor({ ...base, production: false }).eligible).toBe(false);
    expect(quickDeployFor({ ...base, ok: false }).eligible).toBe(false);
    expect(quickDeployFor({ ...base, testLevel: 'NoTestRun' })).toMatchObject({ eligible: false, args: null });
    expect(quickDeployFor({ ...base, validation: false }).eligible).toBe(false);
    expect(quickDeployFor({ ...base, jobId: null }).eligible).toBe(false);
  });

  it('quotes an org alias with a space in the displayed command only', () => {
    const quick = quickDeployFor({ ...base, org: 'my org' });
    expect(quick.args.at(-1)).toBe('my org');
    expect(quick.command).toMatch(/--target-org 'my org'$/);
  });
});

describe('smartDeployOutcome', () => {
  it('U011: carries the removed components that are not deleted, each with its reason', () => {
    const held = [{ type: 'ApexClass', member: 'Parked', code: 'in-source-not-deployed', reason: 'still in the source at x', path: 'x' }];
    const prep = { addCount: 1, delCount: 0, removed: [], unknown: [], tests: [], testLevel: 'NoTestRun', testReason: 'r' };
    const outcome = (more) => smartDeployOutcome({ options: {}, org: 'dev', base: 'main', head: 'HEAD', prep: { ...prep, ...more }, ok: true });

    expect(outcome({ notDeleted: held }).notDeleted).toEqual(held);
    expect(outcome({}).notDeleted).toEqual([]);
  });

  it('U176: carries the delta counts, test level, production flag and validation job id', () => {
    const outcome = smartDeployOutcome({
      options: { dryRun: true },
      org: 'uat',
      isProd: true,
      base: 'main',
      head: 'HEAD',
      prep: { addCount: 3, delCount: 0, removed: ['x'], unknown: [], tests: [], testLevel: 'RunLocalTests', testReason: 'r' },
      sfArgs: ['project', 'deploy', 'validate', '--json'],
      sf: { jobId: '0Af000000000001AAA', sfStatus: 'Succeeded' },
      ok: true,
    });
    expect(outcome).toMatchObject({
      validation: true,
      ok: true,
      production: true,
      noChanges: false,
      addCount: 3,
      delCount: 0,
      overwriteProtected: 1,
      testLevel: 'RunLocalTests',
      jobId: '0Af000000000001AAA',
      quickDeploy: { eligible: true },
    });
  });
});
