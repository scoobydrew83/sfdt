/**
 * What the org inventory covers: folders, child types, and what it could not list.
 *
 * The answers of `sf` are files of test/fixtures/sf-2.161.16/org-inventory-real,
 * captured from a Developer Edition scratch org at API 68.0 (see the README there).
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

vi.mock('execa', () => ({ execa: vi.fn() }));

import { execa } from 'execa';
import { fetchOrgInventory, listMetadataMembers, listMetadataTypes, readOrgInventory } from '../../src/lib/org-inventory.js';

const FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', 'sf-2.161.16', 'org-inventory-real');
const fixture = (name) => fs.readFileSync(path.join(FIXTURES, name), 'utf8');
const EMPTY = JSON.stringify({ status: 0, result: [], warnings: [] });

const flag = (args, name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const fails = (stdout) => Object.assign(new Error('Command failed with exit code 1: sf org list metadata'), { exitCode: 1, stdout });

/** A stand-in for `sf` that answers from the fixtures. `overrides` maps "Type" or "Type in Folder" to an answer or an error. */
function org(overrides = {}) {
  const calls = [];
  execa.mockImplementation(async (_bin, args) => {
    calls.push(args);
    if (args[0] === 'data') return { stdout: overrides.Folder ?? fixture('query-Folder.json') };
    if (args[2] === 'metadata-types') return { stdout: fixture('metadata-types.json') };
    const type = flag(args, '--metadata-type');
    const folder = flag(args, '--folder');
    const key = folder ? `${type} in ${folder}` : type;
    if (key in overrides) {
      if (overrides[key] instanceof Error) throw overrides[key];
      return { stdout: overrides[key] };
    }
    const file = `list-${type}${folder ? `-in-${folder.replace('unfiled$public', 'unfiled-public').replaceAll('/', '-')}` : ''}.json`;
    if (type === 'ContentWorkspace') throw fails(fixture('list-ContentWorkspace-fault.json'));
    if (type === 'Report' && !folder) return { stdout: fixture('list-Report-no-folder.json') };
    return { stdout: fs.existsSync(path.join(FIXTURES, file)) ? fixture(file) : EMPTY };
  });
  return calls;
}

const listed = (calls) => calls.filter((a) => a[2] === 'metadata').map((a) => [flag(a, '--metadata-type'), flag(a, '--folder')].filter(Boolean).join(' in '));

beforeEach(() => vi.resetAllMocks());

describe('org inventory: folders', () => {
  it('U020: a report is listed folder by folder, under the path of its folder, a nested folder included', async () => {
    const calls = org();
    const inventory = await fetchOrgInventory('dev', null, { metadataTypes: ['Report'] });

    expect([...inventory.get('Report')].sort()).toEqual([
      'X9Folder/X9Accounts',
      'X9Folder/X9Second',
      'X9Folder/X9Sub/X9Nested',
      'unfiled$public/flow_orchestration_stage_run_ootb_report_two_four_eight',
    ]);
    expect(listed(calls).sort()).toEqual([
      'Report in EBotR_v3',
      'Report in X9Folder',
      'Report in X9Folder/X9Sub',
      'Report in unfiled$public',
      'ReportFolder',
    ]);
  });

  it('U020: a folder itself is not a member of its type, and the type is never asked for without a folder', async () => {
    const calls = org();
    const inventory = await fetchOrgInventory('dev', null, { metadataTypes: ['Report', 'EmailTemplate'] });

    expect([...inventory.keys()].sort()).toEqual(['EmailTemplate', 'Report']);
    expect([...inventory.get('Report')].some((name) => !name.includes('/'))).toBe(false);
    expect(listed(calls)).not.toContain('Report');
    expect(listed(calls)).not.toContain('EmailTemplate');
  });

  it('U028: an email template is listed through EmailFolder', async () => {
    const calls = org();
    const inventory = await fetchOrgInventory('dev', null, { metadataTypes: ['EmailTemplate'] });

    expect([...inventory.get('EmailTemplate')]).toEqual(['X9Mail/X9Hello']);
    expect(listed(calls)).toContain('EmailFolder');
    expect(listed(calls)).toContain('EmailTemplate in X9Mail');
    expect(calls.some((a) => a[0] === 'data')).toBe(false);
  });

  it('U028: with dates, a member in a folder carries its date like any other', async () => {
    org();
    const inventory = await fetchOrgInventory('dev', null, { metadataTypes: ['Report'], withDates: true });
    expect(inventory.get('Report').get('X9Folder/X9Sub/X9Nested')).toBe('2026-12-02T10:00:00.000Z');
  });

  it('U099: the whole inventory walks the folders of every type the org marks inFolder, at most five listings at a time', async () => {
    let running = 0;
    let most = 0;
    org();
    const answer = execa.getMockImplementation();
    execa.mockImplementation(async (...args) => {
      running += 1;
      most = Math.max(most, running);
      await new Promise((resolve) => setTimeout(resolve, 2));
      running -= 1;
      return answer(...args);
    });
    const inventory = await fetchOrgInventory('dev', null);

    expect(inventory.get('Report').size).toBe(4);
    expect([...inventory.get('EmailTemplate')]).toEqual(['X9Mail/X9Hello']);
    expect(most).toBeLessThanOrEqual(5);
  });
});

describe('org inventory: child types', () => {
  it('U099: with children asked for, the child types of every listed parent are listed too', async () => {
    const calls = org();
    const inventory = await fetchOrgInventory('dev', null, { withChildren: true });

    expect([...inventory.get('CustomField')]).toEqual(['X9Thing__c.Size__c']);
    expect([...inventory.get('ListView')]).toEqual(['X9Thing__c.X9All']);
    expect(listed(calls)).toEqual(expect.arrayContaining(['CustomObject', 'CustomField', 'ListView', 'RecordType', 'ValidationRule']));
  });

  it('U099: without it no child type is listed, so a pull or a backup retrieves no component twice', async () => {
    const calls = org();
    const inventory = await fetchOrgInventory('dev', null);

    expect(inventory.has('CustomField')).toBe(false);
    expect(listed(calls)).not.toContain('CustomField');
    expect(inventory.get('CustomObject').has('X9Thing__c')).toBe(true);
  });

  it('U099: types that are named are listed as named: no children are added to a parent', async () => {
    const calls = org();
    await fetchOrgInventory('dev', null, { metadataTypes: ['CustomObject'], withChildren: true });
    expect(listed(calls)).toEqual(['CustomObject']);
  });
});

describe('org inventory: what it did not cover', () => {
  it('U100: a type the org refuses to list, a type that could not be asked for and a folder that could not be listed are kept apart', async () => {
    org({
      ApexClass: new Error('spawn sf ENOENT'),
      'Report in X9Folder': fails('not json'),
    });
    const read = await readOrgInventory('dev');

    expect(read.unlistable).toEqual(['ContentWorkspace']);
    expect(read.failed).toEqual(['ApexClass']);
    expect(read.folders).toEqual([{ type: 'Report', folder: 'X9Folder' }]);
    expect(read.total).toBe(7);
    expect([...read.inventory.get('Report')].sort()).toEqual([
      'X9Folder/X9Sub/X9Nested',
      'unfiled$public/flow_orchestration_stage_run_ootb_report_two_four_eight',
    ]);
  });

  it('U100: the caller is told all three, in one message that names each', async () => {
    org({ ApexClass: new Error('spawn sf ENOENT'), 'Report in X9Folder': fails('not json') });
    const onUnlisted = vi.fn();
    await fetchOrgInventory('dev', null, { onUnlisted });

    expect(onUnlisted).toHaveBeenCalledTimes(1);
    expect(onUnlisted.mock.calls[0][0]).toMatchObject({
      types: ['ApexClass', 'ContentWorkspace'],
      total: 7,
      failed: ['ApexClass'],
      unlistable: ['ContentWorkspace'],
      folders: [{ type: 'Report', folder: 'X9Folder' }],
      message:
        'could not list 1 metadata type(s) from dev: ApexClass; the org cannot list 1 metadata type(s): ContentWorkspace; ' +
        'could not list 1 folder(s): Report in X9Folder',
    });
  });

  it('U100: a foldered type whose folders cannot be listed is a type that could not be listed, not an empty one', async () => {
    org({ ReportFolder: new Error('timed out') });
    const read = await readOrgInventory('dev', { metadataTypes: ['Report'] });

    expect(read.inventory.has('Report')).toBe(false);
    expect(read.failed).toEqual(['Report']);
  });

  it('U100: when the paths of nested report folders cannot be read, reports are not listed under names that may be wrong', async () => {
    org({ Folder: 'not json' });
    const read = await readOrgInventory('dev', { metadataTypes: ['Report'] });

    expect(read.inventory.has('Report')).toBe(false);
    expect(read.failed).toEqual(['Report']);
  });

  it('U100: nothing is reported when everything could be listed', async () => {
    org();
    const onUnlisted = vi.fn();
    await fetchOrgInventory('dev', null, { metadataTypes: ['Report', 'ApexClass'], onUnlisted });
    expect(onUnlisted).not.toHaveBeenCalled();
  });
});

describe('org inventory: where a member comes from', () => {
  it('U028: a member of a namespace is marked managed, a standard object and a standard app standard, and nothing else is marked', async () => {
    org();
    const read = await readOrgInventory('dev');

    expect(read.origins.get('PermissionSet:sfdcInternalInt__sfdc_scrt2')).toBe('managed');
    expect(read.origins.get('CustomObject:Account')).toBe('standard');
    expect(read.origins.get('CustomApplication:standard__LightningSales')).toBe('standard');
    expect(read.origins.has('CustomObject:X9Thing__c')).toBe(false);
    expect(read.origins.has('ApexClass:X9Alpha')).toBe(false);
  });
});

describe('org inventory: the exported helpers keep their answers', () => {
  it('listMetadataTypes returns the names of the types', async () => {
    org();
    expect(await listMetadataTypes('dev')).toEqual(['CustomObject', 'Report', 'EmailTemplate', 'CustomApplication', 'ContentWorkspace', 'ApexClass', 'PermissionSet']);
  });

  it('listMetadataMembers returns name and date, and null for a type that cannot be listed', async () => {
    org();
    expect(await listMetadataMembers('dev', 'CustomField')).toEqual([{ name: 'X9Thing__c.Size__c', lastModifiedDate: '2026-12-02T10:00:00.000Z' }]);
    expect(await listMetadataMembers('dev', 'ContentWorkspace')).toBeNull();
  });
});
