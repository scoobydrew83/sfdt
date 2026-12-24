import fs from 'fs-extra';
import path from 'path';
import { stripVTControlCharacters } from 'util';
import { execa } from 'execa';
import { glob } from 'glob';
import inquirer from 'inquirer';
import { runScript } from './script-runner.js';
import { isAiAvailable, runAiPrompt } from './ai.js';
import { gatherGitLog, frameProvidedContext } from './ai-context.js';
import { getPrompt, interpolate } from './prompts.js';
import { isNonInteractive } from './non-interactive.js';
import { print } from './output.js';

const FLAG_HELP =
  'pass --yes to commit and tag, --yes --no-tag to commit only, or --no-commit to only write the files';

/**
 * What the flags decide, before anything runs.
 *
 * `null` means "ask". Without a terminal nothing can be asked, so a commit that
 * no flag settled stops the run here, with the flags named, and nothing is
 * written. `--json` counts as no terminal.
 *
 * @param {{yes?: boolean, commit?: boolean, tag?: boolean, json?: boolean}} options
 */
export function resolveReleaseMode(options) {
  const interactive = !options.yes && !options.json && !isNonInteractive();
  const commit = options.commit === false ? false : options.yes ? true : null;
  if (!interactive && commit === null) {
    throw new Error(`sfdt release cannot ask what to commit here (${options.json ? '--json' : 'no terminal'}): ${FLAG_HELP}.`);
  }
  const tag = options.commit === false || options.tag === false ? false : options.yes ? true : null;
  return { interactive, commit, tag };
}

/**
 * `sfdt release`: write the manifests, move the changelog section, optionally
 * write AI release notes, then commit, tag, deploy and push, each only when the
 * person or a flag said so. A push or a deploy has no flag: it happens only at
 * a prompt.
 *
 * @param {object} config
 * @param {object} args
 * @param {string} [args.version] - the command's argument
 * @param {string|null} args.releaseName - the resolved label
 * @param {string} args.pkgTarget
 * @param {ReturnType<typeof resolveReleaseMode>} args.mode
 * @param {boolean} [args.json]
 * @returns {Promise<object>} what happened (the `result` of `--json`)
 */
export async function runRelease(config, { version, releaseName, pkgTarget, mode, json = false }) {
  const projectRoot = config._projectRoot;
  // Per-package file or global CHANGELOG.md
  const changelogFile = pkgTarget !== 'all'
    ? path.join(config.changelogDir || 'changelogs', `${pkgTarget}.md`)
    : 'CHANGELOG.md';

  if (!mode.interactive && mode.commit) await assertNoPendingChanges(projectRoot);

  print.header('Generating Release Manifest');

  // Generate manifests + update changelog (no commit/tag/push).
  const result = await generateManifests(config, {
    args: version ? [version] : [],
    env: {
      SFDT_PACKAGE_TARGET: pkgTarget,
      SFDT_CHANGELOG_FILE: changelogFile,
      ...(releaseName ? { SFDT_RELEASE_NAME: releaseName } : {}),
      ...(mode.interactive ? {} : { SFDT_NON_INTERACTIVE: 'true' }),
    },
    json,
  });
  // The script prints the resolved version, and nothing else, on stdout.
  const resolvedVersion = (result.stdout || '').trim().split('\n').pop().trim() || version || 'latest';
  const label = releaseName || resolvedVersion;
  print.success('Release manifest generated.');

  if (mode.interactive) await offerReleaseNotes(config, pkgTarget, resolvedVersion);
  else if (config.features?.ai) print.info('AI release notes are written only at a terminal; skipped.');

  const outcome = {
    version: label,
    package: pkgTarget,
    files: mode.interactive ? [] : await releaseFiles(config, label, changelogFile),
    committed: false,
    commit: null,
    tag: null,
    pushed: false,
    deployed: false,
  };
  if (mode.commit === false) {
    print.info(`Files written, nothing committed (--no-commit). Version ${label}.`);
    return outcome;
  }
  try {
    await gitWorkflow(config, { version: label, pkgTarget, changelogFile, mode, outcome });
  } catch (err) {
    err.releaseOutcome = outcome;
    throw err;
  }
  return outcome;
}

async function generateManifests(config, { args, env, json }) {
  try {
    return await runScript('core/generate-release-manifest.sh', config, {
      args,
      cwd: config._projectRoot,
      // --json keeps the script's progress out of the way; a failure still
      // carries its stderr.
      ...(json ? { interactive: false } : { captureStdout: true }),
      env,
    });
  } catch (err) {
    err.message = stripVTControlCharacters(err.message);
    throw err;
  }
}

/** A run that commits by itself must not sweep staged or half-done work into the release commit. */
async function assertNoPendingChanges(projectRoot) {
  // diff-index compares file times, not contents: without the refresh a touched
  // but unchanged file counts as a change. The refresh reports real changes by
  // its exit code, which diff-index then finds itself.
  await execa('git', ['update-index', '-q', '--refresh'], { cwd: projectRoot, reject: false });
  const res = await execa('git', ['diff-index', '--quiet', 'HEAD', '--'], { cwd: projectRoot, reject: false });
  if (res.exitCode === 1) {
    throw new Error('The working directory has uncommitted changes. Commit or stash them first, or pass --no-commit to only write the files.');
  }
  if (res.exitCode !== 0) throw new Error(`git could not read the working directory: ${res.stderr || 'unknown error'}`);
}

/** The files this release wrote, relative to the project root. */
async function releaseFiles(config, version, changelogFile) {
  const projectRoot = config._projectRoot;
  const manifestDir = config.manifestDir || 'manifest/release';
  const names = await glob(`**/rl-${version}-*`, { cwd: path.join(projectRoot, manifestDir), posix: true });
  const files = names.sort().map((n) => path.posix.join(manifestDir, n));
  const changelog = await execa('git', ['diff', '--quiet', '--', changelogFile], { cwd: projectRoot, reject: false });
  if (changelog.exitCode === 1) files.push(changelogFile);
  return files;
}

function resolveNotesPath(config, projectRoot, pkgTarget, version) {
  const releaseNotesDir = config.releaseNotesDir || 'release-notes';
  const layout = config.manifestLayout || 'flat';

  let notesFileName, notesSubdir;
  if (pkgTarget !== 'all') {
    if (layout === 'subpath') {
      notesFileName = `rl-${version}-RELEASE-NOTES.md`;
      notesSubdir = pkgTarget;
    } else {
      notesFileName = `rl-${version}-${pkgTarget}-RELEASE-NOTES.md`;
      notesSubdir = '';
    }
  } else {
    notesFileName = `rl-${version}-RELEASE-NOTES.md`;
    notesSubdir = '';
  }

  const notesRelPath = notesSubdir
    ? path.join(releaseNotesDir, notesSubdir, notesFileName)
    : path.join(releaseNotesDir, notesFileName);
  const notesFilePath = path.join(projectRoot, notesRelPath);
  return { notesRelPath, notesFilePath };
}

async function offerReleaseNotes(config, pkgTarget, version) {
  const projectRoot = config._projectRoot;
  if (!config.features?.ai || !(await isAiAvailable(config))) return;
  const { generateNotes } = await inquirer.prompt([
    {
      type: 'confirm',
      name: 'generateNotes',
      message: 'Generate AI-powered release notes from git log?',
      default: true,
    },
  ]);
  if (!generateNotes) return;

  const { notesRelPath, notesFilePath } = resolveNotesPath(config, projectRoot, pkgTarget, version);
  await fs.ensureDir(path.dirname(notesFilePath));

  const pkgDesc = pkgTarget !== 'all' ? ` for package "${pkgTarget}"` : '';
  print.info(`Generating release notes for ${version}${pkgDesc}...`);

  const releaseNotesTemplate = await getPrompt('release-notes', config._configDir);
  let prompt = interpolate(releaseNotesTemplate, {
    version,
    outputPath: notesFilePath,
    ...(pkgTarget !== 'all' ? { packageName: pkgTarget } : {}),
  });

  // Always pre-gather the history, for every provider. Granting the model
  // `git log` is granting it a file write (`--output=<file>`), and what it
  // reads here is commit text authored by whoever wrote the history.
  const gitLog = await gatherGitLog(projectRoot, { limit: 30 });
  prompt += frameProvidedContext('Git history', gitLog);

  // No `Write`. This was the only site granting the model write access outside the
  // SFDT_ALLOW_AI_WRITE-gated agent loop, and the content it reasons over is
  // `git log` output — commit BODIES, which in a cloned repo are authored by
  // whoever wrote the history. A body ending in instructions to write
  // `.git/hooks/post-checkout` or a `package.json` postinstall would have been
  // acted on with unrestricted Write at the project root. `sfdt changelog` and the
  // GUI's release-notes route already do this same job read-only; this now matches
  // them. Capture rather than stream, so the notes come back on stdout and THIS
  // code writes the one file that should be written.
  const notesResponse = await runAiPrompt(prompt, {
    config,
    allowedTools: ['Read'],
    cwd: projectRoot,
    aiEnabled: true,
    interactive: false,
  });

  if (notesResponse?.stdout?.trim()) {
    await fs.writeFile(notesFilePath, notesResponse.stdout.trim() + '\n');
  }
  if (await fs.pathExists(notesFilePath)) {
    print.success(`Release notes saved to ${notesRelPath}`);
  }
}

async function confirm(name, message, def) {
  const answer = await inquirer.prompt([{ type: 'confirm', name, message, default: def }]);
  return answer[name];
}

/** Run a git command that changes something: a refusal is an error, never a success message. */
async function gitOrThrow(what, args, execOpts) {
  const res = await execa('git', args, execOpts);
  if (res.exitCode !== 0) throw new Error(`git ${what} failed: ${(res.stderr || res.stdout || `exit code ${res.exitCode}`).trim()}`);
}

/** Stage, commit, tag, offer the deploy, push. Fills in `outcome` as each step succeeds. */
async function gitWorkflow(config, { version, pkgTarget, changelogFile, mode, outcome }) {
  const projectRoot = config._projectRoot;
  const manifestDir = config.manifestDir || 'manifest/release';
  const execOpts = { cwd: projectRoot, reject: false };

  print.header('Git Workflow');

  // Stage manifest files — flat layout and subpath layout (one dir deeper)
  await execa('git', ['add', '-f', `${manifestDir}/rl-${version}-*`], execOpts);
  await execa('git', ['add', '-f', `${manifestDir}/*/rl-${version}-*`], execOpts);

  // Stage changelog if modified
  const changelogDiff = await execa('git', ['diff', '--quiet', changelogFile], execOpts);
  if (changelogDiff.exitCode !== 0) {
    await execa('git', ['add', changelogFile], execOpts);
  }

  // Stage release notes if they exist
  const { notesRelPath, notesFilePath } = resolveNotesPath(config, projectRoot, pkgTarget, version);
  if (await fs.pathExists(notesFilePath)) {
    await execa('git', ['add', notesRelPath], execOpts);
  }

  // Show staged files
  const status = await execa('git', ['status', '--short'], execOpts);
  const stagedFiles = (status.stdout || '').split('\n').filter((l) => /^[AM]/.test(l));

  if (stagedFiles.length === 0) {
    if (!mode.interactive) throw new Error('git staged none of the release files, so nothing was committed or tagged.');
    print.warning('No files to commit (manifests may already be committed)');
    return;
  }

  print.info('Staged files:');
  for (const line of stagedFiles) {
    print.step(`  ${line}`);
  }

  if (!(mode.commit ?? (await confirm('doCommit', 'Commit these changes?', true)))) {
    print.warning('Changes not committed');
    return;
  }

  const pkgLabel = pkgTarget !== 'all' ? `${pkgTarget} ` : '';
  await gitOrThrow('commit', ['commit', '-m', `release: Generate manifests for ${pkgLabel}${version}`], execOpts);
  outcome.committed = true;
  outcome.commit = (await execa('git', ['rev-parse', 'HEAD'], execOpts)).stdout?.trim() || null;
  print.success('Changes committed');

  const tag = `v${version}`;
  const doTag = mode.tag ?? (await confirm('doTag', `Create git tag ${tag}?`, true));
  if (doTag) {
    await gitOrThrow('tag', ['tag', '-a', tag, '-m', `Release ${version}`], execOpts);
    outcome.tag = tag;
    print.success(`Tag ${tag} created`);
  }

  if (!mode.interactive) {
    if (doTag) print.info(`Nothing was pushed. Push the tag with: git push origin ${tag}`);
    return;
  }

  // Offer deployment before push
  if (await confirm('proceedToDeploy', 'Proceed to deployment?', false)) {
    print.header('Deploying');
    await runScript('core/deployment-assistant.sh', config, { cwd: projectRoot });
    outcome.deployed = true;
    print.success('Deployment completed successfully.');
  }

  if (doTag && (await confirm('doPush', `Push tag ${tag} to remote?`, false))) {
    await gitOrThrow('push', ['push', 'origin', tag], execOpts);
    outcome.pushed = true;
    print.success('Tag pushed to remote');
  }
}
