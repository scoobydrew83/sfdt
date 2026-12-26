import { stripVTControlCharacters } from 'util';
import { parseSfdtLogLines } from './log-writer.js';
import { checkDeployAdvisories } from './deploy-advisories.js';
import { runScriptCaptured, failure } from './script-json.js';

const count = (checks, status) => checks.filter((c) => c.status === status).length;
const label = (c) => (c.message ? `${c.name}: ${c.message}` : c.name);

/**
 * Run scripts/ops/preflight.sh and return its checks. Does not throw for a NO-GO.
 * `org` is where its Apex tests run; without it the script reads an exported
 * SFDT_TARGET_ORG, or else defaultOrg.
 */
export async function runPreflightChecks(config, { strict = false, org } = {}) {
  const run = await runScriptCaptured('ops/preflight.sh', config, {
    env: {
      ...(strict ? { SFDT_PREFLIGHT_STRICT: 'true' } : {}),
      ...(org ? { SFDT_TARGET_ORG: org } : {}),
    },
  });
  const { checks } = parseSfdtLogLines(stripVTControlCharacters(run.raw).split(/\r?\n/));
  return {
    passed: run.exitCode === 0,
    strict,
    counts: { pass: count(checks, 'PASS'), fail: count(checks, 'FAIL'), warn: count(checks, 'WARN') },
    checks,
    output: run.output,
    exitCode: run.exitCode,
  };
}

/**
 * `sfdt preflight --json`: the checks and the advisory gate as one result.
 *
 * @returns {Promise<{result:object, warnings:string[]}>}
 * @throws an error with `data` (the same fields) for a NO-GO
 */
export async function runPreflightJson(config, { strict, deployResult } = {}) {
  const { output, exitCode, ...run } = await runPreflightChecks(config, { strict: !!strict });
  const warnings = run.checks.filter((c) => c.status === 'WARN').map(label);
  if (!run.passed) {
    const blocking = run.checks.filter((c) => c.status === 'FAIL' || (run.strict && c.status === 'WARN'));
    const why = blocking.length ? blocking.map(label).join('; ') : `the script ended with exit code ${exitCode}`;
    throw failure(`Preflight: NO-GO. ${why}`, { data: { ...run, output }, warnings });
  }
  // GUARD(test: test/lib/preflight-run.test.js::a script that succeeds without one readable check is not a pass): no readable check is not a pass
  if (!run.checks.length) {
    throw failure('Preflight: the checks could not be read from its output.', { data: { ...run, passed: false, output }, warnings });
  }
  const gate = await checkDeployAdvisories(config, { file: deployResult });
  if (gate.warning) warnings.push(gate.warning);
  const advisories = gate.checked ? { failed: gate.failed, advisories: gate.advisories, blocking: gate.blocking } : null;
  if (gate.failed) {
    throw failure(`Preflight: NO-GO. ${gate.message}`, { data: { ...run, passed: false, advisories }, warnings });
  }
  return { result: { ...run, advisories }, warnings };
}
