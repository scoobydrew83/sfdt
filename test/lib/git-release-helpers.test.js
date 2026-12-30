import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { execFileSync } from 'child_process';
import path from 'path';
import fs from 'fs-extra';
import { createGitRepo, gitEnv, writeApexClass } from '../helpers/git-repo.js';
import { parseNameStatus } from '../../src/lib/metadata-mapper.js';
import {
  diffNameStatus,
  getBranchDivergencePoint,
  getCurrentBranch,
  getLatestReleaseTag,
  isGitClean,
  tagExists,
} from '../../src/lib/git-utils.js';

const CLASSES = 'force-app/main/default/classes';

describe('the git helpers of a release, on a real repository', () => {
  let repo;
  let divergence;

  beforeAll(async () => {
    repo = await createGitRepo('sfdt-git-helpers-');
    await writeApexClass(repo, 'force-app/main/default', 'Alpha');
    repo.commit('first');
    repo.git('tag', '-a', 'v0.9.0', '-m', 'Release 0.9.0');
    await writeApexClass(repo, 'force-app/main/default', 'Beta');
    divergence = repo.commit('second');
    repo.git('tag', '-a', 'v0.10.0', '-m', 'Release 0.10.0');
    execFileSync('git', ['tag', '-a', 'v0.2.7', '-m', 'Late tag'], { cwd: repo.root, env: gitEnv({ GIT_COMMITTER_DATE: '2030-01-01T00:00:00Z' }) });
    repo.git('tag', 'not-a-release');
    repo.git('checkout', '-q', '-b', 'feature/billing');
    await writeApexClass(repo, 'force-app/main/default', 'Gamma');
    await repo.remove(`${CLASSES}/Alpha.cls`);
    await repo.remove(`${CLASSES}/Alpha.cls-meta.xml`);
    repo.commit('third');
    repo.git('checkout', '-q', 'main');
    await writeApexClass(repo, 'force-app/main/default', 'Hotfix');
    repo.commit('later on main');
    repo.git('checkout', '-q', 'feature/billing');
  });

  afterAll(async () => {
    await repo?.cleanup();
  });

  it('V02: getLatestReleaseTag sorts by version, not by date or name, and ignores a tag that is no release', async () => {
    expect(await getLatestReleaseTag(repo.root)).toBe('v0.10.0');
  });

  it('V02: tagExists knows a tag by its exact name', async () => {
    const answers = {};
    for (const tag of ['v0.9.0', 'v0.10.0', 'not-a-release', 'v9.9.9']) answers[tag] = await tagExists(tag, repo.root);
    expect(answers).toEqual({ 'v0.9.0': true, 'v0.10.0': true, 'not-a-release': true, 'v9.9.9': false });
  });

  it('V02: getCurrentBranch names the branch', async () => {
    expect(await getCurrentBranch(repo.root)).toBe('feature/billing');
  });

  it('V02: getBranchDivergencePoint names the commit where the branch left main', async () => {
    expect(await getBranchDivergencePoint('main', repo.root)).toBe(divergence);
  });

  it('getBranchDivergencePoint does not take a tag named like the branch for it', async () => {
    repo.git('tag', 'main', 'HEAD');
    try {
      await expect(getBranchDivergencePoint('main', repo.root)).rejects.toThrow('"main" is both a branch and a tag');
    } finally {
      repo.git('tag', '-d', 'main');
    }
  });

  it('V02: diffNameStatus lists added, deleted and renamed files, separated by NUL', async () => {
    const diff = await diffNameStatus('v0.9.0', 'HEAD', ['force-app/'], repo.root);
    expect(diff.exitCode).toBe(0);
    expect(diff.stdout).toContain('\0');
    const lines = [
      `D\t${CLASSES}/Alpha.cls`,
      `A\t${CLASSES}/Beta.cls`,
      `R100\t${CLASSES}/Alpha.cls-meta.xml\t${CLASSES}/Beta.cls-meta.xml`,
      `A\t${CLASSES}/Gamma.cls`,
      `A\t${CLASSES}/Gamma.cls-meta.xml`,
    ];
    expect(diff.stdout.split('\0').filter(Boolean)).toEqual(lines.flatMap((line) => line.split('\t')));
    expect(parseNameStatus(diff.stdout)).toEqual(parseNameStatus(lines.join('\n')));
  });

  it('V02: isGitClean is true for a clean tree and false for an edited one', async () => {
    expect(await isGitClean(repo.root)).toBe(true);
    await fs.appendFile(path.join(repo.root, CLASSES, 'Beta.cls'), '// edit\n');
    try {
      expect(await isGitClean(repo.root)).toBe(false);
    } finally {
      repo.git('checkout', '--', `${CLASSES}/Beta.cls`);
    }
  });
});
