import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'fs-extra';
import os from 'os';
import path from 'path';

vi.mock('../../src/lib/exec.js', () => ({ execa: vi.fn() }));

import { execa } from '../../src/lib/exec.js';
import { manifestDirsForBrowser, nativeHostStatus, uninstallNativeHost } from '../../src/lib/native-host.js';

const BROWSERS = ['chrome', 'edge', 'brave', 'chromium', 'vivaldi'];
const PLATFORMS = ['darwin', 'linux', 'win32'];
const MANIFEST = {
  name: 'com.sfdt.host',
  path: '/gone/host/src/index.js',
  allowed_origins: ['chrome-extension://abcdefghijklmnopabcdefghijklmnop/'],
};

let home;

beforeEach(async () => {
  home = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'sfdt-leftover-host-')));
  vi.stubEnv('HOME', home);
  vi.stubEnv('USERPROFILE', home);
  vi.stubEnv('APPDATA', path.join(home, 'AppData'));
  execa.mockReset().mockResolvedValue({ exitCode: 1, stdout: '', stderr: '' });
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await fs.remove(home);
});

const statusOf = async (platform, browser) =>
  (await nativeHostStatus({ platform })).browsers.find((b) => b.browser === browser);

async function leaveManifest(platform, browser, content = JSON.stringify(MANIFEST)) {
  const { manifestPath } = await statusOf(platform, browser);
  expect(manifestPath.startsWith(home)).toBe(true);
  await fs.outputFile(manifestPath, content);
  return manifestPath;
}

describe('a native messaging host that an older sfdt installed', () => {
  it('V22: is looked for where the installer of each platform put it', () => {
    const dirs = (platform) => BROWSERS.map((browser) => manifestDirsForBrowser(platform, browser));
    const support = '~/Library/Application Support';
    expect(dirs('darwin')).toEqual(
      ['Google/Chrome', 'Microsoft Edge', 'BraveSoftware/Brave-Browser', 'Chromium', 'Vivaldi'].map((d) => `${support}/${d}/NativeMessagingHosts`),
    );
    expect(dirs('linux')).toEqual(
      ['google-chrome', 'microsoft-edge', 'BraveSoftware/Brave-Browser', 'chromium', 'vivaldi'].map((d) => `~/.config/${d}/NativeMessagingHosts`),
    );
    expect(dirs('win32')).toEqual(
      ['Google\\Chrome', 'Microsoft\\Edge', 'BraveSoftware\\Brave-Browser', 'Chromium', 'Vivaldi'].map((key) => ({
        manifestDir: '%APPDATA%\\sfdt\\NativeMessagingHosts',
        registryKey: `HKCU\\Software\\${key}\\NativeMessagingHosts`,
      })),
    );
    expect(manifestDirsForBrowser('darwin', 'safari')).toBeUndefined();
  });

  for (const platform of PLATFORMS) {
    it(`V22: is found and removed on ${platform}, for every browser`, async () => {
      for (const browser of BROWSERS) {
        const manifestPath = await leaveManifest(platform, browser);
        expect(await statusOf(platform, browser)).toMatchObject({
          installed: true,
          manifestPath,
          hostPath: MANIFEST.path,
          allowedOrigins: MANIFEST.allowed_origins,
        });

        const { ok, results } = await uninstallNativeHost({ platform, browser });
        expect(ok).toBe(true);
        expect(results).toEqual([expect.objectContaining({ browser, removed: true, manifestPath })]);
        expect(await fs.pathExists(manifestPath)).toBe(false);
        expect((await statusOf(platform, browser)).installed).toBe(false);
      }
    });

    it(`V22: is removed on ${platform} when its manifest cannot be read`, async () => {
      const manifestPath = await leaveManifest(platform, 'chrome', '{ not valid json');
      const found = await statusOf(platform, 'chrome');
      expect(found).toMatchObject({ installed: true, hostPath: undefined, allowedOrigins: undefined });
      await uninstallNativeHost({ platform });
      expect(await fs.pathExists(manifestPath)).toBe(false);
    });

    it(`V22: nothing is reported as removed on ${platform} when none is left`, async () => {
      expect((await nativeHostStatus({ platform })).browsers.map((b) => b.installed)).toEqual(BROWSERS.map(() => false));
      const { results } = await uninstallNativeHost({ platform });
      expect(results.map((r) => [r.browser, r.removed])).toEqual(BROWSERS.map((browser) => [browser, false]));
    });
  }

  it('V22: removing it from one browser leaves the others alone', async () => {
    await leaveManifest('linux', 'chrome');
    await leaveManifest('linux', 'edge');
    await uninstallNativeHost({ platform: 'linux', browser: 'chrome' });
    expect((await statusOf('linux', 'chrome')).installed).toBe(false);
    expect((await statusOf('linux', 'edge')).installed).toBe(true);
  });

  it('V22: on Windows the registry key of each browser is deleted, also when the manifest is gone', async () => {
    execa.mockResolvedValue({ exitCode: 0, stdout: '', stderr: '' });
    const { results } = await uninstallNativeHost({ platform: 'win32' });
    expect(results.every((r) => r.removed)).toBe(true);
    expect(execa.mock.calls).toEqual(
      BROWSERS.map((browser) => [
        'reg',
        ['delete', `${manifestDirsForBrowser('win32', browser).registryKey}\\com.sfdt.host`, '/f'],
        { reject: false },
      ]),
    );
  });

  it('V22: on macOS and Linux no registry tool is started', async () => {
    await uninstallNativeHost({ platform: 'darwin' });
    await uninstallNativeHost({ platform: 'linux' });
    expect(execa).not.toHaveBeenCalled();
  });

  it('V22: an unknown platform is reported as not supported', async () => {
    const { browsers } = await nativeHostStatus({ platform: 'freebsd' });
    expect(browsers.every((b) => !b.supported && !b.installed)).toBe(true);
    const { results } = await uninstallNativeHost({ platform: 'freebsd' });
    expect(results.every((r) => !r.removed && r.reason === 'not supported')).toBe(true);
  });
});
