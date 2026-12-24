import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

vi.mock('../../src/lib/org-query.js', async (importOriginal) => ({ ...(await importOriginal()), query: vi.fn() }));

import { query } from '../../src/lib/org-query.js';
import * as callermap from '../../src/lib/callermap-runner.js';

// Rows of a live org at API 68.0, scrubbed (see the README there).
const FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', 'loginhistory-api68');
const LIVE = JSON.parse(fs.readFileSync(path.join(FIXTURES, 'rows.json'), 'utf8')).records;

const SOAP_ROWS = JSON.parse(fs.readFileSync(path.join(FIXTURES, 'soap-login-rows.json'), 'utf8')).records;

const NOW = Date.UTC(2026, 11, 23, 15);
const U = '005000000000000AAA';
/** The grouped answer of the login-history query for one row. */
const group = (over = {}, logins = 1, at = '2026-12-20T10:00:00.000+0000') => ({
  UserId: U, LoginType: 'Remote Access 2.0', LoginSubType: 'OAuth Web Server', ApiType: null, ApiVersion: 'N/A', Application: 'Salesforce CLI',
  ClientVersion: 'N/A', Status: 'Success', logins, firstLogin: at, lastLogin: at, ...over,
});
const SOAP = { LoginType: 'Other Apex API', LoginSubType: 'SOAP API', ApiType: 'SOAP Partner', ApiVersion: '58.0', Application: 'N/A' };
const elf = (day, n = 1) => ({ Id: `0AT${String(n).padStart(15, '0')}`, LogDate: `${day}T00:00:00.000+0000`, Interval: 'Daily', LogFileLength: 100 });
const log = (callers = [], over = {}) => ({ rows: callers.reduce((n, c) => n + c.calls, 0), malformedRows: 0, columnsMissing: [], unlistedCalls: 0, error: null, incomplete: null, callers, ...over });
const call = (over = {}) => ({ client: 'Loader', clientFrom: 'client name', appId: null, userId: U, family: 'REST', version: '66.0', soapLogin: false, calls: 1, ...over });

let logins;
let logs;
let access;
beforeEach(() => {
  vi.clearAllMocks();
  logins = async () => [];
  logs = async () => [];
  access = async () => [{ PermissionsManageUsers: true, PermissionsMonitorLoginHistory: false }];
  query.mockImplementation((org, soql) => {
    if (/FROM LoginHistory/.test(soql)) return logins(soql);
    if (/FROM EventLogFile/.test(soql)) return logs(soql);
    if (/FROM UserPermissionAccess/.test(soql)) return access(soql);
    throw new Error(`unexpected query: ${soql}`);
  });
});
const run = (opts = {}) => callermap.runCallerInventory('dev', { now: NOW, lookbackDays: 7, readLog: vi.fn(async () => log()), ...opts });
const source = (r, id) => r.sources.find((s) => s.id === id);

describe('caller inventory', () => {
  it('U112: adds up sign-ins and calls per client, API type and version, and marks the ones a retirement affects', async () => {
    logins = async () => [group(SOAP, 3, '2026-12-19T01:00:00.000+0000'), group(SOAP, 2, '2026-12-21T01:00:00.000+0000'), group()];
    logs = async () => [elf('2026-12-22')];
    const r = await run({
      readLog: async () => log([
        call({ client: 'Old ETL', family: 'SOAP', version: '58.0', soapLogin: true, calls: 4 }),
        call({ client: 'Old ETL', family: 'SOAP', version: '29.0', calls: 7 }),
        call({ calls: 90 }),
      ]),
    });
    expect(r.status).toBe('affected');
    const affected = r.callers.filter((c) => c.affected.length).map((c) => [c.source, c.client, c.family, c.version, c.count, c.affected]);
    expect(affected).toEqual([
      ['login-history', null, 'SOAP Partner', '58.0', 5, ['soap-login-retirement']],
      ['api-total-usage', 'Old ETL', 'SOAP', '29.0', 7, ['api-7-30-retired']],
      ['api-total-usage', 'Old ETL', 'SOAP', '58.0', 4, ['soap-login-retirement']],
    ]);
    expect(r.callers[0]).toMatchObject({ firstSeen: '2026-12-19', lastSeen: '2026-12-21', userId: U });
    expect(r.summary).toMatchObject({ affected: 3 });
    expect(r.rules.checked).toMatch(/^\d{4}-/);
  });

  it('U112: counts the rows a live CLI sign-in leaves (ApiVersion N/A, ApiType null) as unknown, never as current or old', async () => {
    logins = async () => LIVE.map((r) => group(r, 1, r.LoginTime));
    const r = await run();
    // The live rows hold one refused username-password sign-in: the only affected one.
    expect(r.callers.filter((c) => c.affected.length).map((c) => [c.loginSubType, c.failed])).toEqual([['OAuth Username-Password', 1]]);
    expect(r.callers.every((c) => c.version === null)).toBe(true);
    expect(r.summary.unknownVersion).toBe(5);
    expect(r.conclusion).toMatch(/5 .*no API version/);
  });

  it('U112: the conclusion leads with the unknown count when nothing that was read has a version', async () => {
    logins = async () => LIVE.map((r) => group(r, 1, r.LoginTime));
    let r = await run();
    expect(r.conclusion).toMatch(/^5 of 5 sign-in\(s\) or call\(s\) have no API version on record, so they are neither cleared nor counted as old\. 1 caller\(s\) affected /);
    expect(r.conclusion.match(/no API version/g)).toHaveLength(1);
    logins = async () => [group({}, 4)];
    r = await run();
    expect(r.status).toBe('none-found');
    expect(r.conclusion).toMatch(/^4 of 4 .*\. No affected callers in what was read: /);
    // One call with a version: the answer comes first, the unknown ones after it.
    logs = async () => [elf('2026-12-22')];
    r = await run({ readLog: async () => log([call()]) });
    expect(r.conclusion).toMatch(/^No affected callers .*\. 4 of 5 sign-in\(s\) or call\(s\) have no API version/);
  });

  it('U112: only filters LoginHistory on fields a live org lets a query filter', async () => {
    await run();
    const soql = query.mock.calls.map((c) => c[1]).find((q) => /FROM LoginHistory/.test(q));
    const filterable = new Set(JSON.parse(fs.readFileSync(path.join(FIXTURES, 'fields.json'), 'utf8')).filter((f) => f.filterable).map((f) => f.name));
    const where = /WHERE (.*?) GROUP BY/.exec(soql)[1];
    for (const f of where.match(/\b[A-Z][A-Za-z]+(?= [<>=])/g)) expect(filterable.has(f), f).toBe(true);
    const fields = new Map(JSON.parse(fs.readFileSync(path.join(FIXTURES, 'fields.json'), 'utf8')).map((f) => [f.name, f]));
    for (const f of /GROUP BY (.*?) LIMIT/.exec(soql)[1].split(', ')) expect(fields.get(f)?.groupable, f).toBe(true);
  });

  it('U112: "no affected callers" names the window and sources that were read', async () => {
    logins = async () => [group()];
    logs = async () => [elf('2026-12-22')];
    const r = await run({ readLog: async () => log([call({ calls: 3 })]) });
    expect(r.status).toBe('none-found');
    expect(r.complete).toBe(false);
    expect(r.conclusion).toMatch(/^No affected callers in what was read: /);
    expect(r.conclusion).toContain('2026-12-20 to 2026-12-20');
    expect(r.conclusion).toContain('2026-12-22 to 2026-12-22');
    expect(r.conclusion).toMatch(/not an answer for the whole 7 days/);
    const usage = source(r, 'api-total-usage');
    expect(usage).toMatchObject({ status: 'partial', available: { oldest: '2026-12-22', newest: '2026-12-22' } });
    expect(usage.missing.join(' ')).toMatch(/no log for 6 of the 7 days/);
  });

  it('U112: an org with no API Total Usage log yet is "no log", with the reasons, not "no old callers"', async () => {
    const r = await run();
    expect(r.status).toBe('no-data');
    expect(r.conclusion).not.toMatch(/No affected callers/);
    const usage = source(r, 'api-total-usage');
    expect(usage.status).toBe('empty');
    expect(usage.missing.join(' ')).toMatch(/Generate Event Log Files/);
  });

  it('U112: a source that cannot be read is named with its reason, and both together are "unreadable"', async () => {
    logs = async () => { throw new Error("sObject type 'EventLogFile' is not supported."); };
    logins = async () => [group()];
    let r = await run();
    expect(source(r, 'api-total-usage')).toMatchObject({ status: 'unreadable', available: null });
    expect(source(r, 'api-total-usage').missing[0]).toMatch(/not supported.*View Event Log Files/);
    expect(r.conclusion).toMatch(/API Total Usage event logs could not be read/);
    expect(r.complete).toBe(false);
    logins = async () => { throw new Error('INVALID_SESSION_ID'); };
    r = await run();
    expect(r.status).toBe('unreadable');
  });

  it('U112: a log that fails to download or was cut makes the source partial and says which day', async () => {
    logs = async () => [elf('2026-12-22', 1), elf('2026-12-21', 2), elf('2026-12-20', 3)];
    const answers = [log([call()]), log([], { error: 'HTTP 500' }), log([call()], { incomplete: 'the file ends inside a quoted field' })];
    const r = await run({ readLog: vi.fn(async () => answers.shift()) });
    const missing = source(r, 'api-total-usage').missing.join(' | ');
    expect(missing).toMatch(/2026-12-21.*HTTP 500/);
    expect(missing).toMatch(/2026-12-20.*ends inside/);
    expect(source(r, 'api-total-usage').status).toBe('partial');
  });

  it('U112: a user who sees only their own logins gets a partial source, not an all-clear', async () => {
    access = async () => [{ PermissionsManageUsers: false, PermissionsMonitorLoginHistory: false }];
    logins = async () => [group()];
    const r = await run();
    expect(source(r, 'login-history').status).toBe('partial');
    expect(source(r, 'login-history').missing.join(' ')).toMatch(/only the running user's own logins/);
  });

  it('U112: splits the window when an aggregate query is full, and counts nothing twice', async () => {
    const span = (soql) => /LoginTime >= (\S+) AND LoginTime < (\S+)/.exec(soql).slice(1).map((d) => Date.parse(d));
    const full = Array.from({ length: 2000 }, (_, i) => group({ Application: `App ${i}` }));
    logins = async (soql) => {
      const [a, b] = span(soql);
      return b - a > 2 * 86_400_000 ? full : [group(SOAP, 1, new Date(a).toISOString())];
    };
    const r = await run();
    const windows = query.mock.calls.map((c) => c[1]).filter((q) => /FROM LoginHistory/.test(q)).map(span);
    const used = windows.filter(([a, b]) => b - a <= 2 * 86_400_000).sort((x, y) => x[0] - y[0]);
    // The slices that were used meet end to end and cover the 7 days.
    expect(used[0][0]).toBe(NOW - 7 * 86_400_000);
    expect(used.at(-1)[1]).toBe(NOW);
    for (let i = 1; i < used.length; i++) expect(used[i][0]).toBe(used[i - 1][1]);
    expect(source(r, 'login-history').total).toBe(used.length);
    expect(source(r, 'login-history').status).toBe('read');
  });

  it('U112: stops after a bounded number of queries and says from which time the sign-ins were read', async () => {
    logins = async () => Array.from({ length: 2000 }, (_, i) => group({ Application: `App ${i}` }));
    const r = await run();
    const n = query.mock.calls.filter((c) => /FROM LoginHistory/.test(c[1])).length;
    expect(n).toBeLessThanOrEqual(100);
    expect(source(r, 'login-history').status).toBe('partial');
    expect(source(r, 'login-history').missing.join(' ')).toMatch(/limit/);
  });

  it('U112: browser sign-ins are left out and counted', async () => {
    logins = async () => [group({ LoginType: 'Application', LoginSubType: null, Application: 'Browser' }, 12), group()];
    const r = await run();
    expect(r.callers).toHaveLength(1);
    expect(source(r, 'login-history').notes.join(' ')).toMatch(/12 .*browser/);
  });

  it('U112: a browser sign-in through single sign-on is not an API caller; an API sign-in never counts as one', async () => {
    const sso = (over, n) => group({ LoginSubType: null, ApiType: 'N/A', ApiVersion: 'N/A', Application: 'Browser', ...over }, n);
    logins = async () => [
      sso({ LoginType: 'SAML Sfdc Initiated SSO' }, 900), sso({ LoginType: 'Third Party SSO', ApiType: null }, 3), sso({ LoginType: 'Lightning Login' }, 2),
      sso({ LoginType: 'Salesforce.com Website', LoginSubType: 'UI Username-Password', Application: 'N/A' }, 1),
    ];
    let r = await run();
    expect(r.callers).toEqual([]);
    expect(source(r, 'login-history')).toMatchObject({ total: 0, notes: [expect.stringMatching(/^906 browser sign-in/)] });
    logins = async () => [
      sso({ LoginType: 'Remote Access 2.0', LoginSubType: 'OAuth Web Server' }), // a connected app that is called "Browser"
      sso({ LoginType: 'Other Apex API' }), sso({ LoginType: 'SAML Sfdc Initiated SSO', ApiVersion: '58.0' }), sso({ LoginType: 'Application', LoginSubType: 'SOAP API' }),
    ];
    r = await run();
    expect(source(r, 'login-history').total).toBe(4);
  });

  it('U112: with only browser sign-ins it does not say that no sign-in was there', async () => {
    logins = async () => [group({ LoginType: 'Application', LoginSubType: null, Application: 'Browser' }, 12)];
    const r = await run();
    expect(r.status).toBe('no-data');
    expect(r.conclusion).toMatch(/^No API sign-in or API call was there to read/);
  });

  it('U112: refused SOAP login() attempts of a live org are affected callers, with their failures counted', async () => {
    logins = async () => SOAP_ROWS.map((row) => group({ LoginSubType: null, ...row }, 1, row.LoginTime));
    const r = await run();
    expect(r.callers.map((c) => [c.family, c.version, c.client, c.soapLogin, c.failed, c.affected])).toEqual([
      ['SOAP Partner', '31.0', null, true, 1, ['api-31-40-deprecation', 'soap-login-retirement']],
      ['SOAP Enterprise', '31.0', null, true, 1, ['api-31-40-deprecation', 'soap-login-retirement']],
    ]);
  });

  it('U112: sample logs from 2021 are not history of a window they are outside of', async () => {
    logs = async () => [elf('2021-11-15', 7)];
    const readLog = vi.fn(async () => log([call({ version: '29.0' })]));
    const r = await run({ readLog });
    expect(readLog).not.toHaveBeenCalled();
    expect(r.status).toBe('no-data');
    expect(source(r, 'api-total-usage')).toMatchObject({ status: 'empty', available: { oldest: null }, total: 0 });
    logs = async () => [elf('2026-12-22', 1), elf('2021-11-15', 7)];
    expect(source(await run({ readLog }), 'api-total-usage').available).toMatchObject({ oldest: '2026-12-22', newest: '2026-12-22' });
    expect(readLog).toHaveBeenCalledTimes(1);
  });

  it('U112: a day that only has hourly logs is not said to be fully read', async () => {
    logs = async (soql) => (/Interval = 'Daily'/.test(soql) ? [] : [{ ...elf('2026-12-22'), Interval: 'Hourly' }]);
    const r = await run({ lookbackDays: 1, readLog: async () => log([call()]) });
    expect(source(r, 'api-total-usage').missing.join(' ')).toMatch(/hourly logs of 2026-12-22.*may not cover/);
    expect(r.complete).toBe(false);
  });

  it('U112: does not guess about connected apps when the log has no CONNECTED_APP_ID column', async () => {
    logs = async () => [elf('2026-12-22', 1), elf('2026-12-21', 2)];
    const answers = [log([call({ calls: 5 })], { columnsMissing: ['CONNECTED_APP_ID'] }), log([call({ calls: 1 }), call({ appId: '0H4000000000001AAA', calls: 2 })])];
    let r = await run({ readLog: async () => answers.shift() });
    // Only the log with the column is counted.
    expect(source(r, 'api-total-usage').notes.join(' ')).toMatch(/1 of 3 call\(s\) have no connected app id/);
    r = await run({ readLog: async () => log([call()], { columnsMissing: ['CONNECTED_APP_ID'] }) });
    expect(source(r, 'api-total-usage').notes).toEqual([]);
    expect(source(r, 'api-total-usage').missing.join(' ')).toMatch(/no CONNECTED_APP_ID column/);
  });

  it('U112: masks usernames and addresses in the error texts it reports', async () => {
    logins = async () => { throw new Error('No authorization information found for jane@example.com.'); };
    logs = async () => [elf('2026-12-22')];
    access = async () => { throw new Error('jane@example.com may not'); };
    let r = await run({ readLog: async () => log([], { error: 'The org identified by username jane@example.com does not exist' }) });
    expect(JSON.stringify(r)).not.toMatch(/jane|example\.com/);
    expect(source(r, 'login-history').missing[0]).toContain('<email>');
    logins = async () => [group()];
    logs = async () => { throw new Error('jane@example.com refused'); };
    r = await run();
    expect(JSON.stringify(r)).not.toMatch(/jane|example\.com/);
  });

  it('U112: says which calls a log cannot tie to an app', async () => {
    logs = async () => [elf('2026-12-22')];
    const r = await run({ readLog: async () => log([call({ client: null, clientFrom: null, calls: 6 }), call({ appId: '0H4000000000001AAA', calls: 2 })]) });
    expect(source(r, 'api-total-usage').notes.join(' ')).toMatch(/6 of 8 call\(s\) have no connected app id/);
  });

  describe('with an archive', () => {
    const orgId = '00D000000000001AAA';
    let root;
    beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'inventory-')); });
    afterEach(() => fs.rmSync(root, { recursive: true, force: true }));
    const stored = (over = {}) => ({ id: 'old', interval: 'Daily', length: 9, rows: 7, incomplete: null, totals: [], unlistedCalls: 0, columnsMissing: [], callers: [call({ client: 'Old ETL', family: 'SOAP', version: '29.0', calls: 7 })], ...over });
    const day = (d, usageLogs) => {
      const dir = path.join(root, 'evidence-archive', orgId, 'days');
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, `${d}.json`), JSON.stringify({ schema: 1, day: d, usage: { logs: usageLogs } }));
    };
    const read = (opts = {}) => run({ lookbackDays: 3, logDir: root, orgIdFn: async () => orgId, ...opts });
    const usage = (r) => source(r, 'api-total-usage');

    it('G06: a day that was archived only in part is used and named as partial, not dropped', async () => {
      day('2026-12-21', [stored({ incomplete: 'only 5 of 9 bytes came back' })]);
      day('2026-12-20', [stored({ id: 'h1', interval: 'Hourly' })]);
      const r = await read();
      expect(r.status).toBe('affected');
      expect(r.callers).toEqual([expect.objectContaining({ client: 'Old ETL', version: '29.0', count: 14 })]);
      expect(usage(r).missing.join(' | ')).toMatch(/only part of 2026-12-21.*5 of 9 bytes/);
      expect(usage(r).missing.join(' | ')).toMatch(/only part of 2026-12-20.*hourly/);
      expect(usage(r).missing.join(' | ')).not.toMatch(/no log exists/);
      expect(usage(r)).toMatchObject({ status: 'partial', available: { oldest: '2026-12-20', newest: '2026-12-21' }, history: { daysRead: 0 } });
      expect(r.complete).toBe(false);
    });

    it('G06: the org\'s own complete log replaces a partial or hourly archive day, and nothing counts twice', async () => {
      day('2026-12-22', [stored({ incomplete: 'cut' })]);
      day('2026-12-21', [stored({ id: 'h1', interval: 'Hourly' }), stored({ id: 'h2', interval: 'Hourly' })]);
      logs = async () => [{ ...elf('2026-12-22'), Id: 'old' }, elf('2026-12-21', 2)];
      const r = await read({ readLog: async () => log([call({ client: 'Old ETL', family: 'SOAP', version: '29.0', calls: 20 })]) });
      expect(r.callers).toEqual([expect.objectContaining({ count: 40 })]);
      expect(usage(r).missing.join(' ')).not.toMatch(/only part/);
      expect(usage(r).notes.join(' ')).not.toMatch(/archive/);
    });

    it('G06: when the org\'s log cannot be read, or gives less, the partial archive day still counts', async () => {
      day('2026-12-22', [stored({ incomplete: 'cut' })]);
      logs = async () => [{ ...elf('2026-12-22'), Id: 'old' }];
      let r = await read({ readLog: async () => log([], { error: 'HTTP 500' }) });
      expect(r.callers).toEqual([expect.objectContaining({ count: 7 })]);
      r = await read({ readLog: async () => log([call({ calls: 2 })], { incomplete: 'cut again' }) });
      expect(r.callers).toEqual([expect.objectContaining({ count: 7 })]);
    });

    it('G06: an archived log without the CONNECTED_APP_ID column gets no note about connected apps', async () => {
      day('2026-12-22', [stored({ columnsMissing: ['CONNECTED_APP_ID'] })]);
      const r = await read();
      expect(usage(r).notes.join(' ')).not.toMatch(/connected app id/);
      expect(usage(r).missing.join(' ')).toMatch(/no CONNECTED_APP_ID column/);
    });

    it('G06: an archive file with fields missing is named, and the rest is still read', async () => {
      day('2026-12-21', [stored({ callers: undefined })]);
      logs = async () => [elf('2026-12-22')];
      const r = await read({ readLog: async () => log([call()]) });
      expect(usage(r).missing.join(' ')).toMatch(/2026-12-21\.json cannot be read \(.*callers/);
      expect(usage(r).total).toBe(1);
    });
  });

  it('G06: days the org no longer has come from the archive, are named as such and are not downloaded again', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'inventory-'));
    try {
      const orgId = '00D000000000001AAA';
      const dir = path.join(root, 'evidence-archive', orgId, 'days');
      fs.mkdirSync(dir, { recursive: true });
      const day = (d) => fs.writeFileSync(path.join(dir, `${d}.json`), JSON.stringify({
        schema: 1, day: d, usage: { logs: [{ id: 'x', interval: 'Daily', length: 1, rows: 7, incomplete: null, totals: [], unlistedCalls: 0, callers: [call({ client: 'Old ETL', version: '29.0', calls: 7 })] }] },
      }));
      for (const d of ['2026-12-20', '2026-12-21']) day(d);
      logs = async () => [elf('2026-12-22', 1), elf('2026-12-21', 2)];
      const readLog = vi.fn(async () => log([call()]));
      const r = await run({ readLog, logDir: root, orgIdFn: async () => orgId });
      expect(readLog).toHaveBeenCalledTimes(1);
      const usage = source(r, 'api-total-usage');
      expect(usage.available).toMatchObject({ oldest: '2026-12-20', newest: '2026-12-22' });
      expect(usage.notes.join(' ')).toMatch(/2 day\(s\) come from the local archive.*2026-12-20 to 2026-12-21/);
      expect(r.callers.find((c) => c.client === 'Old ETL')).toMatchObject({ count: 14, firstSeen: '2026-12-20', lastSeen: '2026-12-21' });
      // Another org's archive is never used.
      const other = await run({ readLog, logDir: root, orgIdFn: async () => '00D000000000002AAA' });
      expect(other.callers.some((c) => c.client === 'Old ETL')).toBe(false);
      const unknown = await run({ readLog, logDir: root, orgIdFn: async () => null });
      expect(source(unknown, 'api-total-usage').missing.join(' ')).toMatch(/org id could not be read/);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
