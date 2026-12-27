/**
 * `sfdt release` without a terminal, end to end: the real CLI and the real
 * release engine (src/lib/release-manifest.js) in a temporary git repository. `git push` could
 * only reach the bare repository made here. No org is involved.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { spawnSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';

const CLI = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../bin/sfdt.js');
describe('sfdt release without a terminal', () => {
  let dir;
  let repo;
  let env;

  const git = (...args) => {
    const r = spawnSync('git', args, { cwd: repo, env, encoding: 'utf8' });
    if (r.status !== 0) throw new Error(`git ${args[0]} failed: ${r.stderr}`);
    return r.stdout.trim();
  };
  const release = (...args) => {
    const r = spawnSync(process.execPath, [CLI, 'release', ...args], {
      cwd: repo, env, encoding: 'utf8', timeout: 60_000, input: '',
    });
    return { code: r.status, out: r.stdout, err: r.stderr };
  };
  const write = (rel, text) => {
    fs.mkdirSync(path.dirname(path.join(repo, rel)), { recursive: true });
    fs.writeFileSync(path.join(repo, rel), text);
  };

  beforeEach(() => {
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sfdt-release-')));
    repo = path.join(dir, 'repo');
    fs.mkdirSync(repo);
    env = {
      ...process.env,
      HOME: dir,
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_AUTHOR_NAME: 'Example', GIT_AUTHOR_EMAIL: 'user@example.invalid',
      GIT_COMMITTER_NAME: 'Example', GIT_COMMITTER_EMAIL: 'user@example.invalid',
    };
    delete env.SFDX_AUTH_URL;
    delete env.SFDT_NON_INTERACTIVE;
    write('sfdx-project.json', '{"packageDirectories":[{"path":"force-app","default":true}],"sourceApiVersion":"66.0"}');
    write('.sfdt/config.json', JSON.stringify({ defaultOrg: 'target', features: { ai: true } }));
    write('.gitignore', 'logs/\n');
    write('CHANGELOG.md', '# Changelog\n\n## [Unreleased]\n\n### Added\n\n- A thing.\n');
    write('force-app/main/default/classes/One.cls', 'public class One {}\n');
    git('init', '-q', '-b', 'main');
    git('add', '-A');
    git('commit', '-q', '-m', 'first');
    git('tag', '-a', 'v1.0.0', '-m', 'first');
    write('force-app/main/default/classes/Two.cls', 'public class Two {}\n');
    git('add', '-A');
    git('commit', '-q', '-m', 'second');
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  const nothingHappened = () => {
    expect(git('log', '--oneline').split('\n')).toHaveLength(2);
    expect(git('tag', '--list')).toBe('v1.0.0');
  };

  it('U052: without flags it stops, names the flags and writes nothing', () => {
    const r = release('1.1.0');
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/--yes/);
    expect(r.err).toMatch(/--no-commit/);
    expect(r.err).toMatch(/--no-tag/);
    nothingHappened();
    expect(git('status', '--porcelain')).toBe('');
  }, 60_000);

  it('U052: --json alone is not a yes: an error envelope, and nothing written', () => {
    const r = release('1.1.0', '--json');
    expect(r.code).toBe(1);
    expect(JSON.parse(r.out)).toMatchObject({ status: 1, message: expect.stringContaining('--yes') });
    nothingHappened();
    expect(git('status', '--porcelain')).toBe('');
  }, 60_000);

  it('U052: --yes --json commits and tags, does not push or deploy, and says so in the envelope', () => {
    const r = release('1.1.0', '--yes', '--json');
    expect(r.err).not.toMatch(/Release failed/);
    expect(r.code).toBe(0);
    const env1 = JSON.parse(r.out);
    expect(env1).toMatchObject({
      status: 0,
      result: { version: '1.1.0', package: 'all', committed: true, tag: 'v1.1.0', pushed: false, deployed: false },
    });
    expect(env1.result.files).toContain('manifest/release/rl-1.1.0-package.xml');
    expect(env1.result.files).toContain('CHANGELOG.md');
    expect(env1.result.commit).toBe(git('rev-parse', 'HEAD'));
    expect(git('rev-list', '-n', '1', 'v1.1.0')).toBe(git('rev-parse', 'HEAD'));
    expect(git('show', '--name-only', '--format=%s', 'HEAD')).toMatch(/^release: Generate manifests for 1\.1\.0/);
    expect(fs.readFileSync(path.join(repo, 'manifest/release/rl-1.1.0-package.xml'), 'utf8')).toMatch(/<members>Two<\/members>/);
  }, 60_000);

  it('U011: a removed component that is not deleted is named with its reason, in JSON and in text', () => {
    write('.forceignore', 'force-app/parked/**\n');
    fs.mkdirSync(path.join(repo, 'force-app/parked/classes'), { recursive: true });
    git('mv', 'force-app/main/default/classes/One.cls', 'force-app/parked/classes/One.cls');
    git('add', '-A');
    git('commit', '-q', '-m', 'park a class');
    const reason = 'still in the source at force-app/parked/classes/One.cls, which is not deployed (.forceignore or __tests__)';

    const json = release('1.1.0', '--no-commit', '--json');

    expect(json.code, json.err).toBe(0);
    expect(JSON.parse(json.out).result.notDeleted).toEqual([
      { type: 'ApexClass', member: 'One', code: 'in-source-not-deployed', reason, path: 'force-app/parked/classes/One.cls' },
    ]);
    expect(fs.existsSync(path.join(repo, 'manifest/release/rl-1.1.0-destructiveChanges.xml'))).toBe(false);

    git('reset', '-q', '--hard');
    git('clean', '-fdq');
    const text = release('1.1.0', '--no-commit');

    expect(text.code, text.err).toBe(0);
    const lines = `${text.out}\n${text.err}`;
    expect(lines).toContain('1 removed component(s) not listed as deleted, because the source may still hold them:');
    expect(lines).toContain(`- ApexClass:One: ${reason}`);
  }, 60_000);

  it.each([
    ['without a version the next one', [], '1.0.1'],
    ['the given version', ['1.1.0'], '1.1.0'],
  ])('U052: %s names the files, the commit and the tag, in text and in JSON', (_label, args, version) => {
    const names = [`manifest/release/rl-${version}-README.md`, `manifest/release/rl-${version}-package.xml`, 'CHANGELOG.md'];
    const files = release(...args, '--no-commit', '--json');
    expect(files.code, files.err).toBe(0);
    expect(JSON.parse(files.out).result).toMatchObject({ version, files: names });
    git('checkout', '-q', '--', '.');
    git('clean', '-fdq');

    const r = release(...args, '--yes');
    expect(r.code, r.err).toBe(0);
    expect(git('log', '-1', '--format=%s')).toBe(`release: Generate manifests for ${version}`);
    expect(git('show', '--name-only', '--format=', 'HEAD').split('\n').sort()).toEqual([...names].sort());
    expect(git('tag', '--list').split('\n')).toEqual(['v1.0.0', `v${version}`]);
    expect(git('status', '--porcelain')).toBe('');
  }, 90_000);

  it('U052: --yes --no-tag commits only; --no-commit writes the files only', () => {
    const files = release('1.1.0', '--no-commit', '--json');
    expect(files.code).toBe(0);
    expect(JSON.parse(files.out).result).toMatchObject({ committed: false, commit: null, tag: null });
    nothingHappened();
    expect(git('diff', '--cached', '--name-only')).toBe('');
    git('checkout', '-q', '--', '.');
    git('clean', '-fdq');

    const commit = release('1.1.0', '--yes', '--no-tag', '--json');
    expect(commit.code).toBe(0);
    expect(JSON.parse(commit.out).result).toMatchObject({ committed: true, tag: null });
    expect(git('tag', '--list')).toBe('v1.0.0');
    expect(git('log', '--oneline').split('\n')).toHaveLength(3);
  }, 90_000);

  it('U052: --yes stops on uncommitted changes, so a commit never picks up unrelated work', () => {
    write('force-app/main/default/classes/One.cls', 'public class One { }\n');
    git('add', '-A');
    const r = release('1.1.0', '--yes');
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/uncommitted changes/i);
    nothingHappened();
  }, 60_000);

  it('U052: --yes does not take a touched file with the same contents for a change', () => {
    const later = new Date(Date.now() + 60_000);
    for (const file of git('ls-files').split('\n')) fs.utimesSync(path.join(repo, file), later, later);
    const r = release('1.1.0', '--yes', '--no-tag', '--json');
    expect(r.code, r.out + r.err).toBe(0);
    expect(JSON.parse(r.out).result.committed).toBe(true);
  }, 60_000);

  it('U052: a refused git commit is a failure, not a release', () => {
    write('.git/hooks/pre-commit', '#!/bin/sh\necho "hook says no" >&2\nexit 1\n');
    fs.chmodSync(path.join(repo, '.git/hooks/pre-commit'), 0o755);
    const r = release('1.1.0', '--yes', '--json');
    expect(r.code).toBe(1);
    const body = JSON.parse(r.out);
    expect(body.status).toBe(1);
    expect(body.message).toMatch(/git commit failed/);
    expect(body.message).toMatch(/hook says no/);
    expect(body.data).toMatchObject({ version: '1.1.0', committed: false, tag: null });
    nothingHappened();
  }, 60_000);

  it('U052: files that map to no metadata type stop the run instead of being left out', () => {
    write('force-app/main/default/unknownThings/x.zzz', 'x\n');
    git('add', '-A');
    git('commit', '-q', '-m', 'third');
    const r = release('1.1.0', '--yes', '--json');
    expect(r.code).toBe(1);
    expect(JSON.parse(r.out).message).toMatch(/map to no metadata type[\s\S]*unknownThings\/x\.zzz/);
    expect(git('tag', '--list')).toBe('v1.0.0');
  }, 60_000);

  it('U052: nothing changed since the last tag is an error, not an empty release', () => {
    git('tag', '-a', 'v1.0.1', '-m', 'x');
    const r = release('1.1.0', '--yes', '--json');
    expect(r.code).toBe(1);
    expect(JSON.parse(r.out).message).toMatch(/No changes detected since v1\.0\.1/);
    expect(fs.existsSync(path.join(repo, 'manifest'))).toBe(false);
  }, 60_000);

  it('U052: a first release (no tag yet) takes every file of the source path', () => {
    git('tag', '-d', 'v1.0.0');
    const r = release('1.1.0', '--no-commit', '--json');
    expect(r.code).toBe(0);
    const xml = fs.readFileSync(path.join(repo, 'manifest/release/rl-1.1.0-package.xml'), 'utf8');
    expect(xml).toMatch(/<members>One<\/members>/);
    expect(xml).toMatch(/<members>Two<\/members>/);
  }, 60_000);
});
