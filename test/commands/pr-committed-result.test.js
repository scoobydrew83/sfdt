import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import fs from 'fs-extra';
import os from 'node:os';
import path from 'node:path';
import { Command } from 'commander';

vi.mock('../../src/lib/config.js', () => ({ loadConfig: vi.fn() }));
vi.mock('../../src/lib/pr-comment.js', async (original) => ({ ...(await original()), postHostComment: vi.fn() }));

import { loadConfig } from '../../src/lib/config.js';
import { postHostComment } from '../../src/lib/pr-comment.js';
import { savedDeployJob } from '../../src/lib/deploy-advisories.js';
import { registerPrCommand } from '../../src/commands/pr.js';

const RECORDS = {
  monitor: ['monitor-latest.json', { org: 'dev', checks: [] }],
  audit: ['audit-latest.json', { org: 'dev', checks: [] }],
  deploy: ['deploy-summary-latest.json', { ok: true, org: 'dev' }],
  coverage: ['coverage-latest.json', { org: 'dev', orgWide: 90, threshold: 75 }],
  quality: ['quality-gate-latest.json', { passed: true, codeAnalyzer: { status: 'ok' } }],
  test: ['test-results/local_1.json', { summary: { passing: 1, failing: 0 } }],
};
let top;
let root;
let printed;

const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', '-c', 'protocol.file.allow=always', ...args], { cwd, stdio: 'pipe' });
const commit = (cwd) => {
  git(cwd, 'add', '-A');
  git(cwd, 'commit', '-q', '-m', 'change');
};
const post = async (type) => {
  const program = new Command().exitOverride();
  registerPrCommand(program);
  await program.parseAsync(['node', 'sfdt', 'pr', 'comment', '--type', type]);
};

beforeEach(async () => {
  top = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'sfdt-pr-committed-')));
  root = path.join(top, 'repo', 'app');
  await fs.outputFile(path.join(root, 'README.md'), 'x');
  git(path.join(top, 'repo'), 'init', '-q');
  commit(root);
  loadConfig.mockResolvedValue({ _projectRoot: root, logDir: path.join(root, 'logs') });
  postHostComment.mockReset().mockResolvedValue({ ok: true, host: 'github', action: 'created' });
  printed = '';
  for (const stream of ['log', 'error']) vi.spyOn(console, stream).mockImplementation((text) => { printed += text; });
});

afterEach(async () => {
  vi.restoreAllMocks();
  process.exitCode = undefined;
  await fs.remove(top);
});

it.each(Object.keys(RECORDS))('does not post a result that comes from git: %s', async (type) => {
  const [file, record] = RECORDS[type];
  await fs.outputJson(path.join(root, 'logs', file), record);
  await post(type);
  expect(postHostComment).toHaveBeenCalledTimes(1);
  commit(root);
  await post(type);
  expect(postHostComment).toHaveBeenCalledTimes(1);
  expect(printed).toContain('comes from git');
});

it('does not post a result that comes from git in a folder that is a submodule or a link', async () => {
  const other = path.join(top, 'other');
  await fs.outputJson(path.join(other, 'quality-gate-latest.json'), RECORDS.quality[1]);
  git(other, 'init', '-q');
  commit(other);
  git(root, 'submodule', '--quiet', 'add', other, 'logs');
  commit(root);
  await post('quality');
  expect(postHostComment).not.toHaveBeenCalled();
  expect(printed).toContain('comes from git');

  await fs.symlink('logs', path.join(root, 'linked'));
  commit(root);
  loadConfig.mockResolvedValue({ _projectRoot: root, logDir: path.join(root, 'linked') });
  printed = '';
  await post('quality');
  expect(postHostComment).not.toHaveBeenCalled();
  expect(printed).toContain('comes from git');
});

it.each([
  ['logs', 'log\u017f'],
  ['log\u00df', 'logss'],
  ['l\u00f6gs', 'LO\u0308GS'],
])('does not post a result from %s when git has it as %s, which a Mac opens as the same folder', async (folder, inGit) => {
  loadConfig.mockResolvedValue({ _projectRoot: root, logDir: path.join(root, folder) });
  await fs.outputJson(path.join(root, folder, 'quality-gate-latest.json'), RECORDS.quality[1]);
  await post('quality');
  expect(postHostComment).toHaveBeenCalledTimes(1);
  const blob = git(root, 'hash-object', '-w', path.join(folder, 'quality-gate-latest.json')).toString().trim();
  git(root, 'update-index', '--add', '--cacheinfo', `100644,${blob},app/${inGit}/quality-gate-latest.json`);
  await post('quality');
  expect(postHostComment).toHaveBeenCalledTimes(1);
  expect(printed).toContain('comes from git');
});

it.each([['app/logs', 'aPP/logs'], ['outside', 'outside']])('does not post a result from %s when git has it as %s beside the project', async (folder, inGit) => {
  const repo = path.join(top, 'repo');
  loadConfig.mockResolvedValue({ _projectRoot: root, logDir: path.join(repo, folder) });
  await fs.outputJson(path.join(repo, folder, 'quality-gate-latest.json'), RECORDS.quality[1]);
  const blob = git(repo, 'hash-object', '-w', `${folder}/quality-gate-latest.json`).toString().trim();
  git(repo, 'update-index', '--add', '--cacheinfo', `100644,${blob},${inGit}/quality-gate-latest.json`);
  await post('quality');
  expect(postHostComment).not.toHaveBeenCalled();
  expect(printed).toContain('comes from git');
});

it('does not post a result that comes from git through a link that git does not have', async () => {
  await fs.outputJson(path.join(root, 'saved/quality-gate-latest.json'), RECORDS.quality[1]);
  commit(root);
  await fs.symlink('saved', path.join(root, 'logs'));
  await post('quality');
  expect(postHostComment).not.toHaveBeenCalled();
  expect(printed).toContain('comes from git');
});

it('posts a test result when git has only a placeholder in the folder', async () => {
  await fs.outputFile(path.join(root, 'logs/test-results/.gitkeep'), '');
  commit(root);
  await fs.outputJson(path.join(root, 'logs', RECORDS.test[0]), RECORDS.test[1]);
  await post('test');
  expect(postHostComment).toHaveBeenCalledTimes(1);
});

it('the preflight gate does not take a deploy result that comes from git', async () => {
  const config = { _projectRoot: root, logDir: path.join(root, 'logs') };
  const jobId = '0Af000000000001AAA';
  await fs.outputJson(path.join(root, 'logs/deploy-summary-latest.json'), { ok: true, org: 'dev', jobId, jobOrg: 'dev' });
  expect((await savedDeployJob(config, 'dev')).jobId).toBe(jobId);
  commit(root);
  expect((await savedDeployJob(config, 'dev')).jobId).toBeNull();
});

it('posts a result outside a git repository', async () => {
  loadConfig.mockResolvedValue({ _projectRoot: path.join(top, 'plain'), logDir: path.join(top, 'plain/logs') });
  await fs.outputJson(path.join(top, 'plain/logs/quality-gate-latest.json'), RECORDS.quality[1]);
  await post('quality');
  expect(postHostComment).toHaveBeenCalledTimes(1);
});
