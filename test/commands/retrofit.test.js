import { describe, it, expect, vi, beforeEach } from 'vitest';
import { Command } from 'commander';

vi.mock('../../src/lib/config.js', () => ({ loadConfig: vi.fn() }));
vi.mock('../../src/lib/org-inventory.js', () => ({ fetchOrgInventory: vi.fn() }));
vi.mock('../../src/lib/parallel-retrieve.js', async (importOriginal) => ({ ...(await importOriginal()), parallelRetrieve: vi.fn() }));
vi.mock('../../src/commands/deploy.js', () => ({ runSmartDeploy: vi.fn() }));
vi.mock('../../src/lib/retrofit-deletions.js', async (importOriginal) => ({
  ...(await importOriginal()),
  findNotInSource: vi.fn(),
  removeFromSource: vi.fn(),
}));
vi.mock('execa', () => ({ execa: vi.fn() }));
vi.mock('ora', () => ({ default: () => ({ start: () => ({ succeed: vi.fn(), fail: vi.fn(), stop: vi.fn(), text: '' }) }) }));
vi.mock('../../src/lib/output.js', async (importOriginal) => ({
  ...(await importOriginal()),
  print: { info: vi.fn(), success: vi.fn(), warning: vi.fn(), error: vi.fn(), header: vi.fn(), step: vi.fn() },
}));

import { loadConfig } from '../../src/lib/config.js';
import { fetchOrgInventory } from '../../src/lib/org-inventory.js';
import { parallelRetrieve } from '../../src/lib/parallel-retrieve.js';
import { runSmartDeploy } from '../../src/commands/deploy.js';
import { findNotInSource, removeFromSource } from '../../src/lib/retrofit-deletions.js';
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
  findNotInSource.mockResolvedValue({ notInSource: [], notJudged: [] });
  removeFromSource.mockResolvedValue([]);
});

describe('retrofit and what the source org does not have', () => {
  const GONE = { type: 'CustomField', name: 'Account.Old__c', files: ['force-app/main/default/objects/Account/fields/Old__c.field-meta.xml'] };
  const STAYS = { type: 'CustomObject', name: 'Thing__c', files: ['force-app/main/default/objects/Thing__c/Thing__c.object-meta.xml'], kept: 'its folder holds other components' };
  const UNSURE = { type: 'ValidationRule', name: 'Account.Rule' };
  const found = () => findNotInSource.mockResolvedValue({ notInSource: [GONE, STAYS], notJudged: [UNSURE] });
  const cleanTree = () => execa.mockResolvedValue({ stdout: '' });
  const said = () => [print.info, print.warning, print.success].flatMap((fn) => fn.mock.calls.flat()).join('\n');
  const jsonOf = async (args) => {
    const out = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    await run([...args, '--json']);
    const envelope = JSON.parse(out.mock.calls.map(([text]) => text).join(''));
    out.mockRestore();
    return envelope;
  };

  it('U043: reports the local components the source org does not have, says that both reasons are possible, and removes nothing', async () => {
    found();
    cleanTree();

    await run(['--source', 'prod', '--no-deploy']);

    expect(findNotInSource).toHaveBeenCalledWith(expect.objectContaining({ _projectRoot: '/p' }), {
      types: expect.arrayContaining(['CustomField', 'ValidationRule']),
      inventory: expect.any(Map),
      unlisted: null,
      dirs: ['force-app'],
    });
    expect(said()).toContain('2 local component(s) are not in prod. Each was deleted there, or was never there:');
    expect(said()).toContain('  CustomField Account.Old__c');
    expect(said()).toContain('Nothing was removed.');
    expect(said()).toContain('  ValidationRule Account.Rule');
    expect(removeFromSource).not.toHaveBeenCalled();
    expect(said()).not.toContain('source matches local source');
  });

  it('U043: --json carries the same report', async () => {
    found();
    cleanTree();

    const { result } = await jsonOf(['--source', 'prod', '--no-deploy']);

    expect(result.notInSource).toEqual([
      { type: 'CustomField', name: 'Account.Old__c', removed: false },
      { type: 'CustomObject', name: 'Thing__c', removed: false, kept: 'its folder holds other components' },
    ]);
    expect(result.notJudged).toEqual([UNSURE]);
  });

  it('U043: --include-deletions removes them before the commit, so the retrofit commit and its deploy carry the deletions', async () => {
    found();
    removeFromSource.mockResolvedValue([GONE]);
    const order = [];
    removeFromSource.mockImplementation(async () => { order.push('remove'); return [GONE]; });
    execa.mockImplementation(async (_bin, args) => {
      order.push(args[0]);
      if (args[0] === 'status' && !args.includes('--')) return { stdout: order.includes('remove') ? 'D  force-app/main/default/objects/Account/fields/Old__c.field-meta.xml' : '' };
      return { stdout: '' };
    });
    runSmartDeploy.mockResolvedValue({ ok: true });

    const { result } = await jsonOf(['--source', 'prod', '--target', 'uat', '--include-deletions']);

    expect(removeFromSource).toHaveBeenCalledWith('/p', [GONE, STAYS], {});
    expect(order.indexOf('remove')).toBeLessThan(order.indexOf('commit'));
    expect(result).toMatchObject({ committed: true, changed: 1 });
    expect(result.notInSource).toEqual([
      { type: 'CustomField', name: 'Account.Old__c', removed: true },
      { type: 'CustomObject', name: 'Thing__c', removed: false, kept: 'its folder holds other components' },
    ]);
    expect(runSmartDeploy).toHaveBeenCalledWith(expect.any(Object), expect.objectContaining({ deltaBase: 'HEAD~1', dryRun: true }), expect.any(Object));
  });

  it('U043: with --include-deletions the report names what was removed', async () => {
    found();
    removeFromSource.mockResolvedValue([GONE]);
    cleanTree();

    await run(['--source', 'prod', '--no-deploy', '--no-commit', '--include-deletions']);

    expect(said()).toContain('  CustomField Account.Old__c (removed from the local source)');
    expect(said()).toContain('  CustomObject Thing__c (stays: its folder holds other components)');
    expect(said()).not.toContain('Nothing was removed.');
  });

  it('U043: a retrieve that failed removes nothing and looks for nothing', async () => {
    found();
    parallelRetrieve.mockResolvedValue({ retrieved: 1, total: 2, errors: [{ batch: ['CustomField:Account.Y__c'], error: 'Retried once on its own and failed again: boom' }] });
    cleanTree();

    await run(['--source', 'prod', '--no-deploy', '--include-deletions']);

    expect(process.exitCode).toBeGreaterThan(0);
    expect(findNotInSource).not.toHaveBeenCalled();
    expect(removeFromSource).not.toHaveBeenCalled();
  });

  it('U043: the types and folders that could not be listed are handed on, so that nothing is said about them', async () => {
    const unlisted = { types: ['Layout'], total: 9, message: 'could not list 1 metadata type(s) from prod: Layout', failed: ['Layout'], unlistable: [], folders: [] };
    fetchOrgInventory.mockImplementation(async (_org, _config, { onUnlisted }) => {
      onUnlisted(unlisted);
      return new Map([['CustomField', new Set(['Account.X__c'])]]);
    });
    cleanTree();

    await jsonOf(['--source', 'prod', '--no-deploy']);

    expect(findNotInSource.mock.calls[0][1].unlisted).toBe(unlisted);
  });
});

describe('retrofit', () => {
  it('requires --target unless --no-deploy', async () => {
    await run(['--source', 'prod', '--json']);
    expect(process.exitCode).toBeGreaterThan(0);
  });

  it('U041: hands the --source alias to the batched retrieve', async () => {
    execa.mockResolvedValue({ stdout: '' });
    await run(['--source', 'prod', '--no-deploy', '--no-commit', '--json']);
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
      execa.mockImplementation(async (_bin, args) => ({ stdout: args.includes('--') ? '' : ' M force-app/x' }));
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
      const { data: out } = JSON.parse(writeSpy.mock.calls.map((c) => c[0]).join(''));
      writeSpy.mockRestore();
      expect(out).toMatchObject({ ok: false, retrieved: 1, changed: 1, committed: false, deployed: false, retrieveErrors: REASONS.map((e) => e.error) });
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
      const { result: out } = JSON.parse(writeSpy.mock.calls.map((c) => c[0]).join(''));
      writeSpy.mockRestore();
      expect(out).toEqual({ ok: true, retrieved: 1, changed: 1, committed: false, deployed: false });
    });
  });

  it('retrieve-only with --no-commit does not commit or deploy', async () => {
    execa.mockImplementation(async (_bin, args) => ({ stdout: args.includes('--') ? '' : ' M force-app/x' }));
    await run(['--source', 'prod', '--no-deploy', '--no-commit', '--json']);
    expect(runSmartDeploy).not.toHaveBeenCalled();
    const calledCommit = execa.mock.calls.some((c) => c[1]?.[0] === 'commit');
    expect(calledCommit).toBe(false);
  });

  it('reports nothing to retrofit when the tree is clean', async () => {
    execa.mockResolvedValue({ stdout: '' });
    await run(['--source', 'prod', '--target', 'uat', '--json']);
    expect(runSmartDeploy).not.toHaveBeenCalled();
  });

  it.each([[[]], [['--no-commit']]])('aborts before retrieving when the source tree is already dirty %j', async (mode) => {
    execa.mockImplementation((bin, args) => {
      if (args[0] === 'status') return Promise.resolve({ stdout: ' M force-app/wip' });
      return Promise.resolve({ stdout: '' });
    });
    await run(['--source', 'prod', '--target', 'uat', ...mode]);
    expect(process.exitCode).toBeGreaterThan(0);
    expect(print.error).toHaveBeenCalledWith(expect.stringMatching(/Uncommitted changes.*Commit or stash them first/));
    expect(print.error).not.toHaveBeenCalledWith(expect.stringContaining('--no-commit'));
    expect(parallelRetrieve).not.toHaveBeenCalled();
    expect(runSmartDeploy).not.toHaveBeenCalled();
  });

  it('stops before retrieving when git cannot say whether the source tree is dirty', async () => {
    execa.mockResolvedValue({ failed: true, exitCode: 128, stdout: '', stderr: 'fatal: not a git repository' });
    await run(['--source', 'prod', '--no-deploy', '--no-commit']);
    expect(process.exitCode).toBeGreaterThan(0);
    expect(print.error).toHaveBeenCalledWith(expect.stringContaining('fatal: not a git repository'));
    expect(parallelRetrieve).not.toHaveBeenCalled();
  });

  it('commits and validate-deploys to the target by default', async () => {
    execa.mockImplementation((bin, args) => {
      if (args[0] === 'status' && args.includes('--')) return Promise.resolve({ stdout: '' });
      if (args[0] === 'status') return Promise.resolve({ stdout: ' M force-app/x' });
      return Promise.resolve({ stdout: '' });
    });
    await run(['--source', 'prod', '--target', 'uat', '--json']);
    expect(runSmartDeploy).toHaveBeenCalledWith(
      expect.any(Object),
      expect.objectContaining({ smart: true, org: 'uat', deltaBase: 'HEAD~1', dryRun: true, json: true }),
      expect.any(Object),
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
      expect.any(Object),
    );
  });

  describe('--json', () => {
    let out;
    const envelope = () => {
      const text = out.mock.calls.map(([t]) => t).join('');
      out.mockRestore();
      return JSON.parse(text);
    };
    beforeEach(() => {
      out = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
      execa.mockImplementation(async (_bin, args) => ({
        stdout: args[0] === 'status' && !args.includes('--') ? ' M force-app/x' : '',
      }));
    });

    it('U159: a validated retrofit is one envelope with the old fields, and does not claim a deploy', async () => {
      runSmartDeploy.mockResolvedValue({ ok: true, noChanges: false, jobId: '0Af000000000001AAA' });
      await run(['--source', 'prod', '--target', 'uat', '--json']);
      expect(envelope()).toMatchObject({
        status: 0,
        result: { ok: true, retrieved: 1, changed: 1, committed: true, deployed: false, validateOnly: true, releaseMismatch: false, deploy: { jobId: '0Af000000000001AAA' } },
      });
    });

    it('U159: a deploy that failed is a failure with its exit code, and says that the commit was made', async () => {
      runSmartDeploy.mockImplementation(async () => {
        process.exitCode = 4;
        return { ok: false, failure: 'the org said no' };
      });
      await run(['--source', 'prod', '--target', 'uat', '--execute', '--json']);
      const body = envelope();
      expect(body).toMatchObject({ status: 4, exitCode: 4, data: { ok: false, committed: true, deployed: false, validateOnly: false } });
      expect(body.message).toMatch(/is committed, but its deploy failed: the org said no/);
      expect(process.exitCode).toBe(4);
    });

    it('U159: a retrieve that got nothing is a failure, not "nothing to retrofit"; one that got a part says so', async () => {
      parallelRetrieve.mockResolvedValue({ retrieved: 0, total: 2, errors: [{ error: 'no session' }] });
      await run(['--source', 'prod', '--target', 'uat', '--json']);
      expect(envelope()).toMatchObject({ status: expect.any(Number), message: expect.stringContaining('no session'), data: { ok: false, retrieved: 0 } });
      expect(process.exitCode).toBeGreaterThan(0);

      out = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
      process.exitCode = undefined;
      parallelRetrieve.mockResolvedValue({ retrieved: 1, total: 2, errors: [{ error: 'timed out' }] });
      await run(['--source', 'prod', '--no-deploy', '--json']);
      expect(envelope()).toMatchObject({
        status: expect.any(Number),
        message: expect.stringMatching(/Retrieved 1 of 2 .*timed out.*Nothing was committed or deployed/),
        data: { ok: false, retrieved: 1, committed: false, deployed: false },
      });
      expect(process.exitCode).toBeGreaterThan(0);

      out = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
      parallelRetrieve.mockResolvedValue({
        retrieved: 1, total: 3, unknownTypes: ['Odd'],
        errors: [{ batch: ['Odd:X'], error: 'Not retrievable' }, { batch: ['Flow:F'], error: 'timed out' }],
      });
      await run(['--source', 'prod', '--no-deploy', '--json']);
      expect(envelope().message).toMatch(/; 1 batch\(es\) failed: timed out/);

      out = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
      parallelRetrieve.mockResolvedValue({
        retrieved: 0, total: 3, unknownTypes: ['Odd'],
        errors: [{ batch: ['Odd:X'], error: 'Not retrievable' }, { batch: ['Flow:F'], error: 'timed out' }, { batch: ['Flow:G'], error: 'delete localSourceTracking' }],
      });
      await run(['--source', 'prod', '--no-deploy', '--json']);
      expect(envelope().message).toMatch(/^Nothing could be retrieved from prod: delete localSourceTracking/);

      out = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
      process.exitCode = undefined;
      parallelRetrieve.mockResolvedValue({ retrieved: 1, total: 2, errors: [{ batch: ['Odd:X'], error: 'Not retrievable' }], unknownTypes: ['Odd'] });
      await run(['--source', 'prod', '--no-deploy', '--json']);
      expect(envelope()).toMatchObject({ status: 0, warnings: [expect.stringMatching(/1 of 2 .*Not retrievable/)], result: { committed: true } });
    });
  });
});

describe('retrofit guards', () => {
  const treeChangesAfterRetrieve = async (_bin, args) => ({
    stdout: args[0] === 'status' && !args.includes('--') ? ' M force-app/x' : '',
  });

  it('stages only the metadata source directories', async () => {
    execa.mockImplementation(treeChangesAfterRetrieve);
    await run(['--source', 'prod', '--no-deploy']);
    const adds = execa.mock.calls.filter(([, args]) => args[0] === 'add').map(([, args]) => args);
    expect(adds).toEqual([['add', '--', 'force-app']]);
  });

  it('fails when no metadata type of the source org could be listed', async () => {
    fetchOrgInventory.mockImplementation(async (_org, _config, { onUnlisted }) => {
      onUnlisted({ types: ['CustomField'], total: 1, message: 'Could not list CustomField' });
      return new Map();
    });
    execa.mockResolvedValue({ stdout: '' });
    const out = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    await run(['--source', 'prod', '--no-deploy', '--json']);
    const { message } = JSON.parse(out.mock.calls.map(([t]) => t).join(''));
    out.mockRestore();
    expect(message).toContain('Could not list CustomField');
    expect(process.exitCode).toBeGreaterThan(0);
    expect(parallelRetrieve).not.toHaveBeenCalled();
  });

  it('leaves a failed deploy to the report runSmartDeploy already printed', async () => {
    execa.mockImplementation(treeChangesAfterRetrieve);
    runSmartDeploy.mockResolvedValue({ ok: false, failure: 'the org said no' });
    await run(['--source', 'prod', '--target', 'uat']);
    expect(runSmartDeploy).toHaveBeenCalled();
    expect(print.error).not.toHaveBeenCalled();
  });
});
