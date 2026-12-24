import { execa } from 'execa';
import ora from 'ora';
import { loadConfig } from '../lib/config.js';
import { print, emitJson, emitJsonError, withConsoleOnStderr } from '../lib/output.js';
import { resolveExitCode } from '../lib/exit-codes.js';
import { fetchOrgInventory } from '../lib/org-inventory.js';
import { parallelRetrieve } from '../lib/parallel-retrieve.js';
import { runSmartDeploy } from './deploy.js';
import { compareOrgReleases, releaseMismatchWarning } from '../lib/org-release.js';

// Metadata commonly changed directly in an upstream org (e.g. admins in prod)
// that teams want to "retrofit" back into source control / lower orgs. Override
// with --metadata. Kept modest to bound the retrieve.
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

// How many reasons of failed retrieve batches are printed; --json carries all of them.
const MAX_REASONS_SHOWN = 10;

async function gitChangedFiles(cwd) {
  const res = await execa('git', ['status', '--porcelain'], { cwd, reject: false });
  return (res.stdout || '').split('\n').map((l) => l.trim()).filter(Boolean);
}

/**
 * Retrieve, commit and deploy, as far as the options go.
 *
 * @param {object} options the command's options
 * @param {object} result filled as the run gets on, so a caller that catches an
 *   error can still say what had happened by then
 * @param {string[]} warnings takes what did not stop the run
 */
async function retrofit(options, result, warnings) {
  const jsonMode = !!options.json;
  const config = await loadConfig();
  const projectRoot = config._projectRoot;
  const source = options.source;
  const target = options.target;
  // Commander maps --no-commit/--no-deploy to options.commit/options.deploy (false).
  const willCommit = options.commit !== false;
  const willDeploy = options.deploy !== false;
  if (!source) throw new Error('--source <alias> is required (the org to retrofit FROM)');
  if (!target && willDeploy) throw new Error('--target <alias> is required (the org to deploy TO), or pass --no-deploy');

  // The metadata source dirs the retrieve writes into — also the only paths we
  // ever stage (never `git add -A`, which would sweep in unrelated files).
  const stagePaths = (config.packageDirectories?.map((d) => d.path).filter(Boolean))
    || [config.defaultSourcePath || 'force-app'];

  // When we'll auto-commit, refuse to start on a dirty source tree: the retrieve
  // overwrites files in place, so pre-existing uncommitted work would be silently
  // bundled into the machine retrofit commit. Make the user stash/commit first
  // (or pass --no-commit to review + commit the result themselves).
  if (willCommit) {
    const pre = await execa('git', ['status', '--porcelain', '--', ...stagePaths], { cwd: projectRoot, reject: false });
    if ((pre.stdout || '').trim()) {
      throw new Error(
        `Uncommitted changes in the metadata source path(s) (${stagePaths.join(', ')}). ` +
          `Commit or stash them first, or re-run with --no-commit to review and commit the retrofit yourself.`,
      );
    }
  }

  const metadataTypes = options.metadata
    ? options.metadata.split(',').map((s) => s.trim()).filter(Boolean)
    : DEFAULT_RETROFIT_TYPES;

  const spinner = jsonMode ? null : ora(`Retrieving ${metadataTypes.length} type(s) from ${source}…`).start();
  let failedBatches = 0;
  let unlisted = null;
  try {
    const inventory = await fetchOrgInventory(source, config, { metadataTypes, onUnlisted: (u) => { unlisted = u; } });
    // Nothing is known about the source org then: that is no "nothing to retrofit" either.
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
      onProgress: ({ retrieved: r, total: t }) => {
        if (spinner) spinner.text = `Retrieving from ${source}… ${r}/${t}`;
      },
    });
    result.retrieved = res.retrieved;
    // Why batches of the retrieve failed, in the words of the retrieve.
    const reasons = (res.errors ?? []).map((e) => String(e?.error ?? e));
    failedBatches = reasons.length;
    if (failedBatches) result.retrieveErrors = reasons;
    const showReasons = () => {
      if (!failedBatches || jsonMode) return;
      print.warning(`${failedBatches} batch(es) had errors:`);
      reasons.slice(0, MAX_REASONS_SHOWN).forEach((reason) => print.warning(`  ${reason}`));
      if (failedBatches > MAX_REASONS_SHOWN) print.warning(`  … +${failedBatches - MAX_REASONS_SHOWN} more (all of them with --json)`);
    };
    // Nothing came back although there was something to get: that is no "nothing to retrofit".
    if (failedBatches && !res.retrieved) {
      spinner?.stop();
      showReasons();
      throw new Error(`Nothing could be retrieved from ${source}: ${reasons[0]}`);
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

  const changed = await gitChangedFiles(projectRoot);
  result.changed = changed.length;
  if (changed.length === 0) {
    if (failedBatches || unlisted) print.warning('No changes in what was retrieved; the rest could not be compared.');
    else print.success('Nothing to retrofit — source matches local source.');
    return;
  }
  print.info(`${changed.length} changed file(s) after retrieve.`);

  if (!willCommit) {
    print.info('Review the changes, then commit and deploy manually (--no-commit).');
    return;
  }

  const msg = options.commitMsg || `chore: retrofit metadata from ${source}`;
  // Stage only the metadata source dirs (computed above) — never `git add -A`.
  // Combined with the pre-retrieve clean-tree guard, the commit contains exactly
  // what this retrieve produced.
  await execa('git', ['add', '--', ...stagePaths], { cwd: projectRoot });
  await execa('git', ['commit', '-m', msg], { cwd: projectRoot });
  result.committed = true;
  print.success(`Committed retrofit: ${msg}`);

  if (!willDeploy) {
    print.info('Committed; skipping deploy (--no-deploy).');
    return;
  }

  // Deploy the just-committed delta to the target via the smart-deploy path.
  // Defaults to validate-only; pass --execute for a real deploy.
  // Heads-up when source and target run different Salesforce releases —
  // retrofitting from a preview org into a GA target (or vice-versa) can carry
  // metadata the other release won't accept. Best-effort, never fatal.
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
    dryRun: !options.execute,
    skipPreflight: options.skipPreflight,
    agent: jsonMode,
    json: jsonMode,
  }, { warnings });
  result.deploy = deploy;
  result.deployed = !!options.execute && !!deploy?.ok && !deploy.noChanges;
  // Without --json runSmartDeploy has printed the failure and set the exit code.
  if (jsonMode && !deploy?.ok) {
    throw new Error(`The retrofit is committed, but its ${options.execute ? 'deploy' : 'validation'} failed: ${deploy?.failure ?? 'no reason was given'}`);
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
    // process.exitCode is set when the deploy failed, and is then its exit code.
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
    .option('--execute', 'Perform a real deploy to the target (default is validate-only)')
    .option('--skip-preflight', 'Skip preflight checks before deploying')
    .option('--json', 'Emit the result as one JSON envelope on stdout')
    .action((options) => runRetrofit(options));
}

export { runRetrofit, DEFAULT_RETROFIT_TYPES };
