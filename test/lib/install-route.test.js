import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { detectInstallRoute } from '../../src/lib/install-route.js';

let dir;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sfdt-route-'));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

function mkPkg(rel, pkg) {
  const p = path.join(dir, rel);
  fs.mkdirSync(p, { recursive: true });
  if (pkg) fs.writeFileSync(path.join(p, 'package.json'), JSON.stringify(pkg));
  return p;
}

const noContainer = () => false;

describe('detectInstallRoute', () => {
  it('U188: recognises the sf CLI data directory that installed @sfdt/plugin', () => {
    // The shape `sf plugins install` writes (plugin-plugins plugins.js: a
    // private package.json with oclif.schema and oclif.plugins).
    mkPkg('sf', {
      private: true,
      oclif: { schema: 1, plugins: [{ name: '@sfdt/plugin', tag: 'latest', type: 'user' }] },
      dependencies: { '@sfdt/plugin': '^0.28.4' },
    });
    const cliRoot = mkPkg('sf/node_modules/@sfdt/cli', { name: '@sfdt/cli' });
    expect(detectInstallRoute({ packageRoot: cliRoot, inContainer: noContainer })).toBe('sf-plugin');
  });

  it('U188: recognises @sfdt/cli nested under the installed plugin', () => {
    const cliRoot = mkPkg('sf/node_modules/@sfdt/plugin/node_modules/@sfdt/cli', { name: '@sfdt/cli' });
    expect(detectInstallRoute({ packageRoot: cliRoot, inContainer: noContainer })).toBe('sf-plugin');
  });

  it('U188: a container is the Docker image route', () => {
    const cliRoot = mkPkg('usr/local/lib/node_modules/@sfdt/cli', { name: '@sfdt/cli' });
    expect(detectInstallRoute({ packageRoot: cliRoot, inContainer: () => true })).toBe('docker');
  });

  it('a plain global install stays the npm route', () => {
    mkPkg('usr/local/lib', null);
    const cliRoot = mkPkg('usr/local/lib/node_modules/@sfdt/cli', { name: '@sfdt/cli' });
    expect(detectInstallRoute({ packageRoot: cliRoot, inContainer: noContainer })).toBe('npm-global');
  });

  it('a project that merely depends on other oclif plugins is not the sf route', () => {
    mkPkg('proj', { name: 'x', oclif: { schema: 1, plugins: [{ name: '@other/plugin' }] } });
    const cliRoot = mkPkg('proj/node_modules/@sfdt/cli', { name: '@sfdt/cli' });
    expect(detectInstallRoute({ packageRoot: cliRoot, inContainer: noContainer })).toBe('npm-global');
  });
});
