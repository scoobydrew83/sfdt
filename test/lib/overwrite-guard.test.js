import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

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

/*
 * Fixtures under test/fixtures/sf-2.161.16/org-list-metadata/ are the stdout of
 * the installed `sf org list metadata --json` (CLI 2.161.16, plugin-org 7.0.20)
 * run against a local stand-in for the Metadata API listMetadata call. The
 * JSON envelope, the array coercion of a single result and the empty-result
 * warning are the CLI's own; the FileProperties rows follow the schema in the
 * installed jsforce 3.13.4. Ids, names and the org reference are placeholders.
 */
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
    // The CustomField listing holds custom fields only.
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

    const report = await checkOverwrites({ org: 'uat', additive: { CustomObject: ['Idea', 'Shipment__c'] }, destructive: {}, cacheDir });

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
      // A member this deploy did not touch keeps its own record.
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

    // Next deploy: the org lists it again → unverified (the record has no date).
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
