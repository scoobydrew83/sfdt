/**
 * The shell scripts' API version default. Runs real bash (no mocks): the
 * scripts must fall back to the api-version registry value, the same one the
 * CLI uses, never a hard-coded literal.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { spawnSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import { CURRENT_API_VERSION } from '../helpers/current-api-version.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const LIB = path.join(ROOT, 'scripts', 'lib', 'api-version.sh');
const ASSISTANT = path.join(ROOT, 'scripts', 'core', 'deployment-assistant.sh');
const RELEASE_MANIFEST = path.join(ROOT, 'scripts', 'core', 'generate-release-manifest.sh');

/** Environment with every SFDT_ variable removed, so the script sees no CLI-provided version. */
function cleanEnv(extra = {}) {
  const env = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (!k.startsWith('SFDT_')) env[k] = v;
  }
  return { ...env, ...extra };
}

const hasJq = spawnSync('bash', ['-c', 'command -v jq'], { encoding: 'utf8' }).status === 0;

function bash(script, { cwd = ROOT, env = cleanEnv() } = {}) {
  return spawnSync('bash', ['-c', script], { cwd, env, encoding: 'utf8' });
}

describe('deployment assistant API version fallback', () => {
  it('U008: the assistant script falls back to the registry value, not 62.0, when SFDT_API_VERSION is unset', () => {
    const src = fs.readFileSync(ASSISTANT, 'utf8');
    expect(src).not.toMatch(/SFDT_API_VERSION:-6\d\.0/);
    expect(src).toContain('$(sfdt_api_version)');

    const res = bash(`source "${LIB}"; sfdt_api_version`);
    expect(res.status).toBe(0);
    expect(res.stdout.trim()).toBe(CURRENT_API_VERSION);
  });

  it('keeps a CLI-provided SFDT_API_VERSION', () => {
    const res = bash(`source "${LIB}"; sfdt_api_version`, { env: cleanEnv({ SFDT_API_VERSION: '61.0' }) });
    expect(res.stdout.trim()).toBe('61.0');
  });
});

describe('release manifest API version fallback', () => {
  let dir;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sfdt-relmanifest-'));
  });
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const renderIn = (cwd, env = cleanEnv()) =>
    bash(
      `source "${RELEASE_MANIFEST}"; declare -A M=([ApexClass]="Foo"); generate_package_xml "${path.join(cwd, 'out.xml')}" M`,
      { cwd, env },
    );

  it('U054: a project whose sfdx-project.json has no sourceApiVersion gets the registry value, not 63.0', () => {
    fs.writeFileSync(path.join(dir, 'sfdx-project.json'), JSON.stringify({ packageDirectories: [{ path: 'force-app', default: true }] }));
    const res = renderIn(dir);
    expect(res.status, res.stderr).toBe(0);
    const xml = fs.readFileSync(path.join(dir, 'out.xml'), 'utf8');
    expect(xml).toContain(`<version>${CURRENT_API_VERSION}</version>`);
    expect(xml).toContain('<members>Foo</members>');
  });

  it.skipIf(!hasJq)('still prefers the project sourceApiVersion', () => {
    fs.writeFileSync(path.join(dir, 'sfdx-project.json'), JSON.stringify({ sourceApiVersion: '60.0' }));
    const res = renderIn(dir);
    expect(res.status, res.stderr).toBe(0);
    expect(fs.readFileSync(path.join(dir, 'out.xml'), 'utf8')).toContain('<version>60.0</version>');
  });
});
