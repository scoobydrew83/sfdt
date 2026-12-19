// AI code review of a branch diff (`sfdt review`). The command registers flags and calls
// runReview(); everything else lives here.
import os from 'os';
import path from 'path';
import fs from 'fs-extra';
import { execa as defaultExeca } from 'execa';
import { loadConfig } from './config.js';
import { isAiAvailable, aiUnavailableMessage, runAiPrompt } from './ai.js';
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

/** Default cap on the diff sent to the model, in KB. */
export const DEFAULT_MAX_DIFF_KB = 256;

const CUT_MARKER = '\n[sfdt: diff of this file cut at the size cap]';

/**
 * Parse `git diff --name-status` output.
 * @param {string} text
 * @returns {Array<{status: string, path: string, oldPath?: string}>}
 */
export function parseNameStatus(text) {
  const entries = [];
  for (const line of String(text ?? '').split('\n')) {
    if (!line.trim()) continue;
    const [status, a, b] = line.split('\t');
    if (!status || !a) continue;
    if (b) entries.push({ status: status[0], path: b, oldPath: a });
    else entries.push({ status: status[0], path: a });
  }
  return entries;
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

function fileOfChunk(chunk) {
  const m = chunk.match(/^diff --git a\/(\S+) b\/(\S+)/);
  return m ? m[2] : '(unknown file)';
}

/**
 * Diff the reviewed paths only, then cap the size at file boundaries: files that do not fit
 * are omitted (and named), and a first file larger than the whole cap is cut, not dropped.
 *
 * @returns {Promise<{diff: string, omitted: string[], truncated: string[]}>}
 */
export async function collectReviewDiff({ projectRoot, base, files, maxBytes, execaFn = defaultExeca }) {
  const paths = [];
  for (const f of files) {
    if (f.oldPath) paths.push(f.oldPath);
    paths.push(f.path);
  }
  if (!paths.length) return { diff: '', omitted: [], truncated: [] };
  const result = await execaFn('git', ['diff', `${base}...HEAD`, '--', ...paths], { cwd: projectRoot, reject: false });
  const full = result?.stdout || '';
  const chunks = full.split(/^(?=diff --git )/m).filter((c) => c.trim());
  const kept = [];
  const omitted = [];
  const truncated = [];
  let used = 0;
  for (const raw of chunks) {
    const chunk = raw.endsWith('\n') ? raw : `${raw}\n`;
    const size = Buffer.byteLength(chunk);
    if (used + size <= maxBytes) {
      kept.push(chunk);
      used += size;
    } else if (kept.length === 0) {
      const cut = Buffer.from(chunk).subarray(0, Math.max(0, maxBytes - Buffer.byteLength(CUT_MARKER) - 1)).toString();
      kept.push(`${cut.replace(/\uFFFD$/, '')}${CUT_MARKER}\n`);
      used = maxBytes;
      truncated.push(fileOfChunk(chunk));
    } else {
      omitted.push(fileOfChunk(chunk));
    }
  }
  return { diff: kept.join(''), omitted, truncated };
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
  const kb = Math.round(maxBytes / 1024);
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
    const violations = parsed.violations.map((v) => {
      const loc = v.locations?.[v.primaryLocationIndex ?? 0] ?? v.locations?.[0] ?? {};
      return {
        rule: String(v.rule ?? ''),
        engine: String(v.engine ?? ''),
        severity: Number(v.severity),
        file: loc.file ?? null,
        line: loc.startLine ?? null,
        message: String(v.message ?? ''),
      };
    });
    const counts = parsed.violationCounts ?? { total: violations.length };
    return { status: 'ok', version: probe.version, violationCounts: counts, violations };
  } finally {
    await fs.remove(outFile).catch(() => {});
  }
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

/** Parse `--max-diff-kb`; a missing or bad value falls back to the default. */
export function resolveMaxDiffBytes(value) {
  const kb = Number(value);
  return (Number.isFinite(kb) && kb > 0 ? kb : DEFAULT_MAX_DIFF_KB) * 1024;
}

// ─── Reading the review: findings, gate, comment ──────────────────────────────

/** Review severities, most severe first (the rubric's SEVERITY list). */
export const REVIEW_SEVERITIES = ['critical', 'high', 'medium', 'low'];

const FINDING_HEADING = /^\s*(?:\*\*)?\[(CRITICAL|HIGH|MEDIUM|LOW)\]\s*(.+?)\s+[—–-]\s+(.+?)(?:\*\*)?\s*$/i;
const FIELD = /^\s*(What|Why|Fix):\s*(.*)$/i;

/**
 * Read the findings out of review text written to the rubric's format
 * (`**[SEVERITY] Category — File:Line**` then What/Why/Fix lines).
 *
 * `parsed` is true when the text follows the format (a Summary or Findings heading, a finding,
 * or "No issues found"); a gate must not pass a review it could not read.
 *
 * @param {string} text
 * @returns {{parsed: boolean, findings: object[]}}
 */
export function parseReviewFindings(text) {
  const findings = [];
  let current = null;
  for (const line of String(text ?? '').split('\n')) {
    const heading = line.match(FINDING_HEADING);
    if (heading) {
      const location = heading[3].trim();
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
    const field = current && line.match(FIELD);
    if (field) current[field[1].toLowerCase()] = field[2].trim();
  }
  const structured = /^##\s+(Summary|Findings)\b/m.test(String(text ?? ''));
  const clean = /No issues found/i.test(String(text ?? ''));
  return { parsed: findings.length > 0 || (structured && clean), findings };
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
export function evaluateGate({ parsed, findings }, failOn) {
  if (failOn === undefined || failOn === null || failOn === false) return { failOn: null, failed: false };
  const threshold = String(failOn).toLowerCase();
  const rank = REVIEW_SEVERITIES.indexOf(threshold);
  if (rank < 0) throw new Error(`--fail-on must be one of ${REVIEW_SEVERITIES.join(', ')} (got "${failOn}")`);
  if (!parsed) {
    return { failOn: threshold, failed: true, reason: 'could not read severities from the review output' };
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

class ReviewError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ReviewError';
  }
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
    if (options.failOn) evaluateGate({ parsed: true, findings: [] }, options.failOn); // validate early

    const config = await loadConfig();
    const projectRoot = config._projectRoot;

    if (!config.features?.ai) {
      throw new ReviewError('AI features are disabled. Enable them in .sfdt/config.json (features.ai: true).');
    }
    if (!(await isAiAvailable(config))) throw new ReviewError(aiUnavailableMessage(config));

    say('header', `Code Review (vs ${options.base})`);

    const nameStatusResult = await defaultExeca('git', ['diff', '--name-status', `${options.base}...HEAD`], {
      cwd: projectRoot,
      reject: false,
    });
    const nameStatus = nameStatusResult?.stdout || '';
    const packageDirs = reviewPackageDirs(config);
    const { reviewed, excluded } = selectReviewFiles(parseNameStatus(nameStatus), packageDirs);
    const maxBytes = resolveMaxDiffBytes(options.maxDiffKb);
    const { diff, omitted, truncated } = await collectReviewDiff({
      projectRoot,
      base: options.base,
      files: reviewed,
      maxBytes,
    });

    const scope = {
      base: options.base,
      packageDirs,
      reviewed: reviewed.map((f) => f.path),
      excluded,
      omitted,
      truncated,
      maxDiffKb: Math.round(maxBytes / 1024),
    };

    if (!diff.trim()) {
      const msg = `No changes found in package directories (${packageDirs.join(', ')}) between ${options.base} and HEAD.`;
      if (json) {
        emitJson({ ...scope, codeAnalyzer: null, findings: [], counts: countFindings([]), gate: evaluateGate({ parsed: true, findings: [] }, options.failOn), review: '' }, { warnings: [msg] });
        return;
      }
      print.warning(msg);
      if (excluded.length) print.info(`${excluded.length} changed file(s) outside them or in static resources were not reviewed.`);
      print.info('Make sure you have commits on your branch that differ from the base.');
      return;
    }

    say('info', `Reviewing ${diff.split('\n').length} lines of diff in ${reviewed.length - omitted.length} file(s)...`);
    if (omitted.length || truncated.length) {
      const msg = `Diff is larger than ${scope.maxDiffKb} KB: ${omitted.length + truncated.length} file(s) cut or left out (see --max-diff-kb).`;
      warnings.push(msg);
      say('warning', msg);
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

    const [projectCtx, testRuns, preflight] = await Promise.all([
      buildProjectContext(config),
      readLatestTestRuns(config, 3),
      readLatestPreflight(config),
    ]);

    const metadataTypes = formatMetadataTypesSection(
      parseDiffToMetadata(nameStatus, { sourcePath: config.defaultSourcePath }),
    );

    const contextBlock = buildContextBlock([
      projectCtx,
      metadataTypes,
      formatTestRunsSection(testRuns),
      formatPreflightSection(preflight),
      reviewSecurityGuidance(config.sourceApiVersion),
      formatDiffScopeSection({ packageDirs, reviewed, excluded, omitted, truncated, maxBytes }),
      analyzer ? formatCodeAnalyzerSection(analyzer) : '',
    ]);

    const reviewPrompt = await getPrompt('review', config._configDir);
    const prompt = (contextBlock ? contextBlock + '\n\n' : '') + reviewPrompt + diff;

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
    if (!reading.parsed) warnings.push('The review does not follow the expected format; no findings could be read from it.');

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
