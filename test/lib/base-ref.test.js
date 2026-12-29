import { afterEach, beforeEach, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { branchRef, resolveBaseRef } from '../../src/lib/git-utils.js';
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
  git('switch', '-q', '-c', 'feature');
  commit('B.cls');
});

afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

it.each(['origin/main', 'main'])('a tag with the name of the base branch does not replace it: %s', async (base) => {
  git('tag', base, 'HEAD');
  expect(await resolveBaseRef(base, 'HEAD', root)).toBe(first);
  const config = { _projectRoot: root, packageDirectories: [{ path: 'force-app' }] };
  expect(await changedSourceFiles(config, base)).toEqual(['force-app/B.cls']);
});

it('names a tag, a commit id and a relative base as before', async () => {
  git('tag', 'v1', first);
  expect(await branchRef('v1', root)).toBe('v1');
  expect(await branchRef('HEAD~1', root)).toBe('HEAD~1');
  expect(await branchRef(first, root)).toBe(first);
  expect(await branchRef('refs/tags/v1', root)).toBe('refs/tags/v1');
  expect(await branchRef('origin/main~0', root)).toBe('refs/remotes/origin/main~0');
  expect(await resolveBaseRef('v1', 'HEAD', root)).toBe(first);
});
