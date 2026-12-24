/**
 * U042: the retrofit commit is deployed through the smart-deploy delta. This
 * test runs `sfdt retrofit` against a real temporary git repository; the
 * retrieve is replaced by a function that writes the files a retrieve of the
 * default retrofit types leaves behind, and the deploy by one that runs the
 * real delta preparation, so the manifest that would be deployed is the one
 * under test.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { Command } from 'commander';
import fs from 'fs-extra';

vi.mock('../../src/lib/config.js', () => ({ loadConfig: vi.fn() }));
vi.mock('../../src/lib/org-inventory.js', () => ({ fetchOrgInventory: vi.fn() }));
vi.mock('../../src/lib/parallel-retrieve.js', () => ({ parallelRetrieve: vi.fn() }));
vi.mock('../../src/commands/deploy.js', () => ({ runSmartDeploy: vi.fn() }));
vi.mock('../../src/lib/org-release.js', () => ({
  compareOrgReleases: vi.fn().mockResolvedValue(null),
  releaseMismatchWarning: vi.fn().mockReturnValue(null),
}));
vi.mock('ora', () => ({ default: () => ({ start: () => ({ succeed: vi.fn(), fail: vi.fn(), text: '' }) }) }));
vi.mock('../../src/lib/output.js', async (importOriginal) => ({
  ...(await importOriginal()),
  print: { info: vi.fn(), success: vi.fn(), warning: vi.fn(), error: vi.fn(), header: vi.fn(), step: vi.fn() },
}));

import { loadConfig } from '../../src/lib/config.js';
import { fetchOrgInventory } from '../../src/lib/org-inventory.js';
import { parallelRetrieve } from '../../src/lib/parallel-retrieve.js';
import { runSmartDeploy } from '../../src/commands/deploy.js';
import { prepareSmartDeploy } from '../../src/lib/smart-deploy.js';
import { registerRetrofitCommand } from '../../src/commands/retrofit.js';
import { createGitRepo, gitEnv, customLabelsXml } from '../helpers/git-repo.js';

const SRC = 'force-app/main/default';
const meta = (root, body = '') =>
  `<?xml version="1.0" encoding="UTF-8"?>\n<${root} xmlns="http://soap.sforce.com/2006/04/metadata">${body}</${root}>\n`;

function run(args) {
  const program = new Command();
  program.exitOverride();
  registerRetrofitCommand(program);
  return program.parseAsync(['node', 'sfdt', 'retrofit', ...args]);
}

let repo;
let savedEnv;
let deployed;
let stdout;

beforeEach(async () => {
  vi.clearAllMocks();
  process.exitCode = undefined;
  deployed = null;

  // The command commits with the process environment: give it the test identity.
  savedEnv = { ...process.env };
  Object.assign(process.env, gitEnv());

  repo = await createGitRepo('sfdt-retrofit-');
  await repo.write(`${SRC}/objects/Invoice__c/Invoice__c.object-meta.xml`, meta('CustomObject', '<label>Invoice</label>'));
  await repo.write(`${SRC}/labels/CustomLabels.labels-meta.xml`, customLabelsXml({ Greeting: 'Hello', Farewell: 'Bye' }));
  repo.commit('base');

  const config = { _projectRoot: repo.root, defaultOrg: 'dev', defaultSourcePath: SRC, sourceApiVersion: '68.0' };
  loadConfig.mockResolvedValue(config);
  fetchOrgInventory.mockResolvedValue(new Map([['CompactLayout', new Set(['Invoice__c.Summary'])]]));

  // What a retrieve of the default types writes: a compact layout, a list
  // view, a new field, and the one labels file with a changed and a new label.
  parallelRetrieve.mockImplementation(async () => {
    await repo.write(`${SRC}/objects/Invoice__c/compactLayouts/Summary.compactLayout-meta.xml`, meta('CompactLayout', '<fullName>Summary</fullName><label>Summary</label>'));
    await repo.write(`${SRC}/objects/Invoice__c/listViews/Open.listView-meta.xml`, meta('ListView', '<fullName>Open</fullName><label>Open</label>'));
    await repo.write(`${SRC}/objects/Invoice__c/fields/Total__c.field-meta.xml`, meta('CustomField', '<fullName>Total__c</fullName><label>Total</label><type>Number</type>'));
    await repo.write(`${SRC}/labels/CustomLabels.labels-meta.xml`, customLabelsXml({ Greeting: 'Hello there', Farewell: 'Bye', Thanks: 'Thank you' }));
    return { retrieved: 4, total: 4, errors: [] };
  });

  // The real delta preparation, without the org call that follows it.
  runSmartDeploy.mockImplementation(async (cfg, options) => {
    const prep = await prepareSmartDeploy({
      base: options.deltaBase,
      head: options.deltaHead,
      projectRoot: cfg._projectRoot,
      config: cfg,
    });
    deployed = { manifest: await fs.readFile(prep.manifestPath, 'utf-8'), destructivePath: prep.destructivePath };
    await fs.remove(prep.tmpDir);
    return { ok: true, noChanges: false };
  });

  stdout = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
});

afterEach(async () => {
  stdout.mockRestore();
  for (const key of Object.keys(process.env)) if (!(key in savedEnv)) delete process.env[key];
  Object.assign(process.env, savedEnv);
  await repo.cleanup();
});

describe('retrofit deploys its whole commit', () => {
  it('U042: a retrofit commit with a compact layout, a list view and changed labels is deployed in full', async () => {
    await run(['--source', 'prod', '--target', 'uat', '--execute', '--json']);

    const envelope = JSON.parse(stdout.mock.calls.map((c) => c[0]).join('').trim());
    expect(envelope).toMatchObject({ status: 0, result: { ok: true, committed: true, deployed: true } });
    expect(process.exitCode).toBeUndefined();

    expect(runSmartDeploy).toHaveBeenCalledOnce();
    const typeBlock = (name) => {
      const block = deployed.manifest.split('</types>').find((b) => b.includes(`<name>${name}</name>`));
      return block ? [...block.matchAll(/<members>([^<]+)<\/members>/g)].map((m) => m[1]) : null;
    };
    expect(typeBlock('CompactLayout')).toEqual(['Invoice__c.Summary']);
    expect(typeBlock('ListView')).toEqual(['Invoice__c.Open']);
    expect(typeBlock('CustomField')).toEqual(['Invoice__c.Total__c']);
    // The individual labels that changed, not the whole labels file and not the untouched one.
    expect(typeBlock('CustomLabel')).toEqual(['Greeting', 'Thanks']);
    expect(typeBlock('CustomLabels')).toBeNull();
    expect(deployed.destructivePath).toBeNull();
  });

  it('U042: a label removed upstream is deleted in the target, not silently kept', async () => {
    parallelRetrieve.mockImplementation(async () => {
      await repo.write(`${SRC}/labels/CustomLabels.labels-meta.xml`, customLabelsXml({ Greeting: 'Hello' }));
      return { retrieved: 1, total: 1, errors: [] };
    });
    runSmartDeploy.mockImplementation(async (cfg, options) => {
      const prep = await prepareSmartDeploy({ base: options.deltaBase, head: options.deltaHead, projectRoot: cfg._projectRoot, config: cfg });
      deployed = {
        manifest: await fs.readFile(prep.manifestPath, 'utf-8'),
        destructive: prep.destructivePath ? await fs.readFile(prep.destructivePath, 'utf-8') : null,
      };
      await fs.remove(prep.tmpDir);
      return { ok: true, noChanges: false };
    });

    await run(['--source', 'prod', '--target', 'uat', '--json']);

    expect(process.exitCode).toBeUndefined();
    expect(deployed.destructive).toContain('<members>Farewell</members>');
    expect(deployed.destructive).toContain('<name>CustomLabel</name>');
    expect(deployed.manifest).not.toContain('<members>Greeting</members>');
  });
});
