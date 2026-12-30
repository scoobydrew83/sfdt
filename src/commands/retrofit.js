import { execa } from '../lib/exec.js';
import ora from 'ora';
import { loadConfig } from '../lib/config.js';
import { print, emitJson, emitJsonError, withConsoleOnStderr } from '../lib/output.js';
import { resolveExitCode } from '../lib/exit-codes.js';
import { fetchOrgInventory } from '../lib/org-inventory.js';
import { failedBatches as batchesThatFailed, parallelRetrieve } from '../lib/parallel-retrieve.js';
import { runSmartDeploy } from './deploy.js';
import { assertPullRequestOptions, openRetrofitBranch, sourceOnly } from '../lib/retrofit-pull-request.js';
import { gitIn } from '../lib/git-objects.js';
import { compareOrgReleases, releaseMismatchWarning } from '../lib/org-release.js';
import { findNotInSource, removeFromSource, notInSourceLines } from '../lib/retrofit-deletions.js';

const DEFAULT_RETROFIT_TYPES = [
  'CustomField',
  'ValidationRule',
  'Layout',
  'CustomLabel',
  'RecordType',
  'QuickAction',
  'FlexiPage',
  'CustomApplication',
  'CompactLayout',
];

const MAX_REASONS_SHOWN = 10;

async function gitChangedFiles(cwd, paths = [], env = null) {
  const args = ['status', '--porcelain', ...(paths.length ? ['--', ...paths] : [])];
  const res = env ? await gitIn(cwd).run(args, { env }) : await execa('git', args, { cwd, reject: false });
  return (res.stdout || '').split('\n').map((l) => l.trim()).filter(Boolean);
}

/**
 * Retrieve, commit and deploy, as far as the options go.
 *
 * @param {object} options the command's options
 * @param {object} result filled as the run gets on, so a caller that catches an
 *   error can still say what had happened by then
 * @param {string[]} warnings takes what did not stop the run
 * @param {{ branch?: object }} opened takes the branch of `--pull-request`, for the caller to close
 */
async function retrofitSteps(options, result, warnings, opened) {
  const jsonMode = !!options.json;
  let config = await loadConfig();
  let projectRoot = config._projectRoot;
  const source = options.source;
  const target = options.target;
  const willCommit = options.commit !== false;
  const willDeploy = options.deploy !== false && !options.pullRequest;
  if (!source) throw new Error('--source <alias> is required (the org to retrofit FROM)');
  if (options.pullRequest) assertPullRequestOptions(options);
  if (!target && willDeploy) throw new Error('--target <alias> is required (the org to deploy TO), or pass --no-deploy');

  // GUARD(test: test/commands/retrofit.test.js::stages only the metadata source directories): git add -A would sweep in unrelated files
  const stagePaths = (config.packageDirectories?.map((d) => d.path).filter(Boolean))
    || [config.defaultSourcePath || 'force-app'];

  // GUARD(test: test/commands/retrofit.test.js::aborts before retrieving when the source tree is already dirty): the retrieve would overwrite uncommitted work
  const pre = await execa('git', ['status', '--porcelain', '--untracked-files=all', '--', ...stagePaths], { cwd: projectRoot, reject: false });
  if (pre.failed) {
    throw new Error(
      'Git could not say whether the metadata source has uncommitted changes, which the retrieve could overwrite: ' +
        (pre.stderr?.trim() || pre.shortMessage || 'git status failed'),
    );
  }
  if ((pre.stdout || '').trim()) {
    throw new Error(
      `Uncommitted changes in the metadata source path(s) (${stagePaths.join(', ')}). ` +
        'The retrieve could overwrite them. Commit or stash them first.',
    );
  }

  const ownBranch = options.pullRequest ? await openRetrofitBranch({ cwd: projectRoot, source, stagePaths }) : null;
  opened.branch = ownBranch;
  if (ownBranch) {
    // GUARD(test: test/integration/retrofit-pull-request.test.js::G10: never retrieves inside the project, so its source tracking stays as it was, when git): the Salesforce CLI would take the files missing from the project as deleted and delete them in the source org at the next deploy
    projectRoot = ownBranch.work;
    config = { ...config, _projectRoot: projectRoot };
  }
  const warnOfStalePullRequest = (removalsMayBeOpen) => {
    if (!ownBranch?.openUrl) return;
    const text = removalsMayBeOpen
      ? `The open pull request ${ownBranch.openUrl} holds changes that this run did not find. Close it, or it brings back what ${source} no longer has when it is merged. Its removals are still right if a run with --include-deletions made it.`
      : `The open pull request ${ownBranch.openUrl} holds changes that ${source} no longer has. Close it, or it brings them back when it is merged.`;
    print.warning(text);
    warnings.push(text);
  };
  const changedFiles = () => gitChangedFiles(projectRoot, ownBranch ? sourceOnly(stagePaths) : [], ownBranch?.env);

  const metadataTypes = options.metadata
    ? options.metadata.split(',').map((s) => s.trim()).filter(Boolean)
    : DEFAULT_RETROFIT_TYPES;

  const spinner = jsonMode ? null : ora(`Retrieving ${metadataTypes.length} type(s) from ${source}…`).start();
  let failedBatches = 0;
  let unlisted = null;
  let inventory;
  try {
    inventory = await fetchOrgInventory(source, config, { metadataTypes, onUnlisted: (u) => { unlisted = u; } });
    // GUARD(test: test/commands/retrofit.test.js::fails when no metadata type of the source org could be listed): failed listing must not read as nothing to retrofit
    if (unlisted && unlisted.types.length === unlisted.total) {
      throw new Error(`${unlisted.message}. Nothing was retrieved. Check the org alias, its login and the type names.`);
    }
    if (unlisted) {
      const text = `The retrofit is incomplete: ${unlisted.message}.`;
      warnings.push(text);
      spinner?.stop();
      print.warning(text);
      spinner?.start();
    }
    const res = await parallelRetrieve(inventory, config, {
      targetOrg: source,
      cwd: projectRoot,
      ...(ownBranch ? { ignoreConflicts: true, sf: ownBranch.sf } : {}),
      onProgress: ({ retrieved: r, total: t }) => {
        if (spinner) spinner.text = `Retrieving from ${source}… ${r}/${t}`;
      },
    });
    result.retrieved = res.retrieved;
    const reasons = (res.errors ?? []).map((e) => String(e?.error ?? e));
    failedBatches = reasons.length;
    const failures = batchesThatFailed({ ...res, errors: res.errors ?? [] }).map((e) => String(e?.error ?? e));
    const mainReason = failures.find((f) => f.includes('localSourceTracking')) ?? failures[0] ?? reasons[0];
    if (failedBatches) result.retrieveErrors = reasons;
    const showReasons = () => {
      if (!failedBatches || jsonMode) return;
      print.warning(`${failedBatches} batch(es) had errors:`);
      reasons.slice(0, MAX_REASONS_SHOWN).forEach((reason) => print.warning(`  ${reason}`));
      if (failedBatches > MAX_REASONS_SHOWN) print.warning(`  … +${failedBatches - MAX_REASONS_SHOWN} more (all of them with --json)`);
    };
    // GUARD(test: test/commands/retrofit.test.js::U159: a retrieve that got nothing is a failure, not "nothing to retrofit"; one): failed retrieve must not read as nothing to retrofit
    if (failedBatches && !res.retrieved) {
      spinner?.stop();
      showReasons();
      throw new Error(`Nothing could be retrieved from ${source}: ${mainReason}`);
    }
    if (failures.length) {
      spinner?.stop();
      showReasons();
      result.changed = (await changedFiles()).length;
      throw new Error(
        `Retrieved ${res.retrieved} of ${res.total} component(s) from ${source}; ${failures.length} batch(es) failed: ${mainReason} ` +
          (ownBranch
            ? 'Nothing was committed or pushed, and the project is as it was.'
            : 'Nothing was committed or deployed. The files that were retrieved are in the project: undo them with git before you run the retrofit again.'),
      );
    }
    if (failedBatches) {
      warnings.push(`Retrieved ${res.retrieved} of ${res.total} component(s) from ${source}; ${failedBatches} batch(es) failed: ${reasons[0]}`);
    }
    spinner?.succeed(`Retrieved ${res.retrieved}/${res.total} component(s) from ${source}${failedBatches ? ` (${failedBatches} batch error(s))` : ''}`);
    showReasons();
  } catch (err) {
    spinner?.fail('Retrieve failed');
    throw err;
  }

  const found = await findNotInSource(config, { types: metadataTypes, inventory, unlisted, dirs: stagePaths });
  // GUARD(test: test/commands/retrofit.test.js::U043: reports the local components the source org does not have, says that both reasons are possible, and removes nothing): a component that was never in the source org looks like a deleted one, so removing needs the flag
  const removed = options.includeDeletions ? await removeFromSource(projectRoot, found.notInSource, ownBranch ? { env: ownBranch.env } : {}) : null;
  if (found.notInSource.length > 0) {
    result.notInSource = found.notInSource.map(({ type, name, kept }) => ({
      type, name, removed: removed?.some((gone) => gone.type === type && gone.name === name) ?? false, ...(kept ? { kept } : {}),
    }));
  }
  if (found.notJudged.length > 0) result.notJudged = found.notJudged;
  const absent = notInSourceLines(source, found, { removed, where: ownBranch ? 'in the pull request' : undefined });
  absent.forEach((line) => print.warning(line));
  const removalsMayBeOpen = !options.includeDeletions && found.notInSource.length > 0;

  const changed = await changedFiles();
  result.changed = changed.length;
  if (changed.length === 0) {
    if (failedBatches || unlisted) print.warning('No changes in what was retrieved; the rest could not be compared.');
    else {
      if (absent.length > 0) print.info('No changes in what was retrieved.');
      else print.success('Nothing to retrofit — source matches local source.');
      warnOfStalePullRequest(removalsMayBeOpen);
    }
    return;
  }
  print.info(`${changed.length} changed file(s) after retrieve.`);

  if (!willCommit) {
    print.info('Review the changes, then commit and deploy manually (--no-commit).');
    return;
  }

  const msg = options.commitMsg || `chore: retrofit metadata from ${source}`;
  if (ownBranch) {
    const pullRequest = await ownBranch.publish({ message: msg });
    if (!pullRequest) {
      print.success('Nothing to retrofit — source matches local source.');
      if (!failedBatches && !unlisted) warnOfStalePullRequest(removalsMayBeOpen);
      return;
    }
    result.committed = true;
    result.pullRequest = pullRequest;
    print.success(`Pull request ${pullRequest.action}: ${pullRequest.url}`);
    return;
  }

  // GUARD(test: test/commands/retrofit.test.js::stages only the metadata source directories): git add -A would sweep in unrelated files
  await execa('git', ['add', '--', ...stagePaths], { cwd: projectRoot });
  await execa('git', ['commit', '-m', msg], { cwd: projectRoot });
  result.committed = true;
  print.success(`Committed retrofit: ${msg}`);

  if (!willDeploy) {
    print.info('Committed; skipping deploy (--no-deploy).');
    return;
  }

  const releaseCmp = await compareOrgReleases(source, target);
  result.validateOnly = !options.execute;
  result.releaseMismatch = releaseCmp?.differ === true;
  const releaseWarning = releaseMismatchWarning(releaseCmp, source, target);
  if (releaseWarning) {
    print.warning(releaseWarning);
    warnings.push(releaseWarning);
  }

  print.header(`Deploying retrofit delta to ${target}${options.execute ? '' : ' [validate]'}`);
  const deploy = await runSmartDeploy(config, {
    smart: true,
    org: target,
    deltaBase: 'HEAD~1',
    deltaHead: 'HEAD',
    // GUARD(test: test/commands/retrofit.test.js::commits and validate-deploys to the target by default): deploy must stay validate-only by default
    dryRun: !options.execute,
    skipPreflight: options.skipPreflight,
    agent: jsonMode,
    json: jsonMode,
  }, { warnings });
  result.deploy = deploy;
  result.deployed = !!options.execute && !!deploy?.ok && !deploy.noChanges;
  // GUARD(test: test/commands/retrofit.test.js::leaves a failed deploy to the report runSmartDeploy already printed): non-JSON failure already printed; do not report twice
  if (jsonMode && !deploy?.ok) {
    throw new Error(`The retrofit is committed, but its ${options.execute ? 'deploy' : 'validation'} failed: ${deploy?.failure ?? 'no reason was given'}`);
  }
}

async function retrofit(options, result, warnings) {
  const opened = {};
  try {
    await retrofitSteps(options, result, warnings, opened);
  } finally {
    await opened.branch?.close();
  }
}

async function runRetrofit(options) {
  const result = { ok: true, retrieved: 0, changed: 0, committed: false, deployed: false };
  const warnings = [];
  if (!options.json) {
    try {
      await retrofit(options, result, warnings);
    } catch (err) {
      print.error(`Retrofit failed: ${err.message}`);
      process.exitCode = resolveExitCode(err);
    }
    return;
  }
  try {
    await withConsoleOnStderr(() => retrofit(options, result, warnings));
    emitJson(result, { warnings });
  } catch (err) {
    // GUARD(test: test/commands/retrofit.test.js::U159: a deploy that failed is a failure with its exit code, and says that the): deploy exit code must survive into the envelope
    emitJsonError(err, { warnings, data: { ...result, ok: false, error: err.message }, exitCode: process.exitCode });
  }
}

export function registerRetrofitCommand(program) {
  program
    .command('retrofit')
    .description('Retrofit metadata from a source org: retrieve → commit → smart-deploy to a target org')
    .requiredOption('--source <alias>', 'Org to retrieve changes FROM')
    .option('--target <alias>', 'Org to deploy changes TO (omit with --no-deploy)')
    .option('--metadata <types>', 'Comma-separated metadata types to retrieve (defaults to a common admin-changed set)')
    .option('--commit-msg <msg>', 'Commit message for the retrofit commit')
    .option('--no-commit', 'Retrieve only; leave changes uncommitted for review')
    .option('--no-deploy', 'Retrieve and commit, but do not deploy to a target')
    .option('--pull-request', 'Push the retrofit commit on a branch of its own and open a GitHub pull request into the current branch, instead of deploying')
    .option('--include-deletions', 'Remove local components the source org does not have, in the retrofit commit (default: only report them)')
    .option('--execute', 'Perform a real deploy to the target (default is validate-only)')
    .option('--skip-preflight', 'Skip preflight checks before deploying')
    .option('--json', 'Emit the result as one JSON envelope on stdout')
    .action((options) => runRetrofit(options));
}

export { runRetrofit, DEFAULT_RETROFIT_TYPES };
