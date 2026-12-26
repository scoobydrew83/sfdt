import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { Command } from 'commander';

vi.mock('../../src/lib/config.js', () => ({ loadConfig: vi.fn() }));
vi.mock('../../src/lib/permissions-runner.js', () => ({
  runPermissionMatrix: vi.fn(),
  runOfflinePermissionMatrix: vi.fn(),
  runPermissionDrift: vi.fn(),
}));
vi.mock('ora', () => ({ default: vi.fn(() => ({ start: vi.fn().mockReturnThis(), stop: vi.fn(), succeed: vi.fn(), fail: vi.fn() })) }));

import { loadConfig } from '../../src/lib/config.js';
import { runOfflinePermissionMatrix } from '../../src/lib/permissions-runner.js';
import { registerPermissionsCommand } from '../../src/commands/permissions.js';

const run = (...args) => {
  const program = new Command();
  program.exitOverride();
  registerPermissionsCommand(program);
  return program.parseAsync(['node', 'sfdt', 'permissions', ...args]);
};

let stdout;
const printed = () => stdout.mock.calls.flat().join('');

beforeEach(() => {
  vi.resetAllMocks();
  process.exitCode = undefined;
  loadConfig.mockResolvedValue({ _projectRoot: '/p', defaultOrg: 'dev' });
  stdout = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
});
afterEach(() => {
  vi.restoreAllMocks();
  process.exitCode = undefined;
});

describe('permissions guards', () => {
  it('matrix refuses --user with --offline instead of ignoring it', async () => {
    runOfflinePermissionMatrix.mockResolvedValue({ rows: [], notes: [] });
    await run('matrix', 'Account', '--offline', '--user', 'ada@example.invalid', '--json');
    expect(runOfflinePermissionMatrix).not.toHaveBeenCalled();
    expect(JSON.parse(printed()).message).toMatch(/--user needs an org/);
  });
});
