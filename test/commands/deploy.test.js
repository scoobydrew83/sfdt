import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { Command } from 'commander';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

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
import { initCache, recordMembers, getRecordedMembers } from '../../src/lib/pull-cache.js';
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

  describe('overwrite guard (smart deploy)', () => {
    // `sf org list metadata --json` stdout captured from the installed CLI 2.161.16
    // (see test/lib/overwrite-guard.test.js for how it was produced).
    const apexListing = fs.readFileSync(
      new URL('../fixtures/sf-2.161.16/org-list-metadata/apexclass.json', import.meta.url),
      'utf8',
    );
    let configDir;

    beforeEach(() => {
      configDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sfdt-deploy-guard-'));
      const db = initCache(path.join(configDir, 'cache'), 'uat');
      recordMembers(db, [{ type: 'ApexClass', name: 'AccountService', lastModified: '2026-11-01T00:00:00.000Z' }]);
      db.close();
      prepareSmartDeploy.mockResolvedValue({
        addCount: 1,
        delCount: 0,
        removed: [],
        unknown: [],
        tests: [],
        testLevel: 'NoTestRun',
        testReason: 'no impacting metadata changed',
        additive: { ApexClass: ['AccountService'] },
        destructive: {},
        manifestPath: '/tmp/none/package.xml',
        destructivePath: null,
        tmpDir: null,
      });
      execa.mockImplementation(async (cmd, args) => {
        if (args[0] === 'org' && args[1] === 'list' && args[2] === 'metadata') return { stdout: apexListing };
        return { stdout: '' };
      });
    });

    const deployCalls = () => execa.mock.calls.filter(([, args]) => args[0] === 'project' && args[1] === 'deploy');

    it('G09: stops before sf project deploy when the org copy changed since the last recorded sync (block)', async () => {
      loadConfig.mockResolvedValue({
        _projectRoot: '/project',
        _configDir: configDir,
        defaultOrg: 'uat',
        features: {},
        deployment: { smart: { overwriteGuard: 'block' } },
      });

      await createProgram().parseAsync(['node', 'sfdt', 'deploy', '--smart', '--skip-preflight', '--prod']);

      expect(deployCalls()).toHaveLength(0);
      expect(print.error).toHaveBeenCalledWith(expect.stringMatching(/changed in the org/i));
      expect(process.exitCode).toBe(1);
      fs.rmSync(configDir, { recursive: true, force: true });
    });

    it('G09: block stops a deploy of a recorded member the org no longer lists (deleted or renamed in the org)', async () => {
      const db = initCache(path.join(configDir, 'cache'), 'uat');
      recordMembers(db, [{ type: 'ApexClass', name: 'RetiredService', lastModified: '2026-11-01T00:00:00.000Z' }]);
      db.close();
      prepareSmartDeploy.mockResolvedValue({
        addCount: 1, delCount: 0, removed: [], unknown: [], tests: [],
        testLevel: 'NoTestRun', testReason: 'no impacting metadata changed',
        additive: { ApexClass: ['RetiredService'] }, destructive: {},
        manifestPath: '/tmp/none/package.xml', destructivePath: null, tmpDir: null,
      });
      loadConfig.mockResolvedValue({
        _projectRoot: '/project',
        _configDir: configDir,
        defaultOrg: 'uat',
        features: {},
        deployment: { smart: { overwriteGuard: 'block' } },
      });

      await createProgram().parseAsync(['node', 'sfdt', 'deploy', '--smart', '--skip-preflight', '--prod']);

      expect(deployCalls()).toHaveLength(0);
      expect(print.info).not.toHaveBeenCalledWith(expect.stringMatching(/not found in the org/i));
      expect(process.exitCode).toBe(1);
      fs.rmSync(configDir, { recursive: true, force: true });
    });

    it('G09: warn mode deploys, warns, and records the sync afterwards', async () => {
      loadConfig.mockResolvedValue({
        _projectRoot: '/project',
        _configDir: configDir,
        defaultOrg: 'uat',
        features: {},
        deployment: { smart: { overwriteGuard: 'block' } },
      });

      await createProgram().parseAsync([
        'node', 'sfdt', 'deploy', '--smart', '--skip-preflight', '--prod', '--overwrite-guard', 'warn',
      ]);

      expect(deployCalls()).toHaveLength(1);
      expect(print.warning).toHaveBeenCalledWith(expect.stringMatching(/changed in the org/i));
      const db = initCache(path.join(configDir, 'cache'), 'uat');
      expect(getRecordedMembers(db, 'ApexClass').get('accountservice')).toMatchObject({
        lastModified: '2026-11-30T10:11:12.000Z',
        lastModifiedByName: 'Placeholder Admin',
      });
      db.close();
      fs.rmSync(configDir, { recursive: true, force: true });
    });

    it('G09: a validate-only run reports but never records a sync', async () => {
      loadConfig.mockResolvedValue({
        _projectRoot: '/project',
        _configDir: configDir,
        defaultOrg: 'uat',
        features: {},
        deployment: { smart: { overwriteGuard: 'block' } },
      });

      await createProgram().parseAsync(['node', 'sfdt', 'deploy', '--smart', '--skip-preflight', '--prod', '--dry-run']);

      expect(deployCalls()).toHaveLength(1);
      expect(deployCalls()[0][1][2]).toBe('validate');
      const db = initCache(path.join(configDir, 'cache'), 'uat');
      expect(getRecordedMembers(db, 'ApexClass').get('accountservice').lastModified).toBe('2026-11-01T00:00:00.000Z');
      db.close();
      fs.rmSync(configDir, { recursive: true, force: true });
    });
  });

  describe('validation through SFDT_DRY_RUN (the MCP sfdt_validate path)', () => {
    let savedDryRun;
    let savedIsTTY;
    beforeEach(() => {
      savedDryRun = process.env.SFDT_DRY_RUN;
      savedIsTTY = process.stdin.isTTY;
      process.env.SFDT_DRY_RUN = 'true';
      process.stdin.isTTY = undefined;
    });
    afterEach(() => {
      if (savedDryRun === undefined) delete process.env.SFDT_DRY_RUN;
      else process.env.SFDT_DRY_RUN = savedDryRun;
      process.stdin.isTTY = savedIsTTY;
    });

    it('U002: reports a validation, not a deployment, and writes no deploy log', async () => {
      runScript.mockResolvedValue({ exitCode: 0, stdout: 'Validation Job ID: 0Af000000000001AAA' });

      await createProgram().parseAsync(['node', 'sfdt', 'deploy', '--skip-preflight']);

      expect(print.success).toHaveBeenCalledWith(expect.stringContaining('Validation completed'));
      expect(print.success).not.toHaveBeenCalledWith(expect.stringContaining('Deployment completed'));
      expect(writeRawLog).not.toHaveBeenCalled();
      expect(process.exitCode).toBeUndefined();
    });

    it('U002: a --source-dir run validates the folder and reports a validation', async () => {
      runScript.mockResolvedValue({ exitCode: 0, stdout: 'Validation Job ID: 0Af000000000001AAA' });

      await createProgram().parseAsync(['node', 'sfdt', 'deploy', '--skip-preflight', '--source-dir', 'force-app']);

      expect(runScript.mock.calls[0][2].env.SFDT_DEPLOY_SOURCE_DIR).toBe('force-app');
      expect(print.success).toHaveBeenCalledWith(expect.stringContaining('Validation completed'));
      expect(print.success).not.toHaveBeenCalledWith(expect.stringContaining('Deployment completed'));
      expect(writeRawLog).not.toHaveBeenCalled();
    });

    it('U002: --managed refuses to run, since deploy-manager.sh cannot validate', async () => {
      await createProgram().parseAsync(['node', 'sfdt', 'deploy', '--skip-preflight', '--managed']);

      expect(runScript).not.toHaveBeenCalled();
      expect(print.error).toHaveBeenCalledWith(expect.stringContaining('SFDT_DRY_RUN=true'));
      expect(process.exitCode).toBe(1);
    });

    it('U002: --smart validates instead of deploying', async () => {
      prepareSmartDeploy.mockResolvedValue({
        addCount: 1,
        delCount: 0,
        removed: [],
        unknown: [],
        tests: [],
        testLevel: 'RunLocalTests',
        testReason: 'test',
        manifestPath: '/project/.sfdt/smart/package.xml',
      });
      execa.mockResolvedValue({ all: '' });

      await createProgram().parseAsync(['node', 'sfdt', 'deploy', '--smart', '--skip-preflight', '--prod', '--org', 'dev']);

      const sfCalls = execa.mock.calls.filter(([cmd]) => cmd === 'sf').map(([, argv]) => argv.slice(0, 3).join(' '));
      expect(sfCalls).toContain('project deploy validate');
      expect(sfCalls).not.toContain('project deploy start');
      expect(print.success).toHaveBeenCalledWith(expect.stringContaining('Validation succeeded'));
    });

    it('U002: SFDT_DRY_RUN=TRUE, 1 or yes is a dry run too', async () => {
      for (const value of ['TRUE', '1', 'yes']) {
        vi.clearAllMocks();
        process.exitCode = undefined;
        process.env.SFDT_DRY_RUN = value;

        await createProgram().parseAsync(['node', 'sfdt', 'deploy', '--skip-preflight', '--managed']);
        expect(runScript, value).not.toHaveBeenCalled();
        expect(process.exitCode, value).toBe(1);

        vi.clearAllMocks();
        process.exitCode = undefined;
        runScript.mockResolvedValue({ exitCode: 0, stdout: 'Validation Job ID: 0Af000000000001AAA' });
        await createProgram().parseAsync(['node', 'sfdt', 'deploy', '--skip-preflight']);
        expect(print.success, value).toHaveBeenCalledWith(expect.stringContaining('Validation completed'));
        expect(print.success, value).not.toHaveBeenCalledWith(expect.stringContaining('Deployment completed'));
        expect(writeRawLog, value).not.toHaveBeenCalled();
      }
    });

    it('U002: SFDT_DRY_RUN=1 makes --smart validate instead of deploying', async () => {
      process.env.SFDT_DRY_RUN = '1';
      prepareSmartDeploy.mockResolvedValue({
        addCount: 1,
        delCount: 0,
        removed: [],
        unknown: [],
        tests: [],
        testLevel: 'RunLocalTests',
        testReason: 'test',
        manifestPath: '/project/.sfdt/smart/package.xml',
      });
      execa.mockResolvedValue({ all: '' });

      await createProgram().parseAsync(['node', 'sfdt', 'deploy', '--smart', '--skip-preflight', '--prod', '--org', 'dev']);

      const sfCalls = execa.mock.calls.filter(([cmd]) => cmd === 'sf').map(([, argv]) => argv.slice(0, 3).join(' '));
      expect(sfCalls).toContain('project deploy validate');
      expect(sfCalls).not.toContain('project deploy start');
    });

    it('U002: an unrecognised SFDT_DRY_RUN value stops sfdt deploy before preflight, a script or sf', async () => {
      for (const value of ['maybe', 'ture', 'on', '2']) {
        for (const flags of [[], ['--skip-preflight'], ['--smart'], ['--managed'], ['--source-dir', 'force-app'], ['--dry-run']]) {
          vi.clearAllMocks();
          process.exitCode = undefined;
          process.env.SFDT_DRY_RUN = value;
          const label = `SFDT_DRY_RUN=${value} sfdt deploy ${flags.join(' ')}`;

          await createProgram().parseAsync(['node', 'sfdt', 'deploy', ...flags]);

          expect(runScript, label).not.toHaveBeenCalled();
          expect(execa, label).not.toHaveBeenCalled();
          expect(prepareSmartDeploy, label).not.toHaveBeenCalled();
          expect(print.success, label).not.toHaveBeenCalled();
          expect(print.error, label).toHaveBeenCalledWith(expect.stringMatching(/SFDT_DRY_RUN.*not recognised/));
          expect(print.error, label).toHaveBeenCalledWith(expect.stringContaining(value));
          expect(process.exitCode, label).toBe(1);
        }
      }
    });

    it('U002: SFDT_DRY_RUN=false, 0 or no deploys as before', async () => {
      for (const value of ['false', 'FALSE', '0', 'no', '']) {
        vi.clearAllMocks();
        process.exitCode = undefined;
        process.env.SFDT_DRY_RUN = value;
        runScript.mockResolvedValue({ exitCode: 0, stdout: '' });

        await createProgram().parseAsync(['node', 'sfdt', 'deploy', '--skip-preflight']);

        expect(runScript, JSON.stringify(value)).toHaveBeenCalledTimes(1);
        expect(print.success, JSON.stringify(value)).toHaveBeenCalledWith('Deployment completed successfully.');
      }
    });

    it('U002: reports a failed validation as a validation failure', async () => {
      runScript.mockRejectedValue(Object.assign(new Error('Script exited with code 1'), { exitCode: 1 }));

      await createProgram().parseAsync(['node', 'sfdt', 'deploy', '--skip-preflight']);

      expect(print.error).toHaveBeenCalledWith(expect.stringContaining('Validation failed'));
      expect(print.error).not.toHaveBeenCalledWith(expect.stringContaining('Deployment failed'));
      expect(process.exitCode).toBe(1);
    });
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
