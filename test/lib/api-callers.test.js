import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

vi.mock('execa', () => ({ execa: vi.fn() }));

import { execa } from 'execa';
import { readCsvRows, downloadEventLogFile, parseCsv } from '../../src/lib/api-usage-log.js';
import { callerRules, matchCallerRules, cleanClientName, maskErrorText, CallerTally, readCallerLog, normalizeVersion } from '../../src/lib/api-callers.js';

const HEADER = '"EVENT_TYPE","TIMESTAMP","REQUEST_ID","USER_ID","API_FAMILY","API_VERSION","API_RESOURCE","CLIENT_NAME","CONNECTED_APP_ID","CONNECTED_APP_NAME","CLIENT_IP","USER_ID_DERIVED"';
const row = ({ family = 'REST', version = '66.0', resource = '/v66.0/query', client = '', appId = '', appName = '', user = '005000000000000AAA' } = {}) =>
  `"ApiTotalUsage","20261210000000.000","REQ0","005000000000000","${family}","${version}","${resource}","${client}","${appId}","${appName}","192.0.2.1","${user}"`;

let dir;
beforeEach(() => {
  vi.clearAllMocks();
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'callers-'));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

/** `sf api request rest --stream-to-file <file>`: writes the body and exits 0, whatever the HTTP status was. */
const streams = (body, { exitCode = 0, stdout = '{"status":0,"result":{"statusCode":0,"headers":{},"body":""}}' } = {}) =>
  execa.mockImplementationOnce(async (_cmd, argv) => {
    fs.writeFileSync(argv[argv.indexOf('--stream-to-file') + 1], body);
    return { exitCode, stdout, stderr: '' };
  });

const read = (csv, opts = {}) => {
  streams(csv);
  return readCallerLog('dev', { Id: '0AT000000000001AAA', LogFileLength: Buffer.byteLength(csv), ...opts.log }, { eventType: 'ApiTotalUsage', ...opts });
};

describe('streaming CSV', () => {
  const file = (text) => {
    const p = path.join(dir, 'x.csv');
    fs.writeFileSync(p, text);
    return p;
  };

  it('U112: reads quotes, commas, newlines and CRLF the same at every chunk size', async () => {
    const csv = '\uFEFF"A","B"\r\n"x, y","say ""hi"""\r\n"multi\r\nline",""\r\nplain,é\n';
    const want = parseCsv(csv.replace(/^\uFEFF/, ''));
    for (const highWaterMark of [1, 2, 3, 7, 1024]) {
      const rows = [];
      const end = await readCsvRows(file(csv), (r) => rows.push(r), { highWaterMark });
      expect(rows, `chunk ${highWaterMark}`).toEqual(want);
      expect(end).toEqual({ unterminated: false });
    }
  });

  it('U112: says when the file ends inside a quoted field (a cut file)', async () => {
    expect(await readCsvRows(file('"A"\n"cut he'), () => {})).toEqual({ unterminated: true });
  });

  it('U112: refuses a row that does not end, instead of holding the file in memory', async () => {
    await expect(readCsvRows(file(`"A"\n"${'x'.repeat(5000)}`), () => {}, { maxRowChars: 1000 })).rejects.toThrow(/longer than/);
  });
});

describe('downloading a log to a file', () => {
  const get = () => downloadEventLogFile('dev', '0AT000000000001AAA', { toFile: path.join(dir, 'log.csv') });

  it('U112: streams to the file with the core command, never through stdout', async () => {
    streams(`${HEADER}\n${row()}\n`);
    expect(await get()).toMatchObject({ file: path.join(dir, 'log.csv') });
    const argv = execa.mock.calls[0][1];
    expect(argv.slice(0, 3)).toEqual(['api', 'request', 'rest']);
    expect(argv[3]).toMatch(/\/sobjects\/EventLogFile\/0AT000000000001AAA\/LogFile$/);
  });

  it('U112: an HTTP error saved as the file is an error, not a log', async () => {
    streams('[{"message":"The requested resource does not exist","errorCode":"NOT_FOUND"}]');
    expect((await get()).error).toMatch(/requested resource does not exist/);
    streams('<!DOCTYPE html><html><body>Login</body></html>');
    expect((await get()).error).toMatch(/HTML page/);
    streams('');
    expect((await get()).error).toMatch(/empty/);
  });

  it('U112: a transfer that breaks off (sf exits 1) is an error even though a file exists', async () => {
    streams(`${HEADER}\n`, { exitCode: 1, stdout: '{"name":"ReadError","message":"The server aborted pending request","exitCode":1}' });
    expect((await get()).error).toMatch(/aborted/);
  });
});

describe('retirement rules', () => {
  it('U112: every rule says what, which versions or logins, when and where Salesforce says it, and when it was checked', () => {
    const { checked, rules } = callerRules();
    expect(checked).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(rules.map((r) => r.id)).toEqual([
      'api-7-30-retired', 'api-31-40-deprecation', 'soap-login-retirement', 'oauth-username-password-flow', 'oauth-user-agent-flow',
    ]);
    for (const r of rules) {
      expect(r.title, r.id).toBeTruthy();
      expect(r.appliesTo, r.id).toBeTruthy();
      expect(r.when, r.id).toBeTruthy();
      expect(r.source, r.id).toMatch(/^https:\/\/([a-z]+\.)*salesforce\.com\//);
    }
    expect(rules.find((r) => r.id === 'oauth-username-password-flow').when).toBe('20 February 2027');
    expect(rules.find((r) => r.id === 'soap-login-retirement').when).toBe("Summer '27");
  });

  const ids = (c) => matchCallerRules(c);
  it('U112: versions 7.0-30.0 and 31.0-40.0 match their own rule; 41.0 and later match none', () => {
    expect(ids({ version: '30.0' })).toEqual({ affected: ['api-7-30-retired'], possible: [] });
    expect(ids({ version: '31.0' })).toEqual({ affected: ['api-31-40-deprecation'], possible: [] });
    expect(ids({ version: '40.0' })).toEqual({ affected: ['api-31-40-deprecation'], possible: [] });
    expect(ids({ version: '41.0' })).toEqual({ affected: [], possible: [] });
  });

  it('U112: versions below 7.0 are retired too, as in `monitor deprecated-api`', () => {
    for (const version of ['2.0', '5.0', '6.0', '7.0']) expect(ids({ version }).affected, version).toEqual(['api-7-30-retired']);
    expect(callerRules().rules[0].title).toMatch(/30\.0 and below/);
  });

  it('U112: SOAP login() retires on 31.0-64.0; without a version it may, and other SOAP calls do not', () => {
    expect(ids({ version: '58.0', soapLogin: true }).affected).toEqual(['soap-login-retirement']);
    expect(ids({ version: '31.0', soapLogin: true }).affected).toEqual(['api-31-40-deprecation', 'soap-login-retirement']);
    expect(ids({ version: '64.0', soapLogin: true }).affected).toEqual(['soap-login-retirement']);
    expect(ids({ version: '65.0', soapLogin: true })).toEqual({ affected: [], possible: [] });
    expect(ids({ version: null, soapLogin: true })).toEqual({ affected: [], possible: ['soap-login-retirement'] });
    expect(ids({ version: '58.0', soapLogin: false }).affected).toEqual([]);
  });

  it('U112: an unknown version without a SOAP login is neither affected nor cleared by a guess', () => {
    expect(ids({ version: null })).toEqual({ affected: [], possible: [] });
  });

  it('U112: the two OAuth flows are told apart by the LoginSubType values a live org returned', () => {
    expect(ids({ version: null, loginSubType: 'OAuth Username-Password' }).affected).toEqual(['oauth-username-password-flow']);
    expect(ids({ version: null, loginSubType: 'OAuth JWT Bearer' }).affected).toEqual([]);
  });

  it('U112: "N/A", null and blank are an unknown version', () => {
    for (const v of ['N/A', null, undefined, '', 'x']) expect(normalizeVersion(v)).toBeNull();
    expect(normalizeVersion('29')).toBe('29.0');
  });
});

describe('client names', () => {
  it('U112: masks addresses and ids of sessions that a client put in its own name', () => {
    expect(cleanClientName('Loader for jane.doe@example.com')).toBe('Loader for <email>');
    expect(cleanClientName('sid=00D000000000000!AQEAQFAKEfake.token_1 loader')).not.toMatch(/AQEAQ/);
    expect(cleanClientName('host 192.0.2.44 sync')).toBe('host <ip> sync');
    // GUARD(adr: 0039): a secret scanner would block the push
    const part = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
    const madeUpToken = `${part({ alg: 'HS256' })}.${part({ sub: '1234' })}.abcDEF123456`;
    expect(madeUpToken).toMatch(/^eyJ/);
    expect(cleanClientName(madeUpToken)).not.toMatch(/eyJ/);
    expect(cleanClientName('a\u001b[31mb')).toBe('a[31mb');
    expect(cleanClientName('x'.repeat(500)).length).toBeLessThanOrEqual(80);
    for (const v of ['', null, 'N/A', '  ']) expect(cleanClientName(v)).toBeNull();
    expect(cleanClientName('Data Loader Bulk/66.0.0')).toBe('Data Loader Bulk/66.0.0');
  });

  it('U112: masks IPv6 addresses in every way of writing them, and leaves names with :: alone', () => {
    for (const ip of ['2001:db8::1', 'fe80::1', '::1', '2001:DB8:0:0:0:0:0:1', '::ffff:192.0.2.1', 'fe80::1%eth0', '2001:db8::']) {
      expect(cleanClientName(`host ${ip} sync`), ip).toBe('host <ip> sync');
      expect(cleanClientName(ip), ip).toBe('<ip>');
    }
    expect(cleanClientName('http://[2001:db8::1]:8443/x')).toBe('http://[<ip>]:8443/x');
    expect(cleanClientName('addr:fe80::1')).toBe('addr:<ip>');
    expect(cleanClientName('host 2001:db8::1: refused')).toBe('host <ip>: refused');
    for (const name of ['SOAP::Lite/Perl/0.710', 'WWW::Salesforce', 'std::x', 'at 12:30:45', '::']) expect(cleanClientName(name), name).toBe(name);
  });

  it('U112: keeps the version of a client, so that two versions stay two clients', () => {
    for (const name of ['DataLoader/4.5.2.1', 'DataLoader/4.5.3.0', 'Data Loader Bulk/66.0.0.1', 'my-etl/4.12.0.3 (Linux)', 'Mozilla/5.0 Chrome/143.0.0.0 Safari/537.36']) {
      expect(cleanClientName(name), name).toBe(name);
    }
  });

  it('U112: still masks an IPv4 address, and four numbers that may be one', () => {
    for (const [raw, clean] of [
      ['4.5.2.1', '<ip>'], ['[4.5.2.1]', '[<ip>]'], ['(4.5.2.1)', '(<ip>)'], ['DataLoader 4.5.2.1', 'DataLoader <ip>'],
      ['4.5.2.1:8443', '<ip>:8443'], ['DataLoader/4.5.2.1:8443', 'DataLoader/<ip>:8443'],
      ['http://4.5.2.1/x', 'http://<ip>/x'], ['http://proxy1/4.5.2.1', 'http://proxy1/<ip>'], ['/4.5.2.1', '/<ip>'], ['ETL/4.5.2.1/24', 'ETL/<ip>/24'],
      ['host/4.5.2.1', 'host/<ip>'], ['dbserver01/4.5.2.1', 'dbserver01/<ip>'], ['etl-host-prod/4.5.2.1', 'etl-host-prod/<ip>'], ['db.example.com/4.5.2.1', 'db.example.com/<ip>'],
      ['ETL/192.0.2.44', 'ETL/<ip>'], ['ETL/10.0.0.1', 'ETL/<ip>'], ['ETL/52.14.88.21', 'ETL/<ip>'],
    ]) expect(cleanClientName(raw), raw).toBe(clean);
  });

  it('U112: keeps a module name whose parts are hex letters, and masks the same letters written as an address', () => {
    for (const name of ['Ada::Beef', 'Ada::Beef/0.710', 'Perl Ada::Beef: x']) expect(cleanClientName(name), name).toBe(name);
    for (const ip of ['ada::beef', 'ADA::BEEF', 'Ada::1', 'Ada::Beef%eth0']) expect(cleanClientName(ip), ip).toBe('<ip>');
  });

  it('U112: takes no time over a long text without a break in it', () => {
    const t = performance.now();
    for (const part of ["a'", 'a:', 'a.', '1.', '%40', 'a@']) cleanClientName(part.repeat(32_768));
    expect(performance.now() - t).toBeLessThan(1000);
  });

  it('U112: masks an address written with %40', () => {
    expect(cleanClientName('u=jane%40example.com x')).not.toMatch(/jane|example/);
  });
});

describe('error texts', () => {
  it('G06: masks a long text without an address in it quickly', () => {
    const t = performance.now();
    maskErrorText('a'.repeat(200_000));
    maskErrorText(`${'a.'.repeat(100_000)}@`);
    expect(performance.now() - t).toBeLessThan(2000);
  });

  it('G06: caps the text before it masks, so odd text without a break takes no time either', () => {
    const t = performance.now();
    for (const part of ["a'", 'a:', 'a.', '1.', '%40', 'a@']) maskErrorText(part.repeat(32_768));
    expect(performance.now() - t).toBeLessThan(1000);
    for (let pad = 1960; pad <= 2000; pad++) {
      const masked = maskErrorText(`${'x'.repeat(pad - 1)} jane.o'neil@example.com ${'y '.repeat(500)}`);
      expect(masked, String(pad)).not.toMatch(/jane|neil/);
      expect(masked).toMatch(/…$/);
    }
    expect(maskErrorText('short text')).toBe('short text');
  });

  it('G06: in an error text a name in front of an IPv4 address does not make it a version', () => {
    expect(maskErrorText('connect to etl/4.5.2.1 refused')).toBe('connect to etl/<ip> refused');
  });

  it('G06: one helper masks usernames, addresses, user ids and session ids, and keeps the rest', () => {
    expect(maskErrorText('The org identified by username jane.doe@example.com does not appear to exist.')).toBe('The org identified by username <email> does not appear to exist.');
    expect(maskErrorText("No authorization for 'o'neil@example.com'")).not.toMatch(/neil|example/);
    expect(maskErrorText('refused for 192.0.2.7 and 2001:db8::7')).toBe('refused for <ip> and <ip>');
    expect(maskErrorText('user 005000000000001AAA, sid 00D000000000001!AQEAQfake.token')).not.toMatch(/005000|AQEAQ/);
    expect(maskErrorText('No authorization information found for jane@exam')).not.toMatch(/jane/);
    expect(maskErrorText('/p/logs/evidence-archive/00D000000000001AAA/days/2026-12-22.json: HTTP 500 (sf 2.161.16)')).toBe('/p/logs/evidence-archive/00D000000000001AAA/days/2026-12-22.json: HTTP 500 (sf 2.161.16)');
    expect(maskErrorText(undefined)).toBe('');
  });
});

describe('counting callers in a log', () => {
  it('U112: one caller per client, family and version, with the SOAP login() call kept apart', async () => {
    const csv = [HEADER,
      row({ family: 'SOAP', version: '58.0', resource: 'login', client: 'Old, "ETL"'.replace(/"/g, '""') }),
      row({ family: 'SOAP', version: '58.0', resource: 'query', client: 'Old, "ETL"'.replace(/"/g, '""') }),
      row({ family: 'SOAP', version: '58.0', resource: 'query', client: 'Old, "ETL"'.replace(/"/g, '""') }),
      row({ version: '66.0', appId: '0H4000000000001', appName: 'New app' }),
      ''].join('\n');
    const r = await read(csv);
    expect(r).toMatchObject({ rows: 4, malformedRows: 0, columnsMissing: [], error: null, incomplete: null });
    const seen = r.callers.map((c) => [c.client, c.family, c.version, c.soapLogin, c.appId, c.calls]);
    expect(seen).toContainEqual(['Old, "ETL"', 'SOAP', '58.0', true, null, 1]);
    expect(seen).toContainEqual(['Old, "ETL"', 'SOAP', '58.0', false, null, 2]);
    expect(seen).toContainEqual(['New app', 'REST', '66.0', false, '0H4000000000001', 1]);
    expect(JSON.stringify(r)).not.toMatch(/192\.0\.2\.1|REQ0|\/v66\.0\/query/);
  });

  it('U112: reads columns by name, so a log with other columns in another order gives the same answer', async () => {
    const r = await read('"API_VERSION","NEW_COLUMN","USER_ID"\n"29.0","x","005000000000000"\n');
    expect(r.callers).toEqual([expect.objectContaining({ version: '29.0', client: null, family: null, userId: '005000000000000', calls: 1 })]);
    expect(r.columnsMissing).toEqual(['API_FAMILY', 'API_RESOURCE', 'CLIENT_NAME', 'CONNECTED_APP_ID']);
  });

  it('U112: a log without API_VERSION, a cut log and a short log are not read as clean', async () => {
    expect((await read('"EVENT_TYPE","URI"\n"ApiTotalUsage","/x"\n')).error).toMatch(/no API_VERSION column/);
    expect((await read(`${HEADER}\n${row()}\n"ApiTotalUsage","2026`)).incomplete).toMatch(/ends inside/);
    expect((await read(`${HEADER}\n${row()}\n`, { log: { LogFileLength: 99999 } })).incomplete).toMatch(/of 99999 bytes/);
    expect((await read(`${HEADER}\n${row()}\n"ApiTotalUsage","x"\n`))).toMatchObject({ rows: 2, malformedRows: 1, incomplete: expect.stringMatching(/1 row/) });
  });

  it('U112: deletes the downloaded log whether it could be read or not', async () => {
    let used;
    execa.mockImplementationOnce(async (_c, argv) => {
      used = argv[argv.indexOf('--stream-to-file') + 1];
      fs.writeFileSync(used, '"EVENT_TYPE"\n"x"\n');
      expect(fs.statSync(path.dirname(used)).mode & 0o077).toBe(0);
      return { exitCode: 0, stdout: '{}', stderr: '' };
    });
    await readCallerLog('dev', { Id: '0AT000000000001AAA' }, { eventType: 'ApiTotalUsage' });
    expect(used).toBeTruthy();
    expect(fs.existsSync(path.dirname(used))).toBe(false);
  });

  it('U112: refuses a log over the size limit without downloading it', async () => {
    const r = await readCallerLog('dev', { Id: '0AT000000000001AAA', LogFileLength: 5e12 }, { eventType: 'ApiTotalUsage' });
    expect(r.error).toMatch(/over the/);
    expect(execa).not.toHaveBeenCalled();
  });

  it('U112: a CompositeApi log without API_VERSION takes the version from the request URI and keeps no URI', async () => {
    const csv = '"EVENT_TYPE","URI","USER_ID"\n"CompositeApi","/services/data/v38.0/composite?sid=secret","005000000000000"\n"CompositeApi","/other","005000000000000"\n';
    const r = await read(csv, { eventType: 'CompositeApi' });
    expect(r.callers.map((c) => [c.family, c.version, c.calls])).toEqual([['REST', '38.0', 1], ['REST', null, 1]]);
    expect(JSON.stringify(r)).not.toMatch(/secret|services\/data/);
  });
});

describe('CallerTally', () => {
  it('U112: over its limit it stops naming callers but still counts every affected call', () => {
    const t = new CallerTally({ maxCallers: 1 });
    t.add({ client: 'a', version: '66.0' }, 1);
    t.add({ client: 'd', version: '66.0' }, 3);
    t.add({ client: 'b', version: '29.0' }, 2);
    t.add({ client: 'c', version: '29.0' }, 5);
    t.add({ client: 'a', version: '66.0' }, 1);
    expect(t.callers().map((c) => [c.client, c.calls])).toEqual([['b', 2], ['a', 2]]);
    expect(t.unlistedCalls).toBe(8);
    expect(t.byRule).toEqual({ 'api-7-30-retired': 7 });
    expect(t.total).toBe(12);
  });
});

describe('event log download guards', () => {
  const answers = (result) => execa.mockResolvedValueOnce({ exitCode: 0, stdout: JSON.stringify({ status: 0, result }), stderr: '' });

  it.skipIf(process.platform === 'win32')('downloads into a folder only the user can open', async () => {
    let mode;
    execa.mockImplementationOnce(async (_cmd, argv) => {
      const target = argv[argv.indexOf('--stream-to-file') + 1];
      mode = fs.statSync(path.dirname(target)).mode & 0o777;
      fs.writeFileSync(target, `${HEADER}\n`);
      return { exitCode: 0, stdout: '{"status":0,"result":{}}', stderr: '' };
    });
    await readCallerLog('dev', { Id: '0AT000000000001AAA' }, { eventType: 'ApiTotalUsage' });
    expect(mode).toBe(0o700);
  });

  it('refuses a redirect or an HTML page instead of reading it as the log', async () => {
    answers({ statusCode: 302, headers: {}, body: '"A"' });
    expect(await downloadEventLogFile('dev', '0AT000000000001AAA')).toEqual({ error: expect.stringContaining('redirect') });
    answers({ statusCode: 200, headers: { 'Content-Type': 'text/html' }, body: '<html></html>' });
    expect(await downloadEventLogFile('dev', '0AT000000000001AAA')).toEqual({ error: expect.stringContaining('HTML') });
  });
});
