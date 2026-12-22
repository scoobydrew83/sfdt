/**
 * scripts/core/enhanced-test-runner.sh with a fake `sf` on PATH that records its arguments.
 *
 * `sfdt test --class-names` sets SFDT_TEST_CLASSES and SFDT_TEST_LEVEL=RunSpecifiedTests over
 * the env built from config (test/commands/test.test.js). This shows what the runner then does:
 * a configured RunLocalTests alone takes the whole-org shortcut; with RunSpecifiedTests laid
 * over it, the named classes run.
 *
 * The flag list (test/fixtures/sf-2.161.16/command-flags.json) is CAPTURED from the installed
 * Salesforce CLI 2.161.16: `sf apex run test` has --class-names and --test-level. Like the
 * installed CLI, the fake `sf` prints the update warning (stderr-update-warning.txt, CAPTURED) on
 * stderr on every call, and its reply on stdout:
 * - apex-run-test-passing.json is TAKEN FROM THE SOURCE of the installed plugin-apex
 *   (lib/reporters/jsonReporter.js builds `result` as { summary, tests, coverage }; SfCommand
 *   wraps it as { status, result, warnings }).
 * - apex-run-test-no-org.json is TAKEN FROM THE SOURCE of the same CLI: an unknown
 *   --target-org fails flag parsing with NamedOrgNotFoundError (exit 2), printed on stdout as
 *   SfCommandError.toJson() with the command class name, Test (same shape as the CAPTURED
 *   data-export-bulk-no-org.json, which is another command's).
 * No org is involved.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { spawnSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import { buildScriptEnv } from '../../src/lib/script-runner.js';
import { sfArgvProblem, SF_STDERR_WARNING } from '../helpers/sf-flags.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SCRIPT = path.join(ROOT, 'scripts', 'core', 'enhanced-test-runner.sh');

const hasJq = spawnSync('bash', ['-c', 'command -v jq'], { encoding: 'utf8' }).status === 0;
const suite = hasJq ? describe : describe.skip;

const FIXTURES = path.join(ROOT, 'test', 'fixtures', 'sf-2.161.16');

const FAKE_SF = `#!/usr/bin/env bash
printf '%s\\n' "$*" >> "$SF_LOG"
printf '%s\\n' "$SF_STDERR" >&2
cat "$SF_REPLY"
exit "\${SF_EXIT:-0}"
`;

// Each test runs bash and a fake sf in child processes; allow for a loaded machine.
suite('enhanced-test-runner.sh and the test level', { timeout: 30_000 }, () => {
  let dir;
  let bin;

  const run = (extraEnv) => {
    const clean = {};
    for (const [k, v] of Object.entries(process.env)) {
      if (!k.startsWith('SFDT_') && k !== 'SFDX_AUTH_URL') clean[k] = v;
    }
    const config = { _projectRoot: dir, defaultOrg: 'target', testConfig: { testLevel: 'RunLocalTests', testClasses: ['Configured_Test'] } };
    return spawnSync('bash', [SCRIPT], {
      cwd: dir,
      encoding: 'utf8',
      env: {
        ...clean,
        ...buildScriptEnv(config),
        PATH: `${bin}:${process.env.PATH}`,
        SF_LOG: path.join(dir, 'sf.log'),
        SF_STDERR: SF_STDERR_WARNING,
        SF_REPLY: path.join(FIXTURES, 'apex-run-test-passing.json'),
        SFDT_NON_INTERACTIVE: 'true',
        SFDT_LOG_DIR: path.join(dir, 'logs'),
        SFDT_PARALLEL_DELAY: '0',
        ...extraEnv,
      },
    });
  };
  const sfCalls = () => fs.readFileSync(path.join(dir, 'sf.log'), 'utf8').trim().split('\n').map((l) => l.split(' '));

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sfdt-test-runner-'));
    bin = path.join(dir, 'bin');
    fs.mkdirSync(bin);
    fs.writeFileSync(path.join(bin, 'sf'), FAKE_SF, { mode: 0o755 });
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('U076: a configured RunLocalTests alone runs the whole org, not a class list', () => {
    run({});
    const calls = sfCalls();
    expect(calls).toHaveLength(1);
    expect(calls[0].join(' ')).toContain('--test-level RunLocalTests');
    expect(calls[0]).not.toContain('--class-names');
  });

  it('U076: with the env sfdt test --class-names sets, only the named classes run', () => {
    run({ SFDT_TEST_CLASSES: 'A_Test,B_Test', SFDT_TEST_LEVEL: 'RunSpecifiedTests' });
    const calls = sfCalls();
    const classNames = calls.map((c) => c[c.indexOf('--class-names') + 1]);
    expect(classNames.join(',').split(',').sort()).toEqual(['A_Test', 'B_Test']);
    for (const c of calls) {
      expect(c).not.toContain('--test-level');
      expect(sfArgvProblem(c)).toBeNull();
    }
  });

  it("U076: a --class-names run whose classes pass exits 0 and reports them; sf's stderr stays out of the parsed result", () => {
    const r = run({ SFDT_TEST_CLASSES: 'A_Test,B_Test', SFDT_TEST_LEVEL: 'RunSpecifiedTests' });

    expect(r.stdout).not.toMatch(/No tests ran/);
    expect(r.status).toBe(0);
    const combined = r.stdout.split('\n').find((l) => l.startsWith('{"result"'));
    expect(JSON.parse(combined).result.summary).toMatchObject({ passing: 2, failing: 0 });
    expect(r.stdout).toMatch(/Passing\s+:\s+2/);
  });

  it("U076: when a batch fails, sf's error message and its stderr are shown", () => {
    const r = run({
      SFDT_TEST_CLASSES: 'A_Test',
      SFDT_TEST_LEVEL: 'RunSpecifiedTests',
      SF_REPLY: path.join(FIXTURES, 'apex-run-test-no-org.json'),
      SF_EXIT: '2',
    });

    const out = `${r.stdout}\n${r.stderr}`;
    expect(r.status).not.toBe(0);
    expect(out).toMatch(/No authorization information found for no-such-org/);
    expect(out).toContain(SF_STDERR_WARNING.trim());
  });
});
