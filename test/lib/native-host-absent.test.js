/**
 * V22: the CLI must load and work when host/ is not in the package. host/ goes
 * away after the notice period, so nothing under src/ may need it, and users
 * must still be able to see and remove a native host they installed.
 *
 * Runs the real bin/sfdt.js from a copy of the package without host/.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import path from 'path';
import os from 'os';
import fs from 'fs-extra';
import { fileURLToPath } from 'url';
import { execa } from 'execa';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const ID = 'abcdefghijklmnopabcdefghijklmnop';

let tmp;
let home;
let manifest;

async function sfdt(...args) {
  const result = await execa('node', [path.join(tmp, 'pkg', 'bin', 'sfdt.js'), ...args], {
    cwd: home,
    reject: false,
    timeout: 60_000,
    env: { HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: path.join(home, '.config'), APPDATA: home, NO_COLOR: '1' },
  });
  return { code: result.exitCode, out: result.stdout, err: result.stderr };
}

beforeAll(async () => {
  tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'sfdt-no-host-')));
  home = path.join(tmp, 'home');
  const pkg = path.join(tmp, 'pkg');
  // doctor reads the project's .sfdt/ folder.
  await fs.outputJson(path.join(home, '.sfdt', 'config.json'), {});
  await fs.outputJson(path.join(home, 'sfdx-project.json'), { packageDirectories: [{ path: 'force-app', default: true }] });
  for (const item of ['bin', 'src', 'scripts', 'package.json', 'generated/commands.json']) {
    await fs.copy(path.join(ROOT, item), path.join(pkg, item));
  }
  await fs.symlink(path.join(ROOT, 'node_modules'), path.join(pkg, 'node_modules'), 'junction');
  const { manifestDirsForBrowser } = await import('../../src/lib/native-host.js');
  if (process.platform !== 'win32') {
    const dir = manifestDirsForBrowser(process.platform === 'darwin' ? 'darwin' : 'linux', 'chrome');
    manifest = path.join(home, dir.replace(/^~\//, ''), 'com.sfdt.host.json');
  }
}, 60_000);

afterAll(async () => {
  if (tmp) await fs.remove(tmp);
});

describe('sfdt without host/', () => {
  it('V22: every command loads', async () => {
    const { code, out, err } = await sfdt('--help');
    expect(err).not.toMatch(/ERR_MODULE_NOT_FOUND|Cannot find/);
    expect(code).toBe(0);
    expect(out).toMatch(/extension/);
    expect(out).toMatch(/doctor/);
  }, 60_000);

  it.skipIf(process.platform === 'win32')('V22: status, doctor and uninstall-host find and remove an installed host', async () => {
    await fs.outputJson(manifest, { name: 'com.sfdt.host', path: '/gone/host/src/index.js', allowed_origins: [] });

    const status = JSON.parse((await sfdt('extension', 'status', '--json')).out);
    expect(status.result.browsers.find((b) => b.browser === 'chrome').installed).toBe(true);

    const doctor = JSON.parse((await sfdt('doctor', '--extension', '--port', '59999', '--json')).out);
    expect(doctor.result.results.find((r) => r.name === 'native messaging host')).toMatchObject({ status: 'warn' });

    const removed = await sfdt('extension', 'uninstall-host', '--json');
    expect(removed.err).not.toMatch(/deprecated/);
    expect(JSON.parse(removed.out).result.results.find((r) => r.browser === 'chrome').removed).toBe(true);
    expect(await fs.pathExists(manifest)).toBe(false);
  }, 60_000);

  it('V22: install-host fails with a clear error instead of a module error', async () => {
    const { code, out } = await sfdt('extension', 'install-host', '--extension-id', ID, '--json');
    expect(code).not.toBe(0);
    const parsed = JSON.parse(out);
    expect(parsed.message).toMatch(/no longer includes the native messaging host/);
    expect(parsed.message).toMatch(/`sfdt ui`/);
  }, 60_000);

  it('V22: nothing under src/ or bin/ imports host/ statically', async () => {
    const offenders = [];
    for (const dir of ['src', 'bin']) {
      for (const file of await fs.readdir(path.join(ROOT, dir), { recursive: true })) {
        if (!/\.m?js$/.test(file)) continue;
        const text = await fs.readFile(path.join(ROOT, dir, file), 'utf8');
        if (/^\s*(?:import|export)\b[^;]*\bfrom\s+['"][^'"]*\/host\//m.test(text)) offenders.push(`${dir}/${file}`);
      }
    }
    expect(offenders).toEqual([]);
  });
});
