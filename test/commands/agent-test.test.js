import { describe, it, expect, vi, beforeEach } from 'vitest';
import { Command } from 'commander';
import { readFileSync } from 'fs';
import path from 'path';

vi.mock('../../src/lib/config.js', () => ({ loadConfig: vi.fn() }));
vi.mock('execa', () => ({ execa: vi.fn() }));
vi.mock('../../src/lib/github-pr.js', () => ({ postPrComment: vi.fn() }));
vi.mock('../../src/lib/notifier.js', () => ({ dispatch: vi.fn(), notificationsConfigured: vi.fn() }));
vi.mock('../../src/lib/run-history.js', () => ({ recordRun: vi.fn() }));
vi.mock('../../src/lib/output.js', () => ({
  print: { header: vi.fn(), success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() },
}));

import { loadConfig } from '../../src/lib/config.js';
import { execa } from 'execa';
import { postPrComment } from '../../src/lib/github-pr.js';
import { dispatch, notificationsConfigured } from '../../src/lib/notifier.js';
import { print } from '../../src/lib/output.js';
import { recordRun } from '../../src/lib/run-history.js';
import { registerAgentTestCommand } from '../../src/commands/agent-test.js';

// Fixtures in test/fixtures/sf-2.161.16 (Salesforce CLI 2.161.16, plugin-agent 2.4.1):
// - agent-test-run-no-org.json is CAPTURED from the installed CLI (`sf agent test run --json`
//   with an alias that is not signed in; the stack trace is removed).
// - The other agent-test-run-*.json files are TAKEN FROM THE SOURCE of the installed plugin
//   (lib/commands/agent/test/run.js) and the result types of @salesforce/agents 2.6.0
//   (lib/types.d.ts): with --wait the command returns { ...results, status: 'COMPLETED', runId },
//   sets exit code 1 only for legacy test cases whose status is ERROR (an assertion FAILURE leaves
//   it at 0), and returns { status: 'IN_PROGRESS', runId } with exit 0 when --wait runs out.
//   No org was signed in to; ids and text are placeholders.
const fixture = (name) =>
  readFileSync(new URL(`../fixtures/sf-2.161.16/${name}.json`, import.meta.url), 'utf8');

function createProgram() {
  const program = new Command();
  program.exitOverride();
  registerAgentTestCommand(program);
  return program;
}

beforeEach(() => {
  vi.resetAllMocks();
  process.exitCode = undefined;
  loadConfig.mockResolvedValue({ _projectRoot: '/project', defaultOrg: 'dev', projectName: 'Proj', features: {} });
  vi.spyOn(console, 'log').mockImplementation(() => {});
});

describe('agent-test command', () => {
  it('runs `sf agent test run` and passes when every test case passed', async () => {
    execa.mockResolvedValue({ stdout: fixture('agent-test-run-legacy-pass'), all: 'x', exitCode: 0 });

    await createProgram().parseAsync(['node', 'sfdt', 'agent-test', '--spec', 'MyTest', '--org', 'qa']);

    expect(execa).toHaveBeenCalledWith(
      'sf',
      ['agent', 'test', 'run', '--api-name', 'MyTest', '--target-org', 'qa', '--wait', '30', '--json'],
      { all: true },
    );
    expect(print.success).toHaveBeenCalled();
    expect(process.exitCode).toBeUndefined();
  });

  it('falls back to config.defaultOrg when --org is omitted', async () => {
    execa.mockResolvedValue({ all: 'ok', exitCode: 0 });
    await createProgram().parseAsync(['node', 'sfdt', 'agent-test', '--spec', 'MyTest']);
    expect(execa).toHaveBeenCalledWith('sf', expect.arrayContaining(['--target-org', 'dev']), { all: true });
  });

  it('sets a non-zero exit code when the agent test fails', async () => {
    execa.mockRejectedValue(Object.assign(new Error('eval failed'), { exitCode: 1, all: 'FAIL: 2/5' }));

    await createProgram().parseAsync(['node', 'sfdt', 'agent-test', '--spec', 'MyTest']);

    expect(print.error).toHaveBeenCalledWith(expect.stringContaining('failed'));
    expect(process.exitCode).toBe(1);
  });

  it('dispatches agent-test-success on pass with --notify', async () => {
    execa.mockResolvedValue({ stdout: fixture('agent-test-run-legacy-pass'), all: 'ok', exitCode: 0 });
    notificationsConfigured.mockReturnValue(true);
    dispatch.mockResolvedValue([{ channel: 'slack', ok: true }]);

    await createProgram().parseAsync(['node', 'sfdt', 'agent-test', '--spec', 'MyTest', '--notify']);

    expect(dispatch).toHaveBeenCalledWith('agent-test-success', expect.objectContaining({ org: 'dev' }), expect.any(Object));
  });

  it('dispatches agent-test-failure on failure with --notify', async () => {
    execa.mockRejectedValue(Object.assign(new Error('x'), { exitCode: 1 }));
    notificationsConfigured.mockReturnValue(true);
    dispatch.mockResolvedValue([{ channel: 'teams', ok: true }]);

    await createProgram().parseAsync(['node', 'sfdt', 'agent-test', '--spec', 'MyTest', '--notify']);

    expect(dispatch).toHaveBeenCalledWith('agent-test-failure', expect.any(Object), expect.any(Object));
  });

  it('skips dispatch when --notify but no channels configured', async () => {
    execa.mockResolvedValue({ all: 'ok', exitCode: 0 });
    notificationsConfigured.mockReturnValue(false);

    await createProgram().parseAsync(['node', 'sfdt', 'agent-test', '--spec', 'MyTest', '--notify']);

    expect(dispatch).not.toHaveBeenCalled();
    expect(print.info).toHaveBeenCalledWith(expect.stringContaining('no notification channels'));
  });

  it('U082: --threshold does not pass a run sf exited non-zero on, even when the pass rate clears the bar', async () => {
    // 4/5 pass = 80% >= 80, but sf exits non-zero only when a test case could not run
    // (it exits 0 when assertions fail), so the run is not a pass.
    const result = {
      result: {
        testCases: [
          { testResults: [{ result: 'PASS' }] },
          { testResults: [{ result: 'PASS' }] },
          { testResults: [{ result: 'PASS' }] },
          { testResults: [{ result: 'PASS' }] },
          { testResults: [{ result: 'FAIL' }] },
        ],
      },
    };
    execa.mockRejectedValue(Object.assign(new Error('one failed'), { exitCode: 1, stdout: JSON.stringify(result), all: 'x' }));

    await createProgram().parseAsync(['node', 'sfdt', 'agent-test', '--spec', 'MyTest', '--threshold', '80']);

    expect(print.success).not.toHaveBeenCalled();
    expect(print.error).toHaveBeenCalledWith(expect.stringContaining('80.0% (4/5)'));
    expect(print.error).toHaveBeenCalledWith(expect.stringMatching(/sf exited 1/));
    expect(process.exitCode).toBe(1);
  });

  it('--threshold fails and sets a non-zero exit when the pass rate is below the bar', async () => {
    const result = {
      result: { testCases: [{ testResults: [{ result: 'PASS' }] }, { testResults: [{ result: 'FAIL' }] }] },
    };
    execa.mockRejectedValue(Object.assign(new Error('failed'), { exitCode: 1, stdout: JSON.stringify(result), all: 'x' }));

    await createProgram().parseAsync(['node', 'sfdt', 'agent-test', '--spec', 'MyTest', '--threshold', '80']);

    expect(print.error).toHaveBeenCalledWith(expect.stringContaining('50.0% (1/2)'));
    expect(process.exitCode).toBe(1);
  });

  it('--threshold dispatches agent-test-success when the rate clears the bar', async () => {
    const result = { result: { testCases: [{ testResults: [{ result: 'PASS' }] }] } };
    execa.mockResolvedValue({ stdout: JSON.stringify(result), all: 'x', exitCode: 0 });
    notificationsConfigured.mockReturnValue(true);
    dispatch.mockResolvedValue([{ channel: 'slack', ok: true }]);

    await createProgram().parseAsync(['node', 'sfdt', 'agent-test', '--spec', 'MyTest', '--threshold', '100', '--notify']);

    expect(dispatch).toHaveBeenCalledWith('agent-test-success', expect.any(Object), expect.any(Object));
  });

  it('posts a pass/fail summary to the PR with --pr-comment', async () => {
    execa.mockResolvedValue({ stdout: fixture('agent-test-run-legacy-pass'), all: 'ok', exitCode: 0 });
    postPrComment.mockResolvedValue({ ok: true });

    await createProgram().parseAsync(['node', 'sfdt', 'agent-test', '--spec', 'MyTest', '--pr-comment']);

    expect(postPrComment).toHaveBeenCalledWith(
      expect.stringContaining('✅ passed'),
      expect.objectContaining({ cwd: '/project' }),
    );
  });

  it('warns (does not throw) when the PR comment cannot be posted', async () => {
    execa.mockRejectedValue(Object.assign(new Error('x'), { exitCode: 1, all: 'fail' }));
    postPrComment.mockResolvedValue({ ok: false, error: 'no PR' });

    await createProgram().parseAsync(['node', 'sfdt', 'agent-test', '--spec', 'MyTest', '--pr-comment']);

    expect(postPrComment).toHaveBeenCalledWith(expect.stringContaining('❌ failed'), expect.any(Object));
    expect(print.warning).toHaveBeenCalledWith(expect.stringContaining('Could not post PR comment'));
    expect(process.exitCode).toBe(1);
  });
});

describe('agent-test grading (U082, U083)', () => {
  it('U082: a zero sf exit code with a failed assertion is a failure, not a pass', async () => {
    execa.mockResolvedValue({ stdout: fixture('agent-test-run-legacy-assertion-failure'), all: 'x', exitCode: 0 });

    await createProgram().parseAsync(['node', 'sfdt', 'agent-test', '--spec', 'MyTest']);

    expect(print.success).not.toHaveBeenCalledWith('Agent tests passed.');
    expect(print.error).toHaveBeenCalledWith(expect.stringContaining('50.0% (1/2)'));
    expect(process.exitCode).toBe(1);
  });

  it('U082: an Agentforce Studio run with a failing scorer is a failure despite exit 0', async () => {
    execa.mockResolvedValue({ stdout: fixture('agent-test-run-studio-failure'), all: 'x', exitCode: 0 });

    await createProgram().parseAsync(['node', 'sfdt', 'agent-test', '--spec', 'MyTest']);

    expect(print.error).toHaveBeenCalledWith(expect.stringContaining('(1/2)'));
    expect(process.exitCode).toBe(1);
  });

  it('U082: every case passing grades as a pass (the latency metric never fails, as in sf)', async () => {
    execa.mockResolvedValue({ stdout: fixture('agent-test-run-legacy-pass'), all: 'x', exitCode: 0 });

    await createProgram().parseAsync(['node', 'sfdt', 'agent-test', '--spec', 'MyTest']);

    expect(print.success).toHaveBeenCalledWith(expect.stringContaining('100.0% (2/2)'));
    expect(process.exitCode).toBeUndefined();
  });

  it('U082: a non-zero sf exit code fails the gate even when every graded case passed', async () => {
    const stdout = fixture('agent-test-run-legacy-pass');
    execa.mockRejectedValue(Object.assign(new Error('Command failed'), { exitCode: 1, stdout, all: stdout }));

    await createProgram().parseAsync(['node', 'sfdt', 'agent-test', '--spec', 'MyTest', '--threshold', '50']);

    expect(print.success).not.toHaveBeenCalled();
    expect(print.error).toHaveBeenCalledWith(expect.stringMatching(/sf exited 1/));
    expect(process.exitCode).toBe(1);
  });

  it('U082: exit 0 with no parseable result is not a pass', async () => {
    execa.mockResolvedValue({ stdout: 'not json', all: 'not json', exitCode: 0 });

    await createProgram().parseAsync(['node', 'sfdt', 'agent-test', '--spec', 'MyTest']);

    expect(print.success).not.toHaveBeenCalled();
    expect(process.exitCode).toBe(1);
  });

  it('U082: a run sf could not start fails with the Salesforce CLI message and exit code', async () => {
    const stdout = fixture('agent-test-run-no-org');
    execa.mockRejectedValue(Object.assign(new Error('Command failed'), { exitCode: 2, stdout, all: stdout }));

    await createProgram().parseAsync(['node', 'sfdt', 'agent-test', '--spec', 'MyTest']);

    expect(print.error).toHaveBeenCalledWith(expect.stringContaining('No authorization information found for no-such-org'));
    expect(process.exitCode).toBe(2);
  });

  it('U083: a run still IN_PROGRESS when --wait ends fails, names the run id and offers resume', async () => {
    execa.mockResolvedValue({ stdout: fixture('agent-test-run-in-progress'), all: 'x', exitCode: 0 });
    notificationsConfigured.mockReturnValue(true);
    dispatch.mockResolvedValue([{ channel: 'slack', ok: true }]);

    await createProgram().parseAsync(['node', 'sfdt', 'agent-test', '--spec', 'MyTest', '--org', 'qa', '--notify']);

    expect(print.success).not.toHaveBeenCalled();
    const said = [...print.error.mock.calls, ...print.info.mock.calls].map((c) => c[0]).join('\n');
    expect(said).toContain('4KB000000000001AAA');
    expect(said).toContain('sf agent test resume --job-id 4KB000000000001AAA --target-org qa');
    expect(said).not.toMatch(/no parseable test results/);
    expect(process.exitCode).toBe(1);
    expect(dispatch).toHaveBeenCalledWith('agent-test-failure', expect.any(Object), expect.any(Object));
  });

  it('U083: with --threshold an unfinished run is reported as unfinished, not as unparseable', async () => {
    execa.mockResolvedValue({ stdout: fixture('agent-test-run-in-progress'), all: 'x', exitCode: 0 });

    await createProgram().parseAsync(['node', 'sfdt', 'agent-test', '--spec', 'MyTest', '--threshold', '80']);

    const said = [...print.error.mock.calls, ...print.info.mock.calls].map((c) => c[0]).join('\n');
    expect(said).toContain('sf agent test resume --job-id 4KB000000000001AAA');
    expect(said).not.toMatch(/no parseable test results/);
    expect(process.exitCode).toBe(1);
  });
});

describe('agent-test gate options and output', () => {
  it('U085: passes --test-runner to sf and names both definition types in its help', async () => {
    execa.mockResolvedValue({ all: 'ok', exitCode: 0 });

    await createProgram().parseAsync(['node', 'sfdt', 'agent-test', '--spec', 'Studio_Test', '--test-runner', 'agentforce-studio']);

    expect(execa).toHaveBeenCalledWith('sf', expect.arrayContaining(['--test-runner', 'agentforce-studio']), { all: true });
    const help = createProgram().commands.find((c) => c.name() === 'agent-test').helpInformation();
    expect(help).toMatch(/AiTestingDefinition/);
    expect(help).toMatch(/--test-runner/);
  });

  describe('U086: JUnit output and the result summary', () => {
    const studio = fixture('agent-test-run-studio-scorers');

    it('U086: --junit asks sf for a JUnit file and names it', async () => {
      execa.mockResolvedValue({ stdout: studio, all: studio, exitCode: 0 });

      await createProgram().parseAsync(['node', 'sfdt', 'agent-test', '--spec', 'Studio_Test', '--junit', 'out']);

      expect(execa).toHaveBeenCalledWith(
        'sf',
        expect.arrayContaining(['--result-format', 'junit', '--output-dir', 'out']),
        { all: true },
      );
      expect(print.info).toHaveBeenCalledWith(expect.stringContaining(path.join('out', 'test-result-RUN_ID_PLACEHOLDER_1.xml')));
    });

    it('U086: the PR comment carries the pass rate and the failing cases', async () => {
      execa.mockResolvedValue({ stdout: studio, all: studio, exitCode: 0 });
      postPrComment.mockResolvedValue({ ok: true });

      await createProgram().parseAsync(['node', 'sfdt', 'agent-test', '--spec', 'Studio_Test', '--threshold', '100', '--pr-comment']);

      const body = postPrComment.mock.calls[0][0];
      expect(body).toContain('❌ failed');
      expect(body).toContain('66.7% (2/3 test cases)');
      expect(body).toContain('| 2 | task_resolution |');
    });

    it('U086: the notification carries the pass rate and the failing cases', async () => {
      execa.mockResolvedValue({ stdout: studio, all: studio, exitCode: 0 });
      notificationsConfigured.mockReturnValue(true);
      dispatch.mockResolvedValue([{ channel: 'slack', ok: true }]);

      await createProgram().parseAsync(['node', 'sfdt', 'agent-test', '--spec', 'Studio_Test', '--threshold', '100', '--notify']);

      expect(dispatch).toHaveBeenCalledWith(
        'agent-test-failure',
        expect.objectContaining({ message: expect.stringContaining('Pass rate 66.7% (2/3 test cases). Failing: #2 (task_resolution).') }),
        expect.any(Object),
      );
    });
  });

  describe('G11: the CI gate options', () => {
    const studio = fixture('agent-test-run-studio-scorers');
    const inProgress = fixture('agent-test-run-in-progress');
    const allPass = studio.replace('\\"status\\":\\"Fail\\"', '\\"status\\":\\"PASS\\"');

    it('G11: resumes an unfinished run, re-runs failing cases and passes on the majority verdict', async () => {
      execa
        .mockResolvedValueOnce({ stdout: inProgress, all: inProgress, exitCode: 0 })
        .mockResolvedValueOnce({ stdout: studio, all: studio, exitCode: 0 })
        .mockResolvedValueOnce({ stdout: allPass, all: allPass, exitCode: 0 })
        .mockResolvedValueOnce({ stdout: allPass, all: allPass, exitCode: 0 });
      postPrComment.mockResolvedValue({ ok: true });

      await createProgram().parseAsync([
        'node', 'sfdt', 'agent-test', '--spec', 'Studio_Test', '--org', 'qa',
        '--resume-attempts', '1', '--reruns', '2', '--scorer-threshold', 'task_resolution=100', '--pr-comment',
      ]);

      expect(execa.mock.calls.map((c) => c[1].slice(0, 3))).toEqual([
        ['agent', 'test', 'run'], ['agent', 'test', 'resume'], ['agent', 'test', 'run'], ['agent', 'test', 'run'],
      ]);
      expect(process.exitCode).toBeUndefined();
      expect(print.success).toHaveBeenCalledWith(expect.stringContaining('100.0% (3/3)'));
      expect(postPrComment.mock.calls[0][0]).toContain('3 runs');
    });

    it('G11: fails with the resume command when the run is still going after the last resume', async () => {
      execa.mockResolvedValue({ stdout: inProgress, all: inProgress, exitCode: 0 });

      await createProgram().parseAsync(['node', 'sfdt', 'agent-test', '--spec', 'Studio_Test', '--org', 'qa', '--resume-attempts', '1']);

      expect(execa).toHaveBeenCalledTimes(2);
      expect(process.exitCode).toBe(1);
      expect(print.info).toHaveBeenCalledWith(expect.stringContaining('sf agent test resume --job-id 4KB000000000001AAA --target-org qa'));
    });

    it('G11: a legacy result whose assertions all pass, with the latency metric, passes --threshold 100', async () => {
      const legacy = fixture('agent-test-run-legacy-metrics');
      execa.mockResolvedValue({ stdout: legacy, all: legacy, exitCode: 0 });

      await createProgram().parseAsync(['node', 'sfdt', 'agent-test', '--spec', 'Legacy_Test', '--threshold', '100']);

      expect(print.success).toHaveBeenCalledWith(expect.stringContaining('100.0% (2/2)'));
      expect(process.exitCode).toBeUndefined();
    });

    it('G11: a legacy result with one assertion FAILURE fails --threshold 100', async () => {
      const env = JSON.parse(fixture('agent-test-run-legacy-metrics'));
      env.result.testCases[0].testResults.find((r) => r.name === 'output_validation').result = 'FAILURE';
      const legacy = JSON.stringify(env);
      execa.mockResolvedValue({ stdout: legacy, all: legacy, exitCode: 0 });

      await createProgram().parseAsync(['node', 'sfdt', 'agent-test', '--spec', 'Legacy_Test', '--threshold', '100']);

      expect(print.error).toHaveBeenCalledWith(expect.stringContaining('50.0% (1/2)'));
      expect(process.exitCode).toBe(1);
    });

    it('G11: "Graded on N runs" counts only the runs that cast a vote', async () => {
      // First run fails case 2, the re-run passes it, the second re-run errors with no result.
      execa
        .mockResolvedValueOnce({ stdout: studio, all: studio, exitCode: 0 })
        .mockResolvedValueOnce({ stdout: allPass, all: allPass, exitCode: 0 })
        .mockRejectedValueOnce(Object.assign(new Error('Failed to start test'), { exitCode: 4, stdout: '' }));
      postPrComment.mockResolvedValue({ ok: true });

      await createProgram().parseAsync(['node', 'sfdt', 'agent-test', '--spec', 'Studio_Test', '--reruns', '2', '--pr-comment']);

      const body = postPrComment.mock.calls[0][0];
      expect(body).toContain('Graded on 2 runs');
      expect(body).not.toContain('Graded on 3 runs');
      expect(body).toContain('1 run gave no readable result and cast no vote');
      // The run history keeps both counts: runs started and runs that voted.
      expect(recordRun).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({ type: 'agent-test', status: 'fail', summary: expect.objectContaining({ runs: 3, gradedRuns: 2, outcome: 'fail' }) }),
      );
    });

    it('G11: a case sf could not run fails the gate, and the PR comment says why', async () => {
      const env = JSON.parse(fixture('agent-test-run-legacy-metrics'));
      env.status = 1;
      env.result.testCases[1].status = 'ERROR';
      env.result.testCases[1].testResults = env.result.testCases[1].testResults.filter((r) => r.name === 'output_latency_milliseconds');
      const stdout = JSON.stringify(env);
      execa.mockRejectedValue(Object.assign(new Error('Command failed'), { exitCode: 1, stdout, all: stdout }));
      postPrComment.mockResolvedValue({ ok: true });

      await createProgram().parseAsync(['node', 'sfdt', 'agent-test', '--spec', 'Legacy_Test', '--threshold', '50', '--pr-comment']);

      expect(print.success).not.toHaveBeenCalled();
      expect(process.exitCode).toBe(1);
      const body = postPrComment.mock.calls[0][0];
      expect(body).toContain('❌ failed');
      expect(body).toContain('| 2 | case status ERROR |');
      expect(body).toContain('No pass: sf exited 1');
    });

    it('G11: rejects a malformed --scorer-threshold before running anything', async () => {
      await createProgram().parseAsync(['node', 'sfdt', 'agent-test', '--spec', 'X', '--scorer-threshold', 'task_resolution']);
      expect(execa).not.toHaveBeenCalled();
      expect(process.exitCode).toBe(1);
    });
  });
});
