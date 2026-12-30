import os from 'os';
import path from 'path';
import fs from 'fs-extra';
import { execa as defaultExeca } from './exec.js';
import { loadConfig } from './config.js';
import { assertOneNameInGit, branchRef, foldPath } from './git-utils.js';
import { isAiAvailable, aiUnavailableMessage, getConfiguredProvider, runAiPrompt, promptArgumentLimitBytes, providerPromptBytes } from './ai.js';
import { redactSensitiveData } from './audit-logger.js';
import { getPrompt, reviewSecurityGuidance } from './prompts.js';
import { print, emitJson, emitJsonError } from './output.js';
import { postPrComment } from './github-pr.js';
import { resolveExitCode } from './exit-codes.js';
import { parseDiffToMetadata } from './metadata-mapper.js';
import { packageDiffScope } from './source-dirs.js';
import { metadataFolders } from './metadata-registry.js';
import { showControlCharsInAnswer } from './control-chars.js';
import { analyzerConfigText, analyzerPath, refusedAnalyzerConfig, refusedAnalyzerPaths, unscannablePaths } from './code-analyzer-config.js';
import { readApexMetaVersion } from './apex-meta-version.js';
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

export { REVIEW_SEVERITIES, FINDINGS_BLOCK_SECTION, countFindings, evaluateGate, readReview } from './review-reading.js';

export const DEFAULT_MAX_DIFF_KB = 96;

class ReviewError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ReviewError';
  }
}

// GUARD(test: test/lib/review-runner.test.js::U062: a class git calls binary): file content starts with +, - or a space, so only git can write this line unindented
const BINARY_PATCH = /(?:^|\n)Binary files [^\n]* differ(?:\n|$)/;
const LINK_PATCH = /(?:^|\n)(?:new file mode|new mode|index [0-9a-f]+\.\.[0-9a-f]+) (?:120000|160000)(?:\n|$)/;
const BINARY_WHY = 'binary to git: a NUL byte, UTF-16, or a .gitattributes rule';

const BINARY_ASSET_NAMES = [
  /\.(?:png|jpe?g|gif|bmp|ico|webp|avif|tiff?|heic|psd)$/i,
  /\.(?:woff2?|ttf|otf|eot)$/i,
  /\.(?:zip|gz|tgz|tar|bz2|xz|7z|rar)$/i,
  /\.(?:mp3|mp4|m4a|m4v|wav|ogg|webm|mov|avi|wmv|flac)$/i,
  /\.(?:pdf|docx?|xlsx?|pptx?)$/i,
  /(?:^|\/)contentassets\/[^/]+\.asset$/i,
  /(?:^|\/)siteDotComSites\/[^/]+\.site$/i,
];

function isBinaryAsset({ path: file, oldPath }) {
  return [file, oldPath].filter(Boolean).every((p) => BINARY_ASSET_NAMES.some((name) => name.test(p.replace(/\\/g, '/'))));
}

// GUARD(test: test/lib/review-runner.test.js::a submodule with ignore = all and a file named like a pathspec are not skipped): the repository can hide a submodule, and a file name can read as a pathspec
const DIFF_ARGS = ['--literal-pathspecs', 'diff', '--relative', '--ignore-submodules=none', '--submodule=short'];

const CUT_MARKER = '\n[sfdt: diff of this file cut at the size cap]';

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

export function checkBase(base) {
  // GUARD(test: test/commands/review.test.js::U061: an empty --base or one git would read as an option): both would give an empty diff and exit 0
  const text = String(base ?? '').trim();
  if (!text || text.startsWith('-')) throw new ReviewError(`--base must be a branch, tag or commit (got "${base ?? ''}")`);
  return text;
}

export async function listChangedFiles({ projectRoot, base, execaFn = defaultExeca }) {
  // GUARD(test: test/lib/review-runner.test.js::stops when git has the project folder under another name too): git lists the files under one spelling only
  await assertOneNameInGit(projectRoot);
  // GUARD(test: test/commands/review.test.js::reads the changed file names with -z): without -z git quotes unusual paths
  const result = await execaFn('git', [...DIFF_ARGS, '--name-status', '-z', `${base}...HEAD`], { cwd: projectRoot, reject: false });
  // GUARD(test: test/lib/review-runner.test.js::U062: a base git cannot resolve is an error): an empty list would read as no changes
  if (gitFailed(result)) throw gitFailure(`git diff ${base}...HEAD`, result);
  const entries = parseNameStatus(result.stdout || '');
  if (!entries.length && String(result.stdout ?? '').trim()) throw new ReviewError('Could not read the list of changed files git returned.');
  return entries;
}

function toNameStatusText(entries) {
  return entries.map((e) => [e.status, ...(e.oldPath ? [e.oldPath] : []), e.path].join('\0')).join('\0') + '\0';
}

function normalizeDir(dir) {
  const text = String(dir ?? '').replace(/\\/g, '/');
  return text.replace(/^(?:\.\/+)+/, '').replace(/\/+$/, '') || (text ? '.' : '');
}

export function reviewScope(config) {
  const { paths, warnings, leftOut } = packageDiffScope(config);
  return { packageDirs: paths.map(normalizeDir), scopePaths: paths, warnings, outsideDirs: leftOut.map(normalizeDir) };
}

// GUARD(test: test/lib/review-runner.test.js::a folder that differs from the package directory only in letter case is reviewed): on a Mac or Windows both are one folder
function inDir(file, dir) {
  return dir === '.' || foldPath(`${file}/`).startsWith(foldPath(`${dir}/`));
}

function isStaticResource(file) {
  const { all, strict } = metadataFolders();
  const folders = file.split('/').slice(0, -1).filter((folder) => all.has(folder.toLowerCase()));
  // GUARD(test: test/lib/review-runner.test.js::a folder spelled StaticResources is no static resource folder): Salesforce matches the name with its case and deploys a class in it
  return folders[0] === 'staticresources' && !folders.some((folder) => folder !== 'staticresources' && strict.has(folder.toLowerCase()));
}

function whyLeftOut(filePath, dirs) {
  const file = filePath.replace(/\\/g, '/');
  // GUARD(test: test/lib/review-runner.test.js::a change to the folder that holds a package directory is in scope): it can only be a link or a submodule, which replaces the package directory
  if (!dirs.some((d) => inDir(file, d) || inDir(d, file))) return 'outside package directories';
  // GUARD(test: test/lib/review-runner.test.js::code in a bundle above or below a staticresources folder is reviewed): Salesforce deploys it as code, not as a static resource
  return isStaticResource(file) ? 'static resource' : null;
}

export function selectReviewFiles(entries, packageDirs) {
  const dirs = packageDirs.map(normalizeDir).filter(Boolean);
  const reviewed = [];
  const excluded = [];
  for (const entry of entries) {
    const reason = whyLeftOut(entry.path, dirs);
    // GUARD(test: test/lib/review-runner.test.js::a file moved into or out of the package directories is reviewed as added or deleted): git shows no content for a pure rename
    const crosses = entry.oldPath && !reason !== !whyLeftOut(entry.oldPath, dirs);
    if (reason) excluded.push({ path: entry.path, reason });
    if (crosses) reviewed.push(reason ? { status: 'D', path: entry.oldPath } : { status: 'A', path: entry.path });
    else if (!reason) reviewed.push(entry);
  }
  return { reviewed, excluded };
}

export async function collectReviewDiff({ projectRoot, base, files, maxBytes, execaFn = defaultExeca, cache = new Map() }) {
  const kept = [];
  const omitted = [];
  const truncated = [];
  const empty = [];
  const binaryAssets = [];
  const links = [];
  const redacted = [];
  let used = 0;
  for (const f of files) {
    if (used >= maxBytes) {
      omitted.push(f.path);
      continue;
    }
    if (!cache.has(f.path)) {
      const paths = f.oldPath ? [f.oldPath, f.path] : [f.path];
      const result = await execaFn('git', [...DIFF_ARGS, `${base}...HEAD`, '--', ...paths], { cwd: projectRoot, reject: false });
      if (gitFailed(result)) throw gitFailure(`git diff ${base}...HEAD -- ${f.path}`, result);
      // GUARD(test: test/lib/review-runner.test.js::U062: a private key in a file that is cut is redacted): half a private key no longer looks like one
      let hidesCode = false;
      const patch = redactSensitiveData(result.stdout || '', (lines) => {
        if (/^[+-]/m.test(lines)) hidesCode = true;
      });
      cache.set(f.path, { patch, hidesCode });
    }
    const { patch: raw, hidesCode } = cache.get(f.path);
    if (LINK_PATCH.test(raw)) {
      links.push(f.path);
      continue;
    }
    // GUARD(test: test/lib/review-runner.test.js::U062: a binary asset is listed apart): code that git calls binary must stay in empty, which fails the gate
    if (BINARY_PATCH.test(raw) && isBinaryAsset(f)) {
      binaryAssets.push(f.path);
      continue;
    }
    if (!raw.trim() || BINARY_PATCH.test(raw)) {
      empty.push(f.path);
      continue;
    }
    const chunk = raw.endsWith('\n') ? raw : `${raw}\n`;
    const size = Buffer.byteLength(chunk);
    if (used + size <= maxBytes) {
      if (hidesCode) redacted.push(f.path);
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
  return { diff: kept.join(''), omitted, truncated, empty, binaryAssets, links, redacted };
}

function parseBlobBatch(stdout, count) {
  const bytes = Buffer.from(stdout ?? '');
  const blobs = [];
  let pos = 0;
  while (blobs.length < count && pos < bytes.length) {
    const newline = bytes.indexOf('\n', pos);
    const end = newline === -1 ? bytes.length : newline;
    const header = bytes.subarray(pos, end).toString();
    pos = end + 1;
    if (header.endsWith(' missing')) {
      blobs.push({ found: false });
      continue;
    }
    const size = /^[0-9a-f]+ blob (\d+)$/.exec(header)?.[1];
    if (size === undefined) break;
    blobs.push({ found: true, text: bytes.subarray(pos, pos + Number(size)).toString() });
    pos += Number(size) + 1;
  }
  return blobs;
}

export async function readApexVersions({ projectRoot, files, projectVersion, execaFn = defaultExeca }) {
  const apex = new Set();
  for (const f of files) {
    const source = f.path.replace(/-meta\.xml$/i, '');
    if (f.status !== 'D' && /\.(?:cls|trigger)$/i.test(source)) apex.add(source);
  }
  if (!apex.size) return [];
  const askable = [...apex].filter((file) => !file.includes('\n'));
  const result = await execaFn('git', ['cat-file', '--batch'], {
    cwd: projectRoot,
    reject: false,
    encoding: 'buffer',
    input: askable.map((file) => `HEAD:./${file}-meta.xml\n`).join(''),
  });
  const blobs = gitFailed(result) ? [] : parseBlobBatch(result.stdout, askable.length);
  const versions = new Map(
    blobs.map((blob, i) => [askable[i], blob.found ? readApexMetaVersion(blob.text) : (projectVersion ?? null)]),
  );
  return [...apex].map((file) => ({ path: file, apiVersion: versions.get(file) ?? null }));
}

const MIN_DIFF_BYTES = 4 * 1024;

export async function assembleReviewPrompt({ maxBytes, argLimit, collect, compose }) {
  let cap = argLimit ? Math.min(maxBytes, argLimit) : maxBytes;
  for (;;) {
    const diffResult = await collect(cap);
    const prompt = compose(diffResult, cap);
    const size = argLimit ? providerPromptBytes(prompt) : 0;
    if (!argLimit || size <= argLimit) return { prompt, cap, clamped: cap < maxBytes, diffResult };
    if (cap <= MIN_DIFF_BYTES) break;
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

function nameList(names) {
  const more = names.length - MAX_NAMES;
  return names.slice(0, MAX_NAMES).join(', ') + (more > 0 ? ` and ${more} more` : '');
}

export function formatDiffScopeSection({ packageDirs, reviewed, excluded, omitted, truncated, empty = [], binaryAssets = [], links = [], redacted = [], maxBytes }) {
  const lines = [`- Reviewed: ${plural(reviewed.length - binaryAssets.length, 'changed file')} under ${packageDirs.join(', ')}.`];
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
  if (binaryAssets.length) lines.push(`- Changed binary assets (images, fonts, archives, media, documents, site files), which you have not seen: ${nameList(binaryAssets)}.`);
  if (links.length) lines.push(`- Changed symbolic links and submodules, whose content you have not seen: ${nameList(links)}.`);
  if (redacted.length) lines.push(`- Text that may be code was replaced by [REDACTED] in: ${nameList(redacted)}.`);
  return `## DIFF SCOPE\n${lines.join('\n')}`;
}

const CODE_ANALYZER_PLUGIN = '@salesforce/plugin-code-analyzer';
const CODE_ANALYZER_TIMEOUT_MS = 10 * 60 * 1000;
const SEVERITY_NAMES = { 1: 'Critical', 2: 'High', 3: 'Moderate', 4: 'Low', 5: 'Info' };
const MAX_FINDINGS_IN_PROMPT = 50;
const MAX_MESSAGE_CHARS = 300;
const ENGINE_ERROR_RULES = new Set(['UnexpectedEngineError', 'UninstantiableEngineError']);
const SF_ENV = { SF_DISABLE_AUTOUPDATE: 'true' };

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
  // GUARD(test: test/lib/review-runner.test.js::is not run, so review never installs it): running a just-in-time plugin installs it
  if (!plugin || plugin.type === 'jit') {
    return { installed: false, reason: 'Code Analyzer v5 is not installed (install it with `sf plugins install code-analyzer`)' };
  }
  if (!(major >= 5)) {
    return { installed: false, reason: `Code Analyzer ${plugin.version} is older than v5 (install v5 with \`sf plugins install code-analyzer\`)` };
  }
  return { installed: true, version: plugin.version };
}

export async function runCodeAnalyzer({ projectRoot, packageDirs, files, execaFn = defaultExeca }) {
  const changed = files.filter((f) => f.status !== 'D').map((f) => f.path);
  if (!changed.length) return { status: 'skipped', reason: 'no changed files to analyze' };
  // GUARD(test: test/lib/code-analyzer-config.test.js::a review does not start Code Analyzer and says why): the config of the repository can run its code
  const unscannable = new Set(unscannablePaths(changed));
  const targets = changed.filter((file) => !unscannable.has(file));
  const notScanned = refusedAnalyzerPaths(changed);
  const refused = refusedAnalyzerConfig(projectRoot) ?? refusedAnalyzerPaths(packageDirs) ?? (targets.length ? null : notScanned);
  if (refused) return { status: 'skipped', reason: refused };
  const probe = await codeAnalyzerInstalled(execaFn);
  if (!probe.installed) return { status: 'skipped', reason: probe.reason };

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'sfdt-review-'));
  const outFile = path.join(tmpDir, 'results.json');
  const configFile = path.join(tmpDir, 'code-analyzer.json');
  const args = ['code-analyzer', 'run'];
  for (const dir of packageDirs) args.push('--workspace', analyzerPath(dir));
  for (const t of targets) args.push('--target', analyzerPath(t));
  args.push('--output-file', outFile);
  try {
    const configText = analyzerConfigText(projectRoot);
    if (configText) {
      await fs.writeFile(configFile, configText);
      args.push('--config-file', configFile);
    }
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
    const runDir = typeof parsed.runDir === 'string' && path.isAbsolute(parsed.runDir) ? parsed.runDir : projectRoot;
    let realRoot = projectRoot;
    try {
      realRoot = fs.realpathSync(projectRoot);
    } catch {
    }
    // GUARD(test: test/lib/review-runner.test.js::U060: a project reached through a symlink keeps its violations): Code Analyzer reports the resolved path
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

    const problems = notScanned ? [notScanned] : [];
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
    await fs.remove(tmpDir).catch(() => {});
  }
}

function projectRelative(roots, baseDir, file) {
  const abs = path.resolve(baseDir, file);
  for (const root of roots) {
    const rel = path.relative(root, abs);
    if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) return rel.split(path.sep).join('/');
  }
  return abs.split(path.sep).join('/');
}

export function codeAnalyzerWarnings(result) {
  if (!result) return [];
  if (result.status === 'skipped') return [`Code Analyzer not run: ${result.reason}. The review runs without rule-based findings.`];
  return result.problems?.length ? [`Code Analyzer: ${result.problems.join('; ')}.`] : [];
}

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

export function parseMaxDiffKb(value) {
  if (value === undefined || value === null) return DEFAULT_MAX_DIFF_KB;
  const text = String(value).trim();
  if (!/^[1-9]\d*$/.test(text)) {
    throw new ReviewError(`--max-diff-kb must be a whole number of KB greater than 0 (got "${value}")`);
  }
  return Number(text);
}

export function buildReviewComment({ base, review, analyzer, notReviewed = [], unclear }) {
  const parts = [`## sfdt review (vs ${base})`, '', String(review ?? '').trim(), ''];
  if (notReviewed.length) parts.push(`_Not reviewed in full (diff size cap, binary asset, link or submodule, redacted text, or no diff text from git): ${nameList(notReviewed)}._`, '');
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

function reportNothingToReview({ json, msg, warnings, base, packageDirs, excluded, binaryAssets, maxBytes, failOn, unseenDirs }) {
  const gate = evaluateGate({ parsed: true, findings: [] }, failOn);
  if (gate.failOn && unseenDirs) Object.assign(gate, { failed: true, reason: unseenDirs });
  if (gate.failed) process.exitCode = 1;
  if (!json) {
    print.warning(msg);
    if (!excluded.length && !binaryAssets.length) print.info('Make sure you have commits on your branch that differ from the base.');
    if (gate.failed) print.error(`Review gate (--fail-on ${gate.failOn}) failed: ${gate.reason}.`);
    return;
  }
  if (gate.failOn && binaryAssets.length) gate.notReviewed = binaryAssets;
  emitJson(
    {
      base,
      packageDirs,
      reviewed: [],
      excluded,
      omitted: [],
      truncated: [],
      empty: [],
      binaryAssets,
      links: [],
      redacted: [],
      maxDiffKb: maxBytes / 1024,
      codeAnalyzer: null,
      findings: [],
      counts: countFindings([]),
      gate,
      review: '',
    },
    { warnings: [...warnings, msg], exitCode: gate.failed ? 1 : 0 },
  );
}

export async function runReview(options) {
  const json = !!options.json;
  const capture = json || options.failOn !== undefined || !!options.comment;
  const say = json ? () => {} : (fn, msg) => print[fn](msg);
  const warnings = [];
  try {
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

    const { packageDirs, scopePaths, warnings: scopeWarnings, outsideDirs } = reviewScope(config);
    for (const msg of scopeWarnings) {
      warnings.push(msg);
      say('warning', msg);
    }
    const unseenDirs = scopeWarnings.length
      ? `changes in a package directory outside the project folder are not reviewed (${nameList(outsideDirs)})`
      : '';
    const ref = await branchRef(base, projectRoot);
    const changed = await listChangedFiles({ projectRoot, base: ref });
    const { reviewed, excluded } = selectReviewFiles(changed, packageDirs);
    const patches = new Map();
    const collect = (cap) =>
      collectReviewDiff({ projectRoot, base: ref, files: reviewed, maxBytes: cap, cache: patches });

    if (!reviewed.length) {
      const dirs = packageDirs.join(', ');
      const msg = excluded.length
        ? `Nothing to review between ${base} and HEAD: ${plural(excluded.length, 'changed file')}, all outside the package directories (${dirs}) or static resources.`
        : `No changes found in package directories (${dirs}) between ${base} and HEAD.`;
      reportNothingToReview({ json, msg, warnings, base, packageDirs, excluded, binaryAssets: [], maxBytes, failOn: options.failOn, unseenDirs });
      return;
    }
    const firstDiff = await collect(maxBytes);
    if (!firstDiff.diff.trim()) {
      if (firstDiff.empty.length) {
        throw new ReviewError(`git lists ${plural(firstDiff.empty.length, 'changed file')} between ${base} and HEAD but gave no diff text for them (${BINARY_WHY}): ${nameList(firstDiff.empty)}`);
      }
      if (firstDiff.links.length) {
        throw new ReviewError(`the only changes to review are symbolic links or submodules, and the review cannot see what they point to: ${nameList(firstDiff.links)}`);
      }
      const { binaryAssets } = firstDiff;
      const msg = `Nothing to review between ${base} and HEAD: the only changes in the package directories are ${plural(binaryAssets.length, 'binary asset')}, not reviewed: ${nameList(binaryAssets)}.`;
      reportNothingToReview({ json, msg, warnings, base, packageDirs, excluded, binaryAssets, maxBytes, failOn: options.failOn, unseenDirs });
      return;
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

    const [projectCtx, testRuns, preflight, reviewPrompt, apexVersions] = await Promise.all([
      buildProjectContext(config),
      readLatestTestRuns(config, 3),
      readLatestPreflight(config),
      getPrompt('review', config._configDir),
      readApexVersions({ projectRoot, files: reviewed, projectVersion: config.sourceApiVersion }),
    ]);

    const metadataTypes = formatMetadataTypesSection(
      parseDiffToMetadata(toNameStatusText(reviewed), { scope: scopePaths }),
      { maxMembers: MAX_NAMES },
    );

    const argLimit = promptArgumentLimitBytes(config) ?? null;
    const { prompt, cap, clamped, diffResult } = await assembleReviewPrompt({
      maxBytes,
      argLimit,
      collect,
      compose: ({ diff, omitted, truncated, empty, binaryAssets, links, redacted }, capBytes) => {
        const contextBlock = buildContextBlock([
          projectCtx,
          metadataTypes,
          formatTestRunsSection(testRuns),
          formatPreflightSection(preflight),
          reviewSecurityGuidance(config.sourceApiVersion, apexVersions),
          formatDiffScopeSection({ packageDirs, reviewed, excluded, omitted, truncated, empty, binaryAssets, links, redacted, maxBytes: capBytes }),
          analyzer ? formatCodeAnalyzerSection(analyzer) : '',
          capture ? FINDINGS_BLOCK_SECTION : '',
        ]);
        return (contextBlock ? contextBlock + '\n\n' : '') + reviewPrompt + diff;
      },
    });
    const { diff, omitted, truncated, empty, binaryAssets, links } = diffResult;
    // GUARD(test: test/commands/review.test.js::text redacted across two files fails the gate): the provider call redacts the whole prompt, which can remove the text between two files
    const redacted = redactSensitiveData(prompt).includes(diff)
      ? diffResult.redacted
      : reviewed.map((f) => f.path).filter((p) => ![...omitted, ...empty, ...binaryAssets, ...links].includes(p));
    const unseen = [...new Set([...truncated, ...omitted, ...empty, ...links, ...redacted])];
    const notReviewed = [...unseen, ...binaryAssets];

    const scope = {
      base,
      packageDirs,
      reviewed: reviewed.map((f) => f.path).filter((p) => !binaryAssets.includes(p)),
      excluded,
      omitted,
      truncated,
      empty,
      binaryAssets,
      links,
      redacted,
      maxDiffKb: Math.floor(cap / 1024),
    };

    say('info', `Reviewing ${diff.split('\n').length} lines of diff in ${reviewed.length - omitted.length - empty.length - binaryAssets.length - links.length} file(s)...`);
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

    if (links.length) {
      const msg = `${plural(links.length, 'changed symbolic link')} or submodule(s) not reviewed: ${nameList(links)}. The review cannot see what they point to.`;
      warnings.push(msg);
      say('warning', msg);
    }

    if (redacted.length) {
      const msg = `Redacting secrets also removed text that may be code from ${plural(redacted.length, 'file')}: ${nameList(redacted)}. The review did not see that text.`;
      warnings.push(msg);
      say('warning', msg);
    }

    if (binaryAssets.length) {
      const msg = `${plural(binaryAssets.length, 'binary asset')} not reviewed: ${nameList(binaryAssets)}.`;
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
    const answer = String(aiResult?.stdout ?? '').trim();
    const streamed = !capture && !options.agent && getConfiguredProvider(config) !== 'http';
    if (aiResult?.exitCode !== 0 || aiResult.cutOff || (!answer && !streamed)) {
      const why = aiResult?.cutOff || redactSensitiveData(String(aiResult?.stderr ?? '')).trim().split('\n').pop();
      throw new ReviewError(`The AI provider ${answer ? 'did not finish the review' : 'returned no review'}${why ? `: ${why}` : ''}.`);
    }
    if (streamed) return;
    if (!capture) {
      console.log(showControlCharsInAnswer(answer));
      return;
    }

    const reading = readReview(answer);
    const review = reading.text;
    const gate = evaluateGate(reading, options.failOn);
    if (gate.failOn && notReviewed.length) gate.notReviewed = notReviewed;
    if (gate.failOn && (unseen.length || unseenDirs)) {
      const reasons = [
        gate.reason,
        unseenDirs,
        empty.length && `git gave no diff text for ${nameList(empty)}, so the review did not see ${empty.length === 1 ? 'it' : 'them'}`,
        truncated.length + omitted.length &&
          `${nameList([...truncated, ...omitted])} did not fit in ${scope.maxDiffKb} KB of diff, so the review did not see all of the change (${clamped ? 'use a nearer --base or the http provider' : 'raise --max-diff-kb or use a nearer --base'})`,
        links.length && `the review cannot see what the link or submodule ${nameList(links)} points to`,
        redacted.length && `text that may be code was redacted in ${nameList(redacted)}`,
      ];
      gate.reason = reasons.filter(Boolean).join('; ');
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
        { warnings, exitCode: failed ? 1 : 0 },
      );
    } else {
      console.log(showControlCharsInAnswer(review));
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
