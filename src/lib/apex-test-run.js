import { readLatestApexRun } from './pr-summary.js';
import { runScriptCaptured, failure } from './script-json.js';

/** Runners whose results sfdt does not read, so `--json` cannot return them. */
const NO_JSON = [
  ['logic', '--logic'],
  ['lwc', '--lwc'],
  ['dryRun', '--dry-run'],
];

export const APEX_TEST_LEVELS = ['RunLocalTests', 'RunAllTestsInOrg', 'RunSpecifiedTests'];
export const DEFAULT_TEST_COVERAGE_THRESHOLD = 75;

const SELECTORS = [
  ['classNames', '--class-names', 'SFDT_TEST_CLASSES'],
  ['suiteNames', '--suite-names', 'SFDT_TEST_SUITES'],
  ['tests', '--tests', 'SFDT_TEST_METHODS'],
];

function refuseDash(flag, value) {
  if (String(value).startsWith('-')) {
    throw new Error(`The ${flag} value "${value}" starts with a dash, so sf would read it as a flag.`);
  }
}

function namesOf(flag, value) {
  const names = typeof value === 'string' ? value.split(',').map((s) => s.trim()).filter(Boolean) : [];
  for (const name of names) refuseDash(flag, name);
  return names.join(',');
}

export function apexTestEnv(options = {}) {
  const named = SELECTORS.map(([key, flag, variable]) => ({ flag, variable, list: namesOf(flag, options[key]) })).filter((s) => s.list);
  if (named.length > 1) {
    throw new Error(`${named.map((s) => s.flag).join(' and ')} cannot be combined: sf apex run test takes one of them.`);
  }
  const level = options.testLevel;
  if (level !== undefined && !APEX_TEST_LEVELS.includes(level)) {
    throw new Error(`--test-level must be one of ${APEX_TEST_LEVELS.join(', ')} (got "${level}").`);
  }
  const [selected] = named;
  if (selected && level && level !== 'RunSpecifiedTests') {
    throw new Error(`--test-level ${level} runs every test and ${selected.flag} names some: give one of the two.`);
  }
  if (options.org) refuseDash('--org', options.org);
  return {
    ...(selected
      ? { ...Object.fromEntries(SELECTORS.map(([, , variable]) => [variable, ''])), [selected.variable]: selected.list, SFDT_TEST_LEVEL: 'RunSpecifiedTests' }
      : level
        ? { SFDT_TEST_LEVEL: level }
        : {}),
    ...(options.org ? { SFDT_TARGET_ORG: options.org } : {}),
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
  const env = apexTestEnv(options);
  const org = options.org || process.env.SFDT_TARGET_ORG || config.defaultOrg || null;
  // GUARD(test: test/lib/apex-test-run.test.js::accepts result files a few milliseconds older than the start): file system clocks lag behind Date.now
  const since = Date.now() - 50;
  const run = await runScriptCaptured('core/enhanced-test-runner.sh', config, {
    env,
  });
  const read = await readLatestApexRun(config, { since });

  const files = read?.batches ?? 0;
  const unreadable = read?.unreadable ?? [];
  if (!read || unreadable.length === files) {
    throw failure('The Apex tests did not run, or their results could not be read. See data.output.', {
      data: { org, exitCode: run.exitCode, output: run.output },
    });
  }
  const threshold = Number(config.testConfig?.coverageThreshold ?? DEFAULT_TEST_COVERAGE_THRESHOLD);
  const result = {
    org,
    passed: read.passed,
    failed: read.failed,
    skipped: read.skipped,
    failures: read.failures,
    // GUARD(test: test/lib/apex-test-run.test.js::does not report org-wide coverage as the coverage of the run): a batch's coverage is not the run's coverage
    coverage: { testRun: read.testRunCoverage, orgWide: read.orgWideCoverage, threshold, belowThreshold: read.testRunCoverage === null ? null : read.testRunCoverage < threshold },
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
