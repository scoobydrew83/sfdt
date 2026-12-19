// AI code review of a branch diff (`sfdt review`). The command registers flags and calls
// runReview(); everything else lives here.
import { execa as defaultExeca } from 'execa';
import { loadConfig } from './config.js';
import { isAiAvailable, aiUnavailableMessage, runAiPrompt } from './ai.js';
import { getPrompt, reviewSecurityGuidance } from './prompts.js';
import { print } from './output.js';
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

/** Parse `--max-diff-kb`; a missing or bad value falls back to the default. */
export function resolveMaxDiffBytes(value) {
  const kb = Number(value);
  return (Number.isFinite(kb) && kb > 0 ? kb : DEFAULT_MAX_DIFF_KB) * 1024;
}

/**
 * `sfdt review`: review the package-directory diff between `base` and HEAD with the
 * configured AI provider.
 *
 * @param {object} options - Commander options (base, agent, maxDiffKb)
 */
export async function runReview(options) {
  try {
    const config = await loadConfig();
    const projectRoot = config._projectRoot;

    if (!config.features?.ai) {
      print.error('AI features are disabled. Enable them in .sfdt/config.json (features.ai: true).');
      process.exitCode = 1;
      return;
    }

    if (!(await isAiAvailable(config))) {
      print.error(aiUnavailableMessage(config));
      process.exitCode = 1;
      return;
    }

    print.header(`Code Review (vs ${options.base})`);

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

    if (!diff.trim()) {
      print.warning(`No changes found in package directories (${packageDirs.join(', ')}) between ${options.base} and HEAD.`);
      if (excluded.length) print.info(`${excluded.length} changed file(s) outside them or in static resources were not reviewed.`);
      print.info('Make sure you have commits on your branch that differ from the base.');
      return;
    }

    print.info(`Reviewing ${diff.split('\n').length} lines of diff in ${reviewed.length - omitted.length} file(s)...`);
    if (omitted.length || truncated.length) {
      print.warning(`Diff is larger than ${Math.round(maxBytes / 1024)} KB: ${omitted.length + truncated.length} file(s) cut or left out (see --max-diff-kb).`);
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
    ]);

    const reviewPrompt = await getPrompt('review', config._configDir);
    const prompt = (contextBlock ? contextBlock + '\n\n' : '') + reviewPrompt + diff;

    await runAiPrompt(prompt, {
      config,
      allowedTools: ['Read', 'Grep'],
      cwd: projectRoot,
      aiEnabled: true,
      interactive: !options.agent,
    });
  } catch (err) {
    print.error(`Review failed: ${err.message}`);
    process.exitCode = resolveExitCode(err);
  }
}
