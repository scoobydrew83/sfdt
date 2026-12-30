import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('execa', () => ({ execa: vi.fn() }));
vi.mock('../../src/lib/source-inventory.js', () => ({
  buildSourceInventory: vi.fn(),
}));

import path from 'path';
import { execa } from 'execa';
import { buildSourceInventory } from '../../src/lib/source-inventory.js';
import { fetchInventory, fetchOrgInventory, fetchLocalInventory } from '../../src/lib/org-inventory.js';

const BASE_CONFIG = {
  _projectRoot: '/project',
  defaultSourcePath: 'force-app/main/default',
};

beforeEach(() => vi.resetAllMocks());

describe('fetchOrgInventory', () => {
  it('returns a Map with member Sets per type', async () => {
    execa.mockResolvedValueOnce({
      stdout: JSON.stringify({
        status: 0,
        result: {
          metadataObjects: [
            { xmlName: 'ApexClass' },
            { xmlName: 'Flow' },
          ],
        },
      }),
    });
    execa.mockResolvedValueOnce({
      stdout: JSON.stringify({
        status: 0,
        result: [{ fullName: 'MyClass' }, { fullName: 'OtherClass' }],
      }),
    });
    execa.mockResolvedValueOnce({
      stdout: JSON.stringify({ status: 0, result: [] }),
    });

    const map = await fetchOrgInventory('dev', BASE_CONFIG);

    expect(map.get('ApexClass')).toEqual(new Set(['MyClass', 'OtherClass']));
    expect(map.has('Flow')).toBe(false);
  });

  it('ignores types that return empty results', async () => {
    execa.mockResolvedValueOnce({
      stdout: JSON.stringify({
        status: 0,
        result: { metadataObjects: [{ xmlName: 'CustomObject' }] },
      }),
    });
    execa.mockResolvedValueOnce({
      stdout: JSON.stringify({ status: 0, result: [] }),
    });

    const map = await fetchOrgInventory('dev', BASE_CONFIG);
    expect(map.size).toBe(0);
  });
});

describe('fetchOrgInventory and the types it could not list', () => {
  const list = (options) => {
    execa.mockImplementation(async (_bin, args) => {
      const type = args[args.indexOf('--metadata-type') + 1];
      if (type !== 'ApexClass') throw new Error('not listable');
      return { stdout: JSON.stringify({ status: 0, result: [{ fullName: 'One' }] }) };
    });
    return fetchOrgInventory('dev', null, { metadataTypes: ['ApexClass', 'Layout'], ...options });
  };

  it('U159: a caller that asks is told, and told how many were asked for; the others get the Map and the printed warning', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const onUnlisted = vi.fn();
    const told = await list({ onUnlisted });
    expect(onUnlisted.mock.calls).toEqual([[{ types: ['Layout'], total: 2, message: 'could not list 1 metadata type(s) from dev: Layout', failed: ['Layout'], unlistable: [], folders: [] }]]);
    expect(warn).not.toHaveBeenCalled();

    expect(await list()).toEqual(told);
    expect(warn).toHaveBeenCalledWith('Warning: could not list 1 metadata type(s) from dev: Layout. Inventory may be incomplete.');
    warn.mockRestore();
  });
});

describe('fetchLocalInventory', () => {
  it('returns the registry-backed inventory of the default source path', async () => {
    const inventory = new Map([
      ['ApexClass', new Set(['MyClass', 'OtherClass'])],
      ['Flow', new Set(['MyFlow'])],
    ]);
    buildSourceInventory.mockResolvedValue({ inventory, unmapped: [] });

    const map = await fetchLocalInventory(BASE_CONFIG);

    expect(map).toBe(inventory);
    expect(buildSourceInventory).toHaveBeenCalledWith(
      path.join('/project', 'force-app/main/default'),
      { projectRoot: '/project' },
    );
  });

  it('leaves files with no metadata type out of the inventory', async () => {
    buildSourceInventory.mockResolvedValue({ inventory: new Map(), unmapped: ['force-app/main/default/unknown/file.xml'] });

    const map = await fetchLocalInventory(BASE_CONFIG);
    expect(map.size).toBe(0);
  });
});

describe('fetchInventory', () => {
  it('calls fetchLocalInventory when source is "local"', async () => {
    buildSourceInventory.mockResolvedValue({ inventory: new Map(), unmapped: [] });
    const map = await fetchInventory('local', BASE_CONFIG);
    expect(map instanceof Map).toBe(true);
    expect(execa).not.toHaveBeenCalled();
  });

  it('calls fetchOrgInventory when source is an org alias', async () => {
    execa.mockResolvedValueOnce({
      stdout: JSON.stringify({ status: 0, result: { metadataObjects: [] } }),
    });
    const map = await fetchInventory('prod', BASE_CONFIG);
    expect(map instanceof Map).toBe(true);
    expect(execa).toHaveBeenCalledWith(
      'sf',
      expect.arrayContaining(['org', 'list', 'metadata-types']),
    );
  });
});

describe('fetchOrgInventory metadataTypes filter', () => {
  it('skips listMetadataTypes when metadataTypes is provided', async () => {
    execa.mockResolvedValueOnce({
      stdout: JSON.stringify({ status: 0, result: [{ fullName: 'MyClass' }] }),
    });
    execa.mockResolvedValueOnce({
      stdout: JSON.stringify({ status: 0, result: [{ fullName: 'Widget__c' }] }),
    });

    const map = await fetchOrgInventory('dev', null, {
      metadataTypes: ['ApexClass', 'CustomObject'],
    });

    expect(map.get('ApexClass')).toEqual(new Set(['MyClass']));
    expect(map.get('CustomObject')).toEqual(new Set(['Widget__c']));
    expect(execa).toHaveBeenCalledTimes(2);
    for (const call of execa.mock.calls) {
      expect(call[1]).not.toContain('metadata-types');
    }
  });

  it('falls back to listMetadataTypes when metadataTypes is an empty array', async () => {
    execa.mockResolvedValueOnce({
      stdout: JSON.stringify({
        status: 0,
        result: { metadataObjects: [{ xmlName: 'ApexClass' }] },
      }),
    });
    execa.mockResolvedValueOnce({
      stdout: JSON.stringify({ status: 0, result: [{ fullName: 'MyClass' }] }),
    });

    const map = await fetchOrgInventory('dev', null, { metadataTypes: [] });
    expect(map.get('ApexClass')).toEqual(new Set(['MyClass']));
    expect(execa.mock.calls[0][1]).toContain('metadata-types');
  });
});

describe('fetchOrgInventory withDates mode', () => {
  it('returns Map<type, Map<name, lastModifiedDate>> when withDates is true', async () => {
    execa.mockResolvedValueOnce({
      stdout: JSON.stringify({ status: 0, result: { metadataObjects: [{ xmlName: 'ApexClass' }] } }),
    });
    execa.mockResolvedValueOnce({
      stdout: JSON.stringify({ status: 0, result: [{ fullName: 'MyClass', lastModifiedDate: '2026-04-01T00:00:00.000Z' }] }),
    });

    const map = await fetchOrgInventory('dev', null, { withDates: true });
    expect(map.get('ApexClass')).toBeInstanceOf(Map);
    expect(map.get('ApexClass').get('MyClass')).toBe('2026-04-01T00:00:00.000Z');
  });

  it('still returns Map<type, Set<name>> by default (no regression)', async () => {
    execa.mockResolvedValueOnce({
      stdout: JSON.stringify({ status: 0, result: { metadataObjects: [{ xmlName: 'ApexClass' }] } }),
    });
    execa.mockResolvedValueOnce({
      stdout: JSON.stringify({ status: 0, result: [{ fullName: 'MyClass', lastModifiedDate: '2026-04-01T00:00:00.000Z' }] }),
    });

    const map = await fetchOrgInventory('dev', BASE_CONFIG);
    expect(map.get('ApexClass')).toBeInstanceOf(Set);
    expect(map.get('ApexClass').has('MyClass')).toBe(true);
  });
});

describe('the warning about types that could not be listed', () => {
  it('a line break in a type name or org alias cannot forge a log line', async () => {
    execa.mockResolvedValueOnce({ stdout: JSON.stringify({ result: { metadataObjects: [{ xmlName: 'Bad\r\nType' }] } }) });
    execa.mockRejectedValueOnce(new Error('not listable'));
    const onUnlisted = vi.fn();
    await fetchOrgInventory('dev\nforged', BASE_CONFIG, { onUnlisted });
    expect(onUnlisted.mock.calls[0][0].message).not.toMatch(/[\r\n]/);
  });
});
