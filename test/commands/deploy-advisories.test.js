import { describe, it, expect, vi, beforeEach } from 'vitest';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Command } from 'commander';

vi.mock('../../src/lib/config.js', () => ({ loadConfig: vi.fn() }));
vi.mock('../../src/lib/script-runner.js', () => ({ runScript: vi.fn() }));
vi.mock('../../src/lib/output.js', () => ({
  print: { header: vi.fn(), success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn(), step: vi.fn() },
  emitJson: vi.fn(),
  emitJsonError: vi.fn(),
  withConsoleOnStderr: (fn) => fn(),
}));
vi.mock('../../src/lib/log-writer.js', () => ({ writeRawLog: vi.fn() }));
vi.mock('execa', () => ({ execa: vi.fn() }));
vi.mock('../../src/lib/smart-deploy.js', async (orig) => ({ ...(await orig()), prepareSmartDeploy: vi.fn() }));
vi.mock('../../src/lib/pr-comment.js', () => ({ postHostComment: vi.fn() }));
vi.mock('../../src/lib/pr-summary.js', async (orig) => ({ ...(await orig()), saveSummarySnapshot: vi.fn(), readSummarySnapshot: vi.fn() }));
vi.mock('../../src/lib/notifier.js', () => ({ dispatch: vi.fn(), notificationsConfigured: vi.fn() }));
vi.mock('../../src/lib/ai.js', () => ({ isAiAvailable: vi.fn(), runAiPrompt: vi.fn() }));
vi.mock('../../src/lib/agent-loop.js', () => ({ runFixLoop: vi.fn() }));

import { execa } from 'execa';
import { loadConfig } from '../../src/lib/config.js';
import { runScript } from '../../src/lib/script-runner.js';
import { print, emitJson, emitJsonError } from '../../src/lib/output.js';
import { prepareSmartDeploy } from '../../src/lib/smart-deploy.js';
import { postHostComment } from '../../src/lib/pr-comment.js';
import { dispatch, notificationsConfigured } from '../../src/lib/notifier.js';
import { saveSummarySnapshot, readSummarySnapshot } from '../../src/lib/pr-summary.js';
import { isAiAvailable, runAiPrompt } from '../../src/lib/ai.js';
import { runFixLoop } from '../../src/lib/agent-loop.js';
import { registerDeployCommand } from '../../src/commands/deploy.js';
import { registerPreflightCommand } from '../../src/commands/preflight.js';
import { sfArgvProblem } from '../helpers/sf-flags.js';

// Deploy/validate JSON carrying a DeployNotification (shape from the installed
// CLI's types; scrubbed, see test/lib/deploy-advisories.test.js).
// Job ids are made up; the fixtures carry `<deploy-id>` where the real id was.
const JOB = '0Af000000000001AAA';
const withId = (text, id) => text.replaceAll('"<deploy-id>"', JSON.stringify(id));
const REPORT = withId(fs.readFileSync(
  new URL('../fixtures/sf-2.161.16/project-deploy-report.notifications.json', import.meta.url),
  'utf8',
), JOB);
const fixture = (name) => fs.readFileSync(new URL(`../fixtures/sf-2.161.16/${name}`, import.meta.url), 'utf8');
// `start --async --json`: the job id is `result.id`.
const ASYNC = withId(fixture('project-deploy-start.async.json'), JOB);
// What sf prints for people when Salesforce rejects a run. The test failure
// in it names INVALID_SESSION_ID and ETIMEDOUT.
const REJECTED = fixture('project-deploy-validate.failed.txt').replaceAll('<deploy-id>', JOB);
const PASSED = ` Status: Succeeded\n Deploy ID: ${JOB}\n Target Org: <username>\n`;

// What a check-only run gets: sf's JSON, passed or rejected, of this job.
const PASSED_JSON = fixture('project-deploy-start-dry-run-succeeded.json').replace(/"id": "0Af\w+"/, `"id": "${JOB}"`);
const REJECTED_JSON = JSON.stringify({
  status: 1,
  result: {
    id: JOB, status: 'Failed', success: false, runTestsEnabled: true, files: [],
    details: {
      componentFailures: [{ componentType: 'ApexClass', fullName: 'Foo', problem: 'Variable does not exist: bar', problemType: 'Error', lineNumber: 3, columnNumber: 14 }],
      runTestResult: { failures: [{ name: 'FooTest', methodName: 'testBar', message: 'System.CalloutException: INVALID_SESSION_ID ETIMEDOUT', stackTrace: 'Class.FooTest.testBar: line 12, column 1' }] },
    },
  },
  warnings: [],
});
// `validate --json` throws when Salesforce rejects the job: its JSON is an error with the job id in `data`.
const FAILED_VALIDATE_JSON = JSON.stringify({ name: 'FailedValidationError', message: `Failed to validate the deployment (${JOB}). Due To:\nFooTest.testBar - INVALID_SESSION_ID`, status: 1, data: { deployId: JOB } });

/** A running sf: its output arrives in chunks, then it exits (with `error`, if given). */
function child(text, { error, stderr = '' } = {}) {
  const out = new EventEmitter();
  const err = new EventEmitter();
  const done = new Promise((resolve, reject) => {
    setImmediate(() => {
      for (let i = 0; i < text.length; i += 1000) out.emit('data', Buffer.from(text.slice(i, i + 1000)));
      if (stderr) err.emit('data', Buffer.from(stderr));
      const res = { stdout: text, stderr, all: `${text}${stderr}`, exitCode: error ? 1 : 0 };
      if (error) reject(Object.assign(error, res));
      else resolve(res);
    });
  });
  return Object.assign(done, { stdout: out, stderr: err });
}

/** execa's error: the one-line `shortMessage`, and a `message` that also holds the captured output. */
function sfError(output = '', exitCode = 1) {
  const shortMessage = `Command failed with exit code ${exitCode}: sf project deploy`;
  return Object.assign(new Error(`${shortMessage}\n\n${output}`), { name: 'ExecaError', shortMessage, exitCode });
}

/** sf as the smart deploy calls it. `run`: what the watched deploy prints and how it ends; `check`: the JSON of a check-only run. */
function sf({
  report = REPORT,
  start = async () => ({ stdout: ASYNC, exitCode: 0 }),
  run = () => child(PASSED),
  check = async () => ({ stdout: PASSED_JSON, stderr: '', exitCode: 0 }),
} = {}) {
  execa.mockImplementation((cmd, args) => {
    if (args[2] === 'report') return Promise.resolve({ stdout: report, exitCode: 0 });
    if (args.includes('--async')) return start(args);
    return args.includes('--json') ? check(args) : run(args);
  });
}

const PREP = { addCount: 2, delCount: 0, removed: [], unknown: [], tests: [], testLevel: 'NoTestRun', manifestPath: '/tmp/m/package.xml' };

function program(register) {
  const p = new Command();
  p.exitOverride();
  register(p);
  return p;
}

function sfCalls() {
  return execa.mock.calls.map((c) => c[1].slice(0, 3).join(' '));
}

beforeEach(() => {
  vi.resetAllMocks();
  process.exitCode = undefined;
  prepareSmartDeploy.mockResolvedValue(PREP);
  postHostComment.mockResolvedValue({ ok: true, action: 'created' });
  notificationsConfigured.mockReturnValue(true);
  dispatch.mockResolvedValue([{ ok: true, channel: 'slack' }]);
  readSummarySnapshot.mockResolvedValue(null);
  sf();
});

function reportCall() {
  return execa.mock.calls.find((c) => c[1][2] === 'report')?.[1];
}
function deployCall() {
  return execa.mock.calls.find((c) => ['start', 'validate'].includes(c[1][2]))?.[1];
}
function resumeCall() {
  return execa.mock.calls.find((c) => c[1][2] === 'resume');
}
/** A check-only run that sf ends with an error, `stdout` being its JSON. */
const checkFails = (stdout, { stderr = '', exitCode = 1 } = {}) => async () => {
  throw Object.assign(sfError(`${stderr}\n${stdout}`, exitCode), { stdout, stderr });
};
const printed = (level) => print[level].mock.calls.map((c) => c[0]).join('\n');

describe('G03: deploy advisories in smart deploy and preflight', () => {
  it('G03: smart validate carries advisories into the PR comment and the notification', async () => {
    loadConfig.mockResolvedValue({ _projectRoot: '/project', defaultOrg: 'dev', features: {} });
    await program(registerDeployCommand).parseAsync([
      'node', 'sfdt', 'deploy', '--smart', '--skip-preflight', '--prod', '--dry-run', '--pr-comment', '--notify',
    ]);
    expect(sfCalls()).toContain('project deploy report');
    const body = postHostComment.mock.calls[0][0];
    expect(body).toContain('**Salesforce advisories:**');
    expect(body).toContain('`ApexApiVersionRetirement`');
    const ctx = dispatch.mock.calls[0][1];
    expect(ctx.message).toContain('Salesforce advisories: ApexApiVersionRetirement');
    // Not in failOn: reported, not gated.
    expect(process.exitCode).toBeUndefined();
  });

  it('G03: smart deploy fails when an advisory type is in deployment.advisories.failOn', async () => {
    loadConfig.mockResolvedValue({
      _projectRoot: '/project',
      defaultOrg: 'dev',
      features: {},
      deployment: { advisories: { failOn: ['ApexApiVersionRetirement'] } },
    });
    await program(registerDeployCommand).parseAsync(['node', 'sfdt', 'deploy', '--smart', '--skip-preflight', '--prod', '--dry-run']);
    expect(print.error).toHaveBeenCalledWith(expect.stringContaining('ApexApiVersionRetirement'));
    expect(process.exitCode).toBe(1);
  });

  it('G03: smart deploy does not read the report when nothing uses advisories', async () => {
    loadConfig.mockResolvedValue({ _projectRoot: '/project', defaultOrg: 'dev', features: {} });
    await program(registerDeployCommand).parseAsync(['node', 'sfdt', 'deploy', '--smart', '--skip-preflight', '--prod', '--dry-run']);
    expect(sfCalls()).not.toContain('project deploy report');
    expect(process.exitCode).toBeUndefined();
  });

  it('G03: preflight fails on a chosen advisory type from a saved deploy or validate result', async () => {
    loadConfig.mockResolvedValue({
      _projectRoot: '/project',
      defaultOrg: 'dev',
      features: {},
      deployment: { advisories: { failOn: ['ApexApiVersionRetirement'] } },
    });
    runScript.mockResolvedValue({ exitCode: 0 });
    const file = new URL('../fixtures/sf-2.161.16/project-deploy-report.notifications.json', import.meta.url).pathname;
    await program(registerPreflightCommand).parseAsync(['node', 'sfdt', 'preflight', '--deploy-result', file]);
    expect(execa).not.toHaveBeenCalled();
    expect(print.error).toHaveBeenCalledWith(expect.stringContaining('ApexApiVersionRetirement'));
    expect(process.exitCode).toBe(1);
  });

  it('G03: preflight with failOn set and no file reads the job the last sfdt deploy saved for the default org', async () => {
    loadConfig.mockResolvedValue({
      _projectRoot: '/project',
      defaultOrg: 'dev',
      features: {},
      deployment: { advisories: { failOn: ['*'] } },
    });
    readSummarySnapshot.mockResolvedValue({ validation: true, ok: true, org: 'dev', jobId: JOB });
    runScript.mockResolvedValue({ exitCode: 0 });
    await program(registerPreflightCommand).parseAsync(['node', 'sfdt', 'preflight']);
    expect(reportCall()).toEqual(['project', 'deploy', 'report', '--job-id', JOB, '--target-org', 'dev', '--json']);
    expect(process.exitCode).toBe(1);
  });

  it('G03: preflight with failOn set and no saved job of its own fails without asking sf for the most recent job', async () => {
    loadConfig.mockResolvedValue({
      _projectRoot: '/project',
      defaultOrg: 'dev',
      features: {},
      deployment: { advisories: { failOn: ['*'] } },
    });
    runScript.mockResolvedValue({ exitCode: 0 });
    for (const snapshot of [null, { validation: true, ok: true, org: 'dev' }, { validation: true, ok: true, org: 'uat', jobId: JOB }]) {
      vi.clearAllMocks();
      process.exitCode = undefined;
      readSummarySnapshot.mockResolvedValue(snapshot);
      await program(registerPreflightCommand).parseAsync(['node', 'sfdt', 'preflight']);
      expect(execa, JSON.stringify(snapshot)).not.toHaveBeenCalled();
      expect(print.error).toHaveBeenCalledWith(expect.stringMatching(/sfdt deploy --smart --dry-run.*--deploy-result/));
      expect(print.success).not.toHaveBeenCalled();
      expect(process.exitCode).toBe(1);
    }
  });

  it('G03: preflight without failOn neither reads advisories nor changes its result', async () => {
    loadConfig.mockResolvedValue({ _projectRoot: '/project', defaultOrg: 'dev', features: {} });
    runScript.mockResolvedValue({ exitCode: 0 });
    await program(registerPreflightCommand).parseAsync(['node', 'sfdt', 'preflight']);
    expect(execa).not.toHaveBeenCalled();
    expect(print.success).toHaveBeenCalled();
    expect(process.exitCode).toBeUndefined();
  });

  const GATED = {
    _projectRoot: '/project',
    defaultOrg: 'dev',
    features: {},
    deployment: { advisories: { failOn: ['ApexApiVersionRetirement'] } },
  };

  it('G03: smart deploy fails a configured gate when the deploy report cannot be read', async () => {
    loadConfig.mockResolvedValue(GATED);
    sf({ report: 'not json at all' });
    await program(registerDeployCommand).parseAsync(['node', 'sfdt', 'deploy', '--smart', '--skip-preflight', '--prod', '--dry-run']);
    expect(print.error).toHaveBeenCalledWith(expect.stringMatching(/could not read a deploy or validate result/));
    expect(process.exitCode).toBe(1);
  });

  it('G03: smart deploy without failOn warns, and says so in the PR comment, when the report cannot be read', async () => {
    loadConfig.mockResolvedValue({ _projectRoot: '/project', defaultOrg: 'dev', features: {} });
    sf({ report: '{"status":1,"name":"NoOrgFound","message":"x"}' });
    await program(registerDeployCommand).parseAsync([
      'node', 'sfdt', 'deploy', '--smart', '--skip-preflight', '--prod', '--dry-run', '--pr-comment',
    ]);
    expect(print.warning).toHaveBeenCalledWith(expect.stringMatching(/Could not read Salesforce advisories/));
    expect(postHostComment.mock.calls[0][0]).toMatch(/advisories:\*\* could not be read/);
    expect(process.exitCode).toBeUndefined();
  });

  it('G03: preflight --deploy-result with text that is not JSON fails, never "passed"', async () => {
    loadConfig.mockResolvedValue(GATED);
    runScript.mockResolvedValue({ exitCode: 0 });
    const dir = fs.mkdtempSync(`${(await import('node:os')).tmpdir()}/sfdt-g03-`);
    const bad = `${dir}/bad.json`;
    const empty = `${dir}/empty.json`;
    fs.writeFileSync(bad, 'this is not json {');
    fs.writeFileSync(empty, '{}');
    try {
      for (const file of [bad, empty, `${dir}/missing.json`]) {
        vi.clearAllMocks();
        process.exitCode = undefined;
        await program(registerPreflightCommand).parseAsync(['node', 'sfdt', 'preflight', '--deploy-result', file]);
        expect(print.error, file).toHaveBeenCalledWith(expect.stringMatching(/could not read a deploy or validate result/));
        expect(print.success, file).not.toHaveBeenCalled();
        expect(process.exitCode, file).toBe(1);
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('G03: preflight with failOn set and no readable deploy report fails', async () => {
    loadConfig.mockResolvedValue(GATED);
    readSummarySnapshot.mockResolvedValue({ validation: true, ok: true, org: 'dev', jobId: JOB });
    runScript.mockResolvedValue({ exitCode: 0 });
    execa.mockResolvedValue({ stdout: '{"status":1,"name":"NoOrgFound","message":"x"}', exitCode: 1 });
    await program(registerPreflightCommand).parseAsync(['node', 'sfdt', 'preflight']);
    expect(print.error).toHaveBeenCalledWith(expect.stringContaining('NoOrgFound'));
    expect(print.success).not.toHaveBeenCalled();
    expect(process.exitCode).toBe(1);
  });

  it('G03: preflight --deploy-result with failOn empty warns that nothing is gated and still passes', async () => {
    loadConfig.mockResolvedValue({ _projectRoot: '/project', defaultOrg: 'dev', features: {} });
    runScript.mockResolvedValue({ exitCode: 0 });
    await program(registerPreflightCommand).parseAsync(['node', 'sfdt', 'preflight', '--deploy-result', 'x.json']);
    expect(print.warning).toHaveBeenCalledWith(expect.stringMatching(/failOn is empty/));
    expect(print.success).toHaveBeenCalled();
    expect(process.exitCode).toBeUndefined();
  });
});

describe('G03: the smart deploy reads the advisories of the job it started', () => {
  const GATED = {
    _projectRoot: '/project',
    defaultOrg: 'dev',
    features: {},
    deployment: { advisories: { failOn: ['ApexApiVersionRetirement'] } },
  };

  const PLAIN = { _projectRoot: '/project', defaultOrg: 'dev', features: {} };
  const REAL = ['node', 'sfdt', 'deploy', '--smart', '--skip-preflight', '--prod'];
  const CHECK = [...REAL, '--dry-run'];
  const deploy = (argv) => program(registerDeployCommand).parseAsync(argv);

  it('G03: a real deploy starts with --async --json, prints the job id, and is watched by resume with the terminal attached', async () => {
    loadConfig.mockResolvedValue(GATED);
    await deploy(REAL);
    expect(deployCall()).toEqual(expect.arrayContaining(['start', '--async', '--json']));
    for (const argv of [deployCall(), resumeCall()[1], reportCall()]) expect(sfArgvProblem(argv)).toBeNull();
    expect(resumeCall()).toEqual(['sf', ['project', 'deploy', 'resume', '--job-id', JOB], { stdio: 'inherit' }]);
    expect(printed('info')).toContain(`Deploy ID: ${JOB}`);
    expect(reportCall()).toEqual(['project', 'deploy', 'report', '--job-id', JOB, '--target-org', 'dev', '--json']);
    expect(execa.mock.calls.some((c) => c[1].includes('--use-most-recent'))).toBe(false);
    expect(saveSummarySnapshot.mock.calls[0][2]).toMatchObject({ org: 'dev', jobId: JOB, jobOrg: 'dev' });
    expect(process.exitCode).toBe(1);
  });

  // resume runs the job with dry-run off, so source tracking would record a
  // passing validation as deployed (plugin-deploy-retrieve 4.4.7, resume.js).
  it('G03: a check-only run is never resumed: sf runs with --json as without the options, and the id is read from that', async () => {
    for (const prep of [PREP, { ...PREP, testLevel: 'RunLocalTests' }]) {
      vi.clearAllMocks();
      prepareSmartDeploy.mockResolvedValue(prep);
      loadConfig.mockResolvedValue(GATED);
      await deploy(CHECK);
      expect(resumeCall(), prep.testLevel).toBeUndefined();
      expect(deployCall(), prep.testLevel).toContain('--json');
      expect(deployCall(), prep.testLevel).not.toContain('--async');
      const opts = execa.mock.calls.find((c) => ['start', 'validate'].includes(c[1][2]))[2];
      expect(opts, prep.testLevel).toEqual({});
      expect(reportCall(), prep.testLevel).toEqual(['project', 'deploy', 'report', '--job-id', JOB, '--target-org', 'dev', '--json']);
      expect(saveSummarySnapshot.mock.calls[0][2], prep.testLevel).toMatchObject({ jobId: JOB, jobOrg: 'dev' });
    }
  });

  it('G03: a validation with no job id in its output fails a configured gate, and no other job is read', async () => {
    loadConfig.mockResolvedValue(GATED);
    sf({ check: async () => ({ stdout: '{"status":0,"result":{"status":"Succeeded","success":true}}', exitCode: 0 }) });
    await deploy([...CHECK, '--pr-comment']);
    expect(reportCall()).toBeUndefined();
    expect(print.error).toHaveBeenCalledWith(expect.stringMatching(/could not read a deploy or validate result \(no deploy job id/));
    expect(saveSummarySnapshot.mock.calls[0][2]).toMatchObject({ ok: false, salesforceOk: true, jobId: null, advisoryGate: { unread: true } });
    expect(postHostComment.mock.calls[0][0]).toMatch(/advisories:\*\* could not be read/);
    expect(process.exitCode).toBe(1);
  });

  it('G03: a real deploy whose start prints no job id is a failure, since its outcome is unknown', async () => {
    loadConfig.mockResolvedValue(PLAIN);
    sf({ start: async () => ({ stdout: 'not json', exitCode: 0 }) });
    await deploy([...REAL, '--pr-comment']);
    expect(resumeCall()).toBeUndefined();
    expect(reportCall()).toBeUndefined();
    expect(printed('error')).toMatch(/no deploy job id.*Deployment Status/);
    expect(saveSummarySnapshot.mock.calls[0][2]).toMatchObject({ ok: false, salesforceOk: false, jobId: null });
    expect(process.exitCode).toBe(1);
  });

  it('G03: a start that Salesforce or sf refuses shows the error and the conflicts, and starts nothing else', async () => {
    loadConfig.mockResolvedValue(PLAIN);
    sf({ start: async () => { throw Object.assign(sfError(), { stdout: fixture('project-deploy-start.async-conflict.json') }); } });
    await deploy([...REAL, '--pr-comment']);
    expect(resumeCall()).toBeUndefined();
    expect(printed('error')).toContain('SourceConflictError: 1 conflicts detected');
    expect(printed('error')).toContain('Conflict  ApexClass  Foo  force-app/main/default/classes/Foo.cls');
    expect(printed('error')).toMatch(/--ignore-conflicts/);
    expect(process.exitCode).toBe(1);
  });

  it('G03: a rejected run exits 1 whatever its failure text says, with and without the options', async () => {
    const cases = [
      [PLAIN, []], [PLAIN, ['--pr-comment']], [PLAIN, ['--notify']], [GATED, []],
      [PLAIN, ['--ai-fix']], [PLAIN, ['--ai-fix', '--pr-comment']], [GATED, ['--ai-fix']],
    ];
    runFixLoop.mockResolvedValue({ ran: false, turns: [] });
    for (const [config, flags] of cases) {
      for (const argv of [REAL, CHECK]) {
        const name = [...argv.slice(3), ...flags, config === GATED ? 'failOn' : ''].join(' ');
        process.exitCode = undefined;
        loadConfig.mockResolvedValue(config);
        const stderr = 'FooTest.testBar - System.CalloutException: INVALID_SESSION_ID ETIMEDOUT';
        for (const json of [REJECTED_JSON, FAILED_VALIDATE_JSON]) {
          process.exitCode = undefined;
          sf({ run: () => child(REJECTED, { stderr, error: sfError(`${stderr}\n${REJECTED}`) }), check: checkFails(json, { stderr }) });
          await deploy([...argv, ...flags]);
          expect(process.exitCode, name).toBe(1);
        }
      }
    }
  });

  it('G03: with --ai-fix a run that could not sign in and started no job still exits 3', async () => {
    runFixLoop.mockResolvedValue({ ran: false, turns: [] });
    const text = 'Error (NamedOrgNotFoundError): No authorization information found for dev.';
    for (const flags of [['--ai-fix'], ['--ai-fix', '--pr-comment']]) {
      for (const argv of [REAL, CHECK]) {
        process.exitCode = undefined;
        loadConfig.mockResolvedValue(PLAIN);
        sf({
          start: async () => { throw Object.assign(sfError(), { stdout: '{"status":1,"name":"NamedOrgNotFoundError","message":"No authorization information found for dev."}' }); },
          run: () => child('', { stderr: text, error: sfError(text) }),
          check: checkFails('{"status":1,"name":"NamedOrgNotFoundError","message":"No authorization information found for dev."}'),
        });
        await deploy([...argv, ...flags]);
        expect(process.exitCode, [...argv.slice(6), ...flags].join(' ')).toBe(3);
      }
    }
  });

  it('G03: --ai-fix hands the AI the failures first, also after more progress output than the prompt holds', async () => {
    const progress = 'Deploying Metadata: 1/900 components\n'.repeat(1000);
    isAiAvailable.mockResolvedValue(true);
    runFixLoop.mockResolvedValue({ ran: false, turns: [] });
    for (const flags of [['--ai-fix'], ['--ai-fix', '--pr-comment']]) {
      for (const argv of [REAL, CHECK]) {
        const name = [...argv.slice(6), ...flags].join(' ');
        runFixLoop.mockClear();
        runAiPrompt.mockClear();
        loadConfig.mockResolvedValue({ ...PLAIN, features: { ai: true } });
        const stderr = 'Error (FailedValidationError): Failed to validate';
        sf({ run: () => child(progress + REJECTED, { stderr, error: sfError() }), check: checkFails(REJECTED_JSON, { stderr }) });
        await deploy([...argv, ...flags]);
        const prompt = runAiPrompt.mock.calls[0][0].split('DEPLOYMENT OUTPUT:\n')[1];
        for (const text of [prompt, runFixLoop.mock.calls[0][0].failureOutput]) {
          expect(text, name).toMatch(/^Component [Ff]ailures \[1\]/);
          expect(text.slice(0, 12000), name).toContain('Variable does not exist: bar');
          expect(text.slice(0, 12000), name).toContain('Class.FooTest.testBar: line 12, column 1');
          expect(text.slice(0, 12000), name).toContain('FailedValidationError');
        }
      }
    }
  });

  it("G03: when sf printed no JSON, --ai-fix hands the AI sf's stderr alone, else its stdout, else the error message", async () => {
    const cases = [
      ['not json at all', 'Segmentation fault', 'Segmentation fault'],
      ['not json at all', '', 'not json at all'],
      ['', 'Segmentation fault', 'Segmentation fault'],
      ['', '', 'Command failed with exit code 139: sf project deploy'],
    ];
    runFixLoop.mockResolvedValue({ ran: false, turns: [] });
    for (const flags of [[], ['--pr-comment']]) {
      for (const argv of [CHECK, [...CHECK, '--json'], [...REAL, '--json']]) {
        for (const [stdout, stderr, expected] of cases) {
          runFixLoop.mockClear();
          loadConfig.mockResolvedValue(PLAIN);
          const error = Object.assign(new Error('Command failed with exit code 139: sf project deploy'), { exitCode: 139, stdout, stderr });
          sf({ check: async () => { throw error; } });
          await deploy([...argv, ...flags, '--ai-fix', '--agent']);
          const name = JSON.stringify([...argv.slice(3), ...flags, stdout, stderr]);
          expect(runFixLoop.mock.calls.map(([params]) => params.failureOutput), name).toEqual([expected]);
        }
      }
    }
  });

  it('G03: a run that sf stopped waiting for shows its job id and how to follow it, and fails a configured gate', async () => {
    const report = JSON.stringify({ status: 0, result: { id: JOB, done: false, status: 'InProgress', success: false } });
    for (const [argv, follow] of [[REAL, 'resume'], [CHECK, 'report']]) {
      vi.clearAllMocks();
      process.exitCode = undefined;
      loadConfig.mockResolvedValue(GATED);
      sf({ report, run: () => child(` Status: Client Timeout\n Deploy ID: ${JOB}\n`, { error: sfError() }), check: checkFails(FAILED_VALIDATE_JSON) });
      await deploy(argv);
      expect(printed('warning')).toContain(`Job ${JOB} has not finished in the org. Follow it with: sf project deploy ${follow} --job-id ${JOB}`);
      expect(printed('error')).toMatch(/the deploy has not finished \(status InProgress\)/);
      expect(saveSummarySnapshot.mock.calls[0][2]).toMatchObject({ ok: false, salesforceOk: false, jobId: JOB });
      expect(process.exitCode).toBe(1);
    }
  });

  it('G03: a validation Salesforce rejected is reported by the job id in its JSON', async () => {
    loadConfig.mockResolvedValue(GATED);
    sf({ check: checkFails(FAILED_VALIDATE_JSON) });
    await deploy(CHECK);
    expect(reportCall()).toEqual(['project', 'deploy', 'report', '--job-id', JOB, '--target-org', 'dev', '--json']);
    expect(saveSummarySnapshot.mock.calls[0][2]).toMatchObject({ ok: false, salesforceOk: false, jobId: JOB });
    expect(process.exitCode).toBe(1);
  });

  it('G03: a smart deploy that reads no advisories keeps the job already on record, so the next gated preflight for that org can read it', async () => {
    const earlier = { validation: true, ok: true, org: 'dev', jobId: JOB };
    loadConfig.mockResolvedValue(PLAIN);
    readSummarySnapshot.mockResolvedValue(earlier);
    await deploy([...REAL, '--org', 'uat']);
    const saved = saveSummarySnapshot.mock.calls[0][2];
    expect(saved).toMatchObject({ org: 'uat', jobId: JOB, jobOrg: 'dev' });

    readSummarySnapshot.mockResolvedValue(saved);
    loadConfig.mockResolvedValue(GATED);
    runScript.mockResolvedValue({ exitCode: 0 });
    await program(registerPreflightCommand).parseAsync(['node', 'sfdt', 'preflight']);
    expect(reportCall()).toEqual(['project', 'deploy', 'report', '--job-id', JOB, '--target-org', 'dev', '--json']);
    // It is dev's job, not one for the org of the later run.
    vi.clearAllMocks();
    loadConfig.mockResolvedValue({ ...GATED, defaultOrg: 'uat' });
    await program(registerPreflightCommand).parseAsync(['node', 'sfdt', 'preflight']);
    expect(execa).not.toHaveBeenCalled();
    expect(printed('error')).toMatch(/was for "dev", not "uat"/);
  });

  it('G03: a smart deploy that reads advisories but gets no job id does not keep an older job', async () => {
    loadConfig.mockResolvedValue(GATED);
    readSummarySnapshot.mockResolvedValue({ org: 'dev', jobId: JOB });
    sf({ check: async () => ({ stdout: '{"status":0,"result":{"status":"Succeeded","success":true}}', exitCode: 0 }) });
    await deploy(CHECK);
    expect(saveSummarySnapshot.mock.calls[0][2]).toMatchObject({ jobId: null, jobOrg: null });
  });

  it('G03: a smart deploy that reads no advisories runs sf once, as asked, and saves no job id', async () => {
    loadConfig.mockResolvedValue(PLAIN);
    for (const [argv, opts] of [[REAL, { stdio: 'inherit' }], [CHECK, {}]]) {
      vi.clearAllMocks();
      await deploy(argv);
      const runs = execa.mock.calls.filter((c) => c[1][0] === 'project');
      expect(runs).toHaveLength(1);
      expect(runs[0][1].includes('--json')).toBe(argv === CHECK);
      expect(runs[0][2]).toEqual(opts);
      expect(saveSummarySnapshot.mock.calls[0][2]).toMatchObject({ jobId: null });
    }
  });

  it('G03: with --json the envelope agrees with the gate: a blocking advisory is a failed outcome that offers no quick deploy', async () => {
    prepareSmartDeploy.mockResolvedValue({ ...PREP, testLevel: 'RunLocalTests' });
    for (const argv of [REAL, CHECK]) {
      vi.clearAllMocks();
      process.exitCode = undefined;
      loadConfig.mockResolvedValue(GATED);
      await deploy([...argv, '--json']);
      expect(resumeCall()).toBeUndefined();
      expect(emitJson).not.toHaveBeenCalled();
      const [err, { data, exitCode }] = emitJsonError.mock.calls[0];
      expect(exitCode).toBe(1);
      expect(err.message).toMatch(/blocked by deployment\.advisories\.failOn: ApexApiVersionRetirement/);
      expect(data).toMatchObject({
        ok: false, salesforceOk: true, jobId: JOB, failure: err.message,
        advisoryGate: { failed: true, unread: false, blocking: ['ApexApiVersionRetirement'] },
        advisories: [{ code: 'ApexApiVersionRetirement' }],
        quickDeploy: { eligible: false },
      });
    }
  });
});

describe('G03: a failed advisory gate is reported as a failed outcome', () => {
  const GATED = {
    _projectRoot: '/project',
    defaultOrg: 'dev',
    features: {},
    deployment: { advisories: { failOn: ['ApexApiVersionRetirement'] } },
  };
  const SMART = ['node', 'sfdt', 'deploy', '--smart', '--skip-preflight', '--prod', '--pr-comment', '--notify'];

  function outcome() {
    return {
      event: dispatch.mock.calls[0]?.[0],
      message: dispatch.mock.calls[0]?.[1]?.message,
      summary: saveSummarySnapshot.mock.calls[0]?.[2],
      comment: postHostComment.mock.calls[0]?.[0],
    };
  }

  it('G03: a validation Salesforce completed, with a blocking advisory, reports deploy-failure and ok:false', async () => {
    loadConfig.mockResolvedValue(GATED);
    await program(registerDeployCommand).parseAsync([...SMART, '--dry-run']);
    const { event, message, summary, comment } = outcome();
    expect(process.exitCode).toBe(1);
    expect(event).toBe('deploy-failure');
    expect(message).toMatch(/Salesforce completed the validation/);
    expect(message).toMatch(/advisory gate \(deployment\.advisories\.failOn\) failed: blocking advisories ApexApiVersionRetirement/);
    expect(summary).toMatchObject({
      validation: true,
      ok: false,
      salesforceOk: true,
      advisoryGate: { failed: true, unread: false, blocking: ['ApexApiVersionRetirement'] },
    });
    expect(comment).not.toMatch(/passed/);
    expect(comment).toMatch(/^### SFDT Smart Validation: completed, advisory gate failed/m);
    expect(comment).toContain('`ApexApiVersionRetirement`');
  });

  it('G03: a real deploy Salesforce completed, with a blocking advisory, reports deploy-failure and says the metadata is in the org', async () => {
    loadConfig.mockResolvedValue(GATED);
    await program(registerDeployCommand).parseAsync(SMART);
    const { event, message, summary, comment } = outcome();
    expect(process.exitCode).toBe(1);
    expect(event).toBe('deploy-failure');
    expect(message).toMatch(/Salesforce completed the deploy and the metadata is in the org/);
    expect(message).toMatch(/blocking advisories ApexApiVersionRetirement/);
    expect(summary).toMatchObject({ validation: false, ok: false, salesforceOk: true, advisoryGate: { failed: true, blocking: ['ApexApiVersionRetirement'] } });
    expect(comment).not.toMatch(/passed/);
    expect(comment).toMatch(/^### SFDT Smart Deploy: completed, advisory gate failed/m);
    expect(comment).toMatch(/the deploy completed; the metadata is in the org/);
  });

  it('G03: a gate that fails because the report could not be read reports deploy-failure and says so', async () => {
    loadConfig.mockResolvedValue(GATED);
    sf({ report: 'not json at all' });
    await program(registerDeployCommand).parseAsync(SMART);
    const { event, message, summary, comment } = outcome();
    expect(process.exitCode).toBe(1);
    expect(event).toBe('deploy-failure');
    expect(message).toMatch(/Salesforce completed the deploy and the metadata is in the org/);
    expect(message).toMatch(/advisory gate \(deployment\.advisories\.failOn\) failed: the deploy report could not be read/);
    expect(summary).toMatchObject({ ok: false, salesforceOk: true, advisoryGate: { failed: true, unread: true, blocking: [] } });
    expect(comment).not.toMatch(/passed/);
    expect(comment).toMatch(/could not be read/);
  });

  it('G03: a gate that is configured and passes, or not configured, keeps deploy-success and ok:true', async () => {
    for (const config of [
      { ...GATED, deployment: { advisories: { failOn: ['SomeOtherCode'] } } },
      { _projectRoot: '/project', defaultOrg: 'dev', features: {} },
    ]) {
      vi.clearAllMocks();
      process.exitCode = undefined;
      loadConfig.mockResolvedValue(config);
      await program(registerDeployCommand).parseAsync(SMART);
      const { event, summary, comment } = outcome();
      expect(process.exitCode).toBeUndefined();
      expect(event).toBe('deploy-success');
      expect(summary).toMatchObject({ ok: true, salesforceOk: true, advisoryGate: null });
      expect(comment).toMatch(/^### SFDT Smart Deploy: passed/m);
    }
  });
});

// sf keeps the path of --post-destructive-changes in its deploy cache. `report`
// and `resume` read that file again unless the cached status is Succeeded, which
// `validate` never writes and `start --async` cannot (plugin-deploy-retrieve
// 4.4.7: validate.js, report.js, resume.js, utils/deploy.js buildComponentSet).
// sfdt removes the file with its temp folder when the run ends.
describe('G03: a delta that deletes a component', () => {
  const config = (failOn) => ({ _projectRoot: '/project', defaultOrg: 'dev', features: {}, deployment: { advisories: { failOn } } });
  const REAL = ['node', 'sfdt', 'deploy', '--smart', '--skip-preflight', '--prod'];
  const CHECK = [...REAL, '--dry-run'];
  let destructivePath;

  /** One smart deploy of a delta with a deletion; returns the summary it saved, as it is on disk. */
  async function smartDeploy(argv, { failOn, report = REPORT, ...answers } = {}) {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sfdt-g03-del-'));
    destructivePath = path.join(tmpDir, 'destructiveChanges.xml');
    fs.writeFileSync(destructivePath, '<Package/>');
    prepareSmartDeploy.mockResolvedValue({
      ...PREP, addCount: 1, delCount: 1, testLevel: 'RunLocalTests', tmpDir, manifestPath: path.join(tmpDir, 'package.xml'), destructivePath,
    });
    execa.mockClear();
    sf({ report, ...answers });
    const answer = execa.getMockImplementation();
    execa.mockImplementation((cmd, args) => (args[2] === 'report' && !fs.existsSync(destructivePath)
      ? Promise.resolve({ stdout: JSON.stringify({ status: 1, name: 'Error', message: `ENOENT: no such file or directory, open '${destructivePath}'` }), exitCode: 1 })
      : answer(cmd, args)));
    loadConfig.mockResolvedValue(config(failOn));
    await program(registerDeployCommand).parseAsync(argv);
    expect(deployCall()).toEqual(expect.arrayContaining(['--post-destructive-changes', destructivePath]));
    expect(fs.existsSync(destructivePath)).toBe(false);
    return JSON.parse(JSON.stringify(saveSummarySnapshot.mock.calls.at(-1)[2]));
  }

  async function preflight(snapshot, failOn, extra = {}) {
    for (const f of [execa, ...Object.values(print)]) f.mockClear();
    process.exitCode = undefined;
    readSummarySnapshot.mockResolvedValue(snapshot);
    runScript.mockResolvedValue({ exitCode: 0 });
    loadConfig.mockResolvedValue({ ...config(failOn), ...extra });
    await program(registerPreflightCommand).parseAsync(['node', 'sfdt', 'preflight']);
    return process.exitCode ?? 0;
  }

  for (const [name, argv] of [['validation', CHECK], ['real smart deploy', REAL]]) {
    it(`G03: after a ${name} with a deletion, the gated preflight gates on the advisories the run saved, without sf project deploy report`, async () => {
      const saved = await smartDeploy(argv, { failOn: ['SomeOtherCode'] });
      expect(saved).toMatchObject({ ok: true, jobId: JOB, jobOrg: 'dev' });

      // Not one of the gated codes: passes.
      expect(await preflight(saved, ['SomeOtherCode']), printed('error')).toBe(0);
      expect(print.success).toHaveBeenCalled();
      expect(execa).not.toHaveBeenCalled();

      // One of the gated codes: fails on it.
      for (const failOn of [['ApexApiVersionRetirement'], ['*']]) {
        expect(await preflight(saved, failOn)).toBe(1);
        expect(printed('error')).toMatch(/blocked by deployment\.advisories\.failOn: ApexApiVersionRetirement/);
        expect(print.success).not.toHaveBeenCalled();
        expect(execa).not.toHaveBeenCalled();
      }
    });
  }

  it('G03: a validation with a deletion and no advisories passes a gate on any code', async () => {
    const saved = await smartDeploy(CHECK, { failOn: ['*'], report: JSON.stringify({ status: 0, result: { id: JOB, done: true, success: true, status: 'Succeeded' } }) });
    expect(await preflight(saved, ['*']), printed('error')).toBe(0);
    expect(execa).not.toHaveBeenCalled();
  });

  it('G03: a smart deploy that reads no advisories keeps the saved ones with their job', async () => {
    const saved = await smartDeploy(CHECK, { failOn: ['SomeOtherCode'] });
    readSummarySnapshot.mockResolvedValue(saved);
    const later = await smartDeploy([...REAL, '--org', 'uat'], { failOn: [] });
    expect(later).toMatchObject({ org: 'uat', jobId: JOB, jobOrg: 'dev' });
    expect(await preflight(later, ['ApexApiVersionRetirement'])).toBe(1);
    expect(printed('error')).toMatch(/blocked by .*ApexApiVersionRetirement/);
    expect(await preflight(later, ['*'], { defaultOrg: 'uat' })).toBe(1);
    expect(printed('error')).toMatch(/was for "dev", not "uat"/);
    expect(execa).not.toHaveBeenCalled();
  });

  it('G03: a run whose advisories were not read, or whose job had not finished, never passes the gated preflight', async () => {
    const unfinished = JSON.stringify({ status: 0, result: { id: JOB, done: false, status: 'InProgress', success: false } });
    for (const [report, why] of [[unfinished, /has not finished/], ['not json', /not JSON/], [withId(REPORT.replaceAll(JOB, '<deploy-id>'), '0Af000000000002AAA'), /returned job 0Af000000000002AAA/]]) {
      for (const argv of [CHECK, REAL]) {
        const saved = await smartDeploy(argv, { failOn: ['*'], report });
        expect(saved).toMatchObject({ ok: false, jobId: JOB });
        expect(await preflight(saved, ['*'])).toBe(1);
        expect(printed('error')).toMatch(why);
        expect(printed('error')).toMatch(/sfdt deploy --smart --dry-run.*--deploy-result/);
        expect(execa).not.toHaveBeenCalled();
      }
    }
  });

  it('G03: when sf stops waiting, the advice is true for a delta with a deletion: no sf command that reads the removed manifest', async () => {
    const report = JSON.stringify({ status: 0, result: { id: JOB, done: false, status: 'InProgress', success: false } });
    for (const argv of [REAL, CHECK]) {
      print.warning.mockClear();
      await smartDeploy(argv, { failOn: ['*'], report, run: () => child(` Deploy ID: ${JOB}\n`, { error: sfError() }), check: checkFails(FAILED_VALIDATE_JSON) });
      expect(printed('warning')).toContain(`Job ${JOB} has not finished in the org.`);
      expect(printed('warning')).toMatch(/Setup.*Deployment Status/);
      expect(printed('warning')).not.toMatch(/Follow it with|--job-id/);
    }
  });

  it('G03: when sf stops waiting for a validation its JSON has no job id, and sfdt says where to find the job', async () => {
    // validate: the polling error; start --dry-run: its own text for it. Neither envelope has the id.
    for (const message of [
      'Metadata API request failed: The client has timed out.',
      'The command has timed out, although the deployment is still running. Use "sf project deploy resume" to resume watching the deployment.',
    ]) {
      print.warning.mockClear();
      const saved = await smartDeploy(CHECK, { failOn: ['*'], check: checkFails(JSON.stringify({ status: 1, name: 'MetadataTransferError', message })) });
      expect(printed('warning')).toMatch(/stopped waiting.*no job id.*Deployment Status/);
      expect(saved).toMatchObject({ ok: false, jobId: null });
      expect(await preflight(saved, ['*'])).toBe(1);
      expect(execa).not.toHaveBeenCalled();
    }
  });
});
