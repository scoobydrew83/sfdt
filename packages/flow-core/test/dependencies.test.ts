import { readFileSync } from 'node:fs';
import { describe, it, expect } from 'vitest';
import {
  escapeSoql,
  METADATA_TYPES,
  METADATA_TYPE_REGISTRY,
  GRAPH_SOURCE_TYPES,
  resolveQueryFor,
  referencesQuery,
  referencedByQuery,
  neighborsQuery,
  groupByType,
} from '../src/dependencies.js';

describe('escapeSoql', () => {
  it('escapes single-quotes and backslashes', () => {
    expect(escapeSoql("O'Brien")).toBe("O\\'Brien");
    expect(escapeSoql('a\\b')).toBe('a\\\\b');
  });
});

describe('resolveQueryFor', () => {
  it('keys Apex types on Name and Flow/LWC/CustomField on DeveloperName', () => {
    expect(resolveQueryFor('ApexClass', 'AccountSvc')).toBe(
      "SELECT Id FROM ApexClass WHERE Name='AccountSvc'",
    );
    expect(resolveQueryFor('Flow', 'My_Flow')).toBe(
      "SELECT Id FROM FlowDefinition WHERE DeveloperName='My_Flow'",
    );
  });
  it('escapes the name and throws on unsupported types', () => {
    expect(resolveQueryFor('ApexClass', "x'y")).toContain("Name='x\\'y'");
    expect(() => resolveQueryFor('Nope', 'x')).toThrow(/Unsupported/);
  });
  it('exposes the picker order', () => {
    expect(METADATA_TYPES).toContain('ApexClass');
    expect(METADATA_TYPES).toContain('LightningComponentBundle');
  });
});

describe('reference queries', () => {
  it('build the two MetadataComponentDependency directions with the Id', () => {
    expect(referencesQuery('01p000000000001')).toContain("MetadataComponentId = '01p000000000001'");
    expect(referencedByQuery('01p000000000001')).toContain("RefMetadataComponentId = '01p000000000001'");
  });
});

describe('neighborsQuery', () => {
  it('references direction selects the ref Id and applies LIMIT cap+1', () => {
    const q = neighborsQuery('01p000000000001', 'references', 50);
    expect(q).toContain('RefMetadataComponentId');
    expect(q).toContain("MetadataComponentId = '01p000000000001'");
    expect(q).toContain('LIMIT 51');
  });
  it('referencedBy direction selects the source Id and applies LIMIT cap+1', () => {
    const q = neighborsQuery('01p000000000001', 'referencedBy', 10);
    expect(q).toMatch(/SELECT MetadataComponentId,/);
    expect(q).toContain("RefMetadataComponentId = '01p000000000001'");
    expect(q).toContain('LIMIT 11');
  });
  it('escapes the id', () => {
    expect(neighborsQuery("x'y", 'references', 5)).toContain("MetadataComponentId = 'x\\'y'");
  });
});

describe('groupByType', () => {
  it('collapses rows into per-type groups sorted by type then name', () => {
    const groups = groupByType(
      [
        { RefMetadataComponentName: 'Zeta', RefMetadataComponentType: 'ApexClass' },
        { RefMetadataComponentName: 'Alpha', RefMetadataComponentType: 'ApexClass' },
        { RefMetadataComponentName: 'Beta', RefMetadataComponentType: 'Flow' },
      ],
      'RefMetadataComponentName',
      'RefMetadataComponentType',
    );
    expect(groups).toEqual([
      { type: 'ApexClass', names: ['Alpha', 'Zeta'] },
      { type: 'Flow', names: ['Beta'] },
    ]);
  });
});

describe('METADATA_TYPE_REGISTRY', () => {
  it('resolves the two newly-added CLI types', () => {
    expect(resolveQueryFor('ApexComponent', 'MyCmp')).toBe(
      "SELECT Id FROM ApexComponent WHERE Name='MyCmp'",
    );
    expect(resolveQueryFor('AuraDefinitionBundle', 'MyAura')).toBe(
      "SELECT Id FROM AuraDefinitionBundle WHERE DeveloperName='MyAura'",
    );
  });

  it('keeps CustomField CLI-resolvable but never CustomObject', () => {
    expect(METADATA_TYPES).toContain('CustomField');
    expect(METADATA_TYPES).not.toContain('CustomObject');
  });

  it('the MetadataType union names exactly the types the registry can resolve', () => {
    const source = readFileSync(new URL('../src/dependencies.ts', import.meta.url), 'utf8');
    const union = /export type MetadataType =([^;]*);/.exec(source)![1]!.match(/'\w+'/g)!.map((t) => t.slice(1, -1));
    expect(union.sort()).toEqual([...METADATA_TYPES].sort());
  });

  it('exposes all 9 graph source types with labels', () => {
    const types = GRAPH_SOURCE_TYPES.map((t) => t.type);
    expect(types).toEqual([
      'ApexClass', 'ApexTrigger', 'ApexPage', 'ApexComponent', 'Flow',
      'LightningComponentBundle', 'AuraDefinitionBundle', 'CustomObject', 'CustomField',
    ]);
    expect(GRAPH_SOURCE_TYPES.find((t) => t.type === 'LightningComponentBundle')?.label).toBe('LWC');
  });

  it('defaults the 7 code types on and objects/fields off', () => {
    const on = GRAPH_SOURCE_TYPES.filter((t) => t.graphDefaultOn).map((t) => t.type);
    expect(on).toEqual([
      'ApexClass', 'ApexTrigger', 'ApexPage', 'ApexComponent', 'Flow',
      'LightningComponentBundle', 'AuraDefinitionBundle',
    ]);
    expect(GRAPH_SOURCE_TYPES.find((t) => t.type === 'CustomObject')?.graphDefaultOn).toBe(false);
    expect(GRAPH_SOURCE_TYPES.find((t) => t.type === 'CustomField')?.graphDefaultOn).toBe(false);
  });
});
