/**
 * The last step before a member is listed as deleted, on its own: what it does
 * when the Salesforce library cannot read the head ref, how names are compared,
 * and the one line a person reads for each member that is kept.
 */
import { describe, it, expect } from 'vitest';
import { createNameKeys, decideDeletions, formatNotDeleted, notDeletedReport } from '../../src/lib/deletion-safeguard.js';
import { createSourceResolver, readSourceComponents } from '../../src/lib/metadata-registry.js';

const SRC = 'force-app/main/default';
const nothingIgnored = { denies: () => false };

/** The candidates a change makes by removing `removed`, read as the mapper reads them. */
function candidatesOf(removed) {
  const base = createSourceResolver(removed);
  return removed.flatMap((file) => {
    const found = base.resolve(file);
    return found ? [{ ...found, file }] : [];
  });
}

function decide(removed, headFiles, more = {}) {
  return decideDeletions(candidatesOf(removed), {
    head: createSourceResolver(headFiles),
    headFiles,
    forceIgnore: nothingIgnored,
    keys: createNameKeys(),
    ...more,
  });
}

describe('decideDeletions', () => {
  const gone = [`${SRC}/classes/Gone.cls`, `${SRC}/classes/Gone.cls-meta.xml`, `${SRC}/lwc/card/card.js`, `${SRC}/lwc/card/card.js-meta.xml`];

  it('U011: a component with no trace at the head ref is listed as deleted, with nothing held', () => {
    expect(decide(gone, [`${SRC}/classes/Other.cls`, `${SRC}/classes/Other.cls-meta.xml`])).toEqual({
      deleted: [
        { type: 'ApexClass', member: 'Gone' },
        { type: 'LightningComponentBundle', member: 'card' },
      ],
      notDeleted: [],
    });
  });

  it('U011: when the library cannot read the head ref, nothing is listed as deleted and each member says why', () => {
    const read = () => {
      throw new Error('the registry is broken\nat line 2');
    };

    const result = decide(gone, [`${SRC}/classes/Other.cls`], { read });

    const reason = 'the Salesforce library could not read the source at the head ref: the registry is broken';
    expect(result).toEqual({
      deleted: [],
      notDeleted: [
        { type: 'ApexClass', member: 'Gone', code: 'head-unreadable', reason, path: null },
        { type: 'LightningComponentBundle', member: 'card', code: 'head-unreadable', reason, path: null },
      ],
    });
  });

  it('I153: when a package directory could not be listed, nothing is listed as deleted and each member says why', () => {
    const unlisted = ['git cannot list the package directory "../shared" at HEAD', 'git lists no file in the package directory "../gone" at HEAD'];

    const result = decide(gone, [`${SRC}/classes/Other.cls`, `${SRC}/classes/Other.cls-meta.xml`], { unlisted });

    const reason =
      'git cannot list the package directory "../shared" at HEAD, and git lists no file in the package directory "../gone" at HEAD, so whether it still holds this component is not known';
    expect(result).toEqual({
      deleted: [],
      notDeleted: [
        { type: 'ApexClass', member: 'Gone', code: 'source-unlisted', reason, path: null },
        { type: 'LightningComponentBundle', member: 'card', code: 'source-unlisted', reason, path: null },
      ],
    });
    expect(decide(gone, [`${SRC}/classes/Other.cls`], { unlisted: [] }).notDeleted).toEqual([]);
  });

  it('U011: a file the library cannot place, with the path of a removed file, leaves the name undecided', () => {
    const result = decide(gone, [`force-app/attic/card/card.js`]);

    expect(result.deleted).toEqual([{ type: 'ApexClass', member: 'Gone' }]);
    expect(result.notDeleted).toHaveLength(1);
    expect(result.notDeleted[0]).toMatchObject({
      type: 'LightningComponentBundle',
      member: 'card',
      code: 'name-undecided',
      path: 'force-app/attic/card/card.js',
    });
    expect(result.notDeleted[0].reason).toMatch(
      /^its name cannot be decided: force-app\/attic\/card\/card\.js has the path of the removed force-app\/main\/default\/lwc\/card\/card\.js, and the Salesforce library cannot place it/,
    );
    expect(result.notDeleted[0].reason).not.toContain('\n');
  });

  it('U011: a file the library reads as a component of another type holds nothing back', () => {
    const head = [`${SRC}/staticresources/card.resource-meta.xml`, `${SRC}/staticresources/card/card.js`];

    expect(decide(gone, head).notDeleted).toEqual([]);
  });

  it('U011: a parent is kept by a child the library still finds, and a folder by a member', () => {
    const removed = [`${SRC}/objects/Parcel__c/Parcel__c.object-meta.xml`, `${SRC}/reports/Sales.reportFolder-meta.xml`];
    const head = [`${SRC}/objects/Parcel__c/fields/Weight__c.field-meta.xml`, `${SRC}/reports/Sales/Pipeline.report-meta.xml`];

    expect(decide(removed, head)).toEqual({
      deleted: [],
      notDeleted: [
        {
          type: 'CustomObject',
          member: 'Parcel__c',
          code: 'child-in-source',
          reason: `its CustomField Parcel__c.Weight__c is still in the source at ${head[0]}`,
          path: head[0],
        },
        {
          type: 'Report',
          member: 'Sales/',
          code: 'folder-in-use',
          reason: `the folder still holds Report:Sales/Pipeline at ${head[1]}`,
          path: head[1],
        },
      ],
    });
  });

  it('U011: files in a bundle folder the change emptied hold back every candidate but the bundle of that folder: found by the library, read file by file, or by their path', () => {
    const pack = `${SRC}/staticresources/pack`;
    const removed = [`${pack}.resource-meta.xml`, `${pack}/a.js`, `${SRC}/lwc/tile/tile.js`, `${SRC}/lwc/tile/tile.js-meta.xml`];
    const headFiles = [`${pack}/lwc/tile/tile.js`, `${pack}/lwc/tile/tile.js-meta.xml`];
    const forceIgnore = { denies: (filePath) => filePath.startsWith(`${pack}/`) };
    const tile = { type: 'LightningComponentBundle', member: 'tile' };
    const nothing = { found: [], unreadable: [], undecided: [] };
    const noFile = { resolve: () => null, problem: () => null };
    const withoutTails = candidatesOf(removed).map((c) => ({ ...c, tail: undefined }));
    const context = { head: createSourceResolver(headFiles), headFiles, forceIgnore, keys: createNameKeys() };

    const asRead = decide(removed, headFiles, { forceIgnore });
    expect(asRead.deleted).toEqual([{ type: 'StaticResource', member: 'pack' }]);
    expect(asRead.notDeleted).toEqual([
      {
        ...tile,
        code: 'in-source-not-deployed',
        reason: `still in the source at ${headFiles[0]}, which is not deployed (.forceignore or __tests__)`,
        path: headFiles[0],
      },
    ]);

    const found = [
      { ...tile, folder: false, path: headFiles[1], parent: null },
      { type: 'StaticResource', member: 'pack', folder: false, path: pack, parent: null },
    ];
    const byLibrary = decideDeletions(withoutTails, { ...context, head: noFile, read: () => ({ ...nothing, found }) });
    const fileByFile = decideDeletions(withoutTails, { ...context, read: () => nothing });
    const byPath = decideDeletions(candidatesOf(removed), { ...context, head: noFile, read: () => nothing });
    for (const [question, result, code] of [
      ['library', byLibrary, 'in-source-not-deployed'],
      ['file by file', fileByFile, 'in-source-not-deployed'],
      ['path', byPath, 'name-undecided'],
    ]) {
      expect(result.deleted, question).toEqual([{ type: 'StaticResource', member: 'pack' }]);
      expect(result.notDeleted, question).toEqual([expect.objectContaining({ ...tile, code })]);
    }
  });
});

describe('createNameKeys', () => {
  it('U011: compares names without case, URL-encoding or Unicode form', () => {
    const { nameKey, memberKey } = createNameKeys();
    expect(nameKey('Account-Sales %28EU%29')).toBe(nameKey('account-sales (eu)'));
    expect(nameKey('Cafe\u0301')).toBe(nameKey('caf\u00e9'));
    expect(nameKey('100% done')).toBe('100% done');
    expect(memberKey('ApexClass', 'Billing')).toBe(memberKey('ApexClass', 'billing'));
    expect(memberKey('ApexClass', 'Billing')).not.toBe(memberKey('ApexTrigger', 'Billing'));
  });

  it('U011: drops the namespace prefix of the project wherever it stands in a name, and no other', () => {
    const { nameKey } = createNameKeys('acme');
    expect(nameKey('acme__Parcel__c.acme__Weight__c')).toBe('parcel__c.weight__c');
    expect(nameKey('Parcel__c-acme__Parcel Layout')).toBe('parcel__c-parcel layout');
    expect(nameKey('Sales/acme__Pipeline')).toBe('sales/pipeline');
    expect(nameKey('other__Parcel__c')).toBe('other__parcel__c');
    expect(nameKey('Macme__Parcel__c')).toBe('macme__parcel__c');
    expect(createNameKeys('a.b').nameKey('a.b__X')).toBe('a.b__x');
    expect(createNameKeys(undefined).nameKey('acme__X')).toBe('acme__x');
  });
});

describe('readSourceComponents', () => {
  it('U011: finds components and their children as a deploy reads the directories', () => {
    const { found, unreadable, undecided } = readSourceComponents([
      `${SRC}/classes/Billing.cls`,
      `${SRC}/classes/Billing.cls-meta.xml`,
      `${SRC}/objects/Crate__c/Crate__c.object-meta.xml`,
      `${SRC}/objects/Crate__c/fields/Size__c.field-meta.xml`,
      `${SRC}/objects/billing/Parcel__c/Parcel__c.object-meta.xml`,
      `${SRC}/objects/billing/Parcel__c/fields/Weight__c.field-meta.xml`,
    ]);

    expect(unreadable).toEqual([]);
    expect(undecided).toEqual([]);
    expect(found.map((c) => `${c.type}:${c.member}`).sort()).toEqual([
      'ApexClass:Billing',
      'CustomField:Crate__c.Size__c',
      'CustomField:Parcel__c.Weight__c',
      'CustomObject:Crate__c',
      'CustomObject:Parcel__c',
    ]);
    expect(found.find((c) => c.member === 'Parcel__c.Weight__c').parent).toEqual({ type: 'CustomObject', member: 'Parcel__c' });
  });

  it('U011: a parent outside its type folder, whose children the library cannot tell, is named instead of asked', () => {
    const { found, undecided } = readSourceComponents([
      'force-app/parked/Parcel__c/Parcel__c.object-meta.xml',
      'force-app/parked/Parcel__c/fields/Weight__c.field-meta.xml',
      `${SRC}/classes/Billing.cls`,
      `${SRC}/classes/Billing.cls-meta.xml`,
    ]);

    expect(found.map((c) => `${c.type}:${c.member}`).sort()).toEqual(['ApexClass:Billing', 'CustomObject:Parcel__c']);
    expect(undecided).toEqual([
      {
        type: 'CustomObject',
        member: 'Parcel__c',
        path: 'force-app/parked/Parcel__c/Parcel__c.object-meta.xml',
        message: 'it reads everything under force-app as part of it',
      },
    ]);
  });

  it('U011: a directory the library fails on is named, and the rest is still found', () => {
    const { found, unreadable } = readSourceComponents([
      `${SRC}/classes/Half.cls-meta.xml`,
      `${SRC}/triggers/OnParcel.trigger`,
      `${SRC}/triggers/OnParcel.trigger-meta.xml`,
    ]);

    expect(found.map((c) => `${c.type}:${c.member}`)).toEqual(['ApexTrigger:OnParcel']);
    expect(unreadable.length).toBeGreaterThan(0);
    expect(unreadable[0].message).not.toContain('\n');
  });
});

describe('the report of what was not deleted', () => {
  const held = { type: 'ApexClass', member: 'Parked', code: 'in-source', reason: 'still in the source at classes/archive/Parked.cls', path: 'classes/archive/Parked.cls' };

  it('U011: one line per member, under a heading that counts them, and nothing when there is none', () => {
    expect(notDeletedReport([held, { ...held, member: 'Other' }])).toEqual([
      '2 removed component(s) not listed as deleted, because the source may still hold them:',
      '  - ApexClass:Parked: still in the source at classes/archive/Parked.cls',
      '  - ApexClass:Other: still in the source at classes/archive/Parked.cls',
    ]);
    expect(notDeletedReport([])).toEqual([]);
    expect(notDeletedReport()).toEqual([]);
  });

  it('U011: a name with a line break or a tab still makes one line', () => {
    const line = formatNotDeleted({ type: 'Layout', member: 'Account-a\tb\nc', reason: 'still in the source at layouts/Account-a\tb\nc.layout-meta.xml' });

    expect(line).toBe('Layout:Account-a\\tb\\nc: still in the source at layouts/Account-a\\tb\\nc.layout-meta.xml');
  });
});
