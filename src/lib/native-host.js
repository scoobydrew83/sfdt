/**
 * The leftovers of the Chrome native messaging host that older versions of sfdt
 * could install: where its manifests are, what is still there, and how to
 * remove it. The host itself is gone; the extension connects through `sfdt ui`.
 *
 * Browsers look for the manifests at per-user paths:
 *
 *   macOS    ~/Library/Application Support/Google/Chrome/NativeMessagingHosts/com.sfdt.host.json
 *   Linux    ~/.config/google-chrome/NativeMessagingHosts/com.sfdt.host.json
 *   Windows  HKCU\Software\Google\Chrome\NativeMessagingHosts\com.sfdt.host
 *              (registry value points at a JSON file anywhere on disk)
 */

import os from 'os';
import path from 'path';
import fs from 'fs-extra';
import { execa } from './exec.js';

const HOST_NAME = 'com.sfdt.host';

/** What to tell somebody who still has one. */
export const LEFTOVER_HOST_ADVICE =
  'sfdt no longer includes the native messaging host; the extension connects through `sfdt ui`. ' +
  'Remove what is left of it with `sfdt extension uninstall-host`.';

const BROWSER_DIRS = {
  darwin: {
    chrome: '~/Library/Application Support/Google/Chrome/NativeMessagingHosts',
    edge: '~/Library/Application Support/Microsoft Edge/NativeMessagingHosts',
    brave: '~/Library/Application Support/BraveSoftware/Brave-Browser/NativeMessagingHosts',
    chromium: '~/Library/Application Support/Chromium/NativeMessagingHosts',
    vivaldi: '~/Library/Application Support/Vivaldi/NativeMessagingHosts',
  },
  linux: {
    chrome: '~/.config/google-chrome/NativeMessagingHosts',
    edge: '~/.config/microsoft-edge/NativeMessagingHosts',
    brave: '~/.config/BraveSoftware/Brave-Browser/NativeMessagingHosts',
    chromium: '~/.config/chromium/NativeMessagingHosts',
    vivaldi: '~/.config/vivaldi/NativeMessagingHosts',
  },
  win32: {
    chrome: { manifestDir: '%APPDATA%\\sfdt\\NativeMessagingHosts', registryKey: 'HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts' },
    edge: { manifestDir: '%APPDATA%\\sfdt\\NativeMessagingHosts', registryKey: 'HKCU\\Software\\Microsoft\\Edge\\NativeMessagingHosts' },
    brave: { manifestDir: '%APPDATA%\\sfdt\\NativeMessagingHosts', registryKey: 'HKCU\\Software\\BraveSoftware\\Brave-Browser\\NativeMessagingHosts' },
    chromium: { manifestDir: '%APPDATA%\\sfdt\\NativeMessagingHosts', registryKey: 'HKCU\\Software\\Chromium\\NativeMessagingHosts' },
    vivaldi: { manifestDir: '%APPDATA%\\sfdt\\NativeMessagingHosts', registryKey: 'HKCU\\Software\\Vivaldi\\NativeMessagingHosts' },
  },
};

const SUPPORTED_BROWSERS = ['chrome', 'edge', 'brave', 'chromium', 'vivaldi'];

function expandHome(p) {
  if (p.startsWith('~/')) return path.join(os.homedir(), p.slice(2));
  if (p.includes('%APPDATA%')) return p.replace('%APPDATA%', process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'));
  return p;
}

function platformKey() {
  if (process.platform === 'darwin') return 'darwin';
  if (process.platform === 'win32') return 'win32';
  return 'linux';
}

/**
 * Get the manifest directory (or {manifestDir, registryKey} on Windows) for
 * a given platform + browser pair. Returns undefined if the browser is not
 * supported on the platform.
 */
export function manifestDirsForBrowser(platform, browser) {
  const map = BROWSER_DIRS[platform];
  if (!map) return undefined;
  return map[browser];
}

/**
 * Uninstall the manifest for one or all supported browsers on the current
 * platform. Returns a list of removed entries.
 */
export async function uninstallNativeHost(opts = {}) {
  const platform = opts.platform ?? platformKey();
  const browser = opts.browser ?? 'all';
  const browsers = browser === 'all' ? SUPPORTED_BROWSERS : [browser];

  const results = [];
  for (const b of browsers) {
    const dirs = manifestDirsForBrowser(platform, b);
    if (!dirs) {
      results.push({ browser: b, removed: false, reason: 'not supported' });
      continue;
    }

    if (platform === 'win32') {
      const manifestDir = expandHome(dirs.manifestDir);
      const manifestPath = path.join(manifestDir, `${HOST_NAME}.json`);
      const existed = await fs.pathExists(manifestPath);
      if (existed) await fs.remove(manifestPath);
      const keyPath = `${dirs.registryKey}\\${HOST_NAME}`;
      const reg = await execa('reg', ['delete', keyPath, '/f'], { reject: false });
      results.push({ browser: b, removed: existed || reg.exitCode === 0, manifestPath, registryKey: keyPath });
      continue;
    }

    const manifestDir = expandHome(dirs);
    const manifestPath = path.join(manifestDir, `${HOST_NAME}.json`);
    const existed = await fs.pathExists(manifestPath);
    if (existed) await fs.remove(manifestPath);
    results.push({ browser: b, removed: existed, manifestPath });
  }
  return { ok: true, platform, results };
}

/** What is still installed, for `sfdt extension status` and `sfdt doctor`. */
export async function nativeHostStatus(opts = {}) {
  const platform = opts.platform ?? platformKey();
  const out = { platform, browsers: [] };
  for (const b of SUPPORTED_BROWSERS) {
    const dirs = manifestDirsForBrowser(platform, b);
    if (!dirs) {
      out.browsers.push({ browser: b, installed: false, supported: false });
      continue;
    }
    const manifestPath =
      platform === 'win32'
        ? path.join(expandHome(dirs.manifestDir), `${HOST_NAME}.json`)
        : path.join(expandHome(dirs), `${HOST_NAME}.json`);
    const exists = await fs.pathExists(manifestPath);
    let manifest;
    if (exists) {
      try {
        manifest = await fs.readJson(manifestPath);
      } catch {
        manifest = null;
      }
    }
    out.browsers.push({
      browser: b,
      installed: exists,
      supported: true,
      manifestPath,
      hostPath: manifest?.path,
      allowedOrigins: manifest?.allowed_origins,
    });
  }
  return out;
}
