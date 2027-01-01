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
vi.mock('../../src/lib/tracked-pull.js', async (importOriginal) => ({
  ...(await importOriginal()),
  whyCache: vi.fn(),
  previewTrackedPull: vi.fn(),
  runTrackedPull: vi.fn(),
  uncommittedFilesOf: vi.fn(),
}));
vi.mock('../../src/lib/source-tracking.js', async (importOriginal) => ({ ...(await importOriginal()), orgTracksSource: vi.fn() }));
vi.mock('inquirer', () => ({ default: { prompt: vi.fn() } }));
vi.mock('ora', () => ({
  default: vi.fn(() => ({
    start: vi.fn().mockReturnThis(),
    succeed: vi.fn().mockReturnThis(),
    fail: vi.fn().mockReturnThis(),
    stop: vi.fn().mockReturnThis(),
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
import { whyCache, previewTrackedPull, runTrackedPull, uncommittedFilesOf } from '../../src/lib/tracked-pull.js';
import { orgTracksSource } from '../../src/lib/source-tracking.js';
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
  whyCache.mockImplementation(async (_config, org, { full } = {}) => (full ? '--full retrieves everything the org lists' : `${org} has no source tracking`));
  uncommittedFilesOf.mockResolvedValue([]);
});

const said = () => [print.info, print.warning, print.success, print.error].flatMap((fn) => fn.mock.calls.flat()).join('\n');

describe('pull on an org with source tracking', () => {
  const WAY = 'Pulling with the source tracking of dev: what changed there since the last retrieve or deploy of this project.';

  beforeEach(() => {
    process.stdin.isTTY = false;
    whyCache.mockResolvedValue(null);
    runTrackedPull.mockResolvedValue({
      tracked: true,
      ok: true,
      components: 2,
      lines: [WAY, 'Retrieved 2 component(s) from dev: 1 changed or new, 1 deleted.', '  Changed ApexClass Changed (force-app/main/default/classes/Changed.cls)'],
    });
  });

  it('U019: retrieves with the tracking of the org, says so, and lists no inventory and reads no cache delta', async () => {
    await createProgram().parseAsync(['node', 'sfdt', 'pull']);

    expect(runTrackedPull).toHaveBeenCalledWith(MOCK_CONFIG, 'dev', { cwd: '/project', cacheDir: '/project/.sfdt/cache' });
    expect(fetchOrgInventory).not.toHaveBeenCalled();
    expect(getDelta).not.toHaveBeenCalled();
    expect(parallelRetrieve).not.toHaveBeenCalled();
    expect(print.info).toHaveBeenCalledWith(WAY);
    expect(print.success).toHaveBeenCalledWith('Retrieved 2 component(s) from dev: 1 changed or new, 1 deleted.');
    expect(print.info).toHaveBeenCalledWith('  Changed ApexClass Changed (force-app/main/default/classes/Changed.cls)');
    expect(process.exitCode).toBeUndefined();
  });

  it('U019: --status says that a pull of this org does not use the cache, but only when sf records the org as tracking', async () => {
    const status = async () => {
      const log = vi.spyOn(console, 'log').mockImplementation(() => {});
      await createProgram().parseAsync(['node', 'sfdt', 'pull', '--status']);
      const shown = log.mock.calls.flat().join('\n');
      log.mockRestore();
      return shown;
    };
    const LINE = 'sfdt pull uses the source tracking of dev, and this cache only with --full.';

    orgTracksSource.mockResolvedValue(true);
    expect(await status()).toContain(LINE);
    orgTracksSource.mockResolvedValue(null);
    expect(await status()).not.toContain(LINE);
    orgTracksSource.mockResolvedValue(true);
    whyCache.mockResolvedValue('pullConfig.metadataTypes names the metadata types to pull');
    expect(await status()).not.toContain(LINE);
    expect(runTrackedPull).not.toHaveBeenCalled();
  });

  it('U019: the menu entry for a delta pull goes the same way', async () => {
    process.stdin.isTTY = true;
    inquirer.prompt.mockResolvedValue({ action: 'smart' });
    await createProgram().parseAsync(['node', 'sfdt', 'pull']);
    expect(runTrackedPull).toHaveBeenCalled();
    expect(parallelRetrieve).not.toHaveBeenCalled();
  });

  it('U019: a pull that stopped on a conflict or on uncommitted work fails, with the reason and how to go on', async () => {
    const REASON = [
      '1 component(s) changed both in dev and in the local source. Nothing was retrieved:',
      '  ApexClass Both: force-app/main/default/classes/Both.cls',
      '  sf project retrieve start --ignore-conflicts --target-org dev',
    ];
    runTrackedPull.mockResolvedValue({ tracked: true, ok: false, components: 0, lines: [WAY, ...REASON] });

    await createProgram().parseAsync(['node', 'sfdt', 'pull']);

    expect(process.exitCode).toBe(1);
    for (const line of REASON) expect(print.warning).toHaveBeenCalledWith(line);
    expect(print.success).not.toHaveBeenCalled();
    expect(print.error).toHaveBeenCalledWith('Pull failed: The pull from dev stopped; nothing was retrieved.');
    expect(parallelRetrieve).not.toHaveBeenCalled();
  });

  it('U019: --dry-run shows the preview of the org and retrieves nothing', async () => {
    previewTrackedPull.mockResolvedValue({
      tracked: true,
      changes: [
        { type: 'ApexClass', fullName: 'Changed', state: 'Changed' },
        { type: 'ApexClass', fullName: 'Gone', state: 'Deleted' },
      ],
      conflicts: [{ type: 'ApexClass', fullName: 'Both', filePath: 'force-app/main/default/classes/Both.cls' }],
    });

    await createProgram().parseAsync(['node', 'sfdt', 'pull', '--dry-run']);

    expect(previewTrackedPull).toHaveBeenCalledWith('dev', { cwd: '/project' });
    expect(runTrackedPull).not.toHaveBeenCalled();
    expect(said()).toContain('2 change(s) in dev to pull:');
    expect(said()).toContain('  Changed ApexClass Changed');
    expect(said()).toContain('  Deleted ApexClass Gone (the pull deletes its local files)');
    expect(said()).toContain('1 component(s) changed both in dev and in the local source. A pull stops on them and retrieves nothing:');
    expect(process.exitCode).toBeUndefined();
  });

  it('U019: an org that turns out to have no source tracking is pulled with the cache, and the output says why', async () => {
    runTrackedPull.mockResolvedValue({ tracked: false });
    await createProgram().parseAsync(['node', 'sfdt', 'pull']);
    expect(said()).toContain('Pulling with the sfdt cache, because dev has no source tracking.');
    expect(parallelRetrieve).toHaveBeenCalled();
  });
});

describe('pull with the cache', () => {
  beforeEach(() => { process.stdin.isTTY = false; });

  it('U019: --full keeps the cache way on an org with source tracking, and the output says why', async () => {
    await createProgram().parseAsync(['node', 'sfdt', 'pull', '--full']);
    expect(whyCache).toHaveBeenCalledWith(MOCK_CONFIG, 'dev', { full: true });
    expect(runTrackedPull).not.toHaveBeenCalled();
    expect(said()).toContain('Pulling with the sfdt cache, because --full retrieves everything the org lists.');
    expect(parallelRetrieve).toHaveBeenCalled();
  });

  it('U019: stops before the retrieve when a file it would overwrite holds uncommitted changes', async () => {
    uncommittedFilesOf.mockResolvedValue(['force-app/main/default/classes/MyClass.cls']);

    await createProgram().parseAsync(['node', 'sfdt', 'pull']);

    expect(uncommittedFilesOf).toHaveBeenCalledWith(MOCK_CONFIG, new Map([['ApexClass', new Set(['MyClass'])]]));
    expect(parallelRetrieve).not.toHaveBeenCalled();
    expect(updateCache).not.toHaveBeenCalled();
    expect(process.exitCode).toBe(1);
    expect(said()).toContain('1 file(s) that the pull would overwrite or delete hold uncommitted changes. Nothing was retrieved:');
    expect(said()).toContain('  force-app/main/default/classes/MyClass.cls');
    expect(said()).toContain('Commit or stash them, then pull again.');
  });

  it('U019: retrieves when git cannot say or nothing is uncommitted, and a dry run does not ask git', async () => {
    uncommittedFilesOf.mockResolvedValue(null);
    await createProgram().parseAsync(['node', 'sfdt', 'pull']);
    expect(parallelRetrieve).toHaveBeenCalledTimes(1);

    uncommittedFilesOf.mockClear();
    await createProgram().parseAsync(['node', 'sfdt', 'pull', '--dry-run']);
    expect(uncommittedFilesOf).not.toHaveBeenCalled();
  });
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

describe('G15: sfdt pull --agent', () => {
  const sfArgs = () => execa.mock.lastCall[1];
  const pull = (...args) => createProgram().parseAsync(['node', 'sfdt', 'pull', ...args]);

  it('G15: --agent retrieves the definition, its versions and its committed bundles, with the versions as the root type', async () => {
    await pull('--agent', 'Good_Agent');
    expect(sfArgs()).toEqual([
      'project', 'retrieve', 'start',
      '--metadata', 'AiAgentDefinition:Good_Agent',
      '--metadata', 'AiAgentDefinitionVersion:Good_Agent#*',
      '--metadata', 'AiAuthoringBundle:Good_Agent_[0-9]*',
      '--root-type-with-dependencies', 'AiAgentDefinitionVersion',
      '--target-org', 'dev',
    ]);
    expect(sfArgvProblem(sfArgs())).toBeNull();
    expect(execa.mock.lastCall[2]).toEqual(expect.objectContaining({ cwd: '/project' }));
    expect(initCache).not.toHaveBeenCalled();
    expect(updateCache).not.toHaveBeenCalled();
  });

  it('G15: --agent Name#version retrieves that version and its bundle, from the org of --org', async () => {
    await pull('--agent', 'Good_Agent#2', '--org', 'uat');
    expect(sfArgs()).toEqual([
      'project', 'retrieve', 'start',
      '--metadata', 'AiAgentDefinition:Good_Agent',
      '--metadata', 'AiAgentDefinitionVersion:Good_Agent#2',
      '--metadata', 'AiAuthoringBundle:Good_Agent_2',
      '--root-type-with-dependencies', 'AiAgentDefinitionVersion',
      '--target-org', 'uat',
    ]);
    expect(sfArgvProblem(sfArgs())).toBeNull();
  });

  it.each([['Good Agent'], ['Good_Agent#'], ['Good_Agent#0'], ['Good_Agent#1#2'], ['--json'], ['Good_Agent#*'], ["x' OR '1"], ['1Agent']])(
    'G15: --agent %s is refused and sf is not run',
    async (name) => {
      await pull(`--agent=${name}`);
      expect(execa).not.toHaveBeenCalled();
      expect(print.error).toHaveBeenCalledWith(expect.stringContaining('Not an agent name'));
      expect(process.exitCode).toBe(1);
    },
  );

  it.each([
    [['--metadata', 'ApexClass:A']],
    [['--manifest', 'package.xml']],
    [['--dry-run']],
    [['--full']],
    [['--status']],
  ])('G15: --agent cannot be combined with %j', async (extra) => {
    await pull('--agent', 'Good_Agent', ...extra);
    expect(execa).not.toHaveBeenCalled();
    expect(print.error).toHaveBeenCalledWith(expect.stringContaining('--agent'));
    expect(process.exitCode).toBe(1);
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
