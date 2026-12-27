import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { Command } from 'commander';

vi.mock('../../src/lib/config.js', () => ({ loadConfig: vi.fn() }));
vi.mock('../../src/lib/packages-runner.js', () => ({ listPackages: vi.fn(), comparePackages: vi.fn(), writePackageNote: vi.fn() }));

import { loadConfig } from '../../src/lib/config.js';
import { writePackageNote } from '../../src/lib/packages-runner.js';
import { registerPackagesCommand } from '../../src/commands/packages.js';

const run = (...args) => {
  const program = new Command();
  program.exitOverride();
  registerPackagesCommand(program);
  return program.parseAsync(['node', 'sfdt', 'packages', ...args]);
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

describe('packages guards', () => {
  it('note sends only the flags that were passed', async () => {
    writePackageNote.mockResolvedValue({ file: '/p/.sfdt/packages.json', note: {} });
    await run('note', 'acme', '--url', 'https://example.invalid', '--json');
    expect(Object.keys(writePackageNote.mock.calls[0][2])).toEqual(['url']);
  });
});
