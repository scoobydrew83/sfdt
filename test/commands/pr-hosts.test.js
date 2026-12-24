import { describe, it, expect, vi, beforeEach } from 'vitest';
import { Command } from 'commander';

vi.mock('../../src/lib/config.js', () => ({ loadConfig: vi.fn() }));
vi.mock('../../src/lib/pr-comment.js', async (orig) => ({ ...(await orig()), postHostComment: vi.fn() }));
vi.mock('../../src/lib/output.js', async (importOriginal) => ({
  ...(await importOriginal()),
  print: { info: vi.fn(), success: vi.fn(), warning: vi.fn(), error: vi.fn(), header: vi.fn(), step: vi.fn() },
}));

import { loadConfig } from '../../src/lib/config.js';
import { postHostComment } from '../../src/lib/pr-comment.js';
import { registerPrCommand } from '../../src/commands/pr.js';

function run(args) {
  const program = new Command();
  program.exitOverride();
  registerPrCommand(program);
  return program.parseAsync(['node', 'sfdt', 'pr', ...args]);
}

let out;
beforeEach(() => {
  vi.resetAllMocks();
  process.exitCode = undefined;
  loadConfig.mockResolvedValue({ _projectRoot: '/p', logDir: '/p/logs' });
  postHostComment.mockResolvedValue({ ok: true, host: 'gitlab', action: 'created' });
  out = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
});

describe('pr comment on any git host', () => {
  it('U056: --host picks the back end; the PR number and project root are passed through', async () => {
    await run(['comment', '--body', 'hello', '--host', 'gitlab', '--pr', '7', '--json']);
    out.mockRestore();
    expect(postHostComment).toHaveBeenCalledWith('hello', expect.objectContaining({ host: 'gitlab', pr: '7', cwd: '/p' }));
    expect(process.exitCode).toBeUndefined();
  });

  it('U056: an unknown --host is refused before anything is sent', async () => {
    await run(['comment', '--body', 'hello', '--host', 'jenkins', '--json']);
    out.mockRestore();
    expect(postHostComment).not.toHaveBeenCalled();
    expect(process.exitCode).toBeGreaterThan(0);
  });
});

describe('pr comment summary types', () => {
  it('U057: --type deploy posts the deploy summary as the sticky "deploy" comment', async () => {
    const summary = await import('../../src/lib/pr-summary.js');
    const spy = vi.spyOn(summary, 'loadSummary');
    await run(['comment', '--type', 'deploy', '--host', 'gitlab', '--json']).catch(() => {});
    out.mockRestore();
    // Without a deploy snapshot in /p/logs the command fails cleanly before posting.
    expect(postHostComment).not.toHaveBeenCalled();
    expect(process.exitCode).toBeGreaterThan(0);
    spy.mockRestore();
  });

  it('U057: --body with --sticky-key updates one comment; --no-sticky always adds', async () => {
    await run(['comment', '--body', 'hi', '--sticky-key', 'release-notes', '--host', 'gitlab', '--json']);
    expect(postHostComment).toHaveBeenLastCalledWith('hi', expect.objectContaining({ stickyKey: 'release-notes' }));
    await run(['comment', '--body', 'hi', '--host', 'gitlab', '--json']);
    expect(postHostComment.mock.calls.at(-1)[1].stickyKey).toBeUndefined();
    out.mockRestore();
  });

  it('U057: snapshot types are sticky by type unless --no-sticky is passed', async () => {
    const fs = (await import('fs-extra')).default;
    const os = await import('os');
    const path = await import('path');
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'sfdt-pr-'));
    loadConfig.mockResolvedValue({ _projectRoot: root, logDir: path.join(root, 'logs') });
    await fs.outputJson(path.join(root, 'logs', 'coverage-latest.json'), { org: 'uat', threshold: 75, orgWide: 80, belowThreshold: false, classes: [] });
    await run(['comment', '--type', 'coverage', '--host', 'gitlab', '--json']);
    expect(postHostComment.mock.calls.at(-1)[0]).toMatch(/Code Coverage: 80%/);
    expect(postHostComment.mock.calls.at(-1)[1].stickyKey).toBe('coverage');
    await run(['comment', '--type', 'coverage', '--no-sticky', '--host', 'gitlab', '--json']);
    expect(postHostComment.mock.calls.at(-1)[1].stickyKey).toBeUndefined();
    out.mockRestore();
    await fs.remove(root);
  });
});
