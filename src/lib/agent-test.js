/**
 * Builder and grader for `sf agent test run` — Salesforce's Agentforce agent
 * test runner. Runs an agent test in an org and, with `--wait`, blocks for the result. An
 * agent test is an `AiTestingDefinition` (Agentforce Studio runner) or an
 * `AiEvaluationDefinition` (Testing Center runner); the CLI picks the runner
 * from the definition it finds, or `--test-runner` names it. Kept as pure,
 * unit-testable functions; `agent-test-gate.js` runs the gate with them and the
 * `agent-test` command wires that to execa.
 *
 * Grading is from the parsed result, never from the exit code alone: the
 * installed plugin-agent (2.4.1, lib/commands/agent/test/run.js) exits 1 only
 * for legacy test cases whose status is ERROR, so assertion failures exit 0,
 * and a run still going when `--wait` ends returns `{ status: 'IN_PROGRESS',
 * runId }`, also with exit 0. `gradeAgentTestRun` is the one grader of a run.
 *
 * @see https://developer.salesforce.com/docs/atlas.en-us.sfdx_cli_reference.meta/sfdx_cli_reference/cli_reference_agent_test_run_unified.htm
 */

import path from 'path';

/**
 * The runners `sf agent test run --test-runner` accepts (@salesforce/plugin-agent
 * 2.4.1 lib/flags.js): `agentforce-studio` runs an AiTestingDefinition,
 * `testing-center` an AiEvaluationDefinition.
 */
export const TEST_RUNNERS = ['agentforce-studio', 'testing-center'];

/**
 * Validate a `--test-runner` value. Returns it, or `null` when unset (the CLI
 * then detects the runner from the definition type in the org).
 *
 * @param {string|undefined} raw
 * @returns {string|null}
 */
export function parseTestRunner(raw) {
  if (raw == null || raw === '') return null;
  if (!TEST_RUNNERS.includes(raw)) {
    throw new Error(`--test-runner must be one of: ${TEST_RUNNERS.join(', ')} (got "${raw}")`);
  }
  return raw;
}

/**
 * `--junit <dir>`: sf writes the result as JUnit XML into `<dir>` (`--result-format
 * junit --output-dir <dir>`). With `--json` sf still prints the JSON result the
 * gate grades from; the file is written only when the run completed.
 */
function junitArgs(dir) {
  if (dir == null || dir === '') return [];
  if (typeof dir !== 'string' || !dir.trim()) {
    throw new Error('--junit needs a directory to write the JUnit file into (for example --junit agent-test-results)');
  }
  return ['--result-format', 'junit', '--output-dir', dir];
}

/**
 * The JUnit file sf writes for a completed run: `<dir>/test-result-<runId>.xml`
 * (@salesforce/plugin-agent 2.4.1 lib/handleTestResults.js). `null` when either
 * part is unknown.
 */
export function junitFilePath(dir, runId) {
  if (!dir || !runId) return null;
  return path.join(dir, `test-result-${runId}.xml`);
}

/**
 * Validate `--wait <minutes>`; returns it as a string (default 30).
 *
 * `sf agent test run` is async by default; `--wait <minutes>` is what makes the
 * command block for the result, which is the only reason it works as a CI gate.
 * A wait of 0 (or negative) returns immediately after the eval is *enqueued*,
 * so `sf` would exit 0 before any test runs — silently defeating the gate.
 * Reject anything below 1 minute rather than let a green-by-default slip through.
 */
export function parseWait(raw) {
  if (raw == null || raw === '') return '30';
  const minutes = Number(raw);
  if (!Number.isInteger(minutes) || minutes < 1) {
    throw new Error(
      `--wait must be a whole number of minutes >= 1 (got "${raw}"). ` +
        'A wait of 0 returns before the agent test completes and would defeat the CI gate.',
    );
  }
  return String(minutes);
}

/**
 * Build the argv (after `sf`) for `sf agent test resume`: picks a run that was
 * still going when `--wait` ran out back up, and waits for it again. It takes
 * the same runner and output flags as the run.
 *
 * @param {string} runId - the run id `sf agent test run` returned.
 * @param {object} opts - parsed command options (`wait`, `testRunner`, `junit`).
 * @param {string} org - resolved target-org alias.
 * @returns {string[]}
 */
export function buildAgentTestResumeArgs(runId, opts = {}, org) {
  if (!runId) throw new Error('No run id to resume');
  const runner = parseTestRunner(opts.testRunner);
  return [
    'agent', 'test', 'resume', '--job-id', runId, '--target-org', org, '--wait', parseWait(opts.wait),
    ...(runner ? ['--test-runner', runner] : []),
    ...junitArgs(opts.junit),
    '--json',
  ];
}

/**
 * Build the argv (after `sf`) for an agent test run.
 *
 * @param {object} opts - parsed command options (`spec`, `wait`, `testRunner`).
 * @param {string} org - resolved target-org alias (required).
 * @returns {string[]} argv to pass to `execa('sf', argv)`.
 * @throws {Error} when no org is resolved or no test spec is given.
 */
export function buildAgentTestArgs(opts = {}, org) {
  if (!org) {
    throw new Error('No org specified — pass --org <alias> or set defaultOrg in .sfdt/config.json');
  }
  if (!opts.spec) {
    throw new Error('--spec <apiName> is required (the agent test API name: an AiEvaluationDefinition or AiTestingDefinition)');
  }
  const wait = parseWait(opts.wait);
  const runner = parseTestRunner(opts.testRunner);
  return [
    'agent', 'test', 'run', '--api-name', opts.spec, '--target-org', org, '--wait', wait,
    ...(runner ? ['--test-runner', runner] : []),
    ...junitArgs(opts.junit),
    '--json',
  ];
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
  // Number('  ') is 0, which would let every run pass.
  const n = String(raw).trim() === '' ? NaN : Number(raw);
  if (!Number.isFinite(n) || n < 0 || n > 100) {
    throw new Error(`--threshold must be a percentage between 0 and 100 (got "${raw}")`);
  }
  return n;
}

/**
 * True when an Agentforce Studio scorer status reads PASS in any letter case.
 * The CLI compares scorer statuses this way (`isPassStatus` in
 * @salesforce/plugin-agent 2.4.1 lib/handleTestResults.js). Legacy results are
 * not read with it: the CLI compares those with a strict `=== 'PASS'`.
 */
export function isPassStatus(status) {
  return typeof status === 'string' && status.toUpperCase() === 'PASS';
}

// A scorer's response is a JSON string like '{"status":"PASS",...}' (new
// "Agentforce Studio" shape). Parse it defensively — an unparseable scorer
// counts as not-passing rather than crashing the gate.
function parseScorerResponse(raw) {
  if (raw && typeof raw === 'object') return raw;
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

/**
 * The scorer's identity. `scorerName` is a display name ("Task Resolution
 * Evaluation"); Salesforce says to identify a scorer by `evaluationType` inside
 * `scorerResponse` ("evaluator.task_resolution"). The `evaluator.` prefix is
 * dropped so the type reads like the scorer's API name (`task_resolution`).
 * Falls back to the display name when the response carries no evaluationType.
 */
function scorerType(parsed, scorerName) {
  const evaluationType = parsed?.evaluationType;
  if (typeof evaluationType === 'string' && evaluationType.trim()) {
    return evaluationType.trim().replace(/^evaluator\./, '');
  }
  return typeof scorerName === 'string' && scorerName ? scorerName : 'unknown';
}

/**
 * Legacy (Testing Center) results that never fail a case. The CLI counts the
 * latency metric as passed whatever its `result` (its score is a duration with
 * no threshold): "output_latency_milliseconds will never fail" in
 * @salesforce/plugin-agent 2.4.1 lib/handleTestResults.js. It is one of the
 * default metrics a legacy test case gets (@salesforce/agents 2.6.0
 * lib/utils.js `metric`, added in lib/agentTest.js).
 */
const NEVER_FAILS = new Set(['output_latency_milliseconds']);

/**
 * The status of a run or test case that did not complete, or `null` when it
 * did (or carries no status: Agentforce Studio test cases have none). `sf agent
 * test run` reports a finished run as COMPLETED; SUCCESS is what the Agentforce
 * Studio API itself calls it (@salesforce/agents 2.6.0 lib/agentforceStudioTester.js).
 */
function incompleteStatus(status) {
  if (status == null) return null;
  return ['COMPLETED', 'SUCCESS'].includes(String(status).toUpperCase()) ? null : String(status);
}

// Every scorer (Agentforce Studio) or expectation (legacy) of one test case,
// with its pass/fail. Handles both shapes the sf plugin emits (mirrors
// @salesforce/plugin-agent 2.4.1 handleTestResults.js):
//   - Agentforce Studio: `testScorerResults[].scorerResponse` (JSON) status, in
//     any letter case (isPassStatus).
//   - legacy: `testResults[].result === 'PASS'`, exactly as the CLI compares it,
//     or a NEVER_FAILS metric. Anything else fails the case, `result: null`
//     included: the CLI's table, TAP output and pass percentages count only PASS.
//     A NEVER_FAILS metric is marked `ungraded`: it cannot fail, so it is no
//     evidence that anything passed.
function caseScorers(tc) {
  if (Array.isArray(tc?.testScorerResults)) {
    return tc.testScorerResults.map((s) => {
      const parsed = parseScorerResponse(s?.scorerResponse);
      return { type: scorerType(parsed, s?.scorerName), name: s?.scorerName ?? null, passed: isPassStatus(parsed.status) };
    });
  }
  if (Array.isArray(tc?.testResults)) {
    return tc.testResults.map((r) => ({
      type: r?.name ?? 'unknown',
      name: r?.name ?? null,
      passed: r?.result === 'PASS' || NEVER_FAILS.has(r?.name),
      ...(NEVER_FAILS.has(r?.name) ? { ungraded: true } : {}),
    }));
  }
  return [];
}

/**
 * Per-test-case verdicts from a parsed `sf agent test run --json` result. A
 * test case passes when it completed, has at least one graded result and every
 * one passes. `problem` says why a case has no usable result at all: it did not
 * complete (the CLI exits 1 for a legacy case with status ERROR, and counts a
 * case as passing only when it is completed), or nothing in it was graded.
 * `unnumbered` marks a case whose `testNumber` is not a number: it shows its
 * position instead, which does not identify it in another run.
 *
 * @param {object} result - the `.result` inside sf's JSON envelope.
 * @returns {Array<{ testNumber: number|null, passed: boolean, problem?: string, unnumbered?: boolean,
 *   scorers: Array<{ type: string, name: string|null, passed: boolean, ungraded?: boolean }> }>}
 */
export function caseResults(result) {
  const cases = result?.testCases;
  if (!Array.isArray(cases)) return [];
  return cases.map((tc, i) => {
    const scorers = caseScorers(tc);
    const status = incompleteStatus(tc?.status);
    const problem = status ? `case status ${status}` : scorers.some((s) => !s.ungraded) ? null : 'no result';
    const numbered = Number.isFinite(tc?.testNumber);
    return {
      testNumber: numbered ? tc.testNumber : i + 1,
      passed: !problem && scorers.every((s) => s.passed),
      scorers,
      ...(problem ? { problem } : {}),
      ...(numbered ? {} : { unnumbered: true }),
    };
  });
}

/**
 * One verdict per scorer type of a case: a type that appears more than once
 * (legacy custom evaluations can share a name) passes only when every one does.
 * Ungraded metrics are left out, and a case with a `problem` passes nothing.
 *
 * @param {ReturnType<typeof caseResults>[number]} c
 * @returns {Map<string, boolean>}
 */
export function scorerVerdicts(c) {
  const out = new Map();
  for (const s of c.scorers) {
    if (!s.ungraded) out.set(s.type, (out.get(s.type) ?? true) && s.passed && !c.problem);
  }
  return out;
}

// Multiply first: `(29 / 50) * 100` is 57.99999999999999, which would miss a
// threshold of 58 that 29 of 50 cases meet exactly.
const percentOf = (passed, total) => (passed * 100) / total;

/**
 * Pass counts per scorer type: how many of the test cases that use the scorer
 * passed it. A case with no usable result counts against every scorer, since it
 * cannot show that any of them passed.
 *
 * @param {ReturnType<typeof caseResults>} cases
 * @returns {Record<string, { passed: number, total: number, rate: number }>}
 */
export function scorerSummary(cases) {
  const verdicts = (cases ?? []).map((c) => ({ map: scorerVerdicts(c), problem: Boolean(c.problem) }));
  // No prototype: the types come from the org ("constructor", "__proto__").
  const out = Object.create(null);
  for (const type of new Set(verdicts.flatMap((v) => [...v.map.keys()]))) {
    const using = verdicts.filter((v) => v.map.has(type) || v.problem);
    const passed = using.filter((v) => v.map.get(type)).length;
    out[type] = { passed, total: using.length, rate: percentOf(passed, using.length) };
  }
  return out;
}

/**
 * Pass rate over case verdicts; `null` when there are none.
 *
 * @param {ReturnType<typeof caseResults>} cases
 * @returns {{ total: number, passed: number, rate: number }|null}
 */
export function rateOf(cases) {
  if (!cases?.length) return null;
  const passed = cases.filter((c) => c.passed).length;
  return { total: cases.length, passed, rate: percentOf(passed, cases.length) };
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
  return rateOf(caseResults(result));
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

/**
 * True for a run that has not finished: the CLI returns status NEW (no
 * `--wait`) or IN_PROGRESS (the wait ran out), compared in any letter case, or
 * a run id with no test cases.
 */
export function isUnfinished(result) {
  if (!result || typeof result !== 'object') return false;
  const status = typeof result.status === 'string' ? result.status.toUpperCase() : '';
  if (status === 'NEW' || status === 'IN_PROGRESS') return true;
  return Boolean(result.runId) && !(Array.isArray(result.testCases) && result.testCases.length);
}

// The exit code sf wrote into its JSON envelope (`status`), when it is not 0.
function envelopeExitCode(stdout) {
  try {
    const status = JSON.parse(stdout)?.status;
    return typeof status === 'number' && status !== 0 ? status : null;
  } catch {
    return null;
  }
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

/** "Pass rate 66.7% (2/3) < threshold 100%." */
export function passRateText(passRate, threshold) {
  return `Pass rate ${passRate.rate.toFixed(1)}% (${passRate.passed}/${passRate.total}) ${passRate.rate >= threshold ? '>=' : '<'} threshold ${threshold}%.`;
}

/**
 * Grade one `sf agent test run|resume --wait --json` run. Pure: takes what execa
 * gave back and returns the verdict. The gate grades every run with it and, when
 * there are re-runs, votes on the `cases` it returns.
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
 *   cases: ReturnType<typeof caseResults>, rejected: (string|null),
 *   runId: (string|null), resume: (string|null), status: (string|null), message: string }}
 *   `rejected` says why the run is no evidence of a pass whatever its cases say
 *   (sf exited non-zero, or the run ended with a status other than COMPLETED);
 *   `null` when it can be graded on its cases.
 */
export function gradeAgentTestRun({ stdout = '', exitedZero = false, exitCode = null, threshold = null, org } = {}) {
  const bar = threshold ?? DEFAULT_THRESHOLD;
  const result = parseAgentTestResult(stdout);
  const base = { threshold: bar, passRate: null, cases: [], rejected: null, runId: null, resume: null, status: null };
  const sfMessage = cliErrorMessage(stdout);

  if (!result || typeof result !== 'object' || Array.isArray(result) || sfMessage) {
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

  if (isUnfinished(result)) {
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

  const cases = caseResults(result);
  const passRate = rateOf(cases);
  if (!passRate) {
    return { ...base, outcome: 'error', passed: false, runId, status, message: 'The agent test result has no test cases to grade; treating the run as failed.' };
  }

  // sf exits non-zero when a test case could not run (or the run itself failed):
  // the cases it graded may all pass, but the run is not a pass.
  const badExit = exitedZero ? envelopeExitCode(stdout) : (exitCode ?? 'non-zero');
  const badStatus = incompleteStatus(result.status);
  const rejected = badExit != null
    ? `sf exited ${badExit}, so the run is treated as failed (a test case may not have run).`
    : badStatus
      ? `the run ended with status ${badStatus}, so it is treated as failed.`
      : null;
  const meetsBar = passRate.rate >= bar;
  const passed = meetsBar && !rejected;
  return {
    ...base,
    outcome: passed ? 'pass' : 'fail',
    passed,
    passRate,
    cases,
    rejected,
    runId,
    status,
    message: meetsBar && rejected ? `${passRateText(passRate, bar)} But ${rejected}` : passRateText(passRate, bar),
  };
}

/**
 * The failing test cases and, for each, the scorers that failed and the case's
 * `problem`, if any.
 *
 * @param {ReturnType<typeof caseResults>} cases
 * @returns {Array<{ testNumber: number|null, scorers: string[] }>}
 */
export function failingCases(cases) {
  return (cases ?? [])
    .filter((c) => !c.passed)
    .map((c) => ({ testNumber: c.testNumber, scorers: [...c.scorers.filter((s) => !s.passed).map((s) => s.type), ...(c.problem ? [c.problem] : [])] }));
}

const MAX_TEXT_CASES = 10;
const MAX_TABLE_CASES = 25;

// Scorer types and run ids come from the org: keep them on one line and out of
// the Markdown table syntax.
const cell = (v) => String(v ?? '').replace(/[\r\n]+/g, ' ').replace(/\\/g, '\\\\').replace(/\|/g, '\\|');

/**
 * The run's outcome as a PR comment (Markdown) and as one line of text for a
 * notification. Pass rate and failing cases appear when the run was parsed.
 *
 * @param {object} p
 * @param {string} p.spec
 * @param {string} p.org
 * @param {boolean} p.passed
 * @param {{ total: number, passed: number, rate: number }|null} [p.passRate]
 * @param {Array<{ testNumber: number|null, scorers: string[] }>} [p.failing]
 * @param {string|null} [p.junitFile]
 * @param {string} [p.verdict] - overrides "passed"/"failed" in the heading and text.
 * @param {string[]} [p.notes] - extra lines (one bullet each in Markdown, appended to the text).
 * @returns {{ markdown: string, text: string }}
 */
export function formatAgentTestSummary({ spec, org, passed, passRate = null, failing = [], junitFile = null, verdict, notes = [] }) {
  const word = verdict ?? (passed ? 'passed' : 'failed');
  const rateText = passRate ? `${passRate.rate.toFixed(1)}% (${passRate.passed}/${passRate.total} test cases)` : null;
  const caseText = (c) => `#${c.testNumber}${c.scorers.length ? ` (${c.scorers.join(', ')})` : ''}`;

  const md = [`### SFDT Agentforce Test — ${passed ? '✅' : '❌'} ${word}`, '', `- **Agent test:** \`${spec}\``, `- **Org:** ${org}`];
  if (rateText) md.push(`- **Pass rate:** ${rateText}`);
  if (junitFile) md.push(`- **JUnit report:** \`${junitFile}\``);
  for (const n of notes) md.push(`- ${n}`);
  if (failing.length) {
    md.push('', '**Failing test cases**', '', '| Test case | Failed scorers |', '|---|---|');
    for (const c of failing.slice(0, MAX_TABLE_CASES)) md.push(`| ${cell(c.testNumber)} | ${cell(c.scorers.join(', ') || 'no result')} |`);
    if (failing.length > MAX_TABLE_CASES) md.push('', `…and ${failing.length - MAX_TABLE_CASES} more.`);
  }

  const text = [`Agent test "${spec}" ${word}.`];
  if (rateText) text.push(`Pass rate ${rateText}.`);
  if (failing.length) {
    const shown = failing.slice(0, MAX_TEXT_CASES).map(caseText).join(', ');
    const more = failing.length > MAX_TEXT_CASES ? `, and ${failing.length - MAX_TEXT_CASES} more` : '';
    text.push(`Failing: ${shown}${more}.`);
  }
  for (const n of notes) text.push(n);
  return { markdown: md.join('\n'), text: text.join(' ') };
}
