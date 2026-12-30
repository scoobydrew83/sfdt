import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../../src/lib/org-inventory.js', async (original) => ({
  ...(await original()),
  fetchLocalInventory: vi.fn(),
  readOrgInventory: vi.fn(),
}));
vi.mock('../../src/lib/retrieve-diff.js', () => ({ compareContent: vi.fn() }));

import { fetchLocalInventory, readOrgInventory } from '../../src/lib/org-inventory.js';
import { compareContent } from '../../src/lib/retrieve-diff.js';
import { driftByContent } from '../../src/lib/drift-content.js';
import { NOT_COMPARED } from '../../src/lib/drift-status.js';

const inventory = (types) => new Map(Object.entries(types).map(([type, members]) => [type, new Set(members)]));
const orgRead = (types, more = {}) => ({
  inventory: inventory(types),
  failed: [],
  unlistable: [],
  folders: [],
  origins: new Map(),
  folderEntries: new Map(),
  ...more,
});
const answers = (byKey) =>
  compareContent.mockResolvedValue({ results: new Map(Object.entries(byKey).map(([key, value]) => [key, typeof value === 'string' ? { status: value } : value])), errors: [] });
const NOT_RETRIEVED = { status: 'not-compared', reason: 'it was not retrieved from prod' };
const find = (result, type, name) => result.components.find((c) => c.type === type && c.name === name);

beforeEach(() => vi.resetAllMocks());

describe('driftByContent', () => {
  it('U024: retrieves what the local source holds, lists only its types in the org, and reports what differs and what one side lacks', async () => {
    fetchLocalInventory.mockResolvedValue(inventory({ ApexClass: ['Same', 'Changed', 'LocalOnly'] }));
    readOrgInventory.mockResolvedValue(orgRead({ ApexClass: ['Same', 'Changed', 'OrgOnly'] }));
    answers({ 'ApexClass:Same': 'same', 'ApexClass:Changed': 'different', 'ApexClass:LocalOnly': NOT_RETRIEVED });

    const result = await driftByContent({}, 'prod');

    expect(readOrgInventory).toHaveBeenCalledWith('prod', { metadataTypes: ['ApexClass'] });
    expect(compareContent).toHaveBeenCalledWith({}, { left: 'local', right: 'prod', members: inventory({ ApexClass: ['Same', 'Changed', 'LocalOnly'] }) });
    expect(result.components).toEqual([
      { name: 'Changed', type: 'ApexClass', drift: 'Modified' },
      { name: 'LocalOnly', type: 'ApexClass', drift: 'Deleted' },
      { name: 'OrgOnly', type: 'ApexClass', drift: 'Added' },
    ]);
  });

  it('U023: in the deploy direction a component only in the local source is Added and one only in the org is Deleted', async () => {
    fetchLocalInventory.mockResolvedValue(inventory({ ApexClass: ['LocalOnly'] }));
    readOrgInventory.mockResolvedValue(orgRead({ ApexClass: ['OrgOnly'] }));
    answers({ 'ApexClass:LocalOnly': NOT_RETRIEVED });

    const result = await driftByContent({}, 'prod', { direction: 'deploy' });

    expect(find(result, 'ApexClass', 'LocalOnly').drift).toBe('Added');
    expect(find(result, 'ApexClass', 'OrgOnly').drift).toBe('Deleted');
  });

  it('U024: a standard or managed component that only the org has is not reported', async () => {
    fetchLocalInventory.mockResolvedValue(inventory({ CustomObject: ['Thing__c'] }));
    readOrgInventory.mockResolvedValue(
      orgRead({ CustomObject: ['Thing__c', 'Account', 'pkg__Item__c'] }, { origins: new Map([['CustomObject:Account', 'standard'], ['CustomObject:pkg__Item__c', 'managed']]) }),
    );
    answers({ 'CustomObject:Thing__c': 'same' });

    expect((await driftByContent({}, 'prod')).components).toEqual([]);
  });

  it('U024: what only the org has is reported only where its listing holds nothing but components made by its users', async () => {
    fetchLocalInventory.mockResolvedValue(inventory({ ListView: ['Thing__c.Mine'], Layout: ['Thing__c-Thing Layout'], CustomField: ['Thing__c.Size__c'] }));
    readOrgInventory.mockResolvedValue(
      orgRead({
        ListView: ['Thing__c.Mine', 'Account.AllAccounts'],
        Layout: ['Thing__c-Thing Layout', 'Account-Account Layout'],
        CustomField: ['Thing__c.Size__c', 'Account.Tier__c'],
      }),
    );
    answers({ 'ListView:Thing__c.Mine': 'same', 'Layout:Thing__c-Thing Layout': 'same', 'CustomField:Thing__c.Size__c': 'same' });

    expect((await driftByContent({}, 'prod')).components).toEqual([{ name: 'Account.Tier__c', type: 'CustomField', drift: 'Added' }]);
  });

  it('U024: a report that only the org has is reported when its folder is in the local source, and a folder of the org alone is not', async () => {
    fetchLocalInventory.mockResolvedValue(inventory({ Report: ['Sales/', 'Sales/Won'], EmailTemplate: ['Mail', 'Mail/Hello'] }));
    readOrgInventory.mockResolvedValue(
      orgRead(
        { Report: ['Sales/Won', 'Sales/New', 'Sales/Sub/Deep', 'unfiled$public/Stock', 'Other/Thing'], EmailTemplate: ['Mail/Hello', 'Mail/New', 'unfiled$public/Stock'] },
        { folderEntries: new Map([['Report', ['Sales/', 'Sales/Sub/', 'Other/']], ['EmailTemplate', ['Mail', 'Elsewhere']]]) },
      ),
    );
    answers({ 'Report:Sales/': { status: 'not-compared', reason: 'a folder' }, 'Report:Sales/Won': 'same', 'EmailTemplate:Mail': { status: 'not-compared', reason: 'a folder' }, 'EmailTemplate:Mail/Hello': 'same' });

    const added = (await driftByContent({}, 'prod')).components.filter((c) => c.drift === 'Added').map((c) => `${c.type}:${c.name}`);

    expect(added).toEqual(['EmailTemplate:Mail/New', 'Report:Sales/New', 'Report:Sales/Sub/']);
  });

  it('U024: a component that could not be compared is reported as not compared, with the reason, and never as drift or as missing', async () => {
    fetchLocalInventory.mockResolvedValue(inventory({ Profile: ['Admin'], Report: ['Sales/', 'Sales/Won'], StandardValueSet: ['Industry'] }));
    readOrgInventory.mockResolvedValue(orgRead({ Profile: ['Admin'], Report: ['Sales/Won'] }, { folderEntries: new Map([['Report', ['Sales/']]]) }));
    answers({
      'Profile:Admin': { status: 'not-compared', reason: 'a retrieve returns only a part of this file' },
      'Report:Sales/': { status: 'not-compared', reason: 'a folder' },
      'Report:Sales/Won': 'same',
      'StandardValueSet:Industry': NOT_RETRIEVED,
    });

    const result = await driftByContent({}, 'prod');

    expect(result.components).toEqual([
      { name: 'Admin', type: 'Profile', drift: NOT_COMPARED, reason: 'a retrieve returns only a part of this file' },
      { name: 'Sales/', type: 'Report', drift: NOT_COMPARED, reason: 'a folder' },
      { name: 'Industry', type: 'StandardValueSet', drift: NOT_COMPARED, reason: 'it was not retrieved from prod' },
    ]);
  });

  it('U024: a label is covered by the comparison of the labels file, and not compared when that file was not compared', async () => {
    fetchLocalInventory.mockResolvedValue(inventory({ CustomLabels: ['CustomLabels'], CustomLabel: ['Greeting'] }));
    readOrgInventory.mockResolvedValue(orgRead({ CustomLabels: ['CustomLabels'], CustomLabel: ['Greeting'] }));
    const inFile = { status: 'not-compared', reason: 'it has no file of its own: its content is part of CustomLabels' };

    answers({ 'CustomLabels:CustomLabels': 'different', 'CustomLabel:Greeting': inFile });
    expect((await driftByContent({}, 'prod')).components).toEqual([{ name: 'CustomLabels', type: 'CustomLabels', drift: 'Modified' }]);

    answers({ 'CustomLabels:CustomLabels': NOT_RETRIEVED, 'CustomLabel:Greeting': inFile });
    expect((await driftByContent({}, 'prod')).components.map((c) => [c.type, c.drift])).toEqual([
      ['CustomLabel', NOT_COMPARED],
      ['CustomLabels', NOT_COMPARED],
    ]);
  });

  it('U024: a type the org could not list is not compared: its missing members are not called deleted, and what only the org has is unknown', async () => {
    fetchLocalInventory.mockResolvedValue(inventory({ ApexClass: ['Kept', 'Gone'] }));
    readOrgInventory.mockResolvedValue(orgRead({}, { failed: ['ApexClass'] }));
    answers({ 'ApexClass:Kept': 'same', 'ApexClass:Gone': NOT_RETRIEVED });

    const result = await driftByContent({}, 'prod');

    expect(result.components).toEqual([
      { name: '*', type: 'ApexClass', drift: NOT_COMPARED, reason: 'could not be listed in prod, so what only the org has is not known' },
      { name: 'Gone', type: 'ApexClass', drift: NOT_COMPARED, reason: 'it was not retrieved from prod' },
    ]);
  });

  it('U024: with no metadata in the local source nothing is compared and the answer is an error, not an empty result', async () => {
    fetchLocalInventory.mockResolvedValue(new Map());
    await expect(driftByContent({}, 'prod')).rejects.toThrow(/holds no metadata/);
    expect(readOrgInventory).not.toHaveBeenCalled();
  });
});
