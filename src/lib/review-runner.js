// AI code review of a branch diff (`sfdt review`). The command registers flags and calls
// runReview(); everything else lives here.
import os from 'os';
import path from 'path';
import fs from 'fs-extra';
import { execa as defaultExeca } from 'execa';
import { loadConfig } from './config.js';
import { isAiAvailable, aiUnavailableMessage, getConfiguredProvider, runAiPrompt, promptArgumentLimitBytes, providerPromptBytes } from './ai.js';
import { redactSensitiveData } from './audit-logger.js';
import { getPrompt, reviewSecurityGuidance } from './prompts.js';
import { print, emitJson, emitJsonError } from './output.js';
import { postPrComment } from './github-pr.js';
import { resolveExitCode } from './exit-codes.js';
import { parseDiffToMetadata } from './metadata-mapper.js';
import { FINDINGS_BLOCK_SECTION, countFindings, evaluateGate, readReview } from './review-reading.js';
import {
  buildProjectContext,
  readLatestTestRuns,
  readLatestPreflight,
  buildContextBlock,
  formatTestRunsSection,
  formatPreflightSection,
  formatMetadataTypesSection,
} from './ai-context.js';

export { REVIEW_SEVERITIES, countFindings, evaluateGate, readReview } from './review-reading.js';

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

// Lines of file content start with `+`, `-` or a space, so a file cannot fake this one.
const BINARY_PATCH = /(?:^|\n)Binary files [^\n]* differ(?:\n|$)/;
const BINARY_WHY = 'binary to git: a NUL byte, UTF-16, or a .gitattributes rule';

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
 * `--base` as git gets it. An empty value (an unset CI variable) would compare HEAD with itself,
 * and one that starts with `-` would be read as an option: both give an empty diff and exit 0.
 */
export function checkBase(base) {
  const text = String(base ?? '').trim();
  if (!text || text.startsWith('-')) throw new ReviewError(`--base must be a branch, tag or commit (got "${base ?? ''}")`);
  return text;
}

/**
 * The files changed between `base` and HEAD (`git diff --name-status -z`), relative to the
 * project (which may be a subdirectory of the repository; files outside it are not listed).
 * Throws, with git's own message, when git fails (an unknown base on a shallow clone, for
 * example): an empty list must mean "no changes", never "git could not tell".
 */
export async function listChangedFiles({ projectRoot, base, execaFn = defaultExeca }) {
  const result = await execaFn('git', ['diff', '--relative', '--name-status', '-z', `${base}...HEAD`], { cwd: projectRoot, reject: false });
  if (gitFailed(result)) throw gitFailure(`git diff ${base}...HEAD`, result);
  const entries = parseNameStatus(result.stdout || '');
  if (!entries.length && String(result.stdout ?? '').trim()) throw new ReviewError('Could not read the list of changed files git returned.');
  return entries;
}

/** The entries as `git diff --name-status` lines, for parseDiffToMetadata. */
function toNameStatusText(entries) {
  return entries.map((e) => [e.status, ...(e.oldPath ? [e.oldPath] : []), e.path].join('\t')).join('\n');
}

/** `./force-app/` → `force-app`; `.` and `./` (the whole project) → `.`. */
function normalizeDir(dir) {
  const text = String(dir ?? '').replace(/\\/g, '/');
  return text.replace(/^(?:\.\/+)+/, '').replace(/\/+$/, '') || (text ? '.' : '');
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
  return dir === '.' || file === dir || file.startsWith(`${dir}/`);
}

/**
 * Keep the changed files that sit under a package directory and are not static resources
 * (archives and binaries the model cannot review). Everything else is listed as excluded. A
 * `staticresources` folder inside a code folder (`classes/staticresources/A.cls`) holds code.
 */
export function selectReviewFiles(entries, packageDirs) {
  const dirs = packageDirs.map(normalizeDir).filter(Boolean);
  const reviewed = [];
  const excluded = [];
  for (const entry of entries) {
    const file = entry.path.replace(/\\/g, '/');
    if (!dirs.some((d) => inDir(file, d))) {
      excluded.push({ path: entry.path, reason: 'outside package directories' });
    } else if (/(?:^|\/)staticresources\//.test(file) && !/(?:^|\/)(?:classes|triggers|lwc|aura|pages|components)\/(?:.*\/)?staticresources\//.test(file)) {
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
 * omitted (and named), and a first file larger than the whole cap is cut, not dropped. A file git
 * gives no diff text for is named in `empty`: that includes a file git calls binary (a NUL byte,
 * UTF-16, or a `.gitattributes` rule), for which it says only that the two sides differ.
 *
 * Each patch is redacted here, as runAiPrompt would do later: the cap then counts what is sent,
 * and a secret is gone before a file is cut (half a private key no longer looks like one).
 *
 * `cache` (a Map) keeps each file's patch between calls with different caps.
 *
 * @returns {Promise<{diff: string, omitted: string[], truncated: string[], empty: string[]}>}
 */
export async function collectReviewDiff({ projectRoot, base, files, maxBytes, execaFn = defaultExeca, cache = new Map() }) {
  const kept = [];
  const omitted = [];
  const truncated = [];
  const empty = [];
  let used = 0;
  for (const f of files) {
    if (used >= maxBytes) {
      omitted.push(f.path);
      continue;
    }
    if (!cache.has(f.path)) {
      const paths = f.oldPath ? [f.oldPath, f.path] : [f.path];
      const result = await execaFn('git', ['diff', '--relative', `${base}...HEAD`, '--', ...paths], { cwd: projectRoot, reject: false });
      if (gitFailed(result)) throw gitFailure(`git diff ${base}...HEAD -- ${f.path}`, result);
      cache.set(f.path, redactSensitiveData(result.stdout || ''));
    }
    const raw = cache.get(f.path);
    if (!raw.trim() || BINARY_PATCH.test(raw)) {
      empty.push(f.path);
      continue;
    }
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
  return { diff: kept.join(''), omitted, truncated, empty };
}

const MIN_DIFF_BYTES = 4 * 1024;

/**
 * Build the review prompt so that, for a provider that takes the prompt as one command-line
 * argument (`argLimit` bytes, see promptArgumentLimitBytes in ai.js), what the provider is sent
 * fits: the prompt is measured with providerPromptBytes (guard and redaction included) and the
 * diff cap is lowered until it fits. `argLimit` null means no such limit.
 *
 * @param {{maxBytes: number, argLimit: number|null,
 *   collect: (cap: number) => Promise<{diff: string, omitted: string[], truncated: string[]}>,
 *   compose: (diffResult: object, cap: number) => string}} opts
 * @returns {Promise<{prompt: string, cap: number, clamped: boolean, diffResult: object}>}
 */
export async function assembleReviewPrompt({ maxBytes, argLimit, collect, compose }) {
  let cap = argLimit ? Math.min(maxBytes, argLimit) : maxBytes;
  for (;;) {
    const diffResult = await collect(cap);
    const prompt = compose(diffResult, cap);
    const size = argLimit ? providerPromptBytes(prompt) : 0;
    if (!argLimit || size <= argLimit) return { prompt, cap, clamped: cap < maxBytes, diffResult };
    if (cap <= MIN_DIFF_BYTES) break;
    // Scale the diff to the room beside everything else; always at least 1 KB less than before.
    const around = providerPromptBytes(compose({ ...diffResult, diff: '' }, cap));
    const share = Math.max(0, argLimit - around) / Math.max(1, size - around);
    cap = Math.max(MIN_DIFF_BYTES, Math.min(cap - 1024, Math.floor(Buffer.byteLength(diffResult.diff) * share)));
  }
  throw new ReviewError(
    `The review prompt does not fit in the ${Math.floor(argLimit / 1024)} KB the AI provider takes as one command-line argument, ` +
      'even with the diff cut down. Review fewer files (a nearer --base), or use the http provider.',
  );
}

function plural(n, word) {
  return `${n} ${word}${n === 1 ? '' : 's'}`;
}

const MAX_NAMES = 20;

/** The first names, and how many more there are. */
function nameList(names) {
  const more = names.length - MAX_NAMES;
  return names.slice(0, MAX_NAMES).join(', ') + (more > 0 ? ` and ${more} more` : '');
}

/** The DIFF SCOPE section: what the model got and what it did not (lists are bounded). */
export function formatDiffScopeSection({ packageDirs, reviewed, excluded, omitted, truncated, empty = [], maxBytes }) {
  const lines = [`- Reviewed: ${plural(reviewed.length, 'changed file')} under ${packageDirs.join(', ')}.`];
  const outside = excluded.filter((e) => e.reason === 'outside package directories');
  const resources = excluded.filter((e) => e.reason === 'static resource');
  if (outside.length || resources.length) {
    const parts = [];
    if (outside.length) parts.push(`${outside.length} outside package directories`);
    if (resources.length) parts.push(plural(resources.length, 'static resource'));
    lines.push(`- Not sent: ${parts.join(', ')} (${nameList([...outside, ...resources].map((e) => e.path))}).`);
  }
  const kb = Math.floor(maxBytes / 1024);
  if (truncated.length) lines.push(`- Cut at the ${kb} KB size cap: ${nameList(truncated)}.`);
  if (omitted.length) {
    lines.push(`- Left out by the ${kb} KB size cap (open them with Read if a finding needs them): ${nameList(omitted)}.`);
  }
  if (empty.length) lines.push(`- Changed, but git gave no diff text (binary to git), so you have not seen them: ${nameList(empty)}.`);
  return `## DIFF SCOPE\n${lines.join('\n')}`;
}

// ─── Code Analyzer grounding ──────────────────────────────────────────────────

const CODE_ANALYZER_PLUGIN = '@salesforce/plugin-code-analyzer';
const CODE_ANALYZER_TIMEOUT_MS = 10 * 60 * 1000;
const SEVERITY_NAMES = { 1: 'Critical', 2: 'High', 3: 'Moderate', 4: 'Low', 5: 'Info' };
const MAX_FINDINGS_IN_PROMPT = 50;
const MAX_MESSAGE_CHARS = 300;
// The rules code-analyzer-core reports a crashed or unavailable engine with (no file, severity 1).
const ENGINE_ERROR_RULES = new Set(['UnexpectedEngineError', 'UninstantiableEngineError']);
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
 * `problems` lists what is not known about a result: violations that match no reviewed file,
 * engines that failed, an exit code or a total that does not fit. With no violation on a reviewed
 * file, `ok` means there was none of these; otherwise the status is `unmatched` (violations were
 * reported, none on a reviewed file) or `incomplete`.
 *
 * @returns {Promise<{status: 'ok'|'unmatched'|'incomplete', version?: string, violationCounts: object,
 *   violations: object[], droppedOutsideReviewed: number, engineErrors: object[], problems: string[]}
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
    const all = parsed.violations.map((entry) => {
      const v = entry ?? {};
      const loc = v.locations?.[v.primaryLocationIndex ?? 0] ?? v.locations?.[0] ?? {};
      return {
        rule: String(v.rule ?? ''),
        engine: String(v.engine ?? ''),
        severity: Number(v.severity) || null,
        file: loc.file ? projectRelative(roots, runDir, String(loc.file)) : null,
        line: loc.startLine ?? null,
        message: String(v.message ?? ''),
      };
    });
    const violations = all.filter((v) => v.file && wanted.has(v.file));
    const counts = { total: violations.length };
    for (const sev of [1, 2, 3, 4, 5]) counts[`sev${sev}`] = violations.filter((v) => v.severity === sev).length;
    const engineErrors = all
      .filter((v) => !v.file && ENGINE_ERROR_RULES.has(v.rule))
      .map((v) => ({ engine: v.engine, message: v.message.split('\n')[0].slice(0, MAX_MESSAGE_CHARS) }));
    const dropped = all.length - violations.length - engineErrors.length;

    const problems = [];
    if (dropped && !violations.length) {
      problems.push(`${plural(dropped, 'violation')} reported, but none could be matched to a reviewed file`);
    } else if (dropped) {
      problems.push(`${dropped} more ${dropped === 1 ? 'violation' : 'violations'} could not be matched to a reviewed file`);
    }
    for (const e of engineErrors) problems.push(`the engine ${e.engine || '(unnamed)'} failed (${e.message})`);
    if (res?.exitCode !== 0) {
      problems.push(`\`sf code-analyzer run\` ${res?.exitCode == null ? 'did not finish normally' : `exited with code ${res.exitCode}`}, so its results may be incomplete`);
    }
    const stated = parsed.violationCounts?.total;
    if (Number.isInteger(stated) && stated !== all.length) {
      problems.push(`the results file states a total of ${stated} but lists ${all.length}, so it may be incomplete`);
    }
    return {
      status: violations.length || !problems.length ? 'ok' : dropped ? 'unmatched' : 'incomplete',
      version: probe.version,
      violationCounts: counts,
      violations,
      droppedOutsideReviewed: dropped,
      engineErrors,
      problems,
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

/** What to warn about in a Code Analyzer result; empty when the result is complete. */
export function codeAnalyzerWarnings(result) {
  if (!result) return [];
  if (result.status === 'skipped') return [`Code Analyzer not run: ${result.reason}. The review runs without rule-based findings.`];
  return result.problems?.length ? [`Code Analyzer: ${result.problems.join('; ')}.`] : [];
}

/** The CODE ANALYZER FINDINGS section of the review prompt. */
export function formatCodeAnalyzerSection(result) {
  const header = '## CODE ANALYZER FINDINGS (sf code-analyzer run, Recommended rules, changed files only)';
  if (!result || result.status === 'skipped') {
    const reason = result?.reason ?? 'not run';
    return `${header}\n- Not run: ${reason}. No rule-based findings are available; review the diff for them yourself.`;
  }
  const { violations, problems = [] } = result;
  const sorted = [...violations].sort((a, b) => (a.severity ?? 0) - (b.severity ?? 0));
  const lines = sorted.slice(0, MAX_FINDINGS_IN_PROMPT).map((v) => {
    const where = v.file ? ` ${v.file}${v.line != null ? `:${v.line}` : ''}` : '';
    const message = v.message.length > MAX_MESSAGE_CHARS ? `${v.message.slice(0, MAX_MESSAGE_CHARS)}…` : v.message;
    return `- [sev${v.severity ?? '?'} ${SEVERITY_NAMES[v.severity] ?? '?'}] ${v.engine}:${v.rule}${where} — ${message}`;
  });
  if (sorted.length > MAX_FINDINGS_IN_PROMPT) lines.push(`- …and ${sorted.length - MAX_FINDINGS_IN_PROMPT} more of lower or equal severity.`);
  if (!lines.length && !problems.length) lines.push('- No violations on the changed files.');
  for (const problem of problems) lines.push(`- Not known: ${problem}.`);
  if (problems.length) lines.push('- So this list is not complete: review the diff for rule-detectable issues yourself too.');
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

/** The PR comment body: the review, then what it did not get and a line on the Code Analyzer run. */
export function buildReviewComment({ base, review, analyzer, notReviewed = [], unclear }) {
  const parts = [`## sfdt review (vs ${base})`, '', String(review ?? '').trim(), ''];
  if (notReviewed.length) parts.push(`_Not reviewed in full (diff size cap, or no diff text from git): ${nameList(notReviewed)}._`, '');
  if (unclear) parts.push(`_This review has no clear verdict: ${unclear}._`, '');
  if (analyzer?.status === 'ok') {
    const found = `${plural(analyzer.violations.length, 'violation')} on the changed files, passed to the review`;
    parts.push(`_Code Analyzer: ${[found, ...(analyzer.problems ?? [])].join('; ')}._`);
  } else if (analyzer?.status === 'skipped') {
    parts.push(`_Code Analyzer not run: ${analyzer.reason}._`);
  } else if (analyzer) {
    parts.push(`_Code Analyzer: ${analyzer.problems.join('; ')}. This is not a clean result._`);
  }
  return parts.join('\n').trimEnd() + '\n';
}

/**
 * `sfdt review`: review the package-directory diff between `base` and HEAD with the
 * configured AI provider.
 *
 * Interactive by default (a CLI provider streams to the terminal; the http provider's answer is
 * printed when it is complete). `--json`, `--fail-on` and
 * `--comment` need the review text, so they run the provider without blocking and read it;
 * `--agent` runs it without blocking and prints it.
 *
 * @param {object} options - Commander options (base, agent, maxDiffKb, codeAnalyzer, json,
 *   failOn, comment, pr)
 */
export async function runReview(options) {
  const json = !!options.json;
  const capture = json || options.failOn !== undefined || !!options.comment;
  const say = json ? () => {} : (fn, msg) => print[fn](msg);
  const warnings = [];
  try {
    // Validate the options before any work.
    evaluateGate({ parsed: true, findings: [] }, options.failOn);
    const base = checkBase(options.base);
    const maxBytes = parseMaxDiffKb(options.maxDiffKb) * 1024;

    const config = await loadConfig();
    const projectRoot = config._projectRoot;

    if (!config.features?.ai) {
      throw new ReviewError('AI features are disabled. Enable them in .sfdt/config.json (features.ai: true).');
    }
    if (!(await isAiAvailable(config))) throw new ReviewError(aiUnavailableMessage(config));

    say('header', `Code Review (vs ${base})`);

    const packageDirs = reviewPackageDirs(config);
    const changed = await listChangedFiles({ projectRoot, base });
    const { reviewed, excluded } = selectReviewFiles(changed, packageDirs);
    const patches = new Map();
    const collect = (cap) =>
      collectReviewDiff({ projectRoot, base, files: reviewed, maxBytes: cap, cache: patches });

    if (!reviewed.length) {
      const dirs = packageDirs.join(', ');
      const msg = excluded.length
        ? `Nothing to review between ${base} and HEAD: ${plural(excluded.length, 'changed file')}, all outside the package directories (${dirs}) or static resources.`
        : `No changes found in package directories (${dirs}) between ${base} and HEAD.`;
      if (json) {
        const scope = { base, packageDirs, reviewed: [], excluded, omitted: [], truncated: [], maxDiffKb: maxBytes / 1024 };
        emitJson({ ...scope, codeAnalyzer: null, findings: [], counts: countFindings([]), gate: evaluateGate({ parsed: true, findings: [] }, options.failOn), review: '' }, { warnings: [msg] });
        return;
      }
      print.warning(msg);
      if (!excluded.length) print.info('Make sure you have commits on your branch that differ from the base.');
      return;
    }
    if (!(await collect(maxBytes)).diff.trim()) {
      throw new ReviewError(`git lists ${plural(reviewed.length, 'changed file')} between ${base} and HEAD but gave no diff text for them (${BINARY_WHY}): ${nameList(reviewed.map((f) => f.path))}`);
    }

    const analyzer =
      options.codeAnalyzer === false
        ? null
        : await runCodeAnalyzer({ projectRoot, packageDirs, files: reviewed });
    if (analyzer?.status === 'ok') {
      say('info', `Code Analyzer: ${analyzer.violations.length} violation(s) on the changed files, passed to the review.`);
    }
    for (const msg of codeAnalyzerWarnings(analyzer)) {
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
      { maxMembers: MAX_NAMES },
    );

    const argLimit = promptArgumentLimitBytes(config) ?? null;
    const { prompt, cap, clamped, diffResult } = await assembleReviewPrompt({
      maxBytes,
      argLimit,
      collect,
      compose: ({ diff, omitted, truncated, empty }, capBytes) => {
        const contextBlock = buildContextBlock([
          projectCtx,
          metadataTypes,
          formatTestRunsSection(testRuns),
          formatPreflightSection(preflight),
          reviewSecurityGuidance(config.sourceApiVersion),
          formatDiffScopeSection({ packageDirs, reviewed, excluded, omitted, truncated, empty, maxBytes: capBytes }),
          analyzer ? formatCodeAnalyzerSection(analyzer) : '',
          capture ? FINDINGS_BLOCK_SECTION : '',
        ]);
        return (contextBlock ? contextBlock + '\n\n' : '') + reviewPrompt + diff;
      },
    });
    const { diff, omitted, truncated, empty } = diffResult;
    const notReviewed = [...truncated, ...omitted, ...empty];

    const scope = {
      base,
      packageDirs,
      reviewed: reviewed.map((f) => f.path),
      excluded,
      omitted,
      truncated,
      empty,
      maxDiffKb: Math.floor(cap / 1024),
    };

    say('info', `Reviewing ${diff.split('\n').length} lines of diff in ${reviewed.length - omitted.length - empty.length} file(s)...`);
    if (omitted.length || truncated.length) {
      const why = clamped
        ? ` (the AI provider takes the whole prompt as one command-line argument of at most ${Math.floor(argLimit / 1024)} KB, so the diff cap was lowered from ${maxBytes / 1024} KB)`
        : ' (see --max-diff-kb)';
      const msg = `Diff is larger than ${scope.maxDiffKb} KB: ${omitted.length + truncated.length} file(s) cut or left out${why}.`;
      warnings.push(msg);
      say('warning', msg);
    }
    if (empty.length) {
      const msg = `git gave no diff text for ${plural(empty.length, 'changed file')} (${BINARY_WHY}): ${nameList(empty)}. The review did not see them.`;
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
    // An exit code that is not 0 (missing on a timeout or a failed start) means the answer may be
    // absent or cut off, whatever text came back.
    const answer = String(aiResult?.stdout ?? '').trim();
    const streamed = !capture && !options.agent && getConfiguredProvider(config) !== 'http';
    if (aiResult?.exitCode !== 0 || aiResult.cutOff || (!answer && !streamed)) {
      const why = aiResult?.cutOff || String(aiResult?.stderr ?? '').trim().split('\n').pop();
      throw new ReviewError(`The AI provider ${answer ? 'did not finish the review' : 'returned no review'}${why ? `: ${why}` : ''}.`);
    }
    if (streamed) return;
    if (!capture) {
      console.log(answer);
      return;
    }

    const reading = readReview(answer);
    const review = reading.text;
    const gate = evaluateGate(reading, options.failOn);
    if (gate.failOn && notReviewed.length) gate.notReviewed = notReviewed;
    if (gate.failOn && empty.length) {
      // Never a pass on code nobody reviewed. (Files past the size cap are named instead.)
      const unseen = `git gave no diff text for ${nameList(empty)}, so the review did not see ${empty.length === 1 ? 'it' : 'them'}`;
      gate.reason = [gate.reason, unseen].filter(Boolean).join('; ');
      gate.failed = true;
    }
    if (!reading.parsed) {
      const msg = `The review has no clear verdict: ${reading.reason}.${gate.failOn ? ' The --fail-on gate fails closed.' : ''}`;
      warnings.push(msg);
      say('warning', msg);
    }

    let comment;
    if (options.comment) {
      comment = await postPrComment(buildReviewComment({ base, review, analyzer, notReviewed, unclear: reading.reason }), {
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
          findingsReliable: reading.parsed,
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
      else if (gate.failOn) {
        const but = notReviewed.length ? ` for the diff that was sent; ${plural(notReviewed.length, 'file')} not reviewed in full` : '';
        print.success(`Review gate (--fail-on ${gate.failOn}) passed${but}.`);
      }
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
