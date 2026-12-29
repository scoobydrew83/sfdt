import { afterEach, beforeEach, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { resolveBaseRef } from '../../src/lib/git-utils.js';
import { changedSourceFiles } from '../../src/lib/quality-gate.js';

let root;
const git = (...args) =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', '-c', 'tag.gpgsign=false', ...args], { cwd: root, encoding: 'utf8' }).trim();
const commit = (name) => {
  fs.writeFileSync(path.join(root, 'force-app', name), name);
  git('add', '-A');
  git('commit', '-q', '-m', name);
  return git('rev-parse', 'HEAD');
};
let first;

beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sfdt-base-ref-')));
  fs.mkdirSync(path.join(root, 'force-app'));
  git('init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(root, 'sfdx-project.json'), JSON.stringify({ packageDirectories: [{ path: 'force-app', default: true }] }));
  first = commit('A.cls');
  git('update-ref', 'refs/remotes/origin/main', first);
  git('symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main');
  git('switch', '-q', '-c', 'feature');
  commit('B.cls');
});

afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

const config = () => ({ _projectRoot: root, packageDirectories: [{ path: 'force-app' }] });

it.each([
  ['origin/main', ['origin/main', 'refs/remotes/origin/main', 'refs/heads/origin/main']],
  ['origin', ['origin', 'refs/remotes/origin']],
  ['main', ['refs/remotes/main', 'refs/heads/main']],
  ['refs/heads/main', ['main', 'refs/heads/main', 'refs/tags/refs/heads/main']],
  ['v1', ['refs/remotes/v1', 'refs/heads/v1', 'refs/tags/v1']],
  ['refs/tags/v1', ['refs/tags/v1', 'refs/heads/refs/tags/v1']],
  ['remotes/origin/main', ['remotes/origin/main']],
  ['heads/main', ['heads/main']],
  ['tags/v1', ['tags/v1']],
  ['HEAD~1', ['HEAD', 'refs/remotes/HEAD', 'refs/heads/HEAD']],
])('a tag with the name of the base branch does not replace it: %s', async (base, tags) => {
  git('tag', 'v1', first);
  for (const tag of tags) git('update-ref', `refs/tags/${tag}`, 'HEAD');
  expect(await resolveBaseRef(base, 'HEAD', root)).toBe(first);
  expect(await changedSourceFiles(config(), base)).toEqual(['force-app/B.cls']);
});

it('does not guess between two commits', async () => {
  git('tag', 'v1', first);
  git('branch', 'v1', 'HEAD');
  git('tag', 'main', 'HEAD');
  const short = first.slice(0, 9);
  git('tag', short, 'HEAD');
  for (const base of ['v1', 'main']) await expect(changedSourceFiles(config(), base)).rejects.toThrow('both a branch and a tag');
  await expect(changedSourceFiles(config(), short)).rejects.toThrow('both a commit id and the name of refs/tags/');
  const shortest = first.slice(0, 4);
  git('tag', shortest, 'HEAD');
  await expect(changedSourceFiles(config(), shortest)).rejects.toThrow('both a commit id and the name of refs/tags/');
  await expect(changedSourceFiles(config(), 'refs/heads/none')).rejects.toThrow('no ref named exactly');
  expect(await changedSourceFiles(config(), 'refs/tags/v1')).toEqual(['force-app/B.cls']);
});

it('reads commit ids, tags, branches and suffixes', async () => {
  git('tag', '-a', '-m', 'one', 'v1', first);
  git('branch', 'same', first);
  git('tag', 'same', first);
  git('branch', 'deadbeef', first);
  const likeATree = git('rev-parse', 'HEAD^{tree}').slice(0, 6);
  git('tag', likeATree, first);
  for (const base of ['v1', 'same', 'deadbeef', likeATree, 'HEAD~1', first, first.slice(0, 8), 'origin/main~0', 'feature~1', 'feature^']) {
    expect(await changedSourceFiles(config(), base), base).toEqual(['force-app/B.cls']);
  }
  await expect(changedSourceFiles(config(), 'nothing')).rejects.toThrow('git diff against nothing failed');
});
