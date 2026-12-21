/**
 * One rule for SFDT_DRY_RUN, in two places: src/lib/dry-run-env.js (sfdt deploy) and
 * scripts/lib/dry-run.sh (the shell scripts). These tests hold both to the same table.
 */

import { describe, it, expect } from 'vitest';
import { spawnSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import { readDryRunEnv } from '../../src/lib/dry-run-env.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SH_LIB = path.join(ROOT, 'scripts', 'lib', 'dry-run.sh');
const STUBS = path.join(ROOT, 'scripts', 'quality', 'generate-test-stubs.sh');
const hasJq = spawnSync('bash', ['-c', 'command -v jq'], { encoding: 'utf8' }).status === 0;

const DRY = ['true', 'TRUE', 'True', '1', 'yes', 'YES', ' true ', 'true\r', '\tyes\n'];
const NOT_DRY = ['', 'false', 'FALSE', 'False', '0', 'no', 'NO', '  ', ' false '];
const UNKNOWN = ['maybe', 'ture', 'on', 'off', '2', '-1', 'dry-run', 'true false', 'y', 'n', 'null', 'undefined'];

// Runs the shell rule on one value; the value travels in the environment, never in the command text.
const shell = (value) => {
  const env = { PATH: process.env.PATH };
  if (value !== undefined) env.SFDT_DRY_RUN = value;
  return spawnSync('bash', ['-c', 'source "$1"; sfdt_dry_run', 'bash', SH_LIB], { encoding: 'utf8', env });
};

describe('SFDT_DRY_RUN: one rule', () => {
  it('U002: true, 1 and yes (any case, surrounding whitespace ignored) are a dry run', () => {
    for (const v of DRY) expect(readDryRunEnv({ SFDT_DRY_RUN: v }), JSON.stringify(v)).toBe(true);
  });

  it('U002: unset, empty, false, 0 and no are not a dry run', () => {
    expect(readDryRunEnv({})).toBe(false);
    for (const v of NOT_DRY) expect(readDryRunEnv({ SFDT_DRY_RUN: v }), JSON.stringify(v)).toBe(false);
  });

  it('U002: any other value is refused with a message that names the variable and the value', () => {
    for (const v of UNKNOWN) {
      let thrown;
      try {
        readDryRunEnv({ SFDT_DRY_RUN: v });
      } catch (err) {
        thrown = err;
      }
      expect(thrown, JSON.stringify(v)).toBeInstanceOf(Error);
      expect(thrown.code).toBe('SFDT_DRY_RUN_INVALID');
      expect(thrown.message).toContain('SFDT_DRY_RUN');
      expect(thrown.message).toContain(v);
      expect(thrown.message).toMatch(/not recognised/);
    }
  });

  it('U002: the refusal does not echo a long value in full', () => {
    const long = 'x'.repeat(500);
    expect(() => readDryRunEnv({ SFDT_DRY_RUN: long })).toThrow(/not recognised/);
    try {
      readDryRunEnv({ SFDT_DRY_RUN: long });
    } catch (err) {
      expect(err.message.length).toBeLessThan(300);
    }
  });

  it('U002: reads process.env by default', () => {
    const saved = process.env.SFDT_DRY_RUN;
    try {
      process.env.SFDT_DRY_RUN = 'YES';
      expect(readDryRunEnv()).toBe(true);
      delete process.env.SFDT_DRY_RUN;
      expect(readDryRunEnv()).toBe(false);
    } finally {
      if (saved === undefined) delete process.env.SFDT_DRY_RUN;
      else process.env.SFDT_DRY_RUN = saved;
    }
  });

  it('U002: the shell rule gives the same answer as the JavaScript rule for every value', () => {
    expect(shell(undefined)).toMatchObject({ status: 0, stdout: 'false\n' });
    for (const v of DRY) expect(shell(v), JSON.stringify(v)).toMatchObject({ status: 0, stdout: 'true\n' });
    for (const v of NOT_DRY) expect(shell(v), JSON.stringify(v)).toMatchObject({ status: 0, stdout: 'false\n' });
    for (const v of UNKNOWN) {
      const res = shell(v);
      expect(res.status, JSON.stringify(v)).not.toBe(0);
      expect(res.stdout, JSON.stringify(v)).toBe('');
      expect(res.stderr).toContain('SFDT_DRY_RUN');
      expect(res.stderr).toContain(v);
      expect(res.stderr).toMatch(/not recognised/);
    }
  });

  // The other reader of the variable: `sfdt quality --generate-stubs --dry-run` previews, writes no file.
  it.skipIf(!hasJq)('U002: generate-test-stubs.sh reads SFDT_DRY_RUN by the same rule and writes nothing on a value it does not know', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sfdt-stubs-'));
    const classes = path.join(dir, 'force-app', 'main', 'default', 'classes');
    const stub = path.join(classes, 'ExampleTest.cls');
    const run = (value) => {
      const env = { PATH: process.env.PATH, SFDT_APEX_CLASSES: 'Example' };
      if (value !== undefined) env.SFDT_DRY_RUN = value;
      return spawnSync('bash', [STUBS], { cwd: dir, encoding: 'utf8', env, timeout: 30000 });
    };
    try {
      fs.mkdirSync(classes, { recursive: true });
      for (const value of ['true', 'TRUE', '1', 'yes']) {
        const res = run(value);
        expect(res.status, value).toBe(0);
        expect(res.stdout, value).toMatch(/Dry run: would generate 1 stubs/);
        expect(fs.existsSync(stub), value).toBe(false);
      }
      for (const value of ['maybe', 'ture', 'on']) {
        const res = run(value);
        expect(res.status, value).not.toBe(0);
        expect(res.stderr, value).toMatch(/SFDT_DRY_RUN.*not recognised/);
        expect(fs.existsSync(stub), value).toBe(false);
      }
      const real = run(undefined);
      expect(real.status, real.stdout + real.stderr).toBe(0);
      expect(fs.existsSync(stub)).toBe(true);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
