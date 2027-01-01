import fs from 'fs-extra';
import path from 'path';
import { readLatestLog } from '../log-writer.js';
import { tryReadJson, safeReaddir } from './shared.js';

export function parseTestRunLines(lines) {
  // GUARD(test: test/lib/gui-server-parsers.test.js::skips JSON that a wrapper script prints before the test result): wrapper scripts can print other JSON before the test result
  const jsonLine = lines.find((l) => {
    try { const p = JSON.parse(l); return p && (p.result || p.summary || Array.isArray(p)); }
    catch { return false; }
  });
  if (!jsonLine) return { passed: 0, failed: 0, errors: 0, skipped: 0, coverage: null, tests: [], classCoverage: [] };
  const raw = JSON.parse(jsonLine);
  const summary = raw.result?.summary ?? raw.summary ?? {};
  const tests = (raw.result?.tests ?? raw.tests ?? []).map((t) => ({
    name: t.FullName ?? t.methodName ?? t.name ?? 'unknown',
    status: (t.Outcome ?? t.outcome ?? t.status ?? 'unknown').toLowerCase(),
    durationMs: t.RunTime ?? t.runTime ?? null,
    message: t.Message ?? t.message ?? null,
  }));
  // GUARD(test: test/lib/gui-server-parsers.test.js::parses classCoverage from a lines dict): sf puts coverage under different keys per test level
  const rawCoverageArr =
    raw.result?.codeCoverage ??
    raw.result?.details?.runTestResult?.codeCoverage ??
    raw.result?.coverage?.coverage ??
    [];

  const classCoverage = rawCoverageArr.map((c) => {
    if (c.numLocations != null) {
      const total = c.numLocations;
      const notCovered = c.numLocationsNotCovered ?? 0;
      const covered = total - notCovered;
      return { name: c.name ?? '', coveredLines: covered, totalLines: total, percent: total > 0 ? Math.round((covered / total) * 100) : 0 };
    }
    const lineEntries = Object.entries(c.lines ?? {});
    const total = lineEntries.length || (c.totalLines ?? 0);
    const covered = lineEntries.filter(([, v]) => v === 1).length;
    const uncoveredLines = lineEntries.filter(([, v]) => v === 0).map(([k]) => parseInt(k, 10)).sort((a, b) => a - b);
    return { name: c.name ?? '', coveredLines: covered, totalLines: total, percent: total > 0 ? Math.round((covered / total) * 100) : 0, uncoveredLines };
  }).sort((a, b) => a.percent - b.percent);
  return {
    passed: summary.passing ?? 0,
    failed: summary.failing ?? 0,
    errors: 0,
    skipped: summary.skipped ?? 0,
    coverage: summary.testRunCoverage ? parseFloat(summary.testRunCoverage) : null,
    tests,
    classCoverage,
  };
}

const isSkippedMarker = (p) => !!p && !Array.isArray(p) && (p.status === 'skipped' || !!p._sfdt_unavailable);
const isAnalyzerResult = (p) => !!p && !Array.isArray(p) && (Array.isArray(p.violations) || isSkippedMarker(p));

/**
 * Find the analyzer result in the script's output lines. Code Analyzer v5 writes
 * its JSON indented over many lines (code-analyzer-core's results formatter uses
 * JSON.stringify(..., 2)), so a result that is not on one line is read from the
 * line that opens it (a bare `{` or `[`) to the line that closes it.
 */
function findAnalyzerResult(lines) {
  // GUARD(test: test/lib/gui-server-parsers.test.js::reads the last result in the output, because text from the repository can come before it): a file name could pass off a clean result as the scan
  for (const l of [...lines].reverse()) {
    try {
      const p = JSON.parse(l);
      if (isAnalyzerResult(p)) return p;
    } catch { }
  }
  for (let i = 0; i < lines.length; i++) {
    const open = String(lines[i]).trim();
    if (open !== '{' && open !== '[') continue;
    let buf = '';
    for (let j = i; j < lines.length; j++) {
      buf += `${lines[j]}\n`;
      const close = String(lines[j]).trim();
      if (!close.startsWith('}') && !close.startsWith(']')) continue;
      try {
        const p = JSON.parse(buf);
        if (isAnalyzerResult(p)) return p;
        break;
      } catch { }
    }
  }
  return null;
}

export function parseQualityLines(lines) {
  const raw = findAnalyzerResult(lines ?? []);
  // GUARD(test: test/lib/gui-server-parsers.test.js::with no violations when no JSON line found): a scan without a result must never read as a clean pass
  if (!raw) {
    return {
      status: 'SKIPPED',
      summary: { critical: 0, high: 0, medium: 0, low: 0 },
      violations: [],
      unavailableMessage: 'no Code Analyzer result found in the scan output',
    };
  }

  const violations = (Array.isArray(raw.violations) ? raw.violations : []).map((v) => {
    const idx = Number.isInteger(v.primaryLocationIndex) ? v.primaryLocationIndex : 0;
    const loc = (Array.isArray(v.locations) && (v.locations[idx] || v.locations[0])) || {};
    return {
      file: loc.file ?? '',
      line: loc.startLine ?? 0,
      rule: v.rule ?? '',
      engine: v.engine ?? '',
      severity: typeof v.severity === 'number' ? v.severity : 3,
      message: v.message ?? '',
    };
  });
  const summary = violations.reduce(
    (acc, v) => {
      if (v.severity === 1) acc.critical++;
      else if (v.severity === 2) acc.high++;
      else if (v.severity === 3) acc.medium++;
      else acc.low++;
      return acc;
    },
    { critical: 0, high: 0, medium: 0, low: 0 }
  );
  // GUARD(test: test/lib/gui-server-parsers.test.js::handles the labelled skipped stub): a skipped or crashed scanner must never read as a clean pass
  const skipped = isSkippedMarker(raw);
  const result = {
    status: skipped ? 'SKIPPED' : violations.length === 0 ? 'PASS' : 'FAIL',
    summary,
    violations,
  };
  if (skipped) {
    result.unavailableMessage = raw.reason ?? raw._sfdt_unavailable ?? 'code scan skipped';
  }
  return result;
}

export async function readTestRuns(logDir) {
  const resultsDir = path.join(logDir, 'test-results');
  if (!(await fs.pathExists(resultsDir))) return [];

  let entries;
  try {
    entries = await fs.readdir(resultsDir);
  } catch {
    return [];
  }

  const jsonFiles = entries
    .filter((f) => f.endsWith('.json') && f !== 'latest.json' && !f.startsWith('batch_') && !f.startsWith('local_'))
    .sort()
    .reverse();

  const runs = [];

  for (const file of jsonFiles) {
    const raw = await tryReadJson(path.join(resultsDir, file));
    if (!raw) continue;

    if (raw.schemaVersion === '1' && raw.type === 'test-run') {
      const d = raw.data ?? {};
      runs.push({
        file,
        date: raw.timestamp,
        passed: d.passed ?? 0,
        failed: d.failed ?? 0,
        errors: d.errors ?? 0,
        coverage: d.coverage ?? undefined,
        duration: raw.durationMs ?? undefined,
        tests: d.tests ?? [],
        classCoverage: d.classCoverage ?? [],
      });
      continue;
    }

    if (raw.result) {
      const r = raw.result;
      runs.push({
        file,
        date: r.summary?.testStartTime ?? raw.timestamp ?? file,
        passed: r.summary?.passing ?? 0,
        failed: r.summary?.failing ?? 0,
        errors: 0,
        skipped: r.summary?.skipped ?? 0,
        coverage: r.summary?.testRunCoverage ? parseFloat(r.summary.testRunCoverage) : undefined,
        duration: r.summary?.testExecutionTimeInMs ?? undefined,
      });
    } else if (raw.summary) {
      runs.push({
        file,
        date: raw.summary.testStartTime ?? raw.timestamp ?? file,
        passed: raw.summary.passing ?? 0,
        failed: raw.summary.failing ?? 0,
        errors: 0,
        skipped: raw.summary.skipped ?? 0,
        coverage: raw.summary.testRunCoverage ? parseFloat(raw.summary.testRunCoverage) : undefined,
        duration: raw.summary.testExecutionTimeInMs ?? undefined,
      });
    } else if (Array.isArray(raw)) {
      const passed = raw.filter((t) => t.outcome === 'Pass').length;
      const failed = raw.filter((t) => t.outcome === 'Fail').length;
      runs.push({ file, date: raw[0]?.testTimestamp ?? file, passed, failed, errors: 0 });
    }
  }

  return runs;
}

export async function readPreflight(logDir) {
  const log = await readLatestLog(logDir, 'preflight');
  if (log) {
    return {
      date: log.timestamp,
      status: log.data.status,
      checks: (log.data.checks ?? []).map((c) => ({
        name: c.name,
        status: c.status,
        message: c.message || null,
      })),
    };
  }

  const files = await safeReaddir(logDir);
  const legacyFiles = files
    .filter((f) => f.startsWith('preflight_') && f.endsWith('.json'))
    .sort()
    .reverse();
  if (!legacyFiles.length) return null;
  return tryReadJson(path.join(logDir, legacyFiles[0]));
}

export async function readQuality(logDir) {
  const log = await readLatestLog(logDir, 'quality');
  if (log) {
    return {
      date: log.timestamp,
      status: log.data.status,
      summary: log.data.summary ?? { critical: 0, high: 0, medium: 0, low: 0 },
      violations: log.data.violations ?? [],
      unavailableMessage: log.data.unavailableMessage ?? null,
    };
  }
  return null;
}

export async function readDrift(logDir) {
  const log = await readLatestLog(logDir, 'drift');
  if (log) {
    return {
      date: log.timestamp,
      status: log.data.status,
      components: log.data.components ?? [],
      ...(log.data.error ? { error: log.data.error } : {}),
    };
  }

  const files = await safeReaddir(logDir);
  const legacyFiles = files
    .filter((f) => f.startsWith('drift_') && f.endsWith('.json'))
    .sort()
    .reverse();
  if (!legacyFiles.length) return null;
  return tryReadJson(path.join(logDir, legacyFiles[0]));
}

export async function readCompare(logDir) {
  return tryReadJson(path.join(logDir, 'compare-latest.json'));
}

export async function readScan(logDir) {
  return tryReadJson(path.join(logDir, 'scan-latest.json'));
}
