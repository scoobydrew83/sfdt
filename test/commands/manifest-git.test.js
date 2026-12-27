/**
 * `sfdt manifest` and the smart-deploy preparation against a real temporary
 * git repository, on the cases where what git prints and what the tree holds
 * part ways: paths git would quote, and renames that change only the case of
 * a name. Nothing of git is stubbed here.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { Command } from 'commander';
import path from 'path';
import fs from 'fs-extra';

vi.mock('../../src/lib/config.js', () => ({ loadConfig: vi.fn() }));
vi.mock('../../src/lib/output.js', () => ({
  print: { info: vi.fn(), success: vi.fn(), warning: vi.fn(), error: vi.fn(), header: vi.fn(), step: vi.fn() },
}));

import { loadConfig } from '../../src/lib/config.js';
import { print } from '../../src/lib/output.js';
import { registerManifestCommand } from '../../src/commands/manifest.js';
import { prepareSmartDeploy } from '../../src/lib/smart-deploy.js';
import { createGitRepo, writeApexClass } from '../helpers/git-repo.js';

const SRC = 'force-app/main/default';
const AWKWARD = 'a b"c\\d\te';
const meta = (root, body = '') =>
  `<?xml version="1.0" encoding="UTF-8"?>\n<${root} xmlns="http://soap.sforce.com/2006/04/metadata">${body}</${root}>\n`;

let repo;
let config;
let base;

function manifest(...args) {
  const program = new Command();
  program.exitOverride();
  registerManifestCommand(program);
  return program.parseAsync(['node', 'sfdt', 'manifest', '--base', base, '--no-ai-cleanup', ...args]);
}

/** Why the LWC `card`, moved to the ignored pkg2, is not deleted. */
const CARD_KEPT =
  'still in the source at pkg2/main/default/lwc/card/card.js-meta.xml, which is not deployed (.forceignore or __tests__)';

const read = (rel) => fs.readFile(path.join(repo.root, rel), 'utf-8');
const exists = (rel) => fs.pathExists(path.join(repo.root, rel));

async function smartDeploy() {
  const prep = await prepareSmartDeploy({ base, head: 'HEAD', projectRoot: repo.root, config });
  try {
    return { ...prep, manifest: await fs.readFile(prep.manifestPath, 'utf-8') };
  } finally {
    await fs.remove(prep.tmpDir);
  }
}

/** Deletes the LWC `card` but for a Jest test, which was there before. */
async function leaveOnlyTests() {
  await repo.write(`${SRC}/lwc/card/__tests__/card.test.js`, '// test\n');
  base = repo.commit('add a test');
  for (const f of ['card.js', 'card.js-meta.xml', 'aperçu.html', `${AWKWARD}.css`]) await repo.remove(`${SRC}/lwc/card/${f}`);
  repo.commit('delete the bundle, keep its test');
}

/** Moves the LWC `card` to a package directory that .forceignore names. */
async function moveToIgnoredPackage() {
  await repo.write('sfdx-project.json', '{"packageDirectories":[{"path":"force-app","default":true},{"path":"pkg2"}]}\n');
  await repo.write('.forceignore', 'pkg2/**\n');
  await repo.write('pkg2/main/default/lwc/.gitkeep');
  base = repo.commit('an ignored package directory');
  repo.git('mv', `${SRC}/lwc/card`, 'pkg2/main/default/lwc/card');
  repo.commit('move the bundle');
}

beforeEach(async () => {
  vi.clearAllMocks();
  process.exitCode = undefined;
  repo = await createGitRepo('sfdt-manifest-git-');
  await repo.write('sfdx-project.json', '{"packageDirectories":[{"path":"force-app","default":true}]}\n');
  await writeApexClass(repo, SRC, 'Billing');
  await repo.write(`${SRC}/objects/Invoice__c/fields/Total__c.field-meta.xml`, meta('CustomField', '<fullName>Total__c</fullName>'));
  await repo.write(`${SRC}/lwc/card/card.js`, 'export default class Card {}\n');
  await repo.write(`${SRC}/lwc/card/card.js-meta.xml`, meta('LightningComponentBundle'));
  await repo.write(`${SRC}/lwc/card/aperçu.html`, '<template></template>\n');
  await repo.write(`${SRC}/lwc/card/${AWKWARD}.css`, '.a{}\n');
  await repo.write(`${SRC}/staticresources/charts.resource-meta.xml`, meta('StaticResource'));
  await repo.write(`${SRC}/staticresources/charts/js/chart.js`, '// chart\n');
  await repo.write(`${SRC}/staticresources/charts/js/données.js`, '// data\n');
  base = repo.commit('base');

  config = {
    _projectRoot: repo.root,
    defaultOrg: 'dev',
    defaultSourcePath: SRC,
    sourceApiVersion: '68.0',
    manifestDir: 'manifest/release',
    features: { ai: false },
  };
  loadConfig.mockResolvedValue(config);
});

afterEach(async () => {
  await repo.cleanup();
});

describe('sfdt manifest on a real repository', () => {
  it('U009: an added layout with an accented name, and one with a space, a quote, a backslash and a tab, get the names the files have', async () => {
    await repo.write(`${SRC}/layouts/Compte-Présentation du compte.layout-meta.xml`, meta('Layout'));
    await repo.write(`${SRC}/layouts/Account-${AWKWARD}.layout-meta.xml`, meta('Layout'));
    repo.commit('layouts');

    await manifest('--destructive', 'manifest/destructiveChanges.xml');

    expect(process.exitCode).toBeUndefined();
    const xml = await read('manifest/release/preview-package.xml');
    expect(xml).toContain('<members>Compte-Présentation du compte</members>');
    expect(xml).toContain(`<members>Account-${AWKWARD}</members>`);
    expect(xml).not.toContain('\\303');
    expect(await exists('manifest/destructiveChanges.xml')).toBe(false);
  });

  it('U011: deleting one awkwardly named file of an LWC bundle and of a static resource folder writes no destructiveChanges and redeploys both', async () => {
    await repo.remove(`${SRC}/lwc/card/aperçu.html`);
    await repo.remove(`${SRC}/lwc/card/${AWKWARD}.css`);
    await repo.remove(`${SRC}/staticresources/charts/js/données.js`);
    repo.commit('drop three files');

    await manifest('--destructive', 'manifest/destructiveChanges.xml');

    expect(process.exitCode).toBeUndefined();
    expect(print.info).toHaveBeenCalledWith('Detected 2 additive, 0 destructive components.');
    const xml = await read('manifest/release/preview-package.xml');
    expect(xml).toContain('<members>card</members>\n        <name>LightningComponentBundle</name>');
    expect(xml).toContain('<members>charts</members>\n        <name>StaticResource</name>');
    expect(await exists('manifest/destructiveChanges.xml')).toBe(false);
  });

  it('U011: a case-only rename of an Apex class and of a custom field writes no destructiveChanges', async () => {
    repo.git('mv', `${SRC}/classes/Billing.cls`, `${SRC}/classes/billing.cls`);
    repo.git('mv', `${SRC}/classes/Billing.cls-meta.xml`, `${SRC}/classes/billing.cls-meta.xml`);
    repo.git('mv', `${SRC}/objects/Invoice__c/fields/Total__c.field-meta.xml`, `${SRC}/objects/Invoice__c/fields/total__c.field-meta.xml`);
    repo.commit('rename by case');

    await manifest('--destructive', 'manifest/destructiveChanges.xml');

    expect(process.exitCode).toBeUndefined();
    expect(print.info).toHaveBeenCalledWith('Detected 2 additive, 0 destructive components.');
    expect(await exists('manifest/destructiveChanges.xml')).toBe(false);
  });

  it('U011: an LWC deleted but for its __tests__ goes to destructiveChanges only', async () => {
    await leaveOnlyTests();

    await manifest('--destructive', 'manifest/destructiveChanges.xml');

    expect(process.exitCode).toBeUndefined();
    expect(print.info).toHaveBeenCalledWith('Detected 0 additive, 1 destructive components.');
    expect(await read('manifest/destructiveChanges.xml')).toContain('<members>card</members>\n        <name>LightningComponentBundle</name>');
    expect(await read('manifest/release/preview-package.xml')).not.toContain('card');
  });

  it('U011: an LWC moved to a package directory .forceignore names writes no destructiveChanges', async () => {
    await moveToIgnoredPackage();

    await manifest('--destructive', 'manifest/destructiveChanges.xml');

    expect(process.exitCode).toBeUndefined();
    expect(print.warning).toHaveBeenCalledWith('No metadata changes detected between refs.');
    expect(await exists('manifest/destructiveChanges.xml')).toBe(false);
  });

  it('U011: an LWC moved to a package directory .forceignore names is reported in one line with its reason', async () => {
    await moveToIgnoredPackage();
    await repo.remove(`${SRC}/classes/Billing.cls`);
    await repo.remove(`${SRC}/classes/Billing.cls-meta.xml`);
    repo.commit('and delete a class');

    await manifest('--destructive', 'manifest/destructiveChanges.xml');

    expect(process.exitCode).toBeUndefined();
    expect(print.info).toHaveBeenCalledWith('Detected 0 additive, 1 destructive components.');
    expect(print.warning.mock.calls.map(([line]) => line)).toEqual(expect.arrayContaining([
      '1 removed component(s) not listed as deleted, because the source may still hold them:',
      `  - LightningComponentBundle:card: ${CARD_KEPT}`,
    ]));
    const destructive = await read('manifest/destructiveChanges.xml');
    expect(destructive).toContain('<members>Billing</members>');
    expect(destructive).not.toContain('card');
  });

  it('U011: with nothing else changed, the component that is not deleted is still reported', async () => {
    await moveToIgnoredPackage();

    await manifest('--destructive', 'manifest/destructiveChanges.xml');

    const warnings = print.warning.mock.calls.map(([line]) => line);
    expect(warnings).toContain('No metadata changes detected between refs.');
    expect(warnings).toContain(`  - LightningComponentBundle:card: ${CARD_KEPT}`);
  });

  it('U009: a changed Data Cloud file fails with the truth about its type, and nothing is written', async () => {
    await repo.write(`${SRC}/d360/dataspace/default/dataspaceMembers/Orders.json`, '{}\n');
    await writeApexClass(repo, SRC, 'Extra');
    repo.commit('data cloud');

    await manifest();

    expect(process.exitCode).toBe(1);
    const message = print.error.mock.calls.map(([m]) => m).join('\n');
    expect(message).toContain('a metadata type that a manifest cannot list (DataspaceMember)');
    expect(message).toContain('Orders.json (DataspaceMember)');
    expect(message).not.toContain('.forceignore');
    expect(await exists('manifest')).toBe(false);
  });
});

describe('smart deploy preparation on a real repository', () => {
  it('U011: deleting one awkwardly named file of two bundles, and renaming by case only, prepares no destructive manifest', async () => {
    await repo.remove(`${SRC}/lwc/card/aperçu.html`);
    await repo.remove(`${SRC}/lwc/card/${AWKWARD}.css`);
    await repo.remove(`${SRC}/staticresources/charts/js/données.js`);
    repo.git('mv', `${SRC}/classes/Billing.cls`, `${SRC}/classes/billing.cls`);
    repo.git('mv', `${SRC}/classes/Billing.cls-meta.xml`, `${SRC}/classes/billing.cls-meta.xml`);
    repo.commit('change');

    const prep = await smartDeploy();

    expect(prep.destructivePath).toBeNull();
    expect(prep.delCount).toBe(0);
    expect(prep.destructive).toEqual({});
    expect(prep.additive).toEqual({
      ApexClass: ['billing'],
      LightningComponentBundle: ['card'],
      StaticResource: ['charts'],
    });
  });

  it('U011: an LWC deleted but for its __tests__ is deleted, not redeployed', async () => {
    await leaveOnlyTests();

    const prep = await smartDeploy();

    expect(prep.destructive).toEqual({ LightningComponentBundle: ['card'] });
    expect(prep.additive).toEqual({});
    expect(prep.destructivePath).not.toBeNull();
    expect(prep.manifest).not.toContain('card');
  });

  it('U011: an LWC moved to a package directory .forceignore names prepares no destructive manifest', async () => {
    await moveToIgnoredPackage();

    const prep = await smartDeploy();

    expect(prep.destructive).toEqual({});
    expect(prep.delCount).toBe(0);
    expect(prep.destructivePath).toBeNull();
  });

  it('U011: an LWC moved to an ignored package directory comes back with the reason it is not deleted', async () => {
    await moveToIgnoredPackage();

    const prep = await smartDeploy();

    expect(prep.notDeleted).toEqual([
      {
        type: 'LightningComponentBundle',
        member: 'card',
        code: 'in-source-not-deployed',
        reason: CARD_KEPT,
        path: 'pkg2/main/default/lwc/card/card.js-meta.xml',
      },
    ]);
  });

  it('U011: a plain deletion comes back with nothing held', async () => {
    await repo.remove(`${SRC}/classes/Billing.cls`);
    await repo.remove(`${SRC}/classes/Billing.cls-meta.xml`);
    repo.commit('delete a class');

    const prep = await smartDeploy();

    expect(prep.destructive).toEqual({ ApexClass: ['Billing'] });
    expect(prep.notDeleted).toEqual([]);
  });

  it('U009: an accented layout name reaches the deployed manifest as the file has it', async () => {
    await repo.write(`${SRC}/layouts/Compte-Présentation du compte.layout-meta.xml`, meta('Layout'));
    repo.commit('layout');

    const prep = await smartDeploy();

    expect(prep.manifest).toContain('<members>Compte-Présentation du compte</members>');
  });

  it('U009: a changed Data Cloud file stops the deploy before a manifest exists', async () => {
    const dmo = `${SRC}/d360/dataspace/default/dataspaceMembers/Orders.json`;
    await repo.write(dmo, '{}\n');
    repo.commit('data cloud');

    const failure = await smartDeploy().catch((e) => e);

    expect(failure.code).toBe('UNMAPPED_FILES');
    expect(failure.unlistable).toEqual([{ file: dmo, type: 'DataspaceMember' }]);
  });
});
