import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'fs-extra';
import os from 'os';
import path from 'path';
import { execFileSync } from 'child_process';
import { findNotInSource, removeFromSource, notInSourceLines } from '../../src/lib/retrofit-deletions.js';

const XML = '<?xml version="1.0" encoding="UTF-8"?>\n';
const meta = (root, body = '') => `${XML}<${root} xmlns="http://soap.sforce.com/2006/04/metadata">${body}</${root}>\n`;
const SOURCE = 'force-app/main/default';

let project;
const git = (...args) => execFileSync('git', args, { cwd: project, stdio: 'pipe' }).toString();
const config = () => ({ _projectRoot: project, packageDirectories: [{ path: 'force-app', default: true }] });
const put = (file, content) => fs.outputFile(path.join(project, SOURCE, file), content);
const putClass = async (name) => {
  await put(`classes/${name}.cls`, `public class ${name} {}`);
  await put(`classes/${name}.cls-meta.xml`, meta('ApexClass', '<apiVersion>68.0</apiVersion>'));
};
const names = (list) => list.map((c) => `${c.type}:${c.name}`).sort();

beforeEach(async () => {
  project = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), 'sfdt-x9-retrofit-'));
  await fs.writeJson(path.join(project, 'sfdx-project.json'), { packageDirectories: [{ path: 'force-app', default: true }], sourceApiVersion: '68.0' });
  await putClass('Keep');
  await putClass('Gone');
  await put('objects/Thing__c/Thing__c.object-meta.xml', meta('CustomObject', '<label>Thing</label>'));
  await put('objects/Thing__c/fields/Old__c.field-meta.xml', meta('CustomField', '<fullName>Old__c</fullName>'));
  await put('objects/Thing__c/fields/New__c.field-meta.xml', meta('CustomField', '<fullName>New__c</fullName>'));
  await put('objects/Account/fields/Industry.field-meta.xml', meta('CustomField', '<fullName>Industry</fullName>'));
  await put('objects/Thing__c/validationRules/Rule.validationRule-meta.xml', meta('ValidationRule', '<fullName>Rule</fullName>'));
  await put('labels/CustomLabels.labels-meta.xml', meta('CustomLabels', '<labels><fullName>A</fullName></labels><labels><fullName>B</fullName></labels>'));
  await put('reports/Sales/Won.report-meta.xml', meta('Report', '<name>Won</name>'));
  git('init', '-q');
  git('add', '-A');
  git('-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-q', '-m', 'init');
});

afterEach(() => fs.remove(project));

const ORG = () => new Map([
  ['ApexClass', new Set(['Keep'])],
  ['CustomField', new Set(['Thing__c.New__c'])],
  ['ValidationRule', new Set(['Thing__c.Other'])],
  ['CustomLabel', new Set(['A'])],
  ['Report', new Set(['Sales/', 'Sales/Lost'])],
]);
const TYPES = ['ApexClass', 'CustomField', 'ValidationRule', 'CustomLabel', 'Report'];

describe('findNotInSource', () => {
  it('U043: names the local components that the listing of the source org proves it does not have', async () => {
    const found = await findNotInSource(config(), { types: TYPES, inventory: ORG(), unlisted: null });

    expect(names(found.notInSource)).toEqual(['ApexClass:Gone', 'CustomField:Thing__c.Old__c', 'Report:Sales/Won']);
    expect(found.notInSource.find((c) => c.name === 'Gone')).toEqual({
      type: 'ApexClass',
      name: 'Gone',
      files: [`${SOURCE}/classes/Gone.cls`, `${SOURCE}/classes/Gone.cls-meta.xml`],
    });
  });

  it('U043: a standard field is left out, and a type whose listing is not known to be complete is not judged', async () => {
    const found = await findNotInSource(config(), { types: TYPES, inventory: ORG(), unlisted: null });

    expect(names([...found.notInSource, ...found.notJudged])).not.toContain('CustomField:Account.Industry');
    expect(names(found.notJudged)).toEqual(['CustomLabel:B', 'ValidationRule:Thing__c.Rule']);
  });

  it('U043: nothing is named for a type that could not be listed, a type with a folder that could not be listed, or a type the retrofit did not ask for', async () => {
    const unlisted = { types: ['ApexClass'], failed: ['ApexClass'], unlistable: [], folders: [{ type: 'Report', folder: 'Other' }] };
    const found = await findNotInSource(config(), { types: TYPES.filter((t) => t !== 'ValidationRule'), inventory: ORG(), unlisted });

    expect(names(found.notInSource)).toEqual(['CustomField:Thing__c.Old__c']);
    expect(names(found.notJudged)).toEqual(['CustomLabel:B']);
  });

  it('U043: a type the org listed nothing of is not judged, since an empty listing proves nothing', async () => {
    const inventory = ORG();
    inventory.delete('ApexClass');
    const found = await findNotInSource(config(), { types: ['ApexClass'], inventory, unlisted: null });

    expect(found.notInSource).toEqual([]);
    expect(names(found.notJudged)).toEqual(['ApexClass:Gone', 'ApexClass:Keep']);
  });

  it('U043: a name the org lists in another case or percent-encoded is the same component', async () => {
    await put('classes/Odd Name.cls', 'public class X {}');
    await put('classes/Odd Name.cls-meta.xml', meta('ApexClass'));
    const inventory = new Map([['ApexClass', new Set(['keep', 'GONE', 'Odd%20Name'])]]);

    const found = await findNotInSource(config(), { types: ['ApexClass'], inventory, unlisted: null });

    expect(found).toEqual({ notInSource: [], notJudged: [] });
  });

  it('U043: a component whose folder holds other components is named with the reason it stays', async () => {
    const inventory = new Map([['CustomObject', new Set(['Other__c'])]]);
    const found = await findNotInSource(config(), { types: ['CustomObject'], inventory, unlisted: null });

    expect(found.notInSource).toEqual([
      { type: 'CustomObject', name: 'Thing__c', files: [`${SOURCE}/objects/Thing__c/Thing__c.object-meta.xml`], kept: 'its folder holds other components' },
    ]);
  });
});

describe('removeFromSource', () => {
  it('U043: removes the files of each component from the project and the git index, and nothing else', async () => {
    const { notInSource } = await findNotInSource(config(), { types: TYPES, inventory: ORG(), unlisted: null });

    const removed = await removeFromSource(project, notInSource);

    expect(names(removed)).toEqual(['ApexClass:Gone', 'CustomField:Thing__c.Old__c', 'Report:Sales/Won']);
    expect(git('status', '--porcelain').trim().split('\n').sort()).toEqual([
      `D  ${SOURCE}/classes/Gone.cls`,
      `D  ${SOURCE}/classes/Gone.cls-meta.xml`,
      `D  ${SOURCE}/objects/Thing__c/fields/Old__c.field-meta.xml`,
      `D  ${SOURCE}/reports/Sales/Won.report-meta.xml`,
    ]);
    expect(await fs.pathExists(path.join(project, SOURCE, 'classes/Keep.cls'))).toBe(true);
  });

  it('U043: leaves a component that is kept for a reason, one with a file git does not track, and one outside the project', async () => {
    await putClass('Fresh');
    const kept = { type: 'CustomObject', name: 'Thing__c', files: [`${SOURCE}/objects/Thing__c/Thing__c.object-meta.xml`], kept: 'its folder holds other components' };
    const untracked = { type: 'ApexClass', name: 'Fresh', files: [`${SOURCE}/classes/Fresh.cls`, `${SOURCE}/classes/Fresh.cls-meta.xml`] };
    const outside = { type: 'ApexClass', name: 'Evil', files: ['../outside.cls'] };
    const shared = { type: 'CustomLabel', name: 'B', files: [] };

    const removed = await removeFromSource(project, [kept, untracked, outside, shared]);

    expect(removed).toEqual([]);
    expect(untracked.kept).toBe('git does not track all its files');
    expect(outside.kept).toBe('git does not track all its files');
    expect(git('status', '--porcelain', '--untracked-files=no').trim()).toBe('');
    expect(await fs.pathExists(path.join(project, SOURCE, 'classes/Fresh.cls'))).toBe(true);
  });
});

describe('notInSourceLines', () => {
  const found = {
    notInSource: [
      { type: 'ApexClass', name: 'Gone', files: ['a'] },
      { type: 'CustomObject', name: 'Thing__c', files: ['b'], kept: 'its folder holds other components' },
    ],
    notJudged: [{ type: 'ValidationRule', name: 'Thing__c.Rule' }],
  };

  it('U043: the report says that a component was deleted in the source org or was never there, and how to remove it', () => {
    const lines = notInSourceLines('prod', found, { removed: null });

    expect(lines[0]).toBe('2 local component(s) are not in prod. Each was deleted there, or was never there:');
    expect(lines).toContain('  ApexClass Gone');
    expect(lines).toContain('  CustomObject Thing__c (stays: its folder holds other components)');
    expect(lines).toContain('Nothing was removed. --include-deletions removes them from the local source in the retrofit commit, except those marked "stays".');
    expect(lines).toContain('1 more local component(s) are not in the listing of prod, which is not known to be complete for their type or was empty, so they were not judged and are never removed:');
    expect(lines).toContain('  ValidationRule Thing__c.Rule');
  });

  it('U043: with --include-deletions the report says what was removed', () => {
    const lines = notInSourceLines('prod', found, { removed: [found.notInSource[0]] });

    expect(lines).toContain('  ApexClass Gone (removed from the local source)');
    expect(lines.join('\n')).not.toContain('Nothing was removed');
  });

  it('U043: says nothing when there is nothing to say', () => {
    expect(notInSourceLines('prod', { notInSource: [], notJudged: [] }, { removed: null })).toEqual([]);
  });
});
