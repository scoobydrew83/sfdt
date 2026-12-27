import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

vi.mock('execa', () => ({ execa: vi.fn() }));

import { execa } from 'execa';
import {
  resolveOverwriteGuardMode,
  checkOverwrites,
  decideOverwriteGuard,
  runOverwriteGuard,
  recordDeploySync,
} from '../../src/lib/overwrite-guard.js';
import { initCache, recordMembers, getRecordedMembers, updateCache } from '../../src/lib/pull-cache.js';

const fixture = (name) =>
  fs.readFileSync(new URL(`../fixtures/sf-2.161.16/org-list-metadata/${name}.json`, import.meta.url), 'utf8');

function sfError(stdout) {
  const err = new Error('Command failed with exit code 1: sf org list metadata');
  err.exitCode = 1;
  err.stdout = stdout;
  return err;
}

/**
 * The CLI's own envelope (from a captured fixture) with other FileProperties
 * rows in `result`, for listings of types no fixture covers. Each row copies
 * the fixture's first row and changes only the type, name and dates.
 */
function listingWith(type, fullNames) {
  const env = JSON.parse(fixture('apexclass'));
  const proto = env.result[0];
  env.result = fullNames.map((fullName) => ({ ...proto, type, fullName, fileName: `x/${fullName}` }));
  return JSON.stringify(env, null, 2);
}

/** Route `sf org list metadata` calls to fixtures by type (and folder). */
function stubListing(byType) {
  execa.mockImplementation(async (cmd, args) => {
    const type = args[args.indexOf('--metadata-type') + 1];
    const folderAt = args.indexOf('--folder');
    const key = folderAt >= 0 ? `${type}:${args[folderAt + 1]}` : type;
    const entry = byType[key];
    if (entry === undefined) return { stdout: fixture('report-no-folder') };
    if (entry instanceof Error) throw entry;
    return { stdout: entry };
  });
}

let tmp;
let cacheDir;

beforeEach(() => {
  vi.resetAllMocks();
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sfdt-guard-'));
  cacheDir = path.join(tmp, 'cache');
});

afterEach(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

function seedRecord(rows) {
  const db = initCache(cacheDir, 'uat');
  try {
    recordMembers(db, rows);
  } finally {
    db.close();
  }
}

describe('resolveOverwriteGuardMode', () => {
  it('G09: defaults to warn, takes config, and lets the flag win', () => {
    expect(resolveOverwriteGuardMode({}, {})).toBe('warn');
    expect(resolveOverwriteGuardMode({ deployment: { smart: { overwriteGuard: 'block' } } }, {})).toBe('block');
    expect(resolveOverwriteGuardMode({ deployment: { smart: { overwriteGuard: 'block' } } }, { overwriteGuard: 'off' })).toBe('off');
  });

  it('G09: refuses an unknown mode instead of guessing', () => {
    expect(() => resolveOverwriteGuardMode({}, { overwriteGuard: 'blcok' })).toThrow(/off, warn, block/);
  });
});

describe('checkOverwrites', () => {
  it('G09: flags a member whose org last-modified date moved past the recorded sync, naming who changed it', async () => {
    stubListing({ ApexClass: fixture('apexclass') });
    seedRecord([
      { type: 'ApexClass', name: 'AccountService', lastModified: '2026-11-01T00:00:00.000Z', lastModifiedById: '005000000000003AAA', lastModifiedByName: 'Placeholder Deployer' },
    ]);

    const report = await checkOverwrites({ org: 'uat', additive: { ApexClass: ['AccountService'] }, destructive: {}, cacheDir });

    expect(report.changed).toHaveLength(1);
    expect(report.changed[0]).toMatchObject({
      type: 'ApexClass',
      name: 'AccountService',
      orgLastModified: '2026-11-30T10:11:12.000Z',
      orgLastModifiedBy: 'Placeholder Admin',
      recordedLastModified: '2026-11-01T00:00:00.000Z',
    });
    expect(report.unchanged).toHaveLength(0);
  });

  it('G09: passes a member whose org date and user match the recorded sync', async () => {
    stubListing({ ApexClass: fixture('apexclass') });
    seedRecord([
      { type: 'ApexClass', name: 'OrderService', lastModified: '2026-10-01T00:00:00.000Z', lastModifiedById: '005000000000003AAA', lastModifiedByName: 'Placeholder Deployer' },
    ]);

    const report = await checkOverwrites({ org: 'uat', additive: { ApexClass: ['OrderService'] }, destructive: {}, cacheDir });

    expect(report.changed).toHaveLength(0);
    expect(report.unverified).toHaveLength(0);
    expect(report.unchanged.map((m) => m.name)).toEqual(['OrderService']);
  });

  it('G09: a matching date with a different last-modified user is still a change', async () => {
    stubListing({ ApexClass: fixture('apexclass') });
    seedRecord([
      { type: 'ApexClass', name: 'OrderService', lastModified: '2026-10-01T00:00:00.000Z', lastModifiedById: '005000000000002AAA', lastModifiedByName: 'Placeholder Admin' },
    ]);

    const report = await checkOverwrites({ org: 'uat', additive: { ApexClass: ['OrderService'] }, destructive: {}, cacheDir });

    expect(report.changed.map((m) => m.name)).toEqual(['OrderService']);
  });

  it('G09: a member with no recorded sync is unverified, never passed silently', async () => {
    stubListing({ ApexClass: fixture('apexclass') });

    const report = await checkOverwrites({ org: 'uat', additive: { ApexClass: ['AccountService'] }, destructive: {}, cacheDir });

    expect(report.unverified).toHaveLength(1);
    expect(report.unverified[0]).toMatchObject({ name: 'AccountService', orgLastModifiedBy: 'Placeholder Admin' });
    expect(report.unverified[0].reason).toMatch(/no recorded sync/i);
  });

  it('G09: a record written by sfdt pull (date only) is compared on the date', async () => {
    stubListing({ ApexClass: fixture('apexclass') });
    const db = initCache(cacheDir, 'uat');
    updateCache(db, new Map([['ApexClass', new Map([['OrderService', '2026-10-01T00:00:00.000Z']])]]));
    db.close();

    const report = await checkOverwrites({ org: 'uat', additive: { ApexClass: ['OrderService'] }, destructive: {}, cacheDir });

    expect(report.unchanged.map((m) => m.name)).toEqual(['OrderService']);
  });

  it('G09: members of a type the org cannot list are unverified', async () => {
    stubListing({ NotAType: sfError(fixture('invalid-type-error')) });

    const report = await checkOverwrites({ org: 'uat', additive: { NotAType: ['X'] }, destructive: {}, cacheDir });

    expect(report.unverified).toHaveLength(1);
    expect(report.unverified[0].reason).toMatch(/INVALID_TYPE/);
  });

  it('G09: an empty listing does not count as "not in the org yet"', async () => {
    stubListing({ StandardValueSet: fixture('report-no-folder') });

    const report = await checkOverwrites({ org: 'uat', additive: { StandardValueSet: ['LeadSource'] }, destructive: {}, cacheDir });

    expect(report.notInOrg).toHaveLength(0);
    expect(report.unverified.map((m) => m.name)).toEqual(['LeadSource']);
  });

  it('G09: a member missing from a non-empty listing is reported as not in the org', async () => {
    stubListing({ ApexClass: fixture('apexclass') });

    const report = await checkOverwrites({ org: 'uat', additive: { ApexClass: ['BrandNewService'] }, destructive: {}, cacheDir });

    expect(report.notInOrg.map((m) => m.name)).toEqual(['BrandNewService']);
    expect(report.unverified).toHaveLength(0);
  });

  it('G09: a member with a recorded sync that the org no longer lists counts as changed (deleted or renamed in the org)', async () => {
    stubListing({ ApexClass: fixture('apexclass') });
    seedRecord([{ type: 'ApexClass', name: 'RetiredService', lastModified: '2026-11-01T00:00:00.000Z' }]);

    const report = await checkOverwrites({ org: 'uat', additive: { ApexClass: ['RetiredService'] }, destructive: {}, cacheDir });

    expect(report.notInOrg).toHaveLength(0);
    expect(report.changed).toHaveLength(1);
    expect(report.changed[0]).toMatchObject({ name: 'RetiredService', recordedLastModified: '2026-11-01T00:00:00.000Z' });
    expect(report.changed[0].reason).toMatch(/no longer lists it/i);
    expect(decideOverwriteGuard(report, { mode: 'block' }).block).toBe(true);
  });

  it('G09: a standard field missing from the CustomField listing is unverified, never deployed as new', async () => {
    stubListing({ CustomField: listingWith('CustomField', ['Account.Region__c', 'Invoice__c.Total__c']) });

    const report = await checkOverwrites({ org: 'uat', additive: { CustomField: ['Account.Industry'] }, destructive: {}, cacheDir });

    expect(report.notInOrg).toHaveLength(0);
    expect(report.unverified.map((m) => m.name)).toEqual(['Account.Industry']);
    expect(report.unverified[0].reason).toMatch(/standard field/i);
    expect(decideOverwriteGuard(report, { mode: 'block' }).block).toBe(true);
  });

  it('G09: a recorded standard field the listing does not return is unverified, not changed or new', async () => {
    stubListing({ CustomField: listingWith('CustomField', ['Account.Region__c']) });
    seedRecord([{ type: 'CustomField', name: 'Account.Industry', lastModified: '2026-11-01T00:00:00.000Z' }]);

    const report = await checkOverwrites({ org: 'uat', additive: { CustomField: ['Account.Industry'] }, destructive: {}, cacheDir });

    expect(report.notInOrg).toHaveLength(0);
    expect(report.changed).toHaveLength(0);
    expect(report.unverified.map((m) => m.name)).toEqual(['Account.Industry']);
  });

  it('G09: a new custom field (__c) missing from the CustomField listing with no recorded sync deploys as new', async () => {
    stubListing({ CustomField: listingWith('CustomField', ['Account.Region__c']) });

    const report = await checkOverwrites({ org: 'uat', additive: { CustomField: ['Account.Tier__c'] }, destructive: {}, cacheDir });

    expect(report.notInOrg.map((m) => m.name)).toEqual(['Account.Tier__c']);
    expect(report.unverified).toHaveLength(0);
  });

  it('G09: a standard object missing from the CustomObject listing is unverified; a new custom object is new', async () => {
    stubListing({ CustomObject: listingWith('CustomObject', ['Account', 'Invoice__c']) });
    for (const name of ['Idea', 'Shipment__c']) {
      fs.mkdirSync(path.join(tmp, 'force-app/objects', name), { recursive: true });
      fs.writeFileSync(path.join(tmp, 'force-app/objects', name, `${name}.object-meta.xml`), '<x/>');
    }

    const report = await checkOverwrites({ org: 'uat', additive: { CustomObject: ['Idea', 'Shipment__c'] }, destructive: {}, cacheDir, config: { _projectRoot: tmp } });

    expect(report.unverified.map((m) => m.name)).toEqual(['Idea']);
    expect(report.unverified[0].reason).toMatch(/standard object/i);
    expect(report.notInOrg.map((m) => m.name)).toEqual(['Shipment__c']);
  });

  it('G09: a member missing from the listing of a child type is unverified, never "not in the org"', async () => {
    stubListing({ RecordType: listingWith('RecordType', ['Account.Partner']) });

    const report = await checkOverwrites({ org: 'uat', additive: { RecordType: ['Account.Biz'] }, destructive: {}, cacheDir });

    expect(report.notInOrg).toHaveLength(0);
    expect(report.unverified.map((m) => m.name)).toEqual(['Account.Biz']);
    expect(report.unverified[0].reason).toMatch(/not known to be complete/i);
  });

  it('G09: a member missing from the listing of a type with standard members (Layout) is unverified', async () => {
    stubListing({ Layout: listingWith('Layout', ['Invoice__c-Invoice Layout']) });

    const report = await checkOverwrites({ org: 'uat', additive: { Layout: ['Account-Account Layout'] }, destructive: {}, cacheDir });

    expect(report.notInOrg).toHaveLength(0);
    expect(report.unverified.map((m) => m.name)).toEqual(['Account-Account Layout']);
  });

  it('G09: when the record cannot be read, a member missing from the listing is unverified, not new', async () => {
    stubListing({ ApexClass: fixture('apexclass') });
    fs.mkdirSync(cacheDir, { recursive: true });
    fs.writeFileSync(path.join(cacheDir, 'uat.db'), 'this is not a database');

    const report = await checkOverwrites({ org: 'uat', additive: { ApexClass: ['BrandNewService'] }, destructive: {}, cacheDir });

    expect(report.notInOrg).toHaveLength(0);
    expect(report.unverified.map((m) => m.name)).toEqual(['BrandNewService']);
    expect(report.unverified[0].reason).toMatch(/record could not be read/i);
  });

  it('G09: skips a malformed listing row instead of crashing', async () => {
    const env = JSON.parse(fixture('apexclass'));
    env.result.push(null, { type: 'ApexClass' });
    stubListing({ ApexClass: JSON.stringify(env) });
    seedRecord([{ type: 'ApexClass', name: 'OrderService', lastModified: '2026-10-01T00:00:00.000Z' }]);

    const report = await checkOverwrites({ org: 'uat', additive: { ApexClass: ['OrderService'] }, destructive: {}, cacheDir });

    expect(report.unchanged.map((m) => m.name)).toEqual(['OrderService']);
  });

  it('G09: a nested report folder is listed with the full folder path (cut at the last slash)', async () => {
    const env = JSON.parse(fixture('report-in-folder'));
    env.result[0].fullName = 'Sales_Reports/Sub/Deep_Report';
    stubListing({ 'Report:Sales_Reports/Sub': JSON.stringify(env) });
    seedRecord([{ type: 'Report', name: 'Sales_Reports/Sub/Deep_Report', lastModified: '2026-11-01T00:00:00.000Z' }]);

    const report = await checkOverwrites({ org: 'uat', additive: { Report: ['Sales_Reports/Sub/Deep_Report'] }, destructive: {}, cacheDir });

    const call = execa.mock.calls.find(([, args]) => args.includes('Report'));
    expect(call[1]).toEqual(expect.arrayContaining(['--folder', 'Sales_Reports/Sub']));
    expect(report.unchanged.map((m) => m.name)).toEqual(['Sales_Reports/Sub/Deep_Report']);
    expect(report.notInOrg).toHaveLength(0);
  });

  it('G09: a folder member whose folder cannot be determined is unverified and not listed', async () => {
    stubListing({});

    const report = await checkOverwrites({
      org: 'uat',
      additive: { Report: ['Sales_Reports//Deep_Report', 'Sales_Reports/Sub/', '/Deep_Report'] },
      destructive: {},
      cacheDir,
    });

    expect(execa).not.toHaveBeenCalled();
    expect(report.unverified).toHaveLength(3);
    for (const m of report.unverified) expect(m.reason).toMatch(/folder/i);
  });

  it('G09: lists folder-based types one folder at a time', async () => {
    stubListing({ 'Report:Sales_Reports': fixture('report-in-folder') });
    seedRecord([
      { type: 'Report', name: 'Sales_Reports/Pipeline_Report', lastModified: '2026-09-01T00:00:00.000Z' },
    ]);

    const report = await checkOverwrites({ org: 'uat', additive: { Report: ['Sales_Reports/Pipeline_Report'] }, destructive: {}, cacheDir });

    const call = execa.mock.calls.find(([, args]) => args.includes('Report'));
    expect(call[1]).toEqual(expect.arrayContaining(['--folder', 'Sales_Reports']));
    expect(report.changed.map((m) => m.name)).toEqual(['Sales_Reports/Pipeline_Report']);
  });

  it('G09: matches names case-insensitively so a case difference cannot hide a change', async () => {
    stubListing({ ApexClass: fixture('apexclass') });
    seedRecord([{ type: 'ApexClass', name: 'AccountService', lastModified: '2026-11-01T00:00:00.000Z' }]);

    const report = await checkOverwrites({ org: 'uat', additive: { ApexClass: ['accountservice'] }, destructive: {}, cacheDir });

    expect(report.changed).toHaveLength(1);
    expect(report.notInOrg).toHaveLength(0);
  });

  it('G09: checks members the deploy would delete as well', async () => {
    stubListing({ Flow: fixture('flow-single') });
    seedRecord([{ type: 'Flow', name: 'Lead_Router', lastModified: '2026-11-01T00:00:00.000Z' }]);

    const report = await checkOverwrites({ org: 'uat', additive: {}, destructive: { Flow: ['Lead_Router'] }, cacheDir });

    expect(report.changed).toHaveLength(1);
    expect(report.changed[0]).toMatchObject({ name: 'Lead_Router', change: 'delete' });
  });

  it('G09: the check does not create a cache file where there is none', async () => {
    stubListing({ ApexClass: fixture('apexclass') });

    const report = await checkOverwrites({ org: 'uat', additive: { ApexClass: ['AccountService'] }, destructive: {}, cacheDir });

    expect(report.unverified[0].reason).toMatch(/no recorded sync/i);
    expect(fs.existsSync(cacheDir)).toBe(false);
  });

  it('G09: only ever runs the read-only listing command against the org', async () => {
    stubListing({ ApexClass: fixture('apexclass'), Flow: fixture('flow-single') });

    await checkOverwrites({ org: 'uat', additive: { ApexClass: ['AccountService'] }, destructive: { Flow: ['Lead_Router'] }, cacheDir });

    for (const [cmd, args] of execa.mock.calls) {
      expect(cmd).toBe('sf');
      expect(args.slice(0, 3)).toEqual(['org', 'list', 'metadata']);
      expect(args).toEqual(expect.arrayContaining(['--json', '--target-org', 'uat']));
    }
  });
});

describe('decideOverwriteGuard', () => {
  const changed = { changed: [{ type: 'ApexClass', name: 'A' }], unverified: [], notInOrg: [], unchanged: [] };
  const unverified = { changed: [], unverified: [{ type: 'ApexClass', name: 'A' }], notInOrg: [], unchanged: [] };
  const clean = { changed: [], unverified: [], notInOrg: [], unchanged: [{ type: 'ApexClass', name: 'A' }] };

  it('G09: block mode stops on a changed or an unverified member', () => {
    expect(decideOverwriteGuard(changed, { mode: 'block' }).block).toBe(true);
    expect(decideOverwriteGuard(unverified, { mode: 'block' }).block).toBe(true);
    expect(decideOverwriteGuard(clean, { mode: 'block' }).block).toBe(false);
  });

  it('G09: warn mode never stops; a validate-only run never stops', () => {
    expect(decideOverwriteGuard(changed, { mode: 'warn' }).block).toBe(false);
    expect(decideOverwriteGuard(changed, { mode: 'block', validateOnly: true }).block).toBe(false);
  });
});

describe('runOverwriteGuard', () => {
  const print = { info: vi.fn(), warning: vi.fn(), error: vi.fn(), success: vi.fn(), step: vi.fn() };
  const config = (mode) => ({ _configDir: tmp, deployment: { smart: { overwriteGuard: mode } } });

  it('G09: block mode reports the change and tells the caller to stop', async () => {
    stubListing({ ApexClass: fixture('apexclass') });
    seedRecord([{ type: 'ApexClass', name: 'AccountService', lastModified: '2026-11-01T00:00:00.000Z' }]);

    const res = await runOverwriteGuard({ config: config('block'), org: 'uat', prep: { additive: { ApexClass: ['AccountService'] }, destructive: {} }, options: {}, print });

    expect(res.blocked).toBe(true);
    expect(print.error).toHaveBeenCalledWith(expect.stringMatching(/changed in the org/i));
    expect(print.step).toHaveBeenCalledWith(expect.stringContaining('ApexClass:AccountService'));
    expect(print.step).toHaveBeenCalledWith(expect.stringContaining('Placeholder Admin'));
  });

  it('G09: off mode makes no org call', async () => {
    const res = await runOverwriteGuard({ config: config('off'), org: 'uat', prep: { additive: { ApexClass: ['A'] }, destructive: {} }, options: {}, print });

    expect(res.blocked).toBe(false);
    expect(execa).not.toHaveBeenCalled();
  });

  it('G09: block mode with no readable record fails closed', async () => {
    stubListing({ ApexClass: fixture('apexclass') });

    const res = await runOverwriteGuard({ config: { deployment: { smart: { overwriteGuard: 'block' } } }, org: 'uat', prep: { additive: { ApexClass: ['AccountService'] }, destructive: {} }, options: {}, print });

    expect(res.blocked).toBe(true);
  });
});

describe('members the deploy carries along', () => {
  const DATE = '2026-11-30T10:11:12.000Z';
  const OLD = '2026-11-01T00:00:00.000Z';
  const config = () => ({ _projectRoot: tmp, packageDirectories: [{ path: 'force-app' }] });
  const check = (additive, destructive = {}) => checkOverwrites({ org: 'uat', additive, destructive, cacheDir, config: config() });
  const labels = (list) => list.map((m) => `${m.type}:${m.name}`).sort();

  function source(rel, text = '<x/>') {
    const file = path.join(tmp, 'force-app/main/default', rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
  }

  it('G09: a field changed in the org is a change when the delta deploys only its object', async () => {
    source('objects/Foo__c/Foo__c.object-meta.xml');
    source('objects/Foo__c/fields/Bar__c.field-meta.xml');
    source('objects/Foo__c/fields/Same__c.field-meta.xml');
    stubListing({ CustomObject: listingWith('CustomObject', ['Foo__c']), CustomField: listingWith('CustomField', ['Foo__c.Bar__c', 'Foo__c.Same__c']) });
    seedRecord([
      { type: 'CustomObject', name: 'Foo__c', lastModified: DATE },
      { type: 'CustomField', name: 'Foo__c.Bar__c', lastModified: OLD },
      { type: 'CustomField', name: 'Foo__c.Same__c', lastModified: DATE },
    ]);

    const report = await check({ CustomObject: ['Foo__c'] });

    expect(labels(report.changed)).toEqual(['CustomField:Foo__c.Bar__c']);
    expect(report.changed[0].carrier).toBe('CustomObject:Foo__c');
    expect(labels(report.unchanged)).toEqual(['CustomField:Foo__c.Same__c', 'CustomObject:Foo__c']);
    expect(decideOverwriteGuard(report, { mode: 'block' }).block).toBe(true);
  });

  it('G09: compares every child type an object carries, each one once', async () => {
    const children = {
      BusinessProcess: 'businessProcesses/A.businessProcess', CompactLayout: 'compactLayouts/A.compactLayout',
      CustomField: 'fields/A__c.field', FieldSet: 'fieldSets/A.fieldSet', Index: 'indexes/A.index', ListView: 'listViews/A.listView',
      RecordType: 'recordTypes/A.recordType', SharingReason: 'sharingReasons/A__c.sharingReason',
      ValidationRule: 'validationRules/A.validationRule', WebLink: 'webLinks/A.webLink',
    };
    source('objects/Foo__c/Foo__c.object-meta.xml');
    for (const rel of Object.values(children)) source(`objects/Foo__c/${rel}-meta.xml`);
    stubListing({ CustomObject: listingWith('CustomObject', ['Foo__c']) });

    const report = await check({ CustomObject: ['Foo__c'], CustomField: ['Foo__c.A__c'] });

    const all = Object.values(report).flat();
    expect(all).toHaveLength(Object.keys(children).length + 1);
    expect(all.map((m) => m.type).sort()).toEqual(['CustomObject', ...Object.keys(children)].sort());
    expect(all.filter((m) => m.type !== 'CustomObject').every((m) => m.name.startsWith('Foo__c.A'))).toBe(true);
  });

  it('G09: the children of an object that is not in the org are not in the org either', async () => {
    source('objects/New__c/New__c.object-meta.xml');
    source('objects/New__c/fields/A__c.field-meta.xml');
    source('objects/New__c/recordTypes/Biz.recordType-meta.xml');
    stubListing({ CustomObject: listingWith('CustomObject', ['Foo__c']), CustomField: listingWith('CustomField', ['Foo__c.Bar__c']) });

    const report = await check({ CustomObject: ['New__c'] });

    expect(labels(report.notInOrg)).toEqual(['CustomField:New__c.A__c', 'CustomObject:New__c', 'RecordType:New__c.Biz']);
    expect(decideOverwriteGuard(report, { mode: 'block' }).block).toBe(false);
  });

  it('G09: a recorded child of an object the org does not list is not taken as new', async () => {
    source('objects/New__c/New__c.object-meta.xml');
    source('objects/New__c/fields/A__c.field-meta.xml');
    stubListing({ CustomObject: listingWith('CustomObject', ['Foo__c']), CustomField: listingWith('CustomField', ['Foo__c.Bar__c']) });
    seedRecord([{ type: 'CustomField', name: 'New__c.A__c', lastModified: OLD }]);

    const report = await check({ CustomObject: ['New__c'] });

    expect(labels(report.changed)).toEqual(['CustomField:New__c.A__c']);
  });

  it('G09: a custom labels file is compared label by label', async () => {
    source('labels/CustomLabels.labels-meta.xml', '<CustomLabels><!-- <labels><fullName>Gone</fullName></labels> --><labels><fullName>One</fullName></labels>\n<labels>\n<language>en_US</language><fullName>Two</fullName></labels></CustomLabels>');
    stubListing({ CustomLabel: listingWith('CustomLabel', ['One', 'Two']) });
    seedRecord([{ type: 'CustomLabel', name: 'One', lastModified: DATE }, { type: 'CustomLabel', name: 'Two', lastModified: OLD }]);

    const report = await check({ CustomLabels: ['CustomLabels'] });

    expect(labels(report.unchanged)).toEqual(['CustomLabel:One']);
    expect(labels(report.changed)).toEqual(['CustomLabel:Two']);
    expect(report.unverified).toEqual([]);
  });

  it('G09: labels whose file cannot be found are unverified', async () => {
    const report = await check({ CustomLabels: ['CustomLabels'] });

    expect(labels(report.unverified)).toEqual(['CustomLabels:CustomLabels']);
  });

  it('G09: a member that carries others the check does not compare is unverified even when its own date matches', async () => {
    source('workflows/Account.workflow-meta.xml', '<Workflow><alerts><fullName>Notify</fullName></alerts></Workflow>');
    source('bots/Helper/Helper.bot-meta.xml');
    stubListing({ Workflow: listingWith('Workflow', ['Account']), Bot: listingWith('Bot', ['Helper']) });
    seedRecord([{ type: 'Workflow', name: 'Account', lastModified: DATE }, { type: 'Bot', name: 'Helper', lastModified: DATE }]);

    const report = await check({ Workflow: ['Account'], Bot: ['Helper'] });

    expect(labels(report.unverified)).toEqual(['Bot:Helper', 'Workflow:Account']);
    expect(report.unverified[0].reason).toMatch(/not compared/i);
  });

  it('G09: deleting an object is unverified even when its own date matches, because its fields go with it', async () => {
    stubListing({ CustomObject: listingWith('CustomObject', ['Foo__c']) });
    seedRecord([{ type: 'CustomObject', name: 'Foo__c', lastModified: DATE }]);

    const report = await check({}, { CustomObject: ['Foo__c'] });

    expect(labels(report.unverified)).toEqual(['CustomObject:Foo__c']);
  });

  it('G09: a deploy records the children its object carried, so the next one can compare them', async () => {
    source('objects/Foo__c/Foo__c.object-meta.xml');
    source('objects/Foo__c/fields/Bar__c.field-meta.xml');
    stubListing({ CustomObject: listingWith('CustomObject', ['Foo__c']), CustomField: listingWith('CustomField', ['Foo__c.Bar__c']) });
    const prep = { additive: { CustomObject: ['Foo__c'] }, destructive: {} };

    const res = await recordDeploySync({ config: { ...config(), _configDir: tmp }, org: 'uat', prep, print: { info: vi.fn(), warning: vi.fn() } });
    const next = await check(prep.additive);

    expect(res.recorded).toBe(2);
    expect(labels(next.unchanged)).toEqual(['CustomField:Foo__c.Bar__c', 'CustomObject:Foo__c']);
    expect(decideOverwriteGuard(next, { mode: 'block' }).block).toBe(false);
  });

  it('G09: a field in a subfolder of fields/ or directly in the object folder is compared when only its object is deployed', async () => {
    source('objects/Foo__c/Foo__c.object-meta.xml');
    source('objects/Foo__c/fields/billing/Nested__c.field-meta.xml');
    source('objects/Foo__c/Direct__c.field-meta.xml');
    source('objects/Foo__c/recordTypes/emea/Deep.recordType-meta.xml');
    stubListing({
      CustomObject: listingWith('CustomObject', ['Foo__c']),
      CustomField: listingWith('CustomField', ['Foo__c.Nested__c', 'Foo__c.Direct__c']),
      RecordType: listingWith('RecordType', ['Foo__c.Deep']),
    });
    seedRecord([
      { type: 'CustomObject', name: 'Foo__c', lastModified: DATE },
      { type: 'CustomField', name: 'Foo__c.Nested__c', lastModified: OLD },
      { type: 'CustomField', name: 'Foo__c.Direct__c', lastModified: OLD },
      { type: 'RecordType', name: 'Foo__c.Deep', lastModified: OLD },
    ]);

    const report = await check({ CustomObject: ['Foo__c'] });

    expect(labels(report.changed)).toEqual(['CustomField:Foo__c.Direct__c', 'CustomField:Foo__c.Nested__c', 'RecordType:Foo__c.Deep']);
    expect(report.changed.every((m) => m.carrier === 'CustomObject:Foo__c')).toBe(true);
    expect(decideOverwriteGuard(report, { mode: 'block' }).block).toBe(true);
  });

  it.skipIf(process.platform === 'win32')('G09: a field behind a symlinked folder is compared when only its object is deployed', async () => {
    source('objects/Foo__c/Foo__c.object-meta.xml');
    const elsewhere = path.join(tmp, 'shared-fields');
    fs.mkdirSync(elsewhere);
    fs.writeFileSync(path.join(elsewhere, 'Linked__c.field-meta.xml'), '<x/>');
    fs.symlinkSync(elsewhere, path.join(tmp, 'force-app/main/default/objects/Foo__c/fields'));
    stubListing({ CustomObject: listingWith('CustomObject', ['Foo__c']), CustomField: listingWith('CustomField', ['Foo__c.Linked__c']) });
    seedRecord([{ type: 'CustomObject', name: 'Foo__c', lastModified: DATE }, { type: 'CustomField', name: 'Foo__c.Linked__c', lastModified: OLD }]);

    const report = await check({ CustomObject: ['Foo__c'] });

    expect(labels(report.changed)).toEqual(['CustomField:Foo__c.Linked__c']);
  });

  it('G09: a child that .forceignore keeps out of the deploy is neither compared nor recorded as synced', async () => {
    fs.writeFileSync(path.join(tmp, '.forceignore'), '**/listViews/**\n');
    source('objects/Foo__c/Foo__c.object-meta.xml');
    source('objects/Foo__c/listViews/All.listView-meta.xml');
    source('objects/Foo__c/fields/Kept__c.field-meta.xml');
    stubListing({
      CustomObject: listingWith('CustomObject', ['Foo__c']),
      CustomField: listingWith('CustomField', ['Foo__c.Kept__c']),
      ListView: listingWith('ListView', ['Foo__c.All']),
    });
    seedRecord([
      { type: 'CustomObject', name: 'Foo__c', lastModified: DATE },
      { type: 'CustomField', name: 'Foo__c.Kept__c', lastModified: DATE },
      { type: 'ListView', name: 'Foo__c.All', lastModified: OLD },
    ]);
    const prep = { additive: { CustomObject: ['Foo__c'] }, destructive: {} };

    const report = await check(prep.additive);
    await recordDeploySync({ config: { ...config(), _configDir: tmp }, org: 'uat', prep, print: { info: vi.fn(), warning: vi.fn() } });

    expect(Object.values(report).flat().map((m) => m.type).sort()).toEqual(['CustomField', 'CustomObject']);
    expect(decideOverwriteGuard(report, { mode: 'block' }).block).toBe(false);
    const db = initCache(cacheDir, 'uat');
    try {
      expect(getRecordedMembers(db, 'ListView').get('foo__c.all')).toMatchObject({ lastModified: OLD });
    } finally {
      db.close();
    }
  });

  it('G09: a member the delta names but the deploy leaves out (ignored, or not in the project) is unverified and never recorded as synced', async () => {
    fs.writeFileSync(path.join(tmp, '.forceignore'), '**/Ignored.cls*\n');
    for (const name of ['AccountService', 'Ignored']) {
      source(`classes/${name}.cls`, 'public class X {}');
      source(`classes/${name}.cls-meta.xml`);
    }
    const names = ['AccountService', 'Ignored', 'NotThere'];
    stubListing({ ApexClass: listingWith('ApexClass', names) });
    seedRecord(names.map((name) => ({ type: 'ApexClass', name, lastModified: OLD })));
    const prep = { additive: { ApexClass: names }, destructive: {} };

    const report = await check(prep.additive);
    await recordDeploySync({ config: { ...config(), _configDir: tmp }, org: 'uat', prep, print: { info: vi.fn(), warning: vi.fn() } });

    expect(labels(report.changed)).toEqual(['ApexClass:AccountService']);
    expect(labels(report.unverified)).toEqual(['ApexClass:Ignored', 'ApexClass:NotThere']);
    for (const m of report.unverified) expect(m.reason).toMatch(/does not find it in the project/i);
    const db = initCache(cacheDir, 'uat');
    try {
      const recorded = getRecordedMembers(db, 'ApexClass');
      expect(recorded.get('accountservice')).toMatchObject({ lastModified: DATE });
      expect(recorded.get('ignored')).toMatchObject({ lastModified: OLD });
      expect(recorded.get('notthere')).toMatchObject({ lastModified: OLD });
    } finally {
      db.close();
    }
  });

  it('G09: when the project source cannot be read, no member is called unchanged', async () => {
    source('classes/AccountService.cls', 'public class X {}');
    source('classes/AccountService.cls-meta.xml');
    stubListing({ ApexClass: fixture('apexclass') });
    seedRecord([{ type: 'ApexClass', name: 'AccountService', lastModified: DATE }]);
    const withMissingDirectory = { _projectRoot: tmp, packageDirectories: [{ path: 'force-app' }, { path: 'not-there' }] };

    const report = await checkOverwrites({ org: 'uat', additive: { ApexClass: ['AccountService'] }, destructive: {}, cacheDir, config: withMissingDirectory });

    expect(report.unchanged).toEqual([]);
    expect(labels(report.unverified)).toEqual(['ApexClass:AccountService']);
    expect(report.unverified[0].reason).toMatch(/project source could not be read/i);
    expect(decideOverwriteGuard(report, { mode: 'block' }).block).toBe(true);
  });

  it('G09: an object whose children the library cannot read is unverified even when its own date matches', async () => {
    source('objects/Foo__c/Foo__c.object-meta.xml');
    source('objects/Foo__c/fields/Bar__c.field-meta.xml');
    source('objects/Foo__c/oddities/Thing.notAChild-meta.xml');
    stubListing({ CustomObject: listingWith('CustomObject', ['Foo__c']), CustomField: listingWith('CustomField', ['Foo__c.Bar__c']) });
    seedRecord([{ type: 'CustomObject', name: 'Foo__c', lastModified: DATE }, { type: 'CustomField', name: 'Foo__c.Bar__c', lastModified: DATE }]);

    const report = await check({ CustomObject: ['Foo__c'] });

    expect(labels(report.unverified)).toEqual(['CustomObject:Foo__c']);
    expect(report.unverified[0].reason).toMatch(/could not be read from the project/i);
    expect(report.unchanged).toEqual([]);
  });

  it('G09: a labels file that cannot be read in full is unverified, not compared by the labels that could be read', async () => {
    source('labels/CustomLabels.labels-meta.xml', '<CustomLabels><labels><fullName>One</fullName></labels>\n<<<<<<< ours\n<labels><fullName>Two</fullName></labels>\n=======\n<labels><fullName>Three</fullName></labels>\n>>>>>>> theirs\n</CustomLabels>');
    stubListing({ CustomLabel: listingWith('CustomLabel', ['One', 'Two', 'Three']) });
    seedRecord(['One', 'Two', 'Three'].map((name) => ({ type: 'CustomLabel', name, lastModified: DATE })));

    const report = await check({ CustomLabels: ['CustomLabels'] });

    expect(labels(report.unverified)).toEqual(['CustomLabels:CustomLabels']);
    expect(report.unchanged).toEqual([]);
  });

  const twoDirectories = () => ({ _projectRoot: tmp, packageDirectories: [{ path: 'force-app' }, { path: 'pkg2' }] });

  function sourceIn(directory, rel, text = '<x/>') {
    const file = path.join(tmp, directory, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
  }

  it('G09: with two labels files, one of which cannot be read in full, the labels file is unverified, not compared by the labels of the other', async () => {
    source('labels/CustomLabels.labels-meta.xml', '<CustomLabels><labels><fullName>One</fullName></labels>\n<<<<<<< ours\n<labels><fullName>Two</fullName></labels>\n=======\n<labels><fullName>Three</fullName>\n>>>>>>> theirs\n</CustomLabels>');
    sourceIn('pkg2', 'labels/CustomLabels.labels-meta.xml', '<CustomLabels><labels><fullName>Four</fullName></labels></CustomLabels>');
    stubListing({ CustomLabel: listingWith('CustomLabel', ['One', 'Two', 'Three', 'Four']) });
    seedRecord([{ type: 'CustomLabel', name: 'One', lastModified: OLD }, { type: 'CustomLabel', name: 'Four', lastModified: DATE }]);

    const report = await checkOverwrites({ org: 'uat', additive: { CustomLabels: ['CustomLabels'] }, destructive: {}, cacheDir, config: twoDirectories() });

    const file = report.unverified.find((m) => m.type === 'CustomLabels');
    expect(file).toMatchObject({ name: 'CustomLabels', change: 'deploy' });
    expect(file.reason).toMatch(/labels could not be read from the project \(the file cannot be read in full\)/);
    expect(decideOverwriteGuard(report, { mode: 'block' }).block).toBe(true);
  });

  it('G09: an object in two package directories, one of which cannot be read, is unverified while the children that were read are still compared', async () => {
    source('objects/Foo__c/Foo__c.object-meta.xml');
    source('objects/Foo__c/fields/Bar__c.field-meta.xml');
    sourceIn('pkg2', 'objects/Foo__c/Foo__c.object-meta.xml');
    sourceIn('pkg2', 'objects/Foo__c/fields/Other__c.field-meta.xml');
    sourceIn('pkg2', 'objects/Foo__c/oddities/Thing.notAChild-meta.xml');
    stubListing({ CustomObject: listingWith('CustomObject', ['Foo__c']), CustomField: listingWith('CustomField', ['Foo__c.Bar__c', 'Foo__c.Other__c']) });
    seedRecord([
      { type: 'CustomObject', name: 'Foo__c', lastModified: DATE },
      { type: 'CustomField', name: 'Foo__c.Bar__c', lastModified: OLD },
      { type: 'CustomField', name: 'Foo__c.Other__c', lastModified: DATE },
    ]);

    const report = await checkOverwrites({ org: 'uat', additive: { CustomObject: ['Foo__c'] }, destructive: {}, cacheDir, config: twoDirectories() });

    expect(labels(report.unverified)).toEqual(['CustomObject:Foo__c']);
    expect(report.unverified[0].reason).toMatch(/could not be read from the project/i);
    expect(labels(report.changed)).toEqual(['CustomField:Foo__c.Bar__c']);
    expect(labels(report.unchanged)).not.toContain('CustomObject:Foo__c');
  });
});

describe('source behavior presets', () => {
  const DATE = '2026-11-30T10:11:12.000Z';
  const OLD = '2026-11-01T00:00:00.000Z';
  const labels = (list) => list.map((m) => `${m.type}:${m.name}`).sort();
  const listedTypes = () => execa.mock.calls.map(([, args]) => args[args.indexOf('--metadata-type') + 1]).sort();

  function project(sourceBehaviorOptions, files) {
    fs.writeFileSync(
      path.join(tmp, 'sfdx-project.json'),
      JSON.stringify({ packageDirectories: [{ path: 'force-app', default: true }], sourceApiVersion: '62.0', sourceBehaviorOptions }),
    );
    for (const [rel, text] of Object.entries(files)) {
      const file = path.join(tmp, 'force-app/main/default', rel);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, text);
    }
    return { _projectRoot: tmp, _configDir: tmp, packageDirectories: [{ path: 'force-app' }] };
  }

  const decomposedPermissionSet = {
    'permissionsets/PS/PS.permissionset-meta.xml': '<PermissionSet xmlns="http://soap.sforce.com/2006/04/metadata"><label>PS</label></PermissionSet>',
    'permissionsets/PS/PS.classAccess-meta.xml': '<PermissionSet><classAccesses><apexClass>A</apexClass><enabled>true</enabled></classAccesses></PermissionSet>',
    'permissionsets/PS/PS.userPermission-meta.xml': '<PermissionSet><userPermissions><enabled>true</enabled><name>ApiEnabled</name></userPermissions></PermissionSet>',
    'permissionsets/PS/objectSettings/Foo__c.objectSettings-meta.xml':
      '<PermissionSet><objectPermissions><allowRead>true</allowRead><object>Foo__c</object></objectPermissions></PermissionSet>',
  };

  it('G09: the parts of a decomposed permission set are compared through the permission set, not listed as members of their own', async () => {
    const config = project(['decomposePermissionSetBeta2'], decomposedPermissionSet);
    stubListing({ PermissionSet: listingWith('PermissionSet', ['PS']) });
    seedRecord([{ type: 'PermissionSet', name: 'PS', lastModified: DATE }]);

    const report = await checkOverwrites({ org: 'uat', additive: { PermissionSet: ['PS'] }, destructive: {}, cacheDir, config });

    expect(report.unverified).toEqual([]);
    expect(labels(report.unchanged)).toEqual(['PermissionSet:PS']);
    expect(listedTypes()).toEqual(['PermissionSet']);
    expect(decideOverwriteGuard(report, { mode: 'block' }).block).toBe(false);
  });

  it('G09: a decomposed permission set changed in the org is a change, and a deploy records the permission set alone', async () => {
    const config = project(['decomposePermissionSetBeta2'], decomposedPermissionSet);
    stubListing({ PermissionSet: listingWith('PermissionSet', ['PS']) });
    seedRecord([{ type: 'PermissionSet', name: 'PS', lastModified: OLD }]);

    const report = await checkOverwrites({ org: 'uat', additive: { PermissionSet: ['PS'] }, destructive: {}, cacheDir, config });
    await recordDeploySync({ config: { ...config, _configDir: tmp }, org: 'uat', prep: { additive: { PermissionSet: ['PS'] }, destructive: {} }, print: { info: vi.fn(), warning: vi.fn() } });

    expect(labels(report.changed)).toEqual(['PermissionSet:PS']);
    const db = initCache(cacheDir, 'uat');
    try {
      expect(db.prepare('SELECT type, name FROM components ORDER BY type, name').all().map((r) => `${r.type}:${r.name}`)).toEqual(['PermissionSet:PS']);
    } finally {
      db.close();
    }
  });

  it('G09: a decomposed permission set with a part that cannot be read is unverified even when its own date matches', async () => {
    const config = project(['decomposePermissionSetBeta2'], {
      ...decomposedPermissionSet,
      'permissionsets/PS/oddities/Thing.notAPart-meta.xml': '<x/>',
    });
    stubListing({ PermissionSet: listingWith('PermissionSet', ['PS']) });
    seedRecord([{ type: 'PermissionSet', name: 'PS', lastModified: DATE }]);

    const report = await checkOverwrites({ org: 'uat', additive: { PermissionSet: ['PS'] }, destructive: {}, cacheDir, config });

    expect(labels(report.unverified)).toEqual(['PermissionSet:PS']);
    expect(report.unverified[0].reason).toMatch(/could not be read from the project/i);
    expect(report.unchanged).toEqual([]);
  });

  it('G09: decomposed labels, workflows and sharing rules and the children of an object stay compared or unverified under a preset', async () => {
    const config = project(['decomposePermissionSetBeta2', 'decomposeCustomLabelsBeta2', 'decomposeWorkflowBeta', 'decomposeSharingRulesBeta'], {
      'labels/CustomLabels.labels-meta.xml': '<CustomLabels xmlns="http://soap.sforce.com/2006/04/metadata"/>',
      'labels/L1.label-meta.xml': '<CustomLabel xmlns="http://soap.sforce.com/2006/04/metadata"><fullName>L1</fullName><value>v</value></CustomLabel>',
      'workflows/Foo__c/Foo__c.workflow-meta.xml': '<Workflow xmlns="http://soap.sforce.com/2006/04/metadata"/>',
      'workflows/Foo__c/workflowRules/Rule1.workflowRule-meta.xml': '<WorkflowRule xmlns="http://soap.sforce.com/2006/04/metadata"><fullName>Rule1</fullName></WorkflowRule>',
      'sharingRules/Foo__c/Foo__c.sharingRules-meta.xml': '<SharingRules xmlns="http://soap.sforce.com/2006/04/metadata"/>',
      'sharingRules/Foo__c/sharingCriteriaRules/SC.sharingCriteriaRule-meta.xml': '<SharingCriteriaRule xmlns="http://soap.sforce.com/2006/04/metadata"><fullName>SC</fullName></SharingCriteriaRule>',
      'objects/Foo__c/Foo__c.object-meta.xml': '<CustomObject xmlns="http://soap.sforce.com/2006/04/metadata"/>',
      'objects/Foo__c/fields/Bar__c.field-meta.xml': '<CustomField xmlns="http://soap.sforce.com/2006/04/metadata"><fullName>Bar__c</fullName></CustomField>',
    });
    stubListing({
      CustomLabel: listingWith('CustomLabel', ['L1']),
      Workflow: listingWith('Workflow', ['Foo__c']),
      SharingRules: listingWith('SharingRules', ['Foo__c']),
      CustomObject: listingWith('CustomObject', ['Foo__c']),
      CustomField: listingWith('CustomField', ['Foo__c.Bar__c']),
    });
    seedRecord([
      { type: 'CustomLabel', name: 'L1', lastModified: OLD },
      { type: 'Workflow', name: 'Foo__c', lastModified: DATE },
      { type: 'SharingRules', name: 'Foo__c', lastModified: DATE },
      { type: 'CustomObject', name: 'Foo__c', lastModified: DATE },
      { type: 'CustomField', name: 'Foo__c.Bar__c', lastModified: OLD },
    ]);
    const additive = { CustomLabel: ['L1'], Workflow: ['Foo__c'], SharingRules: ['Foo__c'], CustomObject: ['Foo__c'] };

    const report = await checkOverwrites({ org: 'uat', additive, destructive: {}, cacheDir, config });

    expect(labels(report.changed)).toEqual(['CustomField:Foo__c.Bar__c', 'CustomLabel:L1']);
    expect(labels(report.unverified)).toEqual(['SharingRules:Foo__c', 'Workflow:Foo__c']);
    expect(labels(report.unchanged)).toEqual(['CustomObject:Foo__c']);
  });
});

describe('other ways past the check', () => {
  it('G09: a member the org lists under its own namespace is unverified; one of an installed package is another component', async () => {
    const env = JSON.parse(listingWith('ApexClass', ['ns__Util', 'pkg__Sales']));
    Object.assign(env.result[0], { namespacePrefix: 'ns', manageableState: 'unmanaged' });
    Object.assign(env.result[1], { namespacePrefix: 'pkg', manageableState: 'installed' });
    stubListing({ ApexClass: JSON.stringify(env) });

    const report = await checkOverwrites({ org: 'uat', additive: { ApexClass: ['Util', 'Sales'] }, destructive: {}, cacheDir });

    expect(report.unverified.map((m) => m.name)).toEqual(['Util']);
    expect(report.unverified[0].reason).toContain('ns__Util');
    expect(report.notInOrg.map((m) => m.name)).toEqual(['Sales']);
  });

  it('G09: a record that opens but cannot be read is unverified: block stops, warn deploys', async () => {
    const print = { info: vi.fn(), warning: vi.fn(), error: vi.fn(), success: vi.fn(), step: vi.fn() };
    fs.mkdirSync(cacheDir, { recursive: true });
    const db = new DatabaseSync(path.join(cacheDir, 'uat.db'));
    db.exec('CREATE TABLE components (type TEXT, member TEXT, last_modified TEXT)');
    db.close();
    stubListing({ ApexClass: fixture('apexclass') });
    const run = (mode) => runOverwriteGuard({
      config: { _configDir: tmp, deployment: { smart: { overwriteGuard: mode } } },
      org: 'uat', prep: { additive: { ApexClass: ['AccountService', 'NotListed'] }, destructive: {} }, options: {}, print,
    });

    const blocked = await run('block');
    const warned = await run('warn');

    expect(blocked.blocked).toBe(true);
    expect(warned.blocked).toBe(false);
    expect(warned.report.unverified.map((m) => m.name)).toEqual(['AccountService', 'NotListed']);
    for (const m of warned.report.unverified) expect(m.reason).toMatch(/record could not be read.*name/i);
  });
});

describe('recordDeploySync', () => {
  it('G09: records the org date and user of deployed members only, and forgets deleted ones', async () => {
    stubListing({ ApexClass: fixture('apexclass'), Flow: fixture('flow-single') });
    seedRecord([
      { type: 'ApexClass', name: 'OrderService', lastModified: '2026-01-01T00:00:00.000Z', lastModifiedById: '005000000000009AAA', lastModifiedByName: 'Someone Else' },
      { type: 'Flow', name: 'Lead_Router', lastModified: '2026-01-01T00:00:00.000Z' },
    ]);

    const res = await recordDeploySync({
      config: { _configDir: tmp },
      org: 'uat',
      prep: { additive: { ApexClass: ['AccountService'] }, destructive: { Flow: ['Lead_Router'] } },
    });

    expect(res.recorded).toBe(1);
    const db = initCache(cacheDir, 'uat');
    try {
      const apex = getRecordedMembers(db, 'ApexClass');
      expect(apex.get('accountservice')).toMatchObject({
        lastModified: '2026-11-30T10:11:12.000Z',
        lastModifiedById: '005000000000002AAA',
        lastModifiedByName: 'Placeholder Admin',
      });
      expect(apex.get('orderservice')).toMatchObject({ lastModified: '2026-01-01T00:00:00.000Z', lastModifiedByName: 'Someone Else' });
      expect(getRecordedMembers(db, 'Flow').size).toBe(0);
    } finally {
      db.close();
    }
  });

  it('G09: a deployed member it cannot read back keeps a record with no date, so the next deploy reports it as unverified', async () => {
    const print = { info: vi.fn(), warning: vi.fn(), error: vi.fn(), success: vi.fn(), step: vi.fn() };
    stubListing({ ApexClass: sfError(fixture('invalid-type-error')) });
    seedRecord([{ type: 'ApexClass', name: 'AccountService', lastModified: '2026-01-01T00:00:00.000Z' }]);

    const res = await recordDeploySync({ config: { _configDir: tmp }, org: 'uat', prep: { additive: { ApexClass: ['AccountService'] }, destructive: {} }, print });

    expect(res.recorded).toBe(0);
    expect(res.unreadable).toBe(1);
    expect(print.warning).toHaveBeenCalledWith(expect.stringMatching(/could not be read back/i));
    const db = initCache(cacheDir, 'uat');
    try {
      expect(getRecordedMembers(db, 'ApexClass').get('accountservice')).toMatchObject({ lastModified: '' });
    } finally {
      db.close();
    }

    stubListing({ ApexClass: fixture('apexclass') });
    const next = await checkOverwrites({ org: 'uat', additive: { ApexClass: ['AccountService'] }, destructive: {}, cacheDir });
    expect(next.unverified.map((m) => m.name)).toEqual(['AccountService']);
    expect(next.unverified[0].reason).toMatch(/no usable date/i);
    expect(decideOverwriteGuard(next, { mode: 'block' }).block).toBe(true);
  });

  it('G09: a deployed member it could not read back and the org then does not list is changed next time, never new', async () => {
    stubListing({ ApexClass: sfError(fixture('invalid-type-error')) });
    await recordDeploySync({ config: { _configDir: tmp }, org: 'uat', prep: { additive: { ApexClass: ['GhostService'] }, destructive: {} }, print: { info: vi.fn(), warning: vi.fn() } });

    stubListing({ ApexClass: fixture('apexclass') });
    const next = await checkOverwrites({ org: 'uat', additive: { ApexClass: ['GhostService'] }, destructive: {}, cacheDir });

    expect(next.notInOrg).toHaveLength(0);
    expect(next.changed.map((m) => m.name)).toEqual(['GhostService']);
    expect(decideOverwriteGuard(next, { mode: 'block' }).block).toBe(true);
  });
});
