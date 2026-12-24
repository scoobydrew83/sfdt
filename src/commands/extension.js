/**
 * `sfdt extension` — the CLI side of the SFDT for Salesforce Chrome extension.
 *
 * The extension reaches this CLI through the localhost bridge that `sfdt ui`
 * serves. The Chrome native messaging host was a fallback for when that is not
 * running; it is deprecated, and only a custom build of the extension with the
 * `nativeMessaging` permission can use it.
 *
 * Subcommands:
 *   stats           Show the telemetry snapshot the extension pushed.
 *   status          Report which browsers have the native host installed and
 *                   where each one points.
 *   uninstall-host  Remove the native host's manifest and registry keys.
 *   install-host    Deprecated: register the native host with a browser.
 *
 * Everything but install-host works without host/ (src/lib/native-host.js).
 */

import chalk from 'chalk';
import fs from 'fs-extra';
import path from 'path';
import { fileURLToPath } from 'url';
import { installNativeHost, uninstallNativeHost, nativeHostStatus } from '../lib/native-host.js';
import { DEPRECATION_NOTICES } from '../lib/deprecations.js';
import { getConfigDir, loadConfig } from '../lib/config.js';
import { resolveExitCode } from '../lib/exit-codes.js';
import { emitJson, emitJsonError } from '../lib/output.js';

const BROWSER_CHOICES = ['chrome', 'edge', 'brave', 'chromium', 'vivaldi', 'all'];

/** The installed @sfdt/cli version, for the host-config record (best-effort). */
async function cliVersion() {
  try {
    const pkgPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'package.json');
    return (await fs.readJson(pkgPath)).version ?? null;
  } catch {
    return null;
  }
}

// Chrome assigns extension IDs as exactly 32 chars from [a-p]
// (a base-16 mapping of the public-key SHA-256 hash). Validate at parse time
// so a typo or pasted URL produces a clear error before any installer or
// registry-write code runs.
const EXTENSION_ID_RE = /^[a-p]{32}$/;

export function registerExtensionCommand(program) {
  const extension = program
    .command('extension')
    .description('Chrome extension: telemetry snapshot, and status and removal of the deprecated native messaging host');

  extension
    .command('install-host')
    .description('Deprecated: install the Chrome native messaging host manifest (the extension connects through `sfdt ui`)')
    .requiredOption(
      '--extension-id <id>',
      'The Chrome extension ID (32 lowercase letters a–p; find it at chrome://extensions with Developer Mode on)',
    )
    .option(
      '--browser <browser>',
      `Browser to register with — one of ${BROWSER_CHOICES.join(', ')} (default: chrome)`,
      'chrome',
    )
    .option(
      '--project-root <path>',
      'Salesforce project root to record for the host (default: the current project). ' +
        'The host reads this to serve the read-only kinds (drift/scan/compare/org-health).',
    )
    .option('--json', 'Emit the result as JSON')
    .action(async (options) => {
      const jsonMode = !!options.json;
      const warnings = [DEPRECATION_NOTICES.extensionInstallHost];
      process.stderr.write(`${DEPRECATION_NOTICES.extensionInstallHost}\n`);
      try {
        if (!BROWSER_CHOICES.includes(options.browser)) {
          throw new Error(
            `--browser must be one of: ${BROWSER_CHOICES.join(', ')}. Got: ${options.browser}`,
          );
        }
        if (typeof options.extensionId !== 'string' || !EXTENSION_ID_RE.test(options.extensionId)) {
          throw new Error(
            `--extension-id must be 32 lowercase letters a–p (Chrome extension IDs are base-16 → a-p). Got: ${options.extensionId}`,
          );
        }
        // Record the project context so the host can find logs/ + .sfdt/config.json.
        // Explicit flag wins; otherwise discover the current project (best-effort —
        // install-host may be run outside a project, which is still valid). When
        // config loads, pass its resolved configDir/logDir so a custom
        // config.logDir is persisted; with only --project-root the installer
        // derives the defaults (<root>/.sfdt, <root>/logs).
        let projectRoot = options.projectRoot;
        let configDir;
        let logDir;
        if (!projectRoot) {
          try {
            const config = await loadConfig();
            projectRoot = config._projectRoot;
            configDir = config._configDir;
            logDir = config.logDir;
          } catch {
            projectRoot = undefined;
          }
        }
        const result = await installNativeHost({
          extensionId: options.extensionId,
          browser: options.browser,
          projectRoot,
          configDir,
          logDir,
          cliVersion: await cliVersion(),
        });
        if (!result.ok) {
          if (jsonMode) {
            emitJson(result, { warnings });
          } else {
            console.error(chalk.red(`Install failed: ${result.error}`));
          }
          process.exitCode = 1;
          return;
        }
        if (jsonMode) {
          emitJson(result, { warnings });
          return;
        }
        console.log(chalk.green(`\nInstalled native host on ${result.platform}.`));
        console.log(chalk.dim(`Host launcher: ${result.hostPath}`));
        if (result.projectRoot) {
          console.log(chalk.dim(`Project root recorded: ${result.projectRoot}`));
        } else {
          console.log(
            chalk.yellow(
              '• No project recorded — run this from your Salesforce project (or pass --project-root) ' +
                'so the host can serve drift/scan/compare/org-health.',
            ),
          );
        }
        for (const r of result.results) {
          if (r.ok) {
            console.log(`  ${chalk.green('✓')} ${r.browser}  ${chalk.dim(r.manifestPath)}`);
          } else {
            console.log(`  ${chalk.yellow('•')} ${r.browser}  ${chalk.dim(r.error)}`);
          }
        }
      } catch (err) {
        if (jsonMode) {
          emitJsonError(err, { warnings });
        } else {
          console.error(chalk.red(`extension install-host failed: ${err.message}`));
          process.exitCode = resolveExitCode(err);
        }
      }
    });

  extension
    .command('uninstall-host')
    .description('Remove the deprecated native messaging host (manifest and registry keys) from one or all browsers')
    .option(
      '--browser <browser>',
      `Browser to remove — one of ${BROWSER_CHOICES.join(', ')} (default: all)`,
      'all',
    )
    .option('--json', 'Emit the result as JSON')
    .action(async (options) => {
      const jsonMode = !!options.json;
      try {
        if (!BROWSER_CHOICES.includes(options.browser)) {
          throw new Error(
            `--browser must be one of: ${BROWSER_CHOICES.join(', ')}. Got: ${options.browser}`,
          );
        }
        const result = await uninstallNativeHost({ browser: options.browser });
        if (jsonMode) {
          emitJson(result);
          return;
        }
        console.log(chalk.bold(`\nUninstalled native host on ${result.platform}:`));
        for (const r of result.results) {
          if (r.removed) {
            console.log(`  ${chalk.green('✓')} ${r.browser}  ${chalk.dim(r.manifestPath ?? r.registryKey)}`);
          } else {
            console.log(`  ${chalk.dim('—')} ${r.browser}  ${chalk.dim(r.reason ?? 'nothing to remove')}`);
          }
        }
      } catch (err) {
        if (jsonMode) {
          emitJsonError(err);
        } else {
          console.error(chalk.red(`extension uninstall-host failed: ${err.message}`));
          process.exitCode = resolveExitCode(err);
        }
      }
    });

  extension
    .command('stats')
    .description(
      'Show the latest telemetry snapshot the extension pushed to .sfdt/telemetry-snapshot.json',
    )
    .option('--json', 'Emit the result as JSON')
    .option('--limit <n>', 'Cap the number of features shown (default: 10)', '10')
    .action(async (options) => {
      const jsonMode = !!options.json;
      try {
        const file = path.join(getConfigDir(), 'telemetry-snapshot.json');
        if (!(await fs.pathExists(file))) {
          const msg =
            'No telemetry snapshot has been pushed yet. Open the extension options page (with Telemetry enabled) and refresh once to populate it.';
          if (jsonMode) {
            emitJson({ ok: false, file, error: msg });
          } else {
            console.log(chalk.dim(msg));
            console.log(chalk.dim(`(would read from: ${file})`));
          }
          process.exitCode = 1;
          return;
        }
        const snapshot = await fs.readJson(file);
        if (jsonMode) {
          emitJson({ ok: true, file, ...snapshot });
          return;
        }
        const limit = Math.max(1, Number(options.limit) || 10);
        const ids = Object.keys(snapshot.counters ?? {}).sort(
          (a, b) =>
            (snapshot.counters[b]?.activated ?? 0) - (snapshot.counters[a]?.activated ?? 0),
        );
        console.log(chalk.bold(`\nExtension telemetry — ${snapshot.monthKey ?? 'unknown month'}`));
        if (snapshot.writtenAt) {
          console.log(chalk.dim(`(snapshot written at ${snapshot.writtenAt})`));
        }
        if (ids.length === 0) {
          console.log(chalk.dim('\nNo features have fired yet this month.\n'));
          return;
        }
        console.log('');
        const idWidth = Math.min(40, Math.max(...ids.map((id) => id.length), 12));
        console.log(
          `  ${'feature'.padEnd(idWidth)}  ${'activated'.padStart(10)}  ${'errored'.padStart(8)}  ${'disabled.remote'.padStart(16)}`,
        );
        console.log(`  ${'-'.repeat(idWidth)}  ${'-'.repeat(10)}  ${'-'.repeat(8)}  ${'-'.repeat(16)}`);
        for (const id of ids.slice(0, limit)) {
          const c = snapshot.counters[id] ?? {};
          console.log(
            `  ${id.padEnd(idWidth)}  ${String(c.activated ?? 0).padStart(10)}  ${String(c.errored ?? 0).padStart(8)}  ${String(c.disabled_remote ?? 0).padStart(16)}`,
          );
        }
        if (ids.length > limit) {
          console.log(chalk.dim(`\n(${ids.length - limit} more — use --limit to see)`));
        }
        console.log('');
      } catch (err) {
        if (jsonMode) {
          emitJsonError(err);
        } else {
          console.error(chalk.red(`extension stats failed: ${err.message}`));
          process.exitCode = resolveExitCode(err);
        }
      }
    });

  extension
    .command('status')
    .description('Report which browsers have the deprecated native messaging host installed')
    .option('--json', 'Emit the result as JSON')
    .action(async (options) => {
      try {
        const status = await nativeHostStatus();
        if (options.json) {
          emitJson(status);
          return;
        }
        console.log(chalk.bold(`\nNative host status — ${status.platform}\n`));
        for (const b of status.browsers) {
          const marker = b.installed ? chalk.green('✓') : chalk.dim('—');
          console.log(`  ${marker} ${b.browser.padEnd(10)} ${b.installed ? chalk.dim(b.manifestPath) : chalk.dim('not installed')}`);
          if (b.installed && b.hostPath) {
            console.log(`    ${chalk.dim(`launcher: ${b.hostPath}`)}`);
          }
        }
      } catch (err) {
        console.error(chalk.red(`extension status failed: ${err.message}`));
        process.exitCode = resolveExitCode(err);
      }
    });
}
