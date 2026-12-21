import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('execa', () => ({ execa: vi.fn() }));
vi.mock('fs-extra', () => ({ default: { readJson: vi.fn(), writeJson: vi.fn(), ensureDir: vi.fn() } }));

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

// `sf org create scratch --json` error envelope for signup error C-1016, built by
// the installed Salesforce CLI 2.161.16's own code (@salesforce/core 9.6.0
// checkScratchOrgInfoForErrors raising the error, sf-plugins-core 13.0.9
// SfCommandError.toJson() serializing it as SfCommand.catch() does). The stack
// trace is scrubbed; nothing else in it is org- or user-specific.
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
    // One variable per line, ready to copy into a shell or a CI variable list.
    expect(err.message).toMatch(/^\s*SF_SCRATCH_SIGNUP_CONNECTED_APP=PlatformCLI$/m);
    expect(err.message).toMatch(/^\s*SF_SCRATCH_SIGNUP_CALLBACK_URL=http:\/\/localhost:1717\/OauthRedirect$/m);
    // sf's own explanation is kept.
    expect(err.message).toContain('configure and approve the Connected App');
    expect(err.signupErrorCode).toBe('C-1016');
  });

  it('U129: the workaround is printed for an older CLI whose C-1016 error carries no workaround action', async () => {
    const older = JSON.parse(c1016Stdout());
    older.actions = older.actions.slice(0, 1); // the shape before the CLI added its ECA hint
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
