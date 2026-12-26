/**
 * The agent test gate: runs `sf agent test run`, picks up a run that was still
 * going when `--wait` ran out with `sf agent test resume`, re-runs a test whose
 * cases failed and grades each failed case on the majority of its runs, and
 * checks per-scorer pass-rate thresholds. Each run is graded by
 * `gradeAgentTestRun`; this module only decides which runs to start and how to
 * combine their verdicts.
 *
 * Why the gate needs all of this (Salesforce CLI 2.161.16, plugin-agent 2.4.1):
 *   - `sf agent test run` exits 0 when assertions fail, and also when `--wait`
 *     ends before the run does (it returns `{ status: 'IN_PROGRESS', runId }`),
 *     so only the parsed result says whether the agent passed.
 *   - Salesforce documents that agent test results can change between runs, so
 *     a single failing run is weak evidence; a majority of runs is stronger.
 *   - The built-in scorers have fixed pass marks; a team that accepts, say,
 *     80% task resolution across its cases has no setting for it in the org.
 *
 * Runs are sequential (an org allows at most 10 runs in progress). Pure apart
 * from the injected `exec`, so it is unit-tested with a stub.
 */

import {
  buildAgentTestArgs,
  buildAgentTestResumeArgs,
  gradeAgentTestRun,
  passRateText,
  rateOf,
  resumeCommand,
  scorerSummary,
  scorerVerdicts,
  failingCases,
  junitFilePath,
} from './agent-test.js';

/** Most re-runs one gate may start. */
export const MAX_RERUNS = 9;
/** Most `sf agent test resume` calls for one run. */
export const MAX_RESUME_ATTEMPTS = 10;

/**
 * Parse a whole-number count option (`--reruns`, `--resume-attempts`).
 *
 * @returns {number} 0 when unset.
 */
export function parseCount(raw, flag, max) {
  if (raw == null || raw === '') return 0;
  const n = Number(raw);
  if (!Number.isInteger(n)) throw new Error(`${flag} must be a whole number (got "${raw}")`);
  if (n < 0 || n > max) throw new Error(`${flag} must be from 0 to ${max} (got "${raw}")`);
  return n;
}

/**
 * Parse repeated `--scorer-threshold <type=percent>` values. The type is the
 * scorer's evaluationType, with or without its `evaluator.` prefix, or the
 * legacy expectation name (for example `topic_assertion`).
 *
 * @param {string[]|string|undefined} list
 * @returns {Record<string, number>}
 */
export function parseScorerThresholds(list) {
  const out = Object.create(null);
  for (const entry of [].concat(list ?? [])) {
    const m = /^\s*([^=\s]+)\s*=\s*([^=\s]+)\s*$/.exec(String(entry));
    if (!m) {
      throw new Error(`--scorer-threshold takes type=percent, for example task_resolution=80 (got "${entry}")`);
    }
    const type = m[1].replace(/^evaluator\./, '');
    const n = Number(m[2]);
    if (!type || !Number.isFinite(n) || n < 0 || n > 100) {
      throw new Error(`--scorer-threshold ${type || '(no type)'}: the percent must be between 0 and 100 (got "${m[2]}")`);
    }
    out[type] = n;
  }
  return out;
}

const UNNUMBERED = 'no test number, so its runs cannot be matched';

// GUARD(test: test/lib/agent-test-gate.test.js::G11: two entries with the same test number pass the vote only when both pass): entries sharing a test number pass only together
function caseIn(run, testNumber) {
  const found = run.filter((c) => c.testNumber === testNumber);
  if (found.length < 2) return found[0];
  const problem = found.find((c) => c.problem)?.problem;
  return {
    testNumber,
    passed: found.every((c) => c.passed),
    scorers: found.flatMap((c) => c.scorers),
    ...(problem ? { problem } : {}),
  };
}

/**
 * Combine the case verdicts of several runs of one test. A case that passed on
 * the first run keeps that verdict. A case that failed on the first run passes
 * only when it passed on more than half of the runs that produced it (a tie is
 * not a majority), and so does a case only a re-run returned. Each of its
 * scorers is graded the same way, and when the case fails on the vote while no
 * single scorer does, the scorers that failed on any run are counted as failed,
 * so a failing case never shows only passing scorers.
 *
 * A run listed in `rejected` (sf exited non-zero on it, or it did not complete)
 * votes "failed" for every test case it holds; when it is the first run, every
 * case goes to the vote.
 *
 * Runs are matched on the test number. A case without one cannot be matched (the
 * runs may return the cases in different orders), so with more than one run it
 * fails, whatever its own verdict. The run that holds the most of them gives the
 * number of such cases.
 *
 * @param {Array<ReturnType<typeof import('./agent-test.js').caseResults>>} runs - the first run first.
 * @param {boolean[]} [rejected] - per run, whether it is no evidence of a pass.
 * @returns {{ cases: object[],
 *   votes: Array<{ testNumber: number|null, passed: number, runs: number }>,
 *   unnumbered: number }} `unnumbered` counts the cases failed for want of a test number.
 */
export function majorityCases(runs, rejected = []) {
  const all = runs.map((cases, i) => (rejected[i] ? cases.map((c) => ({ ...c, passed: false, problem: 'run rejected' })) : cases));
  if (all.length < 2) return { cases: runs[0] ?? [], votes: [], unnumbered: 0 };
  const numbered = all.map((cases) => cases.filter((c) => !c.unnumbered));
  const [first, ...rest] = numbered;
  const unnumbered = all
    .map((cases) => cases.filter((c) => c.unnumbered))
    .reduce((most, cases) => (cases.length > most.length ? cases : most))
    .map((c) => ({ ...c, passed: false, problem: UNNUMBERED }));
  const votes = [];
  const onlyInReruns = [];
  for (const c of rest.flat()) {
    if (!caseIn([...first, ...onlyInReruns], c.testNumber)) onlyInReruns.push(c);
  }
  const vote = ({ testNumber }) => {
    const samples = numbered.map((r) => caseIn(r, testNumber)).filter(Boolean);
    const passCount = samples.filter((x) => x.passed).length;
    const passed = passCount * 2 > samples.length;
    votes.push({ testNumber, passed: passCount, runs: samples.length });

    const verdicts = samples.map((x) => ({ map: scorerVerdicts(x), problem: Boolean(x.problem) }));
    const types = [...new Set(verdicts.flatMap((v) => [...v.map.keys()]))];
    let scorers = types.map((type) => {
      // GUARD(test: test/lib/agent-test-gate.test.js::G11: a run in which the case had no results votes against its scorers too): a run with no result votes against its scorers
      const seen = verdicts.filter((v) => v.map.has(type) || v.problem).map((v) => v.map.get(type) === true);
      const name = samples.flatMap((x) => x.scorers).find((s) => s.type === type)?.name ?? null;
      return { type, name, passed: seen.filter(Boolean).length * 2 > seen.length, everFailed: seen.includes(false) };
    });
    if (!passed && scorers.every((s) => s.passed)) scorers = scorers.map((s) => ({ ...s, passed: !s.everFailed }));
    return {
      testNumber,
      passed,
      scorers: scorers.map(({ everFailed: _e, ...s }) => s),
      ...(!passed && !scorers.length ? { problem: 'no result' } : {}),
    };
  };
  const cases = [...first.map((c) => (c.passed ? c : vote(c))), ...onlyInReruns.map(vote), ...unnumbered];
  return { cases, votes, unnumbered: unnumbered.length };
}

/**
 * Run the gate. It always grades from the parsed results, never from the sf exit
 * code alone: the pass rate must reach `threshold` (default 100, every case),
 * every scorer threshold must be met, and a run that did not finish, printed no
 * result, ended with another status than COMPLETED or exited non-zero is never a pass.
 *
 * @param {object} opts
 * @param {string} opts.spec
 * @param {string} opts.org
 * @param {string|number} [opts.wait]
 * @param {string} [opts.testRunner]
 * @param {string} [opts.junit]
 * @param {number|null} [opts.threshold]
 * @param {number} [opts.reruns]
 * @param {number} [opts.resumeAttempts]
 * @param {Record<string, number>} [opts.scorerThresholds]
 * @param {object} io
 * @param {(argv: string[]) => Promise<{ stdout: string, error: (Error|null) }>} io.exec
 *   runs `sf <argv>`; never throws (a failed command comes back in `error`).
 * @returns {Promise<object>} the verdict (`outcome`, `passed`, `message`, …);
 *   `runs` counts every run started, `gradedRuns` only the runs that finished
 *   with readable test cases and so cast a vote.
 */
export async function runAgentTestGate(opts, { exec }) {
  const { spec, org, threshold = null, reruns = 0, resumeAttempts = 0, scorerThresholds = {} } = opts;
  const argOpts = { spec, wait: opts.wait, testRunner: opts.testRunner, junit: opts.junit };
  const grade = (res) => gradeAgentTestRun({
    stdout: res.stdout,
    exitedZero: !res.error,
    exitCode: res.error?.exitCode ?? null,
    threshold,
    org,
  });

  async function runOnce() {
    let res = await exec(buildAgentTestArgs(argOpts, org));
    let g = grade(res);
    const { runId } = g;
    for (let i = 0; runId && g.outcome === 'unfinished' && i < resumeAttempts; i += 1) {
      res = await exec(buildAgentTestResumeArgs(runId, argOpts, org));
      g = grade(res);
    }
    // GUARD(test: test/lib/agent-test-gate.test.js::G11: a resume that fails still names the run and the resume command): a failed resume does not mean the run ended
    if (runId && g.outcome === 'error') {
      g = { ...g, resume: resumeCommand(runId, org), message: `${g.message.replace(/\.?\s*$/, '.')} Agent test run ${runId} may still be running in the org.` };
    }
    return { ...g, runId, error: res.error ?? null, junitFile: g.cases.length ? junitFilePath(opts.junit, runId) : null };
  }

  const first = await runOnce();
  const runs = [first];
  const finish = (fields) => ({
    outcome: first.outcome,
    passed: false,
    message: first.message,
    threshold: first.threshold,
    passRate: null,
    cases: [],
    failing: [],
    scorers: {},
    runId: first.runId,
    resume: first.resume,
    rejected: null,
    error: first.error,
    votes: [],
    scorerChecks: [],
    gradedRuns: 0,
    ...fields,
    runs: runs.length,
    junitFiles: runs.map((r) => r.junitFile).filter(Boolean),
  });

  if (!first.cases.length) return finish({});

  // GUARD(test: test/lib/agent-test-gate.test.js::G11: does not re-run a test whose cases all passed): re-run only on failure; unfinished re-runs cast no vote
  if (first.rejected || failingCases(first.cases).length) {
    for (let i = 0; i < reruns; i += 1) runs.push(await runOnce());
  }
  const voting = runs.filter((r) => r.cases.length);
  const { cases, votes, unnumbered } = majorityCases(voting.map((r) => r.cases), voting.map((r) => Boolean(r.rejected)));

  const passRate = rateOf(cases);
  const scorers = scorerSummary(cases);
  const scorerChecks = Object.entries(scorerThresholds)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([type, bar]) => {
      const s = scorers[type];
      return s
        ? { type, threshold: bar, rate: s.rate, passed: s.passed, total: s.total, ok: s.rate >= bar }
        : { type, threshold: bar, rate: null, passed: 0, total: 0, ok: false };
    });
  // GUARD(test: test/lib/agent-test-gate.test.js::G11: a run sf exited non-zero on is no pass, even when every graded case passed): a rejected run is never a pass
  const rejected = voting.every((r) => r.rejected) ? first.rejected : null;
  const scorersMet = scorerChecks.every((c) => c.ok);
  const passed = !rejected && passRate.rate >= first.threshold && scorersMet;
  let message = voting.length > 1 ? passRateText(passRate, first.threshold) : first.message;
  if (unnumbered) {
    message += unnumbered === 1
      ? ' 1 test case has no test number, so its runs cannot be matched and it counts as failed.'
      : ` ${unnumbered} test cases have no test number, so their runs cannot be matched and they count as failed.`;
  }
  return finish({
    outcome: passed ? 'pass' : 'fail',
    passed,
    message: scorersMet ? message : `${message} A scorer threshold was not met.`,
    passRate,
    cases,
    failing: failingCases(cases),
    scorers,
    rejected,
    votes,
    scorerChecks,
    gradedRuns: voting.length,
  });
}
