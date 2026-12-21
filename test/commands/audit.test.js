import { describe, it, expect, vi, beforeEach } from 'vitest';
import { Command } from 'commander';

vi.mock('../../src/lib/org-session.js', () => ({ getOrgId: vi.fn(async () => null) }));
vi.mock('../../src/lib/config.js', () => ({ loadConfig: vi.fn() }));
vi.mock('../../src/lib/audit-runner.js', async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, runAudit: vi.fn() };
});
vi.mock('../../src/lib/callermap-runner.js', async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, runCallermapProbe: vi.fn() };
});
vi.mock('../../src/lib/exit-codes.js', () => ({ resolveExitCode: vi.fn(() => 1) }));
vi.mock('fs-extra', () => ({ default: { ensureDir: vi.fn(), writeJson: vi.fn() } }));
vi.mock('ora', () => ({
  default: vi.fn(() => ({
    start: vi.fn().mockReturnThis(),
    succeed: vi.fn().mockReturnThis(),
    fail: vi.fn().mockReturnThis(),
  })),
}));

import { loadConfig } from '../../src/lib/config.js';
import { getOrgId } from '../../src/lib/org-session.js';
import { runAudit } from '../../src/lib/audit-runner.js';
import { runCallermapProbe } from '../../src/lib/callermap-runner.js';
import fs from 'fs-extra';
import { registerAuditCommand } from '../../src/commands/audit.js';

function createProgram() {
  const program = new Command();
  program.exitOverride();
  registerAuditCommand(program);
  return program;
}

const mockConfig = { _projectRoot: '/project', defaultOrg: 'dev-org', logDir: '/project/logs' };
const okSnapshot = {
  timestamp: '2026-06-22T00:00:00.000Z',
  org: 'dev-org',
  checks: [{ id: 'licenses', title: 'License usage', status: 'ok', summary: 'fine', findings: [] }],
  summary: { total: 1, ok: 1, warn: 0, fail: 0, error: 0 },
};

beforeEach(() => {
  vi.resetAllMocks();
  process.exitCode = undefined;
  loadConfig.mockResolvedValue(mockConfig);
  runAudit.mockResolvedValue(okSnapshot);
  fs.ensureDir.mockResolvedValue(undefined);
  fs.writeJson.mockResolvedValue(undefined);
});

describe('audit command', () => {
  it('runs all checks by default and writes a snapshot', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    await createProgram().parseAsync(['node', 'sfdt', 'audit', 'all']);
    expect(runAudit).toHaveBeenCalledWith('dev-org', expect.objectContaining({ checks: expect.any(Array) }));
    expect(fs.writeJson).toHaveBeenCalledWith('/project/logs/audit-latest.json', okSnapshot, { spaces: 2 });
  });

  it('stamps the org ID on the snapshot so other surfaces can refuse a different org', async () => {
    getOrgId.mockResolvedValue('00D000000000001AAA');
    vi.spyOn(console, 'log').mockImplementation(() => {});
    await createProgram().parseAsync(['node', 'sfdt', 'audit', 'all']);
    expect(getOrgId).toHaveBeenCalledWith('dev-org');
    expect(fs.writeJson).toHaveBeenCalledWith(
      '/project/logs/audit-latest.json',
      { ...okSnapshot, orgId: '00D000000000001AAA' },
      { spaces: 2 },
    );
  });

  it('runs a single named check', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    await createProgram().parseAsync(['node', 'sfdt', 'audit', 'mfa']);
    expect(runAudit).toHaveBeenCalledWith('dev-org', expect.objectContaining({ checks: ['mfa'] }));
  });

  it('registers the mfa-readiness subcommand', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    await createProgram().parseAsync(['node', 'sfdt', 'audit', 'mfa-readiness']);
    expect(runAudit).toHaveBeenCalledWith('dev-org', expect.objectContaining({ checks: ['mfa-readiness'] }));
  });

  it('registers the soap-logins subcommand and passes the configured lookback', async () => {
    loadConfig.mockResolvedValue({ ...mockConfig, audit: { soapLoginLookbackDays: 60 } });
    vi.spyOn(console, 'log').mockImplementation(() => {});
    await createProgram().parseAsync(['node', 'sfdt', 'audit', 'soap-logins']);
    expect(runAudit).toHaveBeenCalledWith('dev-org', expect.objectContaining({
      checks: ['soap-logins'],
      params: expect.objectContaining({ 'soap-logins': { lookbackDays: 60 } }),
    }));
  });

  it('defaults the soap-logins lookback from AUDIT_DEFAULTS when unconfigured', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    await createProgram().parseAsync(['node', 'sfdt', 'audit', 'soap-logins']);
    expect(runAudit).toHaveBeenCalledWith('dev-org', expect.objectContaining({
      params: expect.objectContaining({ 'soap-logins': { lookbackDays: 30 } }),
    }));
  });

  it('U111: registers the oauth-flows subcommand and passes the configured lookback', async () => {
    loadConfig.mockResolvedValue({ ...mockConfig, audit: { oauthFlowLookbackDays: 14 } });
    vi.spyOn(console, 'log').mockImplementation(() => {});
    await createProgram().parseAsync(['node', 'sfdt', 'audit', 'oauth-flows']);
    expect(runAudit).toHaveBeenCalledWith('dev-org', expect.objectContaining({
      checks: ['oauth-flows'],
      params: expect.objectContaining({ 'oauth-flows': { lookbackDays: 14 } }),
    }));
  });

  it('uses --org override', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    await createProgram().parseAsync(['node', 'sfdt', 'audit', 'all', '--org', 'staging']);
    expect(runAudit).toHaveBeenCalledWith('staging', expect.any(Object));
  });

  it('emits JSON to stdout AND persists the snapshot in --json mode', async () => {
    const writeSpy = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    await createProgram().parseAsync(['node', 'sfdt', 'audit', 'all', '--json']);
    // The snapshot must be written even in --json mode — the GUI/bridge read it.
    expect(fs.writeJson).toHaveBeenCalled();
    const out = writeSpy.mock.calls.map((c) => c[0]).join('');
    expect(JSON.parse(out)).toMatchObject({ status: 0, result: { org: 'dev-org', summary: { ok: 1 } } });
    writeSpy.mockRestore();
  });

  it('sets a non-zero exit code when a check fails', async () => {
    runAudit.mockResolvedValue({ ...okSnapshot, summary: { total: 1, ok: 0, warn: 0, fail: 1, error: 0 } });
    vi.spyOn(console, 'log').mockImplementation(() => {});
    await createProgram().parseAsync(['node', 'sfdt', 'audit', 'all']);
    expect(process.exitCode).toBe(1);
  });

  it('sets a non-zero exit code when a check errors (e.g. unreachable org)', async () => {
    runAudit.mockResolvedValue({ ...okSnapshot, summary: { total: 1, ok: 0, warn: 0, fail: 0, error: 1 } });
    vi.spyOn(console, 'log').mockImplementation(() => {});
    await createProgram().parseAsync(['node', 'sfdt', 'audit', 'all']);
    expect(process.exitCode).toBe(1);
  });

  it('emits error JSON when no org is configured', async () => {
    loadConfig.mockResolvedValue({ _projectRoot: '/project' });
    const writeSpy = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    await createProgram().parseAsync(['node', 'sfdt', 'audit', 'all', '--json']);
    const out = writeSpy.mock.calls.map((c) => c[0]).join('');
    expect(JSON.parse(out)).toMatchObject({ status: 1 });
    writeSpy.mockRestore();
  });

  it('reports a failed audit on stderr in non-json mode', async () => {
    runAudit.mockRejectedValue(new Error('org unreachable'));
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    await createProgram().parseAsync(['node', 'sfdt', 'audit', 'all']);
    expect(errSpy).toHaveBeenCalledWith(expect.stringContaining('org unreachable'));
    expect(process.exitCode).toBe(1);
    errSpy.mockRestore();
  });

  it('warns but does not fail when the snapshot cannot be written', async () => {
    fs.writeJson.mockRejectedValue(new Error('disk full'));
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const stderrSpy = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    await createProgram().parseAsync(['node', 'sfdt', 'audit', 'all']);
    const out = stderrSpy.mock.calls.map((c) => c[0]).join('');
    expect(out).toContain('could not write snapshot');
    expect(out).toContain('disk full');
    // A write failure must not flip the exit code for an otherwise-ok audit.
    expect(process.exitCode).toBeUndefined();
    stderrSpy.mockRestore();
  });

  it('falls back to <root>/logs when logDir is unset', async () => {
    loadConfig.mockResolvedValue({ _projectRoot: '/project', defaultOrg: 'dev-org' });
    vi.spyOn(console, 'log').mockImplementation(() => {});
    await createProgram().parseAsync(['node', 'sfdt', 'audit', 'all']);
    expect(fs.writeJson).toHaveBeenCalledWith(
      '/project/logs/audit-latest.json',
      expect.any(Object),
      { spaces: 2 },
    );
  });

  it('renders findings, truncates past 10, and handles an unknown status', async () => {
    const findings = Array.from({ length: 12 }, (_, i) => ({ username: `u${i}@x.com` }));
    runAudit.mockResolvedValue({
      ...okSnapshot,
      checks: [{ id: 'mfa', title: 'MFA', status: 'mystery', summary: 's', findings }],
    });
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    await createProgram().parseAsync(['node', 'sfdt', 'audit', 'all']);
    const out = logSpy.mock.calls.map((c) => c[0]).join('\n');
    expect(out).toContain('u0@x.com');
    expect(out).toContain('+2 more');
    expect(out).toContain('MYSTERY');
    logSpy.mockRestore();
  });
});

describe('audit callermap', () => {
  const probe = {
    probe: true,
    timestamp: '2026-11-03T00:00:00.000Z',
    org: 'dev-org',
    lookbackDays: 30,
    sources: [
      { id: 'login-history', object: 'LoginHistory', purpose: 'p', status: 'readable', fieldsReadable: ['UserId'], fieldsMissing: [], stats: { rows: 3, apiTypes: { REST: 2 } } },
      { id: 'oauth-tokens', object: 'OauthToken', purpose: 'p', status: 'unreadable', fieldsReadable: [], fieldsMissing: [], error: 'INSUFFICIENT_ACCESS', stats: null },
    ],
    appNaming: { verdict: 'partly', heuristic: true, signals: ['x'] },
    summary: { total: 2, readable: 1, partial: 0, unreadable: 1 },
  };

  it('runs the probe read-only and writes nothing to disk', async () => {
    runCallermapProbe.mockResolvedValue(probe);
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    await createProgram().parseAsync(['node', 'sfdt', 'audit', 'callermap', '--probe']);
    expect(runCallermapProbe).toHaveBeenCalledWith('dev-org', { lookbackDays: 30 });
    expect(fs.writeJson).not.toHaveBeenCalled();
    expect(log.mock.calls.flat().join('\n')).toContain('Can the data name the calling app? partly');
    expect(process.exitCode).toBeUndefined();
  });

  it('emits the probe as a JSON envelope', async () => {
    runCallermapProbe.mockResolvedValue(probe);
    const write = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    await createProgram().parseAsync(['node', 'sfdt', 'audit', 'callermap', '--probe', '--json', '--org', 'sbx', '--days', '7']);
    expect(runCallermapProbe).toHaveBeenCalledWith('sbx', { lookbackDays: 7 });
    const out = JSON.parse(write.mock.calls.map((c) => c[0]).join(''));
    expect(out).toMatchObject({ status: 0, result: { probe: true, summary: { unreadable: 1 } } });
    write.mockRestore();
  });

  it('exits non-zero when no source is readable (auth or connection problem)', async () => {
    runCallermapProbe.mockResolvedValue({ ...probe, summary: { total: 2, readable: 0, partial: 0, unreadable: 2 } });
    vi.spyOn(console, 'log').mockImplementation(() => {});
    await createProgram().parseAsync(['node', 'sfdt', 'audit', 'callermap', '--probe']);
    expect(process.exitCode).toBe(1);
  });

  it('emits an error envelope with the probe as data when no source is readable in --json mode', async () => {
    const empty = { ...probe, summary: { total: 2, readable: 0, partial: 0, unreadable: 2 } };
    runCallermapProbe.mockResolvedValue(empty);
    const write = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    await createProgram().parseAsync(['node', 'sfdt', 'audit', 'callermap', '--probe', '--json']);
    const out = JSON.parse(write.mock.calls.map((c) => c[0]).join(''));
    write.mockRestore();
    expect(out.status).not.toBe(0);
    expect(out.message).toContain('No caller data source was readable');
    expect(out.data).toMatchObject({ probe: true, summary: { readable: 0 } });
    expect(process.exitCode).toBe(1);
  });

  it('refuses to run without --probe until the full scan exists', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await createProgram().parseAsync(['node', 'sfdt', 'audit', 'callermap']);
    expect(runCallermapProbe).not.toHaveBeenCalled();
    expect(process.exitCode).toBe(1);
  });

  it('rejects a --days value that is not a plain whole number', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    await createProgram().parseAsync(['node', 'sfdt', 'audit', 'callermap', '--probe', '--days', '1e1']);
    expect(runCallermapProbe).not.toHaveBeenCalled();
    expect(err.mock.calls.flat().join(' ')).toContain('--days must be');
  });

  it('rejects an out-of-range --days', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    await createProgram().parseAsync(['node', 'sfdt', 'audit', 'callermap', '--probe', '--days', '400']);
    expect(runCallermapProbe).not.toHaveBeenCalled();
    expect(err.mock.calls.flat().join(' ')).toContain('--days must be');
  });
});

describe('audit retirements', () => {
  const exposedSnapshot = {
    org: 'dev-org',
    checks: [
      { id: 'oauth-flows', title: 'OAuth', status: 'warn', summary: 'found', findings: [{ flow: 'username-password', userId: 'u1' }], complete: true },
      { id: 'soap-logins', title: 'SOAP', status: 'ok', summary: 'none', findings: [], complete: true },
    ],
    summary: { total: 2, ok: 1, warn: 1, fail: 0, error: 0 },
  };

  it('G01: runs the radar against the default org and emits a JSON report', async () => {
    runAudit.mockResolvedValue(exposedSnapshot);
    const writeSpy = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    await createProgram().parseAsync(['node', 'sfdt', 'audit', 'retirements', '--json']);
    const out = JSON.parse(writeSpy.mock.calls.map((c) => c[0]).join(''));
    writeSpy.mockRestore();
    expect(runAudit).toHaveBeenCalledWith('dev-org', expect.objectContaining({ checks: ['oauth-flows', 'soap-logins'] }));
    expect(out.status).toBe(0);
    const up = out.result.entries.find((e) => e.id === 'oauth-username-password-flow');
    expect(up.exposure.orgs[0]).toMatchObject({ org: 'dev-org', exposure: 'exposed' });
    expect(typeof up.daysLeft).toBe('number');
    // Without --fail-within an exposed entry does not change the exit code.
    expect(process.exitCode).toBeUndefined();
  });

  it('G01: --fail-within exits non-zero when an exposed entry is that close', async () => {
    runAudit.mockResolvedValue(exposedSnapshot);
    vi.spyOn(console, 'log').mockImplementation(() => {});
    await createProgram().parseAsync(['node', 'sfdt', 'audit', 'retirements', '--fail-within', '3650']);
    expect(process.exitCode).toBe(1);
  });

  it('G01: --fail-within stays zero when nothing exposed is that close', async () => {
    runAudit.mockResolvedValue({ ...exposedSnapshot, checks: exposedSnapshot.checks.map((c) => ({ ...c, status: 'ok', findings: [] })) });
    vi.spyOn(console, 'log').mockImplementation(() => {});
    await createProgram().parseAsync(['node', 'sfdt', 'audit', 'retirements', '--fail-within', '3650']);
    expect(process.exitCode).toBeUndefined();
  });

  it('G01: accepts several --org values and --repo-only skips the orgs', async () => {
    runAudit.mockResolvedValue(exposedSnapshot);
    vi.spyOn(console, 'log').mockImplementation(() => {});
    await createProgram().parseAsync(['node', 'sfdt', 'audit', 'retirements', '--org', 'prod', '--org', 'uat']);
    expect(runAudit.mock.calls.map((c) => c[0])).toEqual(['prod', 'uat']);
    runAudit.mockClear();
    await createProgram().parseAsync(['node', 'sfdt', 'audit', 'retirements', '--repo-only']);
    expect(runAudit).not.toHaveBeenCalled();
  });

  it('G01: the text report states the OAuth mapping caveat for every measured org, whatever the exposure', async () => {
    const snap = (oauth) => ({ ...exposedSnapshot, checks: [oauth, exposedSnapshot.checks[1]] });
    runAudit.mockImplementation(async (org) => ({
      exposed: snap({ ...exposedSnapshot.checks[0], findings: [{ flow: 'username-password', userId: 'u1' }, { flow: 'user-agent', userId: 'u1' }] }),
      cleared: snap({ ...exposedSnapshot.checks[0], status: 'ok', summary: 'none', findings: [], complete: true }),
      partial: snap({ ...exposedSnapshot.checks[0], summary: 'incomplete', findings: [], complete: false }),
    })[org]);
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    await createProgram().parseAsync(['node', 'sfdt', 'audit', 'retirements', '--org', 'exposed', '--org', 'cleared', '--org', 'partial']);
    const lines = logSpy.mock.calls.map((c) => c.join(' ').replace(/\u001b\[[0-9;]*m/g, ''));
    const caveat = /Login-subtype values checked in a live Developer Edition org.*no real user-agent login/;
    for (const title of ['OAuth username-password flow', 'OAuth user-agent and hybrid user-agent flows']) {
      const start = lines.findIndex((l) => l.includes(title));
      expect(start).toBeGreaterThanOrEqual(0);
      const next = lines.findIndex((l, i) => i > start && /^\S/.test(l));
      const block = lines.slice(start, next === -1 ? undefined : next);
      for (const [org, exposure] of [['exposed', 'exposed'], ['cleared', 'clear'], ['partial', 'unknown']]) {
        const i = block.findIndex((l) => l.includes(`org ${org}: ${exposure}`));
        expect(i, `${title} / ${org}`).toBeGreaterThanOrEqual(0);
        const end = block.findIndex((l, j) => j > i && /^\s+(org |repo:)/.test(l));
        const under = block.slice(i + 1, end);
        expect(under.filter((l) => caveat.test(l)), `${title} / ${org}`).toHaveLength(1);
      }
    }
    // Entries no OAuth check measures carry no such line.
    const soap = lines.findIndex((l) => l.includes('SOAP login() needs the Use Any API Auth permission'));
    expect(lines[soap + 2]).not.toMatch(caveat);
  });

  it('G01: rejects a --fail-within value that is not a whole number', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    await createProgram().parseAsync(['node', 'sfdt', 'audit', 'retirements', '--fail-within', 'soon']);
    expect(errSpy.mock.calls.join('')).toMatch(/--fail-within must be a whole number/);
    expect(process.exitCode).toBe(1);
    expect(runAudit).not.toHaveBeenCalled();
  });
});
