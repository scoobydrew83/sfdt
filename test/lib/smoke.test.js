import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { spawnSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import { queryRuns } from '../../src/lib/run-history.js';
import { readLatestApexRun } from '../../src/lib/pr-summary.js';
import { gatherLatestTestResults, readLatestTestRuns } from '../../src/lib/ai-context.js';
import { sfArgvProblem } from '../helpers/sf-flags.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const CLI = path.join(ROOT, 'bin', 'sfdt.js');
const SMOKE_SCRIPT = path.join(ROOT, 'scripts', 'ops', 'smoke.sh');
const REAL = path.join(ROOT, 'test', 'fixtures', 'apex-run-test-2.161.16');
const FIXTURES = path.join(ROOT, 'test', 'fixtures', 'sf-2.161.16');

const hasJq = spawnSync('bash', ['-c', 'command -v jq'], { encoding: 'utf8' }).status === 0;
const suite = hasJq ? describe : describe.skip;

const FAKE_SF = `#!/usr/bin/env bash
echo "$*" >> "$SF_LOG"
case "$1 $2 $3" in
  "apex run test")
    cat "$FAKE_TEST_RESULT"
    exit "$(jq -r '.status' "$FAKE_TEST_RESULT")"
    ;;
  "org list metadata")
    cat "$FAKE_METADATA_LIST"
    exit "$(jq -r '.status' "$FAKE_METADATA_LIST")"
    ;;
esac
echo '{"status":1,"name":"CommandNotFound","message":"command not found"}'
exit 1
`;

suite('sfdt smoke runs the test engine', { timeout: 60_000 }, () => {
  let dir;
  let bin;

  const writeConfig = (config) => {
    fs.mkdirSync(path.join(dir, '.sfdt'), { recursive: true });
    fs.writeFileSync(path.join(dir, '.sfdt', 'config.json'), JSON.stringify({ defaultOrg: 'target', features: {}, ...config }));
  };
  const smoke = (args = [], env = {}) => {
    const clean = {};
    for (const [k, v] of Object.entries(process.env)) {
      if (!k.startsWith('SFDT_') && k !== 'SFDX_AUTH_URL') clean[k] = v;
    }
    const r = spawnSync(process.execPath, [CLI, 'smoke', ...args], {
      cwd: dir,
      encoding: 'utf8',
      input: '',
      timeout: 30_000,
      env: {
        ...clean,
        HOME: dir,
        PATH: `${bin}:${process.env.PATH}`,
        SF_LOG: path.join(dir, 'sf.log'),
        FAKE_TEST_RESULT: path.join(REAL, 'suite-passing.json'),
        FAKE_METADATA_LIST: path.join(FIXTURES, 'org-list-metadata-apexclass.json'),
        NO_COLOR: '1',
        ...env,
      },
    });
    return { code: r.status, out: r.stdout, err: r.stderr, all: `${r.stdout}\n${r.stderr}` };
  };
  const sfCalls = () => {
    const log = path.join(dir, 'sf.log');
    return fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n') : [];
  };
  const history = () => queryRuns(path.join(dir, 'logs'), { type: 'smoke' });

  beforeEach(() => {
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sfdt-smoke-engine-')));
    bin = path.join(dir, 'bin');
    fs.mkdirSync(bin);
    fs.writeFileSync(path.join(bin, 'sf'), FAKE_SF, { mode: 0o755 });
    fs.writeFileSync(path.join(dir, 'sfdx-project.json'), '{"packageDirectories":[{"path":"force-app","default":true}],"sourceApiVersion":"66.0"}');
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('V04: the smoke classes run through the test engine, in one sf apex run test call that names them', () => {
    writeConfig({ smokeTests: { testClasses: ['XtwoCalcTest', 'XtwoFailTest'] }, testConfig: { testLevel: 'RunLocalTests', testClasses: ['Other_Test'] } });

    const r = smoke();

    const runs = sfCalls().filter((c) => c.startsWith('apex run test'));
    expect(runs).toHaveLength(1);
    expect(runs[0]).toContain('--class-names XtwoCalcTest --class-names XtwoFailTest');
    expect(runs[0]).toContain('--target-org target');
    expect(runs[0]).not.toContain('--test-level');
    expect(runs[0]).not.toContain('Other_Test');
    expect(sfArgvProblem(runs[0].split(' '))).toBeNull();
    expect(fs.readdirSync(path.join(dir, 'logs', 'smoke', 'test-results')).filter((f) => f.endsWith('.json'))).toHaveLength(1);
    expect(r.code).toBe(0);
  });

  it('U040: a smoke run is not the latest Apex test run: its result goes to logs/smoke/test-results and every reader of logs/test-results still sees the run of sfdt test', async () => {
    writeConfig({ smokeTests: { testClasses: ['XtwoCalcTest'] } });
    const config = { _projectRoot: dir, logDir: path.join(dir, 'logs') };
    const testResults = path.join(dir, 'logs', 'test-results');
    fs.mkdirSync(testResults, { recursive: true });
    fs.copyFileSync(path.join(REAL, 'classes-one-failing.json'), path.join(testResults, 'batch_1_20261201_000000.json'));
    const anHourAgo = new Date(Date.now() - 3_600_000);
    fs.utimesSync(path.join(testResults, 'batch_1_20261201_000000.json'), anHourAgo, anHourAgo);
    const before = await readLatestApexRun(config);
    expect(before).toMatchObject({ failed: 1 });

    const r = smoke();

    expect(r.out).toContain('SMOKE TESTS: ALL PASSED');
    expect(fs.readdirSync(testResults)).toEqual(['batch_1_20261201_000000.json']);
    expect(await readLatestApexRun(config)).toEqual(before);
    expect(await readLatestApexRun(config, { since: Date.now() - 60_000 })).toBeNull();
    expect((await readLatestTestRuns(config)).map((run) => run.failed)).toEqual([1]);
    expect(await gatherLatestTestResults(config)).toBe(fs.readFileSync(path.join(REAL, 'classes-one-failing.json'), 'utf8'));
    const run = sfCalls().find((c) => c.startsWith('apex run test'));
    expect(run).toContain(`--output-dir ${path.join(dir, 'logs', 'smoke', 'test-results')}${path.sep}run_`);
    expect(fs.readdirSync(path.join(dir, 'logs', 'smoke', 'test-results')).filter((f) => /^batch_1_.*\.json$/.test(f))).toHaveLength(1);
    expect(history()[0]).toMatchObject({ status: 'pass' });
  });

  it('V04: the smoke run waits 30 minutes for the tests, as the smoke script did', () => {
    writeConfig({ smokeTests: { testClasses: ['XtwoCalcTest'] } });

    smoke();

    expect(sfCalls().find((c) => c.startsWith('apex run test'))).toContain('--wait 30');
  });

  it('U040: a log folder for the smoke results that is a link out of the project is refused before sf is called', () => {
    writeConfig({ smokeTests: { testClasses: ['XtwoCalcTest'] } });
    const outside = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sfdt-smoke-outside-')));
    fs.mkdirSync(path.join(dir, 'logs', 'smoke'), { recursive: true });
    fs.symlinkSync(outside, path.join(dir, 'logs', 'smoke', 'test-results'));
    try {
      const r = smoke();

      expect(r.code).not.toBe(0);
      expect(sfCalls().filter((c) => c.startsWith('apex run test'))).toEqual([]);
      expect(fs.readdirSync(outside)).toEqual([]);
    } finally {
      fs.rmSync(outside, { recursive: true, force: true });
    }
  });

  it('V04: each test is a PASS or FAIL line, and a failing test fails the command with exit code 1', () => {
    writeConfig({ smokeTests: { testClasses: ['XtwoCalcTest', 'XtwoFailTest'] } });

    const r = smoke([], { FAKE_TEST_RESULT: path.join(REAL, 'classes-one-failing.json') });

    expect(r.out).toContain('[PASS] XtwoCalcTest.adds');
    expect(r.out).toContain('[PASS] XtwoCalcTest.addsZero');
    expect(r.out).toContain('[FAIL] XtwoFailTest.fails - System.AssertException: Assertion Failed: expected four: Expected: 4, Actual: 3');
    expect(r.out).toContain('Passed: 2  |  Failed: 1');
    expect(r.all).toContain('SMOKE TESTS: FAILED (1 failure(s))');
    expect(r.code).toBe(1);
    expect(history()[0]).toMatchObject({ status: 'fail', org: 'target' });
  });

  it('V04: a passing run says ALL PASSED, exits 0 and is recorded as passed', () => {
    writeConfig({ smokeTests: { testClasses: ['XtwoCalcTest'] } });

    const r = smoke();

    expect(r.out).toContain('[PASS] XtwoCalcTest.adds');
    expect(r.out).toContain('SMOKE TESTS: ALL PASSED');
    expect(r.code).toBe(0);
    expect(history()[0]).toMatchObject({ status: 'pass' });
  });

  it('V04: a run that returns no test results is a FAIL with the message of sf', () => {
    writeConfig({ smokeTests: { testClasses: ['NoSuchTest'] } });

    const r = smoke([], { FAKE_TEST_RESULT: path.join(REAL, 'class-not-found.json') });

    expect(r.out).toContain("[FAIL] Smoke test execution - sf apex run test returned no test results: This class name's value is invalid: NoSuchTest");
    expect(r.code).toBe(1);
  });

  it('V04: a method that Salesforce skipped is a FAIL, not a pass', () => {
    writeConfig({ smokeTests: { testClasses: ['XtwoCalcTest'] } });

    const r = smoke([], { FAKE_TEST_RESULT: path.join(REAL, 'method-not-found-skipped.json') });

    expect(r.out).toContain('[FAIL] XtwoCalcTest.nope - Method nope does not exist');
    expect(r.code).toBe(1);
  });

  it('U040: --org selects the org of the test run and of the key-class check', () => {
    writeConfig({ smokeTests: { testClasses: ['XtwoCalcTest'] }, deployment: { keyClasses: ['ExampleService'] } });

    const r = smoke(['--org', 'uat']);

    const calls = sfCalls();
    expect(calls.find((c) => c.startsWith('apex run test'))).toContain('--target-org uat');
    expect(calls.find((c) => c.startsWith('org list metadata'))).toBe('org list metadata --metadata-type ApexClass --target-org uat --json');
    expect(r.out).toContain('[PASS] Key class exists: ExampleService');
    expect(r.code).toBe(0);
  });

  it('V04: an exported SFDT_SMOKE_TESTS wins over smokeTests.testClasses', () => {
    writeConfig({ smokeTests: { testClasses: ['Configured_Test'] } });

    smoke([], { SFDT_SMOKE_TESTS: 'Quick_Test, Other_Test' });

    const run = sfCalls().find((c) => c.startsWith('apex run test'));
    expect(run).toContain('--class-names Quick_Test --class-names Other_Test');
    expect(run).not.toContain('Configured_Test');
  });

  it('U039: with no smoke classes and no terminal the result is SKIPPED, never passed; the exit code stays 0 and the run is recorded as skipped', () => {
    writeConfig({});

    const r = smoke();

    expect(sfCalls()).toEqual([]);
    expect(r.all).toContain('SMOKE TESTS: SKIPPED');
    expect(r.all).not.toMatch(/passed on target|ALL PASSED/);
    expect(r.code).toBe(0);
    expect(history()[0]).toMatchObject({ status: 'skipped', exitCode: 0 });
  });

  it('U039: the key-class check still runs when the smoke tests are skipped, and a missing key class fails the command', () => {
    writeConfig({ deployment: { keyClasses: ['ExampleService', 'MissingClass'] } });

    const r = smoke();

    expect(sfCalls()).toEqual(['org list metadata --metadata-type ApexClass --target-org target --json']);
    expect(r.out).toContain('[PASS] Key class exists: ExampleService');
    expect(r.out).toContain('[FAIL] Key class missing: MissingClass');
    expect(r.all).not.toContain('SMOKE TESTS: SKIPPED');
    expect(r.code).toBe(1);
  });

  it('V04: a class list that cannot be read fails the key-class check instead of reporting every class missing', () => {
    writeConfig({ smokeTests: { testClasses: ['XtwoCalcTest'] }, deployment: { keyClasses: ['ExampleService'] } });
    const bad = path.join(dir, 'bad.json');
    fs.copyFileSync(path.join(FIXTURES, 'apex-run-test-no-org.json'), bad);

    const r = smoke([], { FAKE_METADATA_LIST: bad });

    expect(r.out).not.toContain('Key class missing: ExampleService');
    expect(r.out).toMatch(/\[FAIL\] Key class check - could not list Apex classes in target: .*No authorization information found/);
    expect(r.code).toBe(1);
  });

  it('V04: --dry-run names the engine and the classes and runs nothing', () => {
    writeConfig({ smokeTests: { testClasses: ['XtwoCalcTest'] }, deployment: { keyClasses: ['ExampleService'] } });

    const r = smoke(['--dry-run']);

    expect(sfCalls()).toEqual([]);
    expect(r.all).toContain('core/enhanced-test-runner.sh');
    expect(r.all).toContain('SFDT_TEST_CLASSES=XtwoCalcTest');
    expect(r.all).toContain('Dry-run complete');
    expect(r.code).toBe(0);
  });

  it('V04: a class name or an org that starts with a dash is refused before sf is called', () => {
    writeConfig({ smokeTests: { testClasses: ['--target-org=other'] } });
    expect(smoke().code).toBe(1);
    writeConfig({ smokeTests: { testClasses: ['XtwoCalcTest'] }, deployment: { keyClasses: ['ExampleService'] } });
    const r = smoke(['--org=--json']);
    expect(r.code).toBe(1);
    expect(r.all).toMatch(/starts with a dash/);
    expect(sfCalls()).toEqual([]);
  });

  it('V04: scripts/ops/smoke.sh still runs and says on stderr that sfdt smoke no longer uses it', () => {
    const clean = {};
    for (const [k, v] of Object.entries(process.env)) {
      if (!k.startsWith('SFDT_') && k !== 'SFDX_AUTH_URL') clean[k] = v;
    }
    const r = spawnSync('bash', [SMOKE_SCRIPT], {
      cwd: dir,
      encoding: 'utf8',
      env: {
        ...clean,
        PATH: `${bin}:${process.env.PATH}`,
        SF_LOG: path.join(dir, 'sf.log'),
        FAKE_TEST_RESULT: path.join(REAL, 'suite-passing.json'),
        FAKE_METADATA_LIST: path.join(FIXTURES, 'org-list-metadata-apexclass.json'),
        SFDT_NON_INTERACTIVE: 'true',
        SFDT_TARGET_ORG: 'target',
        SFDT_SMOKE_TESTS: 'XtwoCalcTest',
        SFDT_CONFIG_DIR: path.join(dir, '.sfdt'),
      },
    });

    expect(r.stderr).toMatch(/smoke\.sh is deprecated.*sfdt smoke/s);
    expect(r.stdout).toContain('[PASS] XtwoCalcTest.adds');
    expect(r.status).toBe(0);
  });
});
