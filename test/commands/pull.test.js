import { describe, it, expect, vi, beforeEach } from 'vitest';
import { Command } from 'commander';

vi.mock('../../src/lib/config.js', () => ({ loadConfig: vi.fn() }));
vi.mock('../../src/lib/org-inventory.js', () => ({ fetchOrgInventory: vi.fn() }));
vi.mock('../../src/lib/pull-cache.js', () => ({
  initCache: vi.fn(),
  getDelta: vi.fn(),
  updateCache: vi.fn(),
  getCacheStatus: vi.fn(),
  getLastSync: vi.fn(),
}));
vi.mock('../../src/lib/parallel-retrieve.js', async (importOriginal) => ({ ...(await importOriginal()), parallelRetrieve: vi.fn() }));
vi.mock('inquirer', () => ({ default: { prompt: vi.fn() } }));
vi.mock('ora', () => ({
  default: vi.fn(() => ({
    start: vi.fn().mockReturnThis(),
    succeed: vi.fn().mockReturnThis(),
    fail: vi.fn().mockReturnThis(),
    text: '',
  })),
}));
vi.mock('../../src/lib/output.js', () => ({
  print: { header: vi.fn(), success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
}));
vi.mock('execa', () => ({ execa: vi.fn() }));

import { loadConfig } from '../../src/lib/config.js';
import { fetchOrgInventory } from '../../src/lib/org-inventory.js';
import { initCache, getDelta, updateCache, getCacheStatus } from '../../src/lib/pull-cache.js';
import { parallelRetrieve } from '../../src/lib/parallel-retrieve.js';
import inquirer from 'inquirer';
import { execa } from 'execa';
import { registerPullCommand } from '../../src/commands/pull.js';
import { print } from '../../src/lib/output.js';
import { sfArgvProblem } from '../helpers/sf-flags.js';

const MOCK_CONFIG = {
  _projectRoot: '/project',
  _configDir: '/project/.sfdt',
  defaultOrg: 'dev',
  pullCache: { enabled: true, parallelism: 5, batchSize: 100 },
};
const MOCK_DB = { close: vi.fn() };
const MOCK_INVENTORY = new Map([['ApexClass', new Map([['MyClass', '2026-04-10T00:00:00.000Z']])]]);

function createProgram() {
  const program = new Command();
  program.exitOverride();
  registerPullCommand(program);
  return program;
}

beforeEach(() => {
  vi.resetAllMocks();
  process.exitCode = undefined;
  process.stdin.isTTY = true;
  loadConfig.mockResolvedValue(MOCK_CONFIG);
  initCache.mockReturnValue(MOCK_DB);
  getCacheStatus.mockReturnValue({ orgAlias: 'dev', componentCount: 10, lastSync: '2026-04-01T00:00:00.000Z' });
  fetchOrgInventory.mockResolvedValue(MOCK_INVENTORY);
  getDelta.mockReturnValue(new Map([['ApexClass', new Set(['MyClass'])]]));
  parallelRetrieve.mockResolvedValue({ retrieved: 1, total: 1, errors: [], successfulMembers: ['ApexClass:MyClass'] });
  execa.mockResolvedValue({ exitCode: 0 });
});

describe('pull --status', () => {
  it('prints cache status and exits without retrieving', async () => {
    await createProgram().parseAsync(['node', 'sfdt', 'pull', '--status']);
    expect(fetchOrgInventory).not.toHaveBeenCalled();
    expect(parallelRetrieve).not.toHaveBeenCalled();
    expect(getCacheStatus).toHaveBeenCalled();
  });
});

describe('pull smart delta (menu option: smart)', () => {
  beforeEach(() => { inquirer.prompt.mockResolvedValue({ action: 'smart' }); });

  it('fetches inventory with withDates, computes delta, and retrieves', async () => {
    await createProgram().parseAsync(['node', 'sfdt', 'pull']);
    expect(fetchOrgInventory).toHaveBeenCalledWith('dev', null, expect.objectContaining({ withDates: true, metadataTypes: null }));
    expect(getDelta).toHaveBeenCalled();
    expect(parallelRetrieve).toHaveBeenCalled();
    expect(updateCache).toHaveBeenCalled();
    expect(MOCK_DB.close).toHaveBeenCalled();
  });

  it('skips retrieve when delta is empty', async () => {
    getDelta.mockReturnValue(new Map());
    await createProgram().parseAsync(['node', 'sfdt', 'pull']);
    expect(parallelRetrieve).not.toHaveBeenCalled();
  });
});

describe('pull and what the inventory did not cover', () => {
  const unlisted = () =>
    fetchOrgInventory.mockImplementation(async (_org, _config, { onUnlisted }) => {
      onUnlisted({
        types: ['Layout'],
        total: 2,
        message: 'could not list 1 metadata type(s) from dev: Layout; could not list 1 folder(s): Report in Sales',
        failed: ['Layout'],
        unlistable: [],
        folders: [{ type: 'Report', folder: 'Sales' }],
      });
      return MOCK_INVENTORY;
    });

  it('U100: names the types and folders that were not listed, and still pulls the rest', async () => {
    unlisted();
    await createProgram().parseAsync(['node', 'sfdt', 'pull', '--full']);
    expect(print.warning).toHaveBeenCalledWith(
      'The pull is incomplete: could not list 1 metadata type(s) from dev: Layout; could not list 1 folder(s): Report in Sales.',
    );
    expect(parallelRetrieve).toHaveBeenCalled();
  });

  it('U100: with nothing to pull it does not say the org is up to date', async () => {
    unlisted();
    getDelta.mockReturnValue(new Map());
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    process.stdin.isTTY = false;
    await createProgram().parseAsync(['node', 'sfdt', 'pull']);
    const said = log.mock.calls.flat().join('\n');
    log.mockRestore();
    expect(said).toContain('Nothing to pull in what could be listed');
    expect(said).not.toContain('up to date');
  });
});

describe('pull --full', () => {
  it('U015: hands the configured org to the batched retrieve', async () => {
    await createProgram().parseAsync(['node', 'sfdt', 'pull', '--full']);
    expect(fetchOrgInventory.mock.calls[0][0]).toBe('dev');
    expect(parallelRetrieve.mock.calls[0][2]).toMatchObject({ targetOrg: 'dev', cwd: '/project' });
  });

  it('bypasses menu, retrieves all components, updates cache', async () => {
    await createProgram().parseAsync(['node', 'sfdt', 'pull', '--full']);
    expect(inquirer.prompt).not.toHaveBeenCalled();
    expect(parallelRetrieve).toHaveBeenCalled();
    expect(updateCache).toHaveBeenCalled();
  });
});

describe('pull --dry-run', () => {
  it('shows delta without retrieving or updating cache', async () => {
    inquirer.prompt.mockResolvedValue({ action: 'smart' });
    await createProgram().parseAsync(['node', 'sfdt', 'pull', '--dry-run']);
    expect(parallelRetrieve).not.toHaveBeenCalled();
    expect(updateCache).not.toHaveBeenCalled();
  });
});

describe('error handling', () => {
  it('sets exitCode 1 when defaultOrg is not configured', async () => {
    loadConfig.mockResolvedValue({ ...MOCK_CONFIG, defaultOrg: undefined });
    await createProgram().parseAsync(['node', 'sfdt', 'pull', '--status']);
    expect(process.exitCode).toBe(1);
  });

  it('closes db even when parallelRetrieve throws', async () => {
    inquirer.prompt.mockResolvedValue({ action: 'smart' });
    parallelRetrieve.mockRejectedValue(new Error('sf retrieve failed'));
    await createProgram().parseAsync(['node', 'sfdt', 'pull']);
    expect(MOCK_DB.close).toHaveBeenCalled();
    expect(process.exitCode).toBe(1);
  });

  it('does not update cache when no components succeed', async () => {
    inquirer.prompt.mockResolvedValue({ action: 'smart' });
    parallelRetrieve.mockResolvedValue({ retrieved: 0, total: 2, errors: [{ batch: ['Flow:X'], error: 'failed' }], successfulMembers: [] });
    await createProgram().parseAsync(['node', 'sfdt', 'pull']);
    expect(updateCache).not.toHaveBeenCalled();
    expect(MOCK_DB.close).toHaveBeenCalled();
    expect(process.exitCode).toBe(1);
  });

  it('#122: fails when a batch failed, also when others worked, but not for a type sf does not know', async () => {
    process.stdin.isTTY = false;
    const partly = { retrieved: 1, total: 2, errors: [{ batch: ['Flow:X'], error: 'failed' }], successfulMembers: ['ApexClass:MyClass'] };
    parallelRetrieve.mockResolvedValue(partly);
    await createProgram().parseAsync(['node', 'sfdt', 'pull', '--full']);
    expect(updateCache).toHaveBeenCalled();
    expect(process.exitCode).toBe(1);
    expect(print.error).toHaveBeenCalledWith('Pull failed: Retrieved 1 of 2 component(s); 1 batch(es) failed.');

    process.exitCode = undefined;
    parallelRetrieve.mockResolvedValue({ ...partly, unknownTypes: ['Flow'] });
    await createProgram().parseAsync(['node', 'sfdt', 'pull', '--full']);
    expect(process.exitCode).toBeUndefined();
  });
});

describe('pull with pullCache disabled', () => {
  it('calls sf project retrieve start directly without using cache', async () => {
    loadConfig.mockResolvedValue({ ...MOCK_CONFIG, pullCache: { enabled: false } });
    await createProgram().parseAsync(['node', 'sfdt', 'pull']);
    expect(execa).toHaveBeenCalledWith(
      'sf',
      ['project', 'retrieve', 'start', '--source-dir', 'force-app/main/default', '--target-org', 'dev'],
      { cwd: '/project', stdio: 'inherit' },
    );
    expect(fetchOrgInventory).not.toHaveBeenCalled();
    expect(parallelRetrieve).not.toHaveBeenCalled();
  });

  it('sets exitCode 1 when sf retrieve fails with cache disabled', async () => {
    loadConfig.mockResolvedValue({ ...MOCK_CONFIG, pullCache: { enabled: false } });
    execa.mockRejectedValue(new Error('sf retrieve error'));
    await createProgram().parseAsync(['node', 'sfdt', 'pull']);
    expect(process.exitCode).toBe(1);
  });
});

describe('pull --status when no cache exists', () => {
  it('prints a no-cache message without throwing', async () => {
    getCacheStatus.mockReturnValue({ orgAlias: 'dev', componentCount: 0, lastSync: null });
    await createProgram().parseAsync(['node', 'sfdt', 'pull', '--status']);
    expect(fetchOrgInventory).not.toHaveBeenCalled();
    expect(parallelRetrieve).not.toHaveBeenCalled();
  });
});

describe('pull menu option: preview', () => {
  it('U017: calls sf project retrieve preview with flags the installed CLI accepts', async () => {
    inquirer.prompt.mockResolvedValue({ action: 'preview' });
    await createProgram().parseAsync(['node', 'sfdt', 'pull']);
    const [, args] = execa.mock.calls[0];
    expect(sfArgvProblem(args)).toBeNull();
    expect(execa).toHaveBeenCalledWith(
      'sf',
      ['project', 'retrieve', 'preview', '--target-org', 'dev'],
      { cwd: '/project', stdio: 'inherit' },
    );
  });
});

describe('pull menu option: retrieve the package directories', () => {
  it('U018: calls sf project retrieve start without --verbose, a flag it does not have', async () => {
    inquirer.prompt.mockResolvedValue({ action: 'source-dirs' });
    await createProgram().parseAsync(['node', 'sfdt', 'pull']);
    const [, args] = execa.mock.calls[0];
    expect(sfArgvProblem(args)).toBeNull();
    expect(execa).toHaveBeenCalledWith(
      'sf',
      ['project', 'retrieve', 'start', '--source-dir', 'force-app/main/default', '--target-org', 'dev'],
      { cwd: '/project', stdio: 'inherit' },
    );
  });

  it('U018: the menu entry says what it runs instead of promising verbose output', async () => {
    inquirer.prompt.mockResolvedValue({ action: 'source-dirs' });
    await createProgram().parseAsync(['node', 'sfdt', 'pull']);
    const { choices } = inquirer.prompt.mock.calls[0][0][0];
    expect(choices.map((c) => c.name).join('\n')).not.toMatch(/verbose/i);
    expect(choices.find((c) => c.value === 'source-dirs').name).toMatch(/package directories/i);
  });
});

describe('pull menu option: reset', () => {
  it('calls sf project reset tracking --no-prompt', async () => {
    inquirer.prompt.mockResolvedValue({ action: 'reset' });
    await createProgram().parseAsync(['node', 'sfdt', 'pull']);
    expect(execa).toHaveBeenCalledWith(
      'sf',
      ['project', 'reset', 'tracking', '--no-prompt', '--target-org', 'dev'],
      expect.objectContaining({ cwd: '/project' }),
    );
  });
});

describe('pull menu option: profiles', () => {
  it('calls sf project retrieve start --metadata Profile', async () => {
    inquirer.prompt.mockResolvedValue({ action: 'profiles' });
    await createProgram().parseAsync(['node', 'sfdt', 'pull']);
    expect(execa).toHaveBeenCalledWith(
      'sf',
      ['project', 'retrieve', 'start', '--metadata', 'Profile', '--target-org', 'dev'],
      expect.objectContaining({ cwd: '/project' }),
    );
  });
});

describe('pull menu option: full', () => {
  it('calls smartPull with full:true, retrieves all components and updates cache', async () => {
    inquirer.prompt.mockResolvedValue({ action: 'full' });
    await createProgram().parseAsync(['node', 'sfdt', 'pull']);
    expect(fetchOrgInventory).toHaveBeenCalledWith('dev', null, expect.objectContaining({ withDates: true, metadataTypes: null }));
    expect(parallelRetrieve).toHaveBeenCalled();
    expect(updateCache).toHaveBeenCalled();
    expect(MOCK_DB.close).toHaveBeenCalled();
  });
});

describe('#126: metadata named by the user', () => {
  const asked = () => execa.mock.lastCall[1].filter((_, i, args) => args[i - 1] === '--metadata');
  const named = ['WorkflowAlert:Account.A1', 'workflowrule:Account.R1', 'SharingOwnerRule', 'CustomLabel:L1', 'ApexClass:A'];
  const whole = ['Workflow:Account', 'SharingRules', 'CustomLabel:L1', 'ApexClass:A'];

  it('is retrieved with the whole shared file for --metadata', async () => {
    await createProgram().parseAsync(['node', 'sfdt', 'pull', ...named.flatMap((m) => ['--metadata', m])]);
    expect(asked()).toEqual(whole);
  });

  it('is retrieved with the whole shared file for a pull group', async () => {
    loadConfig.mockResolvedValue({ ...MOCK_CONFIG, pullConfig: { pullGroups: { g: { metadata: named } } } });
    inquirer.prompt.mockResolvedValue({ action: 'group:g' });
    await createProgram().parseAsync(['node', 'sfdt', 'pull']);
    expect(asked()).toEqual(whole);
  });
});

describe('pull menu option: group', () => {
  const GROUP_CONFIG = {
    ...MOCK_CONFIG,
    pullConfig: {
      pullGroups: {
        mygroup: { description: 'My Group', metadata: ['ApexClass', 'CustomObject'] },
      },
    },
  };

  it('calls sf project retrieve start with metadata types from the group', async () => {
    loadConfig.mockResolvedValue(GROUP_CONFIG);
    inquirer.prompt.mockResolvedValue({ action: 'group:mygroup' });
    await createProgram().parseAsync(['node', 'sfdt', 'pull']);
    expect(execa).toHaveBeenCalledWith(
      'sf',
      [
        'project', 'retrieve', 'start',
        '--metadata', 'ApexClass',
        '--metadata', 'CustomObject',
        '--target-org', 'dev',
      ],
      expect.objectContaining({ cwd: '/project' }),
    );
  });

  it('sets exitCode 1 when the group key does not exist', async () => {
    loadConfig.mockResolvedValue(GROUP_CONFIG);
    inquirer.prompt.mockResolvedValue({ action: 'group:nonexistent' });
    await createProgram().parseAsync(['node', 'sfdt', 'pull']);
    expect(process.exitCode).toBe(1);
  });
});

describe('pull smart delta respects pullConfig.metadataTypes', () => {
  it('passes configured metadataTypes through to fetchOrgInventory', async () => {
    loadConfig.mockResolvedValue({
      ...MOCK_CONFIG,
      pullConfig: { metadataTypes: ['ApexClass', 'CustomObject', 'Flow'] },
    });
    inquirer.prompt.mockResolvedValue({ action: 'smart' });
    await createProgram().parseAsync(['node', 'sfdt', 'pull']);
    expect(fetchOrgInventory).toHaveBeenCalledWith('dev', null, expect.objectContaining({
      withDates: true,
      metadataTypes: ['ApexClass', 'CustomObject', 'Flow'],
    }));
  });

  it('passes null metadataTypes when pullConfig.metadataTypes is empty', async () => {
    loadConfig.mockResolvedValue({
      ...MOCK_CONFIG,
      pullConfig: { metadataTypes: [] },
    });
    inquirer.prompt.mockResolvedValue({ action: 'smart' });
    await createProgram().parseAsync(['node', 'sfdt', 'pull']);
    expect(fetchOrgInventory).toHaveBeenCalledWith('dev', null, expect.objectContaining({
      withDates: true,
      metadataTypes: null,
    }));
  });
});

describe('smartPull when inventory fetch fails', () => {
  it('sets exitCode 1 and does not retrieve', async () => {
    inquirer.prompt.mockResolvedValue({ action: 'smart' });
    fetchOrgInventory.mockRejectedValue(new Error('network error'));
    await createProgram().parseAsync(['node', 'sfdt', 'pull']);
    expect(parallelRetrieve).not.toHaveBeenCalled();
    expect(process.exitCode).toBe(1);
  });
});

describe('pull keeps the cache of components it did not retrieve', () => {
  it('U016: a delta pull upserts the retrieved rows and prunes only against the full org inventory', async () => {
    const fresh = new Map([['ApexClass', new Map([['MyClass', '2026-04-10T00:00:00.000Z'], ['Other', '2026-04-01T00:00:00.000Z']])]]);
    fetchOrgInventory.mockResolvedValue(fresh);
    inquirer.prompt.mockResolvedValue({ action: 'smart' });

    await createProgram().parseAsync(['node', 'sfdt', 'pull']);

    expect(updateCache).toHaveBeenCalledTimes(1);
    const [, retrieved, opts] = updateCache.mock.calls[0];
    expect([...retrieved.get('ApexClass').keys()]).toEqual(['MyClass']);
    expect(opts).toEqual({ fullInventory: fresh });
  });
});
