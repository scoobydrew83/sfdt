import { describe, it, expect, vi, beforeEach } from 'vitest';
import { Command } from 'commander';

vi.mock('../../src/lib/org-session.js', () => ({ getOrgId: vi.fn(async () => null) }));
vi.mock('../../src/lib/config.js', () => ({ loadConfig: vi.fn() }));
vi.mock('../../src/lib/monitor-runner.js', async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, runMonitor: vi.fn(), runBackup: vi.fn() };
});
vi.mock('../../src/lib/exit-codes.js', () => ({ resolveExitCode: vi.fn(() => 1) }));
vi.mock('fs-extra', () => ({ default: { ensureDir: vi.fn(), writeJson: vi.fn(), readJson: vi.fn() } }));
vi.mock('ora', () => ({
  default: vi.fn(() => ({
    start: vi.fn().mockReturnThis(),
    succeed: vi.fn().mockReturnThis(),
    fail: vi.fn().mockReturnThis(),
  })),
}));

import { loadConfig } from '../../src/lib/config.js';
import { getOrgId } from '../../src/lib/org-session.js';
import { runMonitor, runBackup } from '../../src/lib/monitor-runner.js';
import fs from 'fs-extra';
import ora from 'ora';
import { registerMonitorCommand } from '../../src/commands/monitor.js';

function createProgram() {
  const program = new Command();
  program.exitOverride();
  registerMonitorCommand(program);
  return program;
}

const mockConfig = { _projectRoot: '/project', defaultOrg: 'dev-org', logDir: '/project/logs' };
const okSnapshot = {
  timestamp: '2026-06-22T00:00:00.000Z',
  org: 'dev-org',
  checks: [{ id: 'limits', title: 'Org limits', status: 'ok', summary: 'fine', findings: [] }],
  summary: { total: 1, ok: 1, warn: 0, fail: 0, error: 0 },
};

beforeEach(() => {
  vi.resetAllMocks();
  process.exitCode = undefined;
  loadConfig.mockResolvedValue(mockConfig);
  runMonitor.mockResolvedValue(okSnapshot);
  runBackup.mockResolvedValue({ id: 'backup', title: 'Metadata backup', status: 'ok', summary: 'done', findings: [], outDir: '/project/backups/x' });
  fs.ensureDir.mockResolvedValue(undefined);
  fs.writeJson.mockResolvedValue(undefined);
});

describe('monitor command', () => {
  it('runs all checks by default and writes a snapshot', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    await createProgram().parseAsync(['node', 'sfdt', 'monitor', 'all']);
    expect(runMonitor).toHaveBeenCalledWith('dev-org', mockConfig, expect.objectContaining({ backup: false }));
    expect(fs.writeJson).toHaveBeenCalledWith('/project/logs/monitor-latest.json', okSnapshot, { spaces: 2 });
  });

  it('passes --backup through to runMonitor', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    await createProgram().parseAsync(['node', 'sfdt', 'monitor', 'all', '--backup']);
    expect(runMonitor).toHaveBeenCalledWith('dev-org', mockConfig, expect.objectContaining({ backup: true }));
  });

  it('runs a single named check', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    await createProgram().parseAsync(['node', 'sfdt', 'monitor', 'limits']);
    expect(runMonitor).toHaveBeenCalledWith('dev-org', mockConfig, expect.objectContaining({ checks: ['limits'] }));
  });

  it('runs the org-info check standalone (release-version reporting path)', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    await createProgram().parseAsync(['node', 'sfdt', 'monitor', 'org-info']);
    expect(runMonitor).toHaveBeenCalledWith('dev-org', mockConfig, expect.objectContaining({ checks: ['org-info'] }));
  });

  it('runs the backup subcommand via runBackup', async () => {
    const writeSpy = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    await createProgram().parseAsync(['node', 'sfdt', 'monitor', 'backup', '--json']);
    expect(runBackup).toHaveBeenCalledWith('dev-org', mockConfig, expect.any(Object));
    writeSpy.mockRestore();
  });

  it('emits JSON to stdout AND persists the snapshot in --json mode', async () => {
    const writeSpy = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    await createProgram().parseAsync(['node', 'sfdt', 'monitor', 'all', '--json']);
    expect(fs.writeJson).toHaveBeenCalled();
    const out = writeSpy.mock.calls.map((c) => c[0]).join('');
    expect(JSON.parse(out)).toMatchObject({ status: 0, result: { org: 'dev-org' } });
    writeSpy.mockRestore();
  });

  it('sets a non-zero exit code when a check fails', async () => {
    runMonitor.mockResolvedValue({ ...okSnapshot, summary: { total: 1, ok: 0, warn: 0, fail: 1, error: 0 } });
    vi.spyOn(console, 'log').mockImplementation(() => {});
    await createProgram().parseAsync(['node', 'sfdt', 'monitor', 'all']);
    expect(process.exitCode).toBe(1);
  });

  it('prints findings (and a truncation line) in the pretty report', async () => {
    const findings = Array.from({ length: 10 }, (_, i) => ({ message: `finding ${i}` }));
    runMonitor.mockResolvedValue({
      ...okSnapshot,
      checks: [{ id: 'errors', title: 'Apex errors', status: 'warn', summary: '10 errors', findings }],
      summary: { total: 1, ok: 0, warn: 1, fail: 0, error: 0 },
    });
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    await createProgram().parseAsync(['node', 'sfdt', 'monitor', 'all']);
    const out = logSpy.mock.calls.map((c) => String(c[0])).join('\n');
    expect(out).toContain('Apex errors');
    expect(out).toContain('+2 more');
    logSpy.mockRestore();
  });

  it('warns on stderr but does not fail the run when the snapshot write fails', async () => {
    fs.writeJson.mockRejectedValue(new Error('EACCES'));
    const errSpy = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    vi.spyOn(console, 'log').mockImplementation(() => {});
    await createProgram().parseAsync(['node', 'sfdt', 'monitor', 'all']);
    expect(errSpy.mock.calls.map((c) => String(c[0])).join('')).toContain('could not write snapshot');
    expect(process.exitCode).toBeUndefined();
    errSpy.mockRestore();
  });

  it('reports a monitor failure as JSON when runMonitor throws', async () => {
    runMonitor.mockRejectedValue(new Error('org unreachable'));
    const writeSpy = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    await createProgram().parseAsync(['node', 'sfdt', 'monitor', 'all', '--json']);
    const out = writeSpy.mock.calls.map((c) => c[0]).join('');
    expect(JSON.parse(out)).toMatchObject({ status: 1, message: 'org unreachable' });
    writeSpy.mockRestore();
  });

  it('errors when no org is configured (pretty mode)', async () => {
    loadConfig.mockResolvedValue({ _projectRoot: '/project' });
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    await createProgram().parseAsync(['node', 'sfdt', 'monitor', 'all']);
    expect(errSpy).toHaveBeenCalledWith(expect.stringContaining('No org specified'));
    expect(process.exitCode).toBe(1);
    errSpy.mockRestore();
  });
});

describe('monitor backup', () => {
  it('sets exit code 1 and shows the summary when the backup returns an error status', async () => {
    runBackup.mockResolvedValue({ id: 'backup', title: 'Metadata backup', status: 'error', summary: 'auth failed', findings: [] });
    const writeSpy = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    await createProgram().parseAsync(['node', 'sfdt', 'monitor', 'backup', '--json']);
    expect(process.exitCode).toBe(1);
    const out = writeSpy.mock.calls.map((c) => c[0]).join('');
    expect(JSON.parse(out)).toEqual({
      status: 1,
      result: { id: 'backup', title: 'Metadata backup', status: 'error', summary: 'auth failed', findings: [] },
      warnings: [],
    });
    writeSpy.mockRestore();
  });

  it('U116: --json for a backup that is ok or a warning prints status 0 and leaves the exit code alone', async () => {
    for (const status of ['ok', 'warn']) {
      runBackup.mockResolvedValue({ id: 'backup', title: 'Metadata backup', status, summary: 'done', findings: [] });
      const writeSpy = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
      await createProgram().parseAsync(['node', 'sfdt', 'monitor', 'backup', '--json']);
      const out = writeSpy.mock.calls.map((c) => c[0]).join('');
      writeSpy.mockRestore();
      expect(JSON.parse(out)).toMatchObject({ status: 0, result: { status } });
      expect(process.exitCode).toBeUndefined();
    }
  });

  it('reports a thrown backup failure as JSON', async () => {
    runBackup.mockRejectedValue(new Error('retrieve crashed'));
    const writeSpy = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    await createProgram().parseAsync(['node', 'sfdt', 'monitor', 'backup', '--json']);
    const out = writeSpy.mock.calls.map((c) => c[0]).join('');
    expect(JSON.parse(out)).toMatchObject({ status: 1, message: 'retrieve crashed' });
    writeSpy.mockRestore();
  });

  it('reports a backup failure on stderr in pretty mode', async () => {
    runBackup.mockRejectedValue(new Error('retrieve crashed'));
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    await createProgram().parseAsync(['node', 'sfdt', 'monitor', 'backup']);
    expect(errSpy).toHaveBeenCalledWith(expect.stringContaining('retrieve crashed'));
    expect(process.exitCode).toBe(1);
    errSpy.mockRestore();
  });

  it('errors when no org is configured for backup', async () => {
    loadConfig.mockResolvedValue({ _projectRoot: '/project' });
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    await createProgram().parseAsync(['node', 'sfdt', 'monitor', 'backup']);
    expect(errSpy).toHaveBeenCalledWith(expect.stringContaining('No org specified'));
    expect(process.exitCode).toBe(1);
    errSpy.mockRestore();
  });
});

describe('G12: record growth compares with the previous snapshot', () => {
  it('G12: passes the previous snapshot\'s record counts for the same org to the record-counts check', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    getOrgId.mockResolvedValue('00D000000000001AAA');
    fs.readJson.mockResolvedValue({
      org: 'dev-org',
      orgId: '00D000000000001AAA',
      timestamp: '2026-12-01T00:00:00.000Z',
      checks: [{ id: 'record-counts', status: 'ok', counts: { Account: 10 } }],
    });
    await createProgram().parseAsync(['node', 'sfdt', 'monitor', 'all']);
    expect(fs.readJson).toHaveBeenCalledWith('/project/logs/monitor-latest.json');
    const params = runMonitor.mock.calls[0][2].params;
    expect(params['record-counts']).toEqual({
      warnPercent: 25,
      minRecords: 10000,
      previous: { timestamp: '2026-12-01T00:00:00.000Z', counts: { Account: 10 } },
    });
  });

  it('G12: a snapshot of another org behind the same alias is not used as the baseline', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    getOrgId.mockResolvedValue('00D000000000002AAA');
    fs.readJson.mockResolvedValue({
      org: 'dev-org',
      orgId: '00D000000000001AAA',
      timestamp: '2026-12-01T00:00:00.000Z',
      checks: [{ id: 'record-counts', status: 'ok', counts: { Account: 150000 } }],
    });
    await createProgram().parseAsync(['node', 'sfdt', 'monitor', 'record-counts']);
    expect(runMonitor.mock.calls[0][2].params['record-counts'].previous).toBeUndefined();
    expect(fs.writeJson.mock.calls[0][1].orgId).toBe('00D000000000002AAA');
  });

  it('G12: a missing or unreadable previous snapshot does not fail the run', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    fs.readJson.mockRejectedValue(Object.assign(new Error('ENOENT'), { code: 'ENOENT' }));
    await createProgram().parseAsync(['node', 'sfdt', 'monitor', 'all']);
    expect(runMonitor.mock.calls[0][2].params['record-counts'].previous).toBeUndefined();
    expect(process.exitCode).toBeUndefined();
  });

  it('G12: monitor has apex-compile and record-counts subcommands', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    await createProgram().parseAsync(['node', 'sfdt', 'monitor', 'apex-compile']);
    expect(runMonitor).toHaveBeenCalledWith('dev-org', mockConfig, expect.objectContaining({ checks: ['apex-compile'] }));
  });
});

describe('monitor guards', () => {
  beforeEach(() => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
  });

  it('exits 1 when a check errored', async () => {
    runMonitor.mockResolvedValue({ ...okSnapshot, summary: { total: 1, ok: 0, warn: 0, fail: 0, error: 1 } });
    await createProgram().parseAsync(['node', 'sfdt', 'monitor', 'all']);
    expect(process.exitCode).toBe(1);
  });

  it('shows why a backup failed', async () => {
    const spinner = { start: vi.fn().mockReturnThis(), succeed: vi.fn(), warn: vi.fn(), fail: vi.fn() };
    ora.mockReturnValueOnce(spinner);
    runBackup.mockResolvedValue({ id: 'backup', status: 'error', summary: 'auth failed', findings: [] });
    await createProgram().parseAsync(['node', 'sfdt', 'monitor', 'backup']);
    expect(spinner.fail).toHaveBeenCalledWith('auth failed');
  });
});
