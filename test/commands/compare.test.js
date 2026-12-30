import { describe, it, expect, vi, beforeEach } from 'vitest';
import { Command } from 'commander';

vi.mock('../../src/lib/config.js', () => ({ loadConfig: vi.fn() }));
vi.mock('../../src/lib/output.js', () => ({
  print: { header: vi.fn(), success: vi.fn(), error: vi.fn(), info: vi.fn(), step: vi.fn(), warning: vi.fn() },
}));
vi.mock('../../src/lib/compare-run.js', async (original) => ({
  ...(await original()),
  runCompare: vi.fn(),
}));
vi.mock('../../src/lib/org-release.js', () => ({
  compareOrgReleases: vi.fn(),
  releaseMismatchWarning: vi.fn(),
}));
vi.mock('../../src/lib/metadata-mapper.js', () => ({
  renderPackageXml: vi.fn(),
}));
vi.mock('fs-extra', () => ({
  default: { outputJson: vi.fn(), outputFile: vi.fn(), ensureDir: vi.fn() },
}));

import { loadConfig } from '../../src/lib/config.js';
import { print } from '../../src/lib/output.js';
import { runCompare } from '../../src/lib/compare-run.js';
import { renderPackageXml } from '../../src/lib/metadata-mapper.js';
import fs from 'fs-extra';
import { registerCompareCommand } from '../../src/commands/compare.js';

function createProgram() {
  const program = new Command();
  program.exitOverride();
  registerCompareCommand(program);
  return program;
}

const mockConfig = {
  _projectRoot: '/project',
  defaultOrg: 'dev',
  sourceApiVersion: '63.0',
  features: {},
};

beforeEach(() => {
  vi.resetAllMocks();
  process.exitCode = undefined;
  loadConfig.mockResolvedValue(mockConfig);
  runCompare.mockImplementation(async (_config, { source, target }) => ({
    date: '2026-12-01T00:00:00.000Z',
    source,
    target,
    contentCompared: false,
    items: [{ type: 'ApexClass', member: 'MyClass', status: 'source-only' }],
    notCompared: [],
  }));
  fs.outputJson.mockResolvedValue(undefined);
  fs.ensureDir.mockResolvedValue(undefined);
});

describe('compare command', () => {
  it('uses local as default source and defaultOrg as default target', async () => {
    await createProgram().parseAsync(['node', 'sfdt', 'compare']);

    expect(runCompare).toHaveBeenCalledWith(mockConfig, expect.objectContaining({ source: 'local', target: 'dev' }));
  });

  it('respects --source and --target flags', async () => {
    await createProgram().parseAsync(['node', 'sfdt', 'compare', '--source', 'sandbox', '--target', 'prod']);

    expect(runCompare).toHaveBeenCalledWith(mockConfig, expect.objectContaining({ source: 'sandbox', target: 'prod' }));
  });

  it('writes compare-latest.json to logs dir', async () => {
    await createProgram().parseAsync(['node', 'sfdt', 'compare']);

    expect(fs.outputJson).toHaveBeenCalledWith(
      expect.stringContaining('compare-latest.json'),
      expect.objectContaining({ items: expect.any(Array), source: 'local', target: 'dev' }),
      { spaces: 2 },
    );
  });

  it('writes package.xml when --output is provided', async () => {
    renderPackageXml.mockReturnValue('<?xml version="1.0"?>...');
    fs.outputFile.mockResolvedValue(undefined);

    await createProgram().parseAsync(['node', 'sfdt', 'compare', '--output', 'out.xml']);

    expect(renderPackageXml).toHaveBeenCalled();
    expect(fs.outputFile).toHaveBeenCalledWith(expect.stringContaining('out.xml'), expect.stringContaining('<?xml'));
  });

  it('U027: the emitted package.xml gets the api-version registry value, not 63.0, when the project declares none', async () => {
    const { CURRENT_API_VERSION } = await import('../helpers/current-api-version.js');
    const { sourceApiVersion: _omit, ...noVersion } = mockConfig;
    loadConfig.mockResolvedValue(noVersion);
    renderPackageXml.mockReturnValue('<?xml version="1.0"?>...');
    fs.outputFile.mockResolvedValue(undefined);

    await createProgram().parseAsync(['node', 'sfdt', 'compare', '--output', 'out.xml']);

    expect(renderPackageXml).toHaveBeenCalledWith(expect.any(Object), CURRENT_API_VERSION);
  });

  it('U100: the types that were not compared are named with the reason, and the count of members the org itself brings', async () => {
    runCompare.mockResolvedValue({
      date: '2026-12-01T00:00:00.000Z',
      source: 'local',
      target: 'dev',
      contentCompared: false,
      items: [
        { type: 'CustomObject', member: 'Account', status: 'target-only', origin: 'standard' },
        { type: 'ApexClass', member: 'OnlyInOrg', status: 'target-only' },
      ],
      notCompared: [{ type: 'Layout', reason: 'could not be listed in dev' }],
    });

    await createProgram().parseAsync(['node', 'sfdt', 'compare']);

    expect(print.success).toHaveBeenCalledWith('Comparison complete. 0 only in source · 2 only in target · 0 in both');
    expect(print.info).toHaveBeenCalledWith(expect.stringContaining('1 of the one-sided components are standard or belong to a managed package'));
    expect(print.warning).toHaveBeenCalledWith('1 metadata type(s) were not compared:');
    expect(print.warning).toHaveBeenCalledWith('  Layout: could not be listed in dev');
    expect(fs.outputJson.mock.calls[0][1].notCompared).toEqual([{ type: 'Layout', reason: 'could not be listed in dev' }]);
  });

  it('sets exitCode 1 on failure', async () => {
    runCompare.mockRejectedValue(new Error('sf auth expired'));

    await createProgram().parseAsync(['node', 'sfdt', 'compare']);

    expect(print.error).toHaveBeenCalledWith(expect.stringContaining('sf auth expired'));
    expect(process.exitCode).toBe(1);
  });
});
