import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { Command } from 'commander';

vi.mock('../../src/lib/config.js', () => ({ loadConfig: vi.fn() }));
vi.mock('../../src/lib/field-impact-runner.js', () => ({ runFieldImpact: vi.fn(), runFieldUsage: vi.fn() }));
vi.mock('../../src/lib/field-usage-offline.js', () => ({ runOfflineFieldUsage: vi.fn() }));
vi.mock('ora', () => ({ default: vi.fn(() => ({ start: vi.fn().mockReturnThis(), stop: vi.fn(), succeed: vi.fn(), fail: vi.fn() })) }));

import { loadConfig } from '../../src/lib/config.js';
import { runFieldImpact } from '../../src/lib/field-impact-runner.js';
import { runOfflineFieldUsage } from '../../src/lib/field-usage-offline.js';
import { registerFieldCommand } from '../../src/commands/field.js';

const run = (...args) => {
  const program = new Command();
  program.exitOverride();
  registerFieldCommand(program);
  return program.parseAsync(['node', 'sfdt', 'field', ...args]);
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

describe('field guards', () => {
  it('impact --json repeats the notes as envelope warnings', async () => {
    runFieldImpact.mockResolvedValue({ rows: [], notes: ['Apex scan stopped at 200 classes'] });
    await run('impact', 'Account.X__c', '--json');
    expect(JSON.parse(printed()).warnings).toEqual(['Apex scan stopped at 200 classes']);
  });

  it('usage --offline needs no org', async () => {
    loadConfig.mockResolvedValue({ _projectRoot: '/p' });
    runOfflineFieldUsage.mockResolvedValue({ rows: [], notes: [] });
    await run('usage', 'Account', '--offline', '--json');
    expect(JSON.parse(printed())).toMatchObject({ status: 0, result: { org: null, mode: 'offline' } });
  });
});
