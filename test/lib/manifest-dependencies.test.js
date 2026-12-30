import { describe, it, expect, vi } from 'vitest';
import { checkManifestDependencies, DEPENDENCY_ROW_CAP } from '../../src/lib/manifest-dependencies.js';

const manifest = (types) => `<Package>${Object.entries(types)
  .map(([name, members]) => `<types>${members.map((m) => `<members>${m}</members>`).join('')}<name>${name}</name></types>`)
  .join('')}</Package>`;

const edge = (from, toType, toName, toId = `ref-${toName}`, namespace = null) => ({
  MetadataComponentId: from,
  RefMetadataComponentId: toId,
  RefMetadataComponentName: toName,
  RefMetadataComponentNamespace: namespace,
  RefMetadataComponentType: toType,
});

const askedFor = (soql) => soql.match(/ IN \((.*)\)/)?.[1].split(',').map((v) => v.slice(1, -1));

function fakeOrg({ classes = {}, fields = [], flows = [], edges = [] }) {
  return vi.fn(async (soql) => {
    if (/WHERE.*\bMetadataComponentName\b/.test(soql)) throw new Error('MetadataComponentName is unknown.');
    const asked = askedFor(soql);
    const wanted = (value) => !asked || asked.includes(value);
    if (soql.includes('FROM MetadataComponentDependency')) {
      return edges.filter((e) => wanted(e.MetadataComponentId)).slice(0, DEPENDENCY_ROW_CAP);
    }
    if (soql.includes('FROM CustomField')) return fields.filter((f) => wanted(f.Id) || wanted(f.DeveloperName));
    if (soql.includes('FROM FlowDefinition')) return flows.filter((f) => wanted(f.DeveloperName));
    return Object.entries(classes).filter(([name]) => wanted(name)).map(([Name, Id]) => ({ Id, Name }));
  });
}

const REGION = { Id: '00N1', DeveloperName: 'Region', EntityDefinition: { QualifiedApiName: 'Order__c' } };

describe('checkManifestDependencies', () => {
  it('I205: lists what the manifest uses and does not hold, without filtering on a component name', async () => {
    const org = fakeOrg({
      classes: { Caller: '01p1', Helper: '01p2' },
      fields: [REGION],
      edges: [
        edge('01p1', 'ApexClass', 'Helper', '01p2'),
        edge('01p1', 'ApexClass', 'Absent'),
        edge('01p2', 'ApexClass', 'Absent'),
        edge('01p1', 'CustomField', 'Region', '00N1'),
        edge('01p1', 'StandardEntity', 'Account'),
        edge('01p1', 'ApexClass', 'Managed', 'm1', 'pkg'),
      ],
    });
    const r = await checkManifestDependencies(manifest({ ApexClass: ['Caller', 'Helper'] }), org);
    expect(r.status).toBe('warn');
    expect(r.missing).toEqual([
      { name: 'Absent', type: 'ApexClass', referencedBy: ['Caller', 'Helper'] },
      { name: 'Order__c.Region__c', type: 'CustomField', referencedBy: ['Caller'] },
    ]);
  });

  it('I205: counts a field as held through itself or its object, and an object with or without its suffix', async () => {
    const org = fakeOrg({
      classes: { Caller: '01p1' },
      fields: [REGION],
      edges: [edge('01p1', 'CustomField', 'Region', '00N1'), edge('01p1', 'CustomObject', 'Order')],
    });
    const byObject = manifest({ ApexClass: ['Caller'], CustomObject: ['Order__c'] });
    const byField = manifest({ ApexClass: ['Caller'], CustomObject: ['Order__c'], CustomField: ['Order__c.Region__c'] });
    expect((await checkManifestDependencies(byObject, org)).missing).toEqual([]);
    expect((await checkManifestDependencies(byField, org)).status).toBe('pass');
  });

  it('I205: follows a flow through its version ids', async () => {
    const org = fakeOrg({
      flows: [{ Id: '3001', DeveloperName: 'My_Flow', ActiveVersionId: '3011', LatestVersionId: '3012' }],
      edges: [edge('3011', 'ApexClass', 'Action'), edge('3012', 'ApexClass', 'Action')],
    });
    const r = await checkManifestDependencies(manifest({ Flow: ['My_Flow'] }), org);
    expect(r.missing).toEqual([{ name: 'Action', type: 'ApexClass', referencedBy: ['My_Flow'] }]);
  });

  it('I205: a wildcard covers every component of its type', async () => {
    const org = fakeOrg({ classes: { A: '01p1', B: '01p2' }, edges: [edge('01p1', 'ApexClass', 'B', '01p2')] });
    expect(await checkManifestDependencies(manifest({ ApexClass: ['*'] }), org)).toMatchObject({ status: 'pass', missing: [] });
  });

  it('I205: a wildcard for objects covers the fields of custom objects, not those of standard ones', async () => {
    const org = fakeOrg({
      classes: { Caller: '01p1' },
      fields: [REGION, { Id: '00N2', DeveloperName: 'Tier', EntityDefinition: { QualifiedApiName: 'Account' } }],
      edges: [edge('01p1', 'CustomField', 'Region', '00N1'), edge('01p1', 'CustomField', 'Tier', '00N2')],
    });
    const r = await checkManifestDependencies(manifest({ ApexClass: ['*'], CustomObject: ['*'] }), org);
    expect(r.missing).toEqual([{ name: 'Account.Tier__c', type: 'CustomField', referencedBy: ['Caller'] }]);
  });

  it.each(['CustomLabels', '*'])('I205: the labels file as a whole, named %s, covers every label', async (member) => {
    const org = fakeOrg({ classes: { Caller: '01p1' }, edges: [edge('01p1', 'CustomLabel', 'Greeting')] });
    expect((await checkManifestDependencies(manifest({ ApexClass: ['Caller'], CustomLabels: [member] }), org)).missing).toEqual([]);
    expect((await checkManifestDependencies(manifest({ ApexClass: ['Caller'] }), org)).missing).toHaveLength(1);
  });

  it('I205: says what was not checked instead of passing', async () => {
    const r = await checkManifestDependencies(manifest({ ApexClass: ['BrandNew'], Layout: ['X'] }), fakeOrg({}));
    expect(r.status).toBe('warn');
    expect(r.notes.join('\n')).toMatch(/does not have them yet: 1 component\(s\) \(BrandNew\)/);
    expect(r.notes.join('\n')).toMatch(/what these types use: Layout/);
    expect(r.notes.join('\n')).toMatch(/reports/);
  });

  it('I205: splits a query that comes back full, and says so when one component alone fills it', async () => {
    const many = (from, count) => Array.from({ length: count }, (_, i) => edge(from, 'ApexClass', `${from}-${i}`));
    const xml = manifest({ ApexClass: ['A', 'B'] });
    const classes = { A: '01p1', B: '01p2' };
    const split = await checkManifestDependencies(xml, fakeOrg({ classes, edges: [...many('01p1', 1500), ...many('01p2', 1500)] }));
    expect(split.missing).toHaveLength(3000);
    expect(split.notes.join()).not.toMatch(/Incomplete/);
    const full = await checkManifestDependencies(xml, fakeOrg({ classes, edges: many('01p1', 2500) }));
    expect(full.notes.join()).toMatch(/Incomplete/);
  });

  it('I205: asks in parts for a large manifest', async () => {
    const names = Array.from({ length: 1000 }, (_, i) => `AClassWithALongName${i}`);
    const org = fakeOrg({ classes: Object.fromEntries(names.map((n, i) => [n, `01p${i}`])) });
    expect((await checkManifestDependencies(manifest({ ApexClass: names }), org)).status).toBe('pass');
    for (const [soql] of org.mock.calls) expect(soql.length).toBeLessThan(8000);
  });
});
