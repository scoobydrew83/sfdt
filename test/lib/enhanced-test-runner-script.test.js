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
 * No org is involved in those. test/fixtures/apex-run-test-2.161.16/README.md describes the captured runs.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { spawnSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import { buildScriptEnv } from '../../src/lib/script-runner.js';
import { sfArgvProblem, SF_STDERR_WARNING } from '../helpers/sf-flags.js';
import { readLatestApexRun } from '../../src/lib/pr-summary.js';
import { parseTestRunLines, readTestRuns } from '../../src/lib/gui-server/parsers.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SCRIPT = path.join(ROOT, 'scripts', 'core', 'enhanced-test-runner.sh');

const hasJq = spawnSync('bash', ['-c', 'command -v jq'], { encoding: 'utf8' }).status === 0;
const suite = hasJq ? describe : describe.skip;

const FIXTURES = path.join(ROOT, 'test', 'fixtures', 'sf-2.161.16');
const REAL = path.join(ROOT, 'test', 'fixtures', 'apex-run-test-2.161.16');
const OUTPUT_DIR_FILES = [
  'test-result-707000000000014.json',
  'test-result-707000000000014-codecoverage.json',
  'test-result-707000000000014-junit.xml',
  'test-result-codecoverage.json',
  'test-run-id.txt',
];

const FAKE_SF = `#!/usr/bin/env bash
printf '%s\\n' "$*" >> "$SF_LOG"
printf '%s\\n' "$SF_STDERR" >&2
while [ $# -gt 0 ]; do
  if [ "$1" = "--output-dir" ]; then
    mkdir -p "$2"
    for f in ${OUTPUT_DIR_FILES.join(' ')}; do cp "$SF_REPLY" "$2/$f"; done
  fi
  shift
done
cat "$SF_REPLY"
exit "\${SF_EXIT:-0}"
`;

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
    const classNames = calls.flatMap((c) => c.flatMap((word, i) => (word === '--class-names' ? [c[i + 1]] : [])));
    expect(classNames.sort()).toEqual(['A_Test', 'B_Test']);
    for (const c of calls) {
      expect(c).not.toContain('--test-level');
      expect(sfArgvProblem(c)).toBeNull();
    }
  });

  it("U076: a --class-names run whose classes pass exits 0 and reports them; sf's stderr stays out of the parsed result", () => {
    const r = run({ SFDT_TEST_CLASSES: 'A_Test,B_Test', SFDT_TEST_LEVEL: 'RunSpecifiedTests' });

    expect(r.stdout).not.toMatch(/No tests ran/);
    expect(r.status).toBe(0);
    const combined = r.stdout.split('\n').find((l) => l.startsWith('{'));
    expect(JSON.parse(combined).result.summary).toMatchObject({ passing: 1, failing: 0 });
    expect(r.stdout).toMatch(/Passing\s+:\s+1/);
  });

  it("U076: when the run fails, sf's error message and its stderr are shown", () => {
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

suite('enhanced-test-runner.sh runs one sf call', { timeout: 30_000 }, () => {
  let dir;
  let bin;

  const run = (testConfig, extraEnv = {}, input = '') => {
    const clean = {};
    for (const [k, v] of Object.entries(process.env)) {
      if (!k.startsWith('SFDT_') && k !== 'SFDX_AUTH_URL') clean[k] = v;
    }
    const config = { _projectRoot: dir, defaultOrg: 'target', testConfig };
    return spawnSync('bash', [SCRIPT], {
      cwd: dir,
      encoding: 'utf8',
      input,
      env: {
        ...clean,
        ...buildScriptEnv(config),
        PATH: `${bin}:${process.env.PATH}`,
        SF_LOG: path.join(dir, 'sf.log'),
        SF_STDERR: SF_STDERR_WARNING,
        SF_REPLY: path.join(REAL, 'suite-passing.json'),
        SFDT_NON_INTERACTIVE: 'true',
        SFDT_LOG_DIR: path.join(dir, 'logs'),
        ...extraEnv,
      },
    });
  };
  const sfCalls = () => {
    const log = path.join(dir, 'sf.log');
    return fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').map((l) => l.split(' ')) : [];
  };
  const valuesOf = (call, flag) => call.flatMap((word, i) => (word === flag ? [call[i + 1]] : []));
  const lastLine = (r) => r.stdout.trimEnd().split('\n').pop();
  const resultFiles = () => fs.readdirSync(path.join(dir, 'logs', 'test-results')).filter((f) => f.endsWith('.json'));
  const failing = { SF_REPLY: path.join(REAL, 'classes-one-failing.json'), SF_EXIT: '100' };

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sfdt-test-runner-'));
    bin = path.join(dir, 'bin');
    fs.mkdirSync(bin);
    fs.writeFileSync(path.join(bin, 'sf'), FAKE_SF, { mode: 0o755 });
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('U077: a class list, also one with spaces after the commas, runs in one sf call that names every class', () => {
    const r = run({}, { SFDT_TEST_CLASSES: 'A_Test, B_Test ,C_Test,D_Test' });

    const calls = sfCalls();
    expect(calls).toHaveLength(1);
    expect(valuesOf(calls[0], '--class-names')).toEqual(['A_Test', 'B_Test', 'C_Test', 'D_Test']);
    expect(calls[0]).toContain('--code-coverage');
    expect(sfArgvProblem(calls[0])).toBeNull();
    expect(r.status).toBe(0);
    expect(resultFiles()).toHaveLength(1);
  });

  it('U077: a run with a failing test, which sf ends with exit code 100, reports the results and fails', () => {
    const r = run({ testClasses: ['XtwoCalcTest', 'XtwoFailTest'] }, failing);

    expect(r.status).toBe(1);
    expect(r.stdout).toMatch(/Passing\s+:\s+2/);
    expect(r.stdout).toMatch(/Failing\s+:\s+1/);
    expect(r.stdout).toContain('XtwoFailTest.fails');
  });

  it('U077: the last line of the output is the result as one line of JSON, which the dashboard reads with its coverage', () => {
    const r = run({ testClasses: ['XtwoCalcTest', 'XtwoFailTest'] }, failing);

    expect(JSON.parse(lastLine(r)).result.summary).toMatchObject({ passing: 2, failing: 1 });
    const parsed = parseTestRunLines(`${r.stdout}\n${r.stderr}`.split('\n'));
    expect(parsed).toMatchObject({ passed: 2, failed: 1, coverage: 50 });
    expect(parsed.classCoverage).toEqual([expect.objectContaining({ name: 'XtwoCalc', percent: 50 })]);
  });

  it('U077: the whole-org run ends with the same one line of JSON and keeps the exit code of sf', () => {
    const r = run({ testLevel: 'RunLocalTests' }, failing);

    expect(r.status).toBe(100);
    expect(JSON.parse(lastLine(r)).result.summary).toMatchObject({ passing: 2, failing: 1 });
  });

  it('U077: a run in which nothing passed or failed, such as a method name the class does not have, fails and says why', () => {
    const r = run({}, { SFDT_TEST_METHODS: 'XtwoCalcTest.nope', SF_REPLY: path.join(REAL, 'method-not-found-skipped.json') });

    expect(r.status).toBe(1);
    expect(r.stdout).toContain('Method nope does not exist');
    expect(r.stdout).not.toMatch(/tests passed/);
  });

  it('V04: the run waits 20 minutes for the tests, or the whole number of minutes in SFDT_TEST_WAIT_MINUTES', () => {
    const waitOf = (extraEnv) => {
      fs.rmSync(path.join(dir, 'sf.log'), { force: true });
      run({ testClasses: ['XtwoCalcTest'] }, extraEnv);
      return valuesOf(sfCalls()[0], '--wait');
    };
    expect(waitOf({})).toEqual(['20']);
    expect(waitOf({ SFDT_TEST_WAIT_MINUTES: '30' })).toEqual(['30']);
    expect(waitOf({ SFDT_TEST_WAIT_MINUTES: '--json' })).toEqual(['20']);
    expect(waitOf({ SFDT_TEST_WAIT_MINUTES: '0' })).toEqual(['20']);
    expect(waitOf({ SFDT_TEST_WAIT_MINUTES: '1.5' })).toEqual(['20']);
  });

  it('U077: a whole-org run in which nothing passed or failed fails too', () => {
    const r = run({ testLevel: 'RunLocalTests' }, { SF_REPLY: path.join(REAL, 'method-not-found-skipped.json') });

    expect(r.status).not.toBe(0);
  });

  it('U077: the files sf writes with --output-dir are not a second run for the pull request summary or the dashboard', async () => {
    run({ testClasses: ['XtwoCalcTest'] });

    const call = sfCalls()[0];
    const outputDir = valuesOf(call, '--output-dir')[0];
    expect(fs.readdirSync(outputDir).sort()).toEqual([...OUTPUT_DIR_FILES].sort());
    const logDir = path.join(dir, 'logs');
    expect(await readLatestApexRun({ _projectRoot: dir, logDir })).toMatchObject({ batches: 1, passed: 2, failed: 0, testRunCoverage: 50 });
    expect(await readTestRuns(logDir)).toEqual([]);
    expect(resultFiles()).toHaveLength(1);
  });

  it('U077: menu entry 2 runs without coverage and entry 5 clears the results without a run', () => {
    run({ testClasses: ['XtwoCalcTest'] }, { SFDT_NON_INTERACTIVE: 'false' }, '2');
    expect(sfCalls()).toHaveLength(1);
    expect(sfCalls()[0]).not.toContain('--code-coverage');
    expect(resultFiles()).toHaveLength(1);

    const r = run({ testClasses: ['XtwoCalcTest'] }, { SFDT_NON_INTERACTIVE: 'false' }, '5');
    expect(r.status).toBe(0);
    expect(sfCalls()).toHaveLength(1);
    expect(fs.readdirSync(path.join(dir, 'logs', 'test-results'))).toEqual([]);
  });

  it('U077: a class that the org does not have fails with the message of sf', () => {
    const r = run({ testClasses: ['NoSuchTest'] }, { SF_REPLY: path.join(REAL, 'class-not-found.json'), SF_EXIT: '1' });

    expect(r.status).toBe(1);
    expect(r.stdout).toContain("This class name's value is invalid: NoSuchTest");
    expect(`${r.stdout}${r.stderr}`).toContain(SF_STDERR_WARNING.trim());
  });

  it('U078: configured suites run with --suite-names when no classes are configured', () => {
    const r = run({ suites: ['XtwoSuite'] });

    const calls = sfCalls();
    expect(calls).toHaveLength(1);
    expect(valuesOf(calls[0], '--suite-names')).toEqual(['XtwoSuite']);
    expect(calls[0]).not.toContain('--class-names');
    expect(sfArgvProblem(calls[0])).toBeNull();
    expect(r.status).toBe(0);
  });

  it('U078: with classes and suites both configured the classes run, and the run says that the suites were not used', () => {
    const r = run({ testClasses: ['XtwoCalcTest'], suites: ['XtwoSuite'] });

    const calls = sfCalls();
    expect(valuesOf(calls[0], '--class-names')).toEqual(['XtwoCalcTest']);
    expect(calls[0]).not.toContain('--suite-names');
    expect(r.stdout).toMatch(/suites? .*XtwoSuite.* not used/i);
  });

  it('U078: methods named for the run go to sf as --tests, in place of the configured classes', () => {
    const r = run({ testClasses: ['XtwoCalcTest'] }, { SFDT_TEST_METHODS: 'XtwoCalcTest.adds, XtwoCalcTest.addsZero', SF_REPLY: path.join(REAL, 'method-passing.json') });

    const calls = sfCalls();
    expect(calls).toHaveLength(1);
    expect(valuesOf(calls[0], '--tests')).toEqual(['XtwoCalcTest.adds', 'XtwoCalcTest.addsZero']);
    expect(calls[0]).not.toContain('--class-names');
    expect(sfArgvProblem(calls[0])).toBeNull();
    expect(r.status).toBe(0);
  });

  it('U078: neither classes nor suites is an error, and sf is not called', () => {
    const r = run({ testClasses: [], suites: [] });

    expect(r.status).toBe(1);
    expect(r.stdout).toContain('No test classes found');
    expect(sfCalls()).toEqual([]);
  });

  it.each([
    ['class', { SFDT_TEST_CLASSES: 'A_Test,--target-org=other' }],
    ['suite', { SFDT_TEST_SUITES: '-o' }],
    ['method', { SFDT_TEST_METHODS: '--synchronous' }],
    ['org', { SFDT_TEST_CLASSES: 'A_Test', SFDT_TARGET_ORG: '--json' }],
  ])('U078: a %s name that starts with a dash is refused before sf is called', (_kind, env) => {
    const r = run({}, env);

    expect(r.status).toBe(1);
    expect(r.stdout).toMatch(/starts with a dash/);
    expect(sfCalls()).toEqual([]);
  });

  it('U081: coverage of the run below testConfig.coverageThreshold is a warning, and the run still passes', () => {
    const r = run({ testClasses: ['XtwoCalcTest'], coverageThreshold: 75 });

    expect(r.status).toBe(0);
    expect(r.stdout).toMatch(/WARN.*50%.*below.*75%/);
  });

  it('U081: coverage of the run at or above the threshold gives no warning', () => {
    const r = run({ testClasses: ['XtwoCalcTest'], coverageThreshold: 50 });

    expect(r.status).toBe(0);
    expect(r.stdout).not.toMatch(/below/);
  });

  it('V04: SFDT_TEST_COVERAGE=false runs the tests without coverage, for named classes and for a whole-org level', () => {
    run({ testClasses: ['XtwoCalcTest'] }, { SFDT_TEST_COVERAGE: 'false' });
    run({ testLevel: 'RunLocalTests' }, { SFDT_TEST_COVERAGE: 'false' });
    run({ testLevel: 'RunLocalTests' });

    const calls = sfCalls();
    expect(calls).toHaveLength(3);
    expect(calls[0]).not.toContain('--code-coverage');
    expect(calls[1]).not.toContain('--code-coverage');
    expect(calls[2]).toContain('--code-coverage');
  });

  it('U081: a run without coverage is not compared with the threshold', () => {
    const r = run({ testClasses: ['XtwoCalcTest'], coverageThreshold: 75 }, { SFDT_NON_INTERACTIVE: 'false' }, '2');

    expect(r.status).toBe(0);
    expect(r.stdout).not.toMatch(/below/);
  });
});
