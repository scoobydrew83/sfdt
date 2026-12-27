/**
 * The shell scripts' API version default. Runs real bash (no mocks): the
 * scripts must fall back to the api-version registry value, the same one the
 * CLI uses, never a hard-coded literal.
 */

import { describe, it, expect } from 'vitest';
import { spawnSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { CURRENT_API_VERSION } from '../helpers/current-api-version.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const LIB = path.join(ROOT, 'scripts', 'lib', 'api-version.sh');
const ASSISTANT = path.join(ROOT, 'scripts', 'core', 'deployment-assistant.sh');

/** Environment with every SFDT_ variable removed, so the script sees no CLI-provided version. */
function cleanEnv(extra = {}) {
  const env = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (!k.startsWith('SFDT_')) env[k] = v;
  }
  return { ...env, ...extra };
}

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
