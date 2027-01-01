import path from 'path';
import chalk from 'chalk';
import inquirer from 'inquirer';
import { execa } from './exec.js';
import { print } from './output.js';
import { runScript } from './script-runner.js';
import { apexTestEnv } from './apex-test-run.js';
import { isNonInteractive } from './non-interactive.js';
import { listOrgs } from './org-list.js';
import { recordRun } from './run-history.js';

const TEST_ENGINE = 'core/enhanced-test-runner.sh';
const SMOKE_LOG_DIR = 'smoke';
const SMOKE_WAIT_MINUTES = '30';

const logDirOf = (config) => config.logDir ?? path.join(config._projectRoot ?? process.cwd(), 'logs');
// GUARD(test: test/lib/smoke.test.js::U040: a smoke run is not the latest Apex test run: its result goes to logs/smoke/test-results and every reader of logs/test-results still sees the run of sfdt test): the newest file under logs/test-results is the test run that sfdt pr comment, the quality gate and the dashboard report
const withSmokeLogDir = (config) => ({ ...config, logDir: path.join(logDirOf(config), SMOKE_LOG_DIR) });

const namesOf = (value) =>
  (Array.isArray(value) ? value : String(value ?? '').split(','))
    .map((name) => String(name).trim())
    .filter(Boolean);

export function smokeTestClasses(config) {
  // GUARD(test: test/lib/smoke.test.js::V04: an exported SFDT_SMOKE_TESTS wins over smokeTests.testClasses): pipelines choose the smoke classes of one run with this variable
  return namesOf(process.env.SFDT_SMOKE_TESTS || config.smokeTests?.testClasses);
}

function lastJsonLine(text) {
  const lines = String(text ?? '').split('\n');
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i].trim();
    if (!line.startsWith('{')) continue;
    try {
      return JSON.parse(line);
    } catch {
      continue;
    }
  }
  return null;
}

async function runTestEngine(config, env) {
  try {
    const res = await runScript(TEST_ENGINE, withSmokeLogDir(config), {
      cwd: config._projectRoot,
      captureStdout: true,
      env: { ...env, SFDT_NON_INTERACTIVE: 'true', SFDT_TEST_COVERAGE: 'false', SFDT_TEST_WAIT_MINUTES: SMOKE_WAIT_MINUTES },
    });
    return lastJsonLine(res.stdout);
  } catch (err) {
    if (!Number.isInteger(err.exitCode)) throw err;
    return lastJsonLine(err.stdout);
  }
}

function testResults(reply) {
  const tests = reply?.result?.tests;
  if (!Array.isArray(tests) || tests.length === 0) {
    return [{ status: 'FAIL', check: 'Smoke test execution', detail: `sf apex run test returned no test results${reply?.message ? `: ${String(reply.message).replace(/\s+/g, ' ')}` : ''}` }];
  }
  return tests.map((test) => {
    const check = test.FullName ?? `${test.ApexClass?.Name ?? '?'}.${test.MethodName ?? '?'}`;
    if (test.Outcome === 'Pass') return { status: 'PASS', check };
    return { status: 'FAIL', check, detail: String(test.Message || `Outcome ${test.Outcome ?? 'Unknown'}`).replace(/[\t\n\r]+/g, ' ') };
  });
}

function wholeOrgResult(reply) {
  const summary = reply?.result?.summary;
  if (!summary?.outcome) {
    return { status: 'FAIL', check: 'RunLocalTests', detail: `Test run command failed${reply?.message ? `: ${reply.message}` : ''}` };
  }
  const counts = `${summary.passing ?? 0} passed, ${summary.failing ?? 0} failed`;
  return summary.outcome === 'Passed'
    ? { status: 'PASS', check: 'RunLocalTests', detail: counts }
    : { status: 'FAIL', check: 'RunLocalTests', detail: `outcome: ${summary.outcome}, ${counts}` };
}

async function keyClassResults(config, org) {
  const keyClasses = namesOf(config.deployment?.keyClasses);
  if (!keyClasses.length) return [];
  print.step('Verifying key classes exist in org...');
  let res;
  try {
    res = await execa('sf', ['org', 'list', 'metadata', '--metadata-type', 'ApexClass', '--target-org', org, '--json'], {
      cwd: config._projectRoot,
      reject: false,
    });
  } catch (err) {
    res = { exitCode: 1, stdout: '', stderr: err.message };
  }
  let reply = null;
  try {
    reply = JSON.parse(res.stdout);
  } catch {
    reply = null;
  }
  const listed = reply?.result;
  // GUARD(test: test/lib/smoke.test.js::V04: a class list that cannot be read fails the key-class check instead of reporting every class missing): a list that could not be read would report every key class as missing
  if (res.exitCode !== 0 || !listed || typeof listed !== 'object') {
    if (res.stderr) console.error(res.stderr);
    return [{ status: 'FAIL', check: 'Key class check', detail: `could not list Apex classes in ${org}${reply?.message ? `: ${String(reply.message).replace(/\s+/g, ' ')}` : ''}` }];
  }
  const inOrg = new Set([listed].flat().map((entry) => entry?.fullName));
  return keyClasses.map((name) => (inOrg.has(name) ? { status: 'PASS', check: `Key class exists: ${name}` } : { status: 'FAIL', check: `Key class missing: ${name}` }));
}

async function resolveOrg(config, options) {
  const org = options.org || config.defaultOrg;
  if (org) return org;
  if (isNonInteractive()) throw new Error('No target org specified: pass --org <alias> or set defaultOrg in .sfdt/config.json.');
  print.info('No target org set. Available orgs:');
  for (const known of await listOrgs({ cwd: config._projectRoot }).catch(() => [])) {
    if (known.alias) console.log(`  ${known.alias}`);
  }
  const { alias } = await inquirer.prompt([{ type: 'input', name: 'alias', message: 'Enter target org alias:' }]);
  if (!String(alias ?? '').trim()) throw new Error('No target org specified. Aborting.');
  return String(alias).trim();
}

const RESULT_LINES = {
  PASS: (text) => chalk.green(`✓ [PASS] ${text}`),
  FAIL: (text) => chalk.red(`✗ [FAIL] ${text}`),
  SKIP: (text) => chalk.yellow(`! [SKIP] ${text}`),
};

function printSummary(results) {
  const count = (status) => results.filter((r) => r.status === status).length;
  print.header('Smoke Test Summary');
  for (const r of results) console.log(RESULT_LINES[r.status](`${r.check}${r.detail ? ` - ${r.detail}` : ''}`));
  console.log('');
  console.log(`  Passed: ${count('PASS')}  |  Failed: ${count('FAIL')}${count('SKIP') ? `  |  Skipped: ${count('SKIP')}` : ''}`);
  console.log('');
  return { passed: count('PASS'), failed: count('FAIL'), skipped: count('SKIP') };
}

export async function runSmoke(config, options = {}) {
  const started = Date.now();
  const org = await resolveOrg(config, options);
  const classes = smokeTestClasses(config);
  const env = apexTestEnv({ org, ...(classes.length ? { classNames: classes.join(',') } : {}) });
  print.info(`Target org: ${org}`);

  if (options.dryRun) {
    if (classes.length) await runScript(TEST_ENGINE, withSmokeLogDir(config), { cwd: config._projectRoot, env: { ...env, SFDT_TEST_WAIT_MINUTES: SMOKE_WAIT_MINUTES }, dryRun: true });
    else print.info('[dry-run] No smoke test classes configured: the smoke tests would be reported as SKIPPED.');
    const keyClasses = namesOf(config.deployment?.keyClasses);
    if (keyClasses.length) print.info(`[dry-run] Key classes that would be looked up in ${org}: ${keyClasses.join(', ')}`);
    return { status: 'dry-run', org, results: [] };
  }

  const results = [];
  if (classes.length) {
    print.step(`Running smoke tests: ${classes.join(',')}`);
    results.push(...testResults(await runTestEngine(config, env)));
  } else {
    print.warning('No smoke test classes configured.');
    print.info('Set SFDT_SMOKE_TESTS env var or add testClasses to smokeTests in config.');
    const fallback =
      !isNonInteractive() &&
      (await inquirer.prompt([{ type: 'confirm', name: 'run', message: 'Run RunLocalTests as fallback?', default: false }])).run;
    if (fallback) {
      print.step(`Running RunLocalTests on ${org}...`);
      results.push(wholeOrgResult(await runTestEngine(config, apexTestEnv({ org, testLevel: 'RunLocalTests' }))));
    } else {
      // GUARD(test: test/lib/smoke.test.js::U039: with no smoke classes and no terminal the result is SKIPPED, never passed; the exit code stays 0 and the run is recorded as skipped): a run that tested nothing must not read as passed
      results.push({ status: 'SKIP', check: 'Smoke tests', detail: 'no smoke test classes configured, so no test ran' });
    }
  }
  results.push(...(await keyClassResults(config, org)));

  const counts = printSummary(results);
  const status = counts.failed > 0 ? 'failed' : results[0].status === 'SKIP' ? 'skipped' : 'passed';
  if (status === 'failed') console.log(chalk.red(`✗ SMOKE TESTS: FAILED (${counts.failed} failure(s))`));
  else if (status === 'skipped') console.log(chalk.yellow('! SMOKE TESTS: SKIPPED (no smoke test ran)'));
  else console.log(chalk.green('✓ SMOKE TESTS: ALL PASSED'));

  await recordRun(logDirOf(config), {
    type: 'smoke',
    org,
    exitCode: status === 'failed' ? 1 : 0,
    durationMs: Date.now() - started,
    status: { failed: 'fail', skipped: 'skipped', passed: 'pass' }[status],
    summary: counts,
  });
  return { status, org, results, ...counts };
}
