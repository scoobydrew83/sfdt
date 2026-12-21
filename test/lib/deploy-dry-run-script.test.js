/**
 * SFDT_DRY_RUN=true in scripts/core/deployment-assistant.sh must never reach a deployment. These
 * tests run the real script against a temporary project with a fake `sf` on PATH that records
 * every call.
 *
 * The fake `sf project deploy validate` prints the Deploy ID and the line the installed
 * plugin-deploy-retrieve 4.4.7 prints on success (messages/deploy.metadata.validate.md,
 * info.SuccessfulValidation). That plugin's `project deploy validate` takes --source-dir as well
 * as --manifest (lib/commands/project/deploy/validate.js, EXACTLY_ONE_FLAGS). The job id is a
 * placeholder; no org is involved.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { spawnSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SCRIPT = path.join(ROOT, 'scripts', 'core', 'deployment-assistant.sh');
const JOB_ID = '0Af000000000001AAA';
const FIXTURES = path.join(ROOT, 'test', 'fixtures', 'sf-2.161.16');
// The installed CLI prints this line on stderr on every call, --json included (captured).
const UPDATE_WARNING = fs.readFileSync(path.join(FIXTURES, 'stderr-update-warning.txt'), 'utf8').trimEnd();
// `sf project deploy report --json` for a validation that ran tests, CAPTURED from a Developer
// Edition scratch org at API 68.0 and scrubbed: two classes, every line covered (100%).
const REPORT = path.join(FIXTURES, 'project-deploy-report-validated.json');

const hasJq = spawnSync('bash', ['-c', 'command -v jq'], { encoding: 'utf8' }).status === 0;
const suite = hasJq ? describe : describe.skip;

const FAKE_SF = `#!/usr/bin/env bash
echo "$*" >> "$SF_LOG"
if [ -n "\${FAKE_STDERR:-}" ]; then echo "$FAKE_STDERR" >&2; fi
case "$1 $2 $3" in
  "org display "*)
    echo '{"status":0,"result":{"username":"user@example.invalid","id":"00D000000000000AAA"}}'
    ;;
  "project deploy validate")
    echo "Deploy ID: ${JOB_ID}"
    echo "Successfully validated the deployment (${JOB_ID})."
    ;;
  "project deploy report")
    if [ -n "\${FAKE_TEXT_REPORT:-}" ] && [[ " $* " != *" --json "* ]]; then cat "$FAKE_TEXT_REPORT"
    elif [ -n "\${FAKE_REPORT:-}" ]; then cat "$FAKE_REPORT"; else
    echo '{"status":0,"result":{"details":{"runTestResult":{"codeCoverage":[{"numLocations":10,"numLocationsNotCovered":1}]}}}}'
    fi
    exit "\${FAKE_REPORT_EXIT:-0}"
    ;;
esac
exit 0
`;

suite('deployment-assistant.sh with SFDT_DRY_RUN=true', () => {
  let dir;
  let bin;

  const run = (env = {}, input = '') => {
    const clean = {};
    for (const [k, v] of Object.entries(process.env)) {
      if (!k.startsWith('SFDT_') && k !== 'SFDX_AUTH_URL') clean[k] = v;
    }
    return spawnSync('bash', [SCRIPT], {
      cwd: dir,
      encoding: 'utf8',
      input,
      timeout: 30000,
      env: { ...clean, PATH: `${bin}:${process.env.PATH}`, SF_LOG: path.join(dir, 'sf.log'), ...env },
    });
  };
  const sfCalls = () => {
    const f = path.join(dir, 'sf.log');
    return fs.existsSync(f) ? fs.readFileSync(f, 'utf8').trim().split('\n') : [];
  };

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sfdt-dry-run-'));
    bin = path.join(dir, 'bin');
    fs.mkdirSync(bin);
    fs.writeFileSync(path.join(bin, 'sf'), FAKE_SF, { mode: 0o755 });
    fs.mkdirSync(path.join(dir, 'force-app'));
    fs.mkdirSync(path.join(dir, 'manifest', 'release'), { recursive: true });
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('U002: a source-directory dry run validates the folder and never deploys it', () => {
    const res = run({
      SFDT_NON_INTERACTIVE: 'true',
      SFDT_TARGET_ORG: 'target',
      SFDT_DEPLOY_SOURCE_DIR: 'force-app',
      SFDT_DRY_RUN: 'true',
    });
    expect(res.status).toBe(0);
    const calls = sfCalls();
    expect(calls).toContain('project deploy validate --source-dir force-app --target-org target --test-level RunLocalTests');
    expect(calls.some((c) => /^project deploy (start|quick)/.test(c))).toBe(false);
    // No deployment happened, so no deployed-manifest snapshot is archived for rollback.
    expect(calls.some((c) => c.startsWith('project generate manifest'))).toBe(false);
    expect(fs.existsSync(path.join(dir, 'manifest', 'release', 'deployed'))).toBe(false);
    expect(res.stdout).toContain(`Validation Job ID: ${JOB_ID}`);
    expect(res.stdout).not.toMatch(/Source directory deploy complete/);
  });

  it('U002: coverage after a validation is read when sf prints a warning on stderr', () => {
    const res = run({
      SFDT_NON_INTERACTIVE: 'true',
      SFDT_TARGET_ORG: 'target',
      SFDT_DEPLOY_SOURCE_DIR: 'force-app',
      SFDT_DRY_RUN: 'true',
      FAKE_STDERR: UPDATE_WARNING,
      FAKE_REPORT: REPORT,
    });
    expect(res.status).toBe(0);
    expect(sfCalls()).toContain(`project deploy report --job-id ${JOB_ID} --target-org target --json`);
    expect(res.stdout).not.toContain('Could not parse code coverage');
    expect(res.stdout).not.toContain('coverage unverified');
    expect(res.stdout).toContain('Code coverage 100% meets requirement');
  });

  it('U002: a coverage figure below the threshold still fails the validation when sf warns on stderr', () => {
    const res = run({
      SFDT_NON_INTERACTIVE: 'true',
      SFDT_TARGET_ORG: 'target',
      SFDT_DEPLOY_SOURCE_DIR: 'force-app',
      SFDT_DRY_RUN: 'true',
      SFDT_COVERAGE_THRESHOLD: '95',
      FAKE_STDERR: UPDATE_WARNING,
    });
    // The default fake report covers 9 of 10 lines.
    expect(res.status).not.toBe(0);
    expect(res.stdout + res.stderr).toContain('Code coverage 90% is below required 95%');
  });

  it('U002: a deploy report that fails stops the run and shows what sf printed on stderr', () => {
    const res = run({
      SFDT_NON_INTERACTIVE: 'true',
      SFDT_TARGET_ORG: 'target',
      SFDT_DEPLOY_SOURCE_DIR: 'force-app',
      SFDT_DRY_RUN: 'true',
      FAKE_STDERR: 'sf: a line only on stderr',
      FAKE_REPORT_EXIT: '1',
    });
    expect(res.status).toBe(1);
    expect(res.stdout).toContain('sf project deploy report failed (exit 1)');
    expect(res.stderr).toContain('sf: a line only on stderr');
    expect(res.stdout).not.toMatch(/Code coverage \d+% meets requirement/);
  });

  // A report that is not one whole-number figure must go down the "Could not parse" path, never
  // print "Code Coverage: %" and pass the threshold check.
  const DRY_RUN_VALIDATION = {
    SFDT_NON_INTERACTIVE: 'true',
    SFDT_TARGET_ORG: 'target',
    SFDT_DEPLOY_SOURCE_DIR: 'force-app',
    SFDT_DRY_RUN: 'true',
  };
  const writeReport = (name, text) => {
    const file = path.join(dir, name);
    fs.writeFileSync(file, text);
    return file;
  };

  it('U002: an empty deploy report on stdout with a notice on stderr is not read as a coverage figure', () => {
    const res = run({ ...DRY_RUN_VALIDATION, FAKE_STDERR: UPDATE_WARNING, FAKE_REPORT: writeReport('empty.json', '') });
    expect(res.stdout).not.toMatch(/meets requirement/);
    expect(res.stdout).not.toMatch(/Code Coverage: .*%/);
    expect(res.stdout).toContain('Could not parse code coverage');
    expect(res.stderr).toContain(UPDATE_WARNING);
  });

  it('U002: two JSON documents on stdout are not read as a coverage figure', () => {
    const doc = fs.readFileSync(REPORT, 'utf8').trim();
    const res = run({ ...DRY_RUN_VALIDATION, FAKE_REPORT: writeReport('two.json', `${doc}\n${doc}\n`) });
    expect(res.stdout).not.toMatch(/meets requirement/);
    expect(res.stdout).toContain('Could not parse code coverage');
  });

  it('U002: a negative coverage figure is not read as one', () => {
    const report = '{"status":0,"result":{"details":{"runTestResult":{"codeCoverage":[{"numLocations":10,"numLocationsNotCovered":20}]}}}}';
    const res = run({ ...DRY_RUN_VALIDATION, FAKE_REPORT: writeReport('neg.json', report) });
    expect(res.stdout).not.toMatch(/meets requirement/);
    expect(res.stdout).not.toMatch(/Code coverage -/);
    expect(res.stdout).toContain('Could not parse code coverage');
  });

  it('U002: line counts sent as strings are still read', () => {
    // plugin-deploy-retrieve reads these with parseInt (lib/utils/coverage.js getCoverageNumbers).
    const report = '{"status":0,"result":{"details":{"runTestResult":{"codeCoverage":[{"numLocations":"10","numLocationsNotCovered":"1"}]}}}}';
    const res = run({ ...DRY_RUN_VALIDATION, FAKE_REPORT: writeReport('str.json', report) });
    expect(res.status).toBe(0);
    expect(res.stdout).toContain('Code coverage 90% meets requirement');
  });

  it('U002: a decimal coverage figure in the text report is kept, as its whole-number part', () => {
    const noCoverage = writeReport('none.json', '{"status":0,"result":{"details":{"runTestResult":{}}}}');
    const pass = run({
      ...DRY_RUN_VALIDATION,
      FAKE_REPORT: noCoverage,
      FAKE_TEXT_REPORT: writeReport('pass.txt', 'Code Coverage: 87.5%\n'),
    });
    expect(pass.status).toBe(0);
    expect(pass.stdout).toContain('Code coverage 87% meets requirement');
    const fail = run({
      ...DRY_RUN_VALIDATION,
      FAKE_REPORT: noCoverage,
      FAKE_TEXT_REPORT: writeReport('fail.txt', 'overall coverage was 74.9%\n'),
    });
    expect(fail.status).not.toBe(0);
    expect(fail.stdout + fail.stderr).toContain('Code coverage 74% is below required 75%');
  });

  // A figure over 100, or one too long for bash arithmetic, is no figure: it must take the
  // "Could not parse" path, never error inside a test and fall through to "meets requirement".
  const textReport = (name, text, env = {}) =>
    run({
      ...DRY_RUN_VALIDATION,
      FAKE_REPORT: writeReport('none.json', '{"status":0,"result":{"details":{"runTestResult":{}}}}'),
      FAKE_TEXT_REPORT: writeReport(name, text),
      ...env,
    });
  const jsonReport = (name, codeCoverage, env = {}) =>
    run({
      ...DRY_RUN_VALIDATION,
      FAKE_REPORT: writeReport(
        name,
        JSON.stringify({ status: 0, result: { details: { runTestResult: { codeCoverage } } } }),
      ),
      ...env,
    });

  it('U002: a coverage figure too long for a number is not read as one', () => {
    for (const figure of ['99999999999999999999', '9223372036854775808']) {
      const res = textReport('long.txt', `Coverage: ${figure}%\n`);
      const all = res.stdout + res.stderr;
      expect(all).not.toMatch(/meets requirement/);
      expect(all).not.toMatch(/integer expression expected/);
      expect(res.stdout).toContain('Could not parse code coverage');
    }
  });

  it('U002: a coverage figure over 100 in the text report is not read as one', () => {
    const res = textReport('over.txt', 'Coverage: 150%\n');
    expect(res.stdout).not.toMatch(/meets requirement/);
    expect(res.stdout).toContain('Could not parse code coverage');
  });

  it('U002: a JSON report that works out over 100% is not read as a coverage figure', () => {
    const res = jsonReport('over.json', [{ numLocations: 10, numLocationsNotCovered: -5 }]);
    expect(res.stdout).not.toMatch(/meets requirement/);
    expect(res.stdout).toContain('Could not parse code coverage');
    const huge = jsonReport('huge.json', [{ numLocations: 10, numLocationsNotCovered: -1000000000000000 }]);
    const all = huge.stdout + huge.stderr;
    expect(all).not.toMatch(/meets requirement/);
    expect(all).not.toMatch(/integer expression expected/);
    expect(huge.stdout).toContain('Could not parse code coverage');
  });

  it('U002: 100% and 08% are still read, as 100 and 8', () => {
    const full = textReport('full.txt', 'Coverage: 100%\n');
    expect(full.status).toBe(0);
    expect(full.stdout).toContain('Code coverage 100% meets requirement');
    const low = textReport('low.txt', 'Coverage: 08%\n');
    expect(low.status).not.toBe(0);
    expect(low.stdout + low.stderr).toContain('Code coverage 8% is below required 75%');
  });

  // SFDT_COVERAGE_THRESHOLD comes from deployment.coverageThreshold, which the schema lets be any
  // number from 0 to 100, so it can hold a decimal. It is compared rounded up (87.5 needs 88).
  it('U002: a decimal threshold of 87.5 is not met by 50% coverage', () => {
    const res = jsonReport('half.json', [{ numLocations: 10, numLocationsNotCovered: 5 }], {
      SFDT_COVERAGE_THRESHOLD: '87.5',
    });
    const all = res.stdout + res.stderr;
    expect(res.status).not.toBe(0);
    expect(all).not.toMatch(/meets requirement/);
    expect(all).not.toMatch(/integer expression expected/);
    expect(all).toContain('Code coverage 50% is below required 87.5%');
  });

  it('U002: a decimal threshold of 87.5 is met by 88% coverage', () => {
    const res = jsonReport('88.json', [{ numLocations: 100, numLocationsNotCovered: 12 }], {
      SFDT_COVERAGE_THRESHOLD: '87.5',
    });
    expect(res.status).toBe(0);
    expect(res.stdout).toContain('Code coverage 88% meets requirement (>=87.5%)');
  });

  it('U002: a decimal threshold of 87.5 is not met by 87% coverage', () => {
    const res = jsonReport('87.json', [{ numLocations: 100, numLocationsNotCovered: 13 }], {
      SFDT_COVERAGE_THRESHOLD: '87.5',
    });
    const all = res.stdout + res.stderr;
    expect(res.status).not.toBe(0);
    expect(all).not.toMatch(/meets requirement/);
    expect(all).toContain('Code coverage 87% is below required 87.5%');
  });

  it('U002: a threshold that is not a number fails the coverage check with a clear message', () => {
    const res = jsonReport('90.json', [{ numLocations: 10, numLocationsNotCovered: 1 }], {
      SFDT_COVERAGE_THRESHOLD: 'high',
    });
    const all = res.stdout + res.stderr;
    expect(res.status).not.toBe(0);
    expect(all).not.toMatch(/meets requirement/);
    expect(all).not.toMatch(/integer expression expected/);
    expect(all).toContain("Coverage threshold 'high' (SFDT_COVERAGE_THRESHOLD) is not a number");
  });

  // A figure is read only from line counts that are whole numbers from 0 up, with no class
  // reporting more uncovered lines than it has, and only when it lands from 0 to 100 as it is:
  // nothing over 100 is pulled down to 100, and no bad count is offset by another class.
  const noFigure = (res) => {
    const all = res.stdout + res.stderr;
    expect(all).not.toMatch(/meets requirement/);
    expect(all).not.toMatch(/integer expression expected/);
    expect(res.stdout).toContain('Could not parse code coverage');
  };
  const summaryReport = (name, counts) =>
    run({
      ...DRY_RUN_VALIDATION,
      FAKE_REPORT: writeReport(
        name,
        JSON.stringify({ status: 0, result: { details: { runTestResult: { codeCoverage: [], ...counts } } } }),
      ),
    });

  it('U002: a JSON report with a negative uncovered count is not read as a coverage figure', () => {
    noFigure(jsonReport('neg1.json', [{ numLocations: 1000, numLocationsNotCovered: -1 }]));
    noFigure(jsonReport('negfrac.json', [{ numLocations: 10, numLocationsNotCovered: -0.05 }]));
    noFigure(summaryReport('negsum.json', { numLocations: 1000, numLocationsNotCovered: -1 }));
  });

  it('U002: a negative uncovered count sent as a string is not read as a coverage figure', () => {
    noFigure(jsonReport('negstr.json', [{ numLocations: '1000', numLocationsNotCovered: '-1' }]));
    noFigure(summaryReport('negsumstr.json', { numLocations: '1000', numLocationsNotCovered: '-1' }));
  });

  it('U002: a text coverage figure just over 100 is not read as 100', () => {
    noFigure(textReport('100.5.txt', 'Coverage: 100.5%\n'));
    noFigure(textReport('100.99.txt', 'Code Coverage: 100.99%\n'));
    noFigure(textReport('100.01.txt', 'overall coverage was 100.01%\n'));
  });

  it('U002: a JSON report with a null or missing uncovered count is not read as a coverage figure', () => {
    noFigure(jsonReport('null.json', [{ numLocations: 10, numLocationsNotCovered: null }]));
    noFigure(jsonReport('missing.json', [{ numLocations: 10 }]));
    noFigure(
      jsonReport('onenull.json', [
        { numLocations: 10, numLocationsNotCovered: 1 },
        { numLocations: 10, numLocationsNotCovered: null },
      ]),
    );
    noFigure(summaryReport('nullsum.json', { numLocations: 10, numLocationsNotCovered: null }));
    noFigure(summaryReport('missingsum.json', { numLocations: 10 }));
  });

  it('U002: a negative uncovered count in one class is not offset by another class', () => {
    noFigure(
      jsonReport('offset.json', [
        { numLocations: 10, numLocationsNotCovered: -20 },
        { numLocations: 10, numLocationsNotCovered: 30 },
      ]),
    );
  });

  it('U002: a class with more uncovered lines than lines is not offset by another class', () => {
    noFigure(
      jsonReport('overclass.json', [
        { numLocations: 10, numLocationsNotCovered: 15 },
        { numLocations: 100, numLocationsNotCovered: 0 },
      ]),
    );
  });

  it('U002: a fractional or non-numeric line count is not read as a coverage figure', () => {
    noFigure(jsonReport('frac.json', [{ numLocations: 10.5, numLocationsNotCovered: 0 }]));
    noFigure(jsonReport('fracnc.json', [{ numLocations: 10, numLocationsNotCovered: 0.5 }]));
    noFigure(jsonReport('word.json', [{ numLocations: 10, numLocationsNotCovered: 'none' }]));
    noFigure(jsonReport('bool.json', [{ numLocations: 10, numLocationsNotCovered: false }]));
  });

  it('U002: a text figure with a minus sign, or run into other characters, is not read as one', () => {
    noFigure(textReport('minus.txt', 'overall coverage was -80%\n'));
    noFigure(textReport('minus2.txt', '-80% coverage\n'));
    noFigure(textReport('comma.txt', 'overall coverage 1,100%\n'));
    noFigure(textReport('exp.txt', 'overall coverage 5e100%\n'));
  });

  it('U002: a normal multi-class report, the captured report, 100.0% and string counts are still read', () => {
    const multi = jsonReport('multi.json', [
      { numLocations: 10, numLocationsNotCovered: 1 },
      { numLocations: 30, numLocationsNotCovered: 9 },
      { numLocations: 0, numLocationsNotCovered: 0 },
    ]);
    expect(multi.status).toBe(0);
    expect(multi.stdout).toContain('Code coverage 75% meets requirement');
    const captured = run({ ...DRY_RUN_VALIDATION, FAKE_REPORT: REPORT });
    expect(captured.status).toBe(0);
    expect(captured.stdout).toContain('Code coverage 100% meets requirement');
    for (const text of ['Coverage: 100.0%\n', 'Code Coverage: 100.00%\n']) {
      const full = textReport('full.txt', text);
      expect(full.status).toBe(0);
      expect(full.stdout).toContain('Code coverage 100% meets requirement');
    }
    const strings = jsonReport('strs.json', [
      { numLocations: '40', numLocationsNotCovered: '10' },
      { numLocations: 60, numLocationsNotCovered: '0' },
    ]);
    expect(strings.status).toBe(0);
    expect(strings.stdout).toContain('Code coverage 90% meets requirement');
    const summary = summaryReport('sum.json', { numLocations: '40', numLocationsNotCovered: 4 });
    expect(summary.status).toBe(0);
    expect(summary.stdout).toContain('Code coverage 90% meets requirement');
  });

  it('U002: the source-directory dry run passes the requested tests to the validation', () => {
    run({
      SFDT_NON_INTERACTIVE: 'true',
      SFDT_TARGET_ORG: 'target',
      SFDT_DEPLOY_SOURCE_DIR: 'force-app',
      SFDT_DRY_RUN: 'true',
      SFDT_TEST_LEVEL: 'RunSpecifiedTests',
      SFDT_SPECIFIED_TESTS: 'ExampleTest OtherTest',
    });
    expect(sfCalls()).toContain(
      'project deploy validate --source-dir force-app --target-org target --test-level RunSpecifiedTests --tests ExampleTest --tests OtherTest',
    );
  });

  it('U002: without a dry run the source directory is still deployed', () => {
    const res = run({ SFDT_NON_INTERACTIVE: 'true', SFDT_TARGET_ORG: 'target', SFDT_DEPLOY_SOURCE_DIR: 'force-app' });
    expect(res.status).toBe(0);
    expect(sfCalls()).toContain('project deploy start --source-dir force-app --target-org target --test-level RunLocalTests');
  });

  // One rule for SFDT_DRY_RUN (scripts/lib/dry-run.sh): true, 1 and yes are a dry run, false, 0, no
  // and unset are not, and any other value stops the script before it calls sf.
  const SOURCE_DIR_RUN = { SFDT_NON_INTERACTIVE: 'true', SFDT_TARGET_ORG: 'target', SFDT_DEPLOY_SOURCE_DIR: 'force-app' };
  const writeManifest = () =>
    fs.writeFileSync(
      path.join(dir, 'manifest', 'release', 'rl-1.0.0-package.xml'),
      '<?xml version="1.0" encoding="UTF-8"?>\n<Package xmlns="http://soap.sforce.com/2006/04/metadata"><version>66.0</version></Package>\n',
    );

  it('U002: SFDT_DRY_RUN=TRUE, 1 or yes is a dry run too: the folder is validated, never deployed', () => {
    for (const value of ['TRUE', 'True', '1', 'yes', 'YES', ' true ', 'true\r']) {
      fs.rmSync(path.join(dir, 'sf.log'), { force: true });
      const res = run({ ...SOURCE_DIR_RUN, SFDT_DRY_RUN: value });
      const calls = sfCalls();
      expect(res.status, `SFDT_DRY_RUN=${JSON.stringify(value)}`).toBe(0);
      expect(calls, `SFDT_DRY_RUN=${JSON.stringify(value)}`).toContain(
        'project deploy validate --source-dir force-app --target-org target --test-level RunLocalTests',
      );
      expect(calls.some((c) => /^project deploy (start|quick)/.test(c)), `SFDT_DRY_RUN=${JSON.stringify(value)}`).toBe(false);
    }
  });

  it('U002: SFDT_DRY_RUN=TRUE or 1 validates the manifest of a non-interactive run and archives nothing', () => {
    writeManifest();
    for (const value of ['TRUE', '1']) {
      fs.rmSync(path.join(dir, 'sf.log'), { force: true });
      const res = run({ SFDT_NON_INTERACTIVE: 'true', SFDT_TARGET_ORG: 'target', SFDT_DRY_RUN: value });
      const calls = sfCalls();
      expect(res.status, res.stdout + res.stderr).toBe(0);
      expect(calls.some((c) => c.startsWith('project deploy validate --manifest ')), `SFDT_DRY_RUN=${value}`).toBe(true);
      expect(calls.some((c) => /^project deploy (start|quick)/.test(c)), `SFDT_DRY_RUN=${value}`).toBe(false);
      expect(fs.existsSync(path.join(dir, 'manifest', 'release', 'deployed'))).toBe(false);
    }
  });

  it('U002: an unrecognised SFDT_DRY_RUN value stops before any sf call, in every flow', () => {
    writeManifest();
    const flows = [
      [SOURCE_DIR_RUN, ''],
      [{ SFDT_NON_INTERACTIVE: 'true', SFDT_TARGET_ORG: 'target' }, ''],
      [{ SFDT_NON_INTERACTIVE: 'true', SFDT_TARGET_ORG: 'target', SFDT_VALIDATION_JOB_ID: JOB_ID }, ''],
      [{ SFDT_TARGET_ORG: 'target' }, '2\n'], // the interactive menu, "Full Deployment (No Validation)"
    ];
    for (const value of ['maybe', 'ture', 'on', '2', 'dry-run', 'true false']) {
      for (const [env, input] of flows) {
        fs.rmSync(path.join(dir, 'sf.log'), { force: true });
        const res = run({ ...env, SFDT_DRY_RUN: value }, input);
        const label = `SFDT_DRY_RUN=${value} with ${Object.keys(env).join(',')}`;
        expect(res.status, label).not.toBe(0);
        expect(sfCalls(), label).toEqual([]);
        expect(res.stderr, label).toMatch(/SFDT_DRY_RUN/);
        expect(res.stderr, label).toContain(value);
        expect(res.stderr, label).toMatch(/not recognised/);
        expect(fs.existsSync(path.join(dir, 'manifest', 'release', 'deployed')), label).toBe(false);
      }
    }
  });

  it('U002: SFDT_DRY_RUN=false, FALSE, 0, no or empty is not a dry run: the source directory is deployed', () => {
    for (const value of ['false', 'FALSE', '0', 'no', 'No', '']) {
      fs.rmSync(path.join(dir, 'sf.log'), { force: true });
      const res = run({ ...SOURCE_DIR_RUN, SFDT_DRY_RUN: value });
      expect(res.status, `SFDT_DRY_RUN=${JSON.stringify(value)}`).toBe(0);
      expect(sfCalls(), `SFDT_DRY_RUN=${JSON.stringify(value)}`).toContain(
        'project deploy start --source-dir force-app --target-org target --test-level RunLocalTests',
      );
    }
  });

  it('U002: the interactive menu refuses to run under a dry run instead of offering deployments', () => {
    // "2" would pick "Full Deployment (No Validation)".
    const res = run({ SFDT_DRY_RUN: 'true', SFDT_TARGET_ORG: 'target' }, '2\n');
    expect(res.status).not.toBe(0);
    expect(res.stdout + res.stderr).toMatch(/SFDT_DRY_RUN=true/);
    expect(sfCalls().some((c) => /^project deploy (start|quick)/.test(c))).toBe(false);
  });
});
