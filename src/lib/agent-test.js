/**
 * Builder and grader for `sf agent test run` — Salesforce's Agentforce agent
 * test runner. Runs an agent test (an `AiEvaluationDefinition`) in an org and,
 * with `--wait`, blocks for the result. Kept as pure, unit-testable functions;
 * the `agent-test` command wires them to execa.
 *
 * The gate grades from the parsed result, never from the exit code alone: the
 * installed plugin-agent (2.4.1, lib/commands/agent/test/run.js) exits 1 only
 * for legacy test cases whose status is ERROR, so assertion failures exit 0,
 * and a run still going when `--wait` ends returns `{ status: 'IN_PROGRESS',
 * runId }`, also with exit 0.
 *
 * @see https://developer.salesforce.com/docs/atlas.en-us.sfdx_cli_reference.meta/sfdx_cli_reference/cli_reference_agent_test_run_unified.htm
 */

/**
 * Build the argv (after `sf`) for an agent test run.
 *
 * @param {object} opts - parsed command options (`spec`, `wait`).
 * @param {string} org - resolved target-org alias (required).
 * @returns {string[]} argv to pass to `execa('sf', argv)`.
 * @throws {Error} when no org is resolved or no test spec is given.
 */
export function buildAgentTestArgs(opts = {}, org) {
  if (!org) {
    throw new Error('No org specified — pass --org <alias> or set defaultOrg in .sfdt/config.json');
  }
  if (!opts.spec) {
    throw new Error('--spec <apiName> is required (the AiEvaluationDefinition / agent test API name)');
  }
  // `sf agent test run` is async by default; `--wait <minutes>` is what makes the
  // command block for the result, which is the only reason it works as a CI gate.
  // A wait of 0 (or negative) returns immediately after the eval is *enqueued*,
  // so `sf` would exit 0 before any test runs — silently defeating the gate.
  // Reject anything below 1 minute rather than let a green-by-default slip through.
  let wait = '30';
  if (opts.wait != null && opts.wait !== '') {
    const minutes = Number(opts.wait);
    if (!Number.isInteger(minutes) || minutes < 1) {
      throw new Error(
        `--wait must be a whole number of minutes >= 1 (got "${opts.wait}"). ` +
          'A wait of 0 returns before the agent test completes and would defeat the CI gate.',
      );
    }
    wait = String(minutes);
  }
  return ['agent', 'test', 'run', '--api-name', opts.spec, '--target-org', org, '--wait', wait, '--json'];
}

/** Pass rate a run must reach when `--threshold` is not given: every test case. */
export const DEFAULT_THRESHOLD = 100;

/**
 * Validate a `--threshold <percent>` option. Returns the numeric threshold, or
 * `null` when unset (the caller then grades against DEFAULT_THRESHOLD). Throws
 * on garbage.
 *
 * @param {string|number|undefined} raw
 * @returns {number|null}
 */
export function parseThreshold(raw) {
  if (raw == null || raw === '') return null;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0 || n > 100) {
    throw new Error(`--threshold must be a percentage between 0 and 100 (got "${raw}")`);
  }
  return n;
}

// A scorer's response is a JSON string like '{"status":"PASS",...}' (new
// "Agentforce Studio" shape). Parse it defensively — an unparseable scorer
// counts as not-passing rather than crashing the gate.
function scorerStatus(raw) {
  try {
    return JSON.parse(raw)?.status;
  } catch {
    return undefined;
  }
}

// sf compares scorer statuses case-insensitively (isPassStatus in the plugin).
const isPass = (status) => typeof status === 'string' && status.toUpperCase() === 'PASS';

// sf reports the latency metric as a value with no threshold: it "will never fail"
// (plugin-agent lib/handleTestResults.js), so it does not fail a case here either.
const NEVER_FAILS = new Set(['output_latency_milliseconds']);

// A test case passes when every one of its results passes. Handles both shapes
// the sf plugin emits (mirrors salesforcecli/plugin-agent handleTestResults.ts):
//   - Agentforce Studio: `testScorerResults[].scorerResponse` (JSON) status PASS
//   - legacy:            `testResults[].result` === 'PASS'
function casePassed(tc) {
  if (Array.isArray(tc?.testScorerResults)) {
    return tc.testScorerResults.length > 0 && tc.testScorerResults.every((s) => isPass(scorerStatus(s?.scorerResponse)));
  }
  if (Array.isArray(tc?.testResults)) {
    return tc.testResults.length > 0 && tc.testResults.every((r) => r?.result === 'PASS' || NEVER_FAILS.has(r?.name));
  }
  return false;
}

/**
 * Compute the aggregate pass rate from a parsed `sf agent test run --json`
 * result object (the `.result` inside sf's JSON envelope).
 *
 * @param {object} result - the `AgentTestResultsResponse` / Studio result.
 * @returns {{ total: number, passed: number, rate: number }|null} `null` when
 *   the shape has no recognisable test cases (caller should not gate on it).
 */
export function computePassRate(result) {
  const cases = result?.testCases;
  if (!Array.isArray(cases) || cases.length === 0) return null;
  const passed = cases.filter(casePassed).length;
  return { total: cases.length, passed, rate: (passed / cases.length) * 100 };
}

/**
 * Parse the `.result` payload out of `sf ... --json` stdout. sf wraps the
 * command result in `{ status, result, warnings }`.
 *
 * @param {string} stdout
 * @returns {object|null} the inner result, or `null` when stdout isn't JSON.
 */
export function parseAgentTestResult(stdout) {
  if (!stdout || typeof stdout !== 'string') return null;
  try {
    const env = JSON.parse(stdout);
    return env?.result ?? env ?? null;
  } catch {
    return null;
  }
}

/** The `sf` command that picks an unfinished run back up. */
export function resumeCommand(runId, org) {
  return `sf agent test resume --job-id ${runId}${org ? ` --target-org ${org}` : ''}`;
}

// The Salesforce CLI's own message from a JSON error envelope, when there is one.
function cliErrorMessage(stdout) {
  try {
    const env = JSON.parse(stdout);
    return typeof env?.message === 'string' && env.status !== 0 ? env.message : null;
  } catch {
    return null;
  }
}

/**
 * Grade one `sf agent test run --wait --json` run. Pure: takes what execa gave
 * back and returns the verdict; the command prints it.
 *
 * Outcomes:
 *   - `pass` / `fail`: the run completed; the pass rate is compared with the
 *     threshold (DEFAULT_THRESHOLD when none was given). A zero exit code alone
 *     never passes, and a non-zero one always fails.
 *   - `unfinished`: the run is still going (status NEW or IN_PROGRESS), or sf
 *     returned a run id with no test cases. Fails; `runId` and `resume` say how
 *     to pick it up.
 *   - `error`: no result to grade (sf failed before running, or the output is
 *     not the JSON envelope). Fails with sf's own message when there is one.
 *
 * @param {object} run
 * @param {string} [run.stdout] - stdout of the sf command.
 * @param {boolean} [run.exitedZero] - whether sf exited 0. A non-zero exit
 *   never grades as a pass, whatever the pass rate.
 * @param {number|null} [run.exitCode] - sf's exit code, for the message.
 * @param {number|null} [run.threshold] - from parseThreshold.
 * @param {string} [run.org] - org alias, for the resume command.
 * @returns {{ outcome: 'pass'|'fail'|'unfinished'|'error', passed: boolean,
 *   threshold: number, passRate: ({total:number,passed:number,rate:number}|null),
 *   runId: (string|null), resume: (string|null), status: (string|null), message: string }}
 */
export function gradeAgentTestRun({ stdout = '', exitedZero = false, exitCode = null, threshold = null, org } = {}) {
  const bar = threshold ?? DEFAULT_THRESHOLD;
  const result = parseAgentTestResult(stdout);
  const base = { threshold: bar, passRate: null, runId: null, resume: null, status: null };
  const isEnvelopeResult = result && typeof result === 'object' && !Array.isArray(result) && !cliErrorMessage(stdout);

  if (!isEnvelopeResult) {
    const sfMessage = cliErrorMessage(stdout);
    return {
      ...base,
      outcome: 'error',
      passed: false,
      message: sfMessage
        ? `sf agent test run failed: ${sfMessage}`
        : exitedZero
          ? 'sf agent test run exited 0 but printed no test result to grade; treating the run as failed.'
          : 'sf agent test run failed and printed no test result.',
    };
  }

  const runId = typeof result.runId === 'string' && result.runId ? result.runId : null;
  const status = typeof result.status === 'string' ? result.status : null;
  const passRate = computePassRate(result);

  if (status === 'IN_PROGRESS' || status === 'NEW' || (!passRate && runId)) {
    return {
      ...base,
      outcome: 'unfinished',
      passed: false,
      runId,
      status,
      resume: runId ? resumeCommand(runId, org) : null,
      message: `Agent test run ${runId ?? '(no run id)'} did not finish (status ${status ?? 'unknown'}, no test case results yet). It may still be running in the org.`,
    };
  }

  if (!passRate) {
    return { ...base, outcome: 'error', passed: false, runId, status, message: 'The agent test result has no test cases to grade; treating the run as failed.' };
  }

  const meetsBar = passRate.rate >= bar;
  const rateText = `Pass rate ${passRate.rate.toFixed(1)}% (${passRate.passed}/${passRate.total}) ${meetsBar ? '>=' : '<'} threshold ${bar}%.`;
  // sf exits non-zero when a test case could not run (or the run itself failed):
  // the cases it graded may all pass, but the run is not a pass.
  if (meetsBar && !exitedZero) {
    return {
      ...base,
      outcome: 'fail',
      passed: false,
      passRate,
      runId,
      status,
      message: `${rateText} But sf exited ${exitCode ?? 'non-zero'}, so the run is treated as failed (a test case may not have run).`,
    };
  }
  return {
    ...base,
    outcome: meetsBar ? 'pass' : 'fail',
    passed: meetsBar,
    passRate,
    runId,
    status,
    message: rateText,
  };
}
