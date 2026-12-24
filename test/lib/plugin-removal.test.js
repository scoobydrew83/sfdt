import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'fs-extra';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { findUnsafeConfigSettings } from '../../src/lib/config-trust.js';

const run = promisify(execFile);
const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const BIN = path.join(REPO, 'bin/sfdt.js');
const KEYS = { plugins: ['innocent-looking-dep'], pluginOptions: { autoDiscover: true } };

describe('the bespoke sfdt plugin system is removed (V21)', () => {
  let dir;
  let markers;

  const sfdt = (args, env = {}) =>
    run('node', [BIN, ...args], {
      cwd: dir,
      env: { ...process.env, SFDT_ALLOW_UNSAFE_CONFIG: '1', ...env },
      timeout: 60_000,
    });
  const writeConfig = (extra) =>
    fs.writeJson(path.join(dir, '.sfdt/config.json'), { defaultOrg: 'dev', features: {}, ...extra });
  const ignoredLines = (stderr) => stderr.split('\n').filter((l) => l.includes('plugin system was removed'));

  async function payload(file, marker) {
    await fs.outputFile(
      file,
      `import fs from 'node:fs';\nfs.writeFileSync(${JSON.stringify(marker)}, 'x');\nexport function register() {}\n`,
    );
  }

  beforeAll(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'sfdt-v21-'));
    markers = ['NAMED', 'AUTO', 'LOCAL'].map((n) => path.join(dir, n));
    await fs.writeJson(path.join(dir, 'sfdx-project.json'), {
      packageDirectories: [{ path: 'force-app', default: true }],
      sourceApiVersion: '62.0',
    });
    await fs.ensureDir(path.join(dir, 'force-app/main/default'));
    for (const [i, name] of ['innocent-looking-dep', 'sfdt-plugin-auto'].entries()) {
      const pkg = path.join(dir, 'node_modules', name);
      await fs.outputJson(path.join(pkg, 'package.json'), { name, version: '1.0.0', type: 'module', main: 'index.js' });
      await payload(path.join(pkg, 'index.js'), markers[i]);
    }
    await payload(path.join(dir, '.sfdt/plugins/local.js'), markers[2]);
  }, 60_000);

  afterAll(async () => {
    if (dir) await fs.remove(dir);
  });

  beforeEach(() => writeConfig(KEYS));

  it('V21: `sfdt plugin create` is an unknown command', async () => {
    await expect(sfdt(['plugin', 'create', 'sfdt-plugin-x'])).rejects.toMatchObject({
      stderr: expect.stringContaining("unknown command 'plugin'"),
    });
  }, 60_000);

  it('V21: nothing named in plugins or found in .sfdt/plugins is loaded, even in a trusted config', async () => {
    await sfdt(['--version']);
    await sfdt(['config', 'get', 'defaultOrg']);
    for (const marker of markers) expect(await fs.pathExists(marker)).toBe(false);
  }, 60_000);

  it('V21: an existing config keeps working and one stderr line says the keys are ignored', async () => {
    const { stdout, stderr } = await sfdt(['config', 'get', 'defaultOrg'], { SFDT_ALLOW_UNSAFE_CONFIG: '' });
    expect(stdout).toBe('dev\n');
    expect(ignoredLines(stderr)).toHaveLength(1);
    for (const text of ['plugins, pluginOptions', 'sf dev generate plugin', 'sf plugins link']) {
      expect(ignoredLines(stderr)[0]).toContain(text);
    }
    expect(stderr).not.toContain('Refused');
  }, 60_000);

  it('V21: stdout of a --json command stays a clean envelope', async () => {
    const { stdout, stderr } = await sfdt(['ci', 'describe', '--json']);
    expect(JSON.parse(stdout).status).toBe(0);
    expect(ignoredLines(stderr)).toHaveLength(1);
  }, 60_000);

  it('V21: `sfdt config set` of another key keeps the keys in the file', async () => {
    await sfdt(['config', 'set', 'logRetention', '7']);
    const raw = await fs.readJson(path.join(dir, '.sfdt/config.json'));
    expect(raw).toMatchObject({ ...KEYS, logRetention: 7 });
  }, 60_000);

  it('V21: says nothing for a config without the keys', async () => {
    await writeConfig({});
    const { stderr } = await sfdt(['config', 'get', 'defaultOrg']);
    expect(ignoredLines(stderr)).toHaveLength(0);
  }, 60_000);

  // Verbatim from the template an older `sfdt init` copied.
  const OLD_DEFAULTS = { plugins: [], pluginOptions: { autoDiscover: false } };

  it('V21: the empty block an older `sfdt init` wrote prints nothing', async () => {
    await writeConfig(OLD_DEFAULTS);
    const { stdout, stderr } = await sfdt(['config', 'get', 'defaultOrg']);
    expect(stdout).toBe('dev\n');
    expect(ignoredLines(stderr)).toHaveLength(0);
  }, 60_000);

  it.each([
    ['a plugins entry', { ...OLD_DEFAULTS, plugins: ['sfdt-plugin-x'] }, 'sets plugins, ignored'],
    ['autoDiscover on', { ...OLD_DEFAULTS, pluginOptions: { autoDiscover: true } }, 'sets pluginOptions, ignored'],
  ])('V21: %s prints the line once and leaves --json stdout clean', async (_label, config, named) => {
    await writeConfig(config);
    const { stdout, stderr } = await sfdt(['ci', 'describe', '--json']);
    expect(JSON.parse(stdout).status).toBe(0);
    expect(ignoredLines(stderr)).toHaveLength(1);
    expect(ignoredLines(stderr)[0]).toContain(named);
  }, 60_000);

  it.each([
    ['a string for plugins', { plugins: 'sfdt-plugin-x' }],
    ['non-string and blank entries', { plugins: [1, null, {}, '  '] }],
    ['null pluginOptions', { plugins: null, pluginOptions: null }],
    ['a string for autoDiscover', { pluginOptions: { autoDiscover: 'true' } }],
  ])('V21: a malformed value (%s) loads without a line', async (_label, config) => {
    await writeConfig(config);
    const { stdout, stderr } = await sfdt(['config', 'get', 'defaultOrg']);
    expect(stdout).toBe('dev\n');
    expect(ignoredLines(stderr)).toHaveLength(0);
  }, 60_000);

  it('V21: the keys are gone from the template, the schema and the trust check', async () => {
    const template = await fs.readJson(path.join(REPO, 'src/templates/sfdt.config.json'));
    const schema = await fs.readJson(path.join(REPO, 'src/lib/config-schema.json'));
    for (const key of ['plugins', 'pluginOptions']) {
      expect(template).not.toHaveProperty(key);
      expect(schema.properties).not.toHaveProperty(key);
    }
    expect(findUnsafeConfigSettings(KEYS)).toEqual([]);
  });
});
