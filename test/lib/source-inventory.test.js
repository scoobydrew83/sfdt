import { describe, it, expect } from 'vitest';
import os from 'node:os';
import path from 'path';
import { fileURLToPath } from 'url';
import fs from 'fs-extra';
import { buildProjectInventory, buildSourceInventory } from '../../src/lib/source-inventory.js';
import { fetchLocalInventory } from '../../src/lib/org-inventory.js';
import { renderPackageXml } from '../../src/lib/metadata-mapper.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PROJECT = path.resolve(HERE, '..', 'fixtures', 'registry-project');
const SF_MANIFEST = path.resolve(HERE, '..', 'fixtures', 'sf-2.161.16', 'generate-manifest-registry-project.package.xml');

function parsePackageXml(xml) {
  const out = {};
  for (const block of xml.match(/<types>[\s\S]*?<\/types>/g) ?? []) {
    const name = block.match(/<name>([^<]+)<\/name>/)[1];
    out[name] = [...block.matchAll(/<members>([^<]+)<\/members>/g)].map((m) => m[1]).sort();
  }
  return out;
}

const toObject = (inventory) =>
  Object.fromEntries([...inventory].map(([type, members]) => [type, [...members].sort()]).sort(([a], [b]) => a.localeCompare(b)));

describe('buildSourceInventory', () => {
  it('U026: names every member the Salesforce CLI names for the same project, and nothing else', async () => {
    const expected = parsePackageXml(await fs.readFile(SF_MANIFEST, 'utf-8'));
    const { inventory, unmapped } = await buildSourceInventory(path.join(PROJECT, 'force-app'), { projectRoot: PROJECT });

    expect(toObject(inventory)).toEqual(expected);
    expect(unmapped).toEqual([]);
  });

  it('U026: the rendered package.xml is byte-identical to the one the Salesforce CLI wrote', async () => {
    const { inventory } = await buildSourceInventory(path.join(PROJECT, 'force-app'), { projectRoot: PROJECT });
    const xml = renderPackageXml(toObject(inventory), '68.0');
    expect(xml).toBe(await fs.readFile(SF_MANIFEST, 'utf-8'));
  });

  it('U026: honours .forceignore and reports a file with no metadata type instead of hiding it', async () => {
    const os = await import('os');
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'sfdt-inv-')));
    try {
      const src = path.join(root, 'force-app/main/default');
      await fs.outputFile(path.join(root, '.forceignore'), '**/jsconfig.json\n');
      await fs.outputFile(path.join(src, 'lwc/jsconfig.json'), '{}');
      await fs.outputFile(path.join(src, 'classes/A.cls'), 'public class A {}');
      await fs.outputFile(path.join(src, 'classes/A.cls-meta.xml'), '<ApexClass/>');
      await fs.outputFile(path.join(src, 'brandNewThings/T.brandNewThing-meta.xml'), '<BrandNewThing/>');

      const { inventory, unmapped } = await buildSourceInventory(path.join(root, 'force-app'), { projectRoot: root });
      expect(toObject(inventory)).toEqual({ ApexClass: ['A'] });
      expect(unmapped).toEqual(['force-app/main/default/brandNewThings/T.brandNewThing-meta.xml']);
    } finally {
      await fs.remove(root);
    }
  });

  it('U009: a Data Cloud file is neither a member nor an unmapped file: it is listed as a type no manifest can name', async () => {
    const os = await import('os');
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'sfdt-inv-')));
    try {
      const src = path.join(root, 'force-app/main/default');
      await fs.outputFile(path.join(src, 'classes/A.cls'), 'public class A {}');
      await fs.outputFile(path.join(src, 'classes/A.cls-meta.xml'), '<ApexClass/>');
      await fs.outputFile(path.join(src, 'd360/dataspace/default/dataspaceMembers/Orders.json'), '{}');
      await fs.outputFile(path.join(src, 'd360/dataspace/default/dataspaceMembers/Orders.meta.json'), '{}');

      const { inventory, unmapped, unlistable } = await buildSourceInventory(path.join(root, 'force-app'), { projectRoot: root });
      expect(toObject(inventory)).toEqual({ ApexClass: ['A'] });
      expect(unmapped).toEqual([]);
      expect(unlistable).toEqual([
        { file: 'force-app/main/default/d360/dataspace/default/dataspaceMembers/Orders.json', type: 'DataspaceMember' },
        { file: 'force-app/main/default/d360/dataspace/default/dataspaceMembers/Orders.meta.json', type: 'DataspaceMember' },
      ]);
    } finally {
      await fs.remove(root);
    }
  });

  it('U011: a bundle folder left with only __tests__ or an ignored file is not in the inventory; one with a deployable file is', async () => {
    const os = await import('os');
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'sfdt-inv-')));
    try {
      const src = path.join(root, 'force-app/main/default');
      await fs.outputFile(path.join(root, '.forceignore'), '**/*.md\n');
      await fs.outputFile(path.join(src, 'lwc/gone/__tests__/gone.test.js'), '// test');
      await fs.outputFile(path.join(src, 'aura/Gone/notes.md'), 'notes');
      await fs.outputFile(path.join(src, 'staticresources/gone/__tests__/gone.test.js'), '// test');
      await fs.outputFile(path.join(src, 'lwc/left/left.css'), '.a{}');

      const { inventory, unmapped } = await buildSourceInventory(path.join(root, 'force-app'), { projectRoot: root });
      expect(toObject(inventory)).toEqual({ LightningComponentBundle: ['left'] });
      expect(unmapped).toEqual([]);
    } finally {
      await fs.remove(root);
    }
  });

  it('returns an empty inventory for a directory that does not exist', async () => {
    const { inventory, unmapped } = await buildSourceInventory(path.join(PROJECT, 'no-such-dir'), { projectRoot: PROJECT });
    expect(inventory.size).toBe(0);
    expect(unmapped).toEqual([]);
  });
});

describe('fetchLocalInventory', () => {
  it('U024: reads every package directory, not only the default source path', async () => {
    const project = await fs.mkdtemp(path.join(os.tmpdir(), 'sfdt-x9-dirs-'));
    try {
      for (const file of ['force-app/main/default/classes/A.cls', 'force-app/classes/B.cls', 'extra/main/default/classes/C.cls']) {
        await fs.mkdir(path.join(project, path.dirname(file)), { recursive: true });
        await fs.writeFile(path.join(project, file), 'public class X {}');
      }
      const inventory = await fetchLocalInventory({
        _projectRoot: project,
        defaultSourcePath: 'force-app/main/default',
        packageDirectories: [{ path: 'force-app' }, { path: 'extra' }],
      });
      expect([...inventory.get('ApexClass')].sort()).toEqual(['A', 'B', 'C']);
    } finally {
      await fs.rm(project, { recursive: true, force: true });
    }
  });

  it('U024: a component in two nested package directories is split, and a directory outside the project is read', async () => {
    const area = await fs.mkdtemp(path.join(os.tmpdir(), 'sfdt-x9-nested-'));
    try {
      for (const file of ['sf/force-app/classes/Twice.cls', 'sf/force-app/inner/classes/Twice.cls', 'sf/force-app/inner/classes/Once.cls', 'shared/classes/Side.cls']) {
        await fs.mkdir(path.join(area, path.dirname(file)), { recursive: true });
        await fs.writeFile(path.join(area, file), 'public class X {}');
      }
      const { files, split } = await buildProjectInventory({
        _projectRoot: path.join(area, 'sf'),
        packageDirectories: [{ path: 'force-app' }, { path: 'force-app/inner' }, { path: '../shared' }],
      });
      expect([...split]).toEqual(['ApexClass:Twice']);
      expect(files.get('ApexClass:Once')).toEqual(['force-app/inner/classes/Once.cls']);
      expect(files.get('ApexClass:Side')).toEqual(['../shared/classes/Side.cls']);
    } finally {
      await fs.rm(area, { recursive: true, force: true });
    }
  });

  it('U024: a directory outside the project is read next to one that is the whole project', async () => {
    const area = await fs.mkdtemp(path.join(os.tmpdir(), 'sfdt-x9-whole-'));
    try {
      for (const file of ['sf/main/classes/Twice.cls', 'sf/x/classes/Twice.cls', 'shared/classes/Side.cls']) {
        await fs.mkdir(path.join(area, path.dirname(file)), { recursive: true });
        await fs.writeFile(path.join(area, file), 'public class X {}');
      }
      const { files, split } = await buildProjectInventory({
        _projectRoot: path.join(area, 'sf'),
        packageDirectories: [{ path: '.' }, { path: 'x' }, { path: '../shared' }],
      });
      expect(files.get('ApexClass:Side')).toEqual(['../shared/classes/Side.cls']);
      expect(files.get('ApexClass:Twice')).toEqual(['main/classes/Twice.cls', 'x/classes/Twice.cls']);
      expect([...split]).toEqual(['ApexClass:Twice']);
    } finally {
      await fs.rm(area, { recursive: true, force: true });
    }
  });

  it('U026: types the suffix table never knew are in the local inventory, so compare stops calling them target-only', async () => {
    const inventory = await fetchLocalInventory({
      _projectRoot: PROJECT,
      defaultSourcePath: 'force-app/main/default',
    });

    expect([...inventory.get('CompactLayout')]).toEqual(['Invoice__c.Summary']);
    expect([...inventory.get('ListView')]).toEqual(['Invoice__c.All']);
    expect([...inventory.get('PermissionSetGroup')]).toEqual(['Finance']);
    expect([...inventory.get('StaticResource')]).toEqual(['charts']);
    expect([...inventory.get('CustomLabel')].sort()).toEqual(['Farewell', 'Greeting']);
    expect([...inventory.get('EmailTemplate')].sort()).toEqual(['Support', 'Support/Welcome']);
    expect([...inventory.get('BotVersion')]).toEqual(['Concierge.v1']);
  });
});
