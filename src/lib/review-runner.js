// AI code review of a branch diff (`sfdt review`). The command registers flags and calls
// runReview(); everything else lives here.
import os from 'os';
import path from 'path';
import fs from 'fs-extra';
import { execa as defaultExeca } from 'execa';
import { loadConfig } from './config.js';
import { isAiAvailable, aiUnavailableMessage, runAiPrompt, promptArgumentLimitBytes } from './ai.js';
import { getPrompt, reviewSecurityGuidance } from './prompts.js';
import { print, emitJson, emitJsonError } from './output.js';
import { postPrComment } from './github-pr.js';
import { resolveExitCode } from './exit-codes.js';
import { parseDiffToMetadata } from './metadata-mapper.js';
import {
  buildProjectContext,
  readLatestTestRuns,
  readLatestPreflight,
  buildContextBlock,
  formatTestRunsSection,
  formatPreflightSection,
  formatMetadataTypesSection,
} from './ai-context.js';

/**
 * Default cap on the diff sent to the model, in KB. The default provider gets the whole prompt
 * as one command-line argument (at most 128 KB on Linux), so the default leaves room for the
 * rubric and context; assembleReviewPrompt() lowers the cap further when the prompt would not fit.
 */
export const DEFAULT_MAX_DIFF_KB = 96;

class ReviewError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ReviewError';
  }
}

const CUT_MARKER = '\n[sfdt: diff of this file cut at the size cap]';

/**
 * Parse `git diff --name-status` output. With `-z` (NUL-separated, what listChangedFiles asks
 * for) paths come back verbatim, whatever they contain; rename and copy records carry two
 * paths. Tab-separated lines are still read for callers that pass that form.
 * @param {string} text
 * @returns {Array<{status: string, path: string, oldPath?: string}>}
 */
export function parseNameStatus(text) {
  const entries = [];
  const raw = String(text ?? '');
  if (raw.includes('\0')) {
    const fields = raw.split('\0');
    for (let i = 0; i < fields.length; ) {
      const status = fields[i];
      if (!status) {
        i += 1;
        continue;
      }
      if (/^[RC]/.test(status)) {
        const [oldPath, newPath] = [fields[i + 1], fields[i + 2]];
        if (oldPath && newPath) entries.push({ status: status[0], path: newPath, oldPath });
        i += 3;
      } else {
        if (fields[i + 1]) entries.push({ status: status[0], path: fields[i + 1] });
        i += 2;
      }
    }
    return entries;
  }
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue;
    const [status, a, b] = line.split('\t');
    if (!status || !a) continue;
    if (b) entries.push({ status: status[0], path: b, oldPath: a });
    else entries.push({ status: status[0], path: a });
  }
  return entries;
}

function gitFailure(what, result) {
  const lines = String(result?.stderr ?? '').split('\n').map((l) => l.trim()).filter(Boolean);
  const why = lines.find((l) => /^(fatal|error):/.test(l)) ?? lines[0];
  return new ReviewError(`${what} failed (git exit ${result?.exitCode ?? '?'})${why ? `: ${why}` : ''}`);
}

function gitFailed(result) {
  return !result || result.failed === true || (result.exitCode ?? 0) !== 0;
}

/**
 * The files changed between `base` and HEAD (`git diff --name-status -z`). Throws, with git's own
 * message, when git fails (an unknown base on a shallow clone, for example): an empty list must
 * mean "no changes", never "git could not tell".
 */
export async function listChangedFiles({ projectRoot, base, execaFn = defaultExeca }) {
  const result = await execaFn('git', ['diff', '--name-status', '-z', `${base}...HEAD`], { cwd: projectRoot, reject: false });
  if (gitFailed(result)) throw gitFailure(`git diff ${base}...HEAD`, result);
  return parseNameStatus(result.stdout || '');
}

/** The entries as `git diff --name-status` lines, for parseDiffToMetadata. */
function toNameStatusText(entries) {
  return entries.map((e) => [e.status, ...(e.oldPath ? [e.oldPath] : []), e.path].join('\t')).join('\n');
}

function normalizeDir(dir) {
  return String(dir ?? '')
    .replace(/\\/g, '/')
    .replace(/^\.\//, '')
    .replace(/\/+$/, '');
}

/**
 * The package directories of the project: sfdx-project.json `packageDirectories` (as loaded
 * into config), else the top folder of the default source path.
 */
export function reviewPackageDirs(config) {
  const dirs = (config.packageDirectories ?? []).map((d) => normalizeDir(d.path)).filter(Boolean);
  if (dirs.length) return dirs;
  const fallback = normalizeDir(config.defaultSourcePath ?? 'force-app').split('/')[0];
  return [fallback || 'force-app'];
}

function inDir(file, dir) {
  return file === dir || file.startsWith(`${dir}/`);
}

/**
 * Keep the changed files that sit under a package directory and are not static resources
 * (archives and binaries the model cannot review). Everything else is listed as excluded.
 */
export function selectReviewFiles(entries, packageDirs) {
  const dirs = packageDirs.map(normalizeDir).filter(Boolean);
  const reviewed = [];
  const excluded = [];
  for (const entry of entries) {
    const file = entry.path.replace(/\\/g, '/');
    if (!dirs.some((d) => inDir(file, d))) {
      excluded.push({ path: entry.path, reason: 'outside package directories' });
    } else if (file.split('/').includes('staticresources')) {
      excluded.push({ path: entry.path, reason: 'static resource' });
    } else {
      reviewed.push(entry);
    }
  }
  return { reviewed, excluded };
}

/**
 * Diff the reviewed files one at a time (so each file is named by its own path, never parsed
 * back out of the patch text), then cap the size at file boundaries: files that do not fit are
 * omitted (and named), and a first file larger than the whole cap is cut, not dropped.
 *
 * `cache` (a Map) keeps each file's patch between calls with different caps.
 *
 * @returns {Promise<{diff: string, omitted: string[], truncated: string[]}>}
 */
export async function collectReviewDiff({ projectRoot, base, files, maxBytes, execaFn = defaultExeca, cache = new Map() }) {
  const kept = [];
  const omitted = [];
  const truncated = [];
  let used = 0;
  for (const f of files) {
    if (used >= maxBytes) {
      omitted.push(f.path);
      continue;
    }
    if (!cache.has(f.path)) {
      const paths = f.oldPath ? [f.oldPath, f.path] : [f.path];
      const result = await execaFn('git', ['diff', `${base}...HEAD`, '--', ...paths], { cwd: projectRoot, reject: false });
      if (gitFailed(result)) throw gitFailure(`git diff ${base}...HEAD -- ${f.path}`, result);
      cache.set(f.path, result.stdout || '');
    }
    const raw = cache.get(f.path);
    if (!raw.trim()) continue;
    const chunk = raw.endsWith('\n') ? raw : `${raw}\n`;
    const size = Buffer.byteLength(chunk);
    if (used + size <= maxBytes) {
      kept.push(chunk);
      used += size;
    } else if (kept.length === 0) {
      const cut = Buffer.from(chunk).subarray(0, Math.max(0, maxBytes - Buffer.byteLength(CUT_MARKER) - 1)).toString();
      kept.push(`${cut.replace(/\uFFFD$/, '')}${CUT_MARKER}\n`);
      used = maxBytes;
      truncated.push(f.path);
    } else {
      omitted.push(f.path);
    }
  }
  return { diff: kept.join(''), omitted, truncated };
}

const MIN_DIFF_BYTES = 4 * 1024;

/**
 * Build the review prompt so that, for a provider that takes the prompt as one command-line
 * argument (`argLimit` bytes, see promptArgumentLimitBytes in ai.js), the WHOLE prompt fits: the
 * diff cap is lowered by what the rest of the prompt needs, and lowered again if the result is
 * still too large. `argLimit` null means no such limit.
 *
 * @param {{maxBytes: number, argLimit: number|null,
 *   collect: (cap: number) => Promise<{diff: string, omitted: string[], truncated: string[]}>,
 *   compose: (diffResult: object, cap: number) => string}} opts
 * @returns {Promise<{prompt: string, cap: number, clamped: boolean, diffResult: object}>}
 */
export async function assembleReviewPrompt({ maxBytes, argLimit, collect, compose }) {
  let cap = argLimit ? Math.min(maxBytes, argLimit) : maxBytes;
  for (let attempt = 0; attempt < 5; attempt++) {
    const diffResult = await collect(cap);
    const prompt = compose(diffResult, cap);
    const size = Buffer.byteLength(prompt);
    if (!argLimit || size <= argLimit) return { prompt, cap, clamped: cap < maxBytes, diffResult };
    cap = Math.min(cap, Buffer.byteLength(diffResult.diff)) - (size - argLimit) - 1024;
    if (cap < MIN_DIFF_BYTES) break;
  }
  throw new ReviewError(
    `The review prompt does not fit in the ${Math.floor(argLimit / 1024)} KB the AI provider takes as one command-line argument, ` +
      'even with the diff cut down. Review fewer files (a nearer --base), or use the http provider.',
  );
}

function plural(n, word) {
  return `${n} ${word}${n === 1 ? '' : 's'}`;
}

/** The DIFF SCOPE section: what the model got and what it did not. */
export function formatDiffScopeSection({ packageDirs, reviewed, excluded, omitted, truncated, maxBytes }) {
  const lines = [`- Reviewed: ${plural(reviewed.length, 'changed file')} under ${packageDirs.join(', ')}.`];
  const outside = excluded.filter((e) => e.reason === 'outside package directories');
  const resources = excluded.filter((e) => e.reason === 'static resource');
  if (outside.length || resources.length) {
    const parts = [];
    if (outside.length) parts.push(`${outside.length} outside package directories`);
    if (resources.length) parts.push(plural(resources.length, 'static resource'));
    const names = [...outside, ...resources].slice(0, 20).map((e) => e.path);
    lines.push(`- Not sent: ${parts.join(', ')} (${names.join(', ')}${outside.length + resources.length > 20 ? ', …' : ''}).`);
  }
  const kb = Math.floor(maxBytes / 1024);
  if (truncated.length) lines.push(`- Cut at the ${kb} KB size cap: ${truncated.join(', ')}.`);
  if (omitted.length) {
    lines.push(`- Left out by the ${kb} KB size cap (open them with Read if a finding needs them): ${omitted.join(', ')}.`);
  }
  return `## DIFF SCOPE\n${lines.join('\n')}`;
}

// ─── Code Analyzer grounding ──────────────────────────────────────────────────

const CODE_ANALYZER_PLUGIN = '@salesforce/plugin-code-analyzer';
const CODE_ANALYZER_TIMEOUT_MS = 10 * 60 * 1000;
const SEVERITY_NAMES = { 1: 'Critical', 2: 'High', 3: 'Moderate', 4: 'Low', 5: 'Info' };
const MAX_FINDINGS_IN_PROMPT = 50;
const SF_ENV = { SF_DISABLE_AUTOUPDATE: 'true' };

/**
 * Is Code Analyzer v5 installed? `sf plugins --json` lists a just-in-time plugin with
 * `type: "jit"` before it is installed; running any of its commands would install it, so review
 * runs it only when it is already installed (type other than jit, major version 5 or later).
 */
async function codeAnalyzerInstalled(execaFn) {
  let list;
  try {
    const res = await execaFn('sf', ['plugins', '--json'], { reject: false, timeout: 30_000, env: SF_ENV });
    list = JSON.parse(String(res?.stdout ?? ''));
  } catch {
    list = null;
  }
  if (!Array.isArray(list)) return { installed: false, reason: 'could not list the plugins of the Salesforce CLI (`sf plugins --json`)' };
  const plugin = list.find((p) => p?.name === CODE_ANALYZER_PLUGIN);
  const major = parseInt(String(plugin?.version ?? '').split('.')[0], 10);
  if (!plugin || plugin.type === 'jit') {
    return { installed: false, reason: 'Code Analyzer v5 is not installed (install it with `sf plugins install code-analyzer`)' };
  }
  if (!(major >= 5)) {
    return { installed: false, reason: `Code Analyzer ${plugin.version} is older than v5 (install v5 with \`sf plugins install code-analyzer\`)` };
  }
  return { installed: true, version: plugin.version };
}

/**
 * Run `sf code-analyzer run` (Recommended rules) on the changed files that still exist, with the
 * package directories as the workspace, and read its JSON results. Never throws: anything that
 * prevents a real result is `{ status: 'skipped', reason }`, never an empty "clean" result.
 *
 * @returns {Promise<{status: 'ok', version?: string, violationCounts: object, violations: object[]}
 *   | {status: 'skipped', reason: string}>}
 */
export async function runCodeAnalyzer({ projectRoot, packageDirs, files, execaFn = defaultExeca }) {
  const targets = files.filter((f) => f.status !== 'D').map((f) => f.path);
  if (!targets.length) return { status: 'skipped', reason: 'no changed files to analyze' };
  const probe = await codeAnalyzerInstalled(execaFn);
  if (!probe.installed) return { status: 'skipped', reason: probe.reason };

  const outFile = path.join(os.tmpdir(), `sfdt-review-analyzer-${process.pid}-${Date.now()}.json`);
  const args = ['code-analyzer', 'run'];
  for (const dir of packageDirs) args.push('--workspace', dir);
  for (const t of targets) args.push('--target', t);
  args.push('--output-file', outFile);
  try {
    const res = await execaFn('sf', args, { cwd: projectRoot, reject: false, timeout: CODE_ANALYZER_TIMEOUT_MS, env: SF_ENV });
    let parsed;
    try {
      parsed = JSON.parse(await fs.readFile(outFile, 'utf8'));
    } catch {
      const why = String(res?.stderr ?? '').trim().split('\n').pop();
      return { status: 'skipped', reason: `sf code-analyzer run failed (exit ${res?.exitCode ?? '?'})${why ? `: ${why}` : ''}` };
    }
    if (!parsed || !Array.isArray(parsed.violations)) {
      return { status: 'skipped', reason: 'sf code-analyzer run wrote no violations list' };
    }
    // Code Analyzer writes paths relative to its run directory (runDir, the working directory we
    // gave it) or absolute. Keep only violations whose primary file is one of the reviewed files:
    // the workspace is whole package directories, and the model must not be handed findings on
    // files the change did not touch.
    // runDir is the run's process.cwd(), i.e. the project root with symlinks resolved.
    const runDir = typeof parsed.runDir === 'string' && path.isAbsolute(parsed.runDir) ? parsed.runDir : projectRoot;
    let realRoot = projectRoot;
    try {
      realRoot = fs.realpathSync(projectRoot);
    } catch {
      // keep projectRoot
    }
    const roots = [...new Set([projectRoot, realRoot])];
    const wanted = new Set(targets.map((t) => projectRelative(roots, projectRoot, t)));
    const all = parsed.violations.map((v) => {
      const loc = v.locations?.[v.primaryLocationIndex ?? 0] ?? v.locations?.[0] ?? {};
      return {
        rule: String(v.rule ?? ''),
        engine: String(v.engine ?? ''),
        severity: Number(v.severity),
        file: loc.file ? projectRelative(roots, runDir, String(loc.file)) : null,
        line: loc.startLine ?? null,
        message: String(v.message ?? ''),
      };
    });
    const violations = all.filter((v) => v.file && wanted.has(v.file));
    const counts = { total: violations.length };
    for (const sev of [1, 2, 3, 4, 5]) counts[`sev${sev}`] = violations.filter((v) => v.severity === sev).length;
    return {
      status: 'ok',
      version: probe.version,
      violationCounts: counts,
      violations,
      droppedOutsideReviewed: all.length - violations.length,
    };
  } finally {
    await fs.remove(outFile).catch(() => {});
  }
}

/**
 * `file` (relative to `baseDir`, or absolute) as a `/`-separated path relative to the project,
 * whichever spelling of the project root (as given, or with symlinks resolved) contains it.
 * A file outside the project stays absolute.
 */
function projectRelative(roots, baseDir, file) {
  const abs = path.resolve(baseDir, file);
  for (const root of roots) {
    const rel = path.relative(root, abs);
    if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) return rel.split(path.sep).join('/');
  }
  return abs.split(path.sep).join('/');
}

/** The CODE ANALYZER FINDINGS section of the review prompt. */
export function formatCodeAnalyzerSection(result) {
  const header = '## CODE ANALYZER FINDINGS (sf code-analyzer run, Recommended rules, changed files only)';
  if (!result || result.status !== 'ok') {
    const reason = result?.reason ?? 'not run';
    return `${header}\n- Not run: ${reason}. No rule-based findings are available; review the diff for them yourself.`;
  }
  const { violations } = result;
  if (!violations.length) return `${header}\n- No violations on the changed files.`;
  const sorted = [...violations].sort((a, b) => a.severity - b.severity);
  const lines = sorted.slice(0, MAX_FINDINGS_IN_PROMPT).map((v) => {
    const where = v.file ? ` ${v.file}${v.line != null ? `:${v.line}` : ''}` : '';
    return `- [sev${v.severity} ${SEVERITY_NAMES[v.severity] ?? '?'}] ${v.engine}:${v.rule}${where} — ${v.message}`;
  });
  if (sorted.length > MAX_FINDINGS_IN_PROMPT) lines.push(`- …and ${sorted.length - MAX_FINDINGS_IN_PROMPT} more of lower or equal severity.`);
  return `${header}\n${lines.join('\n')}`;
}

/**
 * Parse `--max-diff-kb`: a whole number of KB above 0, or the default when absent. Anything else
 * (0, negatives, fractions, words) is an error, raised before any work is done.
 */
export function parseMaxDiffKb(value) {
  if (value === undefined || value === null) return DEFAULT_MAX_DIFF_KB;
  const text = String(value).trim();
  if (!/^[1-9]\d*$/.test(text)) {
    throw new ReviewError(`--max-diff-kb must be a whole number of KB greater than 0 (got "${value}")`);
  }
  return Number(text);
}

// ─── Reading the review: findings, gate, comment ──────────────────────────────

/** Review severities, most severe first (the rubric's SEVERITY list). */
export const REVIEW_SEVERITIES = ['critical', 'high', 'medium', 'low'];

// A finding heading, once bold markers are removed and a Markdown prefix (`### `, `- `, `1. `,
// `> `) is skipped: `[SEVERITY] Category — File:Line`.
const LINE_PREFIX = /^\s*(?:>\s*)*(?:#{1,6}\s+|[-*+]\s+|\d+[.)]\s+)?/;
const FINDING_HEADING = /^\[(CRITICAL|HIGH|MEDIUM|LOW)\]\s*(.+?)\s+[—–-]\s+(.+?)\s*$/i;
// Any line that starts with a severity tag, or with a bare severity word followed by a dash or
// colon, is meant as a finding; one the heading pattern does not read makes the review unreadable.
const SEVERITY_MARK = /^(?:\[(?:CRITICAL|HIGH|MEDIUM|LOW)\]|(?:CRITICAL|HIGH|MEDIUM|LOW)\b\s*[:—–-])/;
const FIELD = /^(What|Why|Fix):\s*(.*)$/i;
const SECTION_HEADING = /^\s*(?:#{1,6}\s*|\*\*|__)\s*(Summary|Findings)\b/i;

function plainLine(line) {
  return line.replace(/\*\*|__/g, '').replace(LINE_PREFIX, '').trim();
}

/** The counts the review's own Summary section states, or null when it states none. */
function readSummaryCounts(lines) {
  const at = lines.findIndex((l) => /^summary\b/i.test(l.replace(/\*\*|__/g, '').replace(/^\s*#{1,6}\s*/, '').trim()));
  if (at < 0) return null;
  const body = [];
  for (const line of lines.slice(at + 1)) {
    if (SECTION_HEADING.test(line) || /^\s*#{1,6}\s/.test(line)) break;
    body.push(line);
  }
  const text = body.join(' ');
  const counts = {};
  for (const sev of REVIEW_SEVERITIES) {
    const m = text.match(new RegExp(`(\\d+)\\s+${sev}\\b`, 'i'));
    if (m) counts[sev] = Number(m[1]);
  }
  const total = text.match(/(\d+)\s+(?:issues?|findings?)\s+found/i);
  if (total) counts.total = Number(total[1]);
  return Object.keys(counts).length ? counts : null;
}

/**
 * Read the findings out of review text written to the rubric's format
 * (`**[SEVERITY] Category — File:Line**` then What/Why/Fix lines; `###`, list and numbered
 * forms of the heading are read too).
 *
 * `parsed` is true only when the review can be trusted to have been read: every line marked as a
 * finding was read, the findings agree with the counts the review's own Summary states, and a
 * review with no findings says "No issues found" under a Summary or Findings heading. Otherwise
 * `parsed` is false and `reason` says why; a gate must not pass such a review.
 *
 * @param {string} text
 * @returns {{parsed: boolean, findings: object[], reason?: string}}
 */
export function parseReviewFindings(text) {
  const raw = String(text ?? '');
  const lines = raw.split('\n');
  const findings = [];
  const unreadable = [];
  let current = null;
  for (const line of lines) {
    const plain = plainLine(line);
    const heading = plain.match(FINDING_HEADING);
    if (heading) {
      const location = heading[3].trim().replace(/^`+|`+$/g, '');
      const loc = location.match(/^(.*?):(\d+)(?:-\d+)?$/);
      current = {
        severity: heading[1].toLowerCase(),
        category: heading[2].trim(),
        location,
        file: loc ? loc[1] : location,
        line: loc ? Number(loc[2]) : null,
        what: '',
        why: '',
        fix: '',
      };
      findings.push(current);
      continue;
    }
    if (SEVERITY_MARK.test(plain)) {
      unreadable.push(plain);
      current = null;
      continue;
    }
    const field = current && plain.match(FIELD);
    if (field) current[field[1].toLowerCase()] = field[2].trim();
  }

  const problems = [];
  if (unreadable.length) {
    problems.push(`${unreadable.length} finding heading(s) could not be read (first: "${unreadable[0].slice(0, 120)}")`);
  }
  const summaryCounts = readSummaryCounts(lines);
  const read = countFindings(findings);
  if (summaryCounts) {
    const off = REVIEW_SEVERITIES.filter((sev) => sev in summaryCounts && summaryCounts[sev] !== read[sev]);
    if (off.length) {
      const said = off.map((sev) => `${summaryCounts[sev]} ${sev}`).join(', ');
      const got = off.map((sev) => `${read[sev]} ${sev}`).join(', ');
      problems.push(`its Summary says ${said} but ${got} were read`);
    } else if ('total' in summaryCounts && summaryCounts.total !== findings.length) {
      problems.push(`its Summary says ${summaryCounts.total} issue(s) but ${findings.length} were read`);
    }
  }
  if (!problems.length && !findings.length) {
    const structured = lines.some((l) => SECTION_HEADING.test(l));
    const clean = /No issues found/i.test(raw);
    if (!(structured && clean)) {
      problems.push('it does not follow the review format (no findings, and no "No issues found" under a Summary heading)');
    }
  }
  return problems.length
    ? { parsed: false, findings, reason: problems.join('; ') }
    : { parsed: true, findings };
}

/** Count findings per severity. */
export function countFindings(findings) {
  const counts = Object.fromEntries(REVIEW_SEVERITIES.map((s) => [s, 0]));
  for (const f of findings) if (f.severity in counts) counts[f.severity] += 1;
  return counts;
}

/**
 * `--fail-on <severity>`: fail when a finding is at or above it. A review that could not be
 * read fails closed. No threshold, no gate.
 */
export function evaluateGate(reading, failOn) {
  const { parsed, findings } = reading;
  if (failOn === undefined || failOn === null || failOn === false) return { failOn: null, failed: false };
  const threshold = String(failOn).toLowerCase();
  const rank = REVIEW_SEVERITIES.indexOf(threshold);
  if (rank < 0) throw new Error(`--fail-on must be one of ${REVIEW_SEVERITIES.join(', ')} (got "${failOn}")`);
  if (!parsed) {
    return {
      failOn: threshold,
      failed: true,
      reason: `could not read severities from the review output${reading.reason ? ` (${reading.reason})` : ''}`,
    };
  }
  const hits = findings.filter((f) => REVIEW_SEVERITIES.indexOf(f.severity) <= rank);
  return hits.length
    ? { failOn: threshold, failed: true, reason: `${hits.length} finding(s) at ${threshold} or above` }
    : { failOn: threshold, failed: false };
}

/** The PR comment body: the review, then a line on the Code Analyzer run. */
export function buildReviewComment({ base, review, analyzer }) {
  const parts = [`## sfdt review (vs ${base})`, '', String(review ?? '').trim(), ''];
  if (analyzer?.status === 'ok') {
    const n = analyzer.violations.length;
    parts.push(`_Code Analyzer: ${n} violation${n === 1 ? '' : 's'} on the changed files, triaged above._`);
  } else if (analyzer) {
    parts.push(`_Code Analyzer not run: ${analyzer.reason}._`);
  }
  return parts.join('\n').trimEnd() + '\n';
}

/**
 * `sfdt review`: review the package-directory diff between `base` and HEAD with the
 * configured AI provider.
 *
 * Interactive by default (the provider streams to the terminal). `--json`, `--fail-on` and
 * `--comment` need the review text, so they run the provider without blocking and read it.
 *
 * @param {object} options - Commander options (base, agent, maxDiffKb, codeAnalyzer, json,
 *   failOn, comment, pr)
 */
export async function runReview(options) {
  const json = !!options.json;
  const capture = json || !!options.failOn || !!options.comment;
  const say = json ? () => {} : (fn, msg) => print[fn](msg);
  const warnings = [];
  try {
    // Validate the options before any work.
    if (options.failOn) evaluateGate({ parsed: true, findings: [] }, options.failOn);
    const maxBytes = parseMaxDiffKb(options.maxDiffKb) * 1024;

    const config = await loadConfig();
    const projectRoot = config._projectRoot;

    if (!config.features?.ai) {
      throw new ReviewError('AI features are disabled. Enable them in .sfdt/config.json (features.ai: true).');
    }
    if (!(await isAiAvailable(config))) throw new ReviewError(aiUnavailableMessage(config));

    say('header', `Code Review (vs ${options.base})`);

    const packageDirs = reviewPackageDirs(config);
    const changed = await listChangedFiles({ projectRoot, base: options.base });
    const { reviewed, excluded } = selectReviewFiles(changed, packageDirs);
    const patches = new Map();
    const collect = (cap) =>
      collectReviewDiff({ projectRoot, base: options.base, files: reviewed, maxBytes: cap, cache: patches });

    const first = await collect(maxBytes);
    if (!first.diff.trim()) {
      const msg = `No changes found in package directories (${packageDirs.join(', ')}) between ${options.base} and HEAD.`;
      if (json) {
        const scope = { base: options.base, packageDirs, reviewed: [], excluded, omitted: [], truncated: [], maxDiffKb: maxBytes / 1024 };
        emitJson({ ...scope, codeAnalyzer: null, findings: [], counts: countFindings([]), gate: evaluateGate({ parsed: true, findings: [] }, options.failOn), review: '' }, { warnings: [msg] });
        return;
      }
      print.warning(msg);
      if (excluded.length) print.info(`${excluded.length} changed file(s) outside them or in static resources were not reviewed.`);
      print.info('Make sure you have commits on your branch that differ from the base.');
      return;
    }

    const analyzer =
      options.codeAnalyzer === false
        ? null
        : await runCodeAnalyzer({ projectRoot, packageDirs, files: reviewed });
    if (analyzer?.status === 'ok') {
      say('info', `Code Analyzer: ${analyzer.violations.length} violation(s) on the changed files, passed to the review.`);
    } else if (analyzer) {
      const msg = `Code Analyzer not run: ${analyzer.reason}. The review runs without rule-based findings.`;
      warnings.push(msg);
      say('warning', msg);
    }

    const [projectCtx, testRuns, preflight, reviewPrompt] = await Promise.all([
      buildProjectContext(config),
      readLatestTestRuns(config, 3),
      readLatestPreflight(config),
      getPrompt('review', config._configDir),
    ]);

    const metadataTypes = formatMetadataTypesSection(
      parseDiffToMetadata(toNameStatusText(reviewed), { sourcePath: config.defaultSourcePath }),
    );

    const argLimit = promptArgumentLimitBytes(config) ?? null;
    const { prompt, cap, clamped, diffResult } = await assembleReviewPrompt({
      maxBytes,
      argLimit,
      collect,
      compose: ({ diff, omitted, truncated }, capBytes) => {
        const contextBlock = buildContextBlock([
          projectCtx,
          metadataTypes,
          formatTestRunsSection(testRuns),
          formatPreflightSection(preflight),
          reviewSecurityGuidance(config.sourceApiVersion),
          formatDiffScopeSection({ packageDirs, reviewed, excluded, omitted, truncated, maxBytes: capBytes }),
          analyzer ? formatCodeAnalyzerSection(analyzer) : '',
        ]);
        return (contextBlock ? contextBlock + '\n\n' : '') + reviewPrompt + diff;
      },
    });
    const { diff, omitted, truncated } = diffResult;

    const scope = {
      base: options.base,
      packageDirs,
      reviewed: reviewed.map((f) => f.path),
      excluded,
      omitted,
      truncated,
      maxDiffKb: Math.floor(cap / 1024),
    };

    say('info', `Reviewing ${diff.split('\n').length} lines of diff in ${reviewed.length - omitted.length} file(s)...`);
    if (omitted.length || truncated.length) {
      const why = clamped
        ? ` (the AI provider takes the whole prompt as one command-line argument of at most ${Math.floor(argLimit / 1024)} KB, so the diff cap was lowered from ${maxBytes / 1024} KB)`
        : ' (see --max-diff-kb)';
      const msg = `Diff is larger than ${scope.maxDiffKb} KB: ${omitted.length + truncated.length} file(s) cut or left out${why}.`;
      warnings.push(msg);
      say('warning', msg);
    }

    const aiResult = await runAiPrompt(prompt, {
      config,
      allowedTools: ['Read', 'Grep'],
      cwd: projectRoot,
      aiEnabled: true,
      interactive: capture ? false : !options.agent,
    });
    if (!capture) return;

    const review = String(aiResult?.stdout ?? '').trim();
    if (!review || (aiResult?.exitCode ?? 0) !== 0) {
      const why = String(aiResult?.stderr ?? '').trim().split('\n').pop();
      throw new ReviewError(`The AI provider returned no review${why ? `: ${why}` : ''}.`);
    }
    const reading = parseReviewFindings(review);
    const gate = evaluateGate(reading, options.failOn);
    if (!reading.parsed) {
      const msg = `The review could not be read reliably: ${reading.reason}.${options.failOn ? ' The --fail-on gate fails closed.' : ''}`;
      warnings.push(msg);
      say('warning', msg);
    }

    let comment;
    if (options.comment) {
      comment = await postPrComment(buildReviewComment({ base: options.base, review, analyzer }), {
        pr: options.pr,
        cwd: projectRoot,
      });
    }

    const failed = gate.failed || (comment && !comment.ok);
    if (json) {
      emitJson(
        {
          ...scope,
          codeAnalyzer: analyzer ?? { status: 'skipped', reason: 'disabled with --no-code-analyzer' },
          findings: reading.findings,
          counts: countFindings(reading.findings),
          gate,
          ...(comment ? { comment } : {}),
          review,
        },
        { warnings, status: failed ? 1 : 0 },
      );
    } else {
      console.log(review);
      console.log('');
      if (comment?.ok) print.success('Posted the review as a PR comment.');
      else if (comment) print.error(`Could not post the review as a PR comment: ${comment.error}`);
      if (gate.failed) print.error(`Review gate (--fail-on ${gate.failOn}) failed: ${gate.reason}.`);
      else if (gate.failOn) print.success(`Review gate (--fail-on ${gate.failOn}) passed.`);
    }
    if (failed) process.exitCode = 1;
  } catch (err) {
    if (json) {
      emitJsonError(err, { warnings });
    } else {
      print.error(`Review failed: ${err.message}`);
      process.exitCode = resolveExitCode(err);
    }
  }
}
