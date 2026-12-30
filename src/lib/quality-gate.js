import path from 'path';
import os from 'os';
import fs from 'fs-extra';
import { execa } from './exec.js';
import { changedFilesThroughLinks, changedLinks } from './changed-links.js';
import { branchRef, foldPath, isSafeGitRef, listFilesAtRef, listLinksAtRef, otherNameOfFolder, resolveBaseRef, showFileAtRef } from './git-utils.js';
import { readLatestApexRun, removeSummarySnapshot, saveSummarySnapshot } from './pr-summary.js';
import { normalizePackageDirs } from './source-dirs.js';
import { analyzerConfigFiles, analyzerConfigText, analyzerPath, refusedAnalyzerConfig, refusedAnalyzerPaths } from './code-analyzer-config.js';
import { assertOwnFile } from './safe-path.js';
import { showControlChars } from './control-chars.js';

/**
 * Delta quality gate (`sfdt quality --gate`).
 *
 * 1. Takes the files changed against a base ref inside the package directories.
 * 2. Runs Salesforce Code Analyzer v5 on them (`sf code-analyzer run --workspace .
 *    --target <file>...`, JSON results via --output-file).
 * 3. Compares the violations with a committed baseline and fails only on
 *    violations that are new and at or above a severity threshold. Code
 *    Analyzer has --severity-threshold but no new-versus-baseline mode.
 * 4. Joins the result with the Flow findings of the changed flows and the
 *    latest Apex test coverage in one record, saved raw as
 *    logs/quality-gate-latest.json for `sfdt pr comment --type quality`.
 *
 * A violation is matched on engine, rule, file and message, not on its line,
 * so a violation the change only moved is not new; a renamed file's baseline
 * entries move to its new path first. The baseline counts occurrences: a
 * second copy of a known violation is new.
 */

export const DEFAULT_BASELINE = '.sfdt/quality-baseline.json';
export const DEFAULT_SEVERITY_THRESHOLD = 3;

const toPosix = (p) => p.split(path.sep).join('/');

export { normalizePackageDirs };

const packageDirs = normalizePackageDirs;

/**
 * Parse `git diff --name-status -z` output: NUL-separated, so a path may hold
 * any character (no quoting). A rename or copy entry carries two paths.
 */
export function parseNameStatusZ(stdout) {
  const parts = String(stdout).split('\0');
  const out = [];
  for (let i = 0; i < parts.length; ) {
    const status = parts[i++];
    if (!status) continue;
    const kind = status[0];
    if (kind === 'R' || kind === 'C') {
      const from = parts[i++];
      const to = parts[i++];
      if (from !== undefined && to !== undefined) out.push({ status: kind, from, path: to });
    } else {
      const p = parts[i++];
      if (p !== undefined) out.push({ status: kind, path: p });
    }
  }
  return out;
}

const within = (dirs) => (f) => dirs.some((d) => d === '.' || foldPath(`${f}/`).startsWith(foldPath(`${d}/`)));

const parsed = (text) => {
  try {
    return JSON.parse(text.trim());
  } catch {
    return null;
  }
};

/**
 * The text of the project file at a ref, through links; null when it is not
 * there. Empty for a path that can lead elsewhere on disk than its text says.
 */
async function projectFileAt(ref, root) {
  let file = 'sfdx-project.json';
  for (let hop = 0; hop < 5; hop++) {
    const text = await showFileAtRef(ref, file, root);
    if (text === null) return hop ? '' : null;
    const links = await listLinksAtRef(ref, [file], root);
    if (!links) return '';
    if (!links.length) return text;
    if (path.posix.isAbsolute(text) || path.posix.normalize(text) !== text) return '';
    file = path.posix.join(path.posix.dirname(file), text);
  }
  return '';
}

/** The package directories the base had; none when its project file cannot be read. */
async function packageDirsAt(ref, project, root) {
  const { packageDirectories } = parsed(project) ?? {};
  const { defaultSourcePath } = parsed(await showFileAtRef(ref, '.sfdt/config.json', root)) ?? {};
  try {
    return parsed(project) ? normalizePackageDirs({ _projectRoot: root, packageDirectories, defaultSourcePath }) : [];
  } catch {
    return [];
  }
}

/**
 * Every file that is in a package directory now and was in none at the base.
 * An earlier change may have added it where no gate looked. Includes a link or
 * submodule above a new directory: git lists no files below one.
 */
async function newlyPackagedFiles(root, dirs, from) {
  const project = await projectFileAt(from, root);
  if (project === null && (await showFileAtRef('HEAD', 'sfdx-project.json', root)) === null) return [];
  const wasInPackage = within(await packageDirsAt(from, project, root));
  const added = dirs.filter((d) => !wasInPackage(d));
  if (!added.length) return [];
  const all = await listFilesAtRef('HEAD', [], root);
  if (!all) throw new Error('git ls-tree could not list the files of HEAD');
  const linkAbove = (f) => added.some(within([f]));
  return all.filter((f) => (within(dirs)(f) && !wasInPackage(f)) || linkAbove(f));
}

/**
 * What `sf` applies to the source at deploy time, after the scan, and that is new since the base:
 * - `replacements`: the entries in sfdx-project.json, or in .sf/config.json, whose keys `sf` prefers
 *   for them, that are new or put a changed file in place. An entry can also remove text such as
 *   comment marks.
 * - `registry`: whether `registryCustomizations` is new or changed. It can make `sf` deploy a file
 *   with any suffix as Apex. `sf` reads it from sfdx-project.json only.
 */
async function deployChanges(root, from) {
  const read = async (file) => {
    const text = await fs.readFile(path.join(root, file), 'utf8').catch((err) => (['ENOENT', 'ENOTDIR'].includes(err.code) ? '' : null));
    if (text === null || (text.trim() && parsed(text) === null)) throw new Error(`${file} could not be read, so its replacements are not known`);
    return text;
  };
  const oldProject = parsed((await projectFileAt(from, root)) ?? '');
  const project = parsed(await read('sfdx-project.json'));
  const listOf = (...configs) => [Object.assign({}, ...configs).replacements ?? []].flat();
  const before = listOf(oldProject, parsed((await showFileAtRef(from, '.sf/config.json', root)) ?? '')).map((r) => JSON.stringify(r));
  // GUARD(test: test/lib/quality-gate-default-base.test.js::finds replacements in .sf/config.json): sf lets this file replace keys of sfdx-project.json
  const now = listOf(project, parsed(await read('.sf/config.json')));
  const custom = project?.registryCustomizations;
  const registry = !!custom && JSON.stringify(custom) !== JSON.stringify(oldProject?.registryCustomizations);
  const files = now.map((r) => r?.replaceWithFile).filter((file) => typeof file === 'string' && file);
  const changedFiles = await changedFilesThroughLinks(root, from, [...new Set(files)]);
  let next = 0;
  const replacements = now
    .filter((r) => {
      const at = before.indexOf(JSON.stringify(r), next);
      if (at >= 0) next = at + 1;
      return at < 0 || changedFiles.includes(r?.replaceWithFile);
    })
    .map((r) => showControlChars(`${r?.filename ?? r?.glob ?? 'no file'} (${r?.replaceWithFile ?? r?.replaceWithEnv ?? 'no replacement'})`));
  return { replacements, registry };
}

async function changedAnalyzerConfig(root, from) {
  const files = analyzerConfigFiles(root);
  const exists = (file) => fs.existsSync(path.resolve(root, file));
  const atBase = await listFilesAtRef(from, [], root);
  if (!atBase) throw new Error('git ls-tree could not list the files of the base');
  const nameOf = (file) => foldPath(toPosix(path.relative(root, path.resolve(root, file))));
  const namesAtBase = new Set(atBase.map(foldPath));
  const changed = await changedFilesThroughLinks(root, from, files.filter(exists));
  return files.filter((file) => (exists(file) ? changed.includes(file) : namesAtBase.has(nameOf(file))));
}

/**
 * The base when none is given. The project's own config can not choose it,
 * because the branch being checked can change that file.
 */
async function defaultBase(root) {
  const head = 'refs/remotes/origin/HEAD';
  // GUARD(test: test/lib/quality-gate-default-base.test.js::a branch cannot choose its own base): the config in the working tree belongs to the branch being checked
  const commit = await branchRef(head, root).catch(() => null);
  if (!commit) throw new Error('the default branch of origin is not known here: give --base, or run `git remote set-head origin --auto`');
  const { defaultBranch } = parsed((await showFileAtRef(commit, '.sfdt/config.json', root)) ?? '') ?? {};
  return defaultBranch ? `refs/remotes/origin/${defaultBranch}` : head;
}

/**
 * What changed between the base and HEAD inside the package directories:
 * `files` (added, copied, modified, renamed, changed in type; the new path of a
 * rename), `renames` (`{ from, to }`), so the baseline entries of a renamed file
 * can follow it, `links` (see changedLinks), which are not in `files`, and
 * `replacements` and `registry` (see deployChanges), and `analyzerConfig` (see changedAnalyzerConfig). All files of a package directory that is new since the base count as changed.
 */
export async function changedSourceChanges(config, base) {
  if (!isSafeGitRef(base)) throw new Error(`--base must be a git ref (branch, tag or commit), got "${base}"`);
  const root = config._projectRoot;
  const dirs = packageDirs(config);
  const from = await resolveBaseRef(base, 'HEAD', root);
  // GUARD(test: test/lib/quality-gate-default-base.test.js::stops when git has the project folder under another name too): git lists the files under one spelling only, and a Mac opens both as one folder
  const otherName = await otherNameOfFolder(root);
  if (otherName) throw new Error(`git has the project folder under another name too, ${showControlChars(otherName)}, so its changes cannot be listed: use one name in git and on disk`);
  // GUARD(test: test/lib/quality-gate-package-dirs.test.js::G17: a project in a subdirectory of the git repository: paths are read relative): the project can be a subfolder of the repository
  const res = await execa('git', ['diff', '--name-status', '-M', '-z', '--relative', '--ignore-submodules=none', '--diff-filter=ACMRT', from, 'HEAD', '--'], {
    cwd: root,
    reject: false,
  });
  if (res.exitCode !== 0) throw new Error(`git diff against ${base} failed: ${String(res.stderr || '').trim()}`);
  // GUARD(test: test/lib/quality-gate-package-dirs.test.js::a folder that differs from the package directory only in letter case is scanned): on a Mac or Windows both are one folder
  // GUARD(test: test/lib/quality-gate-default-base.test.js::scans a file whose folder has another name in git than on disk): git's own path filter misses names that a Mac opens as the package
  const inPackage = within(dirs);
  const files = [];
  const renames = [];
  for (const entry of parseNameStatusZ(res.stdout)) {
    if (!inPackage(entry.path) || !(await fs.pathExists(path.join(root, entry.path)))) continue;
    if (!files.includes(entry.path)) files.push(entry.path);
    if (entry.status === 'R' && inPackage(entry.from)) renames.push({ from: entry.from, to: entry.path });
  }
  const newlyPackaged = await newlyPackagedFiles(root, dirs, from);
  for (const file of newlyPackaged) if (!files.includes(file) && (await fs.pathExists(path.join(root, file)))) files.push(file);
  const links = await changedLinks(root, dirs, from, files, newlyPackaged);
  return { files: files.filter((f) => !links.includes(f)), renames, links, analyzerConfig: await changedAnalyzerConfig(root, from), ...(await deployChanges(root, from)) };
}

/** Files changed between the base and HEAD (added, copied, modified, renamed) inside the package directories. */
export async function changedSourceFiles(config, base) {
  return (await changedSourceChanges(config, base)).files;
}

/**
 * Move the baseline entries of each renamed file to its new path, so a rename
 * is not "new" and an updated baseline keeps nothing under the old path.
 */
export function applyRenames(baseline, renames) {
  if (!baseline || !renames?.length) return baseline;
  const to = new Map(renames.map((r) => [r.from, r.to]));
  return {
    ...baseline,
    violations: (baseline.violations ?? []).map((v) => (to.has(v.file) ? { ...v, file: to.get(v.file) } : v)),
  };
}

/** Every file under the package directories (a full scan, for a first baseline). */
async function allSourceFiles(config) {
  return packageDirs(config).filter((d) => fs.existsSync(path.join(config._projectRoot, d)));
}

/** Code Analyzer v5 JSON results → `{ engine, rule, severity, file, line, message }[]`, files relative to the project. */
export function normalizeViolations(results, projectRoot) {
  const runDir = results?.runDir || projectRoot;
  return (results?.violations ?? []).map((v) => {
    const loc = (v.locations ?? [])[v.primaryLocationIndex ?? 0] ?? (v.locations ?? [])[0] ?? {};
    const file = loc.file ? toPosix(path.relative(projectRoot, path.resolve(runDir, loc.file))) : '';
    return {
      engine: String(v.engine ?? ''),
      rule: String(v.rule ?? ''),
      severity: Number(v.severity),
      file,
      line: loc.startLine ?? null,
      message: String(v.message ?? '').trim(),
    };
  });
}

const fingerprint = (v) => [v.engine, v.rule, v.file, v.message.replace(/\s+/g, ' ')].join('\u0000');

/** Split the current violations into those already in the baseline and new ones. */
export function diffAgainstBaseline(current, baseline) {
  const counts = new Map();
  for (const v of baseline?.violations ?? []) {
    const k = fingerprint({ ...v, message: String(v.message ?? '') });
    counts.set(k, (counts.get(k) ?? 0) + 1);
  }
  const newViolations = [];
  let matched = 0;
  for (const v of current) {
    const k = fingerprint(v);
    const left = counts.get(k) ?? 0;
    if (left > 0) {
      counts.set(k, left - 1);
      matched++;
    } else {
      newViolations.push(v);
    }
  }
  return { newViolations, matched };
}

/** Replace the baseline entries of the scanned files; keep every other file's. */
export function mergeBaseline(baseline, current, scannedFiles, { full = false } = {}) {
  const scanned = new Set(scannedFiles);
  const kept = full ? [] : (baseline?.violations ?? []).filter((v) => !scanned.has(v.file));
  const violations = [...kept, ...current].sort(
    (a, b) => a.file.localeCompare(b.file) || a.rule.localeCompare(b.rule) || (a.line ?? 0) - (b.line ?? 0),
  );
  return { schemaVersion: 1, tool: 'sf code-analyzer run', updatedAt: new Date().toISOString(), violations };
}

/**
 * Run Code Analyzer on the targets. Never throws: a run that produces no
 * results comes back as `{ status: 'skipped', reason }`.
 */
// GUARD(test: test/lib/quality-gate-package-dirs.test.js::scans more files than fit in one command line, in parts): a longer command line does not start, and cmd.exe takes 8191 characters
const MAX_TARGET_CHARS = process.platform === 'win32' ? 6000 : 200_000;

function inBatches(targets) {
  const batches = [[]];
  let size = 0;
  for (const target of targets) {
    const length = Buffer.byteLength(target) + '--target  '.length;
    if (size + length > MAX_TARGET_CHARS && batches.at(-1).length) {
      batches.push([]);
      size = 0;
    }
    batches.at(-1).push(target);
    size += length;
  }
  return batches;
}

/** Runs Code Analyzer on the targets, in several runs when there are too many for one command line. */
export async function runCodeAnalyzer(projectRoot, targets) {
  const refused = refusedAnalyzerPaths(targets);
  if (refused) return { status: 'skipped', reason: refused };
  let results;
  for (const batch of inBatches(targets)) {
    const run = await runCodeAnalyzerOnce(projectRoot, batch);
    if (run.status !== 'ok') return run;
    results = results ? { ...results, violations: [...(results.violations ?? []), ...(run.results.violations ?? [])] } : run.results;
  }
  return { status: 'ok', results };
}

async function runCodeAnalyzerOnce(projectRoot, targets) {
  // GUARD(test: test/lib/code-analyzer-config.test.js::the quality gate does not start Code Analyzer and fails): the config of the repository can run its code
  const refused = refusedAnalyzerConfig(projectRoot);
  if (refused) return { status: 'skipped', reason: refused };
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'sfdt-gate-'));
  const out = path.join(tmpDir, 'results.json');
  const configFile = path.join(tmpDir, 'code-analyzer.json');
  try {
    const configText = analyzerConfigText(projectRoot);
    if (configText) await fs.writeFile(configFile, configText);
    const args = ['code-analyzer', 'run', '--workspace', '.', ...targets.flatMap((t) => ['--target', analyzerPath(t)]), '--output-file', out, ...(configText ? ['--config-file', configFile] : [])];
    let res;
    try {
      res = await execa('sf', args, { cwd: projectRoot, reject: false });
    } catch (err) {
      return { status: 'skipped', reason: `sf could not run (${err.code || err.message})` };
    }
    if (!(await fs.pathExists(out))) {
      const why = String(res?.stderr || '').trim().split('\n')[0] || (res?.code ?? `exit code ${res?.exitCode}`);
      return { status: 'skipped', reason: `sf code-analyzer run produced no results: ${why.slice(0, 200)}` };
    }
    return { status: 'ok', results: await fs.readJson(out) };
  } catch (err) {
    return { status: 'skipped', reason: `could not read the results (${err.message})` };
  } finally {
    await fs.remove(tmpDir).catch(() => {});
  }
}

function resolveInside(root, file) {
  const abs = path.resolve(root, file);
  const rel = path.relative(root, abs);
  if (rel.startsWith('..') || path.isAbsolute(rel)) throw new Error(`--baseline must be inside the project: ${file}`);
  return { abs, rel: toPosix(rel) };
}

/**
 * Run the gate. Returns `{ record, exitCode }`: exit code 1 when a new violation
 * at or above the threshold exists, a link, submodule, replacement or the Code Analyzer config changed,
 * or the scan could not run, else 0.
 *
 * @param {object} config Loaded sfdt config.
 * @param {object} [options]
 * @param {string} [options.base] Base git ref (default: see defaultBase). Omit with updateBaseline for a full scan.
 * @param {string} [options.baseline] Baseline file (default .sfdt/quality-baseline.json).
 * @param {number} [options.severityThreshold] 1 (Critical) to 5 (Info); default 3.
 * @param {boolean} [options.allowReplacements] Pass although `replacements` changed; the record still lists them.
 * @param {boolean} [options.allowRegistryCustomizations] Pass although `registryCustomizations` changed; the record still says so.
 * @param {boolean} [options.allowAnalyzerConfig] Pass although the Code Analyzer config changed; the record still lists it.
 * @param {boolean} [options.updateBaseline] Write the current violations to the baseline and pass.
 */
export async function runQualityGate(config, options = {}) {
  const root = config._projectRoot;
  const threshold = Number(options.severityThreshold ?? DEFAULT_SEVERITY_THRESHOLD);
  if (!Number.isInteger(threshold) || threshold < 1 || threshold > 5) {
    throw new Error('--severity-threshold must be 1 (Critical) to 5 (Info)');
  }
  const baselineFile = resolveInside(root, options.baseline || DEFAULT_BASELINE);
  // GUARD(test: test/lib/quality-gate-default-base.test.js::a result committed by the branch is not taken for the result of the gate): the branch can commit a passed result, and the gate can stop before it saves its own
  await removeSummarySnapshot(config, 'quality');
  const fullScan = !!options.updateBaseline && !options.base;
  const base = options.base || (fullScan ? null : await defaultBase(root));

  const { files: changedFiles, renames, links, replacements, registry, analyzerConfig } = fullScan
    ? { files: await allSourceFiles(config), renames: [], links: [], replacements: [], registry: false, analyzerConfig: [] }
    : await changedSourceChanges(config, base);

  const baselineChanged = !fullScan && (await changedFilesThroughLinks(root, await resolveBaseRef(base, 'HEAD', root), [baselineFile.rel])).length > 0;
  let baseline = null;
  try {
    baseline = await fs.readJson(baselineFile.abs);
  } catch {
    baseline = null;
  }
  // GUARD(test: test/lib/quality-gate-rename.test.js::G17: a pure rename is not new: the baseline entries follow the file): a rename must not turn known violations into new ones
  baseline = applyRenames(baseline, renames);

  let codeAnalyzer;
  let current = [];
  if (changedFiles.length === 0) {
    codeAnalyzer = { status: 'ok', total: 0, baselineMatched: 0, newViolations: [], blocking: 0 };
  } else {
    const run = await runCodeAnalyzer(root, changedFiles);
    if (run.status !== 'ok') {
      codeAnalyzer = { status: 'skipped', reason: run.reason, total: 0, baselineMatched: 0, newViolations: [], blocking: 0 };
    } else {
      current = normalizeViolations(run.results, root);
      const { newViolations, matched } = diffAgainstBaseline(current, baseline);
      codeAnalyzer = {
        status: 'ok',
        total: current.length,
        baselineMatched: matched,
        newViolations,
        blocking: newViolations.filter((v) => v.severity <= threshold).length,
      };
    }
  }

  let baselineInfo = { file: baselineFile.rel, present: !!baseline, ...(baselineChanged && { changed: true }) };
  if (options.updateBaseline && codeAnalyzer.status === 'ok') {
    assertOwnFile(baselineFile.abs);
    await fs.outputJson(baselineFile.abs, mergeBaseline(baseline, current, changedFiles, { full: fullScan }), { spaces: 2 });
    baselineInfo = { ...baselineInfo, updated: true };
  }

  const changedFlows = changedFiles.filter((f) => f.endsWith('.flow-meta.xml'));
  const flow = codeAnalyzer.status === 'ok'
    ? { status: 'ok', flows: changedFlows.length, findings: current.filter((v) => v.engine === 'flow').length }
    : { status: 'skipped', reason: 'Code Analyzer did not run', flows: changedFlows.length };
  const apexRun = await readLatestApexRun(config);
  const coverage = apexRun
    ? { status: 'ok', testRunCoverage: apexRun.testRunCoverage, orgWideCoverage: apexRun.orgWideCoverage, testedAt: apexRun.date }
    : { status: 'none' };

  const passed = options.updateBaseline
    ? codeAnalyzer.status === 'ok'
    : codeAnalyzer.status === 'ok' && codeAnalyzer.blocking === 0 && links.length === 0 && (replacements.length === 0 || !!options.allowReplacements) &&
      (!registry || !!options.allowRegistryCustomizations) && (analyzerConfig.length === 0 || !!options.allowAnalyzerConfig);
  const record = {
    passed,
    threshold,
    base,
    changedFiles: fullScan ? [] : changedFiles,
    unscannedLinks: links,
    changedReplacements: replacements,
    replacementsAllowed: !!options.allowReplacements,
    changedRegistryCustomizations: registry,
    registryCustomizationsAllowed: !!options.allowRegistryCustomizations,
    changedAnalyzerConfig: analyzerConfig.map(showControlChars),
    analyzerConfigAllowed: !!options.allowAnalyzerConfig,
    baseline: baselineInfo,
    codeAnalyzer,
    flow,
    coverage,
  };
  await saveSummarySnapshot(config, 'quality', record);
  return { record, exitCode: passed ? 0 : 1 };
}
