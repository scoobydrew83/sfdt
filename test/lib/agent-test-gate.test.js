import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import {
  runAgentTestGate,
  parseScorerThresholds,
  parseCount,
  majorityCases,
} from '../../src/lib/agent-test-gate.js';
import { caseResults, isUnfinished } from '../../src/lib/agent-test.js';

// Built from the installed CLI's sources (sf 2.161.16), not captured from a
// run: see test/fixtures/sf-2.161.16/README.md.
const FIXTURES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', 'sf-2.161.16');
const fixture = (name) => readFileSync(path.join(FIXTURES, name), 'utf-8');
const IN_PROGRESS = fixture('agent-test-run-in-progress.json');
const STUDIO = fixture('agent-test-run-studio-scorers.json'); // case 2 fails task_resolution
const LEGACY = fixture('agent-test-run-legacy-metrics.json'); // all PASS, latency metric result null

// The same run with test case 2's failing scorer turned into a pass.
const STUDIO_ALL_PASS = STUDIO.replace('\\"status\\":\\"Fail\\"', '\\"status\\":\\"PASS\\"');

// The legacy run with test case 2's topic assertion failed.
const LEGACY_ONE_FAILURE = (() => {
  const env = JSON.parse(LEGACY);
  env.result.testCases[1].testResults.find((r) => r.name === 'topic_assertion').result = 'FAILURE';
  return JSON.stringify(env);
})();

const ok = (stdout) => ({ stdout, error: null });
const failed = (stdout) => ({ stdout, error: Object.assign(new Error('Command failed'), { exitCode: 1 }) });

function stubExec(...responses) {
  const exec = vi.fn();
  for (const r of responses) exec.mockResolvedValueOnce(r);
  return exec;
}

const base = { spec: 'Studio_Test', org: 'qa' };

describe('runAgentTestGate', () => {
  it('G11: polls a run that is still going with sf agent test resume, then grades the result', async () => {
    const exec = stubExec(ok(IN_PROGRESS), ok(STUDIO_ALL_PASS));

    const gate = await runAgentTestGate({ ...base, resumeAttempts: 2, testRunner: 'agentforce-studio' }, { exec });

    expect(exec).toHaveBeenCalledTimes(2);
    expect(exec.mock.calls[1][0]).toEqual([
      'agent', 'test', 'resume', '--job-id', '4KB000000000001AAA', '--target-org', 'qa', '--wait', '30',
      '--test-runner', 'agentforce-studio', '--json',
    ]);
    expect(gate).toMatchObject({ outcome: 'pass', passed: true, passRate: { total: 3, passed: 3, rate: 100 } });
  });

  it('G11: fails a run that is still going after the last resume and names the resume command', async () => {
    const exec = stubExec(ok(IN_PROGRESS), ok(IN_PROGRESS), ok(IN_PROGRESS));

    const gate = await runAgentTestGate({ ...base, resumeAttempts: 2 }, { exec });

    expect(exec).toHaveBeenCalledTimes(3);
    expect(gate).toMatchObject({ outcome: 'unfinished', passed: false, runId: '4KB000000000001AAA' });
    expect(gate.resume).toBe('sf agent test resume --job-id 4KB000000000001AAA --target-org qa');
  });

  it('G11: grades from the parsed result, not the zero exit code, once gate options are given', async () => {
    // sf exits 0 although test case 2 failed (assertion failures do not set the exit code).
    const gate = await runAgentTestGate({ ...base, resumeAttempts: 1 }, { exec: stubExec(ok(STUDIO)) });
    expect(gate).toMatchObject({ outcome: 'fail', passed: false, threshold: 100 });
    expect(gate.failing).toEqual([{ testNumber: 2, scorers: ['task_resolution'] }]);
  });

  it('G11: re-runs a test with failing cases and passes a failed case that passes on a majority of runs', async () => {
    const exec = stubExec(ok(STUDIO), ok(STUDIO_ALL_PASS), ok(STUDIO_ALL_PASS));

    const gate = await runAgentTestGate({ ...base, reruns: 2 }, { exec });

    expect(exec).toHaveBeenCalledTimes(3);
    for (const call of exec.mock.calls) expect(call[0].slice(0, 3)).toEqual(['agent', 'test', 'run']);
    expect(gate).toMatchObject({ outcome: 'pass', passed: true, runs: 3, passRate: { total: 3, passed: 3, rate: 100 } });
    expect(gate.votes).toEqual([{ testNumber: 2, passed: 2, runs: 3 }]);
  });

  it('G11: fails a failed case that passes on only a minority of runs', async () => {
    const exec = stubExec(ok(STUDIO), ok(STUDIO), ok(STUDIO_ALL_PASS));

    const gate = await runAgentTestGate({ ...base, reruns: 2 }, { exec });

    expect(gate).toMatchObject({ outcome: 'fail', passed: false, runs: 3 });
    expect(gate.votes).toEqual([{ testNumber: 2, passed: 1, runs: 3 }]);
    expect(gate.failing).toEqual([{ testNumber: 2, scorers: ['task_resolution'] }]);
  });

  it('G11: counts only the runs that cast a vote as graded runs', async () => {
    // First run fails case 2, the re-run passes it, the next re-run errors with no result.
    const exec = stubExec(ok(STUDIO), ok(STUDIO_ALL_PASS), { stdout: '', error: Object.assign(new Error('boom'), { exitCode: 4 }) });

    const gate = await runAgentTestGate({ ...base, reruns: 2 }, { exec });

    expect(exec).toHaveBeenCalledTimes(3);
    expect(gate).toMatchObject({ runs: 3, gradedRuns: 2, outcome: 'fail' });
    expect(gate.votes).toEqual([{ testNumber: 2, passed: 1, runs: 2 }]);
  });

  it('G11: grades a legacy result with the latency metric: all assertions PASS pass at threshold 100', async () => {
    const gate = await runAgentTestGate({ ...base, threshold: 100 }, { exec: stubExec(ok(LEGACY)) });
    expect(gate).toMatchObject({ outcome: 'pass', passed: true, passRate: { total: 2, passed: 2, rate: 100 } });
  });

  it('G11: grades a legacy result with the latency metric: one assertion FAILURE fails at threshold 100', async () => {
    const gate = await runAgentTestGate({ ...base, threshold: 100 }, { exec: stubExec(ok(LEGACY_ONE_FAILURE)) });
    expect(gate).toMatchObject({ outcome: 'fail', passed: false, passRate: { total: 2, passed: 1, rate: 50 } });
    expect(gate.failing).toEqual([{ testNumber: 2, scorers: ['topic_assertion'] }]);
  });

  it('G11: does not re-run a test whose cases all passed', async () => {
    const exec = stubExec(ok(STUDIO_ALL_PASS));
    const gate = await runAgentTestGate({ ...base, reruns: 2 }, { exec });
    expect(exec).toHaveBeenCalledTimes(1);
    expect(gate).toMatchObject({ outcome: 'pass', runs: 1 });
  });

  it('G11: a per-scorer threshold fails the gate when that scorer passes too few cases', async () => {
    const thresholds = parseScorerThresholds(['evaluator.task_resolution=80', 'topic_sequence_match=100']);
    const gate = await runAgentTestGate({ ...base, threshold: 50, scorerThresholds: thresholds }, { exec: stubExec(ok(STUDIO)) });

    expect(gate.passRate.rate).toBeCloseTo(66.67, 1);
    expect(gate.scorerChecks).toEqual([
      { type: 'task_resolution', threshold: 80, rate: 200 / 3, passed: 2, total: 3, ok: false },
      { type: 'topic_sequence_match', threshold: 100, rate: 100, passed: 3, total: 3, ok: true },
    ]);
    expect(gate).toMatchObject({ outcome: 'fail', passed: false });
  });

  it('G11: a threshold for a scorer that is not in the results fails closed', async () => {
    const gate = await runAgentTestGate(
      { ...base, threshold: 0, scorerThresholds: { coherence: 50 } },
      { exec: stubExec(ok(STUDIO_ALL_PASS)) },
    );
    expect(gate.scorerChecks).toEqual([{ type: 'coherence', threshold: 50, rate: null, passed: 0, total: 0, ok: false }]);
    expect(gate.passed).toBe(false);
  });

  it('G11: without gate options every test case must still pass (sf exit 0 alone is no pass)', async () => {
    const gate = await runAgentTestGate(base, { exec: stubExec(ok(STUDIO)) });
    expect(gate).toMatchObject({ outcome: 'fail', passed: false, threshold: 100, runs: 1 });
    expect(gate.passRate).toEqual({ total: 3, passed: 2, rate: 200 / 3 });
  });

  it('G11: a run sf exited non-zero on is no pass, even when every graded case passed', async () => {
    const gate = await runAgentTestGate({ ...base, threshold: 50 }, { exec: stubExec(failed(STUDIO_ALL_PASS)) });
    expect(gate).toMatchObject({ outcome: 'fail', passed: false, passRate: { total: 3, passed: 3, rate: 100 } });
    expect(gate.message).toMatch(/sf exited 1/);
  });

  it('G11: a run sf exited non-zero on votes "failed" for every case, first run or re-run', async () => {
    // Clean runs 2 and 3 outvote the first; with one of them it is a tie, which fails.
    const pass = await runAgentTestGate({ ...base, reruns: 2 }, { exec: stubExec(failed(STUDIO_ALL_PASS), ok(STUDIO_ALL_PASS), ok(STUDIO_ALL_PASS)) });
    expect(pass).toMatchObject({ outcome: 'pass', passed: true });
    expect(pass.votes.map((v) => [v.passed, v.runs])).toEqual([[2, 3], [2, 3], [2, 3]]);

    const tie = await runAgentTestGate({ ...base, reruns: 1 }, { exec: stubExec(failed(STUDIO_ALL_PASS), ok(STUDIO_ALL_PASS)) });
    expect(tie).toMatchObject({ outcome: 'fail', passed: false });

    const rerun = await runAgentTestGate({ ...base, reruns: 2 }, { exec: stubExec(ok(STUDIO), ok(STUDIO_ALL_PASS), failed(STUDIO_ALL_PASS)) });
    expect(rerun).toMatchObject({ outcome: 'fail', passed: false, votes: [{ testNumber: 2, passed: 1, runs: 3 }] });
  });

  it('G11: with only non-zero runs voting, no threshold makes the gate pass', async () => {
    const lost = { stdout: '', error: Object.assign(new Error('boom'), { exitCode: 4 }) };
    const alone = await runAgentTestGate({ ...base, threshold: 0, reruns: 1 }, { exec: stubExec(failed(STUDIO_ALL_PASS), lost) });
    expect(alone).toMatchObject({ outcome: 'fail', passed: false, runs: 2, gradedRuns: 1 });
    const both = await runAgentTestGate({ ...base, threshold: 0, reruns: 1 }, { exec: stubExec(failed(STUDIO_ALL_PASS), failed(STUDIO_ALL_PASS)) });
    expect(both).toMatchObject({ outcome: 'fail', passed: false });
  });
});

describe('no pass without positive evidence', () => {
  const studioCase = (testNumber, scorers) => ({
    testNumber,
    testScorerResults: scorers.map(([type, status]) => ({ scorerName: type, scorerResponse: JSON.stringify({ status, evaluationType: `evaluator.${type}` }) })),
  });
  const run = (...testCases) => ok(JSON.stringify({ status: 0, result: { status: 'COMPLETED', runId: 'R', testCases } }));

  it('G11: a threshold on the legacy latency metric fails closed: sf never grades it', async () => {
    const gate = await runAgentTestGate({ ...base, scorerThresholds: { output_latency_milliseconds: 100 } }, { exec: stubExec(ok(LEGACY)) });
    expect(gate.scorerChecks).toEqual([{ type: 'output_latency_milliseconds', threshold: 100, rate: null, passed: 0, total: 0, ok: false }]);
    expect(gate.passed).toBe(false);
  });

  it('G11: a scorer threshold is not met by a case that has no results', async () => {
    const gate = await runAgentTestGate(
      { ...base, threshold: 50, scorerThresholds: { coherence: 100 } },
      { exec: stubExec(run(studioCase(1, [['coherence', 'PASS']]), studioCase(2, []))) },
    );
    expect(gate.passRate.rate).toBe(50);
    expect(gate.scorerChecks[0]).toMatchObject({ passed: 1, total: 2, ok: false });
    expect(gate.passed).toBe(false);
    expect(gate.message).toContain('A scorer threshold was not met.');
  });

  it('G11: the vote keeps a failing scorer that shares its type with a passing one', async () => {
    const twice = run(studioCase(1, [['custom', 'PASS'], ['custom', 'FAIL']]));
    const gate = await runAgentTestGate({ ...base, threshold: 0, reruns: 2, scorerThresholds: { custom: 100 } }, { exec: stubExec(twice, twice, twice) });
    expect(gate.scorerChecks[0]).toMatchObject({ rate: 0, ok: false });
    expect(gate.passed).toBe(false);
  });

  it('G11: a run in which the case had no results votes against its scorers too', async () => {
    const gate = await runAgentTestGate(
      { ...base, threshold: 0, reruns: 1, scorerThresholds: { coherence: 100 } },
      { exec: stubExec(run(studioCase(1, [])), run(studioCase(1, [['coherence', 'PASS']]))) },
    );
    expect(gate.votes).toEqual([{ testNumber: 1, passed: 1, runs: 2 }]);
    expect(gate.failing).toEqual([{ testNumber: 1, scorers: ['coherence'] }]);
    expect(gate.passed).toBe(false);
  });

  it('G11: a failing case that only a re-run returned is graded too', async () => {
    const gate = await runAgentTestGate(
      { ...base, reruns: 2 },
      { exec: stubExec(
        run(studioCase(1, [['coherence', 'FAIL']])),
        run(studioCase(1, [['coherence', 'PASS']]), studioCase(2, [['coherence', 'FAIL']])),
        run(studioCase(1, [['coherence', 'PASS']]), studioCase(2, [['coherence', 'FAIL']])),
      ) },
    );
    expect(gate.passRate).toEqual({ total: 2, passed: 1, rate: 50 });
    expect(gate).toMatchObject({ outcome: 'fail', passed: false, failing: [{ testNumber: 2, scorers: ['coherence'] }] });
  });

  it('G11: two entries with the same test number pass the vote only when both pass', async () => {
    const twice = run(studioCase(1, [['coherence', 'PASS']]), studioCase(1, [['coherence', 'FAIL']]));
    const gate = await runAgentTestGate({ ...base, reruns: 2 }, { exec: stubExec(twice, twice, twice) });
    expect(gate).toMatchObject({ outcome: 'fail', passed: false });
    expect(gate.failing).toEqual([{ testNumber: 1, scorers: ['coherence'] }]);
  });

  it('G11: a resume that fails still names the run and the resume command', async () => {
    const pollError = { stdout: JSON.stringify({ name: 'TestPollFailed', message: 'Failed to poll test results: boom', exitCode: 4, status: 4 }), error: Object.assign(new Error('x'), { exitCode: 4 }) };
    const gate = await runAgentTestGate({ ...base, resumeAttempts: 2 }, { exec: stubExec(ok(IN_PROGRESS), pollError) });
    expect(gate).toMatchObject({ outcome: 'error', passed: false, runId: '4KB000000000001AAA' });
    expect(gate.message).toContain('Failed to poll test results: boom');
    expect(gate.resume).toBe('sf agent test resume --job-id 4KB000000000001AAA --target-org qa');
  });
});

describe('a pass rate equal to the threshold', () => {
  // `count` test cases with one scorer each, of which the first `passed` pass.
  const run = (passed, count) => ok(JSON.stringify({
    status: 0,
    result: {
      status: 'COMPLETED',
      runId: 'R',
      testCases: Array.from({ length: count }, (_, i) => ({
        testNumber: i + 1,
        testScorerResults: [{ scorerName: 'Coherence', scorerResponse: JSON.stringify({ status: i < passed ? 'PASS' : 'FAIL', evaluationType: 'evaluator.coherence' }) }],
      })),
    },
  }));

  it('G11: 29 of 50 test cases meet a threshold of 58 percent, overall and per scorer', async () => {
    const overall = await runAgentTestGate({ ...base, threshold: 58 }, { exec: stubExec(run(29, 50)) });
    expect(overall).toMatchObject({ outcome: 'pass', passed: true, passRate: { total: 50, passed: 29, rate: 58 } });
    expect(overall.message).toBe('Pass rate 58.0% (29/50) >= threshold 58%.');

    const scorer = await runAgentTestGate({ ...base, threshold: 0, scorerThresholds: { coherence: 58 } }, { exec: stubExec(run(29, 50)) });
    expect(scorer.scorerChecks).toEqual([{ type: 'coherence', threshold: 58, rate: 58, passed: 29, total: 50, ok: true }]);
    expect(scorer.passed).toBe(true);

    const below = await runAgentTestGate({ ...base, threshold: 58 }, { exec: stubExec(run(28, 50)) });
    expect(below).toMatchObject({ outcome: 'fail', passed: false });
  });

  it('G11: every whole percent that a run of up to 200 test cases can reach exactly is met, overall and per scorer', async () => {
    const missed = [];
    for (let count = 1; count <= 200; count += 1) {
      for (let percent = 0; percent <= 100; percent += 1) {
        if ((percent * count) % 100 !== 0) continue;
        const passed = (percent * count) / 100;
        const at = await runAgentTestGate({ ...base, threshold: percent, scorerThresholds: { coherence: percent } }, { exec: stubExec(run(passed, count)) });
        if (!at.passed || at.passRate.rate !== percent || !at.scorerChecks[0].ok) missed.push(`${passed}/${count} at ${percent}`);
        if (passed === 0) continue;
        const under = await runAgentTestGate({ ...base, threshold: percent, scorerThresholds: { coherence: percent } }, { exec: stubExec(run(passed - 1, count)) });
        if (under.passRate.rate >= percent || under.scorerChecks[0].ok) missed.push(`${passed - 1}/${count} passes at ${percent}`);
      }
    }
    expect(missed).toEqual([]);
  }, 30_000);
});

describe('test cases without a numeric testNumber', () => {
  const tc = (utterance, status, testNumber) => ({
    ...(testNumber === undefined ? {} : { testNumber }),
    inputs: { utterance },
    testScorerResults: [{ scorerName: 'Coherence', scorerResponse: JSON.stringify({ status, evaluationType: 'evaluator.coherence' }) }],
  });
  const run = (...testCases) => ok(JSON.stringify({ status: 0, result: { status: 'COMPLETED', runId: 'R', testCases } }));
  const REASON = 'no test number, so its runs cannot be matched';

  it('G11: a case that always fails cannot pass because the re-runs return the cases in another order', async () => {
    const exec = () => stubExec(
      run(tc('a', 'FAIL'), tc('b', 'PASS')),
      run(tc('b', 'PASS'), tc('a', 'FAIL')),
      run(tc('b', 'PASS'), tc('a', 'FAIL')),
    );
    const gate = await runAgentTestGate({ ...base, reruns: 2 }, { exec: exec() });
    expect(gate).toMatchObject({ outcome: 'fail', passed: false, votes: [] });
    expect(gate.failing).toEqual([{ testNumber: 1, scorers: ['coherence', REASON] }, { testNumber: 2, scorers: [REASON] }]);
    expect(gate.message).toContain('2 test cases have no test number, so their runs cannot be matched and they count as failed.');

    // It meets no scorer threshold either.
    const scorer = await runAgentTestGate({ ...base, threshold: 0, reruns: 2, scorerThresholds: { coherence: 50 } }, { exec: exec() });
    expect(scorer.scorerChecks[0]).toMatchObject({ passed: 0, total: 2, ok: false });
    expect(scorer.passed).toBe(false);
  });

  it('G11: a testNumber that is not a number is no number to match on', async () => {
    for (const bad of [null, '1', 'one']) {
      const gate = await runAgentTestGate({ ...base, reruns: 2 }, { exec: stubExec(run(tc('a', 'FAIL', bad)), run(tc('a', 'PASS', bad)), run(tc('a', 'PASS', bad))) });
      expect(gate).toMatchObject({ outcome: 'fail', passed: false, failing: [{ testNumber: 1, scorers: ['coherence', REASON] }] });
      expect(gate.message).toContain('1 test case has no test number, so its runs cannot be matched and it counts as failed.');
    }
  });

  it('G11: a case without a number does not vote for the numbered case at its position, nor go missing when only a re-run returns it', async () => {
    // Case 2 fails on every run that names it; the unnumbered second case of the re-runs passes.
    const gate = await runAgentTestGate(
      { ...base, reruns: 2 },
      { exec: stubExec(run(tc('a', 'PASS', 1), tc('b', 'FAIL', 2)), run(tc('a', 'PASS', 1), tc('x', 'PASS')), run(tc('a', 'PASS', 1), tc('x', 'PASS'))) },
    );
    expect(gate.votes).toEqual([{ testNumber: 2, passed: 0, runs: 1 }]);
    expect(gate.passRate).toMatchObject({ total: 3, passed: 1 });
    expect(gate.passed).toBe(false);
  });

  it('G11: without a second graded run nothing has to be matched, so cases without a number are graded as they are', async () => {
    const pass = await runAgentTestGate({ ...base, reruns: 2 }, { exec: stubExec(run(tc('a', 'PASS'), tc('b', 'PASS'))) });
    expect(pass).toMatchObject({ outcome: 'pass', passed: true, runs: 1 });
    const half = await runAgentTestGate({ ...base, threshold: 50 }, { exec: stubExec(run(tc('a', 'FAIL'), tc('b', 'PASS'))) });
    expect(half).toMatchObject({ outcome: 'pass', passed: true });
    expect(half.failing).toEqual([{ testNumber: 1, scorers: ['coherence'] }]);
  });
});

describe('gate helpers', () => {
  it('G11: no scorer threshold is dropped because of its name', () => {
    expect(Object.entries(parseScorerThresholds(['__proto__=80', 'constructor=70']))).toEqual([['__proto__', 80], ['constructor', 70]]);
  });

  it('G11: reads scorer thresholds as type=percent, with or without the evaluator. prefix', () => {
    expect(parseScorerThresholds(undefined)).toEqual({});
    expect(parseScorerThresholds(['task_resolution=80', 'evaluator.coherence=60.5'])).toEqual({ task_resolution: 80, coherence: 60.5 });
    expect(() => parseScorerThresholds(['task_resolution'])).toThrow(/type=percent/);
    expect(() => parseScorerThresholds(['task_resolution=101'])).toThrow(/between 0 and 100/);
    expect(() => parseScorerThresholds(['=50'])).toThrow(/type=percent/);
  });

  it('G11: counts are whole numbers within their limit', () => {
    expect(parseCount(undefined, '--reruns', 9)).toBe(0);
    expect(parseCount('2', '--reruns', 9)).toBe(2);
    expect(() => parseCount('10', '--reruns', 9)).toThrow(/--reruns .* 0 to 9/);
    expect(() => parseCount('1.5', '--reruns', 9)).toThrow(/whole number/);
  });

  it('G11: reads NEW and IN_PROGRESS in any letter case as unfinished', () => {
    expect(isUnfinished({ status: 'IN_PROGRESS', runId: 'R' })).toBe(true);
    expect(isUnfinished({ status: 'in_progress', runId: 'R' })).toBe(true);
    expect(isUnfinished({ status: 'New', runId: 'R' })).toBe(true);
    // A run id with no test cases has no result to grade (U083).
    expect(isUnfinished({ status: 'COMPLETED', runId: 'R', testCases: [] })).toBe(true);
    expect(isUnfinished({ status: 'COMPLETED', runId: 'R', testCases: [{}] })).toBe(false);
    expect(isUnfinished(null)).toBe(false);
  });

  it('G11: a majority means more than half of the runs that produced the case', () => {
    const run = (pass) => caseResults({ testCases: [{ testNumber: 1, testScorerResults: [{ scorerName: 's', scorerResponse: JSON.stringify({ status: pass ? 'PASS' : 'FAIL' }) }] }] });
    expect(majorityCases([run(false), run(true)]).cases[0].passed).toBe(false); // 1 of 2 is not a majority
    expect(majorityCases([run(false), run(true), run(true)]).cases[0].passed).toBe(true);
  });
});
