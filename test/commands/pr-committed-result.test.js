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

it('does not post a result that comes from git under a name the disk takes for the same', async ({ skip }) => {
  await fs.outputJson(path.join(root, 'log\u017f', 'quality-gate-latest.json'), RECORDS.quality[1]);
  if (!(await fs.pathExists(path.join(root, 'logs')))) skip('this disk keeps the two names apart');
  commit(root);
  await post('quality');
  expect(postHostComment).not.toHaveBeenCalled();
  expect(printed).toContain('comes from git');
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
