import { readFileSync } from 'fs';
import { fileURLToPath } from 'url';
import path from 'path';
import { execa } from '../lib/exec.js';
import inquirer from 'inquirer';
import { print, createSpinner } from '../lib/output.js';
import { fetchLatestVersion, isUpdateAvailable } from '../lib/update-checker.js';
import { detectInstallRoute, updateInstructions } from '../lib/install-route.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const pkg = JSON.parse(readFileSync(path.resolve(__dirname, '..', '..', 'package.json'), 'utf-8'));

export function registerUpdateCommand(program) {
  program
    .command('update')
    .description('Update sfdt to the latest version (npm install; prints the sf plugin or Docker image step for those installs)')
    .option('--force', 'Skip confirmation prompt')
    .action(async (options) => {
      try {
        const spinner = createSpinner('Checking for updates…').start();
        const latestVersion = await fetchLatestVersion();
        spinner.stop();

        const current = pkg.version;

        // GUARD(test: test/commands/update.test.js::does not offer a downgrade when the installed version is ahead of npm): offering an older version downgrades silently
        if (!isUpdateAvailable(latestVersion, current)) {
          print.success(`sfdt is up to date (v${current})`);
          return;
        }

        print.info(`Current version: v${current}`);
        print.info(`Latest version:  v${latestVersion}`);

        // GUARD(test: test/commands/update.test.js::U188: as the sf plugin, prints sf plugins update and never runs a global npm): global npm install adds an unused second copy
        const manual = updateInstructions(detectInstallRoute(), latestVersion);
        if (manual) {
          for (const line of manual.lines) print.info(line);
          return;
        }

        if (!options.force) {
          const { confirm } = await inquirer.prompt([
            {
              type: 'confirm',
              name: 'confirm',
              message: `Update sfdt from v${current} to v${latestVersion}?`,
              default: true,
            },
          ]);

          if (!confirm) {
            print.info('Cancelled.');
            return;
          }
        }

        const installSpinner = createSpinner('Installing…').start();
        installSpinner.stop();
        await execa('npm', ['install', '--global', '@sfdt/cli@latest'], { stdio: 'inherit' });

        print.success(`sfdt updated to v${latestVersion}`);
      } catch (err) {
        print.error(`Update failed: ${err.message}`);
        if (err.exitCode !== undefined) {
          print.info(
            'Common causes: no network access, or missing permission to write global npm packages. ' +
            'Retry manually with: npm install --global @sfdt/cli@latest',
          );
        }
        process.exitCode = 1;
      }
    });
}
