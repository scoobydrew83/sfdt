import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../../src/lib/org-query.js', () => ({
  query: vi.fn(),
  search: vi.fn(),
  count: vi.fn(),
}));
vi.mock('../../src/lib/soql-runner.js', () => ({
  describeSObject: vi.fn(),
}));
vi.mock('../../src/lib/org-session.js', () => ({
  getOrgInstanceUrl: vi.fn(),
}));

import { query, search, count } from '../../src/lib/org-query.js';
import { describeSObject } from '../../src/lib/soql-runner.js';
import { getOrgInstanceUrl } from '../../src/lib/org-session.js';
import {
  parseFieldRef,
  toolingQueriesFor,
  runFieldImpact,
  runFieldUsage,
} from '../../src/lib/field-impact-runner.js';

beforeEach(() => {
  vi.mocked(query).mockReset();
  vi.mocked(search).mockReset();
  vi.mocked(count).mockReset();
  vi.mocked(describeSObject).mockReset();
  vi.mocked(getOrgInstanceUrl).mockReset();
  vi.mocked(query).mockResolvedValue([]);
  vi.mocked(search).mockResolvedValue([]);
});

describe('SOQL identifiers are validated, not escaped', () => {
  it.each([
    'Account WHERE Id != null OR Name != null',
    "Account'",
    'Account;DROP',
    '1Account',
    '',
  ])('refuses %j', (bad) => {
    expect(() => parseFieldRef(`${bad}.Region__c`)).toThrow(/not a valid object API name|Expected <Object>/);
  });

  it('accepts a namespaced custom field', () => {
    expect(parseFieldRef('ns__Account__c.ns__Region__c')).toEqual({
      object: 'ns__Account__c',
      field: 'ns__Region__c',
    });
  });
});

describe('parseFieldRef', () => {
  it('splits Object.Field', () => {
    expect(parseFieldRef('Account.Region__c')).toEqual({ object: 'Account', field: 'Region__c' });
  });

  it('names the expected shape when the reference is malformed', () => {
    for (const bad of ['Account', '.Region__c', 'Account.', '', '   ']) {
      expect(() => parseFieldRef(bad)).toThrow(/Expected <Object>\.<Field>/);
    }
  });

  it('keeps a namespaced field intact after the first dot', () => {
    expect(parseFieldRef('ns__Obj__c.ns__Field__c')).toEqual({
      object: 'ns__Obj__c',
      field: 'ns__Field__c',
    });
  });
});

describe('toolingQueriesFor', () => {
  it('sends every SOQL through the Tooling API', async () => {
    vi.mocked(query).mockResolvedValue([{ Id: '1' }]);
    const q = toolingQueriesFor('dev');
    const result = await q.toolingQuery('SELECT Id FROM CustomField');

    expect(query).toHaveBeenCalledWith('dev', 'SELECT Id FROM CustomField', { tooling: true });
    expect(result).toEqual({ records: [{ Id: '1' }] });
  });

  it('sends SOSL through the Tooling search', async () => {
    vi.mocked(search).mockResolvedValue([{ Id: '01p', Name: 'A' }]);
    const q = toolingQueriesFor('dev');

    await expect(q.toolingSearch('FIND {X}')).resolves.toEqual([{ Id: '01p', Name: 'A' }]);
    expect(search).toHaveBeenCalledWith('dev', 'FIND {X}', { tooling: true });
  });

  it('lets a refusal THROW rather than resolving empty', async () => {
    vi.mocked(query).mockRejectedValue(new Error('INSUFFICIENT_ACCESS'));
    const q = toolingQueriesFor('dev');

    await expect(q.toolingQuery('SELECT Id FROM CustomField')).rejects.toThrow('INSUFFICIENT_ACCESS');
  });

  it('lets a refused search THROW too', async () => {
    vi.mocked(search).mockRejectedValue(new Error('no tooling search'));
    const q = toolingQueriesFor('dev');

    await expect(q.toolingSearch('FIND {X}')).rejects.toThrow('no tooling search');
  });
});

describe('runFieldImpact', () => {
  it('returns the viewmodel and does not resolve the host by default', async () => {
    const vm = await runFieldImpact('dev', 'Account.Region__c');

    expect(getOrgInstanceUrl).not.toHaveBeenCalled();
    expect(vm.object).toBe('Account');
    expect(vm.field).toBe('Region__c');
    expect(vm.rows.every((r) => r.url === null)).toBe(true);
  });

  it('resolves the host only when --links is asked for', async () => {
    vi.mocked(getOrgInstanceUrl).mockResolvedValue('https://acme.my.salesforce.com');
    await runFieldImpact('dev', 'Account.Region__c', { links: true });

    expect(getOrgInstanceUrl).toHaveBeenCalledWith('dev');
  });

  it('still returns the analysis when the host cannot be resolved', async () => {
    vi.mocked(getOrgInstanceUrl).mockRejectedValue(new Error('no auth'));

    const vm = await runFieldImpact('dev', 'Account.Region__c', { links: true });
    expect(vm.field).toBe('Region__c');
  });

  it('surfaces a malformed reference before touching the org', async () => {
    await expect(runFieldImpact('dev', 'Account')).rejects.toThrow(/Expected <Object>\.<Field>/);
    expect(query).not.toHaveBeenCalled();
  });

  it('carries the scan-scope notes out of flow-core', async () => {
    vi.mocked(query).mockRejectedValue(new Error('INSUFFICIENT_ACCESS'));

    const vm = await runFieldImpact('dev', 'Account.Region__c');
    expect(vm.notes.some((n) => n.includes('INSUFFICIENT_ACCESS'))).toBe(true);
  });
});

describe('runFieldUsage', () => {
  const config = { _projectRoot: '/p', defaultOrg: 'dev' };

  /** Route SOQL to a handler table; anything unmatched returns []. */
  function routeQueries(handlers) {
    vi.mocked(query).mockImplementation(async (_org, soql) => {
      for (const [pattern, rows] of handlers) {
        if (pattern.test(soql)) {
          if (rows instanceof Error) throw rows;
          return rows;
        }
      }
      return [];
    });
  }

  beforeEach(() => {
    vi.mocked(describeSObject).mockResolvedValue({
      org: 'dev',
      name: 'Account',
      fields: [
        { name: 'Id', label: 'Id', type: 'id', custom: false, nillable: false, unique: false },
        { name: 'Region__c', label: 'Region', type: 'picklist', custom: true, nillable: true, unique: false },
        { name: 'Legacy__c', label: 'Legacy', type: 'string', custom: true, nillable: true, unique: false },
      ],
    });
    routeQueries([[/FROM CustomField/, [
      { Id: '00N1', DeveloperName: 'Region' },
      { Id: '00N2', DeveloperName: 'Legacy' },
    ]]]);
    vi.mocked(count).mockResolvedValue(0);
  });

  it('says the data was not counted when --population is omitted', async () => {
    const vm = await runFieldUsage(config, 'dev', 'Account');

    expect(count).not.toHaveBeenCalled();
    expect(vm.rows.every((r) => r.safeToRemove === null)).toBe(true);
    expect(vm.notes.some((n) => n.includes('was NOT counted'))).toBe(true);
  });

  it('counts only the unreferenced custom fields, not every field', async () => {
    routeQueries([
      [/FROM CustomField/, [
        { Id: '00N1', DeveloperName: 'Region' },
        { Id: '00N2', DeveloperName: 'Legacy' },
      ]],
      [/MetadataComponentDependency/, [
        { RefMetadataComponentId: '00N1', MetadataComponentName: 'T', MetadataComponentType: 'ApexTrigger' },
      ]],
    ]);

    await runFieldUsage(config, 'dev', 'Account', { population: true });

    const counted = vi.mocked(count).mock.calls.map(([, soql]) => soql);
    expect(counted.some((s) => s.includes('Legacy__c != null'))).toBe(true);
    expect(counted.some((s) => s.includes('Region__c != null'))).toBe(false);
    expect(counted.some((s) => s === 'SELECT COUNT() FROM Account')).toBe(true);
  });

  it('flags an unreferenced, empty field as safe to remove', async () => {
    vi.mocked(count).mockResolvedValue(0);
    const vm = await runFieldUsage(config, 'dev', 'Account', { population: true });

    expect(vm.rows.find((r) => r.name === 'Legacy__c').safeToRemove).toBe(true);
  });

  it('does not flag a field whose count failed', async () => {
    vi.mocked(count).mockRejectedValue(new Error('QUERY_TIMEOUT'));
    const vm = await runFieldUsage(config, 'dev', 'Account', { population: true });

    expect(vm.rows.find((r) => r.name === 'Legacy__c').safeToRemove).toBe(false);
    expect(vm.notes.some((n) => n.includes('is not a count of zero'))).toBe(true);
  });

  it('warns that an empty object makes every count meaningless', async () => {
    vi.mocked(count).mockResolvedValue(0);
    const vm = await runFieldUsage(config, 'dev', 'Account', { population: true });

    expect(vm.notes.some((n) => n.includes('no records at all'))).toBe(true);
  });

  it('maps a describe nillable:false to required', async () => {
    vi.mocked(describeSObject).mockResolvedValue({
      org: 'dev',
      name: 'Account',
      fields: [
        { name: 'Req__c', label: 'Req', type: 'string', custom: true, nillable: false, unique: false },
      ],
    });
    routeQueries([[/FROM CustomField/, [{ Id: '00N9', DeveloperName: 'Req' }]]]);
    vi.mocked(count).mockResolvedValue(0);

    const vm = await runFieldUsage(config, 'dev', 'Account', { population: true });
    expect(vm.rows.find((r) => r.name === 'Req__c').keepReason).toBe('required');
  });
});
