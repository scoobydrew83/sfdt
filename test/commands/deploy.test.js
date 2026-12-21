import { describe, it, expect, vi, beforeEach } from 'vitest';
import { Command } from 'commander';

vi.mock('../../src/lib/config.js', () => ({
  loadConfig: vi.fn(),
}));

vi.mock('../../src/lib/script-runner.js', () => ({
  runScript: vi.fn(),
}));

vi.mock('../../src/lib/output.js', () => ({
  print: {
    header: vi.fn(),
    success: vi.fn(),
    error: vi.fn(),
    warning: vi.fn(),
    info: vi.fn(),
    step: vi.fn(),
  },
}));

vi.mock('../../src/lib/log-writer.js', () => ({
  writeRawLog: vi.fn().mockResolvedValue({}),
}));

vi.mock('execa', () => ({
  execa: vi.fn(),
}));

vi.mock('../../src/lib/smart-deploy.js', async (importOriginal) => ({
  ...(await importOriginal()),
  prepareSmartDeploy: vi.fn(),
}));

import { execa } from 'execa';
import { loadConfig } from '../../src/lib/config.js';
import { runScript } from '../../src/lib/script-runner.js';
import { print } from '../../src/lib/output.js';
import { writeRawLog } from '../../src/lib/log-writer.js';
import { prepareSmartDeploy } from '../../src/lib/smart-deploy.js';
import { registerDeployCommand } from '../../src/commands/deploy.js';
import { sfArgvProblem, SF_STDERR_WARNING } from '../helpers/sf-flags.js';

function createProgram() {
  const program = new Command();
  program.exitOverride();
  registerDeployCommand(program);
  return program;
}

beforeEach(() => {
  vi.resetAllMocks();
  process.exitCode = undefined;
  loadConfig.mockResolvedValue({
    _projectRoot: '/project',
    defaultOrg: 'dev',
    features: {},
  });
  writeRawLog.mockResolvedValue({});
});

describe('deploy command', () => {
  it('runs deployment-assistant.sh by default', async () => {
    runScript.mockResolvedValue({ exitCode: 0 });

    await createProgram().parseAsync(['node', 'sfdt', 'deploy', '--skip-preflight']);

    expect(runScript).toHaveBeenCalledWith(
      'core/deployment-assistant.sh',
      expect.any(Object),
      expect.objectContaining({ cwd: '/project' }),
    );
    expect(print.success).toHaveBeenCalled();
  });

  it('runs deploy-manager.sh with --managed flag', async () => {
    runScript.mockResolvedValue({ exitCode: 0 });

    await createProgram().parseAsync(['node', 'sfdt', 'deploy', '--managed', '--skip-preflight']);

    expect(runScript).toHaveBeenCalledWith(
      'core/deploy-manager.sh',
      expect.any(Object),
      expect.objectContaining({ cwd: '/project' }),
    );
  });

  it('sets exitCode 1 on failure', async () => {
    runScript.mockRejectedValue(new Error('deploy failed'));

    await createProgram().parseAsync(['node', 'sfdt', 'deploy', '--skip-preflight']);

    expect(print.error).toHaveBeenCalledWith(expect.stringContaining('deploy failed'));
    expect(process.exitCode).toBe(1);
  });

  it('runs preflight.sh before the deploy script by default', async () => {
    runScript.mockResolvedValue({ exitCode: 0, stdout: '' });

    await createProgram().parseAsync(['node', 'sfdt', 'deploy']);

    expect(runScript).toHaveBeenCalledTimes(2);
    expect(runScript.mock.calls[0][0]).toBe('ops/preflight.sh');
    expect(runScript.mock.calls[1][0]).toBe('core/deployment-assistant.sh');
  });

  it('skips preflight with --skip-preflight flag', async () => {
    runScript.mockResolvedValue({ exitCode: 0, stdout: '' });

    await createProgram().parseAsync(['node', 'sfdt', 'deploy', '--skip-preflight']);

    expect(runScript).toHaveBeenCalledTimes(1);
    expect(runScript.mock.calls[0][0]).toBe('core/deployment-assistant.sh');
  });

  it('aborts deploy and exits 1 when preflight fails', async () => {
    runScript.mockRejectedValueOnce(new Error('preflight check failed'));

    await createProgram().parseAsync(['node', 'sfdt', 'deploy']);

    expect(runScript).toHaveBeenCalledTimes(1);
    expect(runScript.mock.calls[0][0]).toBe('ops/preflight.sh');
    expect(print.error).toHaveBeenCalledWith(expect.stringContaining('Preflight failed'));
    expect(process.exitCode).toBe(1);
  });

  it('passes SFDT_DEPLOY_SOURCE_DIR when --source-dir is provided', async () => {
    runScript.mockResolvedValue({ exitCode: 0 });

    await createProgram().parseAsync(['node', 'sfdt', 'deploy', '--skip-preflight', '--source-dir', 'force-app/feature-a']);

    expect(runScript).toHaveBeenCalledWith(
      'core/deployment-assistant.sh',
      expect.any(Object),
      expect.objectContaining({ env: expect.objectContaining({ SFDT_DEPLOY_SOURCE_DIR: 'force-app/feature-a' }) }),
    );
  });

  it('does not set SFDT_DEPLOY_SOURCE_DIR when --source-dir is not provided', async () => {
    runScript.mockResolvedValue({ exitCode: 0 });

    await createProgram().parseAsync(['node', 'sfdt', 'deploy', '--skip-preflight']);

    const callEnv = runScript.mock.calls[0][2]?.env ?? {};
    expect(callEnv).not.toHaveProperty('SFDT_DEPLOY_SOURCE_DIR');
  });

  it('sets SFDT_TAG_RELEASE, SFDT_CREATE_PR, SFDT_NOTIFY_SLACK when --tag, --create-pr, --notify are passed', async () => {
    runScript.mockResolvedValue({ exitCode: 0 });

    await createProgram().parseAsync([
      'node', 'sfdt', 'deploy', '--skip-preflight', '--tag', '--create-pr', '--notify',
    ]);

    expect(runScript).toHaveBeenCalledWith(
      'core/deployment-assistant.sh',
      expect.any(Object),
      expect.objectContaining({
        env: expect.objectContaining({
          SFDT_TAG_RELEASE: 'true',
          SFDT_CREATE_PR: 'true',
          SFDT_NOTIFY_SLACK: 'true',
        }),
      }),
    );
    expect(print.warning).not.toHaveBeenCalled();
  });

  it('leaves SFDT_TAG_RELEASE, SFDT_CREATE_PR, SFDT_NOTIFY_SLACK unset when flags are absent', async () => {
    runScript.mockResolvedValue({ exitCode: 0 });

    await createProgram().parseAsync(['node', 'sfdt', 'deploy', '--skip-preflight']);

    const callEnv = runScript.mock.calls[0][2]?.env ?? {};
    expect(callEnv).not.toHaveProperty('SFDT_TAG_RELEASE');
    expect(callEnv).not.toHaveProperty('SFDT_CREATE_PR');
    expect(callEnv).not.toHaveProperty('SFDT_NOTIFY_SLACK');
  });

  it('warns and leaves env unset when --tag/--create-pr/--notify are combined with --managed', async () => {
    runScript.mockResolvedValue({ exitCode: 0 });

    await createProgram().parseAsync([
      'node', 'sfdt', 'deploy', '--skip-preflight', '--managed', '--tag', '--notify',
    ]);

    expect(print.warning).toHaveBeenCalledWith(expect.stringContaining('--managed'));
    const callEnv = runScript.mock.calls[0][2]?.env ?? {};
    expect(callEnv).not.toHaveProperty('SFDT_TAG_RELEASE');
    expect(callEnv).not.toHaveProperty('SFDT_NOTIFY_SLACK');
    expect(print.error).not.toHaveBeenCalled();
  });

  it('warns (without erroring) when --tag/--create-pr/--notify are combined with --smart', async () => {
    execa.mockRejectedValue(new Error('no sf CLI in tests'));
    prepareSmartDeploy.mockResolvedValue({
      addCount: 0,
      delCount: 0,
      removed: [],
      unknown: [],
      tests: [],
      testLevel: 'NoTestRun',
    });

    await createProgram().parseAsync([
      'node', 'sfdt', 'deploy', '--smart', '--skip-preflight', '--tag', '--create-pr', '--notify',
    ]);

    expect(print.warning).toHaveBeenCalledWith(
      expect.stringContaining('only apply to the standard manifest deploy'),
    );
    expect(print.error).not.toHaveBeenCalled();
    expect(process.exitCode).toBeUndefined();
  });
});

// command-flags.json is CAPTURED from the installed Salesforce CLI 2.161.16 (`sf commands --json`):
// `sf project deploy validate --test-level` has no NoTestRun. See test/helpers/sf-flags.js.
describe('deploy --smart --dry-run with no impacting change (NoTestRun)', () => {
  beforeEach(() => {
    prepareSmartDeploy.mockResolvedValue({
      addCount: 1,
      delCount: 0,
      removed: [],
      unknown: [],
      tests: [],
      testLevel: 'NoTestRun',
      testReason: 'no impacting metadata changed',
      manifestPath: '/tmp/sfdt-smart-x/package.xml',
      destructivePath: null,
    });
    // Refuses an argv the installed CLI refuses; `sf org display` (production detection) fails.
    execa.mockImplementation(async (bin, args) => {
      if (args[0] !== 'project') throw Object.assign(new Error('no org'), { stdout: '{}' });
      const problem = sfArgvProblem(args);
      if (problem) {
        throw Object.assign(new Error('Command failed with exit code 1'), {
          stdout: JSON.stringify({ status: 1, message: problem }),
          stderr: SF_STDERR_WARNING,
          exitCode: 1,
        });
      }
      return { stdout: '', stderr: SF_STDERR_WARNING, exitCode: 0 };
    });
  });

  it('U001: validates with flags the installed CLI accepts and succeeds', async () => {
    await createProgram().parseAsync(['node', 'sfdt', 'deploy', '--smart', '--dry-run', '--skip-preflight']);

    const deployCalls = execa.mock.calls.filter(([, args]) => args[0] === 'project');
    expect(deployCalls).toHaveLength(1);
    expect(sfArgvProblem(deployCalls[0][1])).toBeNull();
    expect(deployCalls[0][1]).toEqual(expect.arrayContaining(['start', '--dry-run', '--test-level', 'NoTestRun']));
    expect(print.success).toHaveBeenCalledWith(expect.stringContaining('Validation succeeded'));
    expect(process.exitCode).toBeUndefined();
  });
});
