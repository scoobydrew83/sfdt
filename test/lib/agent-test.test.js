import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import {
  buildAgentTestArgs,
  parseThreshold,
  computePassRate,
  parseAgentTestResult,
  caseResults,
  scorerSummary,
  failingCases,
  junitFilePath,
  formatAgentTestSummary,
  gradeAgentTestRun,
} from '../../src/lib/agent-test.js';

const FIXTURES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', 'sf-2.161.16');

describe('buildAgentTestArgs', () => {
  it('builds a run with the required spec + org and a default 30-minute wait', () => {
    expect(buildAgentTestArgs({ spec: 'MyAgentTest' }, 'dev')).toEqual([
      'agent', 'test', 'run', '--api-name', 'MyAgentTest', '--target-org', 'dev', '--wait', '30', '--json',
    ]);
  });

  it('throws when no org is resolved', () => {
    expect(() => buildAgentTestArgs({ spec: 'X' }, undefined)).toThrow(/No org specified/);
    expect(() => buildAgentTestArgs({ spec: 'X' }, '')).toThrow(/No org specified/);
  });

  it('throws when no spec is given', () => {
    expect(() => buildAgentTestArgs({}, 'dev')).toThrow(/--spec .* is required/);
  });

  it('honours an explicit positive --wait', () => {
    const args = buildAgentTestArgs({ spec: 'X', wait: '5' }, 'dev');
    expect(args[args.indexOf('--wait') + 1]).toBe('5');
  });

  it('rejects a --wait that would defeat the gate (0, negative, or non-integer)', () => {
    expect(() => buildAgentTestArgs({ spec: 'X', wait: 0 }, 'dev')).toThrow(/must be a whole number of minutes >= 1/);
    expect(() => buildAgentTestArgs({ spec: 'X', wait: '0' }, 'dev')).toThrow(/defeat the CI gate/);
    expect(() => buildAgentTestArgs({ spec: 'X', wait: '-5' }, 'dev')).toThrow(/>= 1/);
    expect(() => buildAgentTestArgs({ spec: 'X', wait: '2.5' }, 'dev')).toThrow(/whole number/);
  });
});

describe('test runner', () => {
  it('U085: passes --test-runner through to sf agent test run for either runner', () => {
    expect(buildAgentTestArgs({ spec: 'Studio_Test', testRunner: 'agentforce-studio' }, 'dev')).toEqual([
      'agent', 'test', 'run', '--api-name', 'Studio_Test', '--target-org', 'dev', '--wait', '30',
      '--test-runner', 'agentforce-studio', '--json',
    ]);
    const legacy = buildAgentTestArgs({ spec: 'Eval_Test', testRunner: 'testing-center' }, 'dev');
    expect(legacy[legacy.indexOf('--test-runner') + 1]).toBe('testing-center');
  });

  it('U085: leaves the runner to the CLI when none is given, and rejects one the CLI does not offer', () => {
    expect(buildAgentTestArgs({ spec: 'X' }, 'dev')).not.toContain('--test-runner');
    expect(() => buildAgentTestArgs({ spec: 'X', testRunner: 'studio' }, 'dev')).toThrow(/agentforce-studio, testing-center/);
  });

  it('U085: names both definition types when the spec is missing', () => {
    expect(() => buildAgentTestArgs({}, 'dev')).toThrow(/AiEvaluationDefinition or AiTestingDefinition/);
  });
});

describe('JUnit output and the summary', () => {
  it('U086: --junit <dir> maps to --result-format junit and --output-dir <dir>', () => {
    const args = buildAgentTestArgs({ spec: 'X', junit: 'agent-test-results' }, 'dev');
    expect(args).toEqual([
      'agent', 'test', 'run', '--api-name', 'X', '--target-org', 'dev', '--wait', '30',
      '--result-format', 'junit', '--output-dir', 'agent-test-results', '--json',
    ]);
    // sf names the file test-result-<runId>.xml (plugin-agent 2.4.1 lib/handleTestResults.js).
    expect(junitFilePath('agent-test-results', 'RUN_ID_PLACEHOLDER_1')).toBe(
      path.join('agent-test-results', 'test-result-RUN_ID_PLACEHOLDER_1.xml'),
    );
    expect(junitFilePath('agent-test-results', null)).toBeNull();
    expect(() => buildAgentTestArgs({ spec: 'X', junit: true }, 'dev')).toThrow(/--junit/);
  });

  it('U086: lists the failing cases with the scorers that failed', () => {
    expect(failingCases(caseResults(studioScorers))).toEqual([{ testNumber: 2, scorers: ['task_resolution'] }]);
  });

  it('U086: the summary carries the pass rate and the failing cases', () => {
    const cases = caseResults(studioScorers);
    const summary = formatAgentTestSummary({
      spec: 'Studio_Test',
      org: 'qa',
      passed: false,
      passRate: computePassRate(studioScorers),
      failing: failingCases(cases),
      junitFile: 'agent-test-results/test-result-RUN_ID_PLACEHOLDER_1.xml',
    });
    expect(summary.markdown).toContain('### SFDT Agentforce Test — ❌ failed');
    expect(summary.markdown).toContain('- **Pass rate:** 66.7% (2/3 test cases)');
    expect(summary.markdown).toContain('| 2 | task_resolution |');
    expect(summary.markdown).toContain('agent-test-results/test-result-RUN_ID_PLACEHOLDER_1.xml');
    expect(summary.text).toBe(
      'Agent test "Studio_Test" failed. Pass rate 66.7% (2/3 test cases). Failing: #2 (task_resolution).',
    );
  });

  it('U086: the summary says when there is no parsed result to report', () => {
    const summary = formatAgentTestSummary({ spec: 'X', org: 'qa', passed: true, passRate: null, failing: [] });
    expect(summary.text).toBe('Agent test "X" passed.');
    expect(summary.markdown).not.toContain('Pass rate');
  });

  it('U086: a backslash or a pipe in a scorer name does not break the failing-case table', () => {
    const { markdown } = formatAgentTestSummary({ spec: 'X', org: 'qa', passed: false, failing: [{ testNumber: 1, scorers: ['a\\|b'] }] });
    expect(markdown).toContain('| 1 | a\\\\\\|b |');
  });
});

describe('parseThreshold', () => {
  it('returns null when unset (exit-code gate stays authoritative)', () => {
    expect(parseThreshold(undefined)).toBeNull();
    expect(parseThreshold('')).toBeNull();
  });

  it('accepts a percentage 0-100', () => {
    expect(parseThreshold('80')).toBe(80);
    expect(parseThreshold(0)).toBe(0);
    expect(parseThreshold('100')).toBe(100);
  });

  it('rejects out-of-range or non-numeric values', () => {
    expect(() => parseThreshold('-1')).toThrow(/between 0 and 100/);
    expect(() => parseThreshold('101')).toThrow(/between 0 and 100/);
    expect(() => parseThreshold('abc')).toThrow(/between 0 and 100/);
  });
});

describe('computePassRate', () => {
  // Field names pinned from salesforcecli/plugin-agent handleTestResults.ts.
  it('grades the new Agentforce Studio shape (testScorerResults[].scorerResponse)', () => {
    const result = {
      status: 'COMPLETED',
      testCases: [
        { testScorerResults: [{ scorerResponse: '{"status":"PASS"}' }, { scorerResponse: '{"status":"PASS"}' }] },
        { testScorerResults: [{ scorerResponse: '{"status":"PASS"}' }, { scorerResponse: '{"status":"FAIL"}' }] },
      ],
    };
    expect(computePassRate(result)).toEqual({ total: 2, passed: 1, rate: 50 });
  });

  it('grades the legacy shape (testResults[].result)', () => {
    const result = {
      subjectName: 'MyBot',
      testCases: [
        { testResults: [{ result: 'PASS' }, { result: 'PASS' }] },
        { testResults: [{ result: 'PASS' }, { result: 'PASS' }] },
        { testResults: [{ result: 'PASS' }, { result: 'FAIL' }] },
        { testResults: [{ result: 'PASS' }, { result: 'PASS' }] },
      ],
    };
    expect(computePassRate(result)).toEqual({ total: 4, passed: 3, rate: 75 });
  });

  it('treats an unparseable scorer as not-passing rather than crashing', () => {
    const result = { testCases: [{ testScorerResults: [{ scorerResponse: 'not json' }] }] };
    expect(computePassRate(result)).toEqual({ total: 1, passed: 0, rate: 0 });
  });

  it('returns null when there are no recognisable test cases', () => {
    expect(computePassRate({})).toBeNull();
    expect(computePassRate({ testCases: [] })).toBeNull();
    expect(computePassRate(null)).toBeNull();
  });
});

// Built from the installed CLI's sources, not captured from a run: see
// test/fixtures/sf-2.161.16/README.md.
const studioScorers = JSON.parse(
  readFileSync(path.join(FIXTURES, 'agent-test-run-studio-scorers.json'), 'utf-8'),
).result;
const legacyMetrics = () =>
  JSON.parse(readFileSync(path.join(FIXTURES, 'agent-test-run-legacy-metrics.json'), 'utf-8')).result;

describe('legacy (Testing Center) grading', () => {
  it('G11: the output_latency_milliseconds metric never fails a case, as the CLI treats it', () => {
    // Every assertion and scored metric is PASS; the latency metric has result null.
    const result = legacyMetrics();
    expect(computePassRate(result)).toEqual({ total: 2, passed: 2, rate: 100 });
    const latency = caseResults(result)[0].scorers.find((s) => s.type === 'output_latency_milliseconds');
    expect(latency.passed).toBe(true);
    // Also with FAILURE: the CLI's table shows it as passed ("will never fail").
    result.testCases[0].testResults.find((r) => r.name === 'output_latency_milliseconds').result = 'FAILURE';
    expect(computePassRate(result).passed).toBe(2);
  });

  it('G11: one legacy assertion FAILURE fails its case, with the latency metric present', () => {
    const result = legacyMetrics();
    result.testCases[1].testResults.find((r) => r.name === 'actions_assertion').result = 'FAILURE';
    expect(computePassRate(result)).toEqual({ total: 2, passed: 1, rate: 50 });
    expect(failingCases(caseResults(result))).toEqual([{ testNumber: 2, scorers: ['actions_assertion'] }]);
  });

  it('G11: a legacy entry with result null that is not the latency metric fails its case (fail closed)', () => {
    // The CLI counts only `result === 'PASS'` (and the latency metric) as passed
    // in its table, TAP output and pass percentages.
    const result = legacyMetrics();
    result.testCases[0].testResults.find((r) => r.name === 'completeness').result = null;
    expect(computePassRate(result)).toEqual({ total: 2, passed: 1, rate: 50 });
    expect(failingCases(caseResults(result))).toEqual([{ testNumber: 1, scorers: ['completeness'] }]);
  });
});

describe('no pass without positive evidence', () => {
  const envelope = (result, status = 0) => JSON.stringify({ status, result, warnings: [] });

  it('G11: a legacy test case that did not complete fails, even when its results all read PASS', () => {
    // plugin-agent run.js exits 1 for a case with status ERROR, and agents
    // agentTester.js counts a case as passing only when its status is completed.
    for (const status of ['ERROR', 'TERMINATED', 'IN_PROGRESS']) {
      const result = legacyMetrics();
      result.testCases[1].status = status;
      expect(computePassRate(result)).toEqual({ total: 2, passed: 1, rate: 50 });
      expect(failingCases(caseResults(result))).toEqual([{ testNumber: 2, scorers: [`case status ${status}`] }]);
    }
    const lower = legacyMetrics();
    lower.testCases[1].status = 'completed';
    expect(computePassRate(lower).passed).toBe(2);
  });

  it('G11: a legacy test case with only the latency metric fails: that metric never fails, so it shows nothing', () => {
    const result = legacyMetrics();
    result.testCases[0].testResults = result.testCases[0].testResults.filter((r) => r.name === 'output_latency_milliseconds');
    expect(result.testCases[0].testResults).toHaveLength(1);
    expect(computePassRate(result)).toEqual({ total: 2, passed: 1, rate: 50 });
    expect(failingCases(caseResults(result))).toEqual([{ testNumber: 1, scorers: ['no result'] }]);
  });

  it('G11: a run that ended with a status other than COMPLETED is no pass, whatever its cases say', () => {
    for (const status of ['TERMINATED', 'FAILED', 'ERROR']) {
      const g = gradeAgentTestRun({ stdout: envelope({ ...legacyMetrics(), status }), exitedZero: true, threshold: 50 });
      expect(g).toMatchObject({ outcome: 'fail', passed: false, passRate: { rate: 100 } });
      expect(g.message).toContain(`status ${status}`);
    }
    expect(gradeAgentTestRun({ stdout: envelope(legacyMetrics()), exitedZero: true }).passed).toBe(true);
  });

  it('G11: a non-zero status in the JSON envelope is no pass, even when the process exit code was lost', () => {
    const g = gradeAgentTestRun({ stdout: envelope(legacyMetrics(), 1), exitedZero: true });
    expect(g).toMatchObject({ outcome: 'fail', passed: false });
    expect(g.message).toMatch(/sf exited 1/);
  });

  it('G11: a blank --threshold is refused instead of being read as 0 percent', () => {
    expect(() => parseThreshold('  ')).toThrow(/between 0 and 100/);
  });

  it('G11: a scorer that appears twice in a case passes it only when both pass', () => {
    // Legacy custom evaluations can share one name (for example string_comparison).
    const twice = (second) => ({ testCases: [{ testNumber: 1, testResults: [{ name: 'string_comparison', result: 'PASS' }, { name: 'string_comparison', result: second }] }] });
    expect(scorerSummary(caseResults(twice('FAILURE')))).toEqual({ string_comparison: { passed: 0, total: 1, rate: 0 } });
    expect(scorerSummary(caseResults(twice('PASS')))).toEqual({ string_comparison: { passed: 1, total: 1, rate: 100 } });
  });

  it('G11: a case with no usable result counts against every scorer', () => {
    const result = structuredClone(studioScorers);
    result.testCases[1].testScorerResults = [];
    expect(scorerSummary(caseResults(result))).toEqual({
      topic_sequence_match: { passed: 2, total: 3, rate: 200 / 3 },
      task_resolution: { passed: 2, total: 3, rate: 200 / 3 },
    });
  });

  it('G11: the latency metric is not counted as a passing scorer', () => {
    expect(Object.keys(scorerSummary(caseResults(legacyMetrics())))).not.toContain('output_latency_milliseconds');
  });

  it('G11: a scorer named like an Object member is counted like any other', () => {
    const cases = caseResults({ testCases: [{ testNumber: 1, testResults: [{ name: '__proto__', result: 'PASS' }, { name: 'constructor', result: 'FAILURE' }] }] });
    const summary = scorerSummary(cases);
    expect(summary.constructor).toEqual({ passed: 0, total: 1, rate: 0 });
    expect({}.total).toBeUndefined();
  });
});

describe('scorer statuses and types', () => {
  it('U084: grades a scorer status in any letter case, as the CLI does (isPassStatus)', () => {
    // Cases 1 and 3 pass with "Pass" / "pass" statuses; case 2 has a "Fail".
    expect(computePassRate(studioScorers)).toEqual({ total: 3, passed: 2, rate: 200 / 3 });
  });

  it('U084: only Agentforce Studio statuses are read in any letter case; a legacy result must be exactly PASS, as the CLI compares it', () => {
    // plugin-agent 2.4.1 handleTestResults.js compares legacy results with `=== 'PASS'`.
    const legacy = (result) => ({ subjectName: 'Example_Agent', testCases: [{ testResults: [{ name: 'topic_assertion', result }] }] });
    expect(computePassRate(legacy('PASS'))).toEqual({ total: 1, passed: 1, rate: 100 });
    expect(computePassRate(legacy('Pass'))).toEqual({ total: 1, passed: 0, rate: 0 });
  });

  it('U084: names each scorer by evaluationType inside scorerResponse, not by its display name', () => {
    const cases = caseResults(studioScorers);
    expect(cases.map((c) => c.passed)).toEqual([true, false, true]);
    expect(cases[1].scorers).toEqual([
      { type: 'topic_sequence_match', name: 'Topic Sequence Match', passed: true },
      { type: 'task_resolution', name: 'Task Resolution Evaluation', passed: false },
    ]);
    expect(scorerSummary(cases)).toEqual({
      topic_sequence_match: { passed: 3, total: 3, rate: 100 },
      task_resolution: { passed: 2, total: 3, rate: 200 / 3 },
    });
  });

  it('U084: falls back to the scorer name when scorerResponse carries no evaluationType', () => {
    const cases = caseResults({ testCases: [{ testNumber: 1, testScorerResults: [{ scorerName: 'my_scorer', scorerResponse: '{"status":"PASS"}' }] }] });
    expect(cases[0].scorers[0]).toEqual({ type: 'my_scorer', name: 'my_scorer', passed: true });
  });
});

describe('parseAgentTestResult', () => {
  it('unwraps the sf --json envelope (.result)', () => {
    const stdout = JSON.stringify({ status: 0, result: { testCases: [] }, warnings: [] });
    expect(parseAgentTestResult(stdout)).toEqual({ testCases: [] });
  });

  it('returns null for non-JSON stdout', () => {
    expect(parseAgentTestResult('Deploying...\nDone')).toBeNull();
    expect(parseAgentTestResult('')).toBeNull();
    expect(parseAgentTestResult(undefined)).toBeNull();
  });
});

describe('gradeAgentTestRun', () => {
  const envelope = (result) => JSON.stringify({ status: 0, result, warnings: [] });

  it('U083: a completed status with a run id but no test cases is unfinished, not a pass', () => {
    const g = gradeAgentTestRun({ stdout: envelope({ status: 'COMPLETED', runId: '4KB000000000001AAA', testCases: [] }), exitedZero: true, org: 'qa' });
    expect(g.outcome).toBe('unfinished');
    expect(g.passed).toBe(false);
    expect(g.resume).toBe('sf agent test resume --job-id 4KB000000000001AAA --target-org qa');
  });

  it('U083: status NEW (enqueued, not run) is unfinished', () => {
    const g = gradeAgentTestRun({ stdout: envelope({ status: 'NEW', runId: '4KB000000000001AAA' }), exitedZero: true });
    expect(g.outcome).toBe('unfinished');
  });

  it('U082: a non-zero exit code never grades as a pass, whatever the pass rate', () => {
    const g = gradeAgentTestRun({
      stdout: envelope({ status: 'COMPLETED', runId: 'r', testCases: [{ testResults: [{ result: 'PASS' }] }] }),
      exitedZero: false,
      exitCode: 1,
    });
    expect(g.passRate.rate).toBe(100);
    expect(g.outcome).toBe('fail');
    expect(g.passed).toBe(false);
    expect(g.message).toMatch(/sf exited 1/);
  });

  it('U082: without a threshold the bar is 100%', () => {
    const g = gradeAgentTestRun({
      stdout: envelope({ status: 'COMPLETED', runId: 'r', testCases: [{ testResults: [{ result: 'PASS' }] }, { testResults: [{ result: 'FAILURE' }] }] }),
      exitedZero: true,
    });
    expect(g.threshold).toBe(100);
    expect(g.outcome).toBe('fail');
  });
});
