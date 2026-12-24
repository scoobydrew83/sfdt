import inquirer from 'inquirer';
import { execa } from 'execa';
import { isAiAvailable, aiUnavailableMessage, runAiPrompt } from './ai.js';
import { print } from './output.js';

/**
 * The questions `sfdt release` asks on a terminal, in the shape the release
 * engine (release-manifest.js) takes them, and the fixed answers of a run that
 * can ask nobody (`--yes`, `--no-commit`, `--json`, no terminal).
 */

/**
 * The answers of a run that asks nothing. A question that has no safe answer
 * is left out, so the engine stops the run there: a release with no changes,
 * and (never a question) a changed file with no metadata type.
 *
 * @returns {object} `prompts` for generateReleaseManifest
 */
export function createUnattendedReleaseAnswers() {
  return {
    // The next version after the newest release, when there is one to count from.
    async askVersion({ suggested }) {
      if (!suggested) {
        throw new Error('No release version given and none can be suggested. Name one: sfdt release <version>');
      }
      return suggested;
    },
    // A run that commits has already refused a tree with pending changes
    // (release-runner.js); one that only writes files may run on top of them.
    async confirmDirtyTree() {
      return true;
    },
    // On a work branch: where it left main. With no release tag: the whole source.
    async chooseBaseline({ latestTag }) {
      return { kind: latestTag ? 'divergence' : 'all' };
    },
    async confirmChangelogMove() {
      return true;
    },
  };
}

/**
 * @param {object} config - Loaded sfdt config
 * @returns {object} `prompts` for generateReleaseManifest
 */
export function createReleasePrompts(config) {
  const cwd = config._projectRoot;
  const sourcePath = config.defaultSourcePath || 'force-app/main/default';

  return {
    async askVersion({ suggested }) {
      const { version } = await inquirer.prompt([
        {
          type: 'input',
          name: 'version',
          message: suggested ? 'Release version:' : 'Enter release version (e.g., 0.1.0):',
          ...(suggested ? { default: suggested } : {}),
        },
      ]);
      return String(version ?? '').trim();
    },

    async confirmDirtyTree() {
      const status = await execa('git', ['status', '--short'], { cwd, reject: false });
      if (status.stdout) console.error(status.stdout);
      const { proceed } = await inquirer.prompt([
        { type: 'confirm', name: 'proceed', message: 'Continue anyway?', default: false },
      ]);
      return proceed;
    },

    async chooseBaseline({ branch, latestTag, options }) {
      const labels = {
        divergence: latestTag ? 'Branch divergence from main (recommended)' : 'Branch divergence from main',
        tag: `Previous release tag (${latestTag})`,
        main: 'main branch',
        commit: 'Specific commit',
        all: `Include all ${sourcePath}/`,
      };
      if (latestTag) print.warning(`On branch: ${branch} (latest tag: ${latestTag})`);
      else print.warning('No previous release tag found (first release)');
      const { kind } = await inquirer.prompt([
        {
          type: 'list',
          name: 'kind',
          message: 'Compare against:',
          choices: options.map((value) => ({ name: labels[value], value })),
        },
      ]);
      if (kind !== 'commit') return { kind };
      const { commit } = await inquirer.prompt([{ type: 'input', name: 'commit', message: 'Enter commit SHA:' }]);
      return { kind, commit: String(commit ?? '').trim() };
    },

    async confirmNoChanges() {
      const { proceed } = await inquirer.prompt([
        { type: 'confirm', name: 'proceed', message: 'Continue anyway?', default: false },
      ]);
      return proceed;
    },

    async confirmChangelogMove({ version, date }) {
      for (;;) {
        const { choice } = await inquirer.prompt([
          {
            type: 'list',
            name: 'choice',
            message: `Move [Unreleased] -> [${version}]?`,
            choices: [
              { name: 'Yes - auto-generate version section', value: 'yes' },
              { name: "No - I'll update manually", value: 'no' },
              { name: 'Preview changes first', value: 'preview' },
            ],
          },
        ]);
        if (choice !== 'preview') return choice === 'yes';
        print.info('Preview of changes:');
        print.step('Before: ## [Unreleased]');
        print.step('After:  ## [Unreleased] (empty)');
        print.step(`        ## [${version}] - ${date}`);
      }
    },

    async confirmAiChangelogUpdate({ changelogFile }) {
      const { update } = await inquirer.prompt([
        { type: 'confirm', name: 'update', message: `Would you like to update ${changelogFile} now?`, default: false },
      ]);
      return update;
    },

    // What the script did with `sfdt ai prompt "<text>"`.
    async updateChangelogWithAi({ prompt }) {
      if (!(await isAiAvailable(config))) {
        print.warning(aiUnavailableMessage(config));
        return;
      }
      print.step('Running AI to update changelog...');
      await runAiPrompt(prompt, { config, aiEnabled: true, interactive: true });
    },
  };
}
