import { describe, it, expect, vi, beforeEach } from 'vitest';
import { Command } from 'commander';

vi.mock('../../src/lib/config.js', () => ({ loadConfig: vi.fn() }));
vi.mock('../../src/lib/org-inventory.js', () => ({ fetchOrgInventory: vi.fn() }));
vi.mock('../../src/lib/parallel-retrieve.js', () => ({ parallelRetrieve: vi.fn() }));
vi.mock('../../src/commands/deploy.js', () => ({ runSmartDeploy: vi.fn() }));
vi.mock('execa', () => ({ execa: vi.fn() }));
vi.mock('ora', () => ({ default: () => ({ start: () => ({ succeed: vi.fn(), fail: vi.fn(), text: '' }) }) }));
vi.mock('../../src/lib/output.js', () => ({
  print: { info: vi.fn(), success: vi.fn(), warning: vi.fn(), error: vi.fn(), header: vi.fn(), step: vi.fn() },
}));

import { loadConfig } from '../../src/lib/config.js';
import { fetchOrgInventory } from '../../src/lib/org-inventory.js';
import { parallelRetrieve } from '../../src/lib/parallel-retrieve.js';
import { runSmartDeploy } from '../../src/commands/deploy.js';
import { execa } from 'execa';
import { registerRetrofitCommand } from '../../src/commands/retrofit.js';
import { print } from '../../src/lib/output.js';

function run(args) {
  const program = new Command();
  program.exitOverride();
  registerRetrofitCommand(program);
  return program.parseAsync(['node', 'sfdt', 'retrofit', ...args]);
}

beforeEach(() => {
  vi.resetAllMocks();
  process.exitCode = undefined;
  loadConfig.mockResolvedValue({ _projectRoot: '/p', defaultOrg: 'dev' });
  fetchOrgInventory.mockResolvedValue(new Map([['CustomField', new Set(['Account.X__c'])]]));
  parallelRetrieve.mockResolvedValue({ retrieved: 1, total: 1, errors: [] });
});

describe('retrofit', () => {
  it('requires --target unless --no-deploy', async () => {
    await run(['--source', 'prod', '--json']);
    expect(process.exitCode).toBeGreaterThan(0);
  });

  it('U041: hands the --source alias to the batched retrieve', async () => {
    execa.mockResolvedValue({ stdout: '' });
    await run(['--source', 'prod', '--no-deploy', '--no-commit', '--json']);
    // The inventory and the retrieve must name the same org: the source, not config.defaultOrg ('dev').
    expect(fetchOrgInventory.mock.calls[0][0]).toBe('prod');
    expect(parallelRetrieve.mock.calls[0][2]).toMatchObject({ targetOrg: 'prod', cwd: '/p' });
  });

  describe('when batches of the retrieve failed', () => {
    const REASONS = [
      { batch: ['CustomField:Account.X__c'], error: 'Retried once on its own and failed again: isomorphic-git error: Invalid checksum in GitIndex buffer' },
      { batch: ['ContentWorkspacePermission:Author'], error: "Not retrievable with the Salesforce CLI: Missing metadata type definition in registry for id 'ContentWorkspacePermission'." },
    ];
    beforeEach(() => {
      parallelRetrieve.mockResolvedValue({ retrieved: 1, total: 3, errors: REASONS });
      execa.mockResolvedValue({ stdout: ' M force-app/x' });
    });

    it('U015: sfdt retrofit says why, not only how many', async () => {
      await run(['--source', 'prod', '--no-deploy', '--no-commit']);
      const warned = print.warning.mock.calls.map(([text]) => String(text));
      expect(warned[0]).toMatch(/2 batch\(es\) had errors/);
      expect(warned).toContain(`  ${REASONS[0].error}`);
      expect(warned).toContain(`  ${REASONS[1].error}`);
    });

    it('U015: sfdt retrofit --json carries the reasons', async () => {
      const writeSpy = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
      await run(['--source', 'prod', '--no-deploy', '--no-commit', '--json']);
      const out = JSON.parse(writeSpy.mock.calls.map((c) => c[0]).join(''));
      writeSpy.mockRestore();
      expect(out).toEqual({ ok: true, retrieved: 1, changed: 1, committed: false, deployed: false, retrieveErrors: REASONS.map((e) => e.error) });
      expect(print.warning).not.toHaveBeenCalled();
    });

    it('U015: a long list of reasons is shortened on screen, and whole with --json', async () => {
      const many = Array.from({ length: 14 }, (_, i) => ({ batch: [`ApexClass:C${i}`], error: `reason ${i}` }));
      parallelRetrieve.mockResolvedValue({ retrieved: 0, total: 14, errors: many });
      await run(['--source', 'prod', '--no-deploy', '--no-commit']);
      const warned = print.warning.mock.calls.map(([text]) => String(text));
      expect(warned).toContain('  reason 9');
      expect(warned).not.toContain('  reason 10');
      expect(warned.at(-1)).toMatch(/\+4 more/);
    });

    it('U015: without errors the JSON result has no such key', async () => {
      parallelRetrieve.mockResolvedValue({ retrieved: 1, total: 1, errors: [] });
      const writeSpy = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
      await run(['--source', 'prod', '--no-deploy', '--no-commit', '--json']);
      const out = JSON.parse(writeSpy.mock.calls.map((c) => c[0]).join(''));
      writeSpy.mockRestore();
      expect(out).toEqual({ ok: true, retrieved: 1, changed: 1, committed: false, deployed: false });
    });
  });

  it('retrieve-only with --no-commit does not commit or deploy', async () => {
    execa.mockResolvedValue({ stdout: ' M force-app/x' }); // git status
    await run(['--source', 'prod', '--no-deploy', '--no-commit', '--json']);
    // only git status was called; no git commit, no deploy
    expect(runSmartDeploy).not.toHaveBeenCalled();
    const calledCommit = execa.mock.calls.some((c) => c[1]?.[0] === 'commit');
    expect(calledCommit).toBe(false);
  });

  it('reports nothing to retrofit when the tree is clean', async () => {
    execa.mockResolvedValue({ stdout: '' }); // git status clean
    await run(['--source', 'prod', '--target', 'uat', '--json']);
    expect(runSmartDeploy).not.toHaveBeenCalled();
  });

  it('aborts before retrieving when the source tree is already dirty (auto-commit mode)', async () => {
    // Pre-retrieve guard sees uncommitted work in the source path → must abort
    // before touching the org, so pre-existing WIP is never bundled into the commit.
    execa.mockImplementation((bin, args) => {
      if (args[0] === 'status') return Promise.resolve({ stdout: ' M force-app/wip' });
      return Promise.resolve({ stdout: '' });
    });
    await run(['--source', 'prod', '--target', 'uat', '--json']);
    expect(process.exitCode).toBeGreaterThan(0);
    expect(parallelRetrieve).not.toHaveBeenCalled();
    expect(runSmartDeploy).not.toHaveBeenCalled();
  });

  it('commits and validate-deploys to the target by default', async () => {
    execa.mockImplementation((bin, args) => {
      // Pre-retrieve clean-tree guard is path-scoped (`status --porcelain -- <dir>`);
      // it must see a clean tree. The post-retrieve scan (no `--`) sees the change.
      if (args[0] === 'status' && args.includes('--')) return Promise.resolve({ stdout: '' });
      if (args[0] === 'status') return Promise.resolve({ stdout: ' M force-app/x' });
      return Promise.resolve({ stdout: '' }); // add, commit
    });
    await run(['--source', 'prod', '--target', 'uat', '--json']);
    expect(runSmartDeploy).toHaveBeenCalledWith(
      expect.any(Object),
      expect.objectContaining({ smart: true, org: 'uat', deltaBase: 'HEAD~1', dryRun: true }),
    );
  });

  it('does a real deploy with --execute', async () => {
    execa.mockImplementation((bin, args) => {
      if (args[0] === 'status' && args.includes('--')) return Promise.resolve({ stdout: '' });
      if (args[0] === 'status') return Promise.resolve({ stdout: ' M force-app/x' });
      return Promise.resolve({ stdout: '' });
    });
    await run(['--source', 'prod', '--target', 'uat', '--execute', '--json']);
    expect(runSmartDeploy).toHaveBeenCalledWith(
      expect.any(Object),
      expect.objectContaining({ dryRun: false }),
    );
  });
});
