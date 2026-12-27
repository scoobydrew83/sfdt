import path from 'path';
import { isSafeGitRef, resolveBaseRef } from './git-utils.js';
import { isAiAvailable } from './ai.js';
import { askAi, printAiAnswer } from './ai-answer.js';
import { getPrompt } from './prompts.js';
import { print } from './output.js';
import { safeResolvePath } from './project-detect.js';
import { isNonInteractive } from './non-interactive.js';
import { defaultApiVersion } from './api-version-default.js';
import { renderPackageXml, unmappedFilesError } from './metadata-mapper.js';
import { computeMetadataDelta } from './metadata-delta.js';
import { notDeletedReport } from './deletion-safeguard.js';
import { packageDiffScope } from './source-dirs.js';
import { containmentRoots, ensureDirContained, writeFileContained } from './safe-path.js';

/**
 * Write a package.xml from the metadata that changed between two git refs, and
 * the destructive one when asked. Prints its progress.
 *
 * A changed file that has no metadata type, or a type no manifest can list, is
 * an error (see unmappedFilesError): nothing is written.
 *
 * @param {object} config
 * @param {object} options the options of `sfdt manifest`
 * @param {{ json?: boolean }} [mode] `json`: nothing but progress lines is
 *   printed, and what a person would read (--print, the AI answer) is returned.
 * @returns {Promise<{base:string, head:string, package:string, manifest:string|null,
 *   destructiveManifest:string|null, additive:Record<string,string[]>,
 *   destructive:Record<string,string[]>, ignored:string[],
 *   notDeleted:Array<{type:string, member:string, code:string, reason:string, path:string|null}>,
 *   packageXml?:string, aiAnswer?:string|null, warnings:string[]}>} paths relative
 *   to the project root; `manifest` is null when no file was written; `ignored`
 *   are the changed files .forceignore excludes; `notDeleted` are the removed
 *   components that are not in `destructive` because the source may still hold
 *   them, each with the reason (src/lib/deletion-safeguard.js)
 */
export async function generateManifest(config, options, { json = false } = {}) {
  const projectRoot = config._projectRoot;
  const warnings = [];
  const warn = (msg) => {
    warnings.push(msg);
    print.warning(msg);
  };
  const apiVersion = config.sourceApiVersion || defaultApiVersion();
  const manifestDir = config.manifestDir || 'manifest/release';

  if (!isSafeGitRef(options.base) || !isSafeGitRef(options.head)) {
    throw new Error('Invalid git ref — refs must not start with "-" or contain shell metacharacters');
  }

  let releaseName = options.name || options.version || null;
  if (releaseName === 'today') {
    releaseName = new Date().toISOString().slice(0, 10);
  }
  // GUARD(test: test/commands/manifest.test.js::rejects a release name that does not start alphanumeric): the release name becomes a folder and a file name
  if (releaseName && !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(releaseName)) {
    throw new Error('--name must start with an alphanumeric character and contain only alphanumerics, dots, underscores, or hyphens');
  }

  const pkgTarget = options.package || 'all';
  const packages = config.packageDirectories || [];

  let scope;
  if (pkgTarget !== 'all') {
    if (packages.length === 0) {
      throw new Error(`--package requires packageDirectories to be configured in .sfdt/config.json`);
    }
    const matched = packages.find((p) => p.name === pkgTarget);
    if (!matched) {
      throw new Error(`Unknown package "${pkgTarget}". Available: ${packages.map((p) => p.name).join(', ')}`);
    }
    scope = packageDiffScope(config, [matched]);
  } else {
    scope = packageDiffScope(config);
  }

  print.header(`Smart Manifest (${options.base}...${options.head})${pkgTarget !== 'all' ? ` [${pkgTarget}]` : ''}`);
  scope.warnings.forEach(warn);

  const baseRef = await resolveBaseRef(options.base, options.head, projectRoot);
  if (baseRef !== options.base) {
    print.info(`Using merge-base ${baseRef.slice(0, 7)} as diff base`);
  }

  const { additive, destructive, unknown, unlistable, ignored, notDeleted, addCount, delCount } = await computeMetadataDelta({
    baseRef,
    head: options.head,
    paths: scope.paths,
    cwd: projectRoot,
    protect: scope.leftOut,
  });

  // GUARD(test: test/commands/manifest-git.test.js::U009: a changed Data Cloud file fails with the truth about its type, and): a manifest without the unmapped files would look complete
  const unmapped = unmappedFilesError(unknown, unlistable);
  if (unmapped) throw unmapped;

  const result = {
    base: options.base,
    head: options.head,
    package: pkgTarget,
    manifest: null,
    destructiveManifest: null,
    additive,
    destructive,
    ignored,
    notDeleted,
  };
  // GUARD(test: test/commands/manifest-git.test.js::U011: with nothing else changed, the component that is not deleted is still): a component held back from deletion must be reported to the user
  const tellNotDeleted = () => notDeletedReport(notDeleted).forEach((line) => print.warning(line));

  if (addCount === 0 && delCount === 0) {
    warn('No metadata changes detected between refs.');
    tellNotDeleted();
    return { ...result, warnings };
  }

  print.info(`Detected ${addCount} additive, ${delCount} destructive components.`);
  tellNotDeleted();
  if (ignored.length > 0) {
    print.info(`${ignored.length} changed file(s) excluded by .forceignore.`);
  }

  const packageXml = renderPackageXml(additive, apiVersion);

  if (options.print) {
    if (json) result.packageXml = packageXml;
    else console.log(packageXml);
  } else {
    let outputPath;
    if (options.output) {
      outputPath = safeResolvePath(projectRoot, options.output);
    } else if (releaseName) {
      const layout = config.manifestLayout || 'flat';
      let fileName;
      if (pkgTarget !== 'all') {
        fileName = `rl-${releaseName}-${pkgTarget}-package.xml`;
      } else {
        fileName = `rl-${releaseName}-package.xml`;
      }
      const subdir = layout === 'subpath' ? pkgTarget : '';
      outputPath = path.join(projectRoot, manifestDir, subdir, fileName);
    } else {
      outputPath = path.join(projectRoot, manifestDir, 'preview-package.xml');
    }
    const roots = options.output ? [projectRoot] : containmentRoots(projectRoot, path.join(projectRoot, manifestDir));
    await ensureDirContained(roots, path.dirname(outputPath), { label: 'manifest' });
    await writeFileContained(roots, outputPath, packageXml, { label: 'manifest' });
    result.manifest = path.relative(projectRoot, outputPath);
    print.success(`Wrote package.xml → ${path.relative(projectRoot, outputPath)}`);
  }

  if (delCount > 0 && options.destructive) {
    const destructiveXml = renderPackageXml(destructive, apiVersion);
    const destPath = safeResolvePath(projectRoot, options.destructive);
    await ensureDirContained(projectRoot, path.dirname(destPath), { label: 'destructive manifest' });
    await writeFileContained(projectRoot, destPath, destructiveXml, { label: 'destructive manifest' });
    result.destructiveManifest = path.relative(projectRoot, destPath);
    print.success(
      `Wrote destructiveChanges.xml → ${path.relative(projectRoot, destPath)}`,
    );
  } else if (delCount > 0) {
    warn(
      `${delCount} destructive components detected — rerun with --destructive <path> to emit destructiveChanges.xml`,
    );
  }

  // GUARD(test: test/commands/manifest.test.js::U013: does not start the AI session when --ai-cleanup was not given): without a terminal an interactive AI session would hang
  const aiEnabled = config.features?.ai;
  const nonInteractive = json || isNonInteractive();
  const shouldRunAi = options.aiCleanup ?? (aiEnabled && !nonInteractive);

  if (shouldRunAi && aiEnabled && (await isAiAvailable(config))) {
    print.header('AI Dependency Cleanup');
    print.info('Asking AI to check for missing dependencies...');

    const manifestPrompt = await getPrompt('manifest-dependency', config._configDir);
    const run = await askAi(manifestPrompt + packageXml, {
      config,
      allowedTools: ['Read', 'Grep', 'Glob'],
      cwd: projectRoot,
      aiEnabled: true,
      interactive: !nonInteractive,
    });
    if (json) result.aiAnswer = run.answer || null;
    else printAiAnswer(run);
    if (run.problem) warn(run.problem);
  } else if (shouldRunAi && !aiEnabled) {
    print.info('AI features are disabled (features.ai=false) — skipping dependency cleanup.');
  } else if (shouldRunAi) {
    print.info('AI provider not available — skipping dependency cleanup.');
  } else if (aiEnabled && options.aiCleanup === undefined) {
    print.info('No terminal: AI dependency cleanup skipped. Pass --ai-cleanup to run it.');
  }

  return { ...result, warnings };
}
