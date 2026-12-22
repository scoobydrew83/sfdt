import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { Command } from 'commander';

// The checks themselves are tested in test/lib/ci-doctor.test.js; here only the
// command's exit code and output are under test, so the runner is stubbed.
vi.mock('../../src/lib/ci-doctor.js', () => ({
  runCiDoctor: vi.fn(),
  formatCiDoctorReport: vi.fn(() => 'report'),
}));
import { runCiDoctor } from '../../src/lib/ci-doctor.js';
import { registerCiCommand } from '../../src/commands/ci.js';

const check = (id, status) => ({ id, name: id, status, detail: `${id} ${status}` });

async function runDoctor(...flags) {
  const program = new Command();
  program.exitOverride();
  registerCiCommand(program);
  await program.parseAsync(['node', 'sfdt', 'ci', 'doctor', ...flags]);
}

describe('sfdt ci doctor — exit code', () => {
  let stdout;
  beforeEach(() => {
    runCiDoctor.mockReset();
    process.exitCode = undefined;
    stdout = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    vi.spyOn(console, 'log').mockImplementation(() => {});
  });
  afterEach(() => {
    process.exitCode = undefined;
    vi.restoreAllMocks();
  });

  it('G02: exits 1 when a check fails', async () => {
    runCiDoctor.mockResolvedValue({ ok: false, results: [check('login-sfdx-url', 'fail')] });
    await runDoctor();
    expect(process.exitCode).toBe(1);
  });

  it('G02: exits 0 when checks only warn, skip or could not complete', async () => {
    runCiDoctor.mockResolvedValue({
      ok: true,
      results: [check('auth-url', 'warn'), check('login-sfdx-url', 'error'), check('jwt-certificate', 'skip')],
    });
    await runDoctor();
    expect(process.exitCode ?? 0).toBe(0);
  });

  it('G02: --json prints the result in the envelope and still exits 1 when a check fails', async () => {
    const report = { ok: false, results: [check('jwt-certificate', 'fail')] };
    runCiDoctor.mockResolvedValue(report);
    await runDoctor('--json');
    const printed = JSON.parse(stdout.mock.calls.map((c) => c[0]).join(''));
    expect(printed).toEqual({ status: 0, result: report, warnings: [] });
    expect(process.exitCode).toBe(1);
  });

  it('G02: an unknown --auth value is a usage error, not a pass', async () => {
    await runDoctor('--auth', 'password', '--json');
    const printed = JSON.parse(stdout.mock.calls.map((c) => c[0]).join(''));
    expect(printed.message).toMatch(/--auth must be one of/);
    expect(process.exitCode).toBeGreaterThan(0);
    expect(runCiDoctor).not.toHaveBeenCalled();
  });
});
