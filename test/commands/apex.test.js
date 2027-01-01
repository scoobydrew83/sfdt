import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { Command } from 'commander';

const ORIGINAL_IS_TTY = process.stdin.isTTY;
afterEach(() => {
  process.stdin.isTTY = ORIGINAL_IS_TTY;
});

vi.mock('../../src/lib/config.js', () => ({ loadConfig: vi.fn() }));
vi.mock('../../src/lib/apex-runner.js', () => ({
  startTrace: vi.fn(),
  stopTrace: vi.fn(),
  listTraceFlags: vi.fn(),
  listLogs: vi.fn(),
  getLog: vi.fn(),
  watchLogs: vi.fn(),
  runAnonymous: vi.fn(),
  DEFAULT_DEBUG_LEVEL: 'SFDT_Trace',
}));
vi.mock('../../src/lib/apex-capture.js', () => ({ captureApex: vi.fn() }));
vi.mock('../../src/lib/exit-codes.js', () => ({ resolveExitCode: vi.fn(() => 1) }));
vi.mock('ora', () => ({
  default: vi.fn(() => ({ start: vi.fn().mockReturnThis(), succeed: vi.fn().mockReturnThis(), fail: vi.fn().mockReturnThis() })),
}));

import { loadConfig } from '../../src/lib/config.js';
import {
  startTrace,
  stopTrace,
  listTraceFlags,
  listLogs,
  getLog,
  watchLogs,
  runAnonymous,
} from '../../src/lib/apex-runner.js';
import { captureApex } from '../../src/lib/apex-capture.js';
import { registerApexCommand } from '../../src/commands/apex.js';

function createProgram() {
  const program = new Command();
  program.exitOverride();
  registerApexCommand(program);
  return program;
}

async function runJson(argv) {
  const writeSpy = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
  await createProgram().parseAsync(['node', 'sfdt', ...argv]);
  const out = writeSpy.mock.calls.map((c) => c[0]).join('');
  writeSpy.mockRestore();
  return JSON.parse(out);
}

beforeEach(() => {
  vi.resetAllMocks();
  process.exitCode = undefined;
  loadConfig.mockResolvedValue({ _projectRoot: '/p', defaultOrg: 'dev' });
  startTrace.mockResolvedValue({ org: 'dev', user: 'admin@example.com', traceFlagId: '7tf1', debugLevel: 'SFDT_Trace', debugLevelCreated: false, expirationDate: 'x' });
  stopTrace.mockResolvedValue({ org: 'dev', user: 'admin@example.com', deleted: 1, ids: ['7tf1'] });
  listTraceFlags.mockResolvedValue({ org: 'dev', traceFlags: [] });
  listLogs.mockResolvedValue({ org: 'dev', total: 1, logs: [{ id: 'L1', startTime: 't', status: 'Success', operation: 'Api', user: 'Ada', lengthBytes: 9 }] });
  getLog.mockResolvedValue({ org: 'dev', id: 'L1', lengthBytes: 4, log: 'BODY', outputFile: null });
  watchLogs.mockResolvedValue({ org: 'dev', watchedMs: 1000, newLogs: 0, logs: [] });
  runAnonymous.mockResolvedValue({ org: 'dev', success: true, compiled: true, logs: 'LOG' });
});

describe('apex trace', () => {
  it('starts a trace with defaults (60 min, sfdt debug level)', async () => {
    const out = await runJson(['apex', 'trace', 'start', '--json']);
    expect(startTrace).toHaveBeenCalledWith('dev', { user: undefined, durationMinutes: 60, debugLevel: 'SFDT_Trace' });
    expect(out).toMatchObject({ status: 0, result: { traceFlagId: '7tf1' } });
  });

  it('passes --user, --duration, --level and --org through', async () => {
    await runJson(['apex', 'trace', 'start', '--org', 'qa', '--user', 'u@x.com', '--duration', '30', '--level', 'SFDC_DevConsole', '--json']);
    expect(startTrace).toHaveBeenCalledWith('qa', { user: 'u@x.com', durationMinutes: 30, debugLevel: 'SFDC_DevConsole' });
  });

  it('lists trace flags', async () => {
    const out = await runJson(['apex', 'trace', 'list', '--json']);
    expect(listTraceFlags).toHaveBeenCalledWith('dev');
    expect(out).toMatchObject({ status: 0, result: { traceFlags: [] } });
  });

  it('stops trace flags with --all', async () => {
    await runJson(['apex', 'trace', 'stop', '--all', '--json']);
    expect(stopTrace).toHaveBeenCalledWith('dev', { user: undefined, all: true });
  });

  it('U124: start and stop pass --class and --trigger to the runner', async () => {
    await runJson(['apex', 'trace', 'start', '--class', 'XtwoCalc', '--duration', '30', '--json']);
    expect(startTrace).toHaveBeenLastCalledWith('dev', { user: undefined, className: 'XtwoCalc', triggerName: undefined, durationMinutes: 30, debugLevel: 'SFDT_Trace' });
    await runJson(['apex', 'trace', 'start', '--trigger', 'AccountTrigger', '--json']);
    expect(startTrace.mock.calls[1][1]).toMatchObject({ triggerName: 'AccountTrigger' });
    await runJson(['apex', 'trace', 'stop', '--class', 'XtwoCalc', '--json']);
    expect(stopTrace).toHaveBeenLastCalledWith('dev', { user: undefined, all: false, className: 'XtwoCalc', triggerName: undefined });
    await runJson(['apex', 'trace', 'stop', '--trigger', 'AccountTrigger', '--json']);
    expect(stopTrace.mock.calls[1][1]).toMatchObject({ triggerName: 'AccountTrigger' });
  });

  it('U124: the help and the result of a class flag say that a user flag is still needed to get a log', async () => {
    const start = createProgram().commands[0].commands.find((c) => c.name() === 'trace').commands.find((c) => c.name() === 'start');
    expect(start.helpInformation().replace(/\s+/g, ' ')).toMatch(/sets the log levels of that code.*user trace flag is still needed to get a log/i);
    startTrace.mockResolvedValue({ org: 'dev', user: null, class: 'XtwoCalc', logType: 'CLASS_TRACING', traceFlagId: '7tf9', debugLevel: 'SFDT_Trace', expirationDate: 'x' });
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    await createProgram().parseAsync(['node', 'sfdt', 'apex', 'trace', 'start', '--class', 'XtwoCalc']);
    const text = log.mock.calls.map((c) => String(c[0])).join('\n');
    log.mockRestore();
    expect(text).toContain('class XtwoCalc');
    expect(text).toMatch(/user trace flag/);
  });

  it('errors as JSON when no org is configured', async () => {
    loadConfig.mockResolvedValue({ _projectRoot: '/p' });
    const out = await runJson(['apex', 'trace', 'list', '--json']);
    expect(out).toMatchObject({ status: 1, message: expect.stringMatching(/--org/) });
  });

  it('reports a runner failure on stderr in pretty mode', async () => {
    listTraceFlags.mockRejectedValue(new Error('org unreachable'));
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    await createProgram().parseAsync(['node', 'sfdt', 'apex', 'trace', 'list']);
    expect(errSpy).toHaveBeenCalledWith(expect.stringContaining('org unreachable'));
    expect(process.exitCode).toBe(1);
    errSpy.mockRestore();
  });
});

describe('apex logs', () => {
  it('lists logs with limit and user filters', async () => {
    await runJson(['apex', 'logs', 'list', '--limit', '5', '--user', 'Ada', '--json']);
    expect(listLogs).toHaveBeenCalledWith('dev', { limit: 5, user: 'Ada' });
  });

  it('gets one log by id and honours --output', async () => {
    await runJson(['apex', 'logs', 'get', 'L1', '--output', '/tmp/x.log', '--json']);
    expect(getLog).toHaveBeenCalledWith('dev', 'L1', { outputFile: '/tmp/x.log' });
  });

  it('prints the raw log body in pretty mode', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    await createProgram().parseAsync(['node', 'sfdt', 'apex', 'logs', 'get', 'L1']);
    expect(logSpy.mock.calls.map((c) => String(c[0])).join('\n')).toContain('BODY');
    logSpy.mockRestore();
  });

  it('watches with bounded defaults (5s interval, 300s duration)', async () => {
    await runJson(['apex', 'logs', 'watch', '--json']);
    expect(watchLogs).toHaveBeenCalledWith(
      'dev',
      expect.objectContaining({ intervalMs: 5000, durationMs: 300_000, maxLogs: Infinity, fetchBody: true }),
    );
  });

  it('passes watch bounds through (--interval/--duration/--max/--no-body)', async () => {
    await runJson(['apex', 'logs', 'watch', '--interval', '2', '--duration', '10', '--max', '3', '--no-body', '--json']);
    expect(watchLogs).toHaveBeenCalledWith(
      'dev',
      expect.objectContaining({ intervalMs: 2000, durationMs: 10_000, maxLogs: 3, fetchBody: false }),
    );
  });
});

describe('apex run', () => {
  it('runs a file and emits the diagnostics envelope', async () => {
    const out = await runJson(['apex', 'run', '--file', 'scripts/x.apex', '--json']);
    expect(runAnonymous).toHaveBeenCalledWith('dev', { file: 'scripts/x.apex', code: undefined });
    expect(out).toMatchObject({ status: 0, result: { success: true } });
    expect(process.exitCode).toBeUndefined();
  });

  it('U123: --debug-level and a repeated --category-level are passed to the runner', async () => {
    await runJson(['apex', 'run', '--file', 'a.apex', '--debug-level', 'DETAIL', '--json']);
    expect(runAnonymous).toHaveBeenLastCalledWith('dev', { file: 'a.apex', code: undefined, debugLevel: 'DETAIL', categoryLevels: undefined });
    await runJson(['apex', 'run', '--file', 'a.apex', '--category-level', 'Apex_code=FINEST', '--category-level', 'Db=NONE', '--json']);
    expect(runAnonymous).toHaveBeenLastCalledWith('dev', { file: 'a.apex', code: undefined, debugLevel: undefined, categoryLevels: ['Apex_code=FINEST', 'Db=NONE'] });
  });

  it('sets a non-zero exit code when the Apex failed', async () => {
    runAnonymous.mockResolvedValue({ org: 'dev', success: false, compiled: false, compileProblem: 'bad', line: 1, column: 2 });
    const out = await runJson(['apex', 'run', '--file', 'scripts/x.apex', '--json']);
    expect(out).toMatchObject({ status: 0, result: { success: false } });
    expect(process.exitCode).toBe(1);
  });

  it('refuses to run without --file on an interactive TTY', async () => {
    process.stdin.isTTY = true;
    const out = await runJson(['apex', 'run', '--json']);
    expect(runAnonymous).not.toHaveBeenCalled();
    expect(out).toMatchObject({ status: 1, message: expect.stringMatching(/--file|stdin/) });
  });

  it('reports runtime failure details in pretty mode', async () => {
    runAnonymous.mockResolvedValue({ org: 'dev', success: false, compiled: true, exceptionMessage: 'System.NullPointerException', exceptionStackTrace: 'line 1' });
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    await createProgram().parseAsync(['node', 'sfdt', 'apex', 'run', '--file', 'x.apex']);
    expect(errSpy.mock.calls.map((c) => String(c[0])).join('\n')).toContain('System.NullPointerException');
    expect(process.exitCode).toBe(1);
    errSpy.mockRestore();
  });
});

describe('apex capture', () => {
  const captured = (extra = {}) => ({
    result: {
      org: 'dev', user: 'admin@example.com', exitCode: 0, signal: null, commandError: null,
      traceFlag: { id: '7tf1', created: true, deleted: true }, logDir: '/p/logs/apex-capture/x', logs: [], limits: [], limitsNote: 'No debug log of admin@example.com was found for the time the command ran.',
      ...extra,
    },
    warnings: [],
  });

  it('G21: everything after -- is the command, and the options before it are sfdt\'s', async () => {
    captureApex.mockResolvedValue(captured());
    const out = await runJson(['apex', 'capture', '--org', 'qa', '--user', 'u@x.com', '--level', 'Mine', '--duration', '5', '--wait', '3', '--max', '7', '--json', '--', 'sf', 'apex', 'run', '--file', 'a.apex', '--json', '--org', 'other']);
    expect(captureApex).toHaveBeenCalledWith('qa', expect.objectContaining({
      command: ['sf', 'apex', 'run', '--file', 'a.apex', '--json', '--org', 'other'],
      user: 'u@x.com',
      debugLevel: 'Mine',
      durationMinutes: 5,
      waitSeconds: 3,
      maxLogs: 7,
      projectRoot: '/p',
      logDir: '/p/logs',
      childStdout: 2,
    }));
    expect(out).toMatchObject({ status: 0, result: { org: 'dev', exitCode: 0 }, warnings: [] });
  });

  it('G21: the exit code and the status of the envelope are the command\'s, and the warnings are in the envelope', async () => {
    captureApex.mockResolvedValue({ ...captured({ exitCode: 3 }), warnings: ['The trace flag ran out'] });
    const out = await runJson(['apex', 'capture', '--json', '--', 'false']);
    expect(out).toMatchObject({ status: 3, result: { exitCode: 3 }, warnings: ['The trace flag ran out'] });
    expect(process.exitCode).toBe(3);
  });

  it('G21: without --json the output of the command keeps stdout to itself and the summary goes to stderr', async () => {
    captureApex.mockResolvedValue({
      ...captured({
        exitCode: 2,
        logs: [{ id: '07L1', operation: 'Api', status: 'Success', lengthBytes: 9 }],
        limits: [
          { namespace: '(default)', name: 'Number of SOQL queries', used: 3, limit: 100, logId: '07L1' },
          { namespace: '(default)', name: 'Number of DML rows', used: 0, limit: 10000, logId: '07L1' },
        ],
        limitsNote: null,
      }),
      warnings: ['Careful'],
    });
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    await createProgram().parseAsync(['node', 'sfdt', 'apex', 'capture', '--', 'sf', 'apex', 'run']);
    const text = err.mock.calls.map((c) => String(c[0])).join('\n');
    expect(log).not.toHaveBeenCalled();
    log.mockRestore();
    err.mockRestore();
    expect(captureApex.mock.calls[0][1].childStdout).toBe('inherit');
    expect(text).toContain('Careful');
    expect(text).toContain('1 debug log(s) of admin@example.com saved in');
    expect(text).toContain('Number of SOQL queries: 3 out of 100');
    expect(text).not.toContain('Number of DML rows');
    expect(process.exitCode).toBe(2);
  });

  it('G21: says so when no limits were in the log', async () => {
    captureApex.mockResolvedValue(captured({ logs: [{ id: '07L1' }], limitsNote: 'No limits were in the log: the debug level needs Apex profiling at INFO or finer to write them.' }));
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    await createProgram().parseAsync(['node', 'sfdt', 'apex', 'capture', '--', 'true']);
    const text = err.mock.calls.map((c) => String(c[0])).join('\n');
    err.mockRestore();
    expect(text).toContain('No limits were in the log');
    expect(text).not.toContain('Governor limits');
  });

  it('G21: a command without -- before it is refused and nothing runs', async () => {
    const out = await runJson(['apex', 'capture', 'sf', 'apex', 'run', '--json']);
    expect(out).toMatchObject({ status: 1, message: expect.stringMatching(/Put "--" before the command/) });
    expect(captureApex).not.toHaveBeenCalled();
  });
});

describe('apex guards', () => {
  it('logs watch --json prints no log bodies', async () => {
    watchLogs.mockImplementation(async (_org, { onLog }) => {
      onLog({ meta: { id: 'L1' }, body: 'BODY' });
      return { org: 'dev', watchedMs: 1, newLogs: 1, logs: [] };
    });
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    await runJson(['apex', 'logs', 'watch', '--json']);
    expect(log).not.toHaveBeenCalled();
    log.mockRestore();
  });
});
