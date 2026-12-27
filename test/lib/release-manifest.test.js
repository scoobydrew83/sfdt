/**
 * The release engine: what it does when there is nobody to ask, the
 * registry-resolved types, and the changelog helpers. Real git, no mocks. The
 * full text of the files it writes is in release-manifest-output.test.js.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import path from 'path';
import fs from 'fs-extra';
import { createGitRepo, writeApexClass, customLabelsXml } from '../helpers/git-repo.js';
import {
  generateReleaseManifest,
  resolveReleaseLayout,
  resolveBaseline,
  formatReleaseDate,
  extractUnreleased,
  hasUnreleasedContent,
  hasVersionEntry,
  moveUnreleasedToVersion,
} from '../../src/lib/release-manifest.js';

const SRC = 'force-app/main/default';
const meta = (root, body = '') =>
  `<?xml version="1.0" encoding="UTF-8"?>\n<${root} xmlns="http://soap.sforce.com/2006/04/metadata">${body}</${root}>\n`;

const repos = [];
afterEach(async () => {
  while (repos.length) await repos.pop().cleanup();
});

async function project({ tag = 'v1.0.0' } = {}) {
  const repo = await createGitRepo('sfdt-release-engine-');
  repos.push(repo);
  await writeApexClass(repo, SRC, 'Alpha');
  await repo.write(`${SRC}/objects/Invoice__c/Invoice__c.object-meta.xml`, meta('CustomObject', '<label>Invoice</label>'));
  repo.commit('base');
  if (tag) repo.git('tag', tag);
  return repo;
}

const config = (repo, extra = {}) => ({
  _projectRoot: repo.root,
  manifestDir: 'manifest/release',
  manifestLayout: 'flat',
  defaultSourcePath: SRC,
  sourceApiVersion: '68.0',
  packageDirectories: [{ name: 'force-app', path: 'force-app' }],
  ...extra,
});

const read = (repo, rel) => fs.readFile(path.join(repo.root, rel), 'utf-8');
const exists = (repo, rel) => fs.pathExists(path.join(repo.root, rel));

describe('generateReleaseManifest', () => {
  it('U051: names types that a suffix table would miss, a rename and the individual labels that changed', async () => {
    const repo = await project();
    await repo.write(`${SRC}/labels/CustomLabels.labels-meta.xml`, customLabelsXml({ Greeting: 'Hello' }));
    await writeApexClass(repo, SRC, 'Legacy');
    repo.commit('more base');
    repo.git('tag', 'v1.1.0');

    await repo.write(`${SRC}/objects/Invoice__c/compactLayouts/Summary.compactLayout-meta.xml`, meta('CompactLayout', '<fullName>Summary</fullName>'));
    await repo.write(`${SRC}/uiBundles/portal/portal.uibundle-meta.xml`, meta('UIBundle', '<masterLabel>Portal</masterLabel>'));
    await repo.write(`${SRC}/uiBundles/portal/index.html`, '<html></html>\n');
    await repo.write(`${SRC}/labels/CustomLabels.labels-meta.xml`, customLabelsXml({ Greeting: 'Hello', Thanks: 'Thank you' }));
    repo.git('mv', `${SRC}/classes/Legacy.cls`, `${SRC}/classes/Modern.cls`);
    repo.git('mv', `${SRC}/classes/Legacy.cls-meta.xml`, `${SRC}/classes/Modern.cls-meta.xml`);
    repo.commit('work');

    const result = await generateReleaseManifest(config(repo), { version: '1.2.0' });

    expect(result.status).toBe('generated');
    expect(result.baseline).toBe('v1.1.0');
    expect(result.additive).toEqual({
      ApexClass: ['Modern'],
      CompactLayout: ['Invoice__c.Summary'],
      CustomLabel: ['Thanks'],
      UIBundle: ['portal'],
    });
    expect(result.destructive).toEqual({ ApexClass: ['Legacy'] });
    expect(result.files).toEqual({
      packageXml: 'manifest/release/rl-1.2.0-package.xml',
      destructiveChanges: 'manifest/release/rl-1.2.0-destructiveChanges.xml',
      readme: 'manifest/release/rl-1.2.0-README.md',
    });
    const xml = await read(repo, 'manifest/release/rl-1.2.0-package.xml');
    expect(xml).toContain('<members>Invoice__c.Summary</members>\n        <name>CompactLayout</name>');
    expect(xml).toContain('<version>68.0</version>');
    expect(await read(repo, 'manifest/release/rl-1.2.0-destructiveChanges.xml')).toContain('<members>Legacy</members>');
    const readme = await read(repo, 'manifest/release/rl-1.2.0-README.md');
    expect(readme).toContain('## Components (5 total)');
    expect(readme).toContain(`**Generated:** ${formatReleaseDate(new Date())}`);
  });

  it('I153: a release of one package keeps a class its sibling outside the project still holds, and holds back every deletion when git cannot list that sibling', async () => {
    const repo = await createGitRepo('sfdt-release-outside-');
    repos.push(repo);
    const dirs = [{ name: 'force-app', path: 'force-app' }, { name: 'shared', path: '../shared' }];
    const inApp = { _projectRoot: path.join(repo.root, 'apps/crm'), packageDirectories: dirs };
    await repo.write('apps/crm/sfdx-project.json', `${JSON.stringify({ packageDirectories: dirs })}\n`);
    await repo.write('sfdx-project.json', `${JSON.stringify({ packageDirectories: dirs })}\n`);
    for (const root of ['apps/crm/', '']) {
      for (const name of ['Alpha', 'Dup', 'Gone']) await writeApexClass(repo, `${root}${SRC}`, name);
    }
    await writeApexClass(repo, 'apps/shared/main/default', 'Dup');
    repo.commit('base');
    repo.git('tag', 'v1.0.0');
    for (const root of ['apps/crm/', '']) {
      for (const file of ['Dup.cls', 'Dup.cls-meta.xml', 'Gone.cls', 'Gone.cls-meta.xml']) await repo.remove(`${root}${SRC}/classes/${file}`);
      await writeApexClass(repo, `${root}${SRC}`, 'Fresh');
    }
    repo.commit('work');

    const below = await generateReleaseManifest(config(repo, inApp), { version: '1.1.0', packageTarget: 'force-app' });
    expect(below.destructive).toEqual({ ApexClass: ['Gone'] });
    expect(below.notDeleted.map((d) => `${d.member}: ${d.reason}`)).toEqual([
      'Dup: still in the source at ../shared/main/default/classes/Dup.cls-meta.xml',
    ]);

    const atRoot = await generateReleaseManifest(config(repo, { packageDirectories: dirs }), { version: '1.1.0', packageTarget: 'force-app' });
    expect(atRoot.additive).toEqual({ ApexClass: ['Fresh'] });
    expect(atRoot.destructive).toEqual({});
    expect(atRoot.notDeleted.map((d) => `${d.member}: ${d.code}`)).toEqual(['Dup: source-unlisted', 'Gone: source-unlisted']);
  });

  it('a release of all packages holds back every deletion while a package directory outside the project is missing, not once the release empties it', async () => {
    const repo = await createGitRepo('sfdt-release-missing-');
    repos.push(repo);
    const dirs = [{ name: 'force-app', path: 'force-app' }, { name: 'shared', path: '../shared' }];
    const inApp = config(repo, { _projectRoot: path.join(repo.root, 'app'), packageDirectories: dirs });
    await repo.write('app/sfdx-project.json', `${JSON.stringify({ packageDirectories: dirs })}\n`);
    for (const name of ['Alpha', 'Gone', 'Later']) await writeApexClass(repo, `app/${SRC}`, name);
    const drop = async (at) => {
      await repo.remove(`${at}.cls`);
      await repo.remove(`${at}.cls-meta.xml`);
    };
    repo.commit('base');
    repo.git('tag', 'v1.0.0');
    await drop(`app/${SRC}/classes/Gone`);
    await writeApexClass(repo, `app/${SRC}`, 'Fresh');
    repo.commit('drop');

    const missing = await generateReleaseManifest(inApp, { version: '1.1.0' });
    expect(missing.destructive).toEqual({});
    expect(missing.notDeleted.map((d) => `${d.member}: ${d.code}`)).toEqual(['Gone: source-unlisted']);

    await writeApexClass(repo, 'shared/main/default', 'Last');
    repo.commit('shared');
    repo.git('tag', 'v1.1.0');
    await drop('shared/main/default/classes/Last');
    await drop(`app/${SRC}/classes/Later`);
    repo.commit('empty shared');

    const emptied = await generateReleaseManifest(inApp, { version: '1.2.0' });
    expect(emptied.destructive).toEqual({ ApexClass: ['Later'] });
    expect(emptied.notDeleted).toEqual([]);
  });

  it.each(['../shared', './../shared/'])('a release that empties %s and removes a label still deletes the label', async (shared) => {
    const repo = await createGitRepo('sfdt-release-emptied-');
    repos.push(repo);
    const dirs = [{ name: 'force-app', path: 'force-app' }, { name: 'shared', path: shared }];
    await repo.write('app/sfdx-project.json', `${JSON.stringify({ packageDirectories: dirs })}\n`);
    const labels = `app/${SRC}/labels/CustomLabels.labels-meta.xml`;
    await repo.write(labels, customLabelsXml({ Kept: 'a', Gone: 'b' }));
    await writeApexClass(repo, 'shared/main/default', 'Last');
    repo.commit('base');
    repo.git('tag', 'v1.0.0');
    await repo.remove('shared/main/default/classes/Last.cls');
    await repo.remove('shared/main/default/classes/Last.cls-meta.xml');
    await repo.write(labels, customLabelsXml({ Kept: 'a' }));
    repo.commit('work');

    const inApp = config(repo, { _projectRoot: path.join(repo.root, 'app'), packageDirectories: dirs });
    const result = await generateReleaseManifest(inApp, { version: '1.1.0' });
    expect(result.destructive).toEqual({ CustomLabel: ['Gone'] });
    expect(result.notDeleted).toEqual([]);
  });

  it.each(['Libs/Shared', 'libs/shared'])('a release that renames the outside directory Libs/shared to %s, and moves a label there, does not delete the label', async (renamed) => {
    const repo = await createGitRepo('sfdt-release-case-');
    repos.push(repo);
    const dirs = [{ name: 'force-app', path: 'force-app' }, { name: 'shared', path: '../Libs/shared' }];
    await repo.write('app/sfdx-project.json', `${JSON.stringify({ packageDirectories: dirs })}\n`);
    const labels = `app/${SRC}/labels/CustomLabels.labels-meta.xml`;
    await repo.write(labels, customLabelsXml({ Kept: 'a', Moved: 'b' }));
    await writeApexClass(repo, 'Libs/shared/main/default', 'Last');
    repo.commit('base');
    repo.git('tag', 'v1.0.0');
    await repo.remove('Libs');
    await repo.write(`${renamed}/main/default/labels/CustomLabels.labels-meta.xml`, customLabelsXml({ Moved: 'b' }));
    await repo.write(labels, customLabelsXml({ Kept: 'a' }));
    await writeApexClass(repo, `app/${SRC}`, 'Fresh');
    repo.commit('work');
    await repo.remove(renamed);

    const inApp = config(repo, { _projectRoot: path.join(repo.root, 'app'), packageDirectories: dirs });
    const result = await generateReleaseManifest(inApp, { version: '1.1.0', prompts: { confirmDirtyTree: async () => true } });
    expect(result.destructive).toEqual({});
    expect(result.notDeleted.map((d) => `${d.member}: ${d.code}`)).toEqual(['Moved: source-unlisted']);
  });

  it('I153: a release of all packages keeps the classes that package directories one and two levels above the project still hold', async () => {
    const repo = await createGitRepo('sfdt-release-above-');
    repos.push(repo);
    const dirs = [{ name: 'force-app', path: 'force-app' }, { name: 'shared', path: '../../shared' }, { name: 'lib', path: '../lib' }];
    await repo.write('apps/crm/sfdx-project.json', `${JSON.stringify({ packageDirectories: dirs })}\n`);
    for (const name of ['InLib', 'InShared', 'Gone']) await writeApexClass(repo, `apps/crm/${SRC}`, name);
    await writeApexClass(repo, 'shared/main/default', 'InShared');
    await writeApexClass(repo, 'apps/lib/main/default', 'InLib');
    repo.commit('base');
    repo.git('tag', 'v1.0.0');
    for (const name of ['InLib', 'InShared', 'Gone']) {
      for (const file of [`${name}.cls`, `${name}.cls-meta.xml`]) await repo.remove(`apps/crm/${SRC}/classes/${file}`);
    }
    repo.commit('work');

    const inApp = { _projectRoot: path.join(repo.root, 'apps/crm'), packageDirectories: dirs };
    const release = await generateReleaseManifest(config(repo, inApp), { version: '1.1.0' });

    expect(release.destructive).toEqual({ ApexClass: ['Gone'] });
    expect(release.notDeleted.map((d) => `${d.member}: ${d.reason}`)).toEqual([
      'InLib: still in the source at ../lib/main/default/classes/InLib.cls-meta.xml',
      'InShared: still in the source at ../../shared/main/default/classes/InShared.cls-meta.xml',
    ]);
  });

  it('V06: a release tag with a character outside the ref pattern (v1.0.0+build.1) is read by the commit it names', async () => {
    const labels = `${SRC}/labels/CustomLabels.labels-meta.xml`;
    const repo = await project({ tag: null });
    await writeApexClass(repo, SRC, 'Legacy');
    await repo.write(labels, customLabelsXml({ Greeting: 'Hello', Farewell: 'Bye' }));
    repo.commit('more base');
    repo.git('tag', 'v1.0.0+build.1');

    await repo.remove(`${SRC}/classes/Legacy.cls`);
    await repo.remove(`${SRC}/classes/Legacy.cls-meta.xml`);
    await writeApexClass(repo, SRC, 'Fresh');
    await repo.write(labels, customLabelsXml({ Greeting: 'Hello' }));
    repo.commit('work');

    const result = await generateReleaseManifest(config(repo), { version: '1.0.1' });

    expect(result.status).toBe('generated');
    expect(result.baseline).toBe('v1.0.0+build.1');
    expect(result.additive).toEqual({ ApexClass: ['Fresh'] });
    expect(result.destructive).toEqual({ ApexClass: ['Legacy'], CustomLabel: ['Farewell'] });
    expect(result.files).toEqual({
      packageXml: 'manifest/release/rl-1.0.1-package.xml',
      destructiveChanges: 'manifest/release/rl-1.0.1-destructiveChanges.xml',
      readme: 'manifest/release/rl-1.0.1-README.md',
    });
    expect(await read(repo, 'manifest/release/rl-1.0.1-package.xml')).toContain('<members>Fresh</members>');
    const destructive = await read(repo, 'manifest/release/rl-1.0.1-destructiveChanges.xml');
    expect(destructive).toContain('<members>Legacy</members>');
    expect(destructive).toContain('<members>Farewell</members>');
    expect(await read(repo, 'manifest/release/rl-1.0.1-README.md')).toContain('**Baseline:** v1.0.0+build.1');
  });

  it('U053: a changed file with no metadata type fails the release before anything is written, with nobody asked', async () => {
    const repo = await project();
    await writeApexClass(repo, SRC, 'Beta');
    await repo.write(`${SRC}/scratch/todo.txt`, 'notes\n');
    await repo.write('CHANGELOG.md', '# Changelog\n\n## [Unreleased]\n\n- Beta\n');
    repo.commit('work');

    const failure = await generateReleaseManifest(config(repo), { version: '1.1.0' }).catch((e) => e);

    expect(failure.code).toBe('UNMAPPED_FILES');
    expect(failure.files).toEqual([`${SRC}/scratch/todo.txt`]);
    expect(await exists(repo, 'manifest')).toBe(false);
    expect(await read(repo, 'CHANGELOG.md')).toBe('# Changelog\n\n## [Unreleased]\n\n- Beta\n');
  });

  it('U053: the same file listed in .forceignore is left out and reported, and the release is written', async () => {
    const repo = await project();
    await writeApexClass(repo, SRC, 'Beta');
    await repo.write(`${SRC}/scratch/todo.txt`, 'notes\n');
    await repo.write('.forceignore', '**/scratch/**\n');
    repo.commit('work');

    const result = await generateReleaseManifest(config(repo), { version: '1.1.0' });

    expect(result.additive).toEqual({ ApexClass: ['Beta'] });
    expect(result.ignored).toEqual([`${SRC}/scratch/todo.txt`]);
  });

  it('U009: a layout with an accented name and a file name with a space, a quote, a backslash and a tab are named as the files are', async () => {
    const repo = await project();
    const awkward = 'a b"c\\d\te';
    await repo.write(`${SRC}/layouts/Compte-Présentation du compte.layout-meta.xml`, meta('Layout'));
    await repo.write(`${SRC}/layouts/Account-${awkward}.layout-meta.xml`, meta('Layout'));
    repo.commit('work');

    const result = await generateReleaseManifest(config(repo), { version: '1.1.0' });

    expect(result.additive).toEqual({ Layout: [`Account-${awkward}`, 'Compte-Présentation du compte'] });
    const xml = await read(repo, 'manifest/release/rl-1.1.0-package.xml');
    expect(xml).toContain('<members>Compte-Présentation du compte</members>');
    expect(xml).not.toContain('\\303');
  });

  it('U011: deleting one non-ASCII-named file of an LWC bundle and of a static resource folder writes no destructiveChanges and redeploys both', async () => {
    const repo = await project({ tag: null });
    await repo.write(`${SRC}/lwc/card/card.js`, 'export default class Card {}\n');
    await repo.write(`${SRC}/lwc/card/card.js-meta.xml`, meta('LightningComponentBundle'));
    await repo.write(`${SRC}/lwc/card/aperçu.html`, '<template></template>\n');
    await repo.write(`${SRC}/staticresources/charts.resource-meta.xml`, meta('StaticResource'));
    await repo.write(`${SRC}/staticresources/charts/js/chart.js`, '// chart\n');
    await repo.write(`${SRC}/staticresources/charts/js/données.js`, '// data\n');
    await repo.write(`${SRC}/staticresources/charts/js/a b"c\\d\te.js`, '// awkward\n');
    repo.commit('bundles');
    repo.git('tag', 'v1.0.0');
    await repo.remove(`${SRC}/lwc/card/aperçu.html`);
    await repo.remove(`${SRC}/staticresources/charts/js/données.js`);
    await repo.remove(`${SRC}/staticresources/charts/js/a b"c\\d\te.js`);
    repo.commit('drop three files');

    const result = await generateReleaseManifest(config(repo), { version: '1.0.1' });

    expect(result.destructive).toEqual({});
    expect(result.additive).toEqual({ LightningComponentBundle: ['card'], StaticResource: ['charts'] });
    expect(result.files.destructiveChanges).toBeNull();
    expect(await exists(repo, 'manifest/release/rl-1.0.1-destructiveChanges.xml')).toBe(false);
  });

  it('U011: a case-only rename of an Apex class and of a custom field writes no destructiveChanges', async () => {
    const repo = await project({ tag: null });
    await writeApexClass(repo, SRC, 'Billing');
    await repo.write(`${SRC}/objects/Invoice__c/fields/Total__c.field-meta.xml`, meta('CustomField', '<fullName>Total__c</fullName>'));
    repo.commit('more');
    repo.git('tag', 'v1.0.0');
    repo.git('mv', `${SRC}/classes/Billing.cls`, `${SRC}/classes/billing.cls`);
    repo.git('mv', `${SRC}/classes/Billing.cls-meta.xml`, `${SRC}/classes/billing.cls-meta.xml`);
    repo.git('mv', `${SRC}/objects/Invoice__c/fields/Total__c.field-meta.xml`, `${SRC}/objects/Invoice__c/fields/total__c.field-meta.xml`);
    repo.commit('rename by case');

    const result = await generateReleaseManifest(config(repo), { version: '1.0.1' });

    expect(result.additive).toEqual({ ApexClass: ['billing'], CustomField: ['Invoice__c.total__c'] });
    expect(result.destructive).toEqual({});
    expect(await exists(repo, 'manifest/release/rl-1.0.1-destructiveChanges.xml')).toBe(false);
  });

  it('U011: an LWC deleted but for its __tests__ and an ignored file goes to destructiveChanges only', async () => {
    const repo = await project({ tag: null });
    await repo.write('.forceignore', '**/lwc/**/*.md\n');
    await repo.write(`${SRC}/lwc/card/card.js`, 'export default class Card {}\n');
    await repo.write(`${SRC}/lwc/card/card.js-meta.xml`, meta('LightningComponentBundle'));
    await repo.write(`${SRC}/lwc/card/__tests__/card.test.js`, '// test\n');
    await repo.write(`${SRC}/lwc/card/notes.md`, 'notes\n');
    repo.commit('bundle');
    repo.git('tag', 'v1.0.0');
    await repo.remove(`${SRC}/lwc/card/card.js`);
    await repo.remove(`${SRC}/lwc/card/card.js-meta.xml`);
    repo.commit('delete the bundle, keep its test');

    const result = await generateReleaseManifest(config(repo), { version: '1.0.1' });

    expect(result.destructive).toEqual({ LightningComponentBundle: ['card'] });
    expect(result.additive).toEqual({});
    expect(await read(repo, 'manifest/release/rl-1.0.1-destructiveChanges.xml')).toContain('<members>card</members>');
    expect(result.files.packageXml).toBeNull();
  });

  it('U011: an LWC moved to a package directory .forceignore names writes no destructiveChanges', async () => {
    const repo = await project({ tag: null });
    await repo.write('sfdx-project.json', '{"packageDirectories":[{"path":"force-app","default":true},{"path":"pkg2"}]}\n');
    await repo.write('.forceignore', 'pkg2/**\n');
    await repo.write('pkg2/main/default/lwc/.gitkeep');
    await repo.write(`${SRC}/lwc/card/card.js`, 'export default class Card {}\n');
    await repo.write(`${SRC}/lwc/card/card.js-meta.xml`, meta('LightningComponentBundle'));
    repo.commit('bundle');
    repo.git('tag', 'v1.0.0');
    repo.git('mv', `${SRC}/lwc/card`, 'pkg2/main/default/lwc/card');
    await writeApexClass(repo, SRC, 'Beta');
    repo.commit('move the bundle');

    const result = await generateReleaseManifest(config(repo), { version: '1.0.1' });

    expect(result.destructive).toEqual({});
    expect(result.additive).toEqual({ ApexClass: ['Beta'] });
    expect(result.files.destructiveChanges).toBeNull();
    expect(await exists(repo, 'manifest/release/rl-1.0.1-destructiveChanges.xml')).toBe(false);
  });

  it('U011: an LWC moved to an ignored package directory is reported in the result, the progress lines and the README', async () => {
    const repo = await project({ tag: null });
    await repo.write('sfdx-project.json', '{"packageDirectories":[{"path":"force-app","default":true},{"path":"pkg2"}]}\n');
    await repo.write('.forceignore', 'pkg2/**\n');
    await repo.write('pkg2/main/default/lwc/.gitkeep');
    await repo.write(`${SRC}/lwc/card/card.js`, 'export default class Card {}\n');
    await repo.write(`${SRC}/lwc/card/card.js-meta.xml`, meta('LightningComponentBundle'));
    repo.commit('bundle');
    repo.git('tag', 'v1.0.0');
    repo.git('mv', `${SRC}/lwc/card`, 'pkg2/main/default/lwc/card');
    await writeApexClass(repo, SRC, 'Beta');
    repo.commit('move the bundle');
    const warnings = [];
    const log = { step() {}, info() {}, success() {}, error() {}, warning: (line) => warnings.push(line) };
    const reason = 'still in the source at pkg2/main/default/lwc/card/card.js-meta.xml, which is not deployed (.forceignore or __tests__)';

    const result = await generateReleaseManifest(config(repo), { version: '1.0.1', log });

    expect(result.notDeleted).toEqual([
      { type: 'LightningComponentBundle', member: 'card', code: 'in-source-not-deployed', reason, path: 'pkg2/main/default/lwc/card/card.js-meta.xml' },
    ]);
    expect(warnings).toEqual([
      '1 removed component(s) not listed as deleted, because the source may still hold them:',
      `  - LightningComponentBundle:card: ${reason}`,
    ]);
    expect(await read(repo, 'manifest/release/rl-1.0.1-README.md')).toContain(
      `### Removed Components Not Deleted (1)\n\n- LightningComponentBundle:card: ${reason}\n`,
    );
  });

  it('a held back deletion is reported even when nothing else changed', async () => {
    const repo = await project({ tag: null });
    await repo.write('sfdx-project.json', '{"packageDirectories":[{"path":"force-app","default":true},{"path":"pkg2"}]}\n');
    await repo.write('.forceignore', 'pkg2/**\n');
    await repo.write('pkg2/main/default/lwc/.gitkeep');
    await repo.write(`${SRC}/lwc/card/card.js`, 'export default class Card {}\n');
    await repo.write(`${SRC}/lwc/card/card.js-meta.xml`, meta('LightningComponentBundle'));
    repo.commit('bundle');
    repo.git('tag', 'v1.0.0');
    repo.git('mv', `${SRC}/lwc/card`, 'pkg2/main/default/lwc/card');
    repo.commit('move the bundle');
    const warnings = [];
    const log = { step() {}, info() {}, success() {}, error() {}, warning: (line) => warnings.push(line) };
    await expect(generateReleaseManifest(config(repo), { version: '1.0.1', log })).rejects.toThrow(/No changes detected/);
    expect(warnings.join('\n')).toContain('LightningComponentBundle:card');
  });

  it('U009: a changed Data Cloud file fails the release with the truth about its type, since the tag and for a first release', async () => {
    const dmo = `${SRC}/d360/dataspace/default/dataspaceMembers/Orders.json`;
    for (const tag of ['v1.0.0', null]) {
      const repo = await project({ tag });
      await repo.write(dmo, '{}\n');
      repo.commit('data cloud');

      const failure = await generateReleaseManifest(config(repo), { version: '1.1.0' }).catch((e) => e);

      expect(failure.code, String(tag)).toBe('UNMAPPED_FILES');
      expect(failure.files).toEqual([]);
      expect(failure.unlistable).toEqual([{ file: dmo, type: 'DataspaceMember' }]);
      expect(failure.message).toContain('a metadata type that a manifest cannot list (DataspaceMember)');
      expect(failure.message).not.toContain('.forceignore');
      expect(await exists(repo, 'manifest')).toBe(false);
    }
  });

  describe('with nobody to ask', () => {
    it('needs a version, and names the one it would have suggested', async () => {
      const repo = await project();
      await writeApexClass(repo, SRC, 'Beta');
      repo.commit('work');
      await expect(generateReleaseManifest(config(repo), {})).rejects.toThrow(
        /release version is required when not running interactively \(the next version would be 1\.0\.1\)/,
      );
    });

    it('refuses an uncommitted tree', async () => {
      const repo = await project();
      await writeApexClass(repo, SRC, 'Alpha', 'public class Alpha { /* edit */ }');
      await expect(generateReleaseManifest(config(repo), { version: '1.1.0' })).rejects.toThrow(/uncommitted changes/);
      expect(await exists(repo, 'manifest')).toBe(false);
    });

    it('refuses a release with no changes', async () => {
      const repo = await project();
      await expect(generateReleaseManifest(config(repo), { version: '1.1.0' })).rejects.toThrow('No changes detected since v1.0.0');
      expect(await exists(repo, 'manifest')).toBe(false);
    });

    it('returns "cancelled" when the person declines a release with no changes', async () => {
      const repo = await project();
      const result = await generateReleaseManifest(config(repo), { version: '1.1.0', prompts: { confirmNoChanges: async () => false } });
      expect(result).toMatchObject({ status: 'cancelled', version: '1.1.0' });
      expect(await exists(repo, 'manifest')).toBe(false);
    });

    it('writes the manifests but leaves the changelog as it is', async () => {
      const repo = await project();
      const changelog = '# Changelog\n\n## [Unreleased]\n\n- Beta\n\n## [1.0.0] - 2026-01-05\n\n- First\n';
      await writeApexClass(repo, SRC, 'Beta');
      await repo.write('CHANGELOG.md', changelog);
      repo.commit('work');

      const result = await generateReleaseManifest(config(repo), { version: '1.1.0' });

      expect(result.changelog).toEqual({ status: 'skipped' });
      expect(await read(repo, 'CHANGELOG.md')).toBe(changelog);
      expect(await exists(repo, 'manifest/release/rl-1.1.0-package.xml')).toBe(true);
    });

    it('compares a work branch against the newest tag, and a project with no tag against nothing', async () => {
      const tagged = await project();
      tagged.git('checkout', '-q', '-b', 'feature/x');
      expect(await resolveBaseline({ cwd: tagged.root })).toMatchObject({ baseline: 'v1.0.0', kind: 'tag', branch: 'feature/x' });

      const untagged = await project({ tag: null });
      expect(await resolveBaseline({ cwd: untagged.root })).toMatchObject({ baseline: '', kind: 'all' });
    });
  });

  it('a commit chosen as the baseline must be a ref, never a git option', async () => {
    const repo = await project({ tag: null });
    await expect(
      resolveBaseline({ cwd: repo.root, chooseBaseline: async () => ({ kind: 'commit', commit: '--output=/tmp/x' }) }),
    ).rejects.toThrow(/Invalid commit/);
  });

  it('rejects a label that could leave the manifest directory', async () => {
    const repo = await project();
    await expect(generateReleaseManifest(config(repo), { version: '../1.0' })).rejects.toThrow(/Invalid release label/);
  });

  it('the changelog step keeps an existing version entry and reports a missing file', async () => {
    const repo = await project();
    await writeApexClass(repo, SRC, 'Beta');
    await repo.write('CHANGELOG.md', '# Changelog\n\n## [Unreleased]\n\n## [1.1.0] - 2026-02-01\n\n- Beta\n');
    repo.commit('work');
    const withEntry = await generateReleaseManifest(config(repo), { version: '1.1.0', prompts: { confirmChangelogMove: async () => true } });
    expect(withEntry.changelog).toEqual({ status: 'present' });

    const none = await generateReleaseManifest(config(repo), { version: '1.1.1', changelogFile: 'changelogs/core.md' });
    expect(none.changelog).toEqual({ status: 'missing' });
  });

  it('offers the AI update when Unreleased is empty, then moves what it wrote', async () => {
    const repo = await project();
    await writeApexClass(repo, SRC, 'Beta');
    await repo.write('CHANGELOG.md', '# Changelog\n\n## [Unreleased]\n\n## [1.0.0] - 2026-01-05\n\n- First\n');
    repo.commit('work');

    let aiPrompt;
    const result = await generateReleaseManifest(config(repo), {
      version: '1.1.0',
      now: new Date(2026, 11, 18),
      prompts: {
        confirmAiChangelogUpdate: async () => true,
        updateChangelogWithAi: async ({ changelogFile, prompt }) => {
          aiPrompt = prompt;
          const abs = path.join(repo.root, changelogFile);
          await fs.writeFile(abs, (await fs.readFile(abs, 'utf-8')).replace('## [Unreleased]\n', '## [Unreleased]\n\n- Beta service\n'));
        },
        confirmChangelogMove: async () => true,
      },
    });

    expect(aiPrompt).toBe('Document and update CHANGELOG.md for release 1.1.0. Review git log for changes since v1.0.0.');
    expect(result.changelog).toEqual({ status: 'moved' });
    expect(await read(repo, 'CHANGELOG.md')).toBe(
      '# Changelog\n\n## [Unreleased]\n\n## [1.1.0] - 2026-12-18\n\n- Beta service\n\n## [1.0.0] - 2026-01-05\n\n- First\n',
    );
  });

  it('says that the changelog was not changed when the AI only proposed text', async () => {
    const repo = await project();
    await writeApexClass(repo, SRC, 'Beta');
    const text = '# Changelog\n\n## [Unreleased]\n\n## [1.0.0] - 2026-01-05\n\n- First\n';
    await repo.write('CHANGELOG.md', text);
    repo.commit('work');
    const log = { step: vi.fn(), success: vi.fn(), warning: vi.fn(), info: vi.fn() };
    const result = await generateReleaseManifest(config(repo), {
      version: '1.1.0',
      log,
      prompts: { confirmAiChangelogUpdate: async () => true, updateChangelogWithAi: async () => {}, confirmChangelogMove: async () => true },
    });
    expect(log.warning).toHaveBeenCalledWith('CHANGELOG.md was not changed. To add entries, edit it yourself.');
    expect(result.changelog).toEqual({ status: 'empty' });
    expect(await read(repo, 'CHANGELOG.md')).toBe(text);
  });

  it('leaves a changelog that is a symlink out of the project as it is, with a warning', async () => {
    const repo = await project();
    const outside = `${repo.root}-outside.md`;
    const text = '# Changelog\n\n## [Unreleased]\n\n- entry\n';
    await fs.writeFile(outside, text);
    try {
      await fs.symlink(outside, path.join(repo.root, 'CHANGELOG.md'));
      await writeApexClass(repo, SRC, 'Beta');
      repo.commit('work');
      const log = { step: vi.fn(), success: vi.fn(), warning: vi.fn(), info: vi.fn() };
      const result = await generateReleaseManifest(config(repo), {
        version: '1.1.0', log, prompts: { confirmChangelogMove: async () => true },
      });
      expect(result.changelog).toEqual({ status: 'skipped' });
      expect(log.warning).toHaveBeenCalledWith(expect.stringContaining('CHANGELOG.md not updated'));
      expect(await fs.readFile(outside, 'utf8')).toBe(text);
    } finally {
      await fs.remove(outside);
    }
  });

  it.each(['rl-1.1.0-package.xml', 'rl-1.1.0-destructiveChanges.xml', 'rl-1.1.0-README.md'])('does not write %s through a link', async (name) => {
    const repo = await project();
    const target = `${repo.root}-outside`;
    await repo.write('manifest/release/.gitkeep', '');
    await fs.symlink(target, path.join(repo.root, 'manifest/release', name));
    await repo.remove(`${SRC}/classes/Alpha.cls`);
    await repo.remove(`${SRC}/classes/Alpha.cls-meta.xml`);
    await writeApexClass(repo, SRC, 'Beta');
    repo.commit('work');
    await expect(generateReleaseManifest(config(repo), { version: '1.1.0' })).rejects.toThrow('symlinks are not allowed');
    expect(await fs.pathExists(target)).toBe(false);
  });
});

describe('resolveReleaseLayout', () => {
  const packages = [{ name: 'core', path: 'packages/core' }, { name: 'billing', path: 'packages/billing' }];

  it('flat: one directory, a package suffix for a named package', () => {
    expect(resolveReleaseLayout({ packageDirectories: packages }, 'all')).toEqual({
      manifestDir: 'manifest/release', outputDir: 'manifest/release', suffix: '', sourcePaths: ['packages/core', 'packages/billing'],
    });
    expect(resolveReleaseLayout({ packageDirectories: packages, manifestDir: 'out' }, 'billing')).toEqual({
      manifestDir: 'out', outputDir: 'out', suffix: '-billing', sourcePaths: ['packages/billing'],
    });
  });

  it('subpath: a directory per target and no suffix', () => {
    expect(resolveReleaseLayout({ packageDirectories: packages, manifestLayout: 'subpath' }, 'core')).toMatchObject({ outputDir: 'manifest/release/core', suffix: '' });
    expect(resolveReleaseLayout({ packageDirectories: packages, manifestLayout: 'subpath' }, 'all')).toMatchObject({ outputDir: 'manifest/release/all', suffix: '' });
  });

  it('falls back to the default source path, and rejects an unknown package', () => {
    expect(resolveReleaseLayout({}, 'all').sourcePaths).toEqual(['force-app/main/default']);
    expect(() => resolveReleaseLayout({ packageDirectories: packages }, 'nope')).toThrow(/Package 'nope' not found/);
  });
});

describe('changelog helpers', () => {
  const text = '# Changelog\n\n## [Unreleased]\n\n### Added\n\n- One\n\n## [1.0.0] - 2026-01-05\n\n- Zero\n';

  it('reads the Unreleased section up to the next version header', () => {
    expect(extractUnreleased(text)).toBe('\n### Added\n\n- One\n');
    expect(hasUnreleasedContent(text)).toBe(true);
    expect(hasUnreleasedContent('## [Unreleased]\n\n\n## [1.0.0] - 2026-01-05\n- Zero\n')).toBe(false);
    expect(hasUnreleasedContent('# Changelog\n')).toBe(false);
  });

  it('finds a version entry whatever its case, with a dash or a space', () => {
    expect(hasVersionEntry(text, '1.0.0')).toBe(true);
    expect(hasVersionEntry(text, '1.0.1')).toBe(false);
    expect(hasVersionEntry(text, '1x0.0')).toBe(false);
    expect(hasVersionEntry('## [Spring Release]\n', 'spring-release')).toBe(true);
  });

  it('moves the entries under the new version and returns null when there are none', () => {
    expect(moveUnreleasedToVersion(text, '1.1.0', '2026-12-18')).toBe(
      '# Changelog\n\n## [Unreleased]\n\n## [1.1.0] - 2026-12-18\n\n### Added\n\n- One\n\n## [1.0.0] - 2026-01-05\n\n- Zero\n',
    );
    expect(moveUnreleasedToVersion('# Changelog\n\n## [Unreleased]\n', '1.1.0', '2026-12-18')).toBeNull();
  });

  it('formats the local calendar day', () => {
    expect(formatReleaseDate(new Date(2026, 0, 5, 23, 59))).toBe('2026-01-05');
  });
});
