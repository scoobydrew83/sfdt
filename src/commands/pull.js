import path from 'path';
import chalk from 'chalk';
import ora from 'ora';
import inquirer from 'inquirer';
import { execa } from '../lib/exec.js';
import { loadConfig } from '../lib/config.js';
import { fetchOrgInventory } from '../lib/org-inventory.js';
import { initCache, getDelta, updateCache, getCacheStatus } from '../lib/pull-cache.js';
import { failedBatches, parallelRetrieve } from '../lib/parallel-retrieve.js';
import { buildSourceDirArgs } from '../lib/source-dirs.js';
import { buildRetrieveArgs, runRetrieveJson } from '../lib/retrieve-runner.js';
import { wholeFileOf } from '../lib/shared-metadata-files.js';
import {
  whyCache, previewTrackedPull, runTrackedPull, uncommittedFilesOf, withEveryFile,
  trackedWayLine, cacheWayLine, conflictLines, uncommittedLines,
} from '../lib/tracked-pull.js';
import { orgTracksSource } from '../lib/source-tracking.js';
import { print, emitJson, emitJsonError } from '../lib/output.js';
import { resolveExitCode } from '../lib/exit-codes.js';

export function registerPullCommand(program) {
  program
    .command('pull')
    .description('Pull metadata changes from the default org, or named metadata from any org')
    .option('--dry-run', 'show what would be retrieved without retrieving')
    .option('--full', 'force full retrieve and rebuild cache')
    .option('--status', 'show cache status and exit')
    .option('--org <alias>', 'With --metadata or --manifest: org to retrieve from (default: config.defaultOrg)')
    .option('--metadata <Type[:Name]>', 'Repeatable. Retrieve this metadata, without the cache; a workflow alert or similar part comes with its whole file', (value, previous) => [...(previous ?? []), value])
    .option('--manifest <file>', 'Retrieve exactly the metadata of this package.xml, without the cache')
    .option('--agent <Name[#version]>', 'Retrieve an agent, without the cache: its AiAgentDefinition, its versions (or the one named) and their committed AiAuthoringBundles')
    .option('--json', 'Emit structured JSON to stdout (with --metadata, --manifest or --agent)')
    .action(async (options) => {
      try {
        if (options.json || options.org || options.metadata || options.manifest || options.agent) {
          await runNamedPull(options);
          return;
        }
        await runPull(options);
      } catch (err) {
        if (options.json) {
          emitJsonError(err, { data: err.data, exitCode: err.exitCode });
          return;
        }
        print.error(`Pull failed: ${err.message}`);
        process.exitCode = resolveExitCode(err);
      }
    });
}

/** `--metadata` / `--manifest`: one plain retrieve, which neither reads nor updates the cache. */
async function runNamedPull(options) {
  const mode = ['dryRun', 'full', 'status'].find((name) => options[name]);
  if (mode) throw new Error(`--${mode === 'dryRun' ? 'dry-run' : mode} cannot be combined with --metadata, --manifest, --agent, --org or --json.`);
  const config = await loadConfig();
  const org = options.org ?? config.defaultOrg;
  const selection = { metadata: options.metadata, manifest: options.manifest ? path.resolve(options.manifest) : undefined, agent: options.agent };
  if (options.json) {
    emitJson(await runRetrieveJson(selection, { org, projectRoot: config._projectRoot }));
    return;
  }
  await execa('sf', buildRetrieveArgs(selection, org), { stdio: 'inherit', cwd: config._projectRoot });
}

async function runPull(options) {
  const config = await loadConfig();
  const { _projectRoot: projectRoot, _configDir: configDir, defaultOrg: orgAlias } = config;

  if (!orgAlias) throw new Error('No defaultOrg in .sfdt/config.json — run sfdt init first.');

  const cacheDir = path.join(configDir, 'cache');

  if (options.status) {
    const db = initCache(cacheDir, orgAlias);
    const status = getCacheStatus(db, orgAlias);
    db.close();
    const usesTracking = (await orgTracksSource(orgAlias)) === true && (await whyCache(config, orgAlias)) === null;
    if (usesTracking) console.log(chalk.cyan(`sfdt pull uses the source tracking of ${orgAlias}, and this cache only with --full.`));
    if (!status.lastSync) {
      if (!usesTracking) console.log(chalk.yellow('No cache — run sfdt pull to initialize'));
    } else {
      console.log(chalk.green(`Cache: ${status.componentCount} components, last sync ${status.lastSync}`));
    }
    return;
  }

  if (config.pullCache?.enabled === false) {
    const spinner = ora('Retrieving all metadata...').start();
    try {
      const sourceDirArgs = buildSourceDirArgs(config);
      await execa('sf', ['project', 'retrieve', 'start', ...sourceDirArgs, '--target-org', orgAlias], { stdio: 'inherit', cwd: projectRoot });
      spinner.succeed('Retrieve complete (cache disabled)');
    } catch (err) {
      spinner.fail('Retrieve failed');
      throw err;
    }
    return;
  }

  const run = { projectRoot, cacheDir, orgAlias, dryRun: options.dryRun };
  if (options.full) {
    await pullChanges(config, { ...run, full: true });
    return;
  }

  const nonInteractive = process.env.SFDT_NON_INTERACTIVE === 'true' || !process.stdin.isTTY;
  if (nonInteractive) {
    await pullChanges(config, run);
    return;
  }

  const pullGroups = config.pullConfig?.pullGroups ?? {};
  const groupChoices = Object.entries(pullGroups).map(([key, g]) => ({
    name: g.description ?? key,
    value: `group:${key}`,
  }));

  const choices = [
    { name: 'Pull changes (smart delta)', value: 'smart' },
    { name: 'Pull all changes (full retrieve)', value: 'full' },
    { name: 'Preview changes only', value: 'preview' },
    { name: 'Retrieve the package directories (no cache)', value: 'source-dirs' },
    { name: 'Reset local source tracking', value: 'reset' },
    { name: 'Pull standard profiles only', value: 'profiles' },
    ...groupChoices,
  ];

  const { action } = await inquirer.prompt([{ type: 'select', name: 'action', message: 'Select pull action:', choices }]);

  switch (action) {
    case 'smart':
      await pullChanges(config, run);
      break;
    case 'full':
      await pullChanges(config, { ...run, full: true });
      break;
    case 'preview':
      // GUARD(test: test/commands/pull.test.js::U017: calls sf project retrieve preview with flags the installed CLI accepts): sf retrieve preview has no --source-dir
      await execa('sf', ['project', 'retrieve', 'preview', '--target-org', orgAlias], { stdio: 'inherit', cwd: projectRoot });
      break;
    case 'source-dirs':
      await execa('sf', ['project', 'retrieve', 'start', ...buildSourceDirArgs(config), '--target-org', orgAlias], { stdio: 'inherit', cwd: projectRoot });
      break;
    case 'reset':
      await execa('sf', ['project', 'reset', 'tracking', '--no-prompt', '--target-org', orgAlias], { stdio: 'inherit', cwd: projectRoot });
      break;
    case 'profiles':
      await pullProfiles(projectRoot, orgAlias);
      break;
    default:
      if (action.startsWith('group:')) {
        await pullGroup(config, projectRoot, orgAlias, action.slice(6));
      }
  }
}

async function pullChanges(config, run) {
  const { orgAlias, full = false } = run;
  let why = await whyCache(config, orgAlias, { full });
  if (!why && !(await pullWithTracking(config, run))) why = `${orgAlias} has no source tracking`;
  if (!why) return;
  print.info(cacheWayLine(why));
  await smartPull(config, run);
}

/** @returns {Promise<boolean>} false when the org turned out to have no source tracking: nothing was done */
async function pullWithTracking(config, { projectRoot, cacheDir, orgAlias, dryRun = false }) {
  if (dryRun) {
    const preview = await previewTrackedPull(orgAlias, { cwd: projectRoot });
    if (!preview.tracked) return false;
    print.info(trackedWayLine(orgAlias));
    if (preview.changes.length === 0) print.info(`Nothing to pull: ${orgAlias} has no changes since the last retrieve or deploy of this project.`);
    else {
      print.info(`${preview.changes.length} change(s) in ${orgAlias} to pull:`);
      preview.changes.forEach((c) => print.info(`  ${c.state} ${c.type} ${c.fullName}${c.state === 'Deleted' ? ' (the pull deletes its local files)' : ''}`));
    }
    if (preview.conflicts.length > 0) conflictLines(orgAlias, await withEveryFile(config, preview.conflicts), { preview: true }).forEach((line) => print.warning(line));
    return true;
  }

  const spinner = ora(`Retrieving what changed in ${orgAlias}...`).start();
  let outcome;
  try {
    outcome = await runTrackedPull(config, orgAlias, { cwd: projectRoot, cacheDir });
  } catch (err) {
    spinner.fail('Retrieve failed');
    throw err;
  }
  spinner.stop();
  if (!outcome.tracked) return false;
  const [way, result, ...rest] = outcome.lines;
  print.info(way);
  if (!outcome.ok) {
    [result, ...rest].forEach((line) => print.warning(line));
    throw new Error(`The pull from ${orgAlias} stopped; nothing was retrieved.`);
  }
  print.success(result);
  rest.forEach((line) => print.info(line));
  return true;
}

async function smartPull(config, { projectRoot, cacheDir, orgAlias, full = false, dryRun = false }) {
  const spinner = ora('Fetching org inventory...').start();
  let freshInventory;
  let unlisted = null;
  try {
    const metadataTypes = Array.isArray(config.pullConfig?.metadataTypes) && config.pullConfig.metadataTypes.length > 0
      ? config.pullConfig.metadataTypes
      : null;
    freshInventory = await fetchOrgInventory(orgAlias, null, { withDates: true, metadataTypes, onUnlisted: (u) => { unlisted = u; } });
    const total = [...freshInventory.values()].reduce((n, m) => n + m.size, 0);
    spinner.succeed(`Fetched ${total} components from org`);
    if (unlisted) print.warning(`The pull is incomplete: ${unlisted.message}.`);
  } catch (err) {
    spinner.fail('Failed to fetch org inventory');
    throw err;
  }

  const db = initCache(cacheDir, orgAlias);
  try {
    const delta = full ? inventoryToDelta(freshInventory) : getDelta(db, freshInventory);
    const deltaCount = [...delta.values()].reduce((n, s) => n + s.size, 0);

    if (deltaCount === 0 && !full) {
      console.log(chalk.green(unlisted ? 'Nothing to pull in what could be listed' : 'Nothing to pull — org is up to date'));
      return;
    }

    console.log(chalk.cyan(`${deltaCount} component(s) to retrieve`));

    if (dryRun) {
      for (const [type, names] of delta) {
        for (const name of names) console.log(`  ${type}:${name}`);
      }
      return;
    }

    const uncommitted = await uncommittedFilesOf(config, delta);
    if (uncommitted?.length > 0) {
      uncommittedLines(uncommitted).forEach((line) => print.warning(line));
      throw new Error('The pull would overwrite uncommitted changes; nothing was retrieved.');
    }

    const progressSpinner = ora('Retrieving changes...').start();
    const result = await parallelRetrieve(delta, config, {
      targetOrg: orgAlias,
      cwd: projectRoot,
      onProgress: ({ retrieved, total }) => { progressSpinner.text = `Retrieving... ${retrieved}/${total}`; },
    });
    const failed = failedBatches(result).length;
    progressSpinner[failed ? 'fail' : 'succeed'](`Retrieved ${result.retrieved}/${result.total} component(s)`);

    if (result.errors.length > 0) {
      console.error(chalk.yellow(`${result.errors.length} batch(es) had errors:`));
      result.errors.forEach((e) => console.error(chalk.red(`  ${e.error}`)));
    }

    if (result.retrieved > 0) {
      // GUARD(test: test/commands/pull.test.js::U016: a delta pull upserts the retrieved rows and prunes only against the full): partial failure must cache only what was retrieved
      const successSet = new Set(result.successfulMembers);
      const successInventory = new Map();
      for (const [type, members] of freshInventory) {
        const filtered = new Map();
        for (const [name, meta] of members) {
          if (successSet.has(`${type}:${name}`)) filtered.set(name, meta);
        }
        if (filtered.size > 0) successInventory.set(type, filtered);
      }
      updateCache(db, successInventory, { fullInventory: freshInventory });
      if (result.errors.length === 0) {
        print.success('Cache updated');
      } else {
        print.success(`Cache updated for ${result.retrieved} successfully retrieved component(s)`);
      }
    }
    if (failed) throw new Error(`Retrieved ${result.retrieved} of ${result.total} component(s); ${failed} batch(es) failed.`);
  } finally {
    db.close();
  }
}

function inventoryToDelta(inventory) {
  const delta = new Map();
  for (const [type, members] of inventory) {
    delta.set(type, new Set(members.keys()));
  }
  return delta;
}

async function pullProfiles(projectRoot, orgAlias) {
  await execa('sf', ['project', 'retrieve', 'start', '--metadata', 'Profile', '--target-org', orgAlias], { stdio: 'inherit', cwd: projectRoot });
}

async function pullGroup(config, projectRoot, orgAlias, groupKey) {
  const group = config.pullConfig?.pullGroups?.[groupKey];
  if (!group) throw new Error(`Pull group "${groupKey}" not found in pullConfig`);
  const typeArgs = [...new Set((group.metadata ?? []).map(wholeFileOf))].flatMap((t) => ['--metadata', t]);
  await execa('sf', ['project', 'retrieve', 'start', ...typeArgs, '--target-org', orgAlias], { stdio: 'inherit', cwd: projectRoot });
}
