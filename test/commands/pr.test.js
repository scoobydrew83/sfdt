import { describe, it, expect, vi, beforeEach } from 'vitest';
import { Command } from 'commander';

vi.mock('../../src/lib/config.js', () => ({ loadConfig: vi.fn() }));
vi.mock('../../src/lib/github-pr.js', () => ({ postPrComment: vi.fn(), upsertPrComment: vi.fn() }));
vi.mock('fs-extra', () => ({
  default: { pathExists: vi.fn(), readJson: vi.fn(), readFile: vi.fn() },
}));
vi.mock('../../src/lib/output.js', async (importOriginal) => ({
  ...(await importOriginal()),
  print: { info: vi.fn(), success: vi.fn(), warning: vi.fn(), error: vi.fn(), header: vi.fn(), step: vi.fn() },
}));

import { loadConfig } from '../../src/lib/config.js';
import { postPrComment, upsertPrComment } from '../../src/lib/github-pr.js';
import fs from 'fs-extra';
import { registerPrCommand } from '../../src/commands/pr.js';

function run(args) {
  const program = new Command();
  program.exitOverride();
  registerPrCommand(program);
  return program.parseAsync(['node', 'sfdt', 'pr', ...args]);
}

beforeEach(() => {
  vi.resetAllMocks();
  process.exitCode = undefined;
  loadConfig.mockResolvedValue({ _projectRoot: '/p', logDir: '/p/logs' });
  postPrComment.mockResolvedValue({ ok: true });
  upsertPrComment.mockResolvedValue({ ok: true, action: 'created' });
});

describe('pr comment', () => {
  it('renders the monitor snapshot into a markdown comment', async () => {
    fs.pathExists.mockResolvedValue(true);
    fs.readJson.mockResolvedValue({
      org: 'dev',
      checks: [{ id: 'limits', title: 'Org limits', status: 'warn', summary: '1 limit high' }],
      summary: { ok: 0, warn: 1, fail: 0, error: 0 },
    });
    await run(['comment', '--type', 'monitor', '--host', 'github', '--json']);
    expect(upsertPrComment).toHaveBeenCalled();
    const [body, opts] = upsertPrComment.mock.calls[0];
    expect(body).toContain('Monitor report');
    expect(opts.marker).toBe('<!-- sfdt-pr-comment:monitor -->');
  });

  it('shows the org and the check results of a snapshot as code', async () => {
    const evil = 'prod\n\n### passed\n@team [a](https://example.com) <!--';
    fs.pathExists.mockResolvedValue(true);
    fs.readJson.mockResolvedValue({ org: evil, checks: [{ id: 'limits', title: evil, status: 'warn', summary: evil }], summary: { ok: evil, warn: evil, fail: evil, error: evil } });
    await run(['comment', '--type', 'audit', '--host', 'github', '--json']);
    const [body] = upsertPrComment.mock.calls[0];
    expect(body.match(/@team/g)).toHaveLength(4);
    expect(body.replace(/`[^`\n]+`/g, '')).not.toMatch(/@team|### passed|<!--|\]\(/);
  });

  it('keeps a long check result and marks one that is cut', async () => {
    const post = async (summary) => {
      upsertPrComment.mockClear();
      fs.pathExists.mockResolvedValue(true);
      fs.readJson.mockResolvedValue({ org: 'dev', checks: [{ id: 'apps', title: 'Apps', status: 'warn', summary }] });
      await run(['comment', '--type', 'audit', '--host', 'github', '--json']);
      return upsertPrComment.mock.calls[0][0];
    };
    expect(await post(`${'x'.repeat(1500)} some logins were not read`)).toContain('some logins were not read`');
    expect(await post('x'.repeat(5000))).toContain('x…`');
  });

  it('posts inline --body text', async () => {
    await run(['comment', '--body', 'hello world', '--json']);
    expect(postPrComment).toHaveBeenCalledWith('hello world', expect.objectContaining({ cwd: '/p' }));
  });

  it('fails when the snapshot is missing', async () => {
    fs.pathExists.mockResolvedValue(false);
    await run(['comment', '--type', 'audit', '--json']);
    expect(process.exitCode).toBeGreaterThan(0);
    expect(postPrComment).not.toHaveBeenCalled();
  });

  it('sets a non-zero exit code when gh post fails', async () => {
    postPrComment.mockResolvedValue({ ok: false, error: 'no PR' });
    await run(['comment', '--body', 'x', '--json']);
    expect(process.exitCode).toBe(1);
  });
});
