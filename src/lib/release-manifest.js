import path from 'path';
import fs from 'fs-extra';
import {
  getLatestReleaseTag,
  tagExists,
  isGitClean,
  isGitRepo,
  branchRef,
  getBranchDivergencePoint,
  getCurrentBranch,
  isSafeGitRef,
} from './git-utils.js';
import { computeMetadataDelta } from './metadata-delta.js';
import { formatNotDeleted, notDeletedReport } from './deletion-safeguard.js';
import { buildSourceInventory } from './source-inventory.js';
import { renderPackageXml, countMembers, unmappedFilesError } from './metadata-mapper.js';
import { defaultApiVersion } from './api-version-default.js';
import { containmentRoots, ensureDirContained, isContainmentRefusal, readFileContained, writeFileContained } from './safe-path.js';

/**
 * The release manifest engine behind `sfdt release`: version, guards, baseline,
 * `rl-<version>` package.xml / destructiveChanges.xml / README, and the move of
 * the changelog's Unreleased entries under the new version.
 *
 * Types and members are resolved through the Salesforce metadata registry (the
 * engine of `sfdt manifest`).
 * test/lib/release-manifest-output.test.js pins the files it writes.
 *
 * Every question for the person at the terminal is a function in `prompts`.
 * A missing function means "nobody to ask": the engine then takes the safe
 * path documented on each one, and never waits on stdin.
 */

const RELEASE_LABEL = /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/;
const SEMVER = /^(\d+)\.(\d+)\.(\d+)$/;
const WORK_BRANCH = /^(feature|bugfix|hotfix)\//;
const UNRELEASED_HEADER = /^## \[Unreleased\]$/;
const VERSION_HEADER = /^## \[[0-9]/;

const quietLog = { step() {}, success() {}, warning() {}, info() {} };

/** `date +%Y-%m-%d`: the local calendar day, not the UTC one. */
export function formatReleaseDate(date = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export function isValidReleaseLabel(label) {
  return typeof label === 'string' && RELEASE_LABEL.test(label);
}

/**
 * The version after the newest release: the newest `rl-X.Y.Z-package.xml` in
 * the manifest directory, else the newest `v*` tag, with the patch number
 * raised by one.
 *
 * @returns {Promise<string>} '' when there is no earlier release to count from
 */
export async function detectNextVersion({ cwd, manifestDir = 'manifest/release' }) {
  let latest = null;
  const dir = path.resolve(cwd, manifestDir);
  if (await fs.pathExists(dir)) {
    const versions = (await fs.readdir(dir))
      .map((name) => name.match(/^rl-(\d+)\.(\d+)\.(\d+)-package\.xml$/))
      .filter(Boolean)
      .map((m) => [Number(m[1]), Number(m[2]), Number(m[3])])
      .sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]);
    if (versions.length) latest = versions[versions.length - 1];
  }
  if (!latest) {
    const tag = await getLatestReleaseTag(cwd);
    const m = tag.replace(/^v/, '').match(SEMVER);
    if (m) latest = [Number(m[1]), Number(m[2]), Number(m[3])];
  }
  return latest ? `${latest[0]}.${latest[1]}.${latest[2] + 1}` : '';
}

/**
 * Where a release for one package target reads its source and writes its files.
 *
 * - `flat` (default): everything in the manifest directory; a named package
 *   adds `-<package>` to the manifest file names.
 * - `subpath`: a directory per target (`all` included) under the manifest directory.
 *
 * @returns {{ manifestDir: string, outputDir: string, suffix: string, sourcePaths: string[] }}
 *   Paths relative to the project root, with forward slashes.
 */
export function resolveReleaseLayout(config, packageTarget = 'all') {
  const manifestDir = config.manifestDir || 'manifest/release';
  const layout = config.manifestLayout || 'flat';
  const named = packageTarget && packageTarget !== 'all';

  const outputDir = layout === 'subpath' ? `${manifestDir}/${packageTarget || 'all'}` : manifestDir;
  const suffix = layout !== 'subpath' && named ? `-${packageTarget}` : '';

  const packages = config.packageDirectories ?? [];
  let sourcePaths;
  if (named && packages.length) {
    const matched = packages.find(
      (p) => p.name === packageTarget || p.path === packageTarget || p.path.endsWith(`/${packageTarget}`),
    );
    if (!matched) throw new Error(`Package '${packageTarget}' not found in the project's package directories`);
    sourcePaths = [matched.path];
  } else if (packages.length) {
    sourcePaths = packages.map((p) => p.path);
  } else {
    sourcePaths = [config.defaultSourcePath || 'force-app/main/default'];
  }
  return { manifestDir, outputDir, suffix, sourcePaths };
}

/**
 * Refuse a version that is already taken: by a tag, by a manifest waiting to
 * be deployed, or by a deployed one.
 */
export async function assertVersionAvailable({ version, cwd, manifestDir, outputDir = manifestDir, suffix = '' }) {
  const tag = `v${version}`;
  if (await tagExists(tag, cwd)) throw new Error(`Tag ${tag} already exists!`);

  const pending = new Set([
    `${manifestDir}/rl-${version}-package.xml`,
    `${outputDir}/rl-${version}${suffix}-package.xml`,
  ]);
  for (const manifest of pending) {
    if (await fs.pathExists(path.resolve(cwd, manifest))) {
      throw new Error(`Manifest ${manifest} already exists (pending deployment)!`);
    }
  }
  const deployed = `${manifestDir}/deployed/rl-${version}-package.xml`;
  if (await fs.pathExists(path.resolve(cwd, deployed))) {
    throw new Error(`Version ${version} already deployed! Deployed manifest found at: ${deployed}`);
  }
}

/**
 * What the release is compared against.
 *
 * - A release tag exists and the branch is not a work branch: the newest tag.
 * - On a `feature/`, `bugfix/` or `hotfix/` branch with a tag: `chooseBaseline`
 *   picks between the branch's divergence from main, the tag and a commit.
 *   Nobody to ask: the tag.
 * - No tag yet: `chooseBaseline` picks between divergence, main, a commit and
 *   the whole source. Nobody to ask: the whole source (a first release).
 *
 * @returns {Promise<{ baseline: string, kind: 'tag'|'divergence'|'main'|'commit'|'all', branch: string, latestTag: string, baseRef?: string }>}
 *   `baseline` is '' for the whole source
 */
export async function resolveBaseline({ cwd, chooseBaseline }) {
  const latestTag = await getLatestReleaseTag(cwd);
  const branch = await getCurrentBranch(cwd);

  let choice;
  if (WORK_BRANCH.test(branch) && latestTag) {
    choice = chooseBaseline
      ? await chooseBaseline({ branch, latestTag, options: ['divergence', 'tag', 'commit'] })
      : { kind: 'tag' };
  } else if (!latestTag) {
    choice = chooseBaseline
      ? await chooseBaseline({ branch, latestTag: '', options: ['divergence', 'main', 'commit', 'all'] })
      : { kind: 'all' };
  } else {
    choice = { kind: 'tag' };
  }

  const kind = choice?.kind;
  if (kind === 'tag') return { baseline: latestTag, kind, branch, latestTag };
  if (kind === 'all') return { baseline: '', kind, branch, latestTag };
  if (kind === 'main') return { baseline: 'main', baseRef: await branchRef('main', cwd), kind, branch, latestTag };
  if (kind === 'divergence') {
    const point = await getBranchDivergencePoint('main', cwd);
    if (!point) throw new Error(`Could not find where ${branch} diverged from main`);
    return { baseline: point, kind, branch, latestTag };
  }
  if (kind === 'commit') {
    const commit = String(choice.commit ?? '').trim();
    // GUARD(test: test/lib/release-manifest.test.js::a commit chosen as the baseline must be a ref, never a git option): the value goes to git diff and must not be an option
    if (!isSafeGitRef(commit)) throw new Error(`Invalid commit: ${commit || '(empty)'}`);
    return { baseline: commit, kind, branch, latestTag };
  }
  throw new Error(`Unknown baseline choice: ${kind}`);
}

const toRecord = (inventory) =>
  Object.fromEntries(
    [...inventory]
      .filter(([, members]) => members.size)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([type, members]) => [type, [...members].sort()]),
  );

/**
 * The components of a release: the metadata delta since the baseline, or the
 * whole source when there is none.
 *
 * @returns {Promise<{ additive: Record<string,string[]>, destructive: Record<string,string[]>, unknown: string[], unlistable: Array<{file: string, type: string}>, ignored: string[], notDeleted: Array<{type: string, member: string, code: string, reason: string, path: string|null}>, changedFiles: number }>}
 */
export async function collectReleaseChanges({ baseline, sourcePaths, cwd }) {
  if (baseline) {
    const delta = await computeMetadataDelta({
      baseRef: baseline,
      head: 'HEAD',
      paths: sourcePaths.map((p) => `${p.replace(/\/+$/, '')}/`),
      cwd,
    });
    return {
      additive: delta.additive,
      destructive: delta.destructive,
      unknown: delta.unknown,
      unlistable: delta.unlistable ?? [],
      ignored: delta.ignored,
      notDeleted: delta.notDeleted ?? [],
      changedFiles: delta.changedFiles,
    };
  }

  const merged = new Map();
  const unknown = [];
  const unlistable = [];
  for (const sourcePath of sourcePaths) {
    const scanDir = sourcePath.endsWith('/main/default') ? sourcePath : `${sourcePath}/main/default`;
    const { inventory, unmapped, unlistable: hidden } = await buildSourceInventory(path.resolve(cwd, scanDir), { projectRoot: cwd });
    for (const [type, members] of inventory) {
      if (!merged.has(type)) merged.set(type, new Set());
      for (const member of members) merged.get(type).add(member);
    }
    unknown.push(...unmapped);
    unlistable.push(...hidden);
  }
  const additive = toRecord(merged);
  return { additive, destructive: {}, unknown, unlistable, ignored: [], notDeleted: [], changedFiles: countMembers(additive) };
}

const componentLines = (bucket) =>
  Object.keys(bucket)
    .sort()
    .map((type) => `- **${type}**: ${[...bucket[type]].sort().join(',')}\n`)
    .join('');

/**
 * The `rl-<version>-README.md` text. The deploy commands name the manifest
 * files this release wrote.
 */
export function renderReleaseReadme({
  version,
  date,
  baseline,
  apiVersion,
  additive,
  destructive,
  notDeleted = [],
  packageXmlPath,
  destructiveChangesPath,
}) {
  const additiveCount = countMembers(additive);
  const destructiveCount = countMembers(destructive);

  let out = `# Release ${version} Deployment Package

**Generated:** ${date}
**Baseline:** ${baseline}
**Target API Version:** ${apiVersion}

## Components (${additiveCount + destructiveCount} total)

`;
  if (additiveCount > 0) {
    out += `### New/Modified Components (${additiveCount})\n\n${componentLines(additive)}\n`;
  }
  if (destructiveCount > 0) {
    out += `### Deleted Components (${destructiveCount})\n\n${componentLines(destructive)}\n`;
  }
  if (notDeleted.length > 0) {
    out += `### Removed Components Not Deleted (${notDeleted.length})\n\n${notDeleted.map((d) => `- ${formatNotDeleted(d)}\n`).join('')}\n`;
  }
  out += `## Deployment Instructions

### Validate Deployment

\`\`\`bash
sf project deploy validate \\
  --manifest ${packageXmlPath} \\
  --target-org TARGET_ORG \\
  --test-level RunLocalTests
\`\`\`

### Quick Deploy (after validation)

\`\`\`bash
sf project deploy quick \\
  --job-id VALIDATION_JOB_ID \\
  --target-org TARGET_ORG
\`\`\`

### Full Deployment

\`\`\`bash
sf project deploy start \\
  --manifest ${packageXmlPath} \\
  --target-org TARGET_ORG \\
  --test-level RunLocalTests
\`\`\`

### With Destructive Changes

\`\`\`bash
sf project deploy start \\
  --manifest ${packageXmlPath} \\
  --post-destructive-changes ${destructiveChangesPath} \\
  --target-org TARGET_ORG \\
  --test-level RunLocalTests
\`\`\`

## Prerequisites

Before deploying, ensure the target org meets all prerequisites documented in the project README.

## Post-Deployment Steps

1. Verify all components deployed successfully
2. Run smoke tests on critical functionality
3. Monitor error logs for any issues
4. Update documentation if needed

`;
  return out;
}

const changelogLines = (text) => {
  const lines = text.split('\n');
  if (lines[lines.length - 1] === '') lines.pop();
  return lines;
};

/** The lines under `## [Unreleased]`, up to the next `## [<digit>` header. */
export function extractUnreleased(text) {
  const out = [];
  let inside = false;
  for (const line of changelogLines(text)) {
    if (UNRELEASED_HEADER.test(line)) {
      inside = true;
      continue;
    }
    if (inside && VERSION_HEADER.test(line)) break;
    if (inside) out.push(line);
  }
  return out.join('\n');
}

export function hasUnreleasedContent(text) {
  return /\S/.test(extractUnreleased(text));
}

/** Whether the changelog already has a `## [<version>]` header (case and `-`/space insensitive). */
export function hasVersionEntry(text, version) {
  const pattern = version
    .replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    .replace(/-/g, '[- ]');
  return new RegExp(`^## \\[${pattern}\\]`, 'im').test(text);
}

/**
 * Move the Unreleased entries under a new `## [<version>] - <date>` header,
 * leaving an empty Unreleased section above it.
 *
 * @returns {string|null} The new changelog text, or null when Unreleased has no entries
 */
export function moveUnreleasedToVersion(text, version, date) {
  if (!hasUnreleasedContent(text)) return null;
  const out = [];
  for (const line of changelogLines(text)) {
    if (UNRELEASED_HEADER.test(line)) {
      out.push('## [Unreleased]', '', `## [${version}] - ${date}`);
    } else {
      out.push(line);
    }
  }
  return `${out.join('\n')}\n`;
}

async function runChangelogStep({ cwd, changelogFile, version, date, baseline, prompts, log }) {
  const abs = path.resolve(cwd, changelogFile);
  if (!(await fs.pathExists(abs))) return { status: 'missing' };

  const roots = containmentRoots(cwd, path.dirname(abs));
  const read = () => readFileContained(roots, abs, { label: 'changelog' });
  let text;
  try {
    text = await read();
  } catch (err) {
    if (!isContainmentRefusal(err)) throw err;
    log.warning(`${changelogFile} not updated: ${err.message}`);
    return { status: 'skipped' };
  }
  if (hasVersionEntry(text, version)) {
    log.success(`${changelogFile} already contains [${version}]`);
    return { status: 'present' };
  }

  let aiOffered = false;
  const offerAiUpdate = async () => {
    aiOffered = true;
    if (!prompts.confirmAiChangelogUpdate || !prompts.updateChangelogWithAi) return false;
    if (!(await prompts.confirmAiChangelogUpdate({ changelogFile }))) return false;
    await prompts.updateChangelogWithAi({
      changelogFile,
      prompt: `Document and update ${changelogFile} for release ${version}. Review git log for changes since ${baseline || 'initial commit'}.`,
    });
    const before = text;
    text = await read();
    if (text === before) log.warning(`${changelogFile} was not changed. To add entries, edit it yourself.`);
    return true;
  };

  if (!hasUnreleasedContent(text)) {
    log.warning('[Unreleased] section is empty');
    const updated = await offerAiUpdate();
    if (hasVersionEntry(text, version)) return { status: 'present' };
    if (!hasUnreleasedContent(text)) {
      log.warning(updated ? 'Changelog still empty' : 'Changelog not updated - remember to do this manually');
      return { status: 'empty' };
    }
    log.success('Changelog updated with content');
  }

  const move = prompts.confirmChangelogMove
    ? await prompts.confirmChangelogMove({ changelogFile, version, date })
    : false;
  if (move) {
    const next = moveUnreleasedToVersion(text, version, date);
    if (next) {
      await writeFileContained(roots, abs, next, { label: 'changelog' });
      log.success(`${changelogFile} updated: [Unreleased] -> [${version}]`);
      return { status: 'moved' };
    }
  }

  log.warning(
    prompts.confirmChangelogMove
      ? 'CHANGELOG not auto-updated'
      : `${changelogFile} not updated: [Unreleased] was not moved to [${version}] (not running interactively)`,
  );
  if (!aiOffered && (await offerAiUpdate()) && hasVersionEntry(text, version)) {
    log.success('CHANGELOG updated');
    return { status: 'present' };
  }
  return { status: 'skipped' };
}

/**
 * Generate the release manifests for one package target.
 *
 * @param {object} config - Loaded sfdt config (`_projectRoot`, `manifestDir`, `manifestLayout`, `packageDirectories`, …)
 * @param {object} [options]
 * @param {string} [options.version] - Release label. Without it `prompts.askVersion` is asked.
 * @param {string} [options.packageTarget] - A package name, or 'all'
 * @param {string} [options.changelogFile] - Relative to the project root
 * @param {Date} [options.now]
 * @param {{ step: Function, success: Function, warning: Function, info: Function }} [options.log]
 * @param {object} [options.prompts] - The questions the engine may ask. Each is optional:
 * @param {(ctx: { suggested: string }) => Promise<string>} [options.prompts.askVersion]
 *   Nobody to ask: the release fails, naming the version it would have suggested.
 * @param {() => Promise<boolean>} [options.prompts.confirmDirtyTree]
 *   Nobody to ask: a tree with uncommitted changes fails the release.
 * @param {(ctx: { branch: string, latestTag: string, options: string[] }) => Promise<{ kind: string, commit?: string }>} [options.prompts.chooseBaseline]
 *   See resolveBaseline.
 * @param {(ctx: { baseline: string }) => Promise<boolean>} [options.prompts.confirmNoChanges]
 *   Nobody to ask: a release with no changes fails.
 * @param {(ctx: { changelogFile: string, version: string, date: string }) => Promise<boolean>} [options.prompts.confirmChangelogMove]
 *   Nobody to ask: the changelog is not touched.
 * @param {(ctx: { changelogFile: string }) => Promise<boolean>} [options.prompts.confirmAiChangelogUpdate]
 * @param {(ctx: { changelogFile: string, prompt: string }) => Promise<void>} [options.prompts.updateChangelogWithAi]
 * @returns {Promise<{
 *   status: 'generated' | 'cancelled',
 *   version: string,
 *   baseline?: string,
 *   baselineKind?: string,
 *   files?: { packageXml: string|null, destructiveChanges: string|null, readme: string },
 *   additive?: Record<string,string[]>,
 *   destructive?: Record<string,string[]>,
 *   ignored?: string[],
 *   notDeleted?: Array<{type: string, member: string, code: string, reason: string, path: string|null}>,
 *   changelog?: { status: 'missing'|'present'|'empty'|'moved'|'skipped' },
 * }>} File paths are relative to the project root
 */
export async function generateReleaseManifest(config, options = {}) {
  const {
    packageTarget = 'all',
    changelogFile = 'CHANGELOG.md',
    now = new Date(),
    log = quietLog,
    prompts = {},
  } = options;
  const cwd = config._projectRoot;
  const layout = resolveReleaseLayout(config, packageTarget);
  const { manifestDir, outputDir, suffix, sourcePaths } = layout;

  let version = options.version;
  if (!version) {
    const suggested = await detectNextVersion({ cwd, manifestDir });
    if (!prompts.askVersion) {
      throw new Error(
        `A release version is required when not running interactively${suggested ? ` (the next version would be ${suggested})` : ''}. Pass it as the argument or with --name.`,
      );
    }
    version = (await prompts.askVersion({ suggested })) || suggested;
  }
  if (!version) throw new Error('Release version cannot be empty');
  if (!isValidReleaseLabel(version)) {
    throw new Error(
      'Invalid release label. Must start with alphanumeric and contain only letters, digits, dots, dashes, underscores.',
    );
  }
  log.success(`Release version: ${version}`);

  if (!(await isGitRepo(cwd))) throw new Error('Not a git repository');
  await assertVersionAvailable({ version, cwd, manifestDir, outputDir, suffix });
  log.success(`Version ${version} is available`);

  log.step('Checking git prerequisites...');
  if (await isGitClean(cwd)) {
    log.success('Working directory is clean');
  } else {
    log.warning('Working directory has uncommitted changes');
    const proceed = prompts.confirmDirtyTree ? await prompts.confirmDirtyTree() : false;
    if (!proceed) {
      throw new Error('Working directory has uncommitted changes. Commit or stash them before generating a release.');
    }
  }

  log.step('Finding previous release tag...');
  const { baseline, baseRef = baseline, kind: baselineKind, branch } = await resolveBaseline({ cwd, chooseBaseline: prompts.chooseBaseline });
  if (baselineKind === 'all') log.info(`No baseline: including all of ${sourcePaths.join(', ')}`);
  else log.success(`Comparing ${baseline.length === 40 ? baseline.slice(0, 7) : baseline} -> v${version}${branch ? ` (branch ${branch})` : ''}`);

  log.step('Detecting changed files...');
  const changes = await collectReleaseChanges({ baseline: baseRef, sourcePaths, cwd });

  // GUARD(test: test/lib/release-manifest.test.js::U053: a changed file with no metadata type fails the release before anything is): a file without a type would be missing from the release
  const unmapped = unmappedFilesError(changes.unknown, changes.unlistable);
  if (unmapped) throw unmapped;

  const additiveCount = countMembers(changes.additive);
  const destructiveCount = countMembers(changes.destructive);
  // GUARD(test: test/lib/release-manifest.test.js::a held back deletion is reported even when nothing else changed): a held back deletion must not go unnoticed
  const notDeleted = changes.notDeleted ?? [];
  if (additiveCount === 0 && destructiveCount === 0) {
    notDeletedReport(notDeleted).forEach((line) => log.warning(line));
    log.warning(`No changes detected since ${baseline || 'the start of the project'}`);
    const proceed = prompts.confirmNoChanges ? await prompts.confirmNoChanges({ baseline }) : null;
    if (proceed === null) throw new Error(`No changes detected since ${baseline || 'the start of the project'}`);
    if (!proceed) return { status: 'cancelled', version, baseline, baselineKind };
  } else {
    log.success(`Components: ${additiveCount} new or modified, ${destructiveCount} deleted (${changes.changedFiles} changed file(s))`);
    notDeletedReport(notDeleted).forEach((line) => log.warning(line));
  }
  if (changes.ignored.length) {
    log.info(`${changes.ignored.length} changed file(s) excluded by .forceignore`);
  }

  log.step('Generating manifest files...');
  const apiVersion = config.sourceApiVersion || defaultApiVersion();
  const date = formatReleaseDate(now);
  const packageXmlPath = `${outputDir}/rl-${version}${suffix}-package.xml`;
  const destructiveChangesPath = `${outputDir}/rl-${version}${suffix}-destructiveChanges.xml`;
  const readmePath = `${outputDir}/rl-${version}-README.md`;

  const manifestRoots = containmentRoots(cwd, path.resolve(cwd, outputDir));
  const write = (file, text) => writeFileContained(manifestRoots, path.resolve(cwd, file), text, { label: 'manifest' });
  await ensureDirContained(manifestRoots, path.resolve(cwd, outputDir), { label: 'manifest' });
  const files = { packageXml: null, destructiveChanges: null, readme: readmePath };
  if (additiveCount > 0) {
    await write(packageXmlPath, renderPackageXml(changes.additive, apiVersion));
    files.packageXml = packageXmlPath;
    log.success(`Generated: ${packageXmlPath}`);
  } else {
    log.warning('No additive components - skipping package.xml');
  }
  if (destructiveCount > 0) {
    await write(destructiveChangesPath, renderPackageXml(changes.destructive, apiVersion));
    files.destructiveChanges = destructiveChangesPath;
    log.success(`Generated: ${destructiveChangesPath}`);
  } else {
    log.success('No destructive components');
  }
  await write(
    readmePath,
    renderReleaseReadme({
      version,
      date,
      baseline,
      apiVersion,
      additive: changes.additive,
      destructive: changes.destructive,
      notDeleted,
      packageXmlPath,
      destructiveChangesPath,
    }),
  );
  log.success(`Generated: ${readmePath}`);

  const changelog = await runChangelogStep({ cwd, changelogFile, version, date, baseline, prompts, log });

  return {
    status: 'generated',
    version,
    baseline,
    baselineKind,
    files,
    additive: changes.additive,
    destructive: changes.destructive,
    ignored: changes.ignored,
    notDeleted,
    changelog,
  };
}
