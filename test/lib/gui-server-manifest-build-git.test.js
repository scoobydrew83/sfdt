/**
 * POST /api/manifest/build against a real temporary git repository: the
 * dashboard builds from a git diff with the same registry-backed engine as
 * `sfdt manifest`, and refuses to write a manifest that leaves a changed file
 * out.
 */
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import path from 'path';
import fs from 'fs-extra';

vi.mock('../../src/lib/update-checker.js', async (importActual) => ({
  ...(await importActual()),
  fetchLatestVersion: vi.fn().mockResolvedValue('1.0.0'),
}));

import request from 'supertest';
import { createGuiApp } from '../../src/lib/gui-server/index.js';
import { createGitRepo, writeApexClass, customLabelsXml } from '../helpers/git-repo.js';

const SRC = 'force-app/main/default';

let repo;
let app;
let csrf;
let base;

beforeAll(async () => {
  repo = await createGitRepo('sfdt-gui-build-');
  await writeApexClass(repo, SRC, 'Billing');
  await writeApexClass(repo, SRC, 'Legacy');
  await repo.write(`${SRC}/labels/CustomLabels.labels-meta.xml`, customLabelsXml({ Greeting: 'Hello' }));
  base = repo.commit('base');

  app = createGuiApp(
    {
      _projectRoot: repo.root,
      _configDir: path.join(repo.root, '.sfdt'),
      projectName: 'Build From Git',
      defaultOrg: 'dev',
      sourceApiVersion: '68.0',
      defaultSourcePath: SRC,
      manifestDir: 'manifest/release',
      logDir: path.join(repo.root, 'logs'),
      features: {},
    },
    '0.0.0-test',
    7654,
  );
  csrf = (await request(app).get('/api/csrf-token')).body.token;
});

afterAll(async () => {
  await app?.cleanup?.();
  await repo?.cleanup();
});

describe('POST /api/manifest/build (registry-backed)', () => {
  it('U009: names members through the registry, renames included, and saves both files', async () => {
    await repo.write(
      `${SRC}/objects/Invoice__c/compactLayouts/Summary.compactLayout-meta.xml`,
      '<?xml version="1.0" encoding="UTF-8"?>\n<CompactLayout xmlns="http://soap.sforce.com/2006/04/metadata"><fullName>Summary</fullName><label>Summary</label></CompactLayout>\n',
    );
    await repo.write(`${SRC}/labels/CustomLabels.labels-meta.xml`, customLabelsXml({ Greeting: 'Hello', Farewell: 'Bye' }));
    repo.git('mv', `${SRC}/classes/Legacy.cls`, `${SRC}/classes/Modern.cls`);
    repo.git('mv', `${SRC}/classes/Legacy.cls-meta.xml`, `${SRC}/classes/Modern.cls-meta.xml`);
    repo.commit('change');

    const res = await request(app)
      .post('/api/manifest/build')
      .set('X-SFDT-CSRF', csrf)
      .send({ base, head: 'HEAD', name: '1.2.0', save: true });

    expect(res.status).toBe(200);
    expect(res.body.xml).toContain('<members>Invoice__c.Summary</members>');
    expect(res.body.xml).toContain('<name>CompactLayout</name>');
    expect(res.body.xml).toContain('<members>Farewell</members>');
    expect(res.body.xml).toContain('<name>CustomLabel</name>');
    expect(res.body.xml).not.toContain('<members>Greeting</members>');
    expect(res.body.xml).toContain('<members>Modern</members>');

    const dir = path.join(repo.root, 'manifest', 'release');
    expect(await fs.readFile(path.join(dir, 'rl-1.2.0-package.xml'), 'utf-8')).toBe(res.body.xml);
    const destructive = await fs.readFile(path.join(dir, 'rl-1.2.0-destructiveChanges.xml'), 'utf-8');
    expect(destructive).toContain('<members>Legacy</members>');
    expect(destructive).toContain('<name>ApexClass</name>');
  });

  it('U009: answers 422 with the unmapped files, and saves nothing, when a changed file has no metadata type', async () => {
    await repo.write(`${SRC}/notes/design.txt`, 'not metadata\n');
    await writeApexClass(repo, SRC, 'Extra');
    repo.commit('stray file');

    const res = await request(app)
      .post('/api/manifest/build')
      .set('X-SFDT-CSRF', csrf)
      .send({ base, head: 'HEAD', name: '1.3.0', save: true });

    expect(res.status).toBe(422);
    expect(res.body.code).toBe('UNMAPPED_FILES');
    expect(res.body.unmapped).toEqual([`${SRC}/notes/design.txt`]);
    expect(res.body.error).toMatch(/\.forceignore/);
    expect(await fs.pathExists(path.join(repo.root, 'manifest', 'release', 'rl-1.3.0-package.xml'))).toBe(false);
  });

  it('a file listed in .forceignore is left out without failing the build', async () => {
    await repo.write(`${SRC}/notes/design.txt`, 'not metadata\n');
    await writeApexClass(repo, SRC, 'Extra');
    await repo.write('.forceignore', '**/notes/**\n');
    repo.commit('ignore notes');

    const res = await request(app)
      .post('/api/manifest/build')
      .set('X-SFDT-CSRF', csrf)
      .send({ base, head: 'HEAD', name: '1.3.0', save: true });

    expect(res.status).toBe(200);
    expect(res.body.xml).toContain('<members>Extra</members>');
    expect(res.body.xml).not.toContain('design');
  });
});

// The same route on repositories whose paths git would quote, and whose
// renames change only the case of a name.
describe('POST /api/manifest/build reads git as `sfdt manifest` does', () => {
  const META = (root, body = '') =>
    `<?xml version="1.0" encoding="UTF-8"?>\n<${root} xmlns="http://soap.sforce.com/2006/04/metadata">${body}</${root}>\n`;
  const AWKWARD = 'a b"c\\d\te';
  let other;
  let otherApp;
  let otherCsrf;

  const build = (body) => request(otherApp).post('/api/manifest/build').set('X-SFDT-CSRF', otherCsrf).send(body);
  // Each test diffs from the commit it starts at, so it passes on its own and
  // in any order.
  const here = () => other.git('rev-parse', 'HEAD');
  const saved = (name) => path.join(other.root, 'manifest', 'release', name);

  beforeAll(async () => {
    other = await createGitRepo('sfdt-gui-build-paths-');
    await writeApexClass(other, SRC, 'Billing');
    await other.write(`${SRC}/objects/Invoice__c/fields/Total__c.field-meta.xml`, META('CustomField', '<fullName>Total__c</fullName>'));
    await other.write(`${SRC}/lwc/card/card.js`, 'export default class Card {}\n');
    await other.write(`${SRC}/lwc/card/card.js-meta.xml`, META('LightningComponentBundle'));
    await other.write(`${SRC}/lwc/card/aperçu.html`, '<template></template>\n');
    await other.write(`${SRC}/lwc/card/${AWKWARD}.css`, '.a{}\n');
    await other.write(`${SRC}/staticresources/charts.resource-meta.xml`, META('StaticResource'));
    await other.write(`${SRC}/staticresources/charts/js/chart.js`, '// chart\n');
    await other.write(`${SRC}/staticresources/charts/js/données.js`, '// data\n');
    other.commit('base');
    other.git('tag', 'start');

    otherApp = createGuiApp(
      {
        _projectRoot: other.root,
        _configDir: path.join(other.root, '.sfdt'),
        projectName: 'Build From Git, awkward paths',
        defaultOrg: 'dev',
        sourceApiVersion: '68.0',
        defaultSourcePath: SRC,
        manifestDir: 'manifest/release',
        logDir: path.join(other.root, 'logs'),
        features: {},
      },
      '0.0.0-test',
      7654,
    );
    otherCsrf = (await request(otherApp).get('/api/csrf-token')).body.token;
  });

  afterAll(async () => {
    await otherApp?.cleanup?.();
    await other?.cleanup();
  });

  it('U009: an added layout with an accented name, and one with a space, a quote, a backslash and a tab, get the names the files have', async () => {
    await other.write(`${SRC}/layouts/Compte-Présentation du compte.layout-meta.xml`, META('Layout'));
    await other.write(`${SRC}/layouts/Account-${AWKWARD}.layout-meta.xml`, META('Layout'));
    other.commit('layouts');

    const res = await build({ base: 'start', head: 'HEAD', name: '2.0.0', save: true });

    expect(res.status).toBe(200);
    expect(res.body.xml).toContain('<members>Compte-Présentation du compte</members>');
    expect(res.body.xml).toContain(`<members>Account-${AWKWARD}</members>`);
    expect(res.body.xml).not.toContain('\\303');
    expect(res.body.delCount).toBe(0);
  });

  it('U011: deleting one awkwardly named file of an LWC bundle and of a static resource folder saves no destructiveChanges and redeploys both', async () => {
    const from = here();
    await other.remove(`${SRC}/lwc/card/aperçu.html`);
    await other.remove(`${SRC}/lwc/card/${AWKWARD}.css`);
    await other.remove(`${SRC}/staticresources/charts/js/données.js`);
    other.commit('drop three files');

    const res = await build({ base: from, head: 'HEAD', name: '2.1.0', save: true });

    expect(res.status).toBe(200);
    expect(res.body.delCount).toBe(0);
    expect(res.body.addCount).toBe(2);
    expect(res.body.xml).toContain('<members>card</members>\n        <name>LightningComponentBundle</name>');
    expect(res.body.xml).toContain('<members>charts</members>\n        <name>StaticResource</name>');
    expect(await fs.pathExists(saved('rl-2.1.0-package.xml'))).toBe(true);
    expect(await fs.pathExists(saved('rl-2.1.0-destructiveChanges.xml'))).toBe(false);
  });

  it('U011: a case-only rename of an Apex class and of a custom field saves no destructiveChanges', async () => {
    const from = here();
    other.git('mv', `${SRC}/classes/Billing.cls`, `${SRC}/classes/billing.cls`);
    other.git('mv', `${SRC}/classes/Billing.cls-meta.xml`, `${SRC}/classes/billing.cls-meta.xml`);
    other.git('mv', `${SRC}/objects/Invoice__c/fields/Total__c.field-meta.xml`, `${SRC}/objects/Invoice__c/fields/total__c.field-meta.xml`);
    other.commit('rename by case');

    const res = await build({ base: from, head: 'HEAD', name: '2.2.0', save: true });

    expect(res.status).toBe(200);
    expect(res.body.delCount).toBe(0);
    expect(res.body.xml).toContain('<members>billing</members>');
    expect(res.body.xml).toContain('<members>Invoice__c.total__c</members>');
    expect(await fs.pathExists(saved('rl-2.2.0-destructiveChanges.xml'))).toBe(false);
  });

  it('U011: an LWC deleted but for its __tests__ is saved in destructiveChanges only', async () => {
    await other.write(`${SRC}/lwc/tile/tile.js`, 'export default class Tile {}\n');
    await other.write(`${SRC}/lwc/tile/tile.js-meta.xml`, META('LightningComponentBundle'));
    await other.write(`${SRC}/lwc/tile/__tests__/tile.test.js`, '// test\n');
    const from = other.commit('tile');
    await other.remove(`${SRC}/lwc/tile/tile.js`);
    await other.remove(`${SRC}/lwc/tile/tile.js-meta.xml`);
    other.commit('delete the bundle, keep its test');

    const res = await build({ base: from, head: 'HEAD', name: '2.5.0', save: true });

    expect(res.status).toBe(200);
    expect(res.body.addCount).toBe(0);
    expect(res.body.delCount).toBe(1);
    expect(res.body.xml).not.toContain('tile');
    expect(await fs.readFile(saved('rl-2.5.0-destructiveChanges.xml'), 'utf-8')).toContain('<members>tile</members>');
  });

  it('U011: an LWC moved to an ignored folder saves no destructiveChanges', async () => {
    await other.write('.forceignore', 'force-app/parked/**\n');
    await other.write('force-app/parked/lwc/.gitkeep');
    await other.write(`${SRC}/lwc/badge/badge.js`, 'export default class Badge {}\n');
    await other.write(`${SRC}/lwc/badge/badge.js-meta.xml`, META('LightningComponentBundle'));
    const from = other.commit('badge');
    other.git('mv', `${SRC}/lwc/badge`, 'force-app/parked/lwc/badge');
    other.commit('park the bundle');

    const res = await build({ base: from, head: 'HEAD', name: '2.6.0', save: true });

    expect(res.status).toBe(200);
    expect(res.body.delCount).toBe(0);
    expect(res.body.xml).not.toContain('badge');
    expect(await fs.pathExists(saved('rl-2.6.0-destructiveChanges.xml'))).toBe(false);
  });

  it('U011: an LWC moved to an ignored folder is answered with the reason it is not deleted', async () => {
    await other.write('.forceignore', 'force-app/parked/**\n');
    await other.write('force-app/parked/lwc/.gitkeep');
    await other.write(`${SRC}/lwc/chip/chip.js`, 'export default class Chip {}\n');
    await other.write(`${SRC}/lwc/chip/chip.js-meta.xml`, META('LightningComponentBundle'));
    await writeApexClass(other, SRC, 'Retired');
    const from = other.commit('chip');
    other.git('mv', `${SRC}/lwc/chip`, 'force-app/parked/lwc/chip');
    await other.remove(`${SRC}/classes/Retired.cls`);
    await other.remove(`${SRC}/classes/Retired.cls-meta.xml`);
    other.commit('park the bundle, delete a class');

    const res = await build({ base: from, head: 'HEAD' });

    expect(res.status).toBe(200);
    expect(res.body.delCount).toBe(1);
    expect(res.body.notDeleted).toEqual([
      {
        type: 'LightningComponentBundle',
        member: 'chip',
        code: 'in-source-not-deployed',
        reason: 'still in the source at force-app/parked/lwc/chip/chip.js-meta.xml, which is not deployed (.forceignore or __tests__)',
        path: 'force-app/parked/lwc/chip/chip.js-meta.xml',
      },
    ]);
  });

  it('U009: answers 422 for a Data Cloud file: a manifest cannot list its type, and nothing is saved', async () => {
    const from = here();
    const dmo = `${SRC}/d360/dataspace/default/dataspaceMembers/Orders.json`;
    await other.write(dmo, '{}\n');
    other.commit('data cloud');

    const res = await build({ base: from, head: 'HEAD', name: '2.3.0', save: true });

    expect(res.status).toBe(422);
    expect(res.body.code).toBe('UNMAPPED_FILES');
    expect(res.body.unmapped).toEqual([]);
    expect(res.body.unlistable).toEqual([{ file: dmo, type: 'DataspaceMember' }]);
    expect(res.body.error).toContain('a metadata type that a manifest cannot list (DataspaceMember)');
    expect(res.body.error).not.toContain('.forceignore');
    expect(await fs.pathExists(saved('rl-2.3.0-package.xml'))).toBe(false);
  });

  it('answers 500 with git\'s message, and saves nothing, when git cannot diff the refs', async () => {
    const res = await build({ base: 'no-such-ref', head: 'HEAD', name: '2.4.0', save: true });

    expect(res.status).toBe(500);
    expect(res.body.error).toMatch(/git diff failed/);
    expect(await fs.pathExists(saved('rl-2.4.0-package.xml'))).toBe(false);
  });
});
