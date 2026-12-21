import { describe, it, expect, vi, beforeEach } from 'vitest';
import { Command } from 'commander';
import { readFileSync } from 'fs';

vi.mock('../../src/lib/config.js', () => ({ loadConfig: vi.fn() }));
vi.mock('execa', () => ({ execa: vi.fn() }));
vi.mock('../../src/lib/github-pr.js', () => ({ postPrComment: vi.fn() }));
vi.mock('../../src/lib/notifier.js', () => ({ dispatch: vi.fn(), notificationsConfigured: vi.fn() }));
vi.mock('../../src/lib/output.js', () => ({
  print: { header: vi.fn(), success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() },
}));

import { loadConfig } from '../../src/lib/config.js';
import { execa } from 'execa';
import { postPrComment } from '../../src/lib/github-pr.js';
import { dispatch, notificationsConfigured } from '../../src/lib/notifier.js';
import { print } from '../../src/lib/output.js';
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
