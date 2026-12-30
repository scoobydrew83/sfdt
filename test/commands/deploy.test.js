import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { Command } from 'commander';
import fs from 'fs';
import os from 'os';
import path from 'path';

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
  emitJson: vi.fn(),
  emitJsonError: vi.fn(),
  withConsoleOnStderr: vi.fn(),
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

vi.mock('../../src/lib/agent-loop.js', () => ({
  runFixLoop: vi.fn(),
}));

vi.mock('../../src/lib/pr-comment.js', () => ({
  postHostComment: vi.fn(),
}));

vi.mock('../../src/lib/ai.js', async (importOriginal) => ({
  ...(await importOriginal()),
  isAiAvailable: vi.fn(),
  runAiPrompt: vi.fn(),
  getConfiguredProvider: (config) => config?.ai?.provider || 'claude',
}));

import { execa } from 'execa';
import { loadConfig } from '../../src/lib/config.js';
import { runScript } from '../../src/lib/script-runner.js';
import { print, emitJson, emitJsonError, withConsoleOnStderr } from '../../src/lib/output.js';
import { writeRawLog } from '../../src/lib/log-writer.js';
import { prepareSmartDeploy } from '../../src/lib/smart-deploy.js';
import { runFixLoop } from '../../src/lib/agent-loop.js';
import { isAiAvailable, runAiPrompt } from '../../src/lib/ai.js';
import { postHostComment } from '../../src/lib/pr-comment.js';
import { registerDeployCommand, explainDeployFailure } from '../../src/commands/deploy.js';
import { initCache, recordMembers, getRecordedMembers } from '../../src/lib/pull-cache.js';
import { sfArgvProblem, sfFixture, SF_STDERR_WARNING } from '../helpers/sf-flags.js';
import chalk from 'chalk';
import { CONTROL_CHARS } from '../../src/lib/control-chars.js';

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
  withConsoleOnStderr.mockImplementation((fn) => fn());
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

  it('U003: forwards --org to the deploy script as SFDT_TARGET_ORG on the standard path', async () => {
    runScript.mockResolvedValue({ exitCode: 0 });

    await createProgram().parseAsync(['node', 'sfdt', 'deploy', '--skip-preflight', '--org', 'staging']);

    expect(runScript).toHaveBeenCalledWith(
      'core/deployment-assistant.sh',
      expect.any(Object),
      expect.objectContaining({ env: expect.objectContaining({ SFDT_TARGET_ORG: 'staging' }) }),
    );
  });

  it('U003: forwards --org to the deploy script as SFDT_TARGET_ORG on the --source-dir path', async () => {
    runScript.mockResolvedValue({ exitCode: 0 });

    await createProgram().parseAsync([
      'node', 'sfdt', 'deploy', '--skip-preflight', '--org', 'staging', '--source-dir', 'force-app/feature-a',
    ]);

    const env = runScript.mock.calls[0][2].env;
    expect(env).toMatchObject({ SFDT_TARGET_ORG: 'staging', SFDT_DEPLOY_SOURCE_DIR: 'force-app/feature-a' });
  });

  it('U003: the run log names the org given with --org', async () => {
    runScript.mockImplementation(async (_script, _config, { env }) => {
      fs.writeFileSync(env.SFDT_DEPLOY_OUTPUT_FILE, 'sf output');
      return { exitCode: 0 };
    });

    await createProgram().parseAsync(['node', 'sfdt', 'deploy', '--skip-preflight', '--org', 'staging']);

    expect(writeRawLog).toHaveBeenCalledWith(expect.anything(), 'deploy', 'sf output', expect.objectContaining({ org: 'staging' }));
  });

  it('#188: a run that deployed nothing leaves no history entry', async () => {
    runScript.mockResolvedValue({ exitCode: 0 });
    await createProgram().parseAsync(['node', 'sfdt', 'deploy', '--skip-preflight']);
    expect(print.success).toHaveBeenCalledWith('Deployment completed successfully.');
    expect(writeRawLog).not.toHaveBeenCalled();
  });

  it('#188: a step after the deployment that fails does not make it a failed deploy', async () => {
    runScript.mockImplementation(async (_script, _config, { env }) => {
      fs.writeFileSync(env.SFDT_DEPLOY_OUTPUT_FILE, 'Status: Succeeded');
      fs.writeFileSync(`${env.SFDT_DEPLOY_OUTPUT_FILE}.result`, '0\npicked-org\n');
      throw Object.assign(new Error('git commit failed'), { exitCode: 128 });
    });
    await createProgram().parseAsync(['node', 'sfdt', 'deploy', '--skip-preflight']);
    expect(process.exitCode).toBe(1);
    expect(writeRawLog).toHaveBeenCalledWith('/project/logs', 'deploy', 'Status: Succeeded', expect.objectContaining({ exitCode: 0, org: 'picked-org' }));
  });

  it('#188: a temporary folder that cannot be made does not stop the deploy', async () => {
    vi.stubEnv('TMPDIR', '/nonexistent/tmp');
    try {
      runScript.mockResolvedValue({ exitCode: 0 });
      await createProgram().parseAsync(['node', 'sfdt', 'deploy', '--skip-preflight']);
      expect(runScript).toHaveBeenCalledTimes(1);
      expect(process.exitCode).toBeUndefined();
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('leaves SFDT_TARGET_ORG alone without --org, so an exported value (or the MCP tool) still reaches the script', async () => {
    runScript.mockResolvedValue({ exitCode: 0 });

    await createProgram().parseAsync(['node', 'sfdt', 'deploy', '--skip-preflight']);

    const callEnv = runScript.mock.calls[0][2]?.env ?? {};
    expect(callEnv).not.toHaveProperty('SFDT_TARGET_ORG');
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

  it('warns and leaves env unset when --tag/--create-pr/--notify are combined with --source-dir', async () => {
    runScript.mockResolvedValue({ exitCode: 0 });

    await createProgram().parseAsync([
      'node', 'sfdt', 'deploy', '--skip-preflight', '--source-dir', 'force-app', '--tag', '--notify',
    ]);

    expect(print.warning).toHaveBeenCalledWith(expect.stringContaining('--source-dir'));
    const callEnv = runScript.mock.calls[0][2]?.env ?? {};
    expect(callEnv).not.toHaveProperty('SFDT_TAG_RELEASE');
    expect(callEnv).not.toHaveProperty('SFDT_NOTIFY_SLACK');
    expect(print.error).not.toHaveBeenCalled();
  });

  it('U007: --smart stops with exit code 1, and runs no deploy, when changed files map to no metadata type', async () => {
    const unmapped = new Error('1 changed file(s) map to no metadata type in the Salesforce metadata registry:\n  - force-app/main/default/x/y.z');
    unmapped.code = 'UNMAPPED_FILES';
    unmapped.files = ['force-app/main/default/x/y.z'];
    prepareSmartDeploy.mockRejectedValue(unmapped);

    await createProgram().parseAsync(['node', 'sfdt', 'deploy', '--smart', '--skip-preflight', '--org', 'dev']);

    expect(print.error).toHaveBeenCalledWith(expect.stringContaining('map to no metadata type'));
    expect(print.error).toHaveBeenCalledWith(expect.stringContaining('force-app/main/default/x/y.z'));
    expect(process.exitCode).toBe(1);
    const deployCalls = execa.mock.calls.filter(([cmd, args]) => cmd === 'sf' && args?.[0] === 'project' && args?.[1] === 'deploy');
    expect(deployCalls).toEqual([]);
  });

  it('U011: --smart names each removed component that is not deleted, in one line with its reason', async () => {
    execa.mockRejectedValue(new Error('no sf CLI in tests'));
    const reason = 'still in the source at force-app/parked/classes/Parked.cls, which is not deployed (.forceignore or __tests__)';
    prepareSmartDeploy.mockResolvedValue({
      addCount: 0,
      delCount: 0,
      removed: [],
      unknown: [],
      tests: [],
      testLevel: 'NoTestRun',
      notDeleted: [{ type: 'ApexClass', member: 'Parked', code: 'in-source-not-deployed', reason, path: 'force-app/parked/classes/Parked.cls' }],
    });

    await createProgram().parseAsync(['node', 'sfdt', 'deploy', '--smart', '--skip-preflight']);

    expect(print.warning).toHaveBeenCalledWith('1 removed component(s) not listed as deleted, because the source may still hold them:');
    expect(print.warning).toHaveBeenCalledWith(`  - ApexClass:Parked: ${reason}`);
    expect(process.exitCode).toBeUndefined();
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
    const apexListing = fs.readFileSync(
      new URL('../fixtures/sf-2.161.16/org-list-metadata/apexclass.json', import.meta.url),
      'utf8',
    );
    let configDir;

    beforeEach(() => {
      configDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sfdt-deploy-guard-'));
      for (const name of ['AccountService', 'RetiredService']) {
        fs.mkdirSync(path.join(configDir, 'force-app/classes'), { recursive: true });
        fs.writeFileSync(path.join(configDir, 'force-app/classes', `${name}.cls`), 'public class X {}');
        fs.writeFileSync(path.join(configDir, 'force-app/classes', `${name}.cls-meta.xml`), '<x/>');
      }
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
        _projectRoot: configDir,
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
        _projectRoot: configDir,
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
        _projectRoot: configDir,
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
        _projectRoot: configDir,
        _configDir: configDir,
        defaultOrg: 'uat',
        features: {},
        deployment: { smart: { overwriteGuard: 'block' } },
      });

      await createProgram().parseAsync(['node', 'sfdt', 'deploy', '--smart', '--skip-preflight', '--prod', '--dry-run']);

      expect(deployCalls()).toHaveLength(1);
      expect(deployCalls()[0][1][2]).toBe('start');
      expect(deployCalls()[0][1]).toContain('--dry-run');
      expect(print.warning).toHaveBeenCalledWith(expect.stringMatching(/changed in the org/i));
      const db = initCache(path.join(configDir, 'cache'), 'uat');
      expect(getRecordedMembers(db, 'ApexClass').get('accountservice').lastModified).toBe('2026-11-01T00:00:00.000Z');
      db.close();
      fs.rmSync(configDir, { recursive: true, force: true });
    });

    const recorded = () => {
      const db = initCache(path.join(configDir, 'cache'), 'uat');
      try {
        return getRecordedMembers(db, 'ApexClass').get('accountservice').lastModified;
      } finally {
        db.close();
      }
    };
    const useMode = (mode) => loadConfig.mockResolvedValue({
      _projectRoot: configDir, _configDir: configDir, defaultOrg: 'uat', features: {}, deployment: { smart: { overwriteGuard: mode } },
    });

    for (const [how, args, env] of [
      ['--dry-run', ['--dry-run'], undefined],
      ['--dry-run --json', ['--dry-run', '--json'], undefined],
      ['SFDT_DRY_RUN=true', [], 'true'],
      ['SFDT_DRY_RUN=true with --json', ['--json'], 'true'],
    ]) {
      for (const [testLevel, verb] of [['NoTestRun', 'start'], ['RunLocalTests', 'validate']]) {
        it(`G09: a validation that passes never records a sync (${how}, ${testLevel})`, async () => {
          const saved = process.env.SFDT_DRY_RUN;
          if (env) process.env.SFDT_DRY_RUN = env;
          else delete process.env.SFDT_DRY_RUN;
          try {
            useMode('warn');
            prepareSmartDeploy.mockResolvedValue({ ...(await prepareSmartDeploy()), testLevel });

            await createProgram().parseAsync(['node', 'sfdt', 'deploy', '--smart', '--skip-preflight', '--prod', ...args]);

            expect(deployCalls()).toHaveLength(1);
            expect(deployCalls()[0][1][2]).toBe(verb);
            expect(deployCalls()[0][1].includes('--dry-run')).toBe(verb === 'start');
            expect(process.exitCode).toBeUndefined();
            expect(recorded()).toBe('2026-11-01T00:00:00.000Z');
          } finally {
            if (saved === undefined) delete process.env.SFDT_DRY_RUN;
            else process.env.SFDT_DRY_RUN = saved;
            fs.rmSync(configDir, { recursive: true, force: true });
          }
        });
      }
    }

    it('G09: a deploy that fails records nothing', async () => {
      useMode('warn');
      const listing = execa.getMockImplementation();
      execa.mockImplementation(async (cmd, args) => {
        if (args[0] === 'project') throw Object.assign(new Error('Command failed with exit code 1'), { exitCode: 1 });
        return listing(cmd, args);
      });

      await createProgram().parseAsync(['node', 'sfdt', 'deploy', '--smart', '--skip-preflight', '--prod']);

      expect(deployCalls()).toHaveLength(1);
      expect(recorded()).toBe('2026-11-01T00:00:00.000Z');
      fs.rmSync(configDir, { recursive: true, force: true });
    });

    it('G09: block with --json reports the stop as a failed run with its outcome', async () => {
      useMode('block');

      await createProgram().parseAsync(['node', 'sfdt', 'deploy', '--smart', '--skip-preflight', '--prod', '--json']);

      expect(deployCalls()).toHaveLength(0);
      expect(emitJson).not.toHaveBeenCalled();
      const [err, opts] = emitJsonError.mock.calls[0];
      expect(err.message).toMatch(/overwrite guard.*nothing was deployed/i);
      expect(opts).toMatchObject({ exitCode: 1, data: { ok: false, org: 'uat', sfCommand: null, jobId: null } });
      fs.rmSync(configDir, { recursive: true, force: true });
    });

    it('G09: compares with the org after the AI dependency step, right before the deploy', async () => {
      loadConfig.mockResolvedValue({
        _projectRoot: configDir, _configDir: configDir, defaultOrg: 'uat', features: { ai: true }, deployment: { smart: { overwriteGuard: 'warn' } },
      });
      const manifestPath = path.join(configDir, 'package.xml');
      fs.writeFileSync(manifestPath, '<Package/>');
      prepareSmartDeploy.mockResolvedValue({ ...(await prepareSmartDeploy()), manifestPath });
      isAiAvailable.mockResolvedValue(true);
      let listedBeforeAi = null;
      runAiPrompt.mockImplementation(async () => {
        listedBeforeAi = execa.mock.calls.some(([, args]) => args[1] === 'list');
      });

      await createProgram().parseAsync(['node', 'sfdt', 'deploy', '--smart', '--skip-preflight', '--prod', '--ai-deps', '--agent']);

      expect(listedBeforeAi).toBe(false);
      expect(deployCalls()).toHaveLength(1);
      fs.rmSync(configDir, { recursive: true, force: true });
    });

    it('#164: an AI dependency step that throws is a warning, and the deploy goes on', async () => {
      loadConfig.mockResolvedValue({ _projectRoot: configDir, _configDir: configDir, defaultOrg: 'uat', features: { ai: true } });
      const manifestPath = path.join(configDir, 'package.xml');
      fs.writeFileSync(manifestPath, '<Package/>');
      prepareSmartDeploy.mockResolvedValue({ ...(await prepareSmartDeploy()), manifestPath });
      isAiAvailable.mockResolvedValue(true);
      runAiPrompt.mockRejectedValue(new TypeError('Arguments cannot contain null bytes ("\\0"): THE-PROMPT'));

      await createProgram().parseAsync(['node', 'sfdt', 'deploy', '--smart', '--skip-preflight', '--prod', '--ai-deps', '--agent']);

      expect(print.warning).toHaveBeenCalledWith('The AI provider could not be run (TypeError: Arguments cannot contain null bytes ("\\0")).');
      expect(deployCalls()).toHaveLength(1);
      expect(process.exitCode).toBeUndefined();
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
        for (const flags of [[], ['--skip-preflight'], ['--smart'], ['--source-dir', 'force-app'], ['--dry-run']]) {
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

describe('deploy --smart validation reads the sf JSON (U006, U176)', () => {
  const prep = {
    addCount: 2,
    delCount: 1,
    removed: [],
    unknown: [],
    tests: ['N1FixATest'],
    testLevel: 'RunSpecifiedTests',
    testReason: 'changed Apex',
    manifestPath: '/tmp/sfdt-smart-x/package.xml',
    destructivePath: '/tmp/sfdt-smart-x/destructiveChanges.xml',
  };
  const sfCalls = () => execa.mock.calls.filter(([bin, args]) => bin === 'sf' && args[0] === 'project');
  const infoLines = () => print.info.mock.calls.map(([line]) => line);
  const sfdtFixture = (name) =>
    JSON.parse(fs.readFileSync(path.join(import.meta.dirname, '..', 'fixtures', 'sfdt-deploy-smart-json', name), 'utf8'));

  function sfReturns({ stdout, fail = false }) {
    execa.mockImplementation(async (bin, args) => {
      const problem = sfArgvProblem(args);
      if (problem) throw Object.assign(new Error(problem), { exitCode: 1, stdout: '', stderr: problem });
      if (fail) {
        throw Object.assign(new Error('Command failed with exit code 1'), { exitCode: 1, stdout, stderr: SF_STDERR_WARNING });
      }
      return { exitCode: 0, stdout, stderr: SF_STDERR_WARNING };
    });
  }

  let cwd;
  beforeEach(() => {
    prepareSmartDeploy.mockResolvedValue(prep);
    cwd = vi.spyOn(process, 'cwd').mockReturnValue('/example-project');
  });
  afterEach(() => cwd.mockRestore());

  it('U006: validates with sf project deploy validate --json and offers sf project deploy quick for the job id in the JSON', async () => {
    sfReturns({ stdout: sfFixture('project-deploy-validate-succeeded.json') });

    await createProgram().parseAsync(['node', 'sfdt', 'deploy', '--smart', '--dry-run', '--skip-preflight', '--prod', '--org', 'dev']);

    expect(sfCalls()).toHaveLength(1);
    const argv = sfCalls()[0][1];
    expect(argv.slice(0, 3)).toEqual(['project', 'deploy', 'validate']);
    expect(argv).toContain('--json');
    expect(sfArgvProblem(argv)).toBeNull();
    expect(print.success).toHaveBeenCalledWith(expect.stringContaining('Validation succeeded'));
    expect(infoLines()).toContainEqual(expect.stringContaining('0Af000000000001AAA'));
    expect(infoLines()).toContainEqual(
      expect.stringContaining('sf project deploy quick --job-id 0Af000000000001AAA --target-org dev'),
    );
    expect(process.exitCode).toBeUndefined();
  });

  it('U006: takes no job id from 0Af text in human output; without the sf JSON there is nothing to promote', async () => {
    sfReturns({ stdout: 'Successfully validated the deployment (0Af000000000009AAA).\nRun "sf project deploy quick --job-id 0Af000000000009AAA" to execute this deploy' });

    await createProgram().parseAsync(['node', 'sfdt', 'deploy', '--smart', '--dry-run', '--skip-preflight', '--prod', '--org', 'dev']);

    expect(print.success).toHaveBeenCalledWith(expect.stringContaining('Validation succeeded'));
    expect(infoLines()).not.toContainEqual(expect.stringContaining('0Af000000000009AAA'));
    expect(infoLines()).not.toContainEqual(expect.stringContaining('sf project deploy quick'));
  });

  it('U006: a failed validation reports why from the sf JSON and offers no quick deploy', async () => {
    sfReturns({ stdout: sfFixture('project-deploy-validate-failed.json'), fail: true });

    await createProgram().parseAsync(['node', 'sfdt', 'deploy', '--smart', '--dry-run', '--skip-preflight', '--prod', '--org', 'dev']);

    expect(print.error).toHaveBeenCalledWith('Smart deploy failed.');
    expect(print.error).toHaveBeenCalledWith(expect.stringContaining('System.AssertException'));
    expect(infoLines()).not.toContainEqual(expect.stringContaining('sf project deploy quick'));
    expect(process.exitCode).toBe(1);
  });

  it('U176: --json emits one envelope with the delta, test level, production flag and validation job id', async () => {
    sfReturns({ stdout: sfFixture('project-deploy-validate-succeeded.json') });

    await createProgram().parseAsync(['node', 'sfdt', 'deploy', '--smart', '--dry-run', '--json', '--skip-preflight', '--prod', '--org', 'dev']);

    expect(withConsoleOnStderr).toHaveBeenCalled();
    expect(emitJsonError).not.toHaveBeenCalled();
    expect(emitJson).toHaveBeenCalledTimes(1);
    const result = emitJson.mock.calls[0][0];
    expect(result).toMatchObject({
      validation: true,
      ok: true,
      org: 'dev',
      production: true,
      noChanges: false,
      addCount: 2,
      delCount: 1,
      testLevel: 'RunSpecifiedTests',
      tests: ['N1FixATest'],
      jobId: '0Af000000000001AAA',
      sfStatus: 'Succeeded',
      quickDeploy: {
        eligible: true,
        args: ['project', 'deploy', 'quick', '--job-id', '0Af000000000001AAA', '--target-org', 'dev'],
      },
    });
    expect(sfArgvProblem(result.quickDeploy.args)).toBeNull();
    expect(process.exitCode).toBeUndefined();
    expect({ status: 0, result, warnings: [] }).toEqual(sfdtFixture('validate-passed.json'));
  });

  it('U176: --json reports a failed validation as an error envelope that keeps the outcome in data', async () => {
    sfReturns({ stdout: sfFixture('project-deploy-validate-failed.json'), fail: true });

    await createProgram().parseAsync(['node', 'sfdt', 'deploy', '--smart', '--dry-run', '--json', '--skip-preflight', '--prod', '--org', 'dev']);

    expect(emitJson).not.toHaveBeenCalled();
    expect(emitJsonError).toHaveBeenCalledTimes(1);
    const [err, { data }] = emitJsonError.mock.calls[0];
    expect(err.message).toContain('Failed to validate the deployment');
    expect(data).toMatchObject({ validation: true, ok: false, jobId: '0Af000000000002AAA', quickDeploy: { eligible: false } });
    const fixture = sfdtFixture('validate-failed.json');
    expect(data).toEqual(fixture.data);
    expect(err.message).toBe(fixture.message);
  });

  it('U176: --json --dry-run without --smart, which would run nothing, is refused with an error envelope that names --smart', async () => {
    await createProgram().parseAsync(['node', 'sfdt', 'deploy', '--json', '--dry-run', '--skip-preflight']);

    expect(runScript).not.toHaveBeenCalled();
    expect(emitJsonError.mock.calls[0][0].message).toContain('--smart');
  });
});

describe('deploy --smart reports what sf reported (U006, U176)', () => {
  const noTestRunPrep = {
    addCount: 2,
    delCount: 0,
    removed: [],
    unknown: [],
    tests: [],
    testLevel: 'NoTestRun',
    testReason: 'no impacting metadata changed',
    manifestPath: '/tmp/sfdt-smart-x/package.xml',
    destructivePath: null,
  };
  const validatePrep = { ...noTestRunPrep, tests: ['N1FixATest'], testLevel: 'RunSpecifiedTests', testReason: 'changed Apex' };
  const printed = (level) => print[level].mock.calls.map(([line]) => line);
  const SMART_CHECK = ['node', 'sfdt', 'deploy', '--smart', '--dry-run', '--skip-preflight', '--org', 'dev'];

  let cwd;
  beforeEach(() => {
    cwd = vi.spyOn(process, 'cwd').mockReturnValue('/example-project');
  });
  afterEach(() => cwd.mockRestore());
  beforeEach(async () => (await import('../../src/lib/org-session.js')).forgetSandboxStatus());

  const SANDBOX_ORG = sfFixture('data-query-organization-sandbox.json');
  function sfPrints(stdout, exitCode, stderr = SF_STDERR_WARNING) {
    execa.mockImplementation(async (bin, args) => {
      if (args[0] === 'data' && args[1] === 'query') return { exitCode: 0, stdout: SANDBOX_ORG, stderr: '' };
      if (args[0] !== 'project') throw Object.assign(new Error('no org'), { stdout: '{}' });
      if (exitCode === 0) return { exitCode: 0, stdout, stderr };
      throw Object.assign(new Error(`Command failed with exit code ${exitCode}: sf ${args.join(' ')}`), {
        exitCode,
        stdout,
        stderr,
      });
    });
  }

  it('U006: a failed NoTestRun check prints each component failure with its type, name, problem and line:column', async () => {
    prepareSmartDeploy.mockResolvedValue(noTestRunPrep);
    sfPrints(sfFixture('project-deploy-start-dry-run-failed.json'), 1);

    await createProgram().parseAsync(SMART_CHECK);

    expect(execa.mock.calls.filter(([, a]) => a[0] === 'project')[0][1]).toEqual(
      expect.arrayContaining(['start', '--dry-run', '--test-level', 'NoTestRun', '--json']),
    );
    const errors = printed('error');
    expect(errors).toContain('Smart deploy failed.');
    expect(errors).toContain('Component failures [2]:');
    expect(errors).toContain('  ApexClass N1FixA: Variable does not exist: missingValue (line 3:16)');
    expect(errors).toContain('  CustomObject Example__c: Must specify a non-empty label for the CustomObject');
    expect(printed('info')).toContain('Deploy URL: <deploy-url>');
    expect(process.exitCode).toBe(1);
  });

  it('U006: the --json envelope of a failed check names the failures in its message and carries them in data', async () => {
    prepareSmartDeploy.mockResolvedValue(noTestRunPrep);
    sfPrints(sfFixture('project-deploy-start-dry-run-failed.json'), 1);

    await createProgram().parseAsync([...SMART_CHECK, '--json']);

    expect(emitJsonError).toHaveBeenCalledTimes(1);
    const [err, { data }] = emitJsonError.mock.calls[0];
    expect(err.message).not.toBe('Smart deploy failed.');
    expect(err.message).toContain('ApexClass N1FixA: Variable does not exist: missingValue (line 3:16)');
    expect(data.failure).toBe(err.message);
    expect(data.details.componentFailures).toEqual([
      { type: 'ApexClass', name: 'N1FixA', problem: 'Variable does not exist: missingValue', problemType: 'Error', line: 3, column: 16 },
      expect.objectContaining({ type: 'CustomObject', name: 'Example__c', line: null }),
    ]);
    expect(data.details.deployUrl).toBe('<deploy-url>');
    const fixture = JSON.parse(
      fs.readFileSync(path.join(import.meta.dirname, '..', 'fixtures', 'sfdt-deploy-smart-json', 'check-failed.json'), 'utf8'),
    );
    expect(data).toEqual(fixture.data);
    expect(err.message).toBe(fixture.message);
  });

  it("U006: the --json envelope carries sf's own text beside the two details fields sfdt derives (a file failure's problem, a test failure's name)", async () => {
    prepareSmartDeploy.mockResolvedValue(noTestRunPrep);
    const envelope = JSON.parse(sfFixture('project-deploy-start-dry-run-failed.json'));
    envelope.result.details.componentFailures = [];
    envelope.result.details.runTestResult = { failures: [{ name: 'N1FixATest', methodName: 'says', message: 'boom', stackTrace: 'Class.N1FixATest.says: line 7, column 1' }] };
    sfPrints(JSON.stringify(envelope), 1);

    await createProgram().parseAsync([...SMART_CHECK, '--json']);

    const { details, report } = emitJsonError.mock.calls[0][1].data;
    expect(details.componentFailures[1]).toEqual({
      type: 'ApexClass',
      name: 'N1FixA',
      problem: 'Variable does not exist: missingValue',
      error: 'Variable does not exist: missingValue (3:16)',
      problemType: 'Error',
      line: 3,
      column: 16,
    });
    expect(details.testFailures).toEqual([
      { name: 'N1FixATest.says', className: 'N1FixATest', methodName: 'says', message: 'boom', stackTrace: 'Class.N1FixATest.says: line 7, column 1' },
    ]);
    expect(report.map((l) => l.text)).toEqual(
      expect.arrayContaining(['  ApexClass N1FixA: Variable does not exist: missingValue (line 3:16)', '  N1FixATest.says: boom']),
    );
  });

  it('U006: --ai-fix is given the component failures, both by the fix loop and by the explanation', async () => {
    prepareSmartDeploy.mockResolvedValue(noTestRunPrep);
    loadConfig.mockResolvedValue({ _projectRoot: '/project', defaultOrg: 'dev', features: { ai: true } });
    sfPrints(sfFixture('project-deploy-start-dry-run-failed.json'), 1);
    runFixLoop.mockResolvedValue({ ran: false, fixed: false, turns: [] });
    isAiAvailable.mockResolvedValue(true);
    runAiPrompt.mockResolvedValue(null);

    await createProgram().parseAsync([...SMART_CHECK, '--ai-fix', '--agent']);

    const { failureOutput } = runFixLoop.mock.calls[0][0];
    expect(failureOutput).toContain('ApexClass N1FixA: Variable does not exist: missingValue (line 3:16)');
    expect(failureOutput).toContain('CustomObject Example__c: Must specify a non-empty label for the CustomObject');
    const [prompt] = runAiPrompt.mock.calls[0];
    expect(prompt).toContain('ApexClass N1FixA: Variable does not exist: missingValue (line 3:16)');
  });

  it('U006: a passed validation prints the test summary and the deploy URL from the sf JSON', async () => {
    prepareSmartDeploy.mockResolvedValue(validatePrep);
    sfPrints(sfFixture('project-deploy-validate-succeeded.json'), 0);

    await createProgram().parseAsync([...SMART_CHECK, '--prod']);

    expect(printed('info')).toEqual(
      expect.arrayContaining(['Tests: 1 passing, 0 failing, 1 total (52 ms)', 'Deploy URL: <deploy-url>']),
    );
  });

  it('U006: a passed validation prints every file sf validated, one line each with its state, type, name and path', async () => {
    prepareSmartDeploy.mockResolvedValue(validatePrep);
    sfPrints(sfFixture('project-deploy-validate-succeeded.json'), 0);

    await createProgram().parseAsync([...SMART_CHECK, '--prod']);

    const info = printed('info');
    const at = info.indexOf('Validated Source [6]:');
    expect(at).toBeGreaterThan(-1);
    expect(info.slice(at, at + 9)).toEqual([
      'Validated Source [6]:',
      '  Changed ApexClass N1FixA (force-app/main/default/classes/N1FixA.cls)',
      '  Changed ApexClass N1FixA (force-app/main/default/classes/N1FixA.cls-meta.xml)',
      '  Unchanged ApexClass N1FixATest (force-app/main/default/classes/N1FixATest.cls)',
      '  Unchanged ApexClass N1FixATest (force-app/main/default/classes/N1FixATest.cls-meta.xml)',
      '  Changed ApexClass N1FixB (force-app/main/default/classes/N1FixB.cls)',
      '  Changed ApexClass N1FixB (force-app/main/default/classes/N1FixB.cls-meta.xml)',
      'Tests: 1 passing, 0 failing, 1 total (52 ms)',
      'Deploy URL: <deploy-url>',
    ]);
  });

  it('U006: a passed NoTestRun check (sf project deploy start --dry-run) prints the created, changed and unchanged files and the deleted ones', async () => {
    prepareSmartDeploy.mockResolvedValue({ ...noTestRunPrep, delCount: 1, destructivePath: '/tmp/sfdt-smart-x/destructiveChanges.xml' });
    sfPrints(sfFixture('project-deploy-start-dry-run-succeeded.json'), 0);

    await createProgram().parseAsync(SMART_CHECK);

    const argv = execa.mock.calls.filter(([, a]) => a[0] === 'project')[0][1];
    expect(argv).toEqual(expect.arrayContaining(['start', '--dry-run', '--test-level', 'NoTestRun', '--json']));
    expect(sfArgvProblem(argv)).toBeNull();
    expect(print.success).toHaveBeenCalledWith(expect.stringContaining('Validation succeeded'));
    const info = printed('info');
    const at = info.indexOf('Validated Source [5]:');
    expect(at).toBeGreaterThan(-1);
    expect(info.slice(at, at + 10)).toEqual([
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
    expect(process.exitCode).toBeUndefined();
  });

  it('U006: the --json envelope of a passed check carries every file in details and its line in report', async () => {
    prepareSmartDeploy.mockResolvedValue({ ...noTestRunPrep, delCount: 1, destructivePath: '/tmp/sfdt-smart-x/destructiveChanges.xml' });
    sfPrints(sfFixture('project-deploy-start-dry-run-succeeded.json'), 0);

    await createProgram().parseAsync([...SMART_CHECK, '--json']);

    expect(emitJsonError).not.toHaveBeenCalled();
    const [result, opts] = emitJson.mock.calls[0];
    expect(result.details.files).toHaveLength(7);
    expect(result.details.files[4]).toEqual({
      state: 'Deleted',
      type: 'ApexClass',
      name: 'OldHelper',
      path: '/example-project/force-app/main/default/classes/OldHelper.cls',
    });
    expect(result.report.map((l) => l.text)).toEqual(
      expect.arrayContaining([
        'Validated Source [5]:',
        '  Created CustomObject Example__c (force-app/main/default/objects/Example__c/Example__c.object-meta.xml)',
        'Deleted Source [2]:',
        '  ApexClass OldHelper (force-app/main/default/classes/OldHelper.cls)',
      ]),
    );
    expect(result.quickDeploy.eligible).toBe(false);
    const fixture = JSON.parse(
      fs.readFileSync(path.join(import.meta.dirname, '..', 'fixtures', 'sfdt-deploy-smart-json', 'check-passed.json'), 'utf8'),
    );
    expect({ status: 0, result, warnings: opts?.warnings ?? [] }).toEqual(fixture);
  });

  it('U006: --json carries the "--tag, --create-pr ignored with --smart" warning in the envelope warnings, passed or failed', async () => {
    const WARNING = '--tag, --create-pr only apply to the standard manifest deploy — ignored with --smart.';
    prepareSmartDeploy.mockResolvedValue(noTestRunPrep);
    sfPrints(sfFixture('project-deploy-start-dry-run-succeeded.json'), 0);

    await createProgram().parseAsync([...SMART_CHECK, '--json', '--tag', '--create-pr']);

    expect(emitJson).toHaveBeenCalledWith(expect.objectContaining({ ok: true }), { warnings: [WARNING] });
    expect(print.warning).toHaveBeenCalledWith(WARNING);

    sfPrints(sfFixture('project-deploy-start-dry-run-failed.json'), 1);
    await createProgram().parseAsync([...SMART_CHECK, '--json', '--tag', '--create-pr']);

    expect(emitJsonError.mock.calls[0][1]).toMatchObject({ warnings: [WARNING], exitCode: 1 });

    emitJson.mockClear();
    sfPrints(sfFixture('project-deploy-start-dry-run-succeeded.json'), 0);
    await createProgram().parseAsync([...SMART_CHECK, '--json']);
    expect(emitJson.mock.calls[0][1]?.warnings ?? []).toEqual([]);
  });

  it('I153: a warning of the delta (a package directory that is not compared) is printed and is in the envelope warnings', async () => {
    const WARNING = 'The package directory "../shared" is outside the project folder: changes there are not compared, and components it holds are not deleted.';
    prepareSmartDeploy.mockResolvedValue({ ...noTestRunPrep, warnings: [WARNING] });
    sfPrints(sfFixture('project-deploy-start-dry-run-succeeded.json'), 0);

    await createProgram().parseAsync([...SMART_CHECK, '--json']);

    expect(emitJson).toHaveBeenCalledWith(expect.objectContaining({ ok: true }), { warnings: [WARNING] });
    expect(print.warning.mock.calls.filter(([line]) => line === WARNING)).toHaveLength(1);
  });

  it('U006: the --json envelope keeps that warning when the run stops before the deploy', async () => {
    loadConfig.mockRejectedValue(new Error('No .sfdt/config.json found'));

    await createProgram().parseAsync([...SMART_CHECK, '--json', '--tag']);

    expect(emitJsonError).toHaveBeenCalledWith(expect.objectContaining({ message: 'No .sfdt/config.json found' }), {
      warnings: ['--tag only applies to the standard manifest deploy — ignored with --smart.'],
    });
  });

  it('U006: the AI explanation of a failed deploy says how much of a long output it left out', async () => {
    prepareSmartDeploy.mockResolvedValue(noTestRunPrep);
    loadConfig.mockResolvedValue({ _projectRoot: '/project', defaultOrg: 'dev', features: { ai: true } });
    const big = JSON.parse(sfFixture('project-deploy-start-dry-run-failed.json'));
    big.result.details.componentFailures = Array.from({ length: 400 }, (_, i) => ({
      componentType: 'ApexClass',
      fullName: `Class${i}`,
      problem: 'Variable does not exist: missingValue',
      problemType: 'Error',
      lineNumber: 3,
      columnNumber: 16,
      success: false,
    }));
    sfPrints(JSON.stringify(big), 1);
    runFixLoop.mockResolvedValue({ ran: false, fixed: false, turns: [] });
    isAiAvailable.mockResolvedValue(true);
    runAiPrompt.mockResolvedValue(null);

    await createProgram().parseAsync([...SMART_CHECK, '--ai-fix', '--agent']);

    const fullLength = runFixLoop.mock.calls[0][0].failureOutput.length;
    expect(fullLength).toBeGreaterThan(12000);
    const [prompt] = runAiPrompt.mock.calls[0];
    expect(prompt).toContain(`[${fullLength - 12000} more characters of the deploy output are not included]`);
  });

  it('U006: a failed validation prints sf\'s reason and the sf project deploy report command for the full detail', async () => {
    prepareSmartDeploy.mockResolvedValue(validatePrep);
    sfPrints(sfFixture('project-deploy-validate-failed.json'), 1);

    await createProgram().parseAsync([...SMART_CHECK, '--prod']);

    expect(printed('error')).toContainEqual(expect.stringContaining('N1FixATest.testA - System.AssertException'));
    expect(printed('info')).toContainEqual(
      expect.stringContaining('sf project deploy report --job-id 0Af000000000002AAA --target-org dev'),
    );
  });

  it("U006: an unknown org prints sf's suggestion", async () => {
    prepareSmartDeploy.mockResolvedValue(validatePrep);
    sfPrints(sfFixture('project-deploy-validate-no-org.json'), 2);

    await createProgram().parseAsync([...SMART_CHECK, '--prod']);

    expect(printed('error')).toContainEqual(expect.stringContaining('No authorization information found'));
    expect(printed('info')).toContain(
      'Try this: It looks like you mistyped the username or alias. Did you mean "<username>"?',
    );
  });

  describe('control characters in what sf reported', () => {
    const RAW = new RegExp(CONTROL_CHARS.source, 'u');
    const DIR = '/example-project/force-app/main/default/classes/';
    const FORGED = '  Validation job: 0Af000000000009AAA';
    const HOSTILE_PATH = `${DIR}\u001b[2J\u001b[H\u001b]0;owned\u0007sub\n${FORGED}/A.cls`;
    const HOSTILE_NAME = `Line\n${FORGED}\r\n  FORGED LINE`;
    const NOT_C0 = 'N\u007f\u009b2J\u2028\u2029\u202e';
    const everyPrinted = () => ['header', 'success', 'error', 'warning', 'info', 'step'].flatMap((level) => printed(level));
    const withEnvelope = (name, change) => {
      const envelope = JSON.parse(sfFixture(name));
      change(envelope);
      return JSON.stringify(envelope);
    };
    const hostileCheck = () =>
      withEnvelope('project-deploy-start-dry-run-succeeded.json', (e) => {
        e.result.files = [
          { fullName: 'A', type: 'ApexClass', state: 'Created', filePath: HOSTILE_PATH },
          { fullName: HOSTILE_NAME, type: 'ApexClass', state: 'Changed', filePath: `${DIR}Cr\rOVERWRITE\u0007.cls` },
        ];
        e.result.deployExtensionResults = [{ type: 'Ext\u001b[31m\u001b]0;t\u0007', status: 'Succeeded' }];
        e.result.notifications = [{ messageCode: NOT_C0, messageText: NOT_C0 }];
      });

    it('U006: a file name and a path with escape sequences, BEL, CR and a newline with a forged line are printed as one visible line each', async () => {
      prepareSmartDeploy.mockResolvedValue(noTestRunPrep);
      sfPrints(hostileCheck(), 0);

      await createProgram().parseAsync(SMART_CHECK);

      const info = printed('info');
      const at = info.indexOf('Validated Source [2]:');
      expect(info.slice(at, at + 3)).toEqual([
        'Validated Source [2]:',
        `  Created ApexClass A (force-app/main/default/classes/\\x1b[2J\\x1b[H\\x1b]0;owned\\x07sub\\n${FORGED}/A.cls)`,
        `  Changed ApexClass Line\\n${FORGED}\\r\\n  FORGED LINE (force-app/main/default/classes/Cr\\rOVERWRITE\\x07.cls)`,
      ]);
      const all = everyPrinted();
      expect(all.length).toBeGreaterThan(8);
      for (const line of all) expect(RAW.test(line), line).toBe(false);
      expect(all.filter((l) => l.trimStart().startsWith('Validation job:'))).toEqual(['Validation job: 0Af000000000004AAA']);
    });

    it('U006: a deploy extension type with an escape is printed in a visible form', async () => {
      prepareSmartDeploy.mockResolvedValue(noTestRunPrep);
      sfPrints(hostileCheck(), 0);

      await createProgram().parseAsync(SMART_CHECK);

      expect(printed('info')).toEqual(expect.arrayContaining(['Deploy extensions [1]:', '  Ext\\x1b[31m\\x1b]0;t\\x07: Succeeded']));
    });

    it('U006: a failure message of several lines is printed line by line, the escape in its second line shown and its later lines indented', async () => {
      prepareSmartDeploy.mockResolvedValue(validatePrep);
      loadConfig.mockResolvedValue({ _projectRoot: '/project', defaultOrg: 'dev', features: { ai: true } });
      runFixLoop.mockResolvedValue({ ran: true, fixed: false, turns: [] });
      const message = `Failed to validate the deployment (0Af000000000002AAA). Due To:\nN1FixATest.testA - boom\u001b[2J\u001b[H\n${FORGED}\r\n\tlast\u0007`;
      sfPrints(
        withEnvelope('project-deploy-validate-failed.json', (e) => {
          e.message = message;
        }),
        1,
      );

      await createProgram().parseAsync([...SMART_CHECK, '--prod', '--ai-fix', '--agent']);

      expect(printed('error')).toEqual([
        'Smart deploy failed.',
        'sf: Failed to validate the deployment (0Af000000000002AAA). Due To:',
        '    N1FixATest.testA - boom\\x1b[2J\\x1b[H',
        '    Validation job: 0Af000000000009AAA',
        '    last\\x07',
      ]);
      const all = everyPrinted();
      for (const line of all) expect(RAW.test(line), line).toBe(false);
      expect(all.filter((l) => l.startsWith('Validation job:'))).toEqual(['Validation job: 0Af000000000002AAA']);
      const { failureOutput } = runFixLoop.mock.calls[0][0];
      expect(failureOutput).toContain('N1FixATest.testA - boom\\x1b[2J\\x1b[H');
      expect(RAW.test(failureOutput.replace(/\n/g, ''))).toBe(false);

      await createProgram().parseAsync([...SMART_CHECK, '--prod', '--json']);
      const [err, { data }] = emitJsonError.mock.calls[0];
      expect(err.message).toBe(
        'Failed to validate the deployment (0Af000000000002AAA). Due To:\nN1FixATest.testA - boom\\x1b[2J\\x1b[H\nValidation job: 0Af000000000009AAA\nlast\\x07',
      );
      expect(data.failure).toBe(err.message);
    });

    it("U006: sf's message and warning are printed behind a label, so a first line that copies sfdt's job line is not taken for it", async () => {
      prepareSmartDeploy.mockResolvedValue(validatePrep);
      sfPrints(
        withEnvelope('project-deploy-validate-failed.json', (e) => {
          e.message = FORGED.trim();
          e.warnings = [FORGED.trim()];
        }),
        1,
      );

      await createProgram().parseAsync([...SMART_CHECK, '--prod']);

      expect(printed('error')).toEqual(['Smart deploy failed.', 'sf: Validation job: 0Af000000000009AAA']);
      expect(printed('warning')).toEqual(['sf warning: Validation job: 0Af000000000009AAA']);
      expect(everyPrinted().filter((line) => line.trimStart().startsWith('Validation job:'))).toEqual(['Validation job: 0Af000000000002AAA']);
    });

    it('U006: --json stdout is still one document that keeps what sf sent in details, and stderr holds no raw control byte', async () => {
      const actual = await vi.importActual('../../src/lib/output.js');
      for (const level of ['header', 'success', 'error', 'warning', 'info', 'step']) print[level].mockImplementation(actual.print[level]);
      emitJson.mockImplementation(actual.emitJson);
      emitJsonError.mockImplementation(actual.emitJsonError);
      withConsoleOnStderr.mockImplementation(actual.withConsoleOnStderr);
      prepareSmartDeploy.mockResolvedValue(noTestRunPrep);
      sfPrints(hostileCheck(), 0, `${SF_STDERR_WARNING}\n\u001b[33mcoloured\u001b[39m \u001b[2Jcleared\u0007\rback`);

      const out = [];
      const err = [];
      const level = chalk.level;
      chalk.level = 0;
      const spies = [
        vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => (out.push(String(chunk)), true)),
        vi.spyOn(process.stderr, 'write').mockImplementation((chunk) => (err.push(String(chunk)), true)),
        vi.spyOn(console, 'error').mockImplementation((...args) => err.push(`${args.join(' ')}\n`)),
        vi.spyOn(console, 'log').mockImplementation((...args) => out.push(`${args.join(' ')}\n`)),
      ];
      try {
        await createProgram().parseAsync([...SMART_CHECK, '--json']);
      } finally {
        for (const spy of spies) spy.mockRestore();
        chalk.level = level;
      }

      const stdout = out.join('');
      const stderr = err.join('');
      const envelope = JSON.parse(stdout);
      expect(stdout.trimStart().startsWith('{') && stdout.trimEnd().endsWith('}')).toBe(true);
      expect(RAW.test(stdout.replace(/\n/g, ''))).toBe(false);
      expect(envelope.result.details.notifications).toEqual([{ code: NOT_C0, message: NOT_C0 }]);
      expect(envelope.result.report.map((l) => l.text)).toContain('  N\\x7f\\x9b2J\\u2028\\u2029\\u202e: N\\x7f\\x9b2J\\u2028\\u2029\\u202e');
      expect(envelope.status).toBe(0);
      expect(envelope.result.details.files.map((f) => [f.name, f.path])).toEqual([
        ['A', HOSTILE_PATH],
        [HOSTILE_NAME, `${DIR}Cr\rOVERWRITE\u0007.cls`],
      ]);
      expect(envelope.result.details.extensions[0].type).toBe('Ext\u001b[31m\u001b]0;t\u0007');
      for (const line of envelope.result.report) expect(RAW.test(line.text), line.text).toBe(false);
      expect(envelope.result.report.map((l) => l.text)).toContain(
        `  Created ApexClass A (force-app/main/default/classes/\\x1b[2J\\x1b[H\\x1b]0;owned\\x07sub\\n${FORGED}/A.cls)`,
      );
      expect(stderr).toContain(`    Created ApexClass A (force-app/main/default/classes/\\x1b[2J\\x1b[H\\x1b]0;owned\\x07sub\\n${FORGED}/A.cls)\n`);
      expect(stderr).toContain(`${SF_STDERR_WARNING}\ncoloured \\x1b[2Jcleared\\x07\\rback\n`);
      expect(stderr.split('\n').length).toBeGreaterThan(8);
      expect(RAW.test(stderr.replace(/\n/g, ''))).toBe(false);
      expect(stderr.split('\n').filter((l) => l.trimStart().startsWith('Validation job:'))).toEqual(['  Validation job: 0Af000000000004AAA']);
    });

    it("U006: sf's own output, replayed for --ai-fix on a real smart deploy, shows a control character instead of passing it on", async () => {
      prepareSmartDeploy.mockResolvedValue(noTestRunPrep);
      loadConfig.mockResolvedValue({ _projectRoot: '/project', defaultOrg: 'dev', features: { ai: true } });
      runFixLoop.mockResolvedValue({ ran: true, fixed: false, turns: [] });
      const human = `Deploying\u001b[2J\u001b]0;owned\u0007\r\n\u001b[31mError\u001b[39m in A\rB\n${FORGED}`;
      const shown = `Deploying\\x1b[2J\\x1b]0;owned\\x07\nError in A\\rB\n${FORGED}`;
      const logged = [];
      const log = vi.spyOn(console, 'log').mockImplementation((...args) => logged.push(args.join(' ')));
      try {
        execa.mockImplementation(async (bin, args) => {
          if (args[0] === 'org') return { exitCode: 0, stdout: SANDBOX_ORG, stderr: '' };
          return { exitCode: 0, stdout: human, stderr: '', all: human };
        });
        await createProgram().parseAsync(['node', 'sfdt', 'deploy', '--smart', '--skip-preflight', '--org', 'dev', '--ai-fix', '--agent']);
        execa.mockImplementation(async (bin, args) => {
          if (args[0] === 'org') return { exitCode: 0, stdout: SANDBOX_ORG, stderr: '' };
          throw Object.assign(new Error('Command failed with exit code 1'), { exitCode: 1, stdout: human, stderr: '', all: human });
        });
        await createProgram().parseAsync(['node', 'sfdt', 'deploy', '--smart', '--skip-preflight', '--org', 'dev', '--ai-fix', '--agent']);
      } finally {
        log.mockRestore();
      }
      expect(execa.mock.calls.filter(([, a]) => a[0] === 'project').every(([, a]) => !a.includes('--json'))).toBe(true);
      expect(logged).toEqual([shown, shown]);
      expect(runFixLoop.mock.calls[0][0].failureOutput).toBe(shown);
    });

    const NUL_STDERR = 'Warning: odd\u0000name \u001b[2J\u001b]0;owned\u0007 \u202egnp.exe\r\nsecond\u0000line\u009b2J';
    const NUL_STDERR_SHOWN = 'Warning: odd\\x00name \\x1b[2J\\x1b]0;owned\\x07 \\u202egnp.exe\nsecond\\x00line\\x9b2J';
    const NUL_ALL = 'Deploying ApexClass Odd\u0000Name \u001b[2J\u001b]0;owned\u0007 \u202egnp.exe\r\n\u001b[31mError\u001b[39m\u0000';
    const NUL_ALL_SHOWN = 'Deploying ApexClass Odd\\x00Name \\x1b[2J\\x1b]0;owned\\x07 \\u202egnp.exe\nError\\x00';
    const AI_CONFIG = { _projectRoot: '/project', defaultOrg: 'dev', features: { ai: true } };
    const SMART_REAL = ['node', 'sfdt', 'deploy', '--smart', '--skip-preflight', '--org', 'dev'];
    const clean = (value) => typeof value === 'string' && !RAW.test(value.replace(/\n/g, ''));
    const PROMPT = `SYSTEM: You are a secure AI assistant.\n\nTARGET ORG: dev\n\nDEPLOYMENT OUTPUT:\nWarning: odd\u0000name \u001b[2J\u0007`;
    const quiet = () => [
      vi.spyOn(process.stderr, 'write').mockImplementation(() => true),
      vi.spyOn(console, 'log').mockImplementation(() => {}),
    ];

    it("U006: --ai-fix hands the AI a failed validation's text with every control character of sf's stderr shown, a NUL included", async () => {
      prepareSmartDeploy.mockResolvedValue(noTestRunPrep);
      loadConfig.mockResolvedValue(AI_CONFIG);
      sfPrints(sfFixture('project-deploy-start-dry-run-failed.json'), 1, NUL_STDERR);
      runFixLoop.mockResolvedValue({ ran: false, fixed: false, turns: [] });
      isAiAvailable.mockResolvedValue(true);
      runAiPrompt.mockResolvedValue(null);
      const spies = quiet();
      try {
        await createProgram().parseAsync([...SMART_CHECK, '--ai-fix', '--agent']);
      } finally {
        for (const spy of spies) spy.mockRestore();
      }

      const { failureOutput } = runFixLoop.mock.calls[0][0];
      expect(failureOutput).toContain('  ApexClass N1FixA: Variable does not exist: missingValue (line 3:16)');
      expect(failureOutput).toContain(NUL_STDERR_SHOWN);
      expect(clean(failureOutput), JSON.stringify(failureOutput)).toBe(true);
      const [prompt] = runAiPrompt.mock.calls[0];
      expect(prompt).toContain(NUL_STDERR_SHOWN);
      expect(clean(prompt), JSON.stringify(prompt)).toBe(true);
      expect(process.exitCode).toBe(1);
    });

    it("U006: --ai-fix hands the AI a failed real deploy's output with every control character shown, a NUL included", async () => {
      prepareSmartDeploy.mockResolvedValue(noTestRunPrep);
      loadConfig.mockResolvedValue(AI_CONFIG);
      runFixLoop.mockResolvedValue({ ran: false, fixed: false, turns: [] });
      isAiAvailable.mockResolvedValue(true);
      runAiPrompt.mockResolvedValue(null);
      const failing = (fields) => {
        execa.mockImplementation(async (bin, args) => {
          if (args[0] === 'org') return { exitCode: 0, stdout: SANDBOX_ORG, stderr: '' };
          throw Object.assign(new Error(`Command failed with exit code 1: sf ${args.join(' ')}\n${NUL_ALL}`), { exitCode: 1, ...fields });
        });
      };
      const spies = quiet();
      try {
        failing({ all: `${NUL_ALL}\n${NUL_STDERR}`, stdout: NUL_ALL, stderr: NUL_STDERR });
        await createProgram().parseAsync([...SMART_REAL, '--ai-fix', '--agent']);
        failing({ stderr: NUL_STDERR });
        await createProgram().parseAsync([...SMART_REAL, '--ai-fix', '--agent']);
        failing({ stdout: NUL_ALL });
        await createProgram().parseAsync([...SMART_REAL, '--ai-fix', '--agent']);
        failing({});
        await createProgram().parseAsync([...SMART_REAL, '--ai-fix', '--agent']);
      } finally {
        for (const spy of spies) spy.mockRestore();
      }

      const given = runFixLoop.mock.calls.map(([params]) => params.failureOutput);
      expect(given).toHaveLength(4);
      expect(given[0]).toBe(`${NUL_ALL_SHOWN}\n${NUL_STDERR_SHOWN}`);
      expect(given[1]).toBe(NUL_STDERR_SHOWN);
      expect(given[2]).toBe(NUL_ALL_SHOWN);
      expect(given[3]).toContain(NUL_ALL_SHOWN);
      for (const text of given) expect(clean(text), JSON.stringify(text)).toBe(true);
      const prompts = runAiPrompt.mock.calls.map(([prompt]) => prompt);
      expect(prompts).toHaveLength(4);
      for (const prompt of prompts) expect(clean(prompt), JSON.stringify(prompt)).toBe(true);
      expect(prompts[0]).toContain(NUL_ALL_SHOWN);
    });

    it("U006: the fix loop's re-validation gives the AI sf's output with every control character shown, passed or failed", async () => {
      prepareSmartDeploy.mockResolvedValue(noTestRunPrep);
      loadConfig.mockResolvedValue(AI_CONFIG);
      sfPrints(sfFixture('project-deploy-start-dry-run-failed.json'), 1);
      runFixLoop.mockResolvedValue({ ran: true, fixed: false, turns: [{ turn: 1, ok: false }] });
      const spies = quiet();
      try {
        await createProgram().parseAsync([...SMART_CHECK, '--ai-fix', '--agent']);
      } finally {
        for (const spy of spies) spy.mockRestore();
      }
      const { validate } = runFixLoop.mock.calls[0][0];

      const rejects = (fields) => execa.mockRejectedValue(Object.assign(new Error(`Command failed\n${NUL_ALL}`), { exitCode: 1, ...fields }));
      rejects({ all: `${NUL_ALL}\n${NUL_STDERR}` });
      expect(await validate()).toEqual({ ok: false, output: `${NUL_ALL_SHOWN}\n${NUL_STDERR_SHOWN}` });
      rejects({ stderr: NUL_STDERR });
      expect(await validate()).toEqual({ ok: false, output: NUL_STDERR_SHOWN });
      rejects({});
      expect(await validate()).toEqual({ ok: false, output: `Command failed\n${NUL_ALL_SHOWN}` });
      execa.mockResolvedValue({ exitCode: 0, all: NUL_ALL });
      expect(await validate()).toEqual({ ok: true, output: NUL_ALL_SHOWN });
      expect(execa.mock.calls.at(-1)[1]).toEqual(expect.arrayContaining(['project', 'deploy', 'start', '--dry-run']));
    });

    it('U006: an error from the AI step of --ai-fix is one short cleaned line, not the prompt, and the deploy keeps its own exit code', async () => {
      prepareSmartDeploy.mockResolvedValue(validatePrep);
      loadConfig.mockResolvedValue(AI_CONFIG);
      const failures = [
        () => runFixLoop.mockRejectedValue(new TypeError(`Arguments cannot contain null bytes ("\\0"): ${PROMPT}`)),
        () => {
          runFixLoop.mockResolvedValue({ ran: false, fixed: false, turns: [] });
          isAiAvailable.mockResolvedValue(true);
          runAiPrompt.mockRejectedValue(
            Object.assign(new Error(`Command failed with ENOENT: claude -p ${PROMPT}\nspawn claude ENOENT`), {
              code: 'ENOENT',
              command: `claude -p ${PROMPT}`,
              originalMessage: 'spawn claude\u001b[2J ENOENT',
            }),
          );
        },
        () => runFixLoop.mockRejectedValue(`${'x'.repeat(5000)}\n${PROMPT}`),
      ];
      const shown = [
        'TypeError: Arguments cannot contain null bytes ("\\0")',
        'Error: spawn claude\\x1b[2J ENOENT',
        `${'x'.repeat(120)}…`,
      ];
      for (const [i, fail] of failures.entries()) {
        vi.clearAllMocks();
        process.exitCode = undefined;
        fail();
        sfPrints(sfFixture('project-deploy-validate-no-org.json'), 2);

        await createProgram().parseAsync([...SMART_CHECK, '--prod', '--ai-fix', '--agent']);

        expect(process.exitCode, `case ${i}`).toBe(2);
        const errors = printed('error');
        expect(errors[0]).toBe('Smart deploy failed.');
        expect(errors.some((line) => /Deployment failed|DEPLOYMENT OUTPUT/.test(line)), errors.join('|')).toBe(false);
        const about = printed('warning').filter((line) => /AI step/.test(line));
        expect(about, `case ${i}`).toEqual([`The AI step of --ai-fix failed (${shown[i]}); the deploy result is unchanged.`]);
        for (const line of [...errors, ...printed('warning'), ...printed('info')]) {
          expect(RAW.test(line), line).toBe(false);
          expect(line).not.toContain('DEPLOYMENT OUTPUT');
        }
        expect(printed('info')).toContain('Try this: It looks like you mistyped the username or alias. Did you mean "<username>"?');
      }
    });

    it('U006: with --json an error from the AI step leaves the envelope its data and the deploy its exit code, and adds a warning', async () => {
      prepareSmartDeploy.mockResolvedValue(validatePrep);
      loadConfig.mockResolvedValue(AI_CONFIG);
      sfPrints(sfFixture('project-deploy-validate-no-org.json'), 2);
      runFixLoop.mockRejectedValue(new TypeError(`Arguments cannot contain null bytes ("\\0"): ${PROMPT}`));

      await createProgram().parseAsync([...SMART_CHECK, '--prod', '--json', '--ai-fix', '--agent', '--tag']);

      expect(emitJson).not.toHaveBeenCalled();
      expect(emitJsonError).toHaveBeenCalledTimes(1);
      const [err, opts] = emitJsonError.mock.calls[0];
      expect(err.name).toBe('Error');
      expect(err.message).toContain('No authorization information found');
      expect(opts.exitCode).toBe(2);
      expect(opts.data).toMatchObject({ ok: false, validation: true, org: 'dev', failure: err.message });
      expect(opts.data.details.actions).toHaveLength(1);
      expect(opts.warnings).toEqual([
        '--tag only applies to the standard manifest deploy — ignored with --smart.',
        'The AI step of --ai-fix failed (TypeError: Arguments cannot contain null bytes ("\\0")); the deploy result is unchanged.',
      ]);
      expect(print.warning).toHaveBeenCalledWith(opts.warnings[1]);
    });

    it('U006: an error message from a child process on the smart path (preflight, git, the PR comment) is printed with its control characters shown', async () => {
      const raw = 'Command failed with exit code 1: bash preflight.sh\n\u001b[2Jcleared\u0007 odd\u0000name\r\n\u001b[31mred\u001b[39m \u202egnp.exe';
      const shownMessage = 'Command failed with exit code 1: bash preflight.sh\n\\x1b[2Jcleared\\x07 odd\\x00name\nred \\u202egnp.exe';
      runScript.mockRejectedValue(Object.assign(new Error(raw), { exitCode: 1 }));
      await createProgram().parseAsync(['node', 'sfdt', 'deploy', '--smart', '--dry-run', '--org', 'dev']);
      expect(printed('error')).toEqual([`Preflight failed — aborting deploy: ${shownMessage}`]);

      vi.clearAllMocks();
      prepareSmartDeploy.mockRejectedValue(new Error(`git diff failed: ${raw}`));
      execa.mockRejectedValue(Object.assign(new Error('no org'), { stdout: '{}' }));
      await createProgram().parseAsync(SMART_CHECK);
      expect(printed('error')).toEqual([`Deployment failed: git diff failed: ${shownMessage}`]);
      expect(process.exitCode).toBe(1);

      vi.clearAllMocks();
      runScript.mockRejectedValue(Object.assign(new Error(raw), { exitCode: 1 }));
      await createProgram().parseAsync(['node', 'sfdt', 'deploy', '--smart', '--dry-run', '--org', 'dev', '--json']);
      const [err, { data }] = emitJsonError.mock.calls[0];
      expect(err.message).toBe(`Preflight failed: ${shownMessage}`);
      expect(data.failure).toBe(err.message);

      vi.clearAllMocks();
      (await import('../../src/lib/org-session.js')).forgetSandboxStatus();
      process.exitCode = undefined;
      prepareSmartDeploy.mockResolvedValue(noTestRunPrep);
      sfPrints(sfFixture('project-deploy-start-dry-run-succeeded.json'), 0, '');
      postHostComment.mockResolvedValue({ ok: false, host: 'github', error: raw });
      await createProgram().parseAsync([...SMART_CHECK, '--pr-comment']);
      expect(printed('warning')).toEqual([`Could not post PR comment: ${shownMessage}`]);
      expect(process.exitCode).toBeUndefined();
    });

    it('U006: a file sf reports without a usable state is listed as Unknown, in the run and in the envelope', async () => {
      prepareSmartDeploy.mockResolvedValue(noTestRunPrep);
      const stdout = withEnvelope('project-deploy-start-dry-run-succeeded.json', (e) => {
        e.result.files = [
          { fullName: 'NoState', type: 'ApexClass', filePath: `${DIR}NoState.cls` },
          { fullName: 'NullState', type: 'ApexClass', state: null, filePath: `${DIR}NullState.cls` },
          { fullName: 'NumberState', type: 'ApexClass', state: 7, filePath: `${DIR}NumberState.cls` },
          { fullName: 'Kept', type: 'ApexClass', state: 'Changed', filePath: `${DIR}Kept.cls` },
        ];
      });
      sfPrints(stdout, 0);

      await createProgram().parseAsync(SMART_CHECK);

      const info = printed('info');
      const at = info.indexOf('Validated Source [4]:');
      expect(at).toBeGreaterThan(-1);
      expect(info.slice(at + 1, at + 5)).toEqual([
        '  Unknown ApexClass NoState (force-app/main/default/classes/NoState.cls)',
        '  Unknown ApexClass NullState (force-app/main/default/classes/NullState.cls)',
        '  Unknown ApexClass NumberState (force-app/main/default/classes/NumberState.cls)',
        '  Changed ApexClass Kept (force-app/main/default/classes/Kept.cls)',
      ]);

      await createProgram().parseAsync([...SMART_CHECK, '--json']);
      const [result] = emitJson.mock.calls[0];
      expect(result.details.files).toHaveLength(4);
      expect(result.details.files[0]).toEqual({ state: null, type: 'ApexClass', name: 'NoState', path: `${DIR}NoState.cls` });
      expect(result.report.map((l) => l.text)).toContain('  Unknown ApexClass NumberState (force-app/main/default/classes/NumberState.cls)');
    });
  });

  it('U176: an unknown org exits with the same code with and without --json, and the envelope says so', async () => {
    const actual = await vi.importActual('../../src/lib/output.js');
    prepareSmartDeploy.mockResolvedValue(validatePrep);
    sfPrints(sfFixture('project-deploy-validate-no-org.json'), 2);

    await createProgram().parseAsync([...SMART_CHECK, '--prod']);
    const humanCode = process.exitCode;
    expect(humanCode).toBe(2);

    process.exitCode = undefined;
    emitJsonError.mockImplementation(actual.emitJsonError);
    const writes = [];
    const write = vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
      writes.push(String(chunk));
      return true;
    });
    try {
      await createProgram().parseAsync([...SMART_CHECK, '--prod', '--json']);
    } finally {
      write.mockRestore();
    }
    const envelope = JSON.parse(writes.join(''));
    expect(process.exitCode).toBe(humanCode);
    expect(envelope.status).toBe(humanCode);
    expect(envelope.exitCode).toBe(humanCode);
    expect(envelope.data.details.actions).toHaveLength(1);
  });

  it('U176: --json with --ai-fix or --ai-deps and no --agent is refused before anything runs', async () => {
    prepareSmartDeploy.mockResolvedValue(noTestRunPrep);
    sfPrints(sfFixture('project-deploy-start-dry-run-failed.json'), 1);

    for (const flag of ['--ai-fix', '--ai-deps']) {
      emitJsonError.mockClear();
      await createProgram().parseAsync([...SMART_CHECK, '--json', flag]);
      expect(emitJsonError).toHaveBeenCalledTimes(1);
      expect(emitJsonError.mock.calls[0][0].message).toMatch(/--agent/);
    }
    expect(prepareSmartDeploy).not.toHaveBeenCalled();
    expect(execa).not.toHaveBeenCalled();
    expect(runAiPrompt).not.toHaveBeenCalled();
  });

  it('U176: --json with --ai-fix and --agent runs the AI non-interactively (its output captured, not on stdout)', async () => {
    prepareSmartDeploy.mockResolvedValue(noTestRunPrep);
    loadConfig.mockResolvedValue({ _projectRoot: '/project', defaultOrg: 'dev', features: { ai: true } });
    sfPrints(sfFixture('project-deploy-start-dry-run-failed.json'), 1);
    runFixLoop.mockResolvedValue({ ran: false, fixed: false, turns: [] });
    isAiAvailable.mockResolvedValue(true);
    runAiPrompt.mockResolvedValue(null);

    await createProgram().parseAsync([...SMART_CHECK, '--json', '--ai-fix', '--agent']);

    expect(runFixLoop).toHaveBeenCalledTimes(1);
    expect(runAiPrompt).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ interactive: false }));
    expect(emitJsonError).toHaveBeenCalledTimes(1);
    expect(emitJsonError.mock.calls[0][0].message).toContain('ApexClass N1FixA');
  });
});

describe('deploy guards', () => {
  it('--json captures the preflight output instead of letting it reach stdout', async () => {
    runScript.mockRejectedValue(new Error('stop here'));
    await createProgram().parseAsync(['node', 'sfdt', 'deploy', '--smart', '--json', '--org', 'dev']);
    expect(runScript).toHaveBeenCalledWith('ops/preflight.sh', expect.any(Object), expect.objectContaining({ captureStdout: true }));
  });

  it('preflight and the deploy script receive the same --org', async () => {
    runScript.mockResolvedValue({ exitCode: 0, stdout: '' });
    await createProgram().parseAsync(['node', 'sfdt', 'deploy', '--org', 'staging']);
    expect(runScript.mock.calls.map(([script, , opts]) => [script, opts.env.SFDT_TARGET_ORG])).toEqual([
      ['ops/preflight.sh', 'staging'],
      ['core/deployment-assistant.sh', 'staging'],
    ]);
  });

  it('explainDeployFailure sends the AI no NUL from raw sf output', async () => {
    isAiAvailable.mockResolvedValue(true);
    await explainDeployFailure({ features: { ai: true } }, { stderr: 'bad\u0000byte' }, { projectRoot: '/project', org: 'dev' });
    const prompt = runAiPrompt.mock.calls[0][0];
    expect(prompt).toMatch(/bad.+byte/);
    expect(prompt).not.toContain('\u0000');
  });
});
