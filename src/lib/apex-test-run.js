import { readLatestApexRun } from './pr-summary.js';
import { runScriptCaptured, failure } from './script-json.js';

/** Runners whose results sfdt does not read, so `--json` cannot return them. */
const NO_JSON = [
  ['logic', '--logic'],
  ['lwc', '--lwc'],
  ['dryRun', '--dry-run'],
];

/**
 * The environment of one Apex run. `--class-names` runs a subset (e.g. from the
 * VS Code "Run this test class" CodeLens). It overrides the configured classes
 * for this run and forces RunSpecifiedTests: a configured RunLocalTests or
 * RunAllTestsInOrg sends the runner down its whole-org shortcut, which ignores
 * the class list. `--org` is the org the tests run in.
 */
export function apexTestEnv({ classNames, org } = {}) {
  const list =
    typeof classNames === 'string'
      ? classNames.split(',').map((s) => s.trim()).filter(Boolean).join(',')
      : '';
  return {
    ...(list ? { SFDT_TEST_CLASSES: list, SFDT_TEST_LEVEL: 'RunSpecifiedTests' } : {}),
    ...(org ? { SFDT_TARGET_ORG: org } : {}),
  };
}

/**
 * `sfdt test --json`: run the Apex tests and return counts, failures and
 * coverage, read from the result files this run wrote.
 *
 * @throws an error with `data` when a test failed, no test ran, or the results
 *   could not be read (`data.output` then holds what the run printed)
 */
export async function runApexTestsJson(config, options) {
  const unsupported = NO_JSON.filter(([k]) => options[k]).map(([, flag]) => flag);
  if (unsupported.length) {
    throw new Error(`--json is not supported with ${unsupported.join(', ')}: it returns the result of the Apex test runner only.`);
  }
  const org = options.org || process.env.SFDT_TARGET_ORG || config.defaultOrg || null;
  // GUARD(test: test/lib/apex-test-run.test.js::accepts result files a few milliseconds older than the start): file system clocks lag behind Date.now
  const since = Date.now() - 50;
  const run = await runScriptCaptured('core/enhanced-test-runner.sh', config, {
    env: apexTestEnv({ classNames: options.classNames, org: options.org }),
  });
  const read = await readLatestApexRun(config, { since });

  const files = read?.batches ?? 0;
  const unreadable = read?.unreadable ?? [];
  if (!read || unreadable.length === files) {
    throw failure('The Apex tests did not run, or their results could not be read. See data.output.', {
      data: { org, exitCode: run.exitCode, output: run.output },
    });
  }
  const result = {
    org,
    passed: read.passed,
    failed: read.failed,
    skipped: read.skipped,
    failures: read.failures,
    // GUARD(test: test/lib/apex-test-run.test.js::does not report org-wide coverage as the coverage of the run): a batch's coverage is not the run's coverage
    coverage: { testRun: read.testRunCoverage, orgWide: read.orgWideCoverage },
  };
  const fail = (message) => {
    throw failure(message, { data: { ...result, exitCode: run.exitCode, output: run.output } });
  };
  if (unreadable.length) {
    result.unreadable = unreadable;
    fail(`${unreadable.length} of ${files} result files could not be read, so the counts are incomplete.`);
  }
  const total = result.passed + result.failed;
  if (result.failed > 0) fail(`${result.failed} of ${total} Apex tests failed.`);
  if (total === 0) fail('No Apex tests ran.');
  if (run.exitCode !== 0) fail(`The test run ended with exit code ${run.exitCode} although no test failed.`);
  return result;
}
