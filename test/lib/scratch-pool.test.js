import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('execa', () => ({ execa: vi.fn() }));
vi.mock('fs-extra', () => ({ default: { readJson: vi.fn(), writeJson: vi.fn(), ensureDir: vi.fn(), pathExists: vi.fn() } }));

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execa } from 'execa';
import fs from 'fs-extra';
import {
  buildCreateArgs,
  poolDeficit,
  poolFile,
  createScratch,
  deleteScratch,
  listScratch,
  ensurePool,
  readPool,
} from '../../src/lib/scratch-pool.js';

const config = { _projectRoot: '/project', scratch: { definitionFile: 'config/def.json', durationDays: 5, poolSize: 2 } };

beforeEach(() => vi.resetAllMocks());

describe('buildCreateArgs', () => {
  it('includes definition file, alias, and duration', () => {
    const args = buildCreateArgs({ definitionFile: 'config/def.json', alias: 'a', durationDays: 7 });
    expect(args).toEqual(expect.arrayContaining(['org', 'create', 'scratch', '--definition-file', 'config/def.json', '--alias', 'a', '--duration-days', '7', '--json']));
  });
  it('omits alias and duration when not provided', () => {
    const args = buildCreateArgs({ definitionFile: 'd.json' });
    expect(args).not.toContain('--alias');
    expect(args).not.toContain('--duration-days');
  });
});

describe('poolDeficit', () => {
  it('computes how many more orgs are needed', () => {
    expect(poolDeficit({ members: [1] }, 3)).toBe(2);
    expect(poolDeficit({ members: [1, 2, 3] }, 2)).toBe(0);
    expect(poolDeficit({}, 2)).toBe(2);
  });
});

describe('poolFile', () => {
  it('resolves under .sfdt', () => {
    expect(poolFile(config)).toBe('/project/.sfdt/scratch-pool.json');
  });
});

describe('createScratch', () => {
  it('creates from the configured definition file and parses the result', async () => {
    execa.mockResolvedValueOnce({ stdout: JSON.stringify({ result: { username: 'u@scratch', orgId: '00D', expirationDate: '2026-07-01' } }) });
    const org = await createScratch(config, { alias: 'dev' });
    expect(org).toMatchObject({ alias: 'dev', username: 'u@scratch', orgId: '00D' });
    expect(execa).toHaveBeenCalledWith('sf', expect.arrayContaining(['--definition-file', 'config/def.json', '--duration-days', '5']));
  });
});

describe('createScratch with output that cannot be read', () => {
  it('says that the org may exist and where to look', async () => {
    execa.mockResolvedValueOnce({ stdout: 'Warning: something\n{' });
    await expect(createScratch(config, { alias: 'dev' })).rejects.toThrow(/the org may exist.*sf org list/);
  });
});

describe('deleteScratch', () => {
  it('deletes by target with --no-prompt', async () => {
    execa.mockResolvedValueOnce({ stdout: '{}' });
    expect(await deleteScratch('dev')).toEqual({ deleted: 'dev' });
    expect(execa).toHaveBeenCalledWith('sf', expect.arrayContaining(['org', 'delete', 'scratch', '--target-org', 'dev', '--no-prompt']));
  });
});

describe('listScratch', () => {
  it('maps the scratchOrgs array', async () => {
    execa.mockResolvedValueOnce({ stdout: JSON.stringify({ result: { scratchOrgs: [{ alias: 'a', username: 'u', orgId: '1', expirationDate: 'd' }] } }) });
    const orgs = await listScratch();
    expect(orgs).toEqual([{ alias: 'a', username: 'u', orgId: '1', expirationDate: 'd', status: null }]);
  });
});

describe('ensurePool', () => {
  it('creates orgs to reach the desired size and persists state', async () => {
    fs.readJson.mockResolvedValueOnce({ size: 2, members: [] });
    execa.mockResolvedValue({ stdout: JSON.stringify({ result: { username: 'u@scratch', orgId: '00D' } }) });
    fs.ensureDir.mockResolvedValue(undefined);
    fs.writeJson.mockResolvedValue(undefined);
    const res = await ensurePool(config, { desiredSize: 2 });
    expect(res.created).toBe(2);
    expect(res.members).toHaveLength(2);
    expect(fs.writeJson).toHaveBeenCalled();
  });

  it('creates nothing when the pool is already full', async () => {
    fs.readJson.mockResolvedValueOnce({ size: 2, members: [{ username: 'a' }, { username: 'b' }] });
    fs.writeJson.mockResolvedValue(undefined);
    const res = await ensurePool(config, { desiredSize: 2 });
    expect(res.created).toBe(0);
    expect(execa).not.toHaveBeenCalled();
  });
});

describe('readPool', () => {
  it('falls back to a default pool when the file is missing', async () => {
    fs.readJson.mockRejectedValueOnce(new Error('ENOENT'));
    expect(await readPool(config)).toEqual({ size: 2, members: [] });
  });
});

const FIXTURES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', 'sf-cli');
const c1016Stdout = () => readFileSync(path.join(FIXTURES, 'org-create-scratch-c1016.json'), 'utf-8');

/** What execa rejects with when `sf ... --json` exits non-zero. */
function sfFailure(stdout) {
  return Object.assign(new Error('Command failed with exit code 1: sf org create scratch --definition-file config/def.json --json'), {
    stdout,
    stderr: '',
    exitCode: 1,
  });
}

describe('createScratch — External Client App Dev Hub signup failure', () => {
  beforeEach(() => {
    vi.unstubAllEnvs();
    vi.stubEnv('SF_SCRATCH_SIGNUP_CONNECTED_APP', undefined);
    vi.stubEnv('SF_SCRATCH_SIGNUP_CALLBACK_URL', undefined);
  });

  it('U129: on signup error C-1016 the error prints the SF_SCRATCH_SIGNUP_CONNECTED_APP and callback URL workaround', async () => {
    execa.mockRejectedValueOnce(sfFailure(c1016Stdout()));
    const err = await createScratch(config, { alias: 'dev' }).catch((e) => e);
    expect(err).toBeInstanceOf(Error);
    expect(err.message).toMatch(/C-1016/);
    expect(err.message).toMatch(/External Client App/);
    expect(err.message).toMatch(/^\s*SF_SCRATCH_SIGNUP_CONNECTED_APP=PlatformCLI$/m);
    expect(err.message).toMatch(/^\s*SF_SCRATCH_SIGNUP_CALLBACK_URL=http:\/\/localhost:1717\/OauthRedirect$/m);
    expect(err.message).toContain('configure and approve the Connected App');
    expect(err.signupErrorCode).toBe('C-1016');
  });

  it('U129: the workaround is printed for an older CLI whose C-1016 error carries no workaround action', async () => {
    const older = JSON.parse(c1016Stdout());
    older.actions = older.actions.slice(0, 1);
    execa.mockRejectedValueOnce(sfFailure(JSON.stringify(older)));
    const err = await createScratch(config, {}).catch((e) => e);
    expect(err.message).toMatch(/^\s*SF_SCRATCH_SIGNUP_CONNECTED_APP=PlatformCLI$/m);
    expect(err.message).toMatch(/^\s*SF_SCRATCH_SIGNUP_CALLBACK_URL=http:\/\/localhost:1717\/OauthRedirect$/m);
  });

  it('U129: when both variables are already set, says so instead of repeating the workaround', async () => {
    vi.stubEnv('SF_SCRATCH_SIGNUP_CONNECTED_APP', 'PlatformCLI');
    vi.stubEnv('SF_SCRATCH_SIGNUP_CALLBACK_URL', 'http://localhost:1717/OauthRedirect');
    execa.mockRejectedValueOnce(sfFailure(c1016Stdout()));
    const err = await createScratch(config, {}).catch((e) => e);
    expect(err.message).toMatch(/already set/);
    expect(err.message).not.toMatch(/^\s*SF_SCRATCH_SIGNUP_CONNECTED_APP=PlatformCLI$/m);
  });

  it('U129: other create failures are passed through unchanged, without the workaround', async () => {
    const other = sfFailure(
      JSON.stringify({ ...JSON.parse(c1016Stdout()), message: 'The My Domain value you chose is already in use.', actions: ['See ... error code S-1019.'] }),
    );
    execa.mockRejectedValueOnce(other);
    const err = await createScratch(config, {}).catch((e) => e);
    expect(err).toBe(other);
    expect(err.message).not.toMatch(/SF_SCRATCH_SIGNUP/);
  });
});

describe('createScratch from a Dev Hub, an edition, a snapshot, a source org or a release', () => {
  const CLI = JSON.parse(readFileSync(path.join(FIXTURES, '..', 'sf-2.161.16', 'org-create-scratch.json'), 'utf-8'));
  const created = () => execa.mockResolvedValue({ stdout: JSON.stringify({ result: { username: 'u@scratch', orgId: '00D' } }) });
  const sent = (call = 0) => execa.mock.calls[call][1];
  const valueOf = (flag, call = 0) => (sent(call).includes(flag) ? sent(call)[sent(call).indexOf(flag) + 1] : undefined);
  const withScratch = (scratch) => ({ _projectRoot: '/project', scratch: { definitionFile: 'config/def.json', durationDays: 5, poolSize: 2, ...scratch } });

  beforeEach(() => {
    created();
    fs.pathExists.mockResolvedValue(true);
  });

  it('U128: every flag sfdt sends is a flag of the installed sf org create scratch, with the same three excluding each other', () => {
    const args = buildCreateArgs({ definitionFile: 'd.json', alias: 'a', durationDays: 3, targetDevHub: 'hub', edition: 'developer', release: 'preview' });
    const flags = args.filter((word) => word.startsWith('--')).map((word) => word.slice(2));
    expect(flags.sort()).toEqual(['alias', 'definition-file', 'duration-days', 'edition', 'json', 'release', 'target-dev-hub']);
    for (const flag of [...flags, 'snapshot', 'source-org']) expect(CLI.flags[flag], flag).toBeDefined();
    expect(CLI.flags.edition.exclusive.sort()).toEqual(['snapshot', 'source-org']);
    expect(CLI.flags.snapshot.exclusive.sort()).toEqual(['edition', 'source-org']);
    expect(CLI.flags['source-org'].exclusive.sort()).toEqual(['edition', 'snapshot']);
    expect(CLI.flags.release.exclusive).toBeUndefined();
    expect(CLI.flags['target-dev-hub'].exclusive).toBeUndefined();
  });

  it('U128: the flags reach sf as they are, each as the value of its own flag', async () => {
    await createScratch(config, { alias: 'dev', targetDevHub: 'hub', snapshot: 'nightly', release: 'preview' });
    expect(sent()).toEqual([
      'org', 'create', 'scratch', '--definition-file', 'config/def.json', '--json', '--alias', 'dev', '--duration-days', '5',
      '--target-dev-hub', 'hub', '--snapshot', 'nightly', '--release', 'preview',
    ]);
  });

  it.each([
    ['edition', '--edition', 'enterprise'],
    ['snapshot', '--snapshot', 'nightly'],
    ['sourceOrg', '--source-org', '00D000000000001'],
  ])('U128: %s from a flag is sent as %s', async (key, flag, value) => {
    await createScratch(config, { [key]: value });
    expect(valueOf(flag)).toBe(value);
    for (const other of ['--edition', '--snapshot', '--source-org'].filter((f) => f !== flag)) expect(sent()).not.toContain(other);
  });

  it('U128: without flags the values of config.scratch are used', async () => {
    await createScratch(withScratch({ targetDevHub: 'team-hub', sourceOrg: '00D000000000001', release: 'previous' }));
    expect(valueOf('--target-dev-hub')).toBe('team-hub');
    expect(valueOf('--source-org')).toBe('00D000000000001');
    expect(valueOf('--release')).toBe('previous');
  });

  it('U128: a flag wins over the config value of the same name', async () => {
    await createScratch(withScratch({ targetDevHub: 'team-hub', edition: 'developer', release: 'previous' }), { targetDevHub: 'my-hub', edition: 'enterprise', release: 'preview' });
    expect(valueOf('--target-dev-hub')).toBe('my-hub');
    expect(valueOf('--edition')).toBe('enterprise');
    expect(valueOf('--release')).toBe('preview');
    expect(sent().filter((word) => word === '--edition')).toHaveLength(1);
  });

  it.each([
    [{ snapshot: 'nightly' }, { edition: 'developer' }, '--edition', ['--snapshot', '--source-org']],
    [{ edition: 'developer' }, { snapshot: 'nightly' }, '--snapshot', ['--edition', '--source-org']],
    [{ edition: 'developer' }, { sourceOrg: '00D000000000001' }, '--source-org', ['--edition', '--snapshot']],
    [{ edition: 'developer', snapshot: 'nightly' }, { sourceOrg: '00D000000000001' }, '--source-org', ['--edition', '--snapshot']],
  ])('U128: with %j in the config, the flag %j wins and the config value it excludes is not sent', async (scratch, flags, flag, absent) => {
    await createScratch(withScratch(scratch), flags);
    expect(sent()).toContain(flag);
    for (const other of absent) expect(sent()).not.toContain(other);
  });

  it('U128: an empty config value is no value', async () => {
    await createScratch(withScratch({ targetDevHub: '', edition: '', snapshot: '', sourceOrg: '', release: '' }));
    expect(sent()).toEqual(['org', 'create', 'scratch', '--definition-file', 'config/def.json', '--json', '--duration-days', '5']);
    expect(fs.pathExists).not.toHaveBeenCalled();
  });

  it.each([
    [{ edition: 'developer', snapshot: 'nightly' }, /Use only one of --edition, --snapshot and --source-org/],
    [{ snapshot: 'nightly', sourceOrg: '00D000000000001' }, /Use only one of --edition, --snapshot and --source-org/],
  ])('U128: two of the three as flags (%j) are refused before sf is called', async (flags, message) => {
    await expect(createScratch(config, flags)).rejects.toThrow(message);
    expect(execa).not.toHaveBeenCalled();
  });

  it('U128: two of the three in the config are refused, with the keys named, unless a flag chooses', async () => {
    const both = withScratch({ edition: 'developer', snapshot: 'nightly' });
    await expect(createScratch(both)).rejects.toThrow(/scratch\.edition and scratch\.snapshot, .*keep one, or choose with one of --edition, --snapshot and --source-org/);
    expect(execa).not.toHaveBeenCalled();
    await createScratch(both, { sourceOrg: '00D000000000001' });
    expect(valueOf('--source-org')).toBe('00D000000000001');
  });

  it.each([
    ['edition', 'developer'],
    ['snapshot', 'nightly'],
    ['sourceOrg', '00D000000000001'],
  ])('U128: with %s and no definition file on disk, the org is created without --definition-file', async (key, value) => {
    fs.pathExists.mockResolvedValue(false);
    await createScratch({ _projectRoot: '/project' }, { [key]: value });
    expect(fs.pathExists).toHaveBeenCalledWith(path.resolve('config/project-scratch-def.json'));
    expect(sent()).not.toContain('--definition-file');
    expect(sent().slice(0, 4)).toEqual(['org', 'create', 'scratch', '--json']);
    fs.pathExists.mockClear();
    execa.mockClear();
    await createScratch(withScratch({ [key]: value }));
    expect(sent()).not.toContain('--definition-file');
  });

  it('U128: a definition file that is there is still sent with an edition, a snapshot or a source org', async () => {
    await createScratch(config, { snapshot: 'nightly' });
    expect(valueOf('--definition-file')).toBe('config/def.json');
  });

  it('U128: without one of the three the definition file is sent as before, there or not', async () => {
    fs.pathExists.mockResolvedValue(false);
    await createScratch({ _projectRoot: '/project' }, { targetDevHub: 'hub', release: 'preview' });
    expect(valueOf('--definition-file')).toBe('config/project-scratch-def.json');
    expect(fs.pathExists).not.toHaveBeenCalled();
  });

  it.each([
    ['targetDevHub', '--json'],
    ['edition', '-e'],
    ['snapshot', '--target-dev-hub=other'],
    ['sourceOrg', '-x'],
    ['release', '--wait'],
    ['alias', '--set-default'],
  ])('U128: a %s that starts with "-" (%s) is refused, from a flag and from the config, and sf is not called', async (key, value) => {
    await expect(createScratch(config, { [key]: value })).rejects.toThrow(/must not start with "-"/);
    if (key !== 'alias') await expect(createScratch(withScratch({ [key]: value }))).rejects.toThrow(/must not start with "-"/);
    expect(execa).not.toHaveBeenCalled();
  });

  it('U128: a definition file whose name starts with "-" is refused', async () => {
    await expect(createScratch(withScratch({ definitionFile: '-f.json' }))).rejects.toThrow(/must not start with "-"/);
    expect(execa).not.toHaveBeenCalled();
  });

  it('V15: every org of the pool is created with the same flags and config values, flags first', async () => {
    fs.readJson.mockResolvedValueOnce({ size: 2, members: [] });
    const res = await ensurePool(withScratch({ targetDevHub: 'team-hub', edition: 'developer', release: 'previous' }), { desiredSize: 2, snapshot: 'nightly', release: 'preview' });
    expect(res.created).toBe(2);
    expect(execa).toHaveBeenCalledTimes(2);
    for (const call of [0, 1]) {
      expect(valueOf('--target-dev-hub', call)).toBe('team-hub');
      expect(valueOf('--snapshot', call)).toBe('nightly');
      expect(valueOf('--release', call)).toBe('preview');
      expect(sent(call)).not.toContain('--edition');
      expect(valueOf('--alias', call)).toMatch(/^sfdt-pool-\d+-\d$/);
    }
  });

  it('V15: the pool reads config.scratch when no flag is given, and creates without a definition file that is not there', async () => {
    fs.readJson.mockResolvedValueOnce({ size: 1, members: [] });
    fs.pathExists.mockResolvedValue(false);
    await ensurePool(withScratch({ targetDevHub: 'team-hub', snapshot: 'nightly' }), { desiredSize: 1 });
    expect(valueOf('--target-dev-hub')).toBe('team-hub');
    expect(valueOf('--snapshot')).toBe('nightly');
    expect(sent()).not.toContain('--definition-file');
  });

  it('V15: a pool whose flags exclude each other creates nothing and leaves the pool file alone', async () => {
    fs.readJson.mockResolvedValueOnce({ size: 2, members: [] });
    await expect(ensurePool(config, { desiredSize: 2, edition: 'developer', snapshot: 'nightly' })).rejects.toThrow(/Use only one of/);
    expect(execa).not.toHaveBeenCalled();
    expect(fs.writeJson).not.toHaveBeenCalled();
  });
});

