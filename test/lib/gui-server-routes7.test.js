/**
 * Route tests for the execa-streaming SSE handlers whose success paths the
 * existing suites only touch on their validation/error branches:
 *
 *   POST /api/command/run     (structured + non-structured command runs)
 *   POST /api/release/deploy  (preflight gate, deploy, dry-run, job-id capture)
 *
 * These handlers spawn a child process via `execa`, pipe its stdout/stderr
 * through `readline`, and post-process the buffered lines. To exercise the
 * real streaming + post-processing code we replace the global execa mock with
 * a fake child: a promise that resolves only AFTER its readable stdout/stderr
 * have been fully drained, so the per-line handlers run before the post-await
 * logic. Mirrors the mocking convention of the sibling gui-server route tests.
 */

import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest';
import { Readable } from 'stream';

// ─── Mocks ──────────────────────────────────────────────────────────────────

vi.mock('../../src/lib/log-writer.js', () => ({
  writeLog: vi.fn().mockResolvedValue(undefined),
  parseSfdtLogLines: vi.fn().mockReturnValue({ checks: [], components: [] }),
  readLatestLog: vi.fn().mockResolvedValue(null),
}));

vi.mock('../../src/lib/update-checker.js', async (importActual) => ({
  ...(await importActual()),
  fetchLatestVersion: vi.fn().mockResolvedValue('1.0.0'),
}));

vi.mock('../../src/lib/audit-logger.js', () => ({
  logAuditEvent: vi.fn().mockResolvedValue(undefined),
  redactSensitiveData: vi.fn((s) => s),
}));

vi.mock('fs-extra', () => ({
  default: {
    existsSync: vi.fn().mockReturnValue(false),
    pathExists: vi.fn().mockResolvedValue(false),
    readJson: vi.fn().mockResolvedValue([]),
    readdir: vi.fn().mockResolvedValue([]),
    readFile: vi.fn().mockResolvedValue(''),
    outputJson: vi.fn().mockResolvedValue(undefined),
    stat: vi.fn().mockResolvedValue({ mtime: new Date(), size: 0, isDirectory: () => false }),
    remove: vi.fn().mockResolvedValue(undefined),
    ensureDir: vi.fn().mockResolvedValue(undefined),
    writeFile: vi.fn().mockResolvedValue(undefined),
    writeJson: vi.fn().mockResolvedValue(undefined),
  },
}));

vi.mock('execa', () => ({
  execa: vi.fn(),
}));

// ─── Imports ────────────────────────────────────────────────────────────────

import request from 'supertest';
import fs from 'fs-extra';
import { execa } from 'execa';
import { createGuiApp } from '../../src/lib/gui-server/index.js';
import { writeLog, parseSfdtLogLines } from '../../src/lib/log-writer.js';
import { logAuditEvent } from '../../src/lib/audit-logger.js';

// ─── Shared config & helpers ──────────────────────────────────────────────────

const MOCK_CONFIG = {
  _projectRoot: '/project',
  _configDir: '/project/.sfdt',
  projectName: 'Test Project',
  defaultOrg: 'dev',
  sourceApiVersion: '59.0',
  defaultSourcePath: 'force-app/main/default',
  logDir: '/project/logs',
  features: { ai: false },
};

const VERSION = '0.0.0';
const PORT = 7654;

/**
 * Build an execa-style child: a promise that exposes readable stdout/stderr
 * and only settles once BOTH streams have been drained, guaranteeing the
 * readline 'line' handlers fire before the handler closes them.
 */
function fakeChild({ stdout = [], stderr = [], exitCode = 0 } = {}) {
  const outStream = Readable.from(stdout.map((l) => l + '\n'));
  const errStream = Readable.from(stderr.map((l) => l + '\n'));
  let resolveFn;
  let rejectFn;
  const promise = new Promise((res, rej) => { resolveFn = res; rejectFn = rej; });
  let ended = 0;
  const settle = () => {
    if (++ended < 2) return;
    if (exitCode === 0) resolveFn({ exitCode, stdout: '', stderr: '' });
    else rejectFn(Object.assign(new Error('command failed'), { exitCode }));
  };
  outStream.on('end', settle);
  errStream.on('end', settle);
  promise.stdout = outStream;
  promise.stderr = errStream;
  promise.killed = false;
  promise.kill = vi.fn();
  return promise;
}

// G03: the Release Hub reads a run's advisories only from the job that run
// started (`sf project deploy report --job-id <the Validation Job ID it
// printed>`); a run that printed no job id reads no report and shows its
// advisories as unread, never another run's. `sf project deploy report
// --json` for job 0Af000000000001AAA with no advisories:
const NO_ADVISORIES = { stdout: '{"status":0,"result":{"id":"0Af000000000001AAA","done":true,"success":true}}', exitCode: 0 };
const UNREAD = { advisoriesUnread: true };

function collectSse(text) {
  return text
    .split('\n\n')
    .filter((c) => c.startsWith('data:'))
    .map((c) => JSON.parse(c.replace(/^data:\s*/, '')));
}

let app;
let csrf;
beforeAll(async () => {
  app = createGuiApp(MOCK_CONFIG, VERSION, PORT);
  csrf = (await request(app).get('/api/csrf-token')).body.token;
});
afterAll(async () => {
  await app.cleanup?.();
});
beforeEach(() => {
  vi.clearAllMocks();
  fs.readJson.mockResolvedValue([]);
  fs.outputJson.mockResolvedValue(undefined);
});

// ─── POST /api/update/stream — streaming (non-zero exit, no process.exit) ─────

describe('POST /api/update/stream', () => {
  it('returns 405 on GET', async () => {
    const res = await request(app).get('/api/update/stream');
    expect(res.status).toBe(405);
  });

  it('streams npm output and a non-zero result without restarting', async () => {
    // A non-zero exit avoids the success branch's process.exit(0).
    execa.mockReturnValue(fakeChild({ stdout: ['npm WARN', 'install failed'], exitCode: 1 }));

    const res = await request(app)
      .post('/api/update/stream')
      .set('X-SFDT-CSRF', csrf)
      .send({});

    expect(res.status).toBe(200);
    const events = collectSse(res.text);
    expect(events.some((e) => e.type === 'log' && e.line === 'npm WARN')).toBe(true);
    expect(events.some((e) => e.type === 'result' && e.exitCode === 1)).toBe(true);
    // No 'restarting' event on a failed update.
    expect(events.some((e) => e.type === 'restarting')).toBe(false);
  });
});

// ─── POST /api/command/run — streaming success paths ──────────────────────────

describe('POST /api/command/run — streaming success', () => {
  it('streams logs and writes a structured log for preflight', async () => {
    execa.mockReturnValue(fakeChild({ stdout: ['Running preflight', 'OK'], exitCode: 0 }));
    const res = await request(app)
      .post('/api/command/run')
      .set('X-SFDT-CSRF', csrf)
      .send({ command: 'preflight' });

    expect(res.status).toBe(200);
    const events = collectSse(res.text);
    expect(events.some((e) => e.type === 'log' && e.line === 'Running preflight')).toBe(true);
    expect(events.at(-1)).toEqual({ type: 'result', exitCode: 0 });
    expect(writeLog).toHaveBeenCalledOnce();
    expect(writeLog.mock.calls[0][1]).toBe('preflight');
  });

  it('writes a test-run structured log for the test command', async () => {
    execa.mockReturnValue(fakeChild({ stdout: ['test output'], exitCode: 0 }));
    const res = await request(app)
      .post('/api/command/run')
      .set('X-SFDT-CSRF', csrf)
      .send({ command: 'test' });

    expect(res.status).toBe(200);
    expect(writeLog).toHaveBeenCalledOnce();
    expect(writeLog.mock.calls[0][1]).toBe('test-run');
  });

  it('writes a structured drift log for the drift command', async () => {
    execa.mockReturnValue(fakeChild({ stdout: ['scanning'], exitCode: 0 }));
    const res = await request(app)
      .post('/api/command/run')
      .set('X-SFDT-CSRF', csrf)
      .send({ command: 'drift' });

    expect(res.status).toBe(200);
    expect(writeLog).toHaveBeenCalledOnce();
    expect(writeLog.mock.calls[0][1]).toBe('drift');
  });

  it('U021: a drift run that exits non-zero records an error status, never clean', async () => {
    execa.mockReturnValue(fakeChild({
      stdout: ['Comparing org metadata against local source...'],
      stderr: ['Could not read the output of sf project retrieve preview; drift is unknown.'],
      exitCode: 1,
    }));
    const res = await request(app)
      .post('/api/command/run')
      .set('X-SFDT-CSRF', csrf)
      .send({ command: 'drift' });

    expect(res.status).toBe(200);
    expect(writeLog).toHaveBeenCalledOnce();
    const [, type, data, meta] = writeLog.mock.calls[0];
    expect(type).toBe('drift');
    expect(data.status).toBe('error');
    expect(data.status).not.toBe('clean');
    expect(data.components).toEqual([]);
    expect(data.error).toMatch(/exited with code 1/);
    expect(meta.exitCode).toBe(1);
  });

  it('U021: a drift run that exits 0 with no components is clean, with components is drift', async () => {
    execa.mockReturnValue(fakeChild({ stdout: ['No drift detected.'], exitCode: 0 }));
    await request(app).post('/api/command/run').set('X-SFDT-CSRF', csrf).send({ command: 'drift' });
    expect(writeLog.mock.calls[0][2]).toEqual({ status: 'clean', components: [] });

    writeLog.mockClear();
    parseSfdtLogLines.mockReturnValueOnce({ checks: [], components: [{ name: 'ExampleService', type: 'Unknown', drift: 'Modified' }] });
    execa.mockReturnValue(fakeChild({ stdout: ['SFDT_LOG:component:ExampleService:Unknown:Modified'], exitCode: 0 }));
    await request(app).post('/api/command/run').set('X-SFDT-CSRF', csrf).send({ command: 'drift' });
    expect(writeLog.mock.calls[0][2].status).toBe('drift');
    expect(writeLog.mock.calls[0][2].components).toHaveLength(1);
  });

  it('writes a raw JSON log for a non-structured command (deploy)', async () => {
    execa.mockReturnValue(fakeChild({ stdout: ['Deploying...'], exitCode: 0 }));
    const res = await request(app)
      .post('/api/command/run')
      .set('X-SFDT-CSRF', csrf)
      .send({ command: 'deploy', targetOrg: 'dev' });

    expect(res.status).toBe(200);
    expect(writeLog).not.toHaveBeenCalled();
    expect(fs.outputJson).toHaveBeenCalledOnce();
    const payload = fs.outputJson.mock.calls[0][1];
    expect(payload.command).toBe('deploy');
    expect(payload.exitCode).toBe(0);
  });

  it('reports a non-zero exit code from the child', async () => {
    execa.mockReturnValue(fakeChild({ stderr: ['boom'], exitCode: 2 }));
    const res = await request(app)
      .post('/api/command/run')
      .set('X-SFDT-CSRF', csrf)
      .send({ command: 'quality' });

    expect(res.status).toBe(200);
    const events = collectSse(res.text);
    expect(events.at(-1)).toEqual({ type: 'result', exitCode: 2 });
  });

  it('passes test classes and a valid testLevel through without error', async () => {
    execa.mockReturnValue(fakeChild({ stdout: ['ok'], exitCode: 0 }));
    const res = await request(app)
      .post('/api/command/run')
      .set('X-SFDT-CSRF', csrf)
      .send({ command: 'test', classes: 'MyTest, OtherTest', testLevel: 'RunSpecifiedTests' });

    expect(res.status).toBe(200);
    expect(writeLog).toHaveBeenCalledOnce();
  });

  it('emits an SSE error when the child cannot be spawned', async () => {
    execa.mockImplementation(() => { throw new Error('spawn ENOENT'); });
    const res = await request(app)
      .post('/api/command/run')
      .set('X-SFDT-CSRF', csrf)
      .send({ command: 'preflight' });

    const events = collectSse(res.text);
    expect(events.some((e) => e.type === 'error' && /spawn ENOENT/.test(e.message))).toBe(true);
  });
});

// ─── POST /api/release/deploy — streaming success paths ───────────────────────

describe('POST /api/release/deploy — streaming success', () => {
  it('runs preflight then deploy, appends history, and emits result', async () => {
    // Both the preflight child and the deploy child succeed.
    execa
      .mockReturnValueOnce(fakeChild({ stdout: ['preflight pass'], exitCode: 0 }))
      .mockReturnValueOnce(fakeChild({ stdout: ['Deploy succeeded'], exitCode: 0 }));

    const res = await request(app)
      .post('/api/release/deploy')
      .set('X-SFDT-CSRF', csrf)
      .send({ org: 'dev' });

    expect(res.status).toBe(200);
    const events = collectSse(res.text);
    expect(events.at(-1)).toEqual({ type: 'result', exitCode: 0, content: UNREAD });
    expect(fs.outputJson).toHaveBeenCalledOnce(); // deploy-history append
    // start + end audit events
    expect(logAuditEvent).toHaveBeenCalledTimes(2);
    expect(logAuditEvent.mock.calls[0][0]).toBe('deployment-start');
    expect(logAuditEvent.mock.calls[1][0]).toBe('deployment-end');
  });

  it('short-circuits with the preflight exit code when preflight fails', async () => {
    execa.mockReturnValueOnce(fakeChild({ stderr: ['preflight FAIL'], exitCode: 1 }));

    const res = await request(app)
      .post('/api/release/deploy')
      .set('X-SFDT-CSRF', csrf)
      .send({ org: 'dev' });

    const events = collectSse(res.text);
    expect(events.at(-1)).toEqual({ type: 'result', exitCode: 1 });
    // Only the preflight child ran — deploy was never reached.
    expect(execa).toHaveBeenCalledTimes(1);
    // No history append and no deployment-end audit on the preflight gate.
    expect(fs.outputJson).not.toHaveBeenCalled();
  });

  it('logs validation audit events and captures a validation job id on dry-run', async () => {
    execa.mockReturnValueOnce(
      fakeChild({ stdout: ['Validation Job ID: 0Af000000000001AAA'], exitCode: 0 })
    );

    const res = await request(app)
      .post('/api/release/deploy')
      .set('X-SFDT-CSRF', csrf)
      .send({ org: 'dev', dryRun: true, skipPreflight: true });

    expect(res.status).toBe(200);
    const events = collectSse(res.text);
    const result = events.at(-1);
    expect(result.type).toBe('result');
    expect(result.content.validationJobId).toBe('0Af000000000001AAA');
    expect(logAuditEvent.mock.calls[0][0]).toBe('validation-start');
    expect(logAuditEvent.mock.calls[1][0]).toBe('validation-end');
  });

  it('omits the job id from the result when the dry-run prints no Validation Job ID line', async () => {
    execa
      .mockReturnValueOnce(fakeChild({ stdout: ['Validating deployment...', 'Validation succeeded'], exitCode: 0 }));

    const res = await request(app)
      .post('/api/release/deploy')
      .set('X-SFDT-CSRF', csrf)
      .send({ org: 'dev', dryRun: true, skipPreflight: true });

    expect(res.status).toBe(200);
    const result = collectSse(res.text).at(-1);
    // A successful validate with no capturable id must still report success,
    // and must not invent a job id — the dashboard keys its "Quick Deploy will
    // reuse job …" claim off this field (issue #346). Its advisories are unread.
    expect(result).toEqual({ type: 'result', exitCode: 0, content: UNREAD });
    expect(result.content.validationJobId).toBeUndefined();
    // The run is still audited as a completed validation.
    expect(logAuditEvent.mock.calls[1][0]).toBe('validation-end');
    expect(logAuditEvent.mock.calls[1][1].capturedValidationJobId).toBeNull();
  });

  it('does not capture a bare 0Af token that is not on a Validation Job ID line', async () => {
    // JOB_ID_PATTERN anchors on the printed label, whereas the shell helper
    // `extract_job_id()` in scripts/core/deployment-assistant.sh matches any
    // bare `0Af…` token. This pins the server side of that divergence so the
    // two parsers cannot drift silently.
    execa
      .mockReturnValueOnce(fakeChild({ stdout: ['Deploy request 0Af000000000001AAA queued'], exitCode: 0 }));

    const res = await request(app)
      .post('/api/release/deploy')
      .set('X-SFDT-CSRF', csrf)
      .send({ org: 'dev', dryRun: true, skipPreflight: true });

    expect(res.status).toBe(200);
    expect(collectSse(res.text).at(-1)).toEqual({ type: 'result', exitCode: 0, content: UNREAD });
  });

  it('accepts a manifest, sourceDir, validationJobId and destructiveTiming and deploys', async () => {
    execa
      .mockReturnValueOnce(fakeChild({ stdout: ['quick deploy ok'], exitCode: 0 }));

    const res = await request(app)
      .post('/api/release/deploy')
      .set('X-SFDT-CSRF', csrf)
      .send({
        org: 'dev',
        skipPreflight: true,
        manifest: 'manifest/release/rl-1.0.0-package.xml',
        sourceDir: 'force-app/main/default',
        validationJobId: '0Af000000000001AAA',
        destructiveTiming: 'pre',
        testLevel: 'RunLocalTests',
        testClasses: 'MyTest,OtherTest',
      });

    expect(res.status).toBe(200);
    const events = collectSse(res.text);
    expect(events.at(-1)).toEqual({ type: 'result', exitCode: 0, content: UNREAD });
  });

  it('emits an SSE error when the deploy child throws', async () => {
    execa.mockImplementation(() => { throw new Error('deploy exploded'); });

    const res = await request(app)
      .post('/api/release/deploy')
      .set('X-SFDT-CSRF', csrf)
      .send({ org: 'dev', skipPreflight: true });

    const events = collectSse(res.text);
    expect(events.some((e) => e.type === 'error' && /deploy exploded/.test(e.message))).toBe(true);
  });
});

// ─── G03: Release Hub carries deploy advisories ──────────────────────────────

describe('POST /api/release/deploy — deploy advisories', () => {
  it('G03: adds the run\'s Salesforce advisories to the result and the deploy history', async () => {
    const report = JSON.stringify({
      status: 0,
      result: { id: '0Af000000000001AAA', success: true, notifications: { messageCode: 'ApexApiVersionRetirement', messageText: '<text>' } },
    });
    execa
      .mockReturnValueOnce(fakeChild({ stdout: ['Validation Job ID: 0Af000000000001AAA'], exitCode: 0 }))
      .mockResolvedValueOnce({ stdout: report, exitCode: 0 });

    const res = await request(app)
      .post('/api/release/deploy')
      .set('X-SFDT-CSRF', csrf)
      .send({ org: 'dev', dryRun: true, skipPreflight: true });

    expect(execa.mock.calls[1][1]).toEqual(['project', 'deploy', 'report', '--job-id', '0Af000000000001AAA', '--target-org', 'dev', '--json']);
    const result = collectSse(res.text).at(-1);
    expect(result.content).toEqual({
      validationJobId: '0Af000000000001AAA',
      advisories: [{ code: 'ApexApiVersionRetirement', message: '<text>' }],
    });
    const history = fs.outputJson.mock.calls[0][1];
    expect(history[0].advisories).toEqual([{ code: 'ApexApiVersionRetirement', message: '<text>' }]);
  });

  it('G03: a report it could not read is marked unread, not shown as a run without advisories', async () => {
    execa
      .mockReturnValueOnce(fakeChild({ stdout: ['Validation Job ID: 0Af000000000001AAA'], exitCode: 0 }))
      .mockResolvedValueOnce({ stdout: 'not json at all', exitCode: 0 });

    const res = await request(app)
      .post('/api/release/deploy')
      .set('X-SFDT-CSRF', csrf)
      .send({ org: 'dev', dryRun: true, skipPreflight: true });

    const result = collectSse(res.text).at(-1);
    expect(result.content).toEqual({ validationJobId: '0Af000000000001AAA', advisoriesUnread: true });
    const history = fs.outputJson.mock.calls[0][1];
    expect(history[0].advisoriesUnread).toBe(true);
    expect(history[0].advisories).toBeUndefined();
  });

  it('G03: a run that printed no job id of its own reads no report and shows its advisories as unread', async () => {
    for (const [body, line] of [
      [{ org: 'dev', skipPreflight: true }, 'Deploy done'],
      [{ org: 'dev', skipPreflight: true, validationJobId: '0Af000000000001AAA' }, 'Quick Deploy using validation job ID: 0Af000000000001AAA'],
      [{ org: 'dev', dryRun: true, skipPreflight: true }, 'Validation failed'],
    ]) {
      vi.clearAllMocks();
      execa.mockReset();
      execa.mockReturnValueOnce(fakeChild({ stdout: [line], exitCode: 0 }));
      const res = await request(app).post('/api/release/deploy').set('X-SFDT-CSRF', csrf).send(body);
      expect(execa, line).toHaveBeenCalledTimes(1);
      expect(execa.mock.calls.some((c) => c[1]?.includes?.('--use-most-recent')), line).toBe(false);
      expect(collectSse(res.text).at(-1).content, line).toEqual(UNREAD);
      expect(fs.outputJson.mock.calls[0][1][0].advisoriesUnread, line).toBe(true);
    }
  });

  it('G03: a report of another job than the run\'s own is not shown as its advisories', async () => {
    const other = JSON.stringify({
      status: 0,
      result: { id: '0Af000000000002AAA', success: true, notifications: { messageCode: 'ApexApiVersionRetirement', messageText: '<text>' } },
    });
    execa
      .mockReturnValueOnce(fakeChild({ stdout: ['Validation Job ID: 0Af000000000001AAA'], exitCode: 0 }))
      .mockResolvedValueOnce({ stdout: other, exitCode: 0 });
    const res = await request(app)
      .post('/api/release/deploy')
      .set('X-SFDT-CSRF', csrf)
      .send({ org: 'dev', dryRun: true, skipPreflight: true });
    expect(collectSse(res.text).at(-1).content).toEqual({ validationJobId: '0Af000000000001AAA', advisoriesUnread: true });
  });
});
