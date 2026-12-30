import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'fs-extra';
import os from 'os';
import path from 'path';
import { execFileSync } from 'child_process';
import { fileURLToPath } from 'url';

vi.mock('execa', async (original) => ({ ...(await original()), execa: vi.fn() }));
vi.mock('../../src/lib/source-tracking.js', async (original) => ({ ...(await original()), orgTracksSource: vi.fn() }));

import { execa } from 'execa';
import { orgTracksSource } from '../../src/lib/source-tracking.js';
import { whyCache, previewTrackedPull, trackedPull, runTrackedPull, uncommittedFilesOf, recordTrackedPull, conflictLines } from '../../src/lib/tracked-pull.js';
import { initCache, getRecordedMembers, recordMembers } from '../../src/lib/pull-cache.js';

const FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', 'sf-2.161.16');
const fixture = (name) => fs.readFileSync(path.join(FIXTURES, name), 'utf8').replaceAll('<project>', '/project');
const sfAnswers = (name, exitCode = 0) => execa.mockResolvedValue({ exitCode, stdout: fixture(name), stderr: '' });

beforeEach(() => vi.resetAllMocks());

describe('whyCache', () => {
  it('U019: an org with source tracking, or one sf has no record for, is pulled with its tracking', async () => {
    orgTracksSource.mockResolvedValue(true);
    expect(await whyCache({}, 'dev')).toBeNull();
    orgTracksSource.mockResolvedValue(null);
    expect(await whyCache({}, 'dev')).toBeNull();
  });

  it('U019: the cache stays for an org without source tracking, for --full and for a project that names its metadata types', async () => {
    orgTracksSource.mockResolvedValue(false);
    expect(await whyCache({}, 'prod')).toMatch(/prod has no source tracking/);

    orgTracksSource.mockResolvedValue(true);
    expect(await whyCache({}, 'dev', { full: true })).toMatch(/--full/);
    expect(await whyCache({ pullConfig: { metadataTypes: ['ApexClass'] } }, 'dev')).toMatch(/pullConfig\.metadataTypes/);
    expect(await whyCache({ pullConfig: { metadataTypes: [] } }, 'dev')).toBeNull();
  });
});

describe('previewTrackedPull', () => {
  it('U019: reads what the org changed, what it deleted and what conflicts from sf project retrieve preview', async () => {
    sfAnswers('project-retrieve-preview-real.json');

    const preview = await previewTrackedPull('dev', { cwd: '/project' });

    expect(execa).toHaveBeenCalledWith('sf', ['project', 'retrieve', 'preview', '--target-org', 'dev', '--json'], expect.objectContaining({ cwd: '/project' }));
    expect(preview.tracked).toBe(true);
    expect(preview.changes).toEqual([
      { type: 'ApexClass', fullName: 'N1DriftA', state: 'Changed' },
      { type: 'Profile', fullName: 'Admin', state: 'New' },
      { type: 'ApexClass', fullName: 'N1DriftE', state: 'New' },
      { type: 'ApexClass', fullName: 'N1DriftC', state: 'Deleted' },
    ]);
    expect(preview.conflicts).toEqual([{ type: 'ApexClass', fullName: 'N1DriftB', filePath: 'force-app/main/default/classes/N1DriftB.cls-meta.xml' }]);
  });

  it('U019: the error name of an org without source tracking is the answer "not tracked", and any other error is thrown', async () => {
    sfAnswers('project-retrieve-preview-not-tracked.json', 1);
    expect(await previewTrackedPull('prod', { cwd: '/project' })).toEqual({ tracked: false });

    execa.mockResolvedValue({ exitCode: 1, stdout: JSON.stringify({ status: 1, name: 'NamedOrgNotFoundError', message: 'No authorization information found for nope.' }), stderr: '' });
    await expect(previewTrackedPull('nope', { cwd: '/project' })).rejects.toThrow(/No authorization information found for nope/);
  });
});

describe('trackedPull', () => {
  it('U019: retrieves with the tracking of the org and without --ignore-conflicts, and returns the files that changed', async () => {
    sfAnswers('project-retrieve-start-tracked-real.json');

    const pulled = await trackedPull('dev', { cwd: '/project' });

    const [, args] = execa.mock.calls[0];
    expect(args).toEqual(['project', 'retrieve', 'start', '--target-org', 'dev', '--json']);
    expect(args).not.toContain('--ignore-conflicts');
    expect(pulled).toEqual({
      tracked: true,
      conflicts: [],
      synced: [{ type: 'ApexClass', name: 'X9Beta', lastModified: '2026-12-30T00:00:00.000Z', lastModifiedById: '005000000000000AAA', lastModifiedByName: 'User User' }],
      files: [
        { type: 'ApexClass', fullName: 'X9Beta', state: 'Changed', filePath: 'force-app/main/default/classes/X9Beta.cls' },
        { type: 'ApexClass', fullName: 'X9Beta', state: 'Changed', filePath: 'force-app/main/default/classes/X9Beta.cls-meta.xml' },
      ],
    });
  });

  it('U019: a conflict is returned with the file of each component, and nothing else', async () => {
    sfAnswers('project-retrieve-start-source-conflict-error-real.json', 1);

    const pulled = await trackedPull('dev', { cwd: '/project' });

    expect(pulled.tracked).toBe(true);
    expect(pulled.files).toEqual([]);
    expect(pulled.conflicts).toEqual([
      { type: 'MutingPermissionSet', fullName: 'Widget_Mute', filePath: 'force-app/main/default/mutingpermissionsets/Widget_Mute.mutingpermissionset-meta.xml' },
      { type: 'PermissionSetGroup', fullName: 'Widget_Group', filePath: 'force-app/main/default/permissionsetgroups/Widget_Group.permissionsetgroup-meta.xml' },
      { type: 'PermissionSet', fullName: 'Widget_Access', filePath: 'force-app/main/default/permissionsets/Widget_Access.permissionset-meta.xml' },
    ]);
  });

  it('U019: sf saying that the org has no source tracking is the answer "not tracked"', async () => {
    execa.mockResolvedValue({ exitCode: 1, stdout: JSON.stringify({ status: 1, name: 'noSourceTracking', message: 'Unable to track changes in your source files.' }), stderr: '' });
    expect(await trackedPull('prod', { cwd: '/project' })).toEqual({ tracked: false });
  });

  it('U019: a component the org could not give, another error and an unreadable answer are errors', async () => {
    execa.mockResolvedValue({ exitCode: 0, stdout: JSON.stringify({ status: 0, result: { success: true, files: [{ type: 'ApexClass', fullName: 'Gone', state: 'Failed', error: 'Entity of type ApexClass named Gone cannot be found' }] } }), stderr: '' });
    await expect(trackedPull('dev', { cwd: '/project' })).rejects.toThrow(/ApexClass Gone: Entity of type ApexClass named Gone cannot be found/);

    execa.mockResolvedValue({ exitCode: 1, stdout: JSON.stringify({ status: 1, name: 'SomethingElse', message: 'boom' }), stderr: '' });
    await expect(trackedPull('dev', { cwd: '/project' })).rejects.toThrow(/boom/);

    execa.mockResolvedValue({ exitCode: 0, stdout: 'not json', stderr: '' });
    await expect(trackedPull('dev', { cwd: '/project' })).rejects.toThrow(/could not be read/);
  });
});

describe('recordTrackedPull', () => {
  let cacheDir;
  beforeEach(async () => { cacheDir = await fs.mkdtemp(path.join(os.tmpdir(), 'sfdt-x9-cache-')); });
  afterEach(() => fs.remove(cacheDir));

  it('U019: records what the org says about each retrieved component, and drops the record of one it deleted or gave no date for', () => {
    const seed = initCache(cacheDir, 'dev');
    recordMembers(seed, ['Kept', 'Changed', 'Gone', 'NoDate'].map((name) => ({ type: 'ApexClass', name, lastModified: '2026-01-01T00:00:00.000Z' })));
    seed.close();

    recordTrackedPull(cacheDir, 'dev', {
      synced: [{ type: 'ApexClass', name: 'Changed', lastModified: '2026-12-30T00:00:00.000Z', lastModifiedById: '005000000000000AAA', lastModifiedByName: 'User User' }],
      files: [
        { type: 'ApexClass', fullName: 'Changed', state: 'Changed' },
        { type: 'ApexClass', fullName: 'Gone', state: 'Deleted' },
        { type: 'ApexClass', fullName: 'NoDate', state: 'Changed' },
      ],
    });

    const db = initCache(cacheDir, 'dev');
    const recorded = getRecordedMembers(db, 'ApexClass');
    db.close();
    expect([...recorded.keys()].sort()).toEqual(['changed', 'kept']);
    expect(recorded.get('changed')).toMatchObject({ lastModified: '2026-12-30T00:00:00.000Z', lastModifiedByName: 'User User' });
    expect(recorded.get('kept').lastModified).toBe('2026-01-01T00:00:00.000Z');
  });

  it('U019: a cache that cannot be opened does not fail the pull', () => {
    expect(() => recordTrackedPull(path.join(cacheDir, 'file\0bad'), 'dev', { synced: [], files: [] })).not.toThrow();
  });
});

describe('conflictLines', () => {
  it('U019: names each component once with all its files, and both ways to go on', () => {
    const lines = conflictLines('dev', [
      { type: 'ApexClass', fullName: 'Both', filePath: 'classes/Both.cls' },
      { type: 'ApexClass', fullName: 'Both', filePath: 'classes/Both.cls-meta.xml' },
      { type: 'Profile', fullName: 'Admin', filePath: null },
    ]);
    expect(lines[0]).toBe('2 component(s) changed both in dev and in the local source. Nothing was retrieved:');
    expect(lines).toContain('  ApexClass Both: classes/Both.cls, classes/Both.cls-meta.xml');
    expect(lines).toContain('  Profile Admin');
    expect(lines.join('\n')).toContain('sf project retrieve start --ignore-conflicts --target-org dev');
    expect(lines.join('\n')).toContain('sf project deploy start --ignore-conflicts --target-org dev');
  });
});

describe('uncommittedFilesOf', () => {
  let project;
  const git = (...args) => execFileSync('git', args, { cwd: project, stdio: 'pipe' });
  const config = () => ({ _projectRoot: project, defaultSourcePath: 'force-app/main/default' });
  const CLASS_META = '<?xml version="1.0" encoding="UTF-8"?>\n<ApexClass xmlns="http://soap.sforce.com/2006/04/metadata">\n    <apiVersion>68.0</apiVersion>\n</ApexClass>\n';
  const writeClass = async (name, body) => {
    await fs.outputFile(path.join(project, 'force-app/main/default/classes', `${name}.cls`), body);
    await fs.outputFile(path.join(project, 'force-app/main/default/classes', `${name}.cls-meta.xml`), CLASS_META);
  };
  const delta = (...names) => new Map([['ApexClass', new Set(names)]]);

  beforeEach(async () => {
    const { execa: real } = await vi.importActual('execa');
    execa.mockImplementation(real);
    project = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), 'sfdt-x9-pull-'));
    await fs.writeJson(path.join(project, 'sfdx-project.json'), { packageDirectories: [{ path: 'force-app', default: true }], sourceApiVersion: '68.0' });
    await writeClass('Clean', 'public class Clean {}');
    await writeClass('Edited', 'public class Edited {}');
  });

  afterEach(() => fs.remove(project));

  it('U019: names the files of the components to retrieve that hold uncommitted changes, and no other file', async () => {
    git('init', '-q');
    git('add', '-A');
    git('-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-q', '-m', 'init');
    await writeClass('Edited', 'public class Edited { /* local work */ }');
    await writeClass('Fresh', 'public class Fresh {}');

    expect(await uncommittedFilesOf(config(), delta('Clean'))).toEqual([]);
    expect(await uncommittedFilesOf(config(), delta('Clean', 'Edited', 'Fresh', 'OnlyInOrg'))).toEqual([
      'force-app/main/default/classes/Edited.cls',
      'force-app/main/default/classes/Fresh.cls',
      'force-app/main/default/classes/Fresh.cls-meta.xml',
    ]);
  });

  it('U019: a project in a subfolder of its repository is guarded too', async () => {
    const repository = project;
    git('init', '-q');
    await fs.outputFile(path.join(repository, 'README.md'), 'top');
    project = path.join(repository, 'sf');
    await writeClass('Edited', 'public class Edited {}');
    git('add', '-A');
    git('-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-q', '-m', 'init');
    await writeClass('Edited', 'public class Edited { /* local work */ }');
    const found = await uncommittedFilesOf(config(), delta('Edited'));
    project = repository;
    expect(found).toEqual(['force-app/main/default/classes/Edited.cls']);
  });

  it('U019: answers null when git cannot say, as in a folder that is no repository', async () => {
    expect(await uncommittedFilesOf(config(), delta('Edited'))).toBeNull();
  });
});

describe('runTrackedPull', () => {
  let project;
  let cacheDir;
  let sfCalls;
  const git = (...args) => execFileSync('git', args, { cwd: project, stdio: 'pipe' });
  const config = () => ({ _projectRoot: project, defaultSourcePath: 'force-app/main/default' });
  const classFile = (name) => path.join(project, 'force-app/main/default/classes', `${name}.cls`);
  const previewOf = ({ toRetrieve = [], toDelete = [], conflicts = [] }) => {
    const row = (name) => ({ type: 'ApexClass', fullName: name, path: classFile(name), projectRelativePath: `force-app/main/default/classes/${name}.cls` });
    return JSON.stringify({ status: 0, result: { ignored: [], toRetrieve: toRetrieve.map(row), toDelete: toDelete.map(row), conflicts: conflicts.map(row) } });
  };
  const sfAnswersWith = async (preview, retrieve = fixture('project-retrieve-start-tracked-real.json')) => {
    const { execa: real } = await vi.importActual('execa');
    execa.mockImplementation((bin, args, options) => {
      if (bin !== 'sf') return real(bin, args, options);
      sfCalls.push(args.slice(0, 3).join(' '));
      return Promise.resolve({ exitCode: 0, stdout: args[2] === 'preview' ? preview : retrieve, stderr: '' });
    });
  };

  beforeEach(async () => {
    sfCalls = [];
    project = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), 'sfdt-x9-tracked-'));
    cacheDir = path.join(project, '.sfdt', 'cache');
    await fs.writeJson(path.join(project, 'sfdx-project.json'), { packageDirectories: [{ path: 'force-app', default: true }], sourceApiVersion: '68.0' });
    for (const name of ['Changed', 'Gone']) {
      await fs.outputFile(classFile(name), `public class ${name} {}`);
      await fs.outputFile(`${classFile(name)}-meta.xml`, '<?xml version="1.0" encoding="UTF-8"?>\n<ApexClass xmlns="http://soap.sforce.com/2006/04/metadata">\n    <apiVersion>68.0</apiVersion>\n</ApexClass>\n');
    }
    await fs.outputFile(path.join(project, '.gitignore'), '.sfdt/\n');
    git('init', '-q');
    git('add', '-A');
    git('-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-q', '-m', 'init');
  });

  afterEach(() => fs.remove(project));

  it('U019: a class the org deleted that holds uncommitted work stops the pull before the retrieve, which would delete the file without a conflict', async () => {
    await sfAnswersWith(previewOf({ toRetrieve: ['Changed'], toDelete: ['Gone'] }));
    await fs.appendFile(classFile('Gone'), '// uncommitted work');

    const outcome = await runTrackedPull(config(), 'dev', { cwd: project, cacheDir });

    expect(sfCalls).toEqual(['project retrieve preview']);
    expect(outcome).toMatchObject({ tracked: true, ok: false, components: 0 });
    expect(outcome.lines).toContain('1 file(s) that the pull would overwrite or delete hold uncommitted changes. Nothing was retrieved:');
    expect(outcome.lines).toContain('  force-app/main/default/classes/Gone.cls');
    expect(await fs.readFile(classFile('Gone'), 'utf8')).toContain('// uncommitted work');
  });

  it('U019: without git a pull that would delete files stops and names them, and one that only changes files goes on', async () => {
    await fs.remove(path.join(project, '.git'));
    await sfAnswersWith(previewOf({ toRetrieve: ['Changed'], toDelete: ['Gone'] }));

    const outcome = await runTrackedPull(config(), 'dev', { cwd: project, cacheDir });

    expect(sfCalls).toEqual(['project retrieve preview']);
    expect(outcome).toMatchObject({ tracked: true, ok: false });
    expect(outcome.lines).toContain('  force-app/main/default/classes/Gone.cls');
    await sfAnswersWith(previewOf({ toRetrieve: ['Changed'] }));
    expect(await runTrackedPull(config(), 'dev', { cwd: project, cacheDir })).toMatchObject({ ok: true });
  });

  it('U019: a file of a deleted component that git ignores stops the pull, and one that is only overwritten does not', async () => {
    await fs.outputFile(path.join(project, '.gitignore'), '.sfdt/\nIgnored*.cls*\n');
    git('add', '-A');
    git('-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-q', '-m', 'ignore');
    await fs.copy(classFile('Gone'), classFile('Ignored'));
    await fs.copy(`${classFile('Gone')}-meta.xml`, `${classFile('Ignored')}-meta.xml`);
    await sfAnswersWith(previewOf({ toRetrieve: ['Changed'], toDelete: ['Gone', 'Ignored'] }));

    const outcome = await runTrackedPull(config(), 'dev', { cwd: project, cacheDir });

    expect(sfCalls).toEqual(['project retrieve preview']);
    expect(outcome).toMatchObject({ tracked: true, ok: false });
    expect(outcome.lines.filter((line) => line.startsWith('  force-app'))).toEqual([
      '  force-app/main/default/classes/Ignored.cls', '  force-app/main/default/classes/Ignored.cls-meta.xml',
    ]);
    expect(outcome.lines.join()).toMatch(/2 file\(s\) belong to components that were deleted in dev/);
    await sfAnswersWith(previewOf({ toRetrieve: ['Ignored'], toDelete: ['Gone'] }));
    expect(await runTrackedPull(config(), 'dev', { cwd: project, cacheDir })).toMatchObject({ ok: true });
  });

  it.each(['force-app', '.'])('U019: a package directory next to the project is guarded too, with %s as the other one', async (own) => {
    const inside = path.join(project, 'sf');
    await fs.outputFile(path.join(project, 'shared/classes/Side.cls'), 'public class Side {}');
    await fs.ensureDir(inside);
    git('add', '-A');
    git('-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-q', '-m', 'side');
    const { execa: real } = await vi.importActual('execa');
    execa.mockImplementation(real);
    const settings = { _projectRoot: inside, packageDirectories: [{ path: own }, { path: '../shared' }] };
    const side = new Map([['ApexClass', new Set(['Side'])]]);
    expect(await uncommittedFilesOf(settings, side)).toEqual([]);
    await fs.appendFile(path.join(project, 'shared/classes/Side.cls'), '// work');
    expect(await uncommittedFilesOf(settings, side)).toEqual(['../shared/classes/Side.cls']);
  });

  it('U019: a pull that is cancelled during the preview does not retrieve, and lets the preview end', async () => {
    const stop = new AbortController();
    await sfAnswersWith(previewOf({ toRetrieve: ['Changed'], toDelete: ['Gone'] }));
    const answer = execa.getMockImplementation();
    execa.mockImplementation((...call) => {
      if (call[0] === 'sf') stop.abort();
      return answer(...call);
    });

    await expect(runTrackedPull(config(), 'dev', { cwd: project, cacheDir, signal: stop.signal })).rejects.toThrow('The pull was cancelled');

    expect(sfCalls).toEqual(['project retrieve preview']);
    expect(Object.keys(execa.mock.calls.find(([bin]) => bin === 'sf')[2]).sort()).toEqual(['cwd', 'reject']);
  });

  it('U019: a retrieve that brings none of the changes the preview listed fails, and points to a full pull', async () => {
    const nothing = JSON.stringify({ status: 0, result: { success: true, files: [], fileProperties: [] } });
    await sfAnswersWith(previewOf({ toRetrieve: ['Changed'] }), nothing);
    const outcome = await runTrackedPull(config(), 'dev', { cwd: project, cacheDir });
    expect(outcome).toMatchObject({ tracked: true, ok: false, components: 0 });
    expect(outcome.lines.join('\n')).toMatch(/listed 1 component\(s\) to retrieve from dev, but the Salesforce CLI retrieved none[^]*sfdt pull --full/);
    await sfAnswersWith(previewOf({ toDelete: ['Gone'] }), nothing);
    expect(await runTrackedPull(config(), 'dev', { cwd: project, cacheDir })).toMatchObject({ ok: true });
  });

  it('U019: a conflict in the preview stops the pull before the retrieve, which would already delete what the org deleted, and names every file of the component', async () => {
    await sfAnswersWith(previewOf({ toDelete: ['Gone'], conflicts: ['Changed'] }));

    const outcome = await runTrackedPull(config(), 'dev', { cwd: project, cacheDir });

    expect(sfCalls).toEqual(['project retrieve preview']);
    expect(outcome).toMatchObject({ tracked: true, ok: false, components: 0 });
    expect(outcome.lines[0]).toMatch(/^Pulling with the source tracking of dev/);
    expect(outcome.lines).toContain('1 component(s) changed both in dev and in the local source. Nothing was retrieved:');
    expect(outcome.lines).toContain('  ApexClass Changed: force-app/main/default/classes/Changed.cls, force-app/main/default/classes/Changed.cls-meta.xml');
  });

  it('U019: with a clean tree it retrieves, records the sync and says what came', async () => {
    await sfAnswersWith(previewOf({ toRetrieve: ['Changed'] }));

    const outcome = await runTrackedPull(config(), 'dev', { cwd: project, cacheDir });

    expect(sfCalls).toEqual(['project retrieve preview', 'project retrieve start']);
    expect(outcome).toMatchObject({ tracked: true, ok: true, components: 1 });
    expect(outcome.lines).toContain('Retrieved 1 component(s) from dev: 1 changed or new, 0 deleted.');
    const db = initCache(cacheDir, 'dev');
    const recorded = getRecordedMembers(db, 'ApexClass');
    db.close();
    expect([...recorded.keys()]).toEqual(['x9beta']);
  });

  it('U019: with nothing in the preview it retrieves nothing and says so', async () => {
    await sfAnswersWith(previewOf({}));

    const outcome = await runTrackedPull(config(), 'dev', { cwd: project, cacheDir });

    expect(sfCalls).toEqual(['project retrieve preview']);
    expect(outcome).toMatchObject({ tracked: true, ok: true, components: 0 });
    expect(outcome.lines.at(-1)).toBe('Nothing to pull: dev has no changes since the last retrieve or deploy of this project.');
  });

  it('U019: an org without source tracking is handed back, by the preview or by the retrieve', async () => {
    await sfAnswersWith(fixture('project-retrieve-preview-not-tracked.json'));
    execa.mockImplementation(() => Promise.resolve({ exitCode: 1, stdout: fixture('project-retrieve-preview-not-tracked.json'), stderr: '' }));

    expect(await runTrackedPull(config(), 'prod', { cwd: project, cacheDir })).toEqual({ tracked: false });
  });
});
