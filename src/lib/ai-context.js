import fs from 'fs-extra';
import path from 'path';
import { execa } from 'execa';

const SFDX_PROJECT_FILE = 'sfdx-project.json';

/**
 * Resolve the log directory from config, mirroring explain.js logic.
 */
export function resolveLogDir(config) {
  if (config.logDir) {
    return path.isAbsolute(config.logDir)
      ? config.logDir
      : path.join(config._projectRoot, config.logDir);
  }
  return path.join(config._projectRoot, 'logs');
}

/**
 * Build a PROJECT CONTEXT section string from config and sfdx-project.json.
 * All fields are optional — missing values are silently omitted.
 */
export async function buildProjectContext(config) {
  const lines = [];

  if (config.projectName) lines.push(`- Project: ${config.projectName}`);
  if (config.defaultOrg) lines.push(`- Org: ${config.defaultOrg}`);
  if (config.sourceApiVersion) lines.push(`- API Version: ${config.sourceApiVersion}`);
  if (config.defaultSourcePath) lines.push(`- Source Path: ${config.defaultSourcePath}`);

  const threshold = config.deployment?.coverageThreshold ?? config.testConfig?.coverageThreshold;
  if (threshold != null) lines.push(`- Coverage Threshold: ${threshold}%`);

  if (config.testConfig?.testLevel) lines.push(`- Test Level: ${config.testConfig.testLevel}`);

  const testClasses = config.testConfig?.testClasses;
  if (Array.isArray(testClasses) && testClasses.length) {
    lines.push(`- Test Classes: ${testClasses.join(', ')}`);
  }

  const apexClasses = config.testConfig?.apexClasses;
  if (Array.isArray(apexClasses) && apexClasses.length) {
    lines.push(`- Apex Classes Under Test: ${apexClasses.join(', ')}`);
  }

  // Read namespace from sfdx-project.json if present
  try {
    const sfdxPath = path.join(config._projectRoot, SFDX_PROJECT_FILE);
    const sfdxProject = await fs.readJson(sfdxPath);
    if (sfdxProject.namespace) lines.push(`- Namespace: ${sfdxProject.namespace}`);
  } catch {
    // sfdx-project.json absent or unreadable — skip
  }

  if (!lines.length) return '';
  return '## PROJECT CONTEXT\n' + lines.join('\n');
}

/**
 * Read the last `limit` test runs from logs/test-results/*.json.
 * Handles all three SF CLI output formats.
 * Returns [] if directory missing or no parseable files.
 */
export async function readLatestTestRuns(config, limit = 3) {
  const logDir = resolveLogDir(config);
  const resultsDir = path.join(logDir, 'test-results');

  if (!(await fs.pathExists(resultsDir))) return [];

  let entries;
  try {
    entries = await fs.readdir(resultsDir);
  } catch {
    return [];
  }

  const jsonFiles = entries.filter((f) => f.endsWith('.json') && f !== 'latest.json').sort().reverse();
  const runs = [];

  for (const file of jsonFiles) {
    if (runs.length >= limit) break;
    let raw;
    try {
      raw = await fs.readJson(path.join(resultsDir, file));
    } catch {
      continue;
    }

    // New structured envelope format
    if (raw?.schemaVersion === '1' && raw.type === 'test-run') {
      const d = raw.data ?? {};
      runs.push({
        date: raw.timestamp,
        passed: d.passed ?? 0,
        failed: d.failed ?? 0,
        errors: d.errors ?? 0,
        coverage: d.coverage ?? undefined,
        duration: raw.durationMs ?? undefined,
      });
      continue;
    }

    if (raw?.result?.summary) {
      const s = raw.result.summary;
      runs.push({
        date: s.testStartTime ?? raw.timestamp ?? file,
        passed: s.passing ?? 0,
        failed: s.failing ?? 0,
        errors: s.skipped ?? 0,
        coverage: s.testRunCoverage ? parseFloat(s.testRunCoverage) : undefined,
        duration: s.testExecutionTimeInMs,
      });
    } else if (raw?.summary) {
      const s = raw.summary;
      runs.push({
        date: s.testStartTime ?? raw.timestamp ?? file,
        passed: s.passing ?? 0,
        failed: s.failing ?? 0,
        errors: s.skipped ?? 0,
        coverage: s.testRunCoverage ? parseFloat(s.testRunCoverage) : undefined,
        duration: s.testExecutionTimeInMs,
      });
    } else if (Array.isArray(raw) && raw.length) {
      runs.push({
        date: raw[0]?.testTimestamp ?? file,
        passed: raw.filter((t) => t.outcome === 'Pass').length,
        failed: raw.filter((t) => t.outcome === 'Fail').length,
        errors: 0,
      });
    }
  }

  return runs;
}

/**
 * Read the most recent preflight result from logs/preflight-latest.json.
 * Returns { date, status, checks } or null if not found.
 */
export async function readLatestPreflight(config) {
  const logDir = resolveLogDir(config);

  let raw = null;

  try {
    const primary = path.join(logDir, 'preflight-latest.json');
    if (await fs.pathExists(primary)) raw = await fs.readJson(primary);
  } catch {
    // fall through to glob fallback
  }

  if (!raw) {
    try {
      const entries = await fs.readdir(logDir);
      const candidates = entries
        .filter((f) => f.startsWith('preflight_') && f.endsWith('.json'))
        .sort()
        .reverse();
      if (candidates.length) raw = await fs.readJson(path.join(logDir, candidates[0]));
    } catch {
      // ignore
    }
  }

  if (!raw) return null;

  // Normalize structured envelope to flat shape expected by formatPreflightSection
  if (raw?.schemaVersion === '1') {
    return { date: raw.timestamp, status: raw.data?.status, checks: raw.data?.checks ?? [] };
  }
  return raw;
}

/**
 * Read the last `limit` deploy history entries from logs/deploy-history.json.
 * Returns [] if file missing or unreadable.
 */
export async function readDeployHistory(config, limit = 3) {
  const logDir = resolveLogDir(config);
  try {
    const history = await fs.readJson(path.join(logDir, 'deploy-history.json'));
    if (!Array.isArray(history)) return [];
    return history.slice(0, limit);
  } catch {
    return [];
  }
}

/**
 * Assemble non-empty section strings into a single context block,
 * separated by blank lines.
 */
export function buildContextBlock(sections) {
  return sections.filter(Boolean).join('\n\n');
}

/**
 * Format an array of test runs as a markdown section string.
 * Returns '' if runs is empty.
 */
export function formatTestRunsSection(runs) {
  if (!runs.length) return '';
  const lines = runs.map((r) => {
    const cov = r.coverage != null ? ` — ${r.coverage.toFixed(1)}% coverage` : '';
    const date = typeof r.date === 'string' ? r.date.split('T')[0] : r.date;
    return `- ${date}: ${r.passed} passed, ${r.failed} failed${cov}`;
  });
  return '## RECENT TEST RUNS\n' + lines.join('\n');
}

/**
 * Format preflight result as a markdown section string.
 * Returns '' if preflight is null.
 */
export function formatPreflightSection(preflight) {
  if (!preflight) return '';
  const header = `## LATEST PREFLIGHT (${preflight.date?.split?.('T')?.[0] ?? preflight.date ?? 'unknown'} — ${preflight.status ?? 'unknown'})`;
  if (!Array.isArray(preflight.checks) || !preflight.checks.length) return header;
  const lines = preflight.checks.map((c) => `- ${(c.status ?? '?').padEnd(5)} ${c.name}${c.message ? `: ${c.message}` : ''}`);
  return header + '\n' + lines.join('\n');
}

/**
 * Format deploy history as a markdown section string.
 * Returns '' if history is empty.
 */
export function formatDeployHistorySection(history) {
  if (!history.length) return '';
  const lines = history.map((d) => {
    const date = typeof d.date === 'string' ? d.date.split('T')[0] : d.date;
    const org = d.org ?? 'unknown org';
    const outcome = d.exitCode === 0 ? 'SUCCESS' : `FAILED (exit ${d.exitCode})`;
    const flags = [d.dryRun ? 'dry-run' : null, d.skipPreflight ? 'skip-preflight' : null]
      .filter(Boolean)
      .join(', ');
    return `- ${date}: ${org} — ${outcome}${flags ? ` [${flags}]` : ''}`;
  });
  return '## RECENT DEPLOY HISTORY\n' + lines.join('\n');
}

/**
 * Collect recent git history as plain text, optionally scoped to a path.
 *
 * Callers pre-gather this for every AI provider and inject it into the prompt via
 * frameProvidedContext(). The model is never granted `git log` or `git diff`: both
 * accept `--output=<file>`, so the grant is a file write
 * (test/lib/ai-tool-grants.test.js).
 *
 * @param {string} projectRoot - Repo working directory
 * @param {object} [opts]
 * @param {number|string} [opts.limit=20] - Number of commits to include
 * @param {string} [opts.pkgPath] - Restrict history to this path (a package dir)
 * @returns {Promise<string>} The `git log` output (empty string on failure)
 */
export async function gatherGitLog(projectRoot, { limit = 20, pkgPath } = {}) {
  const n = Number(limit) > 0 ? Number(limit) : 20;
  const args = ['log', `-n${n}`, '--pretty=format:%h %s%n%b', '--stat'];
  if (pkgPath) args.push('--', pkgPath);
  try {
    const { stdout } = await execa('git', args, { cwd: projectRoot, reject: false });
    return (stdout || '').trim();
  } catch {
    return '';
  }
}

/**
 * Read the most recent test-results JSON as raw text, for injecting into an
 * HTTP-provider prompt (which can't Read the file itself). Prefers
 * `latest.json`, falling back to the newest timestamped file.
 *
 * @param {object} config - Loaded sfdt config
 * @param {number} [maxChars=20000] - Truncate to keep the prompt bounded
 * @returns {Promise<string>} File contents (possibly truncated), or '' if none
 */
export async function gatherLatestTestResults(config, maxChars = 20000) {
  const resultsDir = path.join(resolveLogDir(config), 'test-results');
  if (!(await fs.pathExists(resultsDir))) return '';

  let target = path.join(resultsDir, 'latest.json');
  if (!(await fs.pathExists(target))) {
    let entries;
    try {
      entries = await fs.readdir(resultsDir);
    } catch {
      return '';
    }
    // Pick the most recently modified .json by mtime — robust to any filename
    // scheme (ISO timestamps, UUIDs, etc.), unlike a lexicographic sort.
    const jsonFiles = entries.filter((f) => f.endsWith('.json'));
    if (!jsonFiles.length) return '';
    const stated = await Promise.all(
      jsonFiles.map(async (f) => {
        const full = path.join(resultsDir, f);
        try {
          return { full, mtime: (await fs.stat(full)).mtimeMs };
        } catch {
          return { full, mtime: 0 };
        }
      }),
    );
    stated.sort((a, b) => b.mtime - a.mtime);
    target = stated[0].full;
  }

  try {
    const raw = await fs.readFile(target, 'utf8');
    return raw.length > maxChars ? raw.slice(0, maxChars) + '\n…(truncated)' : raw;
  } catch {
    return '';
  }
}

/**
 * Frame pre-gathered context so the model uses the provided text instead of
 * trying to run a command to fetch it.
 *
 * @param {string} label - Human label, e.g. "Git history"
 * @param {string} content - The gathered text
 * @returns {string} A prompt suffix (empty string if no content)
 */
export function frameProvidedContext(label, content) {
  if (!content) return '';
  return (
    `\n\n--- ${label} (provided below; do not attempt to run commands to fetch it) ---\n` +
    `${content}\n--- end ${label} ---\n`
  );
}

/**
 * Format metadata type breakdown (from parseDiffToMetadata) as a section string.
 * Returns '' if both additive and destructive are empty. `maxMembers` limits the names listed
 * per type; the rest are counted.
 */
export function formatMetadataTypesSection(parsed, { maxMembers = Infinity } = {}) {
  const lines = [];
  const names = (members) =>
    members.length > maxMembers
      ? `${members.slice(0, maxMembers).join(', ')} and ${members.length - maxMembers} more`
      : members.join(', ');
  for (const [type, members] of Object.entries(parsed.additive ?? {})) {
    if (members.length) lines.push(`- ${type}: ${names(members)}`);
  }
  for (const [type, members] of Object.entries(parsed.destructive ?? {})) {
    if (members.length) lines.push(`- ${type} (deleted): ${names(members)}`);
  }
  if (!lines.length) return '';
  return '## AFFECTED METADATA TYPES\n' + lines.join('\n');
}
