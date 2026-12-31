import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

vi.mock('execa', () => ({ execa: vi.fn() }));
vi.mock('../../src/lib/org-query.js', async (original) => ({ ...(await original()), query: vi.fn() }));

import { execa } from 'execa';
import { query } from '../../src/lib/org-query.js';
import { captureApex, exitCodeOf, parseLimitUsage, peakLimits } from '../../src/lib/apex-capture.js';

const fixture = (name) => fs.readFileSync(new URL(`../fixtures/sf-2.161.16/${name}`, import.meta.url), 'utf8');
const logOf = (name) => JSON.parse(fixture(name)).result.logs;
const LOG_WITH_LIMITS = logOf('apex-run-debug-level-detail.json');
const LOG_WITHOUT_LIMITS = logOf('apex-run-category-level.json');
const USER_ID = '005000000000003AAA';
const START = Date.parse('2026-12-31T16:05:00Z');
const record = (id, startTime, extra = {}) => ({
  Id: id, LogUserId: USER_ID, Operation: 'Api', Request: 'Api', Status: 'Success', LogLength: 10, DurationMilliseconds: 5, StartTime: startTime, ...extra,
});
const LOG_A = record('07L000000000031AAA', '2026-12-31T16:05:37.000+0000');
const LOG_B = record('07L000000000033AAA', '2026-12-31T16:05:40.000+0000');

let root;
let calls;
let clock;

function deps(overrides = {}) {
  clock = START;
  calls = [];
  const note = (name) => (...args) => calls.push([name, ...args]);
  return {
    readOrgClock: async () => null,
    getDefaultUsername: async () => 'admin@example.com',
    resolveUserId: async () => USER_ID,
    listTraceFlags: async () => ({ traceFlags: [] }),
    startTrace: vi.fn(async (...args) => {
      note('startTrace')(...args);
      return { traceFlagId: '7tf000000000001AAA', debugLevel: 'SFDT_Trace', expirationDate: '2026-12-31T17:05:00Z' };
    }),
    deleteTraceFlag: vi.fn(async (...args) => note('deleteTraceFlag')(...args)),
    findLogs: vi.fn(async () => {
      note('findLogs')();
      return [LOG_A];
    }),
    getLog: vi.fn(async (_org, id) => ({ log: id === LOG_A.Id ? LOG_WITH_LIMITS : LOG_WITHOUT_LIMITS })),
    run: vi.fn(async (...args) => {
      note('run')(...args);
      return { exitCode: 0 };
    }),
    sleep: async (ms) => {
      clock += ms;
    },
    now: () => clock,
    signals: new EventEmitter(),
    ...overrides,
  };
}
const capture = (options = {}, overrides = {}) =>
  captureApex('dev', { command: ['sf', 'apex', 'run', '--file', 'a.apex'], projectRoot: root, logDir: path.join(root, 'logs'), ...options }, deps(overrides));
const order = () => calls.map((c) => c[0]);
const endedBy = (signal) => Object.assign(new Error(`Command was killed with ${signal}`), { signal, createEndedBySignal: true });
const mode = (file) => fs.statSync(file).mode & 0o777;

beforeEach(() => {
  vi.clearAllMocks();
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sfdt-capture-')));
});
afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

describe('the limits of a debug log', () => {
  it('G21: reads every limit line of a log written with Apex profiling', () => {
    const rows = parseLimitUsage(logOf('apex-run-debug-level-detail.json'));
    expect(rows).toContainEqual({ namespace: '(default)', name: 'Number of DML statements', used: 1, limit: 150 });
    expect(rows).toContainEqual({ namespace: '(default)', name: 'Maximum heap size', used: 0, limit: 10000000 });
    expect(rows.map((r) => r.name)).toContain('Number of SOQL queries');
    expect(rows.every((r) => Number.isInteger(r.used) && Number.isInteger(r.limit))).toBe(true);
  });

  it('G21: a log written under the SFDT_Trace debug level of a real org has the limits lines', () => {
    const log = JSON.parse(fixture('apex-get-log.json')).result[0].log;
    expect(log.split('\n')[0]).toContain('APEX_CODE,DEBUG;APEX_PROFILING,INFO;CALLOUT,INFO');
    const rows = parseLimitUsage(log);
    expect(rows.length).toBeGreaterThanOrEqual(13);
    expect(rows).toContainEqual({ namespace: '(default)', name: 'Maximum CPU time', used: 0, limit: 10000 });
  });

  it('G21: a log without Apex profiling has no limits, and the peak is the highest use over all logs', () => {
    expect(parseLimitUsage(LOG_WITHOUT_LIMITS)).toEqual([]);
    expect(parseLimitUsage(undefined)).toEqual([]);
    const row = (used) => ({ namespace: '(default)', name: 'Number of SOQL queries', used, limit: 100 });
    expect(peakLimits([{ id: 'a', limits: [row(3)] }, { id: 'b', limits: [row(7)] }, { id: 'c', limits: [row(5)] }])).toEqual([{ ...row(7), logId: 'b' }]);
  });
});

describe('captureApex', () => {
  it('G21: creates a flag, runs the command as it is, deletes the flag, then saves the logs with their limits', async () => {
    const { result, warnings } = await capture({ command: ['sf', 'apex', 'run', '--file', 'a b.apex', '--json', '-x'], childStdout: 2 });
    expect(order()).toEqual(['startTrace', 'run', 'deleteTraceFlag', 'findLogs', 'findLogs']);
    expect(calls[0].slice(1)).toEqual(['dev', { user: 'admin@example.com', durationMinutes: 60, debugLevel: 'SFDT_Trace' }]);
    expect(calls[1][1]).toEqual(['sf', 'apex', 'run', '--file', 'a b.apex', '--json', '-x']);
    expect(calls[1][2].stdout).toBe(2);
    expect(calls[2].slice(1)).toEqual(['dev', '7tf000000000001AAA']);
    expect(result).toMatchObject({
      org: 'dev',
      user: 'admin@example.com',
      userId: USER_ID,
      exitCode: 0,
      signal: null,
      traceFlag: { id: '7tf000000000001AAA', created: true, deleted: true },
      logsError: null,
      limitsNote: null,
    });
    expect(result.logs).toHaveLength(1);
    expect(result.logs[0]).toMatchObject({ id: LOG_A.Id, operation: 'Api', status: 'Success', startTime: LOG_A.StartTime });
    expect(result.limits).toContainEqual({ namespace: '(default)', name: 'Number of DML statements', used: 1, limit: 150, logId: LOG_A.Id });
    expect(fs.readFileSync(result.logs[0].file, 'utf8')).toBe(LOG_WITH_LIMITS);
    expect(path.dirname(result.logDir)).toBe(path.join(root, 'logs', 'apex-capture'));
    expect(JSON.parse(fs.readFileSync(path.join(result.logDir, 'summary.json'), 'utf8')).limits).toEqual(result.limits);
    expect(warnings).toEqual(['The clock of the org could not be read, so the logs are picked by the clock of this computer.']);
  });

  it.skipIf(process.platform === 'win32')('G21: the log files and their folders are readable by the owner only, and git ignores them', async () => {
    const { result } = await capture();
    expect(mode(result.logs[0].file)).toBe(0o600);
    expect(mode(path.join(result.logDir, 'summary.json'))).toBe(0o600);
    expect(mode(result.logDir)).toBe(0o700);
    expect(mode(path.dirname(result.logDir))).toBe(0o700);
    expect(fs.readFileSync(path.join(root, 'logs', 'apex-capture', '.gitignore'), 'utf8')).toBe('*\n');
  });

  it.each([
    ['fails', { exitCode: 3 }, 3, null],
    ['does not exist', { code: 'ENOENT', shortMessage: 'Command failed with ENOENT: nope\nspawn nope ENOENT' }, 127, /ENOENT/],
    ['is killed', { signal: 'SIGKILL' }, 137, null],
  ])('G21: a command that %s still has its flag deleted, and its exit code is the result', async (_what, ran, exitCode, commandError) => {
    const { result } = await capture({}, { run: async () => ran });
    expect(order()).toContain('deleteTraceFlag');
    expect(result.traceFlag).toMatchObject({ created: true, deleted: true });
    expect(result.exitCode).toBe(exitCode);
    if (commandError) expect(result.commandError).toMatch(commandError);
    else expect(result.commandError).toBeNull();
  });

  it('G21: the flag is deleted when starting the command throws, and the error is passed on', async () => {
    await expect(capture({}, { run: async () => { throw new Error('spawn failed'); } })).rejects.toThrow('spawn failed');
    expect(order()).toEqual(['startTrace', 'deleteTraceFlag']);
  });

  it('G21: a failure while the logs are read is a warning; the flag is gone before the first read and the exit code stays the command\'s', async () => {
    const { result, warnings } = await capture({}, {
      findLogs: async () => {
        calls.push(['findLogs']);
        throw new Error('INVALID_SESSION_ID');
      },
    });
    expect(order()).toEqual(['startTrace', 'run', 'deleteTraceFlag', 'findLogs']);
    expect(result).toMatchObject({ exitCode: 0, logs: [], logsError: 'INVALID_SESSION_ID', logDir: null });
    expect(warnings.join('\n')).toMatch(/could not be read: INVALID_SESSION_ID/);
    const body = await capture({}, { getLog: async () => { throw new Error('log is gone'); } });
    expect(body.result.logsError).toBe('log is gone');
    expect(order().indexOf('deleteTraceFlag')).toBeLessThan(order().indexOf('findLogs'));
  });

  it('G21: the note on the limits says that no log was found only when the logs were read and there were none', async () => {
    const none = await capture({}, { findLogs: async () => [] });
    expect(none.result.limitsNote).toBe('No debug log of admin@example.com was found for the time the command ran.');

    const failed = await capture({}, { findLogs: async () => { throw new Error('INVALID_SESSION_ID'); } });
    expect(failed.result.limitsNote).toBe('The debug logs could not be read (INVALID_SESSION_ID), so there are no limits to show.');

    const signals = new EventEmitter();
    const interrupted = await capture({}, { signals, run: async () => { signals.emit('SIGTERM'); return { exitCode: 0 }; } });
    expect(interrupted.result.limitsNote).toBe('No debug logs were collected, so there are no limits to show.');
  });

  it('G21: a flag that cannot be deleted is named with the command that deletes it', async () => {
    const stillThere = { traceFlags: [{ id: '7tf000000000001AAA', tracedEntityId: USER_ID, logType: 'USER_DEBUG', debugLevel: 'SFDT_Trace' }] };
    const listTraceFlags = vi.fn().mockResolvedValueOnce({ traceFlags: [] }).mockResolvedValue(stillThere);
    const deleteTraceFlag = vi.fn(async () => { throw new Error('UNKNOWN_EXCEPTION.'); });
    const { result, warnings } = await capture({}, { deleteTraceFlag, listTraceFlags });
    expect(deleteTraceFlag).toHaveBeenCalledTimes(2);
    expect(result.traceFlag).toMatchObject({ created: true, deleted: false });
    expect(warnings.join('\n')).toMatch(/7tf000000000001AAA could not be deleted: UNKNOWN_EXCEPTION\. Delete it with: sfdt apex trace stop --org dev --user admin@example\.com/);
  });

  it('G21: a flag that cannot be created stops the run before the command starts', async () => {
    const run = vi.fn();
    await expect(capture({}, { run, startTrace: async () => { throw new Error('Debug level "Nope" not found'); } })).rejects.toThrow(/Nope/);
    expect(run).not.toHaveBeenCalled();
  });

  it.each(['USER_DEBUG', 'DEVELOPER_LOG'])('G21: an active %s flag of the user is used and neither created again nor deleted', async (logType) => {
    const listed = { traceFlags: [
      { id: '7tf000000000009AAA', tracedEntityId: '005000000000099AAA', logType: 'USER_DEBUG', startDate: '2026-12-31T16:00:00.000+0000', expirationDate: '2026-12-31T17:00:00.000+0000', debugLevel: 'Other' },
      { id: '7tf000000000005AAA', tracedEntityId: USER_ID, logType, startDate: '2026-12-31T15:00:00.000+0000', expirationDate: '2026-12-31T15:30:00.000+0000', debugLevel: 'Old' },
      { id: '7tf000000000002AAA', tracedEntityId: USER_ID.slice(0, 15), logType, startDate: '2026-12-31T16:00:00.000+0000', expirationDate: '2026-12-31T17:00:00.000+0000', debugLevel: 'SFDC_DevConsole' },
    ] };
    const { result, warnings } = await capture({}, { listTraceFlags: async () => listed });
    expect(order()).toEqual(['run', 'findLogs', 'findLogs']);
    expect(result.traceFlag).toEqual({ id: '7tf000000000002AAA', created: false, deleted: false, debugLevel: 'SFDC_DevConsole', expirationDate: '2026-12-31T17:00:00.000+0000' });
    expect(warnings.join('\n')).not.toMatch(/ran out/);
  });

  it('G21: a flag of someone else\'s making that runs out during the command is kept, and the result says that logs are missing after it', async () => {
    const listed = { traceFlags: [
      { id: '7tf000000000002AAA', tracedEntityId: USER_ID, logType: 'USER_DEBUG', startDate: '2026-12-31T16:00:00.000+0000', expirationDate: '2026-12-31T16:06:00.000+0000', debugLevel: 'SFDC_DevConsole' },
    ] };
    const { result, warnings } = await capture({}, {
      listTraceFlags: async () => listed,
      run: async () => {
        clock += 5 * 60_000;
        return { exitCode: 0 };
      },
    });
    expect(order()).not.toContain('deleteTraceFlag');
    expect(order()).not.toContain('startTrace');
    expect(result.traceFlag).toMatchObject({ created: false, deleted: false });
    expect(warnings.join('\n')).toMatch(/7tf000000000002AAA that was already active ran out at 2026-12-31T16:06:00Z, before the command ended.*sfdt did not create it and left it as it is/);
  });

  it('G21: a flag that starts in the future or belongs to a class is not taken for an active user flag', async () => {
    const listed = { traceFlags: [
      { id: '7tf000000000002AAA', tracedEntityId: USER_ID, logType: 'USER_DEBUG', startDate: '2026-12-31T18:00:00.000+0000', expirationDate: '2026-12-31T19:00:00.000+0000', debugLevel: 'X' },
      { id: '7tf000000000021AAA', tracedEntityId: USER_ID, logType: 'CLASS_TRACING', startDate: '2026-12-31T16:00:00.000+0000', expirationDate: '2026-12-31T17:00:00.000+0000', debugLevel: 'X' },
    ] };
    const { result } = await capture({}, { listTraceFlags: async () => listed });
    expect(result.traceFlag).toMatchObject({ id: '7tf000000000001AAA', created: true, deleted: true });
  });

  it('G21: logs arrive late: it reads again until two reads agree, and never longer than --wait', async () => {
    const answers = [[], [], [LOG_A], [LOG_A, LOG_B], [LOG_A, LOG_B], [LOG_A, LOG_B, LOG_B]];
    let reads = 0;
    const late = await capture({ waitSeconds: 30 }, { findLogs: async () => answers[Math.min(reads++, answers.length - 1)] });
    expect(reads).toBe(5);
    expect(late.result.logs.map((l) => l.id)).toEqual([LOG_A.Id, LOG_B.Id]);
    expect(clock - START).toBe(8000);

    reads = 0;
    const captures = () => fs.readdirSync(path.join(root, 'logs', 'apex-capture')).sort();
    const before = captures();
    const none = await capture({ waitSeconds: 10 }, { findLogs: async () => { reads++; return []; } });
    expect(reads).toBe(6);
    expect(clock - START).toBe(10_000);
    expect(none.result).toMatchObject({ exitCode: 0, logs: [], logDir: null, logsError: null, limits: [] });
    expect(none.result.limitsNote).toBe('No debug log of admin@example.com was found for the time the command ran.');
    expect(captures()).toEqual(before);

    reads = 0;
    await capture({ waitSeconds: 0 }, { findLogs: async () => { reads++; return [LOG_A]; } });
    expect(reads).toBe(1);
  });

  it('G21: logs without limit lines are saved, and the result says that no limits were in the log', async () => {
    const { result } = await capture({}, { findLogs: async () => [LOG_B] });
    expect(result.logs).toHaveLength(1);
    expect(result.limits).toEqual([]);
    expect(result.limitsNote).toMatch(/^No limits were in the log/);
  });

  it('G21: saves at most --max logs and says how many there were', async () => {
    const many = [LOG_A, LOG_B, record('07L000000000034AAA', '2026-12-31T16:05:50.000+0000')];
    const { result, warnings } = await capture({ maxLogs: 2 }, { findLogs: async () => many });
    expect(result.logs.map((l) => l.id)).toEqual([LOG_A.Id, LOG_B.Id]);
    expect(warnings.join('\n')).toMatch(/3 debug logs were found; the first 2 are saved/);
  });

  it.skipIf(process.platform === 'win32')('G21: a log folder that is a link out of the project gets no file, and the flag is deleted all the same', async () => {
    const outside = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sfdt-capture-outside-')));
    try {
      fs.symlinkSync(outside, path.join(root, 'logs'));
      const first = await capture();
      expect(first.result.logsError).toMatch(/symlink|outside the project/);
      expect(first.result.traceFlag.deleted).toBe(true);
      fs.unlinkSync(path.join(root, 'logs'));
      fs.mkdirSync(path.join(root, 'logs'));
      fs.symlinkSync(outside, path.join(root, 'logs', 'apex-capture'));
      const second = await capture();
      expect(second.result.logsError).toMatch(/symlink|outside the project/);
      expect(fs.readdirSync(outside)).toEqual([]);
    } finally {
      fs.rmSync(outside, { recursive: true, force: true });
    }
  });

  it('G21: an id from the org that is not an id never becomes a file name', async () => {
    const { result } = await capture({}, { findLogs: async () => [record('../../x', LOG_A.StartTime)] });
    expect(result.logsError).toMatch(/not an id/);
    expect(result.logs).toEqual([]);
  });

  it('G21: SIGTERM and Ctrl+C are passed to the running command, the flag is deleted, and no logs are read', async () => {
    for (const signal of ['SIGTERM', 'SIGINT']) {
      const signals = new EventEmitter();
      const forwarded = [];
      const { result, warnings } = await capture({}, {
        signals,
        run: async (_command, { interrupt }) => {
          interrupt.forward = (name) => forwarded.push(name);
          signals.emit(signal);
          signals.emit(signal);
          interrupt.forward = null;
          return { signal };
        },
      });
      expect(forwarded).toEqual([signal, signal]);
      expect(order()).toEqual(['startTrace', 'deleteTraceFlag']);
      expect(result).toMatchObject({ signal, exitCode: 128 + os.constants.signals[signal], logs: [], traceFlag: { deleted: true } });
      expect(warnings.join('\n')).toMatch(new RegExp(`Interrupted by ${signal}: no debug logs were collected`));
      expect(signals.listenerCount(signal)).toBe(0);
    }
  });

  it('G21: a signal that arrives while the flag is being created keeps the command from starting, and the flag is deleted', async () => {
    const signals = new EventEmitter();
    const run = vi.fn();
    const { result } = await capture({}, {
      signals,
      run,
      startTrace: async () => {
        signals.emit('SIGTERM');
        return { traceFlagId: '7tf000000000001AAA', debugLevel: 'SFDT_Trace', expirationDate: '2026-12-31T17:05:00Z' };
      },
    });
    expect(run).not.toHaveBeenCalled();
    expect(result).toMatchObject({ exitCode: 143, signal: 'SIGTERM', traceFlag: { created: true, deleted: true } });
  });

  it.each(['SIGHUP', ...(process.platform === 'win32' ? [] : ['SIGQUIT'])])('G21: %s is listened for as SIGTERM is: it is passed on, the flag is deleted and the exit code is 128 plus its number', async (signal) => {
    const signals = new EventEmitter();
    const { result } = await capture({}, {
      signals,
      run: async () => {
        signals.emit(signal);
        return { signal };
      },
    });
    expect(order()).toEqual(['startTrace', 'deleteTraceFlag']);
    expect(result).toMatchObject({ signal, exitCode: 128 + os.constants.signals[signal], traceFlag: { deleted: true } });
    expect(signals.listenerCount(signal)).toBe(0);
  });

  it('G21: a create that was interrupted: only the new flag of that user with that debug level is deleted, and the exit code is 128 plus the signal number', async () => {
    const signals = new EventEmitter();
    const row = (id, extra = {}) => ({ id, tracedEntityId: USER_ID, logType: 'USER_DEBUG', debugLevel: 'SFDT_Trace', startDate: '2026-12-31T15:00:00.000+0000', expirationDate: '2026-12-31T15:30:00.000+0000', ...extra });
    const before = [row('7tf000000000007AAA'), row('7tf000000000008AAA', { tracedEntityId: '005000000000099AAA' })];
    const after = [
      ...before,
      row('7tf000000000001AAA', { expirationDate: '2026-12-31T17:05:00.000+0000' }),
      row('7tf000000000002AAA', { tracedEntityId: '005000000000099AAA' }),
      row('7tf000000000003AAA', { logType: 'DEVELOPER_LOG' }),
      row('7tf000000000004AAA', { debugLevel: 'Other' }),
    ];
    const listTraceFlags = vi.fn().mockResolvedValueOnce({ traceFlags: before }).mockResolvedValue({ traceFlags: after });
    const run = vi.fn();
    const { result, warnings } = await capture({}, {
      signals,
      run,
      listTraceFlags,
      startTrace: async () => {
        signals.emit('SIGINT');
        throw endedBy('SIGINT');
      },
    });
    expect(calls.filter((c) => c[0] === 'deleteTraceFlag').map((c) => c[2])).toEqual(['7tf000000000001AAA']);
    expect(run).not.toHaveBeenCalled();
    expect(result).toMatchObject({ exitCode: 130, signal: 'SIGINT', traceFlag: { id: '7tf000000000001AAA', created: true, deleted: true } });
    expect(warnings.join('\n')).toMatch(/Stopped by SIGINT: Command was killed with SIGINT/);
  });

  it('G21: a create that was interrupted and left nothing, or more than one new flag, deletes nothing and says how to look', async () => {
    const row = (id) => ({ id, tracedEntityId: USER_ID, logType: 'USER_DEBUG', debugLevel: 'SFDT_Trace', expirationDate: '2026-12-31T17:05:00.000+0000' });
    for (const [left, expected] of [[[], null], [[row('7tf000000000001AAA'), row('7tf000000000002AAA')], /2 new flags of admin@example\.com.*deleted none.*sfdt apex trace list --org dev.*sfdt apex trace stop --org dev --user admin@example\.com/]]) {
      const signals = new EventEmitter();
      const { result, warnings } = await capture({}, {
        signals,
        listTraceFlags: vi.fn().mockResolvedValueOnce({ traceFlags: [] }).mockResolvedValue({ traceFlags: left }),
        startTrace: async () => {
          signals.emit('SIGTERM');
          throw endedBy('SIGTERM');
        },
      });
      expect(order()).not.toContain('deleteTraceFlag');
      expect(result).toMatchObject({ exitCode: 143, traceFlag: null });
      if (expected) expect(warnings.join('\n')).toMatch(expected);
      else expect(warnings.join('\n')).not.toMatch(/new flags/);
    }
  });

  it('G21: a create that was interrupted and cannot be checked says so and how to look for the flag and delete it', async () => {
    const signals = new EventEmitter();
    const { warnings } = await capture({}, {
      signals,
      listTraceFlags: vi.fn().mockResolvedValueOnce({ traceFlags: [] }).mockRejectedValue(new Error('no network')),
      startTrace: async () => {
        signals.emit('SIGINT');
        throw endedBy('SIGINT');
      },
    });
    expect(warnings.join('\n')).toMatch(/could not check whether a flag was left in the org: no network Look for it with: sfdt apex trace list --org dev Delete it with: sfdt apex trace stop --org dev --user admin@example\.com/);
  });

  it('G21: a create the org refused is not followed by a search, so a flag that someone else made meanwhile is never deleted', async () => {
    const other = { id: '7tf000000000001AAA', tracedEntityId: USER_ID, logType: 'USER_DEBUG', debugLevel: 'SFDT_Trace' };
    const listTraceFlags = vi.fn().mockResolvedValueOnce({ traceFlags: [] }).mockResolvedValue({ traceFlags: [other] });
    await expect(capture({}, { listTraceFlags, startTrace: async () => { throw new Error('This entity is already being traced.'); } })).rejects.toThrow(/already being traced/);
    expect(listTraceFlags).toHaveBeenCalledTimes(1);
    expect(order()).not.toContain('deleteTraceFlag');
  });

  it.each([
    ['the org refused', () => new Error('This entity is already being traced.')],
    ['failed in a query that a signal ended', () => Object.assign(new Error('Command was killed with SIGINT: sf data query'), { signal: 'SIGINT' })],
  ])('G21: a signal while a create is pending that %s: nothing is looked for or deleted, and the error of the create is in the output', async (_what, error) => {
    const signals = new EventEmitter();
    const other = { id: '7tf000000000001AAA', tracedEntityId: USER_ID, logType: 'USER_DEBUG', debugLevel: 'SFDT_Trace' };
    const listTraceFlags = vi.fn().mockResolvedValueOnce({ traceFlags: [] }).mockResolvedValue({ traceFlags: [other] });
    const run = vi.fn();
    const { result, warnings } = await capture({}, {
      signals,
      run,
      listTraceFlags,
      startTrace: async () => {
        signals.emit('SIGINT');
        throw error();
      },
    });
    expect(listTraceFlags).toHaveBeenCalledTimes(1);
    expect(order()).not.toContain('deleteTraceFlag');
    expect(run).not.toHaveBeenCalled();
    expect(result).toMatchObject({ exitCode: 130, signal: 'SIGINT', traceFlag: null });
    expect(warnings.join('\n')).toContain(`Stopped by SIGINT: ${error().message}`);
    expect(warnings.join('\n')).not.toMatch(/Creating the trace flag was interrupted/);
  });

  it('G21: a create whose sf call a signal ended while no signal reached sfdt: the new flag is deleted and the error of the create is reported', async () => {
    const row = { id: '7tf000000000001AAA', tracedEntityId: USER_ID, logType: 'USER_DEBUG', debugLevel: 'SFDT_Trace', expirationDate: '2026-12-31T17:05:00.000+0000' };
    const listTraceFlags = vi.fn().mockResolvedValueOnce({ traceFlags: [] }).mockResolvedValue({ traceFlags: [row] });
    const run = vi.fn();
    await expect(capture({}, { run, listTraceFlags, startTrace: async () => { throw endedBy('SIGKILL'); } })).rejects.toThrow(/Command was killed with SIGKILL/);
    expect(calls.filter((c) => c[0] === 'deleteTraceFlag').map((c) => c[2])).toEqual(['7tf000000000001AAA']);
    expect(run).not.toHaveBeenCalled();
  });

  it('G21: a create that was interrupted finds its flag also when --level differs from the name in the org only in letter case', async () => {
    const signals = new EventEmitter();
    const row = { id: '7tf000000000001AAA', tracedEntityId: USER_ID, logType: 'USER_DEBUG', debugLevel: 'My_Level', expirationDate: '2026-12-31T17:05:00.000+0000' };
    const { result } = await capture({ debugLevel: 'my_level' }, {
      signals,
      listTraceFlags: vi.fn().mockResolvedValueOnce({ traceFlags: [] }).mockResolvedValue({ traceFlags: [row] }),
      startTrace: async () => {
        signals.emit('SIGINT');
        throw endedBy('SIGINT');
      },
    });
    expect(calls.filter((c) => c[0] === 'deleteTraceFlag').map((c) => c[2])).toEqual(['7tf000000000001AAA']);
    expect(result.traceFlag).toMatchObject({ id: '7tf000000000001AAA', created: true, deleted: true });
  });

  it('G21: when one call of the start fails while another still runs, the calls of sf are ended before the failure is reported', async () => {
    const endOwnCalls = vi.fn();
    const run = vi.fn();
    const failed = capture({}, {
      endOwnCalls,
      run,
      readOrgClock: () => new Promise(() => {}),
      getDefaultUsername: async () => { throw new Error('No authorization information found for dev.'); },
    });
    await expect(failed).rejects.toThrow(/No authorization information found/);
    expect(endOwnCalls).toHaveBeenCalledTimes(1);
    expect(run).not.toHaveBeenCalled();
  });

  it('G21: signals that arrived while the flag was created do not count towards the three that end the wait for the delete', async () => {
    const signals = new EventEmitter();
    const endOwnCalls = vi.fn();
    let deleted;
    const deleteTraceFlag = vi.fn(() => new Promise((resolve) => { deleted = resolve; }));
    const pending = capture({}, {
      signals,
      endOwnCalls,
      deleteTraceFlag,
      startTrace: async () => {
        signals.emit('SIGINT');
        signals.emit('SIGINT');
        return { traceFlagId: '7tf000000000001AAA', debugLevel: 'SFDT_Trace', expirationDate: '2026-12-31T17:05:00Z' };
      },
    });
    await vi.waitFor(() => expect(deleteTraceFlag).toHaveBeenCalledTimes(1));
    signals.emit('SIGINT');
    signals.emit('SIGINT');
    expect(endOwnCalls).not.toHaveBeenCalled();
    deleted();
    const { result } = await pending;
    expect(endOwnCalls).not.toHaveBeenCalled();
    expect(result).toMatchObject({ exitCode: 130, traceFlag: { created: true, deleted: true } });
  });

  it('G21: a write to a closed terminal, which fails with EIO, does not end sfdt after a capture; any other write error still does', async () => {
    await capture();
    const writeError = (code) => Object.assign(new Error(`write ${code}`), { code });
    for (const stream of [process.stdout, process.stderr]) {
      expect(() => stream.emit('error', writeError('EIO'))).not.toThrow();
      expect(() => stream.emit('error', writeError('EPIPE'))).toThrow(/write EPIPE/);
    }
  });

  it('G21: a delete that failed is checked: a flag that is gone counts as deleted, and one that is still there is deleted again', async () => {
    const there = { traceFlags: [{ id: '7tf000000000001AAA', tracedEntityId: USER_ID, logType: 'USER_DEBUG', debugLevel: 'SFDT_Trace' }] };
    const gone = await capture({}, { deleteTraceFlag: vi.fn().mockRejectedValue(new Error('cut short')) });
    expect(gone.result.traceFlag.deleted).toBe(true);
    expect(gone.warnings.join('\n')).not.toMatch(/could not be deleted/);

    const deleteTraceFlag = vi.fn().mockRejectedValueOnce(new Error('cut short')).mockResolvedValue(undefined);
    const again = await capture({}, { deleteTraceFlag, listTraceFlags: vi.fn().mockResolvedValueOnce({ traceFlags: [] }).mockResolvedValue(there) });
    expect(deleteTraceFlag).toHaveBeenCalledTimes(2);
    expect(again.result.traceFlag.deleted).toBe(true);
  });

  it('G21: two signals during the delete change nothing; the third ends the calls of sf and the flag is named with how to delete it', async () => {
    const signals = new EventEmitter();
    const endOwnCalls = vi.fn();
    let rejectDelete;
    const deleteTraceFlag = vi.fn(() => new Promise((_resolve, reject) => { rejectDelete = reject; }));
    endOwnCalls.mockImplementation(() => rejectDelete(new Error('killed with SIGTERM')));
    const pending = capture({}, {
      signals,
      endOwnCalls,
      deleteTraceFlag,
      run: async (_command, { interrupt }) => {
        interrupt.forward = () => {};
        signals.emit('SIGINT');
        signals.emit('SIGINT');
        signals.emit('SIGINT');
        interrupt.forward = null;
        return { signal: 'SIGINT' };
      },
    });
    await vi.waitFor(() => expect(deleteTraceFlag).toHaveBeenCalledTimes(1));
    signals.emit('SIGINT');
    signals.emit('SIGINT');
    expect(endOwnCalls).not.toHaveBeenCalled();
    signals.emit('SIGINT');
    const { result, warnings } = await pending;
    expect(endOwnCalls).toHaveBeenCalledTimes(1);
    expect(deleteTraceFlag).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({ exitCode: 130, traceFlag: { created: true, deleted: false } });
    expect(warnings.join('\n')).toMatch(/7tf000000000001AAA could not be deleted: sfdt stopped waiting for sf after 3 signals\. Delete it with: sfdt apex trace stop --org dev --user admin@example\.com/);
  });

  it('G21: the third signal during a create that hangs ends its sf call; sfdt then does not look for a flag and says how to', async () => {
    const signals = new EventEmitter();
    let endCreate;
    const startTrace = vi.fn(() => new Promise((_resolve, reject) => { endCreate = reject; }));
    const endOwnCalls = vi.fn(() => endCreate(endedBy('SIGTERM')));
    const listTraceFlags = vi.fn(async () => ({ traceFlags: [] }));
    const pending = capture({}, { signals, endOwnCalls, startTrace, listTraceFlags });
    await vi.waitFor(() => expect(startTrace).toHaveBeenCalledTimes(1));
    signals.emit('SIGINT');
    signals.emit('SIGINT');
    expect(endOwnCalls).not.toHaveBeenCalled();
    signals.emit('SIGINT');
    const { result, warnings } = await pending;
    expect(listTraceFlags).toHaveBeenCalledTimes(1);
    expect(order()).not.toContain('deleteTraceFlag');
    expect(result).toMatchObject({ exitCode: 130, traceFlag: null });
    expect(warnings.join('\n')).toMatch(/sfdt did not check whether a flag was left in the org\. Look for it with: sfdt apex trace list --org dev Delete it with: sfdt apex trace stop --org dev --user admin@example\.com/);
  });

  it('G21: a signal while the logs are read ends the calls of sf, stops the read and gives 128 plus its number; the flag was deleted before', async () => {
    const signals = new EventEmitter();
    const endOwnCalls = vi.fn();
    const findLogs = vi.fn(async () => {
      signals.emit('SIGTERM');
      return [LOG_A];
    });
    const { result, warnings } = await capture({ waitSeconds: 10 }, { signals, endOwnCalls, findLogs });
    expect(endOwnCalls).toHaveBeenCalledTimes(1);
    expect(findLogs).toHaveBeenCalledTimes(1);
    expect(order().slice(0, 3)).toEqual(['startTrace', 'run', 'deleteTraceFlag']);
    expect(result).toMatchObject({ exitCode: 143, signal: 'SIGTERM', logs: [], logsError: 'interrupted by SIGTERM', traceFlag: { deleted: true } });
    expect(warnings.join('\n')).toMatch(/Interrupted by SIGTERM while the debug logs were read: 0 saved\./);
    expect(signals.listenerCount('SIGTERM')).toBe(0);
  });

  it('G21: no command is an error before anything is asked of the org', async () => {
    const d = deps();
    await expect(captureApex('dev', { command: [] }, d)).rejects.toThrow(/after "--"/);
    expect(d.startTrace).not.toHaveBeenCalled();
    expect(d.signals.listenerCount('SIGTERM')).toBe(0);
  });
});

describe('what captureApex asks of the Salesforce CLI', () => {
  const useRealReads = (clockAnswer) => {
    execa.mockImplementation(async (_cmd, args) => {
      if (args[0] === 'api') return clockAnswer();
      throw new Error(`unexpected sf ${args.join(' ')}`);
    });
  };
  const realDeps = () => {
    const d = deps();
    delete d.readOrgClock;
    delete d.findLogs;
    return d;
  };

  it('G21: only logs of the traced user that started at or after the start, by the org\'s own clock, are taken', async () => {
    useRealReads(async () => ({ stdout: fixture('api-request-rest-services-data.json') }));
    const orgStart = Date.parse('Thu, 31 Dec 2026 16:14:50 GMT');
    query.mockResolvedValue([
      record('07L000000000041AAA', '2026-12-31T16:14:49.000+0000'),
      record('07L000000000042AAA', '2026-12-31T16:14:50.000+0000'),
      record('07L000000000043AAA', '2026-12-31T16:15:10.000+0000', { LogUserId: '005000000000099AAA' }),
      record('07L000000000044AAA', '2026-12-31T16:15:20.000+0000'),
    ]);
    const { result, warnings } = await captureApex('dev', { command: ['true'], projectRoot: root, logDir: path.join(root, 'logs'), waitSeconds: 0 }, realDeps());
    expect(execa.mock.calls[0][1]).toEqual(['api', 'request', 'rest', '/services/data', '--target-org', 'dev', '--json']);
    expect(query.mock.calls[0]).toEqual([
      'dev',
      `SELECT Id, LogUserId, Operation, Request, Status, LogLength, DurationMilliseconds, StartTime FROM ApexLog WHERE LogUserId = '${USER_ID}' AND StartTime >= 2026-12-31T16:14:50Z ORDER BY StartTime`,
    ]);
    expect(result.logs.map((l) => l.id)).toEqual(['07L000000000042AAA', '07L000000000044AAA']);
    expect(result.startedAt).toBe(new Date(orgStart).toISOString().replace('.000Z', 'Z'));
    expect(warnings).toEqual([]);
  });

  it('G21: the captured ApexLog rows of a real org are read as they are', async () => {
    useRealReads(async () => ({ stdout: fixture('api-request-rest-services-data.json').replace('16:14:50', '16:05:20') }));
    query.mockResolvedValue(JSON.parse(fixture('data-query-apexlog.json')).result.records.toReversed());
    const { result } = await captureApex('dev', { command: ['true'], projectRoot: root, logDir: path.join(root, 'logs'), waitSeconds: 0 }, realDeps());
    expect(result.logs.map((l) => [l.id, l.operation, l.status, l.lengthBytes, l.durationMs])).toEqual([
      ['07L000000000034AAA', 'ApexTestHandler', 'Assertion Failed: expected four: Expected: 4, Actual: 3', 1776, 2674],
      ['07L000000000033AAA', 'ApexTestHandler', 'Success', 2821, 2835],
      ['07L000000000031AAA', 'ApexTestHandler', 'Success', 2821, 1469],
    ]);
  });

  it('G21: without a readable org clock the clock of this computer is used and the result says so', async () => {
    useRealReads(async () => { throw Object.assign(new Error('exit 1'), { exitCode: 1 }); });
    query.mockResolvedValue([record('07L000000000041AAA', '2026-12-31T16:04:59.000+0000'), record('07L000000000042AAA', '2026-12-31T16:05:00.000+0000')]);
    const { result, warnings } = await captureApex('dev', { command: ['true'], projectRoot: root, logDir: path.join(root, 'logs'), waitSeconds: 0 }, realDeps());
    expect(result.logs.map((l) => l.id)).toEqual(['07L000000000042AAA']);
    expect(warnings).toEqual(['The clock of the org could not be read, so the logs are picked by the clock of this computer.']);
  });
});

describe('exitCodeOf', () => {
  it('G21: is the exit code of the command, 128 plus the signal number, 127 for a missing command and 126 for one that may not run', () => {
    expect(exitCodeOf({ exitCode: 0 })).toBe(0);
    expect(exitCodeOf({ exitCode: 42 })).toBe(42);
    expect(exitCodeOf({ signal: 'SIGTERM' })).toBe(143);
    expect(exitCodeOf({ code: 'ENOENT' })).toBe(127);
    expect(exitCodeOf({ code: 'EACCES' })).toBe(126);
    expect(exitCodeOf({})).toBe(1);
  });
});
