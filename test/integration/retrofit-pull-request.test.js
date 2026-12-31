import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { createBackupProject, startingOrg, classFiles } from '../helpers/file-org.js';

vi.setConfig({ testTimeout: 60_000 });

const BRANCH = 'sfdt-retrofit/prod';
const SOURCE = 'force-app/main/default';
const FAKE_GH = path.join(import.meta.dirname, '..', 'helpers', 'fake-gh.mjs');

let project;
let org;
let ghFile;
beforeEach(() => {
  project = createBackupProject();
  org = startingOrg();
  ghFile = path.join(project.root, 'gh.json');
  setGh({ prs: [], calls: [] });
  fs.writeFileSync(path.join(project.root, 'bin', 'gh'), `#!/usr/bin/env bash\nexec "${process.execPath}" "${FAKE_GH}" "$@"\n`, { mode: 0o755 });
  project.git('config', `url.${project.remote}.insteadOf`, 'https://github.com/acme/app.git');
  project.git('remote', 'set-url', 'origin', 'https://github.com/acme/app.git');
});
afterEach(() => project.cleanup());

const setGh = (state) => fs.writeFileSync(ghFile, JSON.stringify(state));
const gh = () => JSON.parse(fs.readFileSync(ghFile, 'utf8'));
const change = (edit) => {
  edit(org);
  project.setOrg(org);
};
const start = (args = [], env = {}) => project.run(['retrofit', '--source', 'prod', '--metadata', 'ApexClass', '--pull-request', ...args], { env: { GH_STATE: ghFile, ...env } });
const retrofit = (args = [], env = {}) => {
  const { code, out, err } = start(['--json', ...args], env);
  if (!out) throw new Error(`no JSON (exit ${code}): ${err}`);
  const envelope = JSON.parse(out);
  return { code, err, envelope, result: envelope.result ?? envelope.data, message: envelope.error?.message ?? envelope.message ?? JSON.stringify(envelope) };
};
const remoteTip = (ref = BRANCH) => project.remoteGit('rev-parse', ref);
const remoteFiles = () => project.remoteGit('ls-tree', '-r', '--name-only', BRANCH).split('\n');

describe('sfdt retrofit --pull-request', () => {
  it('G10: pushes the retrofit on a branch of its own, opens a pull request and leaves the checkout as it was', () => {
    project.write('notes.txt', 'mine\n');
    const head = project.git('rev-parse', 'HEAD');
    const { code, result } = retrofit();
    expect(code).toBe(0);
    expect(result).toMatchObject({
      ok: true, committed: true, deployed: false,
      pullRequest: { action: 'created', branch: BRANCH, base: 'main', url: 'https://github.com/acme/app/pull/1', sha: remoteTip() },
    });
    expect(remoteFiles()).toContain(`${SOURCE}/classes/Alpha.cls`);
    expect(remoteFiles()).not.toContain('notes.txt');
    expect(project.remoteGit('rev-parse', `${BRANCH}^`)).toBe(head);
    expect(project.git('rev-parse', 'HEAD')).toBe(head);
    expect(project.git('symbolic-ref', '--short', 'HEAD')).toBe('main');
    expect(project.git('status', '--porcelain')).toBe('?? notes.txt');
    expect(fs.readdirSync(path.join(project.dir, 'force-app'))).toEqual([]);
    expect(gh().prs).toMatchObject([{ headRefName: BRANCH, baseRefName: 'main', title: 'chore: retrofit metadata from prod' }]);
    expect(project.sfCalls().join()).not.toMatch(/deploy/);
  });


  it.each([['ignores', '.sf/\n'], ['does not ignore', '']])('G10: never retrieves inside the project, so its source tracking stays as it was, when git %s .sf', (_name, ignored) => {
    project.write('.gitignore', ignored);
    project.git('add', '-A');
    project.git('commit', '-q', '-m', 'ignore');
    project.git('push', '-q', 'origin', 'main');
    const temp = path.join(project.root, 'temp');
    fs.mkdirSync(temp);
    expect(retrofit([], { TMPDIR: temp }).code).toBe(0);
    expect(fs.existsSync(path.join(project.dir, '.sf', 'orgs'))).toBe(false);
    expect(project.sfCalls().filter((call) => call.startsWith('project retrieve')).every((call) => call.includes('--ignore-conflicts'))).toBe(true);
    expect(remoteFiles().filter((file) => file.startsWith('.sf/'))).toEqual([]);
    expect(project.git('worktree', 'list').split('\n')).toHaveLength(1);
    expect(fs.readdirSync(temp).filter((name) => name.startsWith('sfdt-retrofit-'))).toEqual([]);
  });

  it('G10: a batch that fails after another wrote files leaves nothing in the project, and the next run works', () => {
    change((state) => { state.retrieveFails = 'ApexClass:Gamma'; });
    const { code, message } = retrofit();
    expect(code).toBe(1);
    expect(message).toMatch(/Retrieved 2 of 3 [^]*the org did not answer[^]*Nothing was committed or pushed, and the project is as it was\./);
    expect(remoteFiles).toThrow();
    expect(project.git('status', '--porcelain')).toBe('');
    expect(project.git('worktree', 'list').split('\n')).toHaveLength(1);
    change((state) => { delete state.retrieveFails; });
    expect(retrofit().result.pullRequest.action).toBe('created');
  });

  it('G10: runs no hook for its checkout or push, and reads the .forceignore as it is in the project, not as it was committed', () => {
    project.write('.forceignore', '**/Beta.*\n');
    project.git('add', '-A');
    project.git('commit', '-q', '-m', 'ignore');
    project.git('push', '-q', 'origin', 'main');
    fs.rmSync(path.join(project.dir, '.forceignore'));
    const ran = path.join(project.root, 'hook-ran');
    for (const hook of ['post-index-change', 'post-checkout', 'pre-push']) {
      fs.writeFileSync(path.join(project.dir, '.git', 'hooks', hook), `#!/bin/sh\necho "${hook} $PWD" >> "${ran}"\n`, { mode: 0o755 });
    }
    const seen = path.join(project.root, 'seen');
    change((state) => { state.duringRetrieve = `ls -a > "${seen}"`; });
    expect(retrofit().code).toBe(0);
    expect(fs.existsSync(ran) ? fs.readFileSync(ran, 'utf8') : '').not.toMatch(/post-checkout|pre-push|sfdt-retrofit/);
    expect(fs.readFileSync(seen, 'utf8')).toContain('sfdx-project.json');
    expect(fs.readFileSync(seen, 'utf8')).not.toContain('.forceignore');
    expect(remoteFiles()).toContain('.forceignore');
  });

  it.each([
    ['.forceignore', 'false'],
    ['sfdx-project.json', 'false'],
    ['.ForceIgnore', 'false'],
    ['.forceignore', 'true'],
    ['sfdx-project.json', 'true'],
  ])('G10: never commits what a link named %s leads to, with the project root as the package directory and core.sparseCheckout %s', (name, sparse) => {
    project.git('config', 'core.sparseCheckout', sparse);
    const settings = { packageDirectories: [{ path: '.', default: true }], sourceApiVersion: '68.0' };
    const outside = path.join(project.root, 'outside');
    fs.writeFileSync(outside, name === 'sfdx-project.json' ? JSON.stringify({ ...settings, note: 'SECRET' }) : '# SECRET\n');
    project.write('sfdx-project.json', JSON.stringify(settings));
    fs.rmSync(path.join(project.dir, name), { force: true });
    fs.symlinkSync(outside, path.join(project.dir, name));
    project.git('add', '-A');
    project.git('commit', '-q', '-m', 'link');
    project.git('push', '-q', 'origin', 'main');
    const { code, message } = retrofit();
    expect(code, message).toBe(0);
    const changed = project.remoteGit('diff', '--name-only', 'main', BRANCH).split('\n');
    expect(changed.some((file) => file.endsWith('classes/Alpha.cls'))).toBe(true);
    expect(changed.filter((file) => !file.includes('classes/'))).toEqual([]);
    expect(project.remoteGit('show', `${BRANCH}:${name}`)).toBe(outside);
  });

  it('G10: names the open pull request when the org went back to what the branch holds', () => {
    project.write(`${SOURCE}/classes/.gitkeep`, '');
    project.git('add', '-A');
    project.git('commit', '-q', '-m', 'keep');
    project.git('push', '-q', 'origin', 'main');
    retrofit();
    change((state) => { state.types.ApexClass = {}; });
    const { code, envelope, result } = retrofit();
    expect(code).toBe(0);
    expect(result.committed).toBe(false);
    expect(envelope.warnings.join()).toMatch(/open pull request https:\/\/github\.com\/acme\/app\/pull\/1 holds changes that prod no longer has/);
    setGh({ prs: [], calls: [] });
    expect(retrofit().envelope.warnings).toEqual([]);
  });

  it('G10: --include-deletions removes components on the branch of the pull request only, and a run without it keeps them and says so', () => {
    for (const name of ['Alpha', 'Beta', 'Gamma', 'Old']) {
      for (const [file, text] of Object.entries(classFiles(name))) project.write(`${SOURCE}/${file}`, text);
    }
    project.git('add', '-A');
    project.git('commit', '-q', '-m', 'classes');
    project.git('push', '-q', 'origin', 'main');
    const ran = path.join(project.root, 'hook-ran');
    fs.writeFileSync(path.join(project.dir, '.git', 'hooks', 'post-index-change'), `#!/bin/sh\necho "$GIT_INDEX_FILE" >> "${ran}"\n`, { mode: 0o755 });

    const { code, result, err } = retrofit(['--include-deletions']);
    expect(code).toBe(0);
    expect(result.notInSource).toEqual([{ type: 'ApexClass', name: 'Old', removed: true }]);
    expect(result.pullRequest.action).toBe('created');
    expect(err).toContain('ApexClass Old (removed in the pull request)');
    expect(remoteFiles()).not.toContain(`${SOURCE}/classes/Old.cls`);
    expect(remoteFiles()).toContain(`${SOURCE}/classes/Alpha.cls`);
    expect(fs.existsSync(path.join(project.dir, SOURCE, 'classes', 'Old.cls'))).toBe(true);
    expect(project.git('status', '--porcelain')).toBe('');
    expect(fs.existsSync(ran) ? fs.readFileSync(ran, 'utf8') : '').not.toContain('.sfdt-index');

    const tip = remoteTip();
    const plain = retrofit();
    expect(plain.result.notInSource).toEqual([{ type: 'ApexClass', name: 'Old', removed: false }]);
    expect(plain.envelope.warnings.join()).toMatch(/holds changes that this run did not find[^]*still right if a run with --include-deletions made it/);
    expect(remoteTip()).toBe(tip);
  });

  it('G10: keeps the rules of a .forceignore above the repository, and lets none from above the temporary folder in', () => {
    const above = path.join(project.root, '.forceignore');
    const seen = path.join(project.root, 'seen');
    const look = 'd=$PWD; while [ "$d" != / ]; do [ -f "$d/.forceignore" ] && { echo "${PWD#"$d"}"; cat "$d/.forceignore"; break; }; d=$(dirname "$d"); done';
    change((state) => { state.duringRetrieve = `{ ${look}; } > "${seen}"`; });
    fs.writeFileSync(above, 'project/force-app/**/Beta.*\n');
    expect(retrofit().code).toBe(0);
    expect(fs.readFileSync(seen, 'utf8')).toBe('/project\nproject/force-app/**/Beta.*\n');
    fs.rmSync(above);
    const temp = path.join(project.root, 'elsewhere', 'temp');
    fs.mkdirSync(temp, { recursive: true });
    fs.writeFileSync(path.join(project.root, 'elsewhere', '.forceignore'), '**\n');
    change(() => {});
    expect(retrofit([], { TMPDIR: temp }).code).toBe(0);
    expect(fs.readFileSync(seen, 'utf8')).toContain('!**');
  });

  it('G10: leaves nothing behind when the run is interrupted', async () => {
    const temp = path.join(project.root, 'temp');
    fs.mkdirSync(temp);
    change((state) => { state.duringRetrieve = `kill -INT $(ps -o ppid= -p $PPID)`; state.keepsWriting = true; });
    expect(start([], { TMPDIR: temp }).code).not.toBe(0);
    await new Promise((done) => setTimeout(done, 1500));
    expect(fs.readdirSync(temp).filter((name) => name.startsWith('sfdt-retrofit-'))).toEqual([]);
    expect(project.git('worktree', 'list').split('\n')).toHaveLength(1);
    expect(project.git('status', '--porcelain')).toBe('');
    change((state) => { delete state.duringRetrieve; delete state.keepsWriting; });
    expect(retrofit().result.pullRequest.action).toBe('created');
  });

  it.each([['.sf', 0], ['force-app', 1]])('G10: writes nothing through a committed link %s', (link, exitCode) => {
    const outside = path.join(project.root, 'outside');
    fs.mkdirSync(outside);
    fs.rmSync(path.join(project.dir, link), { recursive: true, force: true });
    fs.symlinkSync(outside, path.join(project.dir, link));
    project.git('add', '-A');
    project.git('commit', '-q', '-m', 'link');
    project.git('push', '-q', 'origin', 'main');
    expect(retrofit().code).toBe(exitCode);
    expect(fs.readdirSync(outside)).toEqual([]);
    expect(project.git('status', '--porcelain')).toBe('');
  });

  it('G10: a second run updates the open pull request instead of opening another', () => {
    retrofit();
    change(({ types }) => { types.ApexClass.Delta = classFiles('Delta'); });
    const { result } = retrofit();
    expect(result.pullRequest).toMatchObject({ action: 'updated', url: 'https://github.com/acme/app/pull/1' });
    expect(gh().prs).toHaveLength(1);
    expect(remoteFiles()).toContain(`${SOURCE}/classes/Delta.cls`);
    expect(project.remoteGit('rev-list', '--count', `main..${BRANCH}`)).toBe('1');
    const tip = remoteTip();
    expect(retrofit().result.pullRequest.action).toBe('unchanged');
    expect(remoteTip()).toBe(tip);
  });

  it.each([
    ['a commit on top', () => { fs.writeFileSync(path.join(project.root, 'other', 'fix.txt'), 'x'); return ['commit', '-q', '-m', 'fix']; }],
    ['a changed sfdt commit', () => { fs.writeFileSync(path.join(project.root, 'other', 'fix.txt'), 'x'); return ['commit', '-q', '--amend', '--no-edit']; }],
  ])('G10: the branch is not overwritten when it holds %s', (_name, edit) => {
    retrofit();
    project.gitIn(project.root)('clone', '-q', '-b', BRANCH, project.remote, 'other');
    const other = project.gitIn(path.join(project.root, 'other'));
    const commit = edit();
    other('add', '-A');
    other(...commit);
    other('push', '-q', '--force', 'origin', BRANCH);
    const tip = remoteTip();
    change(({ types }) => { types.ApexClass.Delta = classFiles('Delta'); });
    const { code, message } = retrofit();
    expect(code).toBe(1);
    expect(message).toMatch(/sfdt-retrofit\/prod.*did not make/);
    expect(remoteTip()).toBe(tip);
    expect(project.git('status', '--porcelain')).toBe('');
  });

  it('G10: works again after the pull request was merged', () => {
    retrofit();
    project.git('fetch', '-q', 'origin', BRANCH);
    project.git('merge', '-q', '--ff-only', 'FETCH_HEAD');
    project.git('push', '-q', 'origin', 'main');
    setGh({ prs: gh().prs.map((pr) => ({ ...pr, state: 'MERGED' })), calls: [] });
    const same = retrofit();
    expect(same.code).toBe(0);
    expect(same.result).toMatchObject({ committed: false });
    expect(same.result.pullRequest).toBeUndefined();
    change(({ types }) => { types.ApexClass.Alpha = classFiles('Alpha', ' Integer more; '); });
    expect(retrofit().result.pullRequest).toMatchObject({ action: 'created', url: 'https://github.com/acme/app/pull/2' });
    expect(project.git('status', '--porcelain')).toBe('');
  });

  it.each([['--target', 'uat'], ['--execute'], ['--no-commit']])('G10: cannot be combined with %s', (...args) => {
    const { code, message } = retrofit(args.filter((arg) => typeof arg === 'string'));
    expect(code).toBe(1);
    expect(message).toMatch(new RegExp(`--pull-request cannot be combined with ${args[0]}`));
    expect(project.sfCalls()).toEqual([]);
  });

  const refusals = {
    'without a signed-in gh': [() => setGh({ prs: [], calls: [], signedOut: true }), /gh auth login/],
    'with a detached HEAD': [() => project.git('checkout', '-q', '--detach'), /not on a branch/],
    'when the current branch has commits that were not pushed': [() => project.git('commit', '-q', '--allow-empty', '-m', 'mine'), /not on origin/],
    'when the remote is not on GitHub': [() => project.git('remote', 'set-url', 'origin', project.remote), /not a GitHub address/],
    'when the open pull request goes to another branch': [
      () => setGh({ prs: [{ number: 7, url: 'u', state: 'OPEN', headRefName: BRANCH, baseRefName: 'release', isCrossRepository: false }], calls: [] }),
      /into "release"/,
    ],
    'on the retrofit branch itself': [() => { project.git('checkout', '-q', '-b', BRANCH); project.git('push', '-q', 'origin', BRANCH); }, /checked out/],
  };
  it.each(Object.keys(refusals))('G10: stops before it reads the org %s', (name) => {
    const [arrange, reason] = refusals[name];
    arrange();
    const { code, message } = retrofit();
    expect(code).toBe(1);
    expect(message).toMatch(reason);
    expect(project.sfCalls()).toEqual([]);
  });

  it('G10: a push that is refused fails the run and leaves the checkout clean', () => {
    fs.writeFileSync(path.join(project.remote, 'hooks', 'pre-receive'), '#!/bin/sh\necho protected >&2\nexit 1\n', { mode: 0o755 });
    const { code, message } = retrofit();
    expect(code).toBe(1);
    expect(message).toMatch(/could not be pushed.*protected/);
    expect(gh().prs).toEqual([]);
    expect(project.git('status', '--porcelain')).toBe('');
  });

  it('G10: when only the pull request fails, the error says that the branch is pushed, and the next run opens it', () => {
    setGh({ prs: [], calls: [], createFails: 'GitHub Actions is not permitted to create or approve pull requests' });
    const { code, message } = retrofit();
    expect(code).toBe(1);
    expect(message).toMatch(/is pushed.*not permitted to create/);
    setGh({ prs: [], calls: [] });
    expect(retrofit().result.pullRequest.action).toBe('created');
  });

  it('G10: a changed file gets its committed content back', () => {
    project.write(`${SOURCE}/classes/Alpha.cls`, 'public class Alpha { Integer mine; }\n');
    project.git('add', '-A');
    project.git('commit', '-q', '-m', 'alpha');
    project.git('push', '-q', 'origin', 'main');
    expect(start().code).toBe(0);
    expect(project.git('status', '--porcelain')).toBe('');
    expect(fs.readFileSync(path.join(project.dir, SOURCE, 'classes/Alpha.cls'), 'utf8')).toContain('Integer mine');
    expect(project.remoteGit('show', `${BRANCH}:${SOURCE}/classes/Alpha.cls`)).toBe('public class Alpha {}');
  });
});
