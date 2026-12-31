import { describe, it, expect, vi, beforeEach } from 'vitest';
import { Command } from 'commander';

vi.mock('../../src/lib/config.js', () => ({
  loadConfig: vi.fn(),
}));

vi.mock('../../src/lib/smoke.js', () => ({
  runSmoke: vi.fn(),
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

import { loadConfig } from '../../src/lib/config.js';
import { runSmoke } from '../../src/lib/smoke.js';
import { print } from '../../src/lib/output.js';
import { registerSmokeCommand } from '../../src/commands/smoke.js';

function createProgram() {
  const program = new Command();
  program.exitOverride();
  registerSmokeCommand(program);
  return program;
}

const config = { _projectRoot: '/project', defaultOrg: 'dev', features: {} };

beforeEach(() => {
  vi.resetAllMocks();
  process.exitCode = undefined;
  loadConfig.mockResolvedValue(config);
});

describe('smoke command', () => {
  it('U040: hands --org to the smoke run', async () => {
    runSmoke.mockResolvedValue({ status: 'passed', org: 'uat', failed: 0 });

    await createProgram().parseAsync(['node', 'sfdt', 'smoke', '--org', 'uat']);

    expect(runSmoke).toHaveBeenCalledWith(config, expect.objectContaining({ org: 'uat' }));
    expect(print.success).toHaveBeenCalledWith('Smoke tests passed on uat.');
    expect(process.exitCode).toBeUndefined();
  });

  it('V04: a failed smoke run sets exit code 1', async () => {
    runSmoke.mockResolvedValue({ status: 'failed', org: 'dev', failed: 2 });

    await createProgram().parseAsync(['node', 'sfdt', 'smoke']);

    expect(print.error).toHaveBeenCalledWith('Smoke tests failed on dev: 2 failure(s).');
    expect(process.exitCode).toBe(1);
  });

  it('U039: a skipped smoke run is reported as SKIPPED and never as passed, with exit code 0', async () => {
    runSmoke.mockResolvedValue({ status: 'skipped', org: 'dev', failed: 0 });

    await createProgram().parseAsync(['node', 'sfdt', 'smoke']);

    expect(print.warning).toHaveBeenCalledWith(expect.stringContaining('SKIPPED'));
    expect(print.success).not.toHaveBeenCalled();
    expect(process.exitCode).toBeUndefined();
  });

  it('V04: --dry-run is handed on and reports that nothing changed', async () => {
    runSmoke.mockResolvedValue({ status: 'dry-run', org: 'dev' });

    await createProgram().parseAsync(['node', 'sfdt', 'smoke', '--dry-run']);

    expect(runSmoke).toHaveBeenCalledWith(config, expect.objectContaining({ dryRun: true }));
    expect(print.success).toHaveBeenCalledWith(expect.stringContaining('Dry-run complete'));
  });

  it('sets exitCode 1 on failure', async () => {
    runSmoke.mockRejectedValue(new Error('smoke failed'));

    await createProgram().parseAsync(['node', 'sfdt', 'smoke']);

    expect(print.error).toHaveBeenCalledWith(expect.stringContaining('smoke failed'));
    expect(process.exitCode).toBe(1);
  });
});
