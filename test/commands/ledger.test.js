import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { Command } from 'commander';

vi.mock('execa', () => ({ execa: vi.fn() }));
vi.mock('../../src/lib/config.js', () => ({ loadConfig: vi.fn() }));
vi.mock('../../src/lib/ledger.js', () => ({
  listChanges: vi.fn(),
  findChange: vi.fn(),
  verifyLedger: vi.fn(),
  undoChange: vi.fn(),
}));
vi.mock('../../src/lib/ledger-reversers.js', () => ({ registerAllReversers: vi.fn() }));

import { execa } from 'execa';
import { loadConfig } from '../../src/lib/config.js';
import { findChange, undoChange, verifyLedger } from '../../src/lib/ledger.js';
import { registerAllReversers } from '../../src/lib/ledger-reversers.js';
import { registerLedgerCommand } from '../../src/commands/ledger.js';
import { forgetSandboxStatus } from '../../src/lib/org-session.js';

const CONFIG = { defaultOrg: 'dev', logDir: '/p/logs', _projectRoot: '/p' };
const CHANGE = {
  id: 'abc-123',
  kind: 'permissions.field',
  target: 'Sales Ops',
  org: 'prod',
  status: 'applied',
};

function createProgram() {
  const program = new Command();
  program.exitOverride();
  registerLedgerCommand(program);
  return program;
}

/** Point `isProductionOrg` at a sandbox or a production org: what the org answers to `sf data query` (#130). */
function orgIs({ sandbox }) {
  vi.mocked(execa).mockResolvedValue({
    stdout: JSON.stringify({ status: 0, result: { records: [{ IsSandbox: sandbox }], totalSize: 1, done: true } }),
  });
}

const run = (...args) => createProgram().parseAsync(['node', 'sfdt', 'ledger', 'undo', ...args]);

let stdout;
beforeEach(() => {
  vi.resetAllMocks();
  forgetSandboxStatus();
  loadConfig.mockResolvedValue(CONFIG);
  findChange.mockResolvedValue(CHANGE);
  undoChange.mockResolvedValue({ ok: true, undone: CHANGE.id, by: 'undo-1' });
  stdout = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
});
afterEach(() => {
  stdout.mockRestore();
  process.exitCode = undefined;
});

const emitted = () => JSON.parse(stdout.mock.calls.map(([c]) => c).join(''));

describe('ledger undo is guarded like the writes it reverses', () => {
  it('REFUSES a production org without --production, and touches nothing', async () => {
    orgIs({ sandbox: false });

    await run(CHANGE.id, '--json', '--yes');

    expect(undoChange).not.toHaveBeenCalled();
    expect(emitted().message).toMatch(/Re-run with --production/);
    expect(process.exitCode).toBe(1);
  });

  it('fails safe — an org whose sandbox status cannot be read is production', async () => {
    vi.mocked(execa).mockRejectedValue(new Error('no auth'));

    await run(CHANGE.id, '--json', '--yes');

    expect(undoChange).not.toHaveBeenCalled();
    expect(emitted().message).toMatch(/Re-run with --production/);
  });

  it('proceeds against production once acknowledged', async () => {
    orgIs({ sandbox: false });

    await run(CHANGE.id, '--json', '--yes', '--production');

    expect(undoChange).toHaveBeenCalledWith('/p/logs', CHANGE.id, { config: CONFIG, org: 'prod' });
  });

  it('proceeds against a sandbox without the flag', async () => {
    orgIs({ sandbox: true });

    await run(CHANGE.id, '--json', '--yes');

    expect(undoChange).toHaveBeenCalled();
  });

  it('REFUSES rather than auto-confirming when non-interactive without --yes', async () => {
    orgIs({ sandbox: true });

    await run(CHANGE.id, '--json');

    expect(undoChange).not.toHaveBeenCalled();
    expect(emitted().message).toMatch(/re-run with --yes/);
  });

  it('skips the org guard for an entry that records no org', async () => {
    findChange.mockResolvedValue({ ...CHANGE, org: null });

    await run(CHANGE.id, '--json', '--yes');

    expect(execa).not.toHaveBeenCalled();
    expect(undoChange).toHaveBeenCalled();
  });
});

describe('ledger guards', () => {
  it('verify exits 1 on a broken chain', async () => {
    verifyLedger.mockResolvedValue({ ok: false, entries: 2, brokenAt: 'abc-123', atLine: 2, reason: 'hash mismatch' });
    await createProgram().parseAsync(['node', 'sfdt', 'ledger', 'verify', '--json']);
    expect(process.exitCode).toBe(1);
  });

  it('undo registers every reverser before it reverses', async () => {
    orgIs({ sandbox: true });
    await run(CHANGE.id, '--json', '--yes');
    expect(registerAllReversers).toHaveBeenCalledBefore(undoChange);
  });
});
