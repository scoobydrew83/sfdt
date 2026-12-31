import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';

vi.mock('execa', () => ({ execa: vi.fn() }));
vi.mock('fs-extra', () => ({
  default: {
    mkdtemp: vi.fn(),
    writeFile: vi.fn(),
    remove: vi.fn(),
    outputFile: vi.fn(),
  },
}));
vi.mock('../../src/lib/org-query.js', () => ({
  query: vi.fn(),
  safeParse: (text) => {
    if (!text) return null;
    try {
      return JSON.parse(text);
    } catch {
      return null;
    }
  },
}));

import { execa } from 'execa';
import fs from 'fs-extra';
import { query } from '../../src/lib/org-query.js';
import {
  soqlQuote,
  toApiDateTime,
  sfError,
  getDefaultUsername,
  resolveUserId,
  ensureDebugLevel,
  startTrace,
  listTraceFlags,
  stopTrace,
  mapLogRecord,
  listLogs,
  getLog,
  watchLogs,
  runAnonymous,
  DEFAULT_DEBUG_LEVEL,
  MAX_TRACE_MINUTES,
} from '../../src/lib/apex-runner.js';

const envelope = (result) => ({ stdout: JSON.stringify({ status: 0, result }) });

beforeEach(() => {
  vi.resetAllMocks();
  fs.remove.mockResolvedValue(undefined);
});

describe('soqlQuote', () => {
  it('escapes single quotes and backslashes', () => {
    expect(soqlQuote("o'brien")).toBe("o\\'brien");
    expect(soqlQuote('a\\b')).toBe('a\\\\b');
  });
});

describe('toApiDateTime', () => {
  it('strips milliseconds from the ISO string', () => {
    expect(toApiDateTime('2026-07-29T10:00:00.123Z')).toBe('2026-07-29T10:00:00Z');
  });
});

describe('sfError', () => {
  it('degrades to an actionable hint when the apex plugin is missing', () => {
    const e = sfError({ stderr: 'Error: apex is not a sf command.', message: 'boom' });
    expect(e.code).toBe('SF_APEX_PLUGIN_MISSING');
    expect(e.message).toContain('sf plugins install @salesforce/plugin-apex');
  });
  it('prefers the structured JSON message from stdout', () => {
    const e = sfError({ stdout: JSON.stringify({ status: 1, message: 'INVALID_SESSION_ID' }), message: 'Command failed' });
    expect(e.message).toBe('INVALID_SESSION_ID');
  });
  it('passes unknown errors through untouched', () => {
    const raw = new Error('spawn sf ENOENT');
    expect(sfError(raw)).toBe(raw);
  });
});

describe('getDefaultUsername', () => {
  it('reads the username from sf org display', async () => {
    execa.mockResolvedValueOnce(envelope({ username: 'admin@example.com' }));
    expect(await getDefaultUsername('dev')).toBe('admin@example.com');
    expect(execa).toHaveBeenCalledWith('sf', ['org', 'display', '--target-org', 'dev', '--json']);
  });
  it('throws when no username comes back', async () => {
    execa.mockResolvedValueOnce(envelope({}));
    await expect(getDefaultUsername('dev')).rejects.toThrow(/Could not resolve/);
  });
});

describe('resolveUserId', () => {
  it('resolves a username to its Id', async () => {
    query.mockResolvedValueOnce([{ Id: '005xx0000012345', Username: 'admin@example.com' }]);
    expect(await resolveUserId('dev', 'admin@example.com')).toBe('005xx0000012345');
    expect(query.mock.calls[0][1]).toContain("Username = 'admin@example.com'");
  });
  it('throws for an unknown user', async () => {
    query.mockResolvedValueOnce([]);
    await expect(resolveUserId('dev', 'ghost@example.com')).rejects.toThrow(/not found/);
  });
});

describe('ensureDebugLevel', () => {
  it('returns an existing level without creating', async () => {
    query.mockResolvedValueOnce([{ Id: '7dl000000000001' }]);
    expect(await ensureDebugLevel('dev', 'SFDC_DevConsole')).toEqual({ id: '7dl000000000001', created: false });
    expect(execa).not.toHaveBeenCalled();
  });
  it('creates the sfdt-owned default level on demand', async () => {
    query.mockResolvedValueOnce([]);
    execa.mockResolvedValueOnce(envelope({ id: '7dl000000000002' }));
    expect(await ensureDebugLevel('dev')).toEqual({ id: '7dl000000000002', created: true });
    const args = execa.mock.calls[0][1];
    expect(args).toEqual(expect.arrayContaining(['data', 'create', 'record', '--use-tooling-api', '--sobject', 'DebugLevel']));
    const values = args[args.indexOf('--values') + 1];
    expect(values).toContain(`DeveloperName=${DEFAULT_DEBUG_LEVEL}`);
    expect(values).toContain('ApexCode=DEBUG');
  });
  it('refuses to invent a user-named level that does not exist', async () => {
    query.mockResolvedValueOnce([]);
    await expect(ensureDebugLevel('dev', 'MyLevel')).rejects.toThrow(/"MyLevel" not found/);
    expect(execa).not.toHaveBeenCalled();
  });
});

const fixture = (name) => readFileSync(new URL(`../fixtures/${name}`, import.meta.url), 'utf8');
const sfSays = (name) => ({ stdout: fixture(`sf-2.161.16/${name}`) });
const sfRefuses = (name) => Object.assign(new Error('Command failed with exit code 1: sf'), { exitCode: 1, stdout: fixture(`sf-2.161.16/${name}`), stderr: '' });
const commandMissing = () => Object.assign(new Error('Command failed with exit code 127: sf'), {
  exitCode: 127,
  stdout: '',
  stderr: fixture('sf-2.152.14/apex-trace-create.stderr.txt'),
});
const sfCalls = () => execa.mock.calls.map((c) => c[1]);
const USER_ID = '005000000000003AAA';

describe('startTrace', () => {
  beforeEach(() => {
    query
      .mockResolvedValueOnce([{ Id: USER_ID }])
      .mockResolvedValueOnce([{ Id: '7dl000000000004AAA' }]);
  });

  it('U122: creates the user flag through sf apex trace create and keeps startDate and expirationDate', async () => {
    execa.mockResolvedValueOnce(sfSays('apex-trace-create.json'));
    const out = await startTrace('dev', { user: 'admin@example.com', durationMinutes: 30 });
    expect(out).toMatchObject({
      org: 'dev',
      user: 'admin@example.com',
      userId: USER_ID,
      traceFlagId: '7tf000000000001AAA',
      debugLevel: DEFAULT_DEBUG_LEVEL,
      debugLevelCreated: false,
      durationMinutes: 30,
    });
    expect(sfCalls()).toEqual([[
      'apex', 'trace', 'create', '--traced-entity-id', USER_ID, '--debug-level', DEFAULT_DEBUG_LEVEL,
      '--log-type', 'USER_DEBUG', '--duration', '30', '--target-org', 'dev', '--json',
    ]]);
    expect(out.startDate).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/);
    expect(Date.parse(out.expirationDate) - Date.parse(out.startDate)).toBe(30 * 60_000);
  });

  it('V14: a CLI without the command gets the Tooling write, with the same result fields', async () => {
    execa.mockRejectedValueOnce(commandMissing()).mockResolvedValueOnce(envelope({ id: '7tf000000000001AAA', success: true }));
    const out = await startTrace('dev', { user: 'admin@example.com', durationMinutes: 30 });
    expect(out).toMatchObject({ traceFlagId: '7tf000000000001AAA', user: 'admin@example.com', durationMinutes: 30 });
    expect(Date.parse(out.expirationDate) - Date.parse(out.startDate)).toBe(30 * 60_000);
    const [first, second] = sfCalls();
    expect(first.slice(0, 3)).toEqual(['apex', 'trace', 'create']);
    expect(second).toEqual(expect.arrayContaining(['data', 'create', 'record', '--use-tooling-api', '--sobject', 'TraceFlag', '--target-org', 'dev']));
    const values = second[second.indexOf('--values') + 1];
    expect(values).toContain(`TracedEntityId=${USER_ID}`);
    expect(values).toContain('LogType=USER_DEBUG');
    expect(values).toContain('DebugLevelId=7dl000000000004AAA');
    expect(values).toContain(`StartDate=${out.startDate}`);
    expect(values).toContain(`ExpirationDate=${out.expirationDate}`);
  });

  it('V14: a create the org refuses is reported as it is and no second flag is tried', async () => {
    execa.mockRejectedValueOnce(sfRefuses('apex-trace-create-already-traced.json'));
    await expect(startTrace('dev', { user: 'admin@example.com' })).rejects.toThrow(/already being traced/);
    expect(execa).toHaveBeenCalledTimes(1);
  });

  it('G21: the error of a create says whether a signal ended the sf call of the create, and only then', async () => {
    const endedBySignal = (command) => Object.assign(new Error(`Command was killed with SIGINT (User interruption with CTRL-C): ${command}`), { signal: 'SIGINT', isTerminated: true, stdout: '', stderr: '' });
    const failure = () => startTrace('dev', { user: 'admin@example.com' }).catch((err) => err);

    execa.mockRejectedValueOnce(endedBySignal('sf apex trace create'));
    expect(await failure()).toMatchObject({ signal: 'SIGINT', createEndedBySignal: true });

    query.mockResolvedValueOnce([{ Id: USER_ID }]).mockResolvedValueOnce([{ Id: '7dl000000000004AAA' }]);
    execa.mockRejectedValueOnce(sfRefuses('apex-trace-create-already-traced.json'));
    const refused = await failure();
    expect(refused.message).toMatch(/already being traced/);
    expect(refused.createEndedBySignal).toBe(false);

    query.mockReset();
    query.mockResolvedValueOnce([{ Id: USER_ID }]).mockRejectedValueOnce(endedBySignal('sf data query'));
    const inQuery = await failure();
    expect(inQuery.signal).toBe('SIGINT');
    expect(inQuery.createEndedBySignal).toBeUndefined();
    expect(execa).toHaveBeenCalledTimes(2);
  });

  it('G21: a create that the Salesforce CLI ended by itself after a signal, with exit code 1 and EEXIT: 130 on stderr, counts as ended by a signal', async () => {
    const exitsWith = (exitCode, stderr) => {
      const shortMessage = `Command failed with exit code ${exitCode}: sf apex trace create`;
      return Object.assign(new Error(`${shortMessage}\n\n${stderr}`), { shortMessage, exitCode, stdout: '', stderr });
    };
    const failure = () => startTrace('dev', { user: 'admin@example.com' }).catch((err) => err);
    const answers = () => query.mockResolvedValueOnce([{ Id: USER_ID }]).mockResolvedValueOnce([{ Id: '7dl000000000004AAA' }]);

    execa.mockRejectedValueOnce(exitsWith(1, fixture('sf-2.161.16/command-ended-by-signal.stderr.txt')));
    const ended = await failure();
    expect(ended.createEndedBySignal).toBe(true);
    expect(ended.message).toBe('Command failed with exit code 1: sf apex trace create');

    answers();
    execa.mockRejectedValueOnce(exitsWith(1, 'Error: read ECONNRESET'));
    const reset = await failure();
    expect(reset.createEndedBySignal).toBe(false);
    expect(reset.message).toMatch(/read ECONNRESET/);

    answers();
    execa.mockRejectedValueOnce(exitsWith(130, ''));
    expect((await failure()).createEndedBySignal).toBe(false);

    answers();
    execa.mockRejectedValueOnce(Object.assign(sfRefuses('apex-trace-create-already-traced.json'), { stderr: 'ExitError: EEXIT: 130' }));
    const refused = await failure();
    expect(refused.message).toMatch(/already being traced/);
    expect(refused.createEndedBySignal).toBe(false);
  });

  it.each([
    ['a timeout', { timedOut: true, exitCode: undefined, stdout: '', stderr: '' }],
    ['a lost connection', { exitCode: 1, stdout: '', stderr: 'Error: read ECONNRESET' }],
    ['exit code 127 without the message', { exitCode: 127, stdout: '', stderr: 'sf: something else' }],
    ['the message without exit code 127', { exitCode: 1, stdout: '', stderr: ' ›   Warning: apex trace create is not a sf command.' }],
    ['sf missing from PATH', { code: 'ENOENT', stdout: undefined, stderr: undefined }],
  ])('V14: %s never falls back to the Tooling write', async (_what, props) => {
    execa.mockRejectedValueOnce(Object.assign(new Error('Command failed: sf apex trace create'), props));
    await expect(startTrace('dev', { user: 'admin@example.com' })).rejects.toThrow();
    expect(execa).toHaveBeenCalledTimes(1);
  });

  it('caps the window at 24 hours', async () => {
    execa.mockResolvedValueOnce(sfSays('apex-trace-create.json'));
    const out = await startTrace('dev', { user: 'admin@example.com', durationMinutes: 99999 });
    expect(out.durationMinutes).toBe(MAX_TRACE_MINUTES);
    expect(sfCalls()[0]).toEqual(expect.arrayContaining(['--duration', String(MAX_TRACE_MINUTES)]));
  });

  it('resolves the authenticated user when none is given', async () => {
    execa
      .mockResolvedValueOnce(envelope({ username: 'default@example.com' }))
      .mockResolvedValueOnce(sfSays('apex-trace-create.json'));
    const out = await startTrace('dev');
    expect(out.user).toBe('default@example.com');
  });

  it.each([
    ['the org', 'dev', { user: 'admin@example.com', debugLevel: '--json' }],
    ['the debug level', '-o', { user: 'admin@example.com' }],
  ])('U122: a value that starts with a dash is refused before sf runs (%s)', async (_what, org, options) => {
    await expect(startTrace(org, options)).rejects.toThrow(/must not start with "-"/);
    expect(execa).not.toHaveBeenCalled();
  });
});

describe('startTrace for a class or trigger', () => {
  const CLASS_ID = '01p000000000022AAA';

  it('U124: writes a CLASS_TRACING flag through the Tooling API, because sf apex trace create cannot', async () => {
    query
      .mockResolvedValueOnce([{ Id: CLASS_ID, NamespacePrefix: null }])
      .mockResolvedValueOnce([{ Id: '7dl000000000004AAA' }]);
    execa.mockResolvedValueOnce(envelope({ id: '7tf000000000021AAA', success: true }));
    const out = await startTrace('dev', { className: 'XtwoCalc', durationMinutes: 30 });
    expect(query.mock.calls[0][1]).toBe("SELECT Id, NamespacePrefix FROM ApexClass WHERE Name = 'XtwoCalc'");
    expect(sfCalls()).toHaveLength(1);
    const [args] = sfCalls();
    expect(args).toEqual(expect.arrayContaining(['data', 'create', 'record', '--use-tooling-api', '--sobject', 'TraceFlag']));
    const values = args[args.indexOf('--values') + 1];
    expect(values).toContain(`TracedEntityId=${CLASS_ID}`);
    expect(values).toContain('LogType=CLASS_TRACING');
    expect(out).toMatchObject({
      org: 'dev',
      user: null,
      userId: null,
      class: 'XtwoCalc',
      tracedEntityId: CLASS_ID,
      logType: 'CLASS_TRACING',
      traceFlagId: '7tf000000000021AAA',
      durationMinutes: 30,
    });
    expect(Date.parse(out.expirationDate) - Date.parse(out.startDate)).toBe(30 * 60_000);
  });

  it('U124: a trigger is looked up in ApexTrigger and the class without a namespace wins over a packaged one', async () => {
    query
      .mockResolvedValueOnce([{ Id: '01q000000000001AAA', NamespacePrefix: 'Nebula' }, { Id: '01q000000000002AAA', NamespacePrefix: null }])
      .mockResolvedValueOnce([{ Id: '7dl000000000004AAA' }]);
    execa.mockResolvedValueOnce(envelope({ id: '7tf000000000021AAA', success: true }));
    const out = await startTrace('dev', { triggerName: "Log'Entry" });
    expect(query.mock.calls[0][1]).toBe("SELECT Id, NamespacePrefix FROM ApexTrigger WHERE Name = 'Log\\'Entry'");
    expect(out).toMatchObject({ trigger: "Log'Entry", tracedEntityId: '01q000000000002AAA', logType: 'CLASS_TRACING' });
  });

  it('U124: an unknown class, an ambiguous name and two targets at once are errors and write nothing', async () => {
    query.mockResolvedValueOnce([]);
    await expect(startTrace('dev', { className: 'Nope' })).rejects.toThrow(/Apex class "Nope" not found/);
    query.mockResolvedValueOnce([{ Id: 'a', NamespacePrefix: 'One' }, { Id: 'b', NamespacePrefix: 'Two' }]);
    await expect(startTrace('dev', { className: 'Twice' })).rejects.toThrow(/One, Two/);
    await expect(startTrace('dev', { className: 'A', triggerName: 'B' })).rejects.toThrow(/only one of/i);
    await expect(startTrace('dev', { className: 'A', user: 'admin@example.com' })).rejects.toThrow(/only one of/i);
    expect(execa).not.toHaveBeenCalled();
  });
});

describe('listTraceFlags', () => {
  it('U122: reads sf apex trace list, every log type, newest expiry first, expired ones too', async () => {
    execa.mockResolvedValueOnce(sfSays('apex-trace-list.json'));
    const out = await listTraceFlags('dev');
    expect(sfCalls()).toEqual([['apex', 'trace', 'list', '--target-org', 'dev', '--json']]);
    expect(query).not.toHaveBeenCalled();
    expect(out.traceFlags.map((t) => [t.id, t.logType, t.expirationDate])).toEqual([
      ['7tf000000000001AAA', 'USER_DEBUG', '2026-12-31T16:44:43.000+0000'],
      ['7tf000000000002AAA', 'DEVELOPER_LOG', '2026-12-31T16:14:47.000+0000'],
      ['7tf000000000005AAA', 'DEVELOPER_LOG', '2017-11-01T18:03:44.000+0000'],
    ]);
    expect(out.traceFlags[0]).toEqual({
      id: '7tf000000000001AAA',
      tracedEntityId: USER_ID,
      logType: 'USER_DEBUG',
      startDate: '2026-12-31T15:44:43.000+0000',
      expirationDate: '2026-12-31T16:44:43.000+0000',
      debugLevel: 'SFDT_Trace',
      active: Date.parse('2026-12-31T16:44:43.000+0000') > Date.now(),
    });
    expect(out.traceFlags[2].active).toBe(false);
  });

  it('U122: an org without trace flags gives an empty list, and output that cannot be read is an error', async () => {
    execa.mockResolvedValueOnce(sfSays('apex-trace-list-empty.json'));
    expect(await listTraceFlags('dev')).toEqual({ org: 'dev', traceFlags: [] });
    execa.mockResolvedValueOnce({ stdout: '' });
    await expect(listTraceFlags('dev')).rejects.toThrow(/no readable result/);
  });

  it('V14: a CLI without the command gets today\'s Tooling query', async () => {
    const future = new Date(Date.now() + 3_600_000).toISOString();
    execa.mockRejectedValueOnce(commandMissing());
    query.mockResolvedValueOnce([
      { Id: '7tf1', TracedEntityId: '005a', LogType: 'USER_DEBUG', StartDate: 's', ExpirationDate: future, DebugLevel: { DeveloperName: 'SFDT_Trace' } },
      { Id: '7tf2', TracedEntityId: '005b', LogType: 'USER_DEBUG', StartDate: 's', ExpirationDate: '2020-01-01T00:00:00Z', DebugLevel: null },
    ]);
    const out = await listTraceFlags('dev');
    expect(out.traceFlags[0]).toMatchObject({ id: '7tf1', active: true, debugLevel: 'SFDT_Trace' });
    expect(out.traceFlags[1]).toMatchObject({ id: '7tf2', active: false, debugLevel: null });
    expect(query.mock.calls[0][1]).toBe(
      'SELECT Id, TracedEntityId, LogType, StartDate, ExpirationDate, DebugLevel.DeveloperName FROM TraceFlag ORDER BY ExpirationDate DESC',
    );
    expect(query.mock.calls[0][2]).toEqual({ tooling: true });
  });

  it('V14: a list that fails for another reason is an error, not a Tooling query', async () => {
    execa.mockRejectedValueOnce(Object.assign(new Error('Command failed'), { exitCode: 1, stdout: JSON.stringify({ status: 1, message: 'INVALID_SESSION_ID' }) }));
    await expect(listTraceFlags('dev')).rejects.toThrow('INVALID_SESSION_ID');
    expect(query).not.toHaveBeenCalled();
  });
});

describe('stopTrace', () => {
  const deleted = () => sfCalls().filter((a) => a[2] === 'delete').map((a) => a[a.indexOf('--trace-flag-id') + 1]);

  it('U122: deletes only the USER_DEBUG flags of the resolved user, through sf apex trace delete', async () => {
    const listed = JSON.parse(fixture('sf-2.161.16/apex-trace-list.json'));
    listed.result.push({ ...listed.result[1], Id: '7tf000000000009AAA', TracedEntityId: '005000000000099AAA' });
    execa
      .mockResolvedValueOnce(envelope({ username: 'admin@example.com' }))
      .mockResolvedValueOnce({ stdout: JSON.stringify(listed) })
      .mockResolvedValueOnce(sfSays('apex-trace-delete.json'));
    query.mockResolvedValueOnce([{ Id: USER_ID }]);
    const out = await stopTrace('dev');
    expect(out).toEqual({ org: 'dev', user: 'admin@example.com', deleted: 1, ids: ['7tf000000000001AAA'] });
    expect(sfCalls().slice(1)).toEqual([
      ['apex', 'trace', 'list', '--target-org', 'dev', '--json'],
      ['apex', 'trace', 'delete', '--trace-flag-id', '7tf000000000001AAA', '--target-org', 'dev', '--json'],
    ]);
  });

  it('U122: --all deletes the USER_DEBUG flags of every user and no other log type', async () => {
    const listed = JSON.parse(fixture('sf-2.161.16/apex-trace-list.json'));
    listed.result.push({ ...listed.result[1], Id: '7tf000000000009AAA', TracedEntityId: '005000000000099AAA' });
    listed.result.push(JSON.parse(fixture('sf-2.161.16/apex-trace-list-class-tracing.json')).result[0]);
    execa.mockResolvedValueOnce({ stdout: JSON.stringify(listed) }).mockResolvedValue(sfSays('apex-trace-delete.json'));
    const out = await stopTrace('dev', { all: true });
    expect(out).toMatchObject({ deleted: 2, user: null });
    expect(deleted()).toEqual(['7tf000000000001AAA', '7tf000000000009AAA']);
    expect(query).not.toHaveBeenCalled();
  });

  it('U124: --class deletes the CLASS_TRACING flag of that class and leaves the user flags', async () => {
    const listed = JSON.parse(fixture('sf-2.161.16/apex-trace-list.json'));
    listed.result.push(JSON.parse(fixture('sf-2.161.16/apex-trace-list-class-tracing.json')).result[0]);
    query.mockResolvedValueOnce([{ Id: '01p000000000022AAA', NamespacePrefix: null }]);
    execa.mockResolvedValueOnce({ stdout: JSON.stringify(listed) }).mockResolvedValue(sfSays('apex-trace-delete.json'));
    const out = await stopTrace('dev', { className: 'XtwoCalc' });
    expect(out).toEqual({ org: 'dev', user: null, class: 'XtwoCalc', deleted: 1, ids: ['7tf000000000021AAA'] });
    expect(deleted()).toEqual(['7tf000000000021AAA']);
    await expect(stopTrace('dev', { className: 'XtwoCalc', all: true })).rejects.toThrow(/only one of/i);
  });

  it('V14: a CLI without the commands lists and deletes through the Tooling API', async () => {
    execa
      .mockRejectedValueOnce(commandMissing())
      .mockRejectedValueOnce(commandMissing())
      .mockResolvedValueOnce(envelope({ id: '7tf1' }));
    query.mockResolvedValueOnce([
      { Id: '7tf1', TracedEntityId: '005a', LogType: 'USER_DEBUG' },
      { Id: '7tf2', TracedEntityId: '005a', LogType: 'DEVELOPER_LOG' },
    ]);
    const out = await stopTrace('dev', { all: true });
    expect(out).toMatchObject({ deleted: 1, ids: ['7tf1'] });
    expect(sfCalls()[2]).toEqual([
      'data', 'delete', 'record', '--use-tooling-api', '--sobject', 'TraceFlag', '--record-id', '7tf1', '--target-org', 'dev', '--json',
    ]);
  });

  it('V14: a delete the org refuses stops the run and is not repeated through the Tooling API', async () => {
    execa.mockResolvedValueOnce(sfSays('apex-trace-list.json')).mockRejectedValueOnce(sfRefuses('apex-trace-delete-gone.json'));
    await expect(stopTrace('dev', { all: true })).rejects.toThrow('invalid cross reference id');
    expect(execa).toHaveBeenCalledTimes(2);
  });
});

describe('listLogs', () => {
  const raw = [
    { Id: 'L1', StartTime: '2026-07-29T10:00:00Z', LogUser: { Name: 'Ada' }, Operation: 'Api', LogLength: 10 },
    { Id: 'L2', StartTime: '2026-07-29T12:00:00Z', LogUser: { Name: 'Bob' }, Operation: 'ExecuteAnonymous', LogLength: 20 },
    { Id: 'L3', StartTime: '2026-07-29T11:00:00Z', LogUser: { Name: 'Ada' }, Operation: 'Api', LogLength: 30 },
  ];

  it('sorts newest first and applies the limit', async () => {
    execa.mockResolvedValueOnce(envelope(raw));
    const out = await listLogs('dev', { limit: 2 });
    expect(out.logs.map((l) => l.id)).toEqual(['L2', 'L3']);
    expect(out.total).toBe(3);
  });

  it('filters by user before limiting', async () => {
    execa.mockResolvedValueOnce(envelope(raw));
    const out = await listLogs('dev', { user: 'Ada' });
    expect(out.logs.map((l) => l.id)).toEqual(['L3', 'L1']);
  });

  it('returns an empty list when the org has no logs', async () => {
    execa.mockResolvedValueOnce(envelope(null));
    const out = await listLogs('dev');
    expect(out).toMatchObject({ total: 0, logs: [] });
  });
});

describe('mapLogRecord', () => {
  it('maps the raw ApexLog shape to the compact report shape', () => {
    expect(
      mapLogRecord({ Id: 'L1', LogUser: { Name: 'Ada' }, Operation: 'Api', Application: 'Browser', Status: 'Success', Request: 'Api', DurationMilliseconds: 5, LogLength: 10, StartTime: 't' }),
    ).toEqual({ id: 'L1', user: 'Ada', operation: 'Api', application: 'Browser', status: 'Success', request: 'Api', durationMs: 5, lengthBytes: 10, startTime: 't' });
  });
});

describe('getLog', () => {
  it('handles the array result shape', async () => {
    execa.mockResolvedValueOnce(envelope([{ log: 'BODY' }]));
    const out = await getLog('dev', 'L1');
    expect(out).toMatchObject({ id: 'L1', log: 'BODY', lengthBytes: 4, outputFile: null });
    expect(execa).toHaveBeenCalledWith('sf', ['apex', 'get', 'log', '--log-id', 'L1', '--target-org', 'dev', '--json']);
  });
  it('handles the object result shape and writes --output raw, owner-only', async () => {
    execa.mockResolvedValueOnce(envelope({ log: 'BODY' }));
    const out = await getLog('dev', 'L1', { outputFile: '/tmp/x.log' });
    expect(fs.outputFile).toHaveBeenCalledWith('/tmp/x.log', 'BODY', { mode: 0o600 });
    expect(out.outputFile).toBe('/tmp/x.log');
  });
  it('requires a log id', async () => {
    await expect(getLog('dev', '')).rejects.toThrow(/required/);
  });
});

describe('watchLogs', () => {
  const meta = (id, t) => ({ id, startTime: t });

  function makeDeps({ polls, bodies = {} }) {
    let clock = 0;
    const list = vi.fn(async () => ({ logs: polls.shift() ?? [] }));
    const get = vi.fn(async (_org, id) => ({ log: bodies[id] ?? `body-${id}` }));
    const sleep = vi.fn(async (ms) => {
      clock += ms;
    });
    const now = () => clock;
    return { list, get, sleep, now };
  }

  it('streams only logs newer than the watch start, oldest-first', async () => {
    const deps = makeDeps({
      polls: [
        [meta('A', '1')],
        [meta('C', '3'), meta('B', '2'), meta('A', '1')],
        [],
        [],
      ],
    });
    const seen = [];
    const out = await watchLogs(
      'dev',
      { intervalMs: 1000, durationMs: 3500, onLog: (e) => seen.push(e) },
      deps,
    );
    expect(seen.map((e) => e.meta.id)).toEqual(['B', 'C']);
    expect(seen[0].body).toBe('body-B');
    expect(out.newLogs).toBe(2);
  });

  it('stops at maxLogs', async () => {
    const deps = makeDeps({
      polls: [[], [meta('B', '2'), meta('A', '1')], [meta('C', '3')]],
    });
    const out = await watchLogs('dev', { intervalMs: 1000, durationMs: 0, maxLogs: 2 }, deps);
    expect(out.newLogs).toBe(2);
  });

  it('honours the duration bound without fetching bodies when fetchBody=false', async () => {
    const deps = makeDeps({ polls: [[], [meta('B', '2')]] });
    const out = await watchLogs('dev', { intervalMs: 1000, durationMs: 2000, fetchBody: false }, deps);
    expect(deps.get).not.toHaveBeenCalled();
    expect(out.watchedMs).toBeGreaterThanOrEqual(2000);
  });
});

describe('runAnonymous', () => {
  it('returns diagnostics for a successful run from a file', async () => {
    execa.mockResolvedValueOnce({
      exitCode: 0,
      stdout: JSON.stringify({ status: 0, result: { success: true, compiled: true, logs: 'LOG' } }),
    });
    const out = await runAnonymous('dev', { file: '/p/script.apex' });
    expect(out).toMatchObject({ success: true, compiled: true, logs: 'LOG', file: '/p/script.apex' });
    expect(execa).toHaveBeenCalledWith(
      'sf',
      ['apex', 'run', '--file', '/p/script.apex', '--target-org', 'dev', '--json'],
      { reject: false },
    );
  });

  it('surfaces compile failures without throwing', async () => {
    execa.mockResolvedValueOnce({
      exitCode: 1,
      stdout: JSON.stringify({
        status: 1,
        result: { success: false, compiled: false, compileProblem: 'Unexpected token', line: 1, column: 5 },
      }),
    });
    const out = await runAnonymous('dev', { file: '/p/bad.apex' });
    expect(out).toMatchObject({ success: false, compiled: false, compileProblem: 'Unexpected token', line: 1, column: 5 });
  });

  it('writes inline code to a temp file and cleans it up', async () => {
    fs.mkdtemp.mockResolvedValueOnce('/tmp/sfdt-apex-x');
    execa.mockResolvedValueOnce({
      exitCode: 0,
      stdout: JSON.stringify({ status: 0, result: { success: true, compiled: true } }),
    });
    const out = await runAnonymous('dev', { code: 'System.debug(1);' });
    expect(fs.writeFile).toHaveBeenCalledWith('/tmp/sfdt-apex-x/anonymous.apex', 'System.debug(1);');
    expect(execa.mock.calls[0][1]).toContain('/tmp/sfdt-apex-x/anonymous.apex');
    expect(fs.remove).toHaveBeenCalledWith('/tmp/sfdt-apex-x');
    expect(out.file).toBeNull();
  });

  it('throws a transport error when stdout is not the sf envelope', async () => {
    execa.mockResolvedValueOnce({ exitCode: 1, stdout: '', stderr: 'apex is not a sf command' });
    await expect(runAnonymous('dev', { file: '/p/x.apex' })).rejects.toThrow(/plugin-apex/);
  });

  it('U123: --debug-level reaches sf apex run and the log it returns is in the result', async () => {
    execa.mockResolvedValueOnce({ exitCode: 0, stdout: fixture('sf-2.161.16/apex-run-debug-level-detail.json') });
    const out = await runAnonymous('dev', { file: '/p/script.apex', debugLevel: 'DETAIL' });
    expect(sfCalls()).toEqual([['apex', 'run', '--file', '/p/script.apex', '--target-org', 'dev', '--json', '--debug-level', 'DETAIL']]);
    expect(out).toMatchObject({ success: true, compiled: true, file: '/p/script.apex' });
    expect(out.logs.split('\n')[0]).toBe('68.0 APEX_CODE,FINER;APEX_PROFILING,FINE;CALLOUT,INFO;DB,INFO;SYSTEM,FINEST');
  });

  it('U123: every --category-level reaches sf apex run as a flag of its own', async () => {
    execa.mockResolvedValueOnce({ exitCode: 0, stdout: fixture('sf-2.161.16/apex-run-category-level.json') });
    const out = await runAnonymous('dev', { file: '/p/script.apex', categoryLevels: ['Apex_code=FINEST', 'Db=NONE'] });
    expect(sfCalls()[0].slice(7)).toEqual(['--category-level', 'Apex_code=FINEST', '--category-level', 'Db=NONE']);
    expect(out.logs.split('\n')[0]).toBe('68.0 APEX_CODE,FINEST;DB,NONE');
  });

  it('U123: a category the Salesforce CLI refuses is reported with its message', async () => {
    execa.mockResolvedValueOnce({ exitCode: 1, stdout: fixture('sf-2.161.16/apex-run-category-level-invalid.json') });
    await expect(runAnonymous('dev', { file: '/p/script.apex', categoryLevels: ['Foo=FINE'] })).rejects.toThrow(/Invalid category "Foo"/);
  });

  it.each([
    ['both at once', { debugLevel: 'DETAIL', categoryLevels: ['Db=FINE'] }, /not both/],
    ['a debug level that is a flag', { debugLevel: '--target-org' }, /--debug-level/],
    ['a category level that is a flag', { categoryLevels: ['--file=/etc/passwd'] }, /--category-level/],
    ['a category level without a level', { categoryLevels: ['Db'] }, /Category=Level/],
  ])('U123: %s is refused before sf runs', async (_what, options, message) => {
    await expect(runAnonymous('dev', { file: '/p/script.apex', ...options })).rejects.toThrow(message);
    expect(execa).not.toHaveBeenCalled();
  });

  it('requires code or a file', async () => {
    await expect(runAnonymous('dev', {})).rejects.toThrow(/Provide Apex code/);
  });
});
