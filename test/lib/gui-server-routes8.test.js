/**
 * Route tests for the pull SSE handler's mode branches and the compare/stream
 * diff loop — paths the existing suites only touch on their validation/error
 * branches.
 *
 *   POST /api/pull           (delta / full / preview / group / unknown modes)
 *   GET  /api/compare/stream (per-type batch diff loop body)
 *
 * The delta mode is driven by mocked org-inventory / pull-cache /
 * parallel-retrieve collaborators; the full/preview/group modes shell out via
 * child_process.spawn, which we replace with a fake EventEmitter child that
 * drains its streams then emits 'close'. compare/stream is driven by a mocked
 * readCompare + compareContent.
 */

import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest';
import http from 'node:http';
import { Readable } from 'stream';
import { EventEmitter } from 'events';

vi.mock('../../src/lib/log-writer.js', () => ({
  writeLog: vi.fn().mockResolvedValue(undefined),
  parseSfdtLogLines: vi.fn().mockReturnValue({ checks: [], components: [] }),
  readLatestLog: vi.fn().mockResolvedValue(null),
}));

vi.mock('../../src/lib/update-checker.js', async (importActual) => ({
  ...(await importActual()),
  fetchLatestVersion: vi.fn().mockResolvedValue('1.0.0'),
}));

vi.mock('../../src/lib/org-inventory.js', () => ({
  fetchOrgInventory: vi.fn(),
  scanOrg: vi.fn(),
}));

vi.mock('../../src/lib/pull-cache.js', () => ({
  initCache: vi.fn(() => ({ close: vi.fn() })),
  getDelta: vi.fn(() => new Map()),
  updateCache: vi.fn(),
}));

vi.mock('../../src/lib/parallel-retrieve.js', () => ({
  parallelRetrieve: vi.fn(),
}));

vi.mock('../../src/lib/tracked-pull.js', async (importActual) => ({
  ...(await importActual()),
  whyCache: vi.fn(),
  runTrackedPull: vi.fn(),
  uncommittedFilesOf: vi.fn(),
}));

vi.mock('../../src/lib/source-tracking.js', async (importActual) => ({ ...(await importActual()), orgTracksSource: vi.fn(async () => false) }));

vi.mock('../../src/lib/source-dirs.js', () => ({
  buildSourceDirArgs: vi.fn(() => []),
}));

vi.mock('../../src/lib/gui-server/parsers.js', () => ({
  parseTestRunLines: vi.fn(() => ({})),
  parseQualityLines: vi.fn(() => ({})),
  readTestRuns: vi.fn().mockResolvedValue([]),
  readPreflight: vi.fn().mockResolvedValue(null),
  readQuality: vi.fn().mockResolvedValue(null),
  readDrift: vi.fn().mockResolvedValue(null),
  readCompare: vi.fn().mockResolvedValue(null),
  readScan: vi.fn().mockResolvedValue(null),
}));

vi.mock('../../src/lib/gui-server/handlers.js', () => ({
  removeComponentFromXml: vi.fn((xml) => xml),
  addComponentToXml: vi.fn((xml) => xml),
  retrieveComponentXml: vi.fn().mockResolvedValue(null),
  readLocalComponentXml: vi.fn().mockResolvedValue(null),
}));

vi.mock('../../src/lib/retrieve-diff.js', () => ({ compareContent: vi.fn() }));

vi.mock('fs-extra', () => ({
  default: {
    existsSync: vi.fn().mockReturnValue(false),
    pathExists: vi.fn().mockResolvedValue(false),
    readJson: vi.fn().mockResolvedValue(null),
    readdir: vi.fn().mockResolvedValue([]),
    readFile: vi.fn().mockResolvedValue(''),
    outputJson: vi.fn().mockResolvedValue(undefined),
    stat: vi.fn().mockResolvedValue({ mtime: new Date(), size: 0, isDirectory: () => false }),
    remove: vi.fn().mockResolvedValue(undefined),
    ensureDir: vi.fn().mockResolvedValue(undefined),
    writeFile: vi.fn().mockResolvedValue(undefined),
    writeJson: vi.fn().mockResolvedValue(undefined),
    mkdtemp: vi.fn(async (prefix) => `${prefix}mock`),
  },
}));

vi.mock('execa', () => ({ execa: vi.fn().mockResolvedValue({ exitCode: 0, stdout: '', stderr: '' }) }));

vi.mock('child_process', () => ({ spawn: vi.fn() }));

import request from 'supertest';
import { spawn } from 'child_process';
import { createGuiApp } from '../../src/lib/gui-server/index.js';
import { fetchOrgInventory } from '../../src/lib/org-inventory.js';
import { orgTracksSource } from '../../src/lib/source-tracking.js';
import { getDelta, updateCache } from '../../src/lib/pull-cache.js';
import { parallelRetrieve } from '../../src/lib/parallel-retrieve.js';
import { whyCache, runTrackedPull, uncommittedFilesOf } from '../../src/lib/tracked-pull.js';
import { readCompare } from '../../src/lib/gui-server/parsers.js';
import { compareContent } from '../../src/lib/retrieve-diff.js';

const MOCK_CONFIG = {
  _projectRoot: '/project',
  _configDir: '/project/.sfdt',
  projectName: 'Test Project',
  defaultOrg: 'dev',
  sourceApiVersion: '59.0',
  defaultSourcePath: 'force-app/main/default',
  logDir: '/project/logs',
  features: { ai: false },
  pullConfig: {
    pullGroups: {
      ui: { metadata: ['ApexClass:Foo', 'LightningComponentBundle:bar', 'WorkflowAlert:Account.A1', 'WorkflowRule:Account.R1'] },
      empty: { metadata: [] },
      bad: { metadata: ['Not A Valid Entry'] },
    },
  },
};

const VERSION = '0.0.0';
const PORT = 7654;

function fakeSpawnChild({ stdout = [], stderr = [], code = 0 } = {}) {
  const child = new EventEmitter();
  child.stdout = Readable.from(stdout.map((l) => l + '\n'));
  child.stderr = Readable.from(stderr.map((l) => l + '\n'));
  child.killed = false;
  child.kill = vi.fn();
  let ended = 0;
  const done = () => { if (++ended === 2) child.emit('close', code); };
  child.stdout.on('end', done);
  child.stderr.on('end', done);
  return child;
}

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
  whyCache.mockImplementation(async (_config, org) => `${org} has no source tracking`);
  uncommittedFilesOf.mockResolvedValue([]);
});

async function withLeavingClient(steps) {
  const server = app.listen(0);
  try {
    const client = http.request({
      host: '127.0.0.1', port: server.address().port, path: '/api/pull', method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-SFDT-CSRF': csrf, Origin: `http://localhost:${PORT}` },
    });
    client.on('error', () => {});
    const answered = new Promise((resolve) => { client.on('response', resolve); });
    client.end(JSON.stringify({ mode: 'delta', targetOrg: 'dev' }));
    expect((await answered).statusCode).toBe(200);
    await steps(() => client.destroy());
  } finally {
    server.close();
  }
}

describe('POST /api/pull — delta mode on an org with source tracking', () => {
  const pull = () => request(app).post('/api/pull').set('X-SFDT-CSRF', csrf).send({ mode: 'delta', targetOrg: 'dev' });
  const linesOf = (res) => collectSse(res.text).filter((e) => e.type === 'log').map((e) => e.line);

  beforeEach(() => { whyCache.mockResolvedValue(null); });

  it('U019: the dashboard pulls with the tracking of the org, says so and lists no inventory', async () => {
    const lines = ['Pulling with the source tracking of dev: what changed there since the last retrieve or deploy of this project.', 'Retrieved 1 component(s) from dev: 1 changed or new, 0 deleted.', '  Changed ApexClass Foo (force-app/main/default/classes/Foo.cls)'];
    runTrackedPull.mockResolvedValue({ tracked: true, ok: true, components: 1, lines });

    const res = await pull();

    expect(runTrackedPull).toHaveBeenCalledWith(MOCK_CONFIG, 'dev', { cwd: '/project', cacheDir: '/project/.sfdt/cache', signal: expect.any(AbortSignal) });
    expect(fetchOrgInventory).not.toHaveBeenCalled();
    expect(parallelRetrieve).not.toHaveBeenCalled();
    expect(linesOf(res)).toEqual(lines);
    expect(collectSse(res.text).at(-1)).toMatchObject({ type: 'result', exitCode: 0, retrieved: 1 });
  });

  it('U019: a dashboard pull that stopped on a conflict or on uncommitted work fails, with the reason and how to go on', async () => {
    const lines = ['Pulling with the source tracking of dev: …', '1 component(s) changed both in dev and in the local source. Nothing was retrieved:', '  ApexClass Both: force-app/main/default/classes/Both.cls', '  sf project retrieve start --ignore-conflicts --target-org dev'];
    runTrackedPull.mockResolvedValue({ tracked: true, ok: false, components: 0, lines });

    const res = await pull();

    expect(linesOf(res)).toEqual(lines);
    expect(collectSse(res.text).at(-1)).toMatchObject({ type: 'result', exitCode: 1, retrieved: 0 });
  });

  it('U019: a client that cancels ends the pull with the tracking of the org', async () => {
    let signal;
    const started = new Promise((resolve) => {
      runTrackedPull.mockImplementation((_config, _org, options) => {
        signal = options.signal;
        resolve();
        return new Promise((_resolve, reject) => { signal.addEventListener('abort', () => reject(new Error('The pull was cancelled.'))); });
      });
    });
    await withLeavingClient(async (leave) => {
      await started;
      await new Promise((resolve) => { setTimeout(resolve, 50); });
      expect(signal.aborted).toBe(false);
      leave();
      await vi.waitFor(() => expect(signal.aborted).toBe(true));
    });
  });

  it('U019: an org that turns out to have no source tracking is pulled with the cache, and the log says why', async () => {
    runTrackedPull.mockResolvedValue({ tracked: false });
    fetchOrgInventory.mockResolvedValue(new Map([['ApexClass', new Map([['Foo', {}]])]]));
    getDelta.mockReturnValue(new Map([['ApexClass', new Set(['Foo'])]]));
    parallelRetrieve.mockResolvedValue({ retrieved: 1, successfulMembers: ['ApexClass:Foo'], errors: [] });

    const res = await pull();

    expect(linesOf(res)).toContain('Pulling with the sfdt cache, because dev has no source tracking.');
    expect(parallelRetrieve).toHaveBeenCalledOnce();
  });
});

describe('POST /api/pull — delta mode with the cache', () => {
  it.each([[true, false], [null, false], [false, true]])('U019: a cancel ends running retrieves only for an org without source tracking (tracking: %s)', async (tracks, ends) => {
    whyCache.mockResolvedValue('pullConfig.metadataTypes names the metadata types to pull');
    orgTracksSource.mockResolvedValueOnce(tracks);
    fetchOrgInventory.mockResolvedValue(new Map([['ApexClass', new Map([['Foo', {}]])]]));
    getDelta.mockReturnValue(new Map([['ApexClass', new Set(['Foo'])]]));
    parallelRetrieve.mockResolvedValue({ retrieved: 1, successfulMembers: ['ApexClass:Foo'], errors: [] });

    await request(app).post('/api/pull').set('X-SFDT-CSRF', csrf).send({ mode: 'delta', targetOrg: 'dev' });

    const options = parallelRetrieve.mock.calls[0][2];
    expect(options.signal).toBeInstanceOf(AbortSignal);
    expect(options.endRunning).toBe(ends);
  });

  it.each([true, null])('U019: a client that cancels while sfdt asks whether the org tracks its source starts no retrieve (tracking: %s)', async (tracks) => {
    whyCache.mockResolvedValue('pullConfig.metadataTypes names the metadata types to pull');
    fetchOrgInventory.mockResolvedValue(new Map([['ApexClass', new Map([['Foo', {}]])]]));
    getDelta.mockReturnValue(new Map([['ApexClass', new Set(['Foo'])]]));
    let answer;
    const asked = new Promise((resolve) => {
      orgTracksSource.mockImplementationOnce(() => { resolve(); return new Promise((done) => { answer = done; }); });
    });
    await withLeavingClient(async (leave) => {
      await asked;
      leave();
      await new Promise((resolve) => { setTimeout(resolve, 100); });
      answer(tracks);
      await new Promise((resolve) => { setTimeout(resolve, 100); });
    });
    expect(parallelRetrieve).not.toHaveBeenCalled();
  });

  it('U019: a client that cancels while the org is listed starts no retrieve', async () => {
    let list;
    const asked = new Promise((resolve) => {
      fetchOrgInventory.mockImplementation(() => { resolve(); return new Promise((done) => { list = done; }); });
    });
    getDelta.mockReturnValue(new Map([['ApexClass', new Set(['Foo'])]]));
    await withLeavingClient(async (leave) => {
      await asked;
      leave();
      await new Promise((resolve) => { setTimeout(resolve, 100); });
      list(new Map([['ApexClass', new Map([['Foo', {}]])]]));
      await vi.waitFor(() => expect(uncommittedFilesOf).toHaveBeenCalled());
      await new Promise((resolve) => { setTimeout(resolve, 50); });
    });
    expect(parallelRetrieve).not.toHaveBeenCalled();
  });

  it('U019: the dashboard stops before the retrieve when a file it would overwrite holds uncommitted changes', async () => {
    fetchOrgInventory.mockResolvedValue(new Map([['ApexClass', new Map([['Foo', {}]])]]));
    getDelta.mockReturnValue(new Map([['ApexClass', new Set(['Foo'])]]));
    uncommittedFilesOf.mockResolvedValue(['force-app/main/default/classes/Foo.cls']);

    const res = await request(app).post('/api/pull').set('X-SFDT-CSRF', csrf).send({ mode: 'delta', targetOrg: 'dev' });

    const lines = collectSse(res.text).filter((e) => e.type === 'log').map((e) => e.line);
    expect(lines).toContain('Pulling with the sfdt cache, because dev has no source tracking.');
    expect(lines).toContain('1 file(s) that the pull would overwrite or delete hold uncommitted changes. Nothing was retrieved:');
    expect(lines).toContain('  force-app/main/default/classes/Foo.cls');
    expect(parallelRetrieve).not.toHaveBeenCalled();
    expect(updateCache).not.toHaveBeenCalled();
    expect(collectSse(res.text).at(-1)).toMatchObject({ type: 'result', exitCode: 1, retrieved: 0 });
  });
});

describe('POST /api/pull — delta mode', () => {
  it('reports "nothing to pull" when the delta is empty', async () => {
    fetchOrgInventory.mockResolvedValue(new Map([['ApexClass', new Map([['Foo', {}]])]]));
    getDelta.mockReturnValue(new Map());

    const res = await request(app)
      .post('/api/pull')
      .set('X-SFDT-CSRF', csrf)
      .send({ mode: 'delta', targetOrg: 'dev' });

    expect(res.status).toBe(200);
    const events = collectSse(res.text);
    expect(events.some((e) => e.type === 'log' && /up to date/i.test(e.line))).toBe(true);
    expect(events.at(-1)).toMatchObject({ type: 'result', exitCode: 0, retrieved: 0 });
  });

  it('retrieves the delta and updates the cache on success', async () => {
    fetchOrgInventory.mockResolvedValue(new Map([['ApexClass', new Map([['Foo', { a: 1 }]])]]));
    getDelta.mockReturnValue(new Map([['ApexClass', new Set(['Foo'])]]));
    parallelRetrieve.mockResolvedValue({
      retrieved: 1,
      successfulMembers: ['ApexClass:Foo'],
      errors: [],
    });

    const res = await request(app)
      .post('/api/pull')
      .set('X-SFDT-CSRF', csrf)
      .send({ mode: 'delta', targetOrg: 'dev' });

    expect(res.status).toBe(200);
    expect(parallelRetrieve).toHaveBeenCalledOnce();
    expect(updateCache).toHaveBeenCalledOnce();
    const events = collectSse(res.text);
    expect(events.at(-1)).toMatchObject({ type: 'result', exitCode: 0, retrieved: 1 });
  });

  it('U015: the dashboard delta pull hands the chosen org to the batched retrieve', async () => {
    fetchOrgInventory.mockResolvedValue(new Map([['ApexClass', new Map([['Foo', { a: 1 }]])]]));
    getDelta.mockReturnValue(new Map([['ApexClass', new Set(['Foo'])]]));
    parallelRetrieve.mockResolvedValue({ retrieved: 1, successfulMembers: ['ApexClass:Foo'], errors: [] });

    await request(app)
      .post('/api/pull')
      .set('X-SFDT-CSRF', csrf)
      .send({ mode: 'delta', targetOrg: 'named-org' });

    expect(fetchOrgInventory.mock.calls[0][0]).toBe('named-org');
    expect(parallelRetrieve.mock.calls[0][2]).toMatchObject({ targetOrg: 'named-org' });
  });

  it('U015: the dashboard delta pull shows why batches failed', async () => {
    fetchOrgInventory.mockResolvedValue(new Map([['ApexClass', new Map([['Foo', {}], ['Bar', {}]])]]));
    getDelta.mockReturnValue(new Map([['ApexClass', new Set(['Foo', 'Bar'])]]));
    parallelRetrieve.mockResolvedValue({
      retrieved: 1,
      successfulMembers: ['ApexClass:Foo'],
      errors: [{ batch: ['ApexClass:Bar'], error: 'Retried once on its own and failed again: isomorphic-git error: Invalid checksum in GitIndex buffer' }],
    });

    const res = await request(app).post('/api/pull').set('X-SFDT-CSRF', csrf).send({ mode: 'delta', targetOrg: 'dev' });

    const events = collectSse(res.text);
    const lines = events.filter((e) => e.type === 'log').map((e) => e.line);
    expect(lines).toContain('1 batch(es) had errors:');
    expect(lines).toContain('  Retried once on its own and failed again: isomorphic-git error: Invalid checksum in GitIndex buffer');
    expect(events.at(-1)).toMatchObject({ type: 'result', exitCode: 1, retrieved: 1 });
  });

  it('U016: the dashboard delta pull prunes the cache only against the full org inventory', async () => {
    const fresh = new Map([['ApexClass', new Map([['Foo', '2026-04-10T00:00:00.000Z'], ['Bar', '2026-04-01T00:00:00.000Z']])]]);
    fetchOrgInventory.mockResolvedValue(fresh);
    getDelta.mockReturnValue(new Map([['ApexClass', new Set(['Foo'])]]));
    parallelRetrieve.mockResolvedValue({ retrieved: 1, successfulMembers: ['ApexClass:Foo'], errors: [] });

    await request(app).post('/api/pull').set('X-SFDT-CSRF', csrf).send({ mode: 'delta', targetOrg: 'dev' });

    const [, retrieved, opts] = updateCache.mock.calls[0];
    expect([...retrieved.get('ApexClass').keys()]).toEqual(['Foo']);
    expect(opts).toEqual({ fullInventory: fresh });
  });

  it('reports an error result when the delta retrieve has errors', async () => {
    fetchOrgInventory.mockResolvedValue(new Map([['ApexClass', new Map([['Foo', {}]])]]));
    getDelta.mockReturnValue(new Map([['ApexClass', new Set(['Foo'])]]));
    parallelRetrieve.mockResolvedValue({ retrieved: 0, successfulMembers: [], errors: ['nope'] });

    const res = await request(app)
      .post('/api/pull')
      .set('X-SFDT-CSRF', csrf)
      .send({ mode: 'delta', targetOrg: 'dev' });

    const events = collectSse(res.text);
    expect(events.at(-1)).toMatchObject({ type: 'result', exitCode: 1 });
    expect(updateCache).not.toHaveBeenCalled();
  });

  it('emits a pull-failed result when inventory fetch throws', async () => {
    fetchOrgInventory.mockRejectedValue(new Error('org unreachable'));

    const res = await request(app)
      .post('/api/pull')
      .set('X-SFDT-CSRF', csrf)
      .send({ mode: 'delta', targetOrg: 'dev' });

    const events = collectSse(res.text);
    expect(events.some((e) => e.type === 'log' && /Pull failed: org unreachable/.test(e.line))).toBe(true);
    expect(events.at(-1)).toMatchObject({ type: 'result', exitCode: 1 });
  });
});

describe('POST /api/pull — validation guards', () => {
  it('emits an error result when no target org is configured', async () => {
    const noOrgApp = createGuiApp({ ...MOCK_CONFIG, defaultOrg: undefined }, VERSION, PORT);
    const tok = (await request(noOrgApp).get('/api/csrf-token')).body.token;
    const res = await request(noOrgApp)
      .post('/api/pull')
      .set('X-SFDT-CSRF', tok)
      .send({ mode: 'delta' });
    const events = collectSse(res.text);
    expect(events.some((e) => /No target org/i.test(e.line))).toBe(true);
    await noOrgApp.cleanup?.();
  });

  it('rejects a malformed org alias', async () => {
    const res = await request(app)
      .post('/api/pull')
      .set('X-SFDT-CSRF', csrf)
      .send({ mode: 'delta', targetOrg: '../evil' });
    const events = collectSse(res.text);
    expect(events.some((e) => /Invalid org alias/i.test(e.line))).toBe(true);
  });

  it('reports an unknown mode', async () => {
    const res = await request(app)
      .post('/api/pull')
      .set('X-SFDT-CSRF', csrf)
      .send({ mode: 'sideways', targetOrg: 'dev' });
    const events = collectSse(res.text);
    expect(events.some((e) => /Unknown pull mode: sideways/.test(e.line))).toBe(true);
  });
});

describe('POST /api/pull — spawning modes', () => {
  it('streams sf retrieve output and exit code for full mode', async () => {
    spawn.mockReturnValue(fakeSpawnChild({ stdout: ['Retrieving...', 'Done'], code: 0 }));

    const res = await request(app)
      .post('/api/pull')
      .set('X-SFDT-CSRF', csrf)
      .send({ mode: 'full', targetOrg: 'dev' });

    expect(spawn).toHaveBeenCalledOnce();
    const events = collectSse(res.text);
    expect(events.some((e) => e.type === 'log' && e.line === 'Retrieving...')).toBe(true);
    expect(events.at(-1)).toMatchObject({ type: 'result', exitCode: 0 });
  });

  it('handles preview mode and propagates a non-zero exit code', async () => {
    spawn.mockReturnValue(fakeSpawnChild({ stderr: ['error'], code: 1 }));

    const res = await request(app)
      .post('/api/pull')
      .set('X-SFDT-CSRF', csrf)
      .send({ mode: 'preview', targetOrg: 'dev' });

    const events = collectSse(res.text);
    expect(events.at(-1)).toMatchObject({ type: 'result', exitCode: 1 });
  });

  it('retrieves a configured pull group', async () => {
    spawn.mockReturnValue(fakeSpawnChild({ stdout: ['ok'], code: 0 }));

    const res = await request(app)
      .post('/api/pull')
      .set('X-SFDT-CSRF', csrf)
      .send({ mode: 'group', targetOrg: 'dev', groupKey: 'ui' });

    expect(spawn).toHaveBeenCalledOnce();
    expect(spawn.mock.calls[0][1].filter((arg) => arg.startsWith('Workflow'))).toEqual(['Workflow:Account']);
    const events = collectSse(res.text);
    expect(events.at(-1)).toMatchObject({ type: 'result', exitCode: 0 });
  });

  it('rejects an invalid groupKey and still closes the stream', async () => {
    const res = await request(app)
      .post('/api/pull')
      .set('X-SFDT-CSRF', csrf)
      .send({ mode: 'group', targetOrg: 'dev', groupKey: 'bad key' });
    expect(spawn).not.toHaveBeenCalled();
    const events = collectSse(res.text);
    expect(events.some((e) => /Invalid groupKey/.test(e.line))).toBe(true);
    expect(events.at(-1)).toMatchObject({ type: 'result', exitCode: 1 });
  });

  it('rejects a group with a malformed metadata entry and still closes the stream', async () => {
    const res = await request(app)
      .post('/api/pull')
      .set('X-SFDT-CSRF', csrf)
      .send({ mode: 'group', targetOrg: 'dev', groupKey: 'bad' });
    expect(spawn).not.toHaveBeenCalled();
    const events = collectSse(res.text);
    expect(events.some((e) => /Invalid metadata entry in pull group/.test(e.line))).toBe(true);
    expect(events.at(-1)).toMatchObject({ type: 'result', exitCode: 1 });
  });

  it('reports an unknown pull group', async () => {
    const res = await request(app)
      .post('/api/pull')
      .set('X-SFDT-CSRF', csrf)
      .send({ mode: 'group', targetOrg: 'dev', groupKey: 'nope' });
    const events = collectSse(res.text);
    expect(events.some((e) => /Unknown pull group: nope/.test(e.line))).toBe(true);
  });

  it('reports an empty pull group', async () => {
    const res = await request(app)
      .post('/api/pull')
      .set('X-SFDT-CSRF', csrf)
      .send({ mode: 'group', targetOrg: 'dev', groupKey: 'empty' });
    const events = collectSse(res.text);
    expect(events.some((e) => /no metadata entries/.test(e.line))).toBe(true);
  });
});

describe('GET /api/compare/stream', () => {
  const compared = (results) => compareContent.mockResolvedValue({ results: new Map(Object.entries(results)), errors: [] });

  it('U025: the content of the members both sides hold is compared by the one retrieve-and-diff engine', async () => {
    readCompare.mockResolvedValue({
      target: 'prod',
      source: 'dev',
      items: [
        { type: 'ApexClass', member: 'Foo', status: 'both' },
        { type: 'ApexClass', member: 'Bar', status: 'both' },
        { type: 'Profile', member: 'Admin', status: 'both' },
        { type: 'Flow', member: 'Baz', status: 'source-only' },
      ],
    });
    compared({
      'ApexClass:Foo': { status: 'same' },
      'ApexClass:Bar': { status: 'different' },
      'Profile:Admin': { status: 'not-compared', reason: 'only part of it' },
    });

    const res = await request(app).get(`/api/compare/stream?csrf=${csrf}`);
    expect(res.status).toBe(200);
    const events = collectSse(res.text);
    const diffs = events.filter((e) => e.type === 'diff');
    expect(diffs).toEqual([
      { type: 'diff', itemType: 'ApexClass', member: 'Foo', status: 'identical' },
      { type: 'diff', itemType: 'ApexClass', member: 'Bar', status: 'modified' },
      { type: 'diff', itemType: 'Profile', member: 'Admin', status: 'not-compared', reason: 'only part of it' },
    ]);
    expect(events.at(-1)).toEqual({ type: 'done' });
    const [, asked] = compareContent.mock.calls[0];
    expect(asked.left).toBe('dev');
    expect(asked.right).toBe('prod');
    expect([...asked.members].map(([type, names]) => [type, [...names]])).toEqual([['ApexClass', ['Foo', 'Bar']], ['Profile', ['Admin']]]);
  });

  it('U025: a member the engine gives no answer for is not compared, never modified or identical', async () => {
    readCompare.mockResolvedValue({ target: 'prod', source: 'local', items: [{ type: 'ApexClass', member: 'Foo', status: 'both' }] });
    compared({});
    const res = await request(app).get(`/api/compare/stream?csrf=${csrf}`);
    expect(collectSse(res.text).filter((e) => e.type === 'diff')).toEqual([
      { type: 'diff', itemType: 'ApexClass', member: 'Foo', status: 'not-compared', reason: 'the comparison gave no answer for it' },
    ]);
  });

  it('returns 404 when no comparison result exists', async () => {
    readCompare.mockResolvedValue(null);
    const res = await request(app).get(`/api/compare/stream?csrf=${csrf}`);
    expect(res.status).toBe(404);
  });

  it('emits an SSE error when the comparison throws', async () => {
    readCompare.mockResolvedValue({
      target: 'prod',
      source: 'local',
      items: [{ type: 'ApexClass', member: 'Foo', status: 'both' }],
    });
    compareContent.mockRejectedValue(new Error('retrieve failed'));

    const res = await request(app).get(`/api/compare/stream?csrf=${csrf}`);
    const events = collectSse(res.text);
    expect(events.some((e) => e.type === 'error' && /retrieve failed/.test(e.message))).toBe(true);
  });
});
