/**
 * The code-analyzer.sh preamble. Runs real bash against a throwaway project,
 * with a stub `sf` first on PATH that fails every call, so no real Salesforce
 * CLI (and no just-in-time plugin install) is ever reached.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { spawnSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SCRIPT = path.join(ROOT, 'scripts', 'quality', 'code-analyzer.sh');
const hasJq = spawnSync('bash', ['-c', 'command -v jq'], { encoding: 'utf8' }).status === 0;

let dir;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sfdt-qa-'));
  const classes = path.join(dir, 'force-app', 'main', 'default', 'classes');
  fs.mkdirSync(classes, { recursive: true });
  // Three .cls files, one of them a test class: a 33% file-count ratio.
  for (const name of ['Alpha', 'Beta', 'AlphaTest']) {
    fs.writeFileSync(path.join(classes, `${name}.cls`), `public with sharing class ${name} {}\n`);
  }
  const bin = path.join(dir, 'bin');
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, 'sf'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

function run() {
  const env = {};
  for (const [k, v] of Object.entries(process.env)) if (!k.startsWith('SFDT_') && k !== 'SFDX_AUTH_URL') env[k] = v;
  env.PATH = `${path.join(dir, 'bin')}${path.delimiter}${process.env.PATH}`;
  env.SFDT_PROJECT_ROOT = dir;
  env.SFDT_SOURCE_PATH = 'force-app/main/default';
  env.SFDT_LOG_DIR = path.join(dir, 'logs');
  env.SFDT_CONFIG_DIR = path.join(dir, '.sfdt');
  env.NO_COLOR = '1';
  return spawnSync('bash', [SCRIPT], { cwd: dir, env, encoding: 'utf8' });
}

describe.skipIf(!hasJq)('code-analyzer.sh preamble', () => {
  it('U094: does not call the test-file ratio "Test Coverage"; it is labelled as a file count', () => {
    const res = run();
    const out = `${res.stdout}\n${res.stderr}`;
    expect(out).not.toMatch(/Test Coverage Ratio/i);
    expect(out).not.toMatch(/Test coverage is adequate/i);
    expect(out).toMatch(/Test class files: 33% of \.cls files \(file count, not Apex code coverage/);
  });
});
