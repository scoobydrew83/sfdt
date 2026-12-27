import { describe, it, expect, vi, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';

vi.mock('execa', () => ({ execa: vi.fn() }));
vi.mock('../../src/lib/update-checker.js', async (importActual) => ({
  ...(await importActual()),
  fetchLatestVersion: vi.fn().mockResolvedValue('1.0.0'),
}));

import request from 'supertest';
import { execa } from 'execa';
import { createGuiApp } from '../../src/lib/gui-server/index.js';
import { PRIVILEGE_CONFIG_KEYS } from '../../src/lib/config-trust.js';

const SECRET = '00Dxx00000abcdEAA!secretvalue';
const SRC = 'force-app/main/default';
let root;
let app;
const inRoot = (...parts) => path.join(root, ...parts);
const write = (file, text) => {
  fs.mkdirSync(path.dirname(inRoot(file)), { recursive: true });
  fs.writeFileSync(inRoot(file), text);
};

function fakeChild(stdout) {
  const out = Readable.from(stdout.map((l) => `${l}\n`));
  const err = Readable.from([]);
  const child = Promise.all([out, err].map((s) => new Promise((done) => { s.on('end', done); }))).then(() => ({ exitCode: 0, stdout: '', stderr: '' }));
  return Object.assign(child, { stdout: out, stderr: err, killed: false, kill: vi.fn() });
}

beforeAll(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sfdt-gui-guards-')));
  write('.sfdt/config.json', JSON.stringify({ defaultOrg: 'dev' }));
  app = createGuiApp({
    _projectRoot: root,
    _configDir: inRoot('.sfdt'),
    projectName: 'Guards',
    defaultOrg: 'dev',
    sourceApiVersion: '66.0',
    defaultSourcePath: SRC,
    manifestDir: 'manifest/release',
    logDir: inRoot('logs'),
    features: {},
  }, '0.0.0', 7654);
});

afterAll(async () => {
  await app.cleanup?.();
  fs.rmSync(root, { recursive: true, force: true });
});

beforeEach(() => {
  execa.mockReset();
  execa.mockResolvedValue({ exitCode: 0, stdout: '', stderr: '' });
});

describe('requests the dashboard server refuses', () => {
  it('accepts a flow of several megabytes on a bridge route', async () => {
    const res = await request(app).post('/api/bridge/quality').send({ metadata: 'x'.repeat(3 * 1024 * 1024) });
    expect(res.status).not.toBe(413);
  });

  it('takes a CSRF token from the query string on the compare stream only', async () => {
    const { token } = (await request(app).get('/api/csrf-token')).body;
    const server = app.listen(0, '127.0.0.1');
    try {
      await new Promise((done) => { server.once('listening', done); });
      const status = async (route) => (await fetch(`http://127.0.0.1:${server.address().port}${route}?csrf=${token}`)).status;
      expect(await status('/api/project')).toBe(403);
      expect(await status('/api/compare/stream')).toBe(404);
    } finally {
      await new Promise((done) => { server.close(done); });
    }
  });

  it('refuses to write a config key that grants a privilege', async () => {
    expect(PRIVILEGE_CONFIG_KEYS.length).toBeGreaterThan(0);
    for (const key of PRIVILEGE_CONFIG_KEYS) {
      const res = await request(app).patch('/api/config').send({ key, value: 'true' });
      expect(res.status, key).toBe(403);
    }
  });

  it('refuses a session org that starts with a dash', async () => {
    const res = await request(app).post('/api/session/org').send({ org: '-x' });
    expect(res.status).toBe(400);
  });

  it('refuses a validation job id that is not a Salesforce id', async () => {
    const res = await request(app).post('/api/release/deploy').send({ validationJobId: '--target-org evil' });
    expect(res.status).toBe(400);
    expect(execa).not.toHaveBeenCalled();
  });
});

describe('package notes', () => {
  it('refuses a note that has only fields the note file does not know', async () => {
    const res = await request(app).post('/api/installed-packages/notes').send({ namespace: 'acme', extra: 'x' });
    expect(res.status).toBe(400);
    expect(fs.existsSync(inRoot('.sfdt/packages.json'))).toBe(false);
  });

  it('answers 400 for a note that is not valid', async () => {
    const res = await request(app).post('/api/installed-packages/notes').send({ namespace: 'acme', url: 'not a url' });
    expect(res.status).toBe(400);
  });
});

describe('output of a run is redacted before it reaches the browser', () => {
  it.each([
    ['a native command', '/api/audit/run', {}],
    ['a script command', '/api/command/run', { command: 'deploy' }],
    ['a release deploy', '/api/release/deploy', { skipPreflight: true }],
  ])('redacts a session id printed by %s', async (_name, route, body) => {
    execa.mockImplementation(() => fakeChild([`token ${SECRET}`, 'done']));
    const res = await request(app).post(route).send(body);
    expect(res.text).toContain('done');
    expect(res.text).not.toContain('secretvalue');
  });
});

describe('manifests', () => {
  it('answers 404, not 403, for a manifest that does not exist', async () => {
    fs.mkdirSync(inRoot('manifest/release'), { recursive: true });
    const res = await request(app).get('/api/manifests/content?path=manifest/release/none.xml');
    expect(res.status).toBe(404);
  });

  it('refuses a version that holds a path separator', async () => {
    const res = await request(app).post('/api/release-notes/save').send({ content: 'x', version: '1/2' });
    expect(res.status).toBe(400);
  });

  it('serves only XML files, even from the folders it may read', async () => {
    write('logs/run.json', '{"secret":1}');
    const res = await request(app).get('/api/manifests/content?path=logs/run.json');
    expect(res.status).toBe(403);
  });

  it('lists package folders, but not the working folders of a deployment', async () => {
    for (const dir of ['core', 'deploy', 'deployed']) write(`manifest/release/${dir}/${dir}.xml`, '<Package/>');
    const other = createGuiApp({ _projectRoot: root, manifestDir: 'manifest/release', manifestLayout: 'subpath', logDir: inRoot('logs') }, '0.0.0', 7654);
    const names = (await request(other).get('/api/manifests')).body.manifests.map((m) => path.basename(m.relPath));
    await other.cleanup?.();
    expect(names).toContain('core.xml');
    expect(names).not.toContain('deploy.xml');
    expect(names).not.toContain('deployed.xml');
  });

  it('writes neither file of a destructive pair when one of them exists', async () => {
    write('manifest/release/rl-pair-destructiveChanges.xml', 'kept');
    const res = await request(app).post('/api/manifest/save')
      .send({ name: 'pair', mode: 'destructive', items: [{ type: 'ApexClass', member: 'Old' }] });
    expect(res.status).toBe(409);
    expect(fs.readFileSync(inRoot('manifest/release/rl-pair-destructiveChanges.xml'), 'utf8')).toBe('kept');
    expect(fs.existsSync(inRoot('manifest/release/rl-pair-package.xml'))).toBe(false);
  });

  it('offers no cached members once the source folder is gone', async () => {
    write(`${SRC}/classes/A.cls`, 'public class A {}');
    write(`${SRC}/classes/A.cls-meta.xml`, '<ApexClass xmlns="http://soap.sforce.com/2006/04/metadata"/>');
    const members = async () => (await request(app).get('/api/manifest/discover?type=ApexClass')).body.members;
    expect(await members()).toEqual(['A']);
    fs.rmSync(inRoot('force-app'), { recursive: true });
    expect(await members()).toEqual([]);
  });

  it('does not query dependencies for a manifest too large for one SOQL query', async () => {
    const members = Array.from({ length: 1000 }, (_, i) => `<members>AClassWithALongName${i}</members>`).join('');
    write('manifest/release/big.xml', `<Package><types>${members}<name>ApexClass</name></types></Package>`);
    const res = await request(app).get('/api/dependencies/preflight?manifest=manifest/release/big.xml&org=dev');
    expect(res.body.warnings[0].name).toBe('MANIFEST_TOO_LARGE');
    expect(execa).not.toHaveBeenCalled();
  });
});

describe('answers that name the real problem', () => {
  it('says that a log to explain does not exist', async () => {
    const res = await request(app).post('/api/explain').send({ logPath: 'logs/none.log' });
    expect(res.text).toContain('Log file not found: logs/none.log');
  });

  it('shows the message of a command that exits non-zero', async () => {
    execa.mockImplementation(async (_bin, _args, opts) => {
      if (opts.reject !== false) throw new Error('Command failed with exit code 1');
      return { exitCode: 1, stdout: '{"status":1,"message":"no data folder"}' };
    });
    const res = await request(app).get('/api/data');
    expect(res.body.error).toBe('no data folder');
  });
});

describe('files a repository commits as symlinks', () => {
  let outside;

  beforeEach(() => {
    outside = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sfdt-gui-outside-')));
  });
  afterEach(() => {
    for (const dir of ['release-notes', 'manifest', 'changelogs']) fs.rmSync(inRoot(dir), { recursive: true, force: true });
    fs.rmSync(outside, { recursive: true, force: true });
  });

  const manifest = { items: [{ type: 'ApexClass', member: 'A' }] };
  const routes = [
    ['release-notes/rl-1.0.0-RELEASE-NOTES.md', '/api/release-notes/save', { content: 'x', version: '1.0.0' }],
    ['manifest/release/rl-1.0.0-package.xml', '/api/manifest/save', { ...manifest, name: '1.0.0', mode: 'additive' }],
    ['manifest/release/rl-1.0.0-destructiveChanges.xml', '/api/manifest/save', { ...manifest, name: '1.0.0', mode: 'destructive' }],
    ['manifest/release/rl-1.0.0-package.xml', '/api/compare/manifest', { items: [{ type: 'ApexClass', member: 'A' }], save: true, version: '1.0.0' }],
  ];

  it.each(routes)('a dangling %s is refused by %s and creates nothing', async (file, route, body) => {
    fs.mkdirSync(path.dirname(inRoot(file)), { recursive: true });
    fs.symlinkSync(path.join(outside, 'new-file'), inRoot(file));
    const res = await request(app).post(route).send(body);
    expect(res.body.error).toMatch(/symlinks are not allowed/);
    expect(fs.readdirSync(outside)).toEqual([]);
  });

  it.each([
    ...routes,
    ['changelogs/core/x.md', '/api/changelog/save', { content: 'x', package: 'core' }],
  ])('a linked folder above %s is refused by %s and gets nothing', async (file, route, body) => {
    fs.symlinkSync(outside, inRoot(file.split('/')[0]));
    const res = await request(app).post(route).send(body);
    expect(res.body.error).toMatch(/resolves outside the project/);
    expect(fs.readdirSync(outside)).toEqual([]);
  });
});
