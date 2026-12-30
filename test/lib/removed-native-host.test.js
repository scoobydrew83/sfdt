import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { execFileSync } from 'child_process';
import fs from 'fs-extra';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import { execa } from 'execa';
import { manifestDirsForBrowser } from '../../src/lib/native-host.js';

const THIS_FILE = fileURLToPath(import.meta.url);
const ROOT = path.resolve(path.dirname(THIS_FILE), '..', '..');
const HISTORY = [
  'CHANGELOG.md', 'extension/CHANGELOG.md', 'vscode/CHANGELOG.md',
  'docs/adr/', 'docs/analysis/', 'docs/design/', '.harness/', 'FEATURES.json',
];
const EXTENSION_ID = 'abcdefghijklmnopabcdefghijklmnop';

const read = (file) => fs.readFileSync(path.join(ROOT, file), 'utf8');
const tracked = execFileSync('git', ['ls-files', '-z'], { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
  .split('\0')
  .filter((file) => file && fs.statSync(path.join(ROOT, file), { throwIfNoEntry: false })?.isFile());
const searched = tracked.filter((file) => path.join(ROOT, file) !== THIS_FILE && !HISTORY.some((start) => file.startsWith(start)));
const filesThatName = (pattern) => searched.filter((file) => pattern.test(read(file)));
const outsideTests = (files) => files.filter((file) => !file.split('/').includes('test'));

let home;

async function sfdt(...args) {
  const result = await execa('node', [path.join(ROOT, 'bin', 'sfdt.js'), ...args], {
    cwd: home,
    reject: false,
    timeout: 60_000,
    env: { HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: path.join(home, '.config'), APPDATA: home, NO_COLOR: '1' },
  });
  return { code: result.exitCode, out: result.stdout, err: result.stderr };
}

beforeAll(async () => {
  home = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'sfdt-no-host-')));
  await fs.outputJson(path.join(home, '.sfdt', 'config.json'), {});
  await fs.outputJson(path.join(home, 'sfdx-project.json'), { packageDirectories: [{ path: 'force-app', default: true }] });
});

afterAll(async () => {
  if (home) await fs.remove(home);
});

describe('the native messaging host is gone', () => {
  it('V22: the workspace is gone from the repository, the package and the lock file', () => {
    expect(tracked.filter((file) => file.startsWith('host/'))).toEqual([]);
    const pkg = JSON.parse(read('package.json'));
    expect(pkg.workspaces).not.toContain('host');
    expect(pkg.files.filter((file) => file.startsWith('host'))).toEqual([]);
    expect(pkg.scripts).not.toHaveProperty('test:host');
    const lock = JSON.parse(read('package-lock.json'));
    expect(Object.keys(lock.packages).filter((name) => name === 'host' || name === 'node_modules/@sfdt/host')).toEqual([]);
  });

  it('V22: nothing names the workspace', () => {
    expect(filesThatName(/@sfdt\/host|test:host|sfdt-host\b|(?<![\w/.-])\/?host\/(src|installers|manifests|package\.json|vitest)/)).toEqual([]);
  });

  it('V18: nothing installs, opens or describes the host as something to use', () => {
    expect(outsideTests(filesThatName(/(?<!un)install-host|(?<!un)installNativeHost|connectNative|nativeHostKinds|"nativeHost"/i))).toEqual([]);
    expect(outsideTests(filesThatName(/deprecated native[- ]messaging host|native[- ]messaging host[^.]{0,40}(is deprecated|will be removed)/i))).toEqual([]);
  });

  it('V18: the bridge catalog keeps its protocol version and its kinds, without the flag', () => {
    const catalog = JSON.parse(read('generated/bridge-contract.json'));
    expect(catalog.protocolVersion).toBe('1.5');
    expect(catalog.kinds).toHaveLength(14);
    for (const kind of catalog.kinds) expect(Object.keys(kind)).toEqual(['kind', 'mutating']);
  });
});

describe('what an sfdt without the host does', () => {
  it('V18: install-host is an unknown command: exit code 1, an error and nothing installed', async () => {
    for (const json of [[], ['--json']]) {
      const { code, out, err } = await sfdt('extension', 'install-host', '--extension-id', EXTENSION_ID, ...json);
      expect(code).toBe(1);
      expect(out).toBe('');
      expect(err).toMatch(/unknown command 'install-host'/);
    }
    const { result } = JSON.parse((await sfdt('extension', 'status', '--json')).out);
    expect(result.browsers.some((b) => b.installed)).toBe(false);
  }, 60_000);

  it.skipIf(process.platform === 'win32')('V22: status, doctor and uninstall-host find and remove a host installed earlier', async () => {
    const dir = manifestDirsForBrowser(process.platform === 'darwin' ? 'darwin' : 'linux', 'chrome');
    const manifest = path.join(home, dir.slice('~/'.length), 'com.sfdt.host.json');
    await fs.outputJson(manifest, { name: 'com.sfdt.host', path: '/gone/index.js', allowed_origins: [] });

    const status = await sfdt('extension', 'status');
    expect(status.out).toContain(manifest);
    expect(status.out).toMatch(/no longer includes the native messaging host/);
    expect(status.out).toMatch(/`sfdt extension uninstall-host`/);

    const doctor = JSON.parse((await sfdt('doctor', '--extension', '--port', '59999', '--json')).out);
    const finding = doctor.result.results.find((r) => r.name === 'native messaging host');
    expect(finding.status).toBe('warn');
    expect(finding.detail).toMatch(/`sfdt extension uninstall-host`/);

    const removed = await sfdt('extension', 'uninstall-host', '--json');
    expect(JSON.parse(removed.out).result.results.find((r) => r.browser === 'chrome').removed).toBe(true);
    expect(await fs.pathExists(manifest)).toBe(false);
    expect((await sfdt('extension', 'status')).out).not.toMatch(/uninstall-host/);
  }, 60_000);

  it('V18: help offers status and uninstall-host, and does not promise a later removal', async () => {
    const { code, out } = await sfdt('extension', '--help');
    expect(code).toBe(0);
    expect(out).toMatch(/^ {2}status\b/m);
    expect(out).toMatch(/^ {2}uninstall-host\b/m);
    expect(out).not.toMatch(/^ {2}install-host\b/m);
    expect(out).not.toMatch(/deprecated|future release/);
  }, 60_000);

  it('V18: the postinstall banner does not mention it', async () => {
    const { stdout } = await execa('node', [path.join(ROOT, 'scripts', 'postinstall.js')]);
    expect(stdout).toContain('installed successfully');
    expect(stdout).not.toMatch(/install-host|native/i);
  });
});
