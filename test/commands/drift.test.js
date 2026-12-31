import { describe, it, expect, vi, beforeEach } from 'vitest';
import { Command } from 'commander';

vi.mock('../../src/lib/config.js', () => ({
  loadConfig: vi.fn(),
}));

vi.mock('../../src/lib/script-runner.js', () => ({
  runScript: vi.fn(),
}));

vi.mock('../../src/lib/output.js', async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    print: {
      header: vi.fn(),
      success: vi.fn(),
      error: vi.fn(),
      warning: vi.fn(),
      info: vi.fn(),
      step: vi.fn(),
    },
  };
});

vi.mock('fs-extra', () => ({
  default: {
    readJson: vi.fn(),
    pathExists: vi.fn().mockResolvedValue(true),
  },
}));

import { loadConfig } from '../../src/lib/config.js';
import { runScript } from '../../src/lib/script-runner.js';
import { print } from '../../src/lib/output.js';
import fs from 'fs-extra';
import { registerDriftCommand } from '../../src/commands/drift.js';

function createProgram() {
  const program = new Command();
  program.exitOverride();
  registerDriftCommand(program);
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
  fs.readJson.mockResolvedValue({});
  fs.pathExists.mockResolvedValue(true);
});

describe('drift command', () => {
  it('uses defaultOrg when no --org flag', async () => {
    runScript.mockResolvedValue({ exitCode: 0 });

    await createProgram().parseAsync(['node', 'sfdt', 'drift']);

    expect(runScript).toHaveBeenCalledWith(
      'ops/drift.sh',
      expect.any(Object),
      expect.objectContaining({ env: { SFDT_TARGET_ORG: 'dev', SFDT_DRIFT_DIRECTION: 'pull' } }),
    );
  });

  it('uses --org flag when provided', async () => {
    runScript.mockResolvedValue({ exitCode: 0 });

    await createProgram().parseAsync(['node', 'sfdt', 'drift', '--org', 'prod']);

    expect(runScript).toHaveBeenCalledWith(
      'ops/drift.sh',
      expect.any(Object),
      expect.objectContaining({ env: { SFDT_TARGET_ORG: 'prod', SFDT_DRIFT_DIRECTION: 'pull' } }),
    );
  });

  it('sets exitCode 1 on failure', async () => {
    runScript.mockRejectedValue(new Error('drift failed'));

    await createProgram().parseAsync(['node', 'sfdt', 'drift']);

    expect(print.error).toHaveBeenCalledWith(expect.stringContaining('drift failed'));
    expect(process.exitCode).toBe(1);
  });

  describe('--json flag', () => {
    it('suppresses print calls when --json is active', async () => {
      runScript.mockResolvedValue({ exitCode: 0, stdout: '' });
      fs.readJson.mockResolvedValue({ status: 'PASS', components: [] });

      await createProgram().parseAsync(['node', 'sfdt', 'drift', '--json']);

      expect(print.header).not.toHaveBeenCalled();
      expect(print.success).not.toHaveBeenCalled();
    });

    it('writes standardized JSON to stdout when --json succeeds', async () => {
      const logFile = { timestamp: '2026-05-12T00:00:00.000Z', data: { status: 'drift', components: ['Foo__c'] } };
      runScript.mockResolvedValue({ exitCode: 0, stdout: '' });
      fs.readJson.mockResolvedValue(logFile);
      const writeSpy = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);

      await createProgram().parseAsync(['node', 'sfdt', 'drift', '--json']);

      const written = JSON.parse(writeSpy.mock.calls.map((c) => c[0]).join(''));
      expect(written).toMatchObject({
        status: 0,
        result: {
          org: 'dev',
          driftStatus: 'drift',
          components: ['Foo__c'],
        },
      });
      writeSpy.mockRestore();
    });

    it('falls back to top-level fields when log file has no data envelope', async () => {
      const logFile = { status: 'clean', components: [] };
      runScript.mockResolvedValue({ exitCode: 0, stdout: '' });
      fs.readJson.mockResolvedValue(logFile);
      const writeSpy = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);

      await createProgram().parseAsync(['node', 'sfdt', 'drift', '--json']);

      const written = JSON.parse(writeSpy.mock.calls.map((c) => c[0]).join(''));
      expect(written).toMatchObject({ status: 0, result: { driftStatus: 'clean', components: [] } });
      writeSpy.mockRestore();
    });

    it('emits error JSON when drift log cannot be read after script success', async () => {
      runScript.mockResolvedValue({ exitCode: 0 });
      fs.readJson.mockRejectedValue(new Error('ENOENT: drift-latest.json not found'));
      const writeSpy = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);

      await createProgram().parseAsync(['node', 'sfdt', 'drift', '--json']);

      expect(process.exitCode).toBe(1);
      const written = JSON.parse(writeSpy.mock.calls.map((c) => c[0]).join(''));
      expect(written).toMatchObject({ status: 1, message: expect.stringContaining('ENOENT') });
      writeSpy.mockRestore();
    });

    it('emits error JSON and sets exitCode on script failure with --json', async () => {
      const err = new Error('drift failed');
      err.exitCode = 1;
      runScript.mockRejectedValue(err);
      const writeSpy = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);

      await createProgram().parseAsync(['node', 'sfdt', 'drift', '--json']);

      expect(process.exitCode).toBe(1);
      const written = writeSpy.mock.calls.map((c) => c[0]).join('');
      expect(JSON.parse(written)).toMatchObject({ status: 1, message: 'drift failed' });
      writeSpy.mockRestore();
    });
  });
});

describe('drift direction and --fail-on-drift', () => {
  const snapshot = (status, components = []) => ({ timestamp: '2026-12-30T00:00:00Z', data: { status, direction: 'pull', comparedBy: 'content', components } });
  const NOT_COMPARED = { name: 'Sales/', type: 'Report', drift: 'Not compared', reason: 'a folder' };
  const MODIFIED = { name: 'Changed', type: 'ApexClass', drift: 'Modified' };
  const jsonOf = async (args) => {
    const out = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    await createProgram().parseAsync(['node', 'sfdt', 'drift', '--json', ...args]);
    const written = JSON.parse(out.mock.calls.map((c) => c[0]).join(''));
    out.mockRestore();
    return written;
  };

  beforeEach(() => runScript.mockResolvedValue({ exitCode: 0 }));

  it('U023: --direction deploy reaches the script, and another direction is refused before anything runs', async () => {
    fs.readJson.mockResolvedValue(snapshot('clean'));
    await createProgram().parseAsync(['node', 'sfdt', 'drift', '--direction', 'deploy']);
    expect(runScript).toHaveBeenCalledWith('ops/drift.sh', expect.any(Object), expect.objectContaining({ env: { SFDT_TARGET_ORG: 'dev', SFDT_DRIFT_DIRECTION: 'deploy' } }));

    runScript.mockClear();
    await createProgram().parseAsync(['node', 'sfdt', 'drift', '--direction', 'sideways']);
    expect(runScript).not.toHaveBeenCalled();
    expect(print.error).toHaveBeenCalledWith(expect.stringContaining('use pull or deploy'));
    expect(process.exitCode).toBe(1);
  });

  it('U023: without --fail-on-drift drift does not change the exit code', async () => {
    fs.readJson.mockResolvedValue(snapshot('drift', [MODIFIED]));
    await createProgram().parseAsync(['node', 'sfdt', 'drift']);
    expect(process.exitCode).toBeUndefined();

    expect((await jsonOf([])).status).toBe(0);
    expect(process.exitCode).toBeUndefined();
  });

  it('U023: --fail-on-drift exits 1 on drift and says how many components differ', async () => {
    fs.readJson.mockResolvedValue(snapshot('drift', [MODIFIED, NOT_COMPARED]));
    await createProgram().parseAsync(['node', 'sfdt', 'drift', '--fail-on-drift']);
    expect(process.exitCode).toBe(1);
    expect(print.error).toHaveBeenCalledWith(expect.stringMatching(/1 component\(s\) differ/));

    process.exitCode = undefined;
    const written = await jsonOf(['--fail-on-drift']);
    expect(written).toMatchObject({ status: 1, result: { driftStatus: 'drift', notCompared: 1 } });
    expect(process.exitCode).toBe(1);
  });

  it('U023: --fail-on-drift exits 0 on a clean result', async () => {
    fs.readJson.mockResolvedValue(snapshot('clean'));
    await createProgram().parseAsync(['node', 'sfdt', 'drift', '--fail-on-drift']);
    expect(process.exitCode).toBeUndefined();
    expect(print.warning).not.toHaveBeenCalled();
  });

  it('U024: --fail-on-drift does not fail on an incomplete result, and says that it is not a clean one', async () => {
    fs.readJson.mockResolvedValue(snapshot('incomplete', [NOT_COMPARED]));
    await createProgram().parseAsync(['node', 'sfdt', 'drift', '--fail-on-drift']);
    expect(process.exitCode).toBeUndefined();
    expect(print.warning).toHaveBeenCalledWith(expect.stringMatching(/1 component\(s\) were not compared/));
    expect(print.success).not.toHaveBeenCalledWith(expect.stringMatching(/no drift/i));

    const written = await jsonOf(['--fail-on-drift']);
    expect(written).toMatchObject({ status: 0, result: { driftStatus: 'incomplete', notCompared: 1, direction: 'pull', comparedBy: 'content', components: [NOT_COMPARED] } });
  });

  it('U024: a run that left no snapshot is an error, never in sync', async () => {
    fs.pathExists.mockResolvedValue(false);
    const written = await jsonOf([]);
    expect(written.status).toBe(1);
    expect(written.message).toMatch(/drift is unknown/);
    expect(JSON.stringify(written)).not.toContain('in_sync');

    process.exitCode = undefined;
    await createProgram().parseAsync(['node', 'sfdt', 'drift', '--fail-on-drift']);
    expect(process.exitCode).toBe(1);
  });
});

describe('drift guards', () => {
  it('--json captures the script output instead of letting it reach stdout', async () => {
    runScript.mockResolvedValue({ exitCode: 0 });
    const out = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    await createProgram().parseAsync(['node', 'sfdt', 'drift', '--json']);
    out.mockRestore();
    expect(runScript).toHaveBeenCalledWith('ops/drift.sh', expect.any(Object), expect.objectContaining({ capture: true }));
  });
});
