import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('../../src/lib/pr-summary.js', () => ({ readLatestApexRun: vi.fn() }));
vi.mock('../../src/lib/script-json.js', async (importOriginal) => ({ ...(await importOriginal()), runScriptCaptured: vi.fn() }));

import { readLatestApexRun } from '../../src/lib/pr-summary.js';
import { runScriptCaptured } from '../../src/lib/script-json.js';
import { runApexTestsJson } from '../../src/lib/apex-test-run.js';

describe('runApexTestsJson guards', () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: 1_000_000 });
    runScriptCaptured.mockResolvedValue({ exitCode: 0, output: '' });
    readLatestApexRun.mockResolvedValue({
      batches: 2, unreadable: [], passed: 3, failed: 0, skipped: 0, failures: [], testRunCoverage: null, orgWideCoverage: 80,
    });
  });
  afterEach(() => vi.useRealTimers());

  it('accepts result files a few milliseconds older than the start', async () => {
    await runApexTestsJson({}, {});
    expect(readLatestApexRun.mock.calls[0][1].since).toBeLessThanOrEqual(1_000_000 - 10);
  });

  it('does not report org-wide coverage as the coverage of the run', async () => {
    const { coverage } = await runApexTestsJson({}, {});
    expect(coverage).toMatchObject({ testRun: null, orgWide: 80 });
  });

  const withRunCoverage = (testRunCoverage) =>
    readLatestApexRun.mockResolvedValue({ batches: 1, unreadable: [], passed: 3, failed: 0, skipped: 0, failures: [], testRunCoverage, orgWideCoverage: 80 });

  it('U081: coverage of the run below testConfig.coverageThreshold is a field of the result, not a failure', async () => {
    withRunCoverage(50);
    const { coverage } = await runApexTestsJson({ testConfig: { coverageThreshold: 75 } }, {});
    expect(coverage).toEqual({ testRun: 50, orgWide: 80, threshold: 75, belowThreshold: true });
  });

  it('U081: coverage at the threshold is not below it, and a run without coverage of its own is not compared', async () => {
    withRunCoverage(75);
    expect((await runApexTestsJson({ testConfig: { coverageThreshold: 75 } }, {})).coverage).toMatchObject({ threshold: 75, belowThreshold: false });
    withRunCoverage(null);
    expect((await runApexTestsJson({ testConfig: { coverageThreshold: 75 } }, {})).coverage).toMatchObject({ threshold: 75, belowThreshold: null });
  });

  it('U081: without a configured threshold the runner compares with 75, and so does the result', async () => {
    withRunCoverage(50);
    expect((await runApexTestsJson({}, {})).coverage).toMatchObject({ threshold: 75, belowThreshold: true });
  });

  it('U078: --suite-names, --tests and --test-level reach the runner of a --json run', async () => {
    await runApexTestsJson({}, { suiteNames: 'Nightly', org: 'qa' });
    expect(runScriptCaptured.mock.calls.at(-1)[2].env).toMatchObject({ SFDT_TEST_SUITES: 'Nightly', SFDT_TEST_LEVEL: 'RunSpecifiedTests', SFDT_TARGET_ORG: 'qa' });
    await runApexTestsJson({}, { testLevel: 'RunLocalTests' });
    expect(runScriptCaptured.mock.calls.at(-1)[2].env).toEqual({ SFDT_TEST_LEVEL: 'RunLocalTests' });
  });

  it('U078: flags that contradict each other are refused with --json too, before anything runs', async () => {
    const runs = runScriptCaptured.mock.calls.length;
    await expect(runApexTestsJson({}, { testLevel: 'RunLocalTests', classNames: 'A_Test' })).rejects.toThrow(/--test-level RunLocalTests.*--class-names/);
    expect(runScriptCaptured.mock.calls).toHaveLength(runs);
  });
});
