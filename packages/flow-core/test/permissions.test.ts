import { describe, it, expect } from 'vitest';
import {
  objectPermissionsQuery,
  fieldPermissionsQuery,
  userAssignmentsQuery,
  groupComponentsQuery,
  unqualifyField,
  grantFromFlags,
  maxGrant,
  unionObjectGrants,
  parentFromRow,
  buildPermissionMatrix,
  MUTING_NOTE,
  NO_OBJECT_GRANT,
  type PermissionQueries,
} from '../src/permissions.js';
import { describeFinding } from '../src/health-findings.js';

function fakeQueries(handlers: Array<[RegExp, unknown[] | Error]>): PermissionQueries & { seen: string[] } {
  const seen: string[] = [];
  return {
    seen,
    async query<T>(soql: string): Promise<{ records: T[] }> {
      seen.push(soql);
      for (const [pattern, response] of handlers) {
        if (pattern.test(soql)) {
          if (response instanceof Error) throw response;
          return { records: response as T[] };
        }
      }
      return { records: [] };
    },
  };
}

const profileRow = (id: string, name: string, extra: Record<string, unknown> = {}) => ({
  ParentId: id,
  Parent: { IsOwnedByProfile: true, Label: 'X00e-internal', Profile: { Name: name } },
  ...extra,
});

const permsetRow = (id: string, label: string, extra: Record<string, unknown> = {}) => ({
  ParentId: id,
  Parent: { IsOwnedByProfile: false, Label: label },
  ...extra,
});

describe('query builders', () => {
  it('scope every query to ONE object', () => {
    expect(objectPermissionsQuery('Account')).toContain("WHERE SobjectType = 'Account'");
    expect(fieldPermissionsQuery('Account')).toContain("WHERE SobjectType = 'Account'");
  });

  it('select the parent axis the existing audit checks drop', () => {
    for (const q of [objectPermissionsQuery('Account'), fieldPermissionsQuery('Account')]) {
      expect(q).toContain('ParentId');
      expect(q).toContain('Parent.IsOwnedByProfile');
    }
    expect(objectPermissionsQuery('Account')).toContain('PermissionsEdit');
  });

  it('escape the object name', () => {
    expect(fieldPermissionsQuery("Acc'ount")).toContain("\\'");
    expect(userAssignmentsQuery("o'brien@x.com")).toContain("\\'");
    expect(groupComponentsQuery(["0PG'1"])).toContain("\\'");
  });
});

describe('the fold', () => {
  it('treats edit as implying read', () => {
    expect(grantFromFlags(false, true)).toBe('edit');
    expect(grantFromFlags(true, false)).toBe('read');
    expect(grantFromFlags(false, false)).toBe('none');
  });

  it('accepts the string booleans a JSON envelope may carry', () => {
    expect(grantFromFlags('true', 'false')).toBe('read');
  });

  it('takes the stronger of two grants', () => {
    expect(maxGrant('read', 'edit')).toBe('edit');
    expect(maxGrant('edit', 'none')).toBe('edit');
    expect(maxGrant('none', 'none')).toBe('none');
  });

  it('unions object grants across parents', () => {
    const a = { ...NO_OBJECT_GRANT, read: true };
    const b = { ...NO_OBJECT_GRANT, edit: true, delete: true };
    expect(unionObjectGrants([a, b])).toMatchObject({ read: true, edit: true, delete: true, create: false });
    expect(unionObjectGrants([])).toEqual(NO_OBJECT_GRANT);
  });

  it('unqualifies the Field column', () => {
    expect(unqualifyField('Account.Region__c')).toBe('Region__c');
    expect(unqualifyField('Region__c')).toBe('Region__c');
  });
});

describe('parentFromRow', () => {
  it("uses a profile's NAME, not its implicit permission set's internal label", () => {
    expect(parentFromRow(profileRow('0PS1', 'System Administrator'))).toEqual({
      id: '0PS1',
      label: 'System Administrator',
      isProfile: true,
    });
  });

  it('uses the label for a real permission set', () => {
    expect(parentFromRow(permsetRow('0PS2', 'Sales Ops'))).toMatchObject({
      label: 'Sales Ops',
      isProfile: false,
    });
  });

  it('returns null for a row with no parent id', () => {
    expect(parentFromRow({})).toBeNull();
  });
});

describe('buildPermissionMatrix', () => {
  const OBJ = [
    profileRow('0PS1', 'System Administrator', { PermissionsRead: true, PermissionsEdit: true }),
    permsetRow('0PS2', 'Sales Ops', { PermissionsRead: true }),
  ];
  const FLD = [
    { ...profileRow('0PS1', 'System Administrator'), Field: 'Account.Region__c', PermissionsRead: true, PermissionsEdit: true },
    { ...permsetRow('0PS2', 'Sales Ops'), Field: 'Account.Region__c', PermissionsRead: true, PermissionsEdit: false },
    { ...permsetRow('0PS2', 'Sales Ops'), Field: 'Account.Secret__c', PermissionsRead: false, PermissionsEdit: false },
  ];

  it('builds a per-parent grid and the union across parents', async () => {
    const vm = await buildPermissionMatrix(
      fakeQueries([[/FROM ObjectPermissions/, OBJ], [/FROM FieldPermissions/, FLD]]),
      { object: 'Account' },
    );

    const region = vm.fields.find((f) => f.field === 'Region__c')!;
    expect(region.byParent['0PS1']).toBe('edit');
    expect(region.byParent['0PS2']).toBe('read');
    expect(region.granted).toBe('edit');

    const secret = vm.fields.find((f) => f.field === 'Secret__c')!;
    expect(secret.granted).toBe('none');
    expect(vm.objectGranted).toMatchObject({ read: true, edit: true });
  });

  it('orders profiles before permission sets, for a stable comparable grid', async () => {
    const vm = await buildPermissionMatrix(
      fakeQueries([[/FROM ObjectPermissions/, OBJ], [/FROM FieldPermissions/, FLD]]),
      { object: 'Account' },
    );
    expect(vm.parents.map((p) => p.label)).toEqual(['System Administrator', 'Sales Ops']);
  });

  it('ALWAYS carries the muting caveat', async () => {
    const vm = await buildPermissionMatrix(fakeQueries([]), { object: 'Account' });
    expect(vm.notes).toContain(MUTING_NOTE);
    expect(MUTING_NOTE).toContain('may be LESS than shown');
  });

  it('never labels any DATA "effective" — only the caveat may say the word', async () => {
    const vm = await buildPermissionMatrix(
      fakeQueries([[/FROM ObjectPermissions/, OBJ], [/FROM FieldPermissions/, FLD]]),
      { object: 'Account' },
    );
    const { notes, ...data } = vm;
    expect(JSON.stringify(data).toLowerCase()).not.toContain('effective');
    expect(notes.join(' ')).toContain('Nothing here is described as "effective"');
  });

  it('does not read an empty result as "nobody has access"', async () => {
    const vm = await buildPermissionMatrix(fakeQueries([]), { object: 'Account' });
    expect(vm.notes.some((n) => n.includes('not a statement that nobody can see'))).toBe(true);
  });

  it('narrows to a parent filter for the per-user path', async () => {
    const vm = await buildPermissionMatrix(
      fakeQueries([[/FROM ObjectPermissions/, OBJ], [/FROM FieldPermissions/, FLD]]),
      { object: 'Account', parentFilter: new Set(['0PS2']) },
    );
    expect(vm.parents.map((p) => p.id)).toEqual(['0PS2']);
    expect(vm.fields.find((f) => f.field === 'Region__c')!.granted).toBe('read');
  });

  it('THROWS when a query fails, rather than reporting an empty matrix', async () => {
    await expect(
      buildPermissionMatrix(fakeQueries([[/FROM FieldPermissions/, new Error('INSUFFICIENT_ACCESS')]]), {
        object: 'Account',
      }),
    ).rejects.toThrow('INSUFFICIENT_ACCESS');
  });
});

describe('describeFinding — the ordering trap', () => {
  it('renders a permission finding as a permission line, NOT as an inactive user', () => {
    const line = describeFinding({
      permission: 'granted',
      username: 'ana@example.com',
      object: 'Account',
      field: 'Secret__c',
      grant: 'edit',
    });
    expect(line).toBe('ana@example.com grants edit on Account.Secret__c');
    expect(line).not.toContain('last login');
    expect(line).not.toContain('<');
  });

  it('still renders an inactive-user finding the way it always did', () => {
    expect(describeFinding({ username: 'old@example.com', name: 'Old User', lastLogin: '2024-01-01' }))
      .toContain('last login');
  });

  it('falls back to the parent when there is no username', () => {
    expect(describeFinding({ permission: 'granted', parent: 'Sales Ops', object: 'Account', grant: 'read' }))
      .toBe('Sales Ops grants read on Account');
  });
});
