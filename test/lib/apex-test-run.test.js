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
    expect(coverage).toEqual({ testRun: null, orgWide: 80 });
  });
});
