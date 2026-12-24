import fs from 'fs-extra';
import path from 'path';
import { isSafeGitRef, resolveBaseRef, diffNameStatus } from './git-utils.js';
import { isAiAvailable, runAiPrompt } from './ai.js';
import { getPrompt } from './prompts.js';
import { print } from './output.js';
import { safeResolvePath } from './project-detect.js';
import { isNonInteractive } from './non-interactive.js';
import { defaultApiVersion } from './api-version-default.js';
import {
  parseDiffToMetadata,
  renderPackageXml,
  countMembers,
} from './metadata-mapper.js';

/**
 * Write a package.xml from the metadata that changed between two git refs, and
 * the destructive one when asked. Prints its progress.
 *
 * @param {object} config
 * @param {object} options the options of `sfdt manifest`
 * @param {{ json?: boolean }} [mode] `json`: nothing but progress lines is
 *   printed, and what a person would read (--print, the AI answer) is returned.
 * @returns {Promise<{base:string, head:string, package:string, manifest:string|null,
 *   destructiveManifest:string|null, additive:Record<string,string[]>,
 *   destructive:Record<string,string[]>, unmapped:string[], packageXml?:string,
 *   aiAnswer?:string|null, warnings:string[]}>} paths relative to the project root;
 *   `manifest` is null when no file was written
 */
export async function generateManifest(config, options, { json = false } = {}) {
  const projectRoot = config._projectRoot;
  const warnings = [];
  const warn = (msg) => {
    warnings.push(msg);
    print.warning(msg);
  };
  const sourcePath = config.defaultSourcePath || 'force-app/main/default';
  const apiVersion = config.sourceApiVersion || defaultApiVersion();
  const manifestDir = config.manifestDir || 'manifest/release';

  if (!isSafeGitRef(options.base) || !isSafeGitRef(options.head)) {
    throw new Error('Invalid git ref — refs must not start with "-" or contain shell metacharacters');
  }

  // Resolve release name
  let releaseName = options.name || options.version || null;
  if (releaseName === 'today') {
    releaseName = new Date().toISOString().slice(0, 10);
  }
  // Must start alphanumeric so labels like "..." or "-x" can't produce
  // confusing or path-traversing filenames (matches the GUI validation).
  if (releaseName && !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(releaseName)) {
    throw new Error('--name must start with an alphanumeric character and contain only alphanumerics, dots, underscores, or hyphens');
  }

  // Resolve package target and git diff paths
  const pkgTarget = options.package || 'all';
  const packages = config.packageDirectories || [];

  let diffPaths; // array of path prefixes for git diff
  let diffSourcePath = sourcePath; // used for parseDiffToMetadata filtering
  if (pkgTarget !== 'all') {
    if (packages.length === 0) {
      throw new Error(`--package requires packageDirectories to be configured in .sfdt/config.json`);
    }
    const matched = packages.find((p) => p.name === pkgTarget);
    if (!matched) {
      throw new Error(`Unknown package "${pkgTarget}". Available: ${packages.map((p) => p.name).join(', ')}`);
    }
    diffPaths = [matched.path + '/'];
    diffSourcePath = matched.path;
  } else {
    // all packages — use top-level roots (deduplicated)
    diffPaths = packages.length > 0
      ? [...new Set(packages.map((p) => p.path.split('/')[0] + '/'))]
      : [sourcePath.split('/')[0] + '/'];
  }

  print.header(`Smart Manifest (${options.base}...${options.head})${pkgTarget !== 'all' ? ` [${pkgTarget}]` : ''}`);

  // Resolve base ref — if it's a branch name that's not reachable, fall back to merge-base
  const baseRef = await resolveBaseRef(options.base, options.head, projectRoot);
  if (baseRef !== options.base) {
    print.info(`Using merge-base ${baseRef.slice(0, 7)} as diff base`);
  }

  const diffResult = await diffNameStatus(baseRef, options.head, diffPaths, projectRoot);

  if (diffResult.exitCode !== 0) {
    throw new Error(`git diff failed: ${diffResult.stderr || 'unknown error'}`);
  }

  const { additive, destructive, unknown } = parseDiffToMetadata(diffResult.stdout, {
    sourcePath: diffSourcePath,
  });

  const addCount = countMembers(additive);
  const delCount = countMembers(destructive);

  const result = {
    base: options.base,
    head: options.head,
    package: pkgTarget,
    manifest: null,
    destructiveManifest: null,
    additive,
    destructive,
    unmapped: unknown,
  };

  if (addCount === 0 && delCount === 0) {
    warn('No metadata changes detected between refs.');
    return { ...result, warnings };
  }

  print.info(`Detected ${addCount} additive, ${delCount} destructive components.`);
  if (unknown.length > 0) {
    warn(
      `${unknown.length} file(s) could not be mapped to a metadata type (skipped):`,
    );
    for (const f of unknown.slice(0, 10)) {
      print.step(`  - ${f}`);
    }
    if (unknown.length > 10) {
      print.step(`  ... and ${unknown.length - 10} more`);
    }
  }

  const packageXml = renderPackageXml(additive, apiVersion);

  if (options.print) {
    if (json) result.packageXml = packageXml;
    else console.log(packageXml);
  } else {
    // Compute output path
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
    await fs.ensureDir(path.dirname(outputPath));
    await fs.writeFile(outputPath, packageXml);
    result.manifest = path.relative(projectRoot, outputPath);
    print.success(`Wrote package.xml → ${path.relative(projectRoot, outputPath)}`);
  }

  if (delCount > 0 && options.destructive) {
    const destructiveXml = renderPackageXml(destructive, apiVersion);
    const destPath = safeResolvePath(projectRoot, options.destructive);
    await fs.ensureDir(path.dirname(destPath));
    await fs.writeFile(destPath, destructiveXml);
    result.destructiveManifest = path.relative(projectRoot, destPath);
    print.success(
      `Wrote destructiveChanges.xml → ${path.relative(projectRoot, destPath)}`,
    );
  } else if (delCount > 0) {
    warn(
      `${delCount} destructive components detected — rerun with --destructive <path> to emit destructiveChanges.xml`,
    );
  }

  // AI dependency cleanup. At a terminal it follows features.ai; without
  // one it runs only when --ai-cleanup asked for it, and then as a single
  // answer, never as a session that waits for input.
  const aiEnabled = config.features?.ai;
  const nonInteractive = json || isNonInteractive();
  const shouldRunAi = options.aiCleanup ?? (aiEnabled && !nonInteractive);

  if (shouldRunAi && aiEnabled && (await isAiAvailable(config))) {
    print.header('AI Dependency Cleanup');
    print.info('Asking AI to check for missing dependencies...');

    const manifestPrompt = await getPrompt('manifest-dependency', config._configDir);
    const answer = await runAiPrompt(manifestPrompt + packageXml, {
      config,
      allowedTools: ['Read', 'Grep', 'Glob'],
      cwd: projectRoot,
      aiEnabled: true,
      interactive: !nonInteractive,
    });
    if (json) result.aiAnswer = answer?.stdout?.trim() || null;
    else if (nonInteractive && answer?.stdout?.trim()) console.log(answer.stdout.trim());
  } else if (shouldRunAi && !aiEnabled) {
    print.info('AI features are disabled (features.ai=false) — skipping dependency cleanup.');
  } else if (shouldRunAi) {
    print.info('AI provider not available — skipping dependency cleanup.');
  } else if (aiEnabled && options.aiCleanup === undefined) {
    print.info('No terminal: AI dependency cleanup skipped. Pass --ai-cleanup to run it.');
  }

  return { ...result, warnings };
}
