import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';

vi.mock('fs-extra', () => ({
  default: {
    pathExists: vi.fn(),
    readdir: vi.fn(),
    readJson: vi.fn(),
  },
}));

vi.mock('../../src/lib/log-writer.js', () => ({
  readLatestLog: vi.fn(),
}));

import fs from 'fs-extra';
import { readLatestLog } from '../../src/lib/log-writer.js';
import {
  parseTestRunLines,
  parseQualityLines,
  readTestRuns,
  readPreflight,
  readQuality,
  readDrift,
} from '../../src/lib/gui-server/parsers.js';

beforeEach(() => vi.clearAllMocks());

// ─── parseTestRunLines ────────────────────────────────────────────────────────

describe('parseTestRunLines', () => {
  it('returns zero counts when no JSON line is present', () => {
    const result = parseTestRunLines(['[INFO] running tests', '[PASS] done']);
    expect(result).toEqual({
      passed: 0, failed: 0, errors: 0, skipped: 0,
      coverage: null, tests: [], classCoverage: [],
    });
  });

  it('parses a standard SF CLI result envelope', () => {
    const payload = {
      result: {
        summary: { passing: 10, failing: 2, skipped: 1, testRunCoverage: '85.5%' },
        tests: [
          { FullName: 'MyClass.testA', Outcome: 'Pass', RunTime: 123, Message: null },
          { FullName: 'MyClass.testB', Outcome: 'Fail', RunTime: 456, Message: 'Assert failed' },
        ],
        details: {
          runTestResult: {
            codeCoverage: [
              { name: 'OrderService', numLocations: 100, numLocationsNotCovered: 20 },
              { name: 'PaymentHandler', numLocations: 50, numLocationsNotCovered: 40 },
            ],
          },
        },
      },
    };
    const result = parseTestRunLines([JSON.stringify(payload)]);
    expect(result.passed).toBe(10);
    expect(result.failed).toBe(2);
    expect(result.skipped).toBe(1);
    expect(result.coverage).toBe(85.5);
    expect(result.tests).toHaveLength(2);
    expect(result.tests[0]).toEqual({
      name: 'MyClass.testA', status: 'pass', durationMs: 123, message: null,
    });
    expect(result.tests[1].status).toBe('fail');
  });

  it('extracts classCoverage sorted by percent ascending', () => {
    const payload = {
      result: {
        summary: { passing: 5, failing: 0, skipped: 0 },
        tests: [],
        details: {
          runTestResult: {
            codeCoverage: [
              { name: 'HighCoverage', numLocations: 100, numLocationsNotCovered: 5 },
              { name: 'LowCoverage', numLocations: 100, numLocationsNotCovered: 80 },
              { name: 'MidCoverage', numLocations: 100, numLocationsNotCovered: 40 },
            ],
          },
        },
      },
    };
    const { classCoverage } = parseTestRunLines([JSON.stringify(payload)]);
    expect(classCoverage).toHaveLength(3);
    expect(classCoverage[0].name).toBe('LowCoverage');
    expect(classCoverage[0].percent).toBe(20);
    expect(classCoverage[1].name).toBe('MidCoverage');
    expect(classCoverage[1].percent).toBe(60);
    expect(classCoverage[2].name).toBe('HighCoverage');
    expect(classCoverage[2].percent).toBe(95);
  });

  it('handles top-level codeCoverage field (aggregated output)', () => {
    const payload = {
      result: {
        summary: { passing: 3, failing: 0, skipped: 0 },
        tests: [],
        codeCoverage: [
          { name: 'SomeClass', numLocations: 20, numLocationsNotCovered: 4 },
        ],
      },
    };
    const { classCoverage } = parseTestRunLines([JSON.stringify(payload)]);
    expect(classCoverage).toHaveLength(1);
    expect(classCoverage[0].percent).toBe(80);
    expect(classCoverage[0].coveredLines).toBe(16);
    expect(classCoverage[0].totalLines).toBe(20);
  });

  it('parses classCoverage from a lines dict (totalLines/lines shape)', () => {
    // Covers the c.numLocations == null branch: coverage expressed as a
    // per-line dict where 1 = covered, 0 = not covered.
    const payload = {
      result: {
        summary: { passing: 1, failing: 0, skipped: 0 },
        tests: [],
        coverage: {
          coverage: [
            { name: 'LinesClass', lines: { '1': 1, '2': 0, '3': 1, '10': 0 } },
          ],
        },
      },
    };
    const { classCoverage } = parseTestRunLines([JSON.stringify(payload)]);
    expect(classCoverage).toHaveLength(1);
    expect(classCoverage[0].coveredLines).toBe(2);
    expect(classCoverage[0].totalLines).toBe(4);
    expect(classCoverage[0].percent).toBe(50);
    expect(classCoverage[0].uncoveredLines).toEqual([2, 10]);
  });

  it('returns zero percent when numLocations is 0', () => {
    const payload = {
      result: {
        summary: { passing: 1, failing: 0, skipped: 0 },
        tests: [],
        details: {
          runTestResult: {
            codeCoverage: [
              { name: 'EmptyClass', numLocations: 0, numLocationsNotCovered: 0 },
            ],
          },
        },
      },
    };
    const { classCoverage } = parseTestRunLines([JSON.stringify(payload)]);
    expect(classCoverage[0].percent).toBe(0);
  });

  it('skips non-JSON lines before finding the JSON payload', () => {
    const lines = [
      'Starting tests...',
      'Running batch 1...',
      JSON.stringify({ result: { summary: { passing: 7, failing: 0, skipped: 0 }, tests: [] } }),
      'Done.',
    ];
    const result = parseTestRunLines(lines);
    expect(result.passed).toBe(7);
  });

  it('normalises test field names from alternative SF CLI shapes', () => {
    const payload = {
      result: {
        summary: { passing: 1, failing: 0, skipped: 0 },
        tests: [{ methodName: 'myTest', outcome: 'Pass', runTime: 50, message: null }],
      },
    };
    const { tests } = parseTestRunLines([JSON.stringify(payload)]);
    expect(tests[0].name).toBe('myTest');
    expect(tests[0].status).toBe('pass');
    expect(tests[0].durationMs).toBe(50);
  });
});

// ─── parseQualityLines ────────────────────────────────────────────────────────

describe('parseQualityLines', () => {
  it('returns SKIPPED (never PASS) with no violations when no JSON line found', () => {
    const result = parseQualityLines(['no json here']);
    expect(result.status).toBe('SKIPPED');
    expect(result.violations).toHaveLength(0);
  });

  it('U179: does not read the retired Code Analyzer v4 (sf scanner) result as violations', () => {
    const v4 = {
      result: [
        {
          fileName: 'src/MyClass.cls',
          violations: [
            { line: 10, ruleName: 'AvoidGlobalModifier', severity: 2, message: 'Use public' },
            { line: 25, ruleName: 'ApexDoc', severity: 3, message: 'Missing doc' },
          ],
        },
      ],
    };
    const result = parseQualityLines([JSON.stringify(v4)]);
    expect(result.status).toBe('SKIPPED');
    expect(result.violations).toEqual([]);
    expect(result.unavailableMessage).toMatch(/no Code Analyzer result/i);
  });

  it('U092: no sf scanner (v4) code or comment is left in the GUI quality parser or src/commands/quality.js', () => {
    for (const file of ['../../src/lib/gui-server/parsers.js', '../../src/commands/quality.js']) {
      const source = readFileSync(new URL(file, import.meta.url), 'utf8');
      expect(source, file).not.toMatch(/sf scanner/);
    }
  });

  it('U092: neither the v4 file-grouped object nor a bare v4 file array is a scan result', () => {
    const files = [{ fileName: 'A.cls', violations: [{ line: 1, severity: 1, ruleName: 'R', message: 'M' }] }];
    for (const payload of [files, { result: files }, { result: [] }]) {
      const result = parseQualityLines([JSON.stringify(payload)]);
      expect(result.status).toBe('SKIPPED');
      expect(result.violations).toEqual([]);
    }
  });

  it('parses v5 violations and sets FAIL status', () => {
    const payload = {
      violations: [
        { rule: 'AvoidGlobalModifier', engine: 'pmd', severity: 2, message: 'Use public', primaryLocationIndex: 0, locations: [{ file: 'src/MyClass.cls', startLine: 10 }] },
        { rule: 'ApexDoc', engine: 'pmd', severity: 3, message: 'Missing doc', primaryLocationIndex: 0, locations: [{ file: 'src/MyClass.cls', startLine: 25 }] },
      ],
    };
    const result = parseQualityLines([JSON.stringify(payload)]);
    expect(result.status).toBe('FAIL');
    expect(result.violations).toHaveLength(2);
    expect(result.summary.high).toBe(1);
    expect(result.summary.medium).toBe(1);
  });

  it('parses the Code Analyzer v5 flat-violations shape (locations[primaryLocationIndex])', () => {
    const payload = {
      runDir: '/proj',
      violationCounts: { total: 2 },
      versions: { 'code-analyzer': '5.0.0' },
      violations: [
        {
          rule: 'ApexCRUDViolation', engine: 'pmd', severity: 1, message: 'Check FLS', tags: ['Security'],
          primaryLocationIndex: 1,
          locations: [
            { file: 'force-app/Other.cls', startLine: 5 },
            { file: 'force-app/MyClass.cls', startLine: 42, startColumn: 3 },
          ],
        },
        {
          rule: 'no-unused-vars', engine: 'eslint', severity: 4, message: 'Unused',
          locations: [{ file: 'force-app/lwc/x/x.js', startLine: 8 }],
        },
      ],
    };
    const result = parseQualityLines([JSON.stringify(payload)]);
    expect(result.status).toBe('FAIL');
    expect(result.violations).toHaveLength(2);
    // primary location (index 1) is used, not the first
    expect(result.violations[0]).toMatchObject({
      file: 'force-app/MyClass.cls', line: 42, rule: 'ApexCRUDViolation', engine: 'pmd', severity: 1,
    });
    // missing primaryLocationIndex falls back to locations[0]
    expect(result.violations[1]).toMatchObject({ file: 'force-app/lwc/x/x.js', line: 8, engine: 'eslint' });
    expect(result.summary.critical).toBe(1); // severity 1
    expect(result.summary.low).toBe(1); // severity 4
  });

  it('returns PASS for a v5 run with an empty violations array', () => {
    const result = parseQualityLines([JSON.stringify({ violations: [], violationCounts: { total: 0 } })]);
    expect(result.status).toBe('PASS');
    expect(result.violations).toEqual([]);
  });

  it('accumulates summary counts across severity levels', () => {
    const payload = {
      violations: [1, 2, 3, 4].map((severity) => ({
        rule: 'R', engine: 'pmd', severity, message: 'M', primaryLocationIndex: 0, locations: [{ file: 'A.cls', startLine: severity }],
      })),
    };
    const result = parseQualityLines([JSON.stringify(payload)]);
    expect(result.summary).toEqual({ critical: 1, high: 1, medium: 1, low: 1 });
  });

  it('attaches unavailableMessage when _sfdt_unavailable is present', () => {
    const payload = { result: [], _sfdt_unavailable: 'sf code-analyzer not available' };
    const result = parseQualityLines([JSON.stringify(payload)]);
    expect(result.unavailableMessage).toBe('sf code-analyzer not available');
  });

  it('handles the labelled skipped stub (status "skipped" + reason) without crashing', () => {
    const payload = {
      status: 'skipped',
      reason: 'sf code-analyzer not installed',
      result: [],
      _sfdt_unavailable: 'sf code-analyzer not available. It auto-installs with a modern sf CLI, or run: sf plugins install code-analyzer',
    };
    const result = parseQualityLines([JSON.stringify(payload)]);
    expect(result.violations).toEqual([]);
    expect(result.status).toBe('SKIPPED');
    expect(result.unavailableMessage).toContain('not installed');
    expect(result.summary).toEqual({ critical: 0, high: 0, medium: 0, low: 0 });
  });

  it('marks a crashed-scanner stub as SKIPPED with the crash reason', () => {
    const payload = {
      status: 'skipped',
      reason: 'sf code-analyzer run failed',
      result: [],
      _sfdt_unavailable: 'sf code-analyzer run failed — no violation data available for this run',
    };
    const result = parseQualityLines([JSON.stringify(payload)]);
    expect(result.status).toBe('SKIPPED');
    expect(result.unavailableMessage).toBe('sf code-analyzer run failed');
  });
});

// ─── readTestRuns ─────────────────────────────────────────────────────────────

describe('readTestRuns', () => {
  it('returns empty array when results directory does not exist', async () => {
    fs.pathExists.mockResolvedValue(false);
    expect(await readTestRuns('/logs')).toEqual([]);
  });

  it('returns empty array when readdir throws', async () => {
    fs.pathExists.mockResolvedValue(true);
    fs.readdir.mockRejectedValue(new Error('EACCES'));
    expect(await readTestRuns('/logs')).toEqual([]);
  });

  it('skips latest.json and non-json files', async () => {
    fs.pathExists.mockResolvedValue(true);
    fs.readdir.mockResolvedValue(['latest.json', 'README.txt', '20260509_120000.json']);
    fs.readJson.mockResolvedValue({
      schemaVersion: '1',
      type: 'test-run',
      timestamp: '2026-05-09T12:00:00Z',
      durationMs: 3000,
      data: { passed: 5, failed: 0, errors: 0, coverage: 80, classCoverage: [] },
    });
    const runs = await readTestRuns('/logs');
    expect(runs).toHaveLength(1);
  });

  it('skips files that fail to parse as JSON', async () => {
    // tryReadJson swallows the read/parse error and returns null, so the
    // file is skipped via the `if (!raw) continue` guard.
    fs.pathExists.mockResolvedValue(true);
    fs.readdir.mockResolvedValue(['corrupt.json']);
    fs.readJson.mockRejectedValue(new Error('Unexpected token'));
    expect(await readTestRuns('/logs')).toEqual([]);
  });

  it('parses schemaVersion 1 envelope and passes through classCoverage', async () => {
    fs.pathExists.mockResolvedValue(true);
    fs.readdir.mockResolvedValue(['20260509_120000.json']);
    const classCoverage = [
      { name: 'OrderService', coveredLines: 90, totalLines: 100, percent: 90 },
    ];
    fs.readJson.mockResolvedValue({
      schemaVersion: '1',
      type: 'test-run',
      timestamp: '2026-05-09T12:00:00Z',
      durationMs: 4000,
      data: { passed: 42, failed: 1, errors: 0, coverage: 83, classCoverage },
    });
    const runs = await readTestRuns('/logs');
    expect(runs).toHaveLength(1);
    expect(runs[0].passed).toBe(42);
    expect(runs[0].coverage).toBe(83);
    expect(runs[0].duration).toBe(4000);
    expect(runs[0].classCoverage).toEqual(classCoverage);
  });

  it('falls back to result.summary shape for legacy files', async () => {
    fs.pathExists.mockResolvedValue(true);
    fs.readdir.mockResolvedValue(['legacy.json']);
    fs.readJson.mockResolvedValue({
      result: {
        summary: {
          testStartTime: '2026-05-09T10:00:00Z',
          passing: 10,
          failing: 0,
          skipped: 0,
          testRunCoverage: '75.0%',
          testExecutionTimeInMs: 6000,
        },
      },
    });
    const runs = await readTestRuns('/logs');
    expect(runs).toHaveLength(1);
    expect(runs[0].passed).toBe(10);
    expect(runs[0].coverage).toBe(75.0);
    expect(runs[0].duration).toBe(6000);
  });

  it('falls back to raw.summary shape', async () => {
    fs.pathExists.mockResolvedValue(true);
    fs.readdir.mockResolvedValue(['flat.json']);
    fs.readJson.mockResolvedValue({
      summary: {
        testStartTime: '2026-05-08T10:00:00Z',
        passing: 3,
        failing: 1,
        skipped: 0,
        testRunCoverage: '60.0%',
        testExecutionTimeInMs: 1000,
      },
    });
    const runs = await readTestRuns('/logs');
    expect(runs[0].passed).toBe(3);
    expect(runs[0].failed).toBe(1);
  });

  it('falls back to array shape', async () => {
    fs.pathExists.mockResolvedValue(true);
    fs.readdir.mockResolvedValue(['array.json']);
    fs.readJson.mockResolvedValue([
      { outcome: 'Pass', testTimestamp: '2026-05-07T00:00:00Z' },
      { outcome: 'Fail', testTimestamp: '2026-05-07T00:00:00Z' },
    ]);
    const runs = await readTestRuns('/logs');
    expect(runs[0].passed).toBe(1);
    expect(runs[0].failed).toBe(1);
  });
});

// ─── readPreflight ────────────────────────────────────────────────────────────

describe('readPreflight', () => {
  it('returns shaped preflight data from log-writer envelope', async () => {
    readLatestLog.mockResolvedValue({
      timestamp: '2026-05-09T12:00:00Z',
      data: {
        status: 'PASS',
        checks: [
          { name: 'git', status: 'PASS', message: '' },
          { name: 'changelog', status: 'WARN', message: 'Missing entry' },
        ],
      },
    });
    const result = await readPreflight('/logs');
    expect(result.date).toBe('2026-05-09T12:00:00Z');
    expect(result.status).toBe('PASS');
    expect(result.checks).toHaveLength(2);
    expect(result.checks[0]).toEqual({ name: 'git', status: 'PASS', message: null });
    expect(result.checks[1]).toEqual({ name: 'changelog', status: 'WARN', message: 'Missing entry' });
  });

  it('returns null when no log exists and no legacy files', async () => {
    readLatestLog.mockResolvedValue(null);
    fs.readdir.mockResolvedValue([]);
    expect(await readPreflight('/logs')).toBeNull();
  });
});

// ─── readQuality ──────────────────────────────────────────────────────────────

describe('readQuality', () => {
  it('returns shaped quality data from log-writer envelope', async () => {
    readLatestLog.mockResolvedValue({
      timestamp: '2026-05-09T09:00:00Z',
      data: {
        status: 'FAIL',
        summary: { critical: 0, high: 1, medium: 2, low: 0 },
        violations: [{ file: 'A.cls', line: 5, rule: 'R', severity: 2, message: 'M' }],
        unavailableMessage: null,
      },
    });
    const result = await readQuality('/logs');
    expect(result.status).toBe('FAIL');
    expect(result.summary.high).toBe(1);
    expect(result.violations).toHaveLength(1);
    expect(result.unavailableMessage).toBeNull();
  });

  it('returns null when readLatestLog returns null', async () => {
    readLatestLog.mockResolvedValue(null);
    expect(await readQuality('/logs')).toBeNull();
  });
});

// ─── readDrift ────────────────────────────────────────────────────────────────

describe('readDrift', () => {
  it('returns shaped drift data from log-writer envelope', async () => {
    readLatestLog.mockResolvedValue({
      timestamp: '2026-05-08T08:00:00Z',
      data: {
        status: 'drift',
        components: [{ name: 'MyClass', type: 'ApexClass', drift: 'Modified' }],
      },
    });
    const result = await readDrift('/logs');
    expect(result.status).toBe('drift');
    expect(result.components).toHaveLength(1);
    expect(result.date).toBe('2026-05-08T08:00:00Z');
  });

  it('returns null when no log and no legacy files', async () => {
    readLatestLog.mockResolvedValue(null);
    fs.readdir.mockResolvedValue([]);
    expect(await readDrift('/logs')).toBeNull();
  });

  it('U021: passes on the error status and message of a failed drift run', async () => {
    readLatestLog.mockResolvedValue({
      timestamp: '2026-12-18T08:00:00Z',
      exitCode: 1,
      data: { status: 'error', components: [], error: 'The drift check exited with code 1.' },
    });
    const result = await readDrift('/logs');
    expect(result.status).toBe('error');
    expect(result.error).toBe('The drift check exited with code 1.');
    expect(result.components).toEqual([]);
  });
});
