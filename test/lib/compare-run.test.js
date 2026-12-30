import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../../src/lib/org-inventory.js', () => ({
  fetchLocalInventory: vi.fn(),
  readOrgInventory: vi.fn(),
}));

import { fetchLocalInventory, readOrgInventory } from '../../src/lib/org-inventory.js';
import { runCompare, compareCounts } from '../../src/lib/compare-run.js';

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
const orgs = (reads) => readOrgInventory.mockImplementation(async (alias) => reads[alias]);
const statusOf = (result, type, member) => result.items.find((i) => i.type === type && i.member === member)?.status;

beforeEach(() => vi.resetAllMocks());

describe('runCompare: names', () => {
  it('U099: an org is read with its child types, and a child type both sides list is compared member by member', async () => {
    fetchLocalInventory.mockResolvedValue(inventory({ CustomField: ['Account.Tier__c'] }));
    orgs({ dev: orgRead({ CustomField: ['Account.Tier__c', 'Account.Other__c'] }) });

    const result = await runCompare({}, { target: 'dev' });

    expect(readOrgInventory).toHaveBeenCalledWith('dev', { withChildren: true });
    expect(statusOf(result, 'CustomField', 'Account.Tier__c')).toBe('both');
    expect(statusOf(result, 'CustomField', 'Account.Other__c')).toBe('target-only');
    expect(result.notCompared).toEqual([]);
  });

  it('U099: a child type a local source keeps inside the file of its parent is not compared, and none of its members is one-sided', async () => {
    fetchLocalInventory.mockResolvedValue(inventory({ Workflow: ['Case'], CustomLabel: ['Greeting'] }));
    orgs({ dev: orgRead({ Workflow: ['Case'], WorkflowAlert: ['Case.Escalate'], CustomLabel: ['Greeting'] }) });

    const result = await runCompare({}, { target: 'dev' });

    expect(result.items.some((i) => i.type === 'WorkflowAlert')).toBe(false);
    expect(result.notCompared).toEqual([
      { type: 'WorkflowAlert', reason: 'a local source keeps it in the file of its parent and does not list it' },
    ]);
    expect(statusOf(result, 'Workflow', 'Case')).toBe('both');
    expect(statusOf(result, 'CustomLabel', 'Greeting')).toBe('both');
  });

  it('U099: between two orgs that type is compared, since both list it', async () => {
    orgs({
      uat: orgRead({ WorkflowAlert: ['Case.Escalate'] }),
      prod: orgRead({ WorkflowAlert: ['Case.Escalate', 'Case.Close'] }),
    });

    const result = await runCompare({}, { source: 'uat', target: 'prod' });

    expect(statusOf(result, 'WorkflowAlert', 'Case.Close')).toBe('target-only');
    expect(result.notCompared).toEqual([]);
    expect(fetchLocalInventory).not.toHaveBeenCalled();
  });

  it('U028: the folders of the org are compared with the folders of the local source, which lists a folder as a member', async () => {
    fetchLocalInventory.mockResolvedValue(inventory({ Report: ['Sales/', 'Sales/Pipeline', 'Local/'], EmailTemplate: ['Mail', 'Mail/Hello'] }));
    orgs({
      dev: orgRead(
        { Report: ['Sales/Pipeline'], EmailTemplate: ['Mail/Hello'] },
        { folderEntries: new Map([['Report', ['Sales/', 'OrgOnly/']], ['EmailTemplate', ['Mail']]]) },
      ),
    });

    const result = await runCompare({}, { target: 'dev' });

    expect(statusOf(result, 'Report', 'Sales/')).toBe('both');
    expect(statusOf(result, 'Report', 'Sales/Pipeline')).toBe('both');
    expect(statusOf(result, 'Report', 'Local/')).toBe('source-only');
    expect(statusOf(result, 'Report', 'OrgOnly/')).toBe('target-only');
    expect(statusOf(result, 'EmailTemplate', 'Mail')).toBe('both');
  });

  it('U100: a type one side could not list is not compared: its members on the other side are not one-sided', async () => {
    orgs({
      uat: orgRead({ Layout: ['Account-Layout'], ApexClass: ['A'], Report: ['Sales/Pipeline'], ContentWorkspace: ['Lib'] }),
      prod: orgRead({ ApexClass: ['A'] }, { failed: ['Layout'], unlistable: ['ContentWorkspace'], folders: [{ type: 'Report', folder: 'Sales' }] }),
    });

    const result = await runCompare({}, { source: 'uat', target: 'prod' });

    expect(result.items).toEqual([{ type: 'ApexClass', member: 'A', status: 'both' }]);
    expect(result.notCompared).toEqual([
      { type: 'ContentWorkspace', reason: 'prod cannot list this type' },
      { type: 'Layout', reason: 'could not be listed in prod' },
      { type: 'Report', reason: 'its folder Sales could not be listed in prod' },
    ]);
  });

  it('U028: a one-sided member the org marks as standard or managed carries that origin; one both sides hold does not', async () => {
    fetchLocalInventory.mockResolvedValue(inventory({ CustomObject: ['Account'] }));
    orgs({
      dev: orgRead(
        { CustomObject: ['Account', 'Asset'], PermissionSet: ['ns__Pack'], ApexClass: ['Mine'] },
        { origins: new Map([['CustomObject:Account', 'standard'], ['CustomObject:Asset', 'standard'], ['PermissionSet:ns__Pack', 'managed']]) },
      ),
    });

    const result = await runCompare({}, { target: 'dev' });

    expect(result.items).toEqual([
      { type: 'ApexClass', member: 'Mine', status: 'target-only' },
      { type: 'CustomObject', member: 'Account', status: 'both' },
      { type: 'CustomObject', member: 'Asset', status: 'target-only', origin: 'standard' },
      { type: 'PermissionSet', member: 'ns__Pack', status: 'target-only', origin: 'managed' },
    ]);
    expect(compareCounts(result.items)).toEqual({ sourceOnly: 0, targetOnly: 3, both: 1, fromTheOrgItself: 2 });
    expect(result.contentCompared).toBe(false);
  });
});
