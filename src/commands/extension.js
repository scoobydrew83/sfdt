/**
 * `sfdt extension` — the CLI side of the SFDT for Salesforce Chrome extension.
 *
 * The extension reaches this CLI through the localhost bridge that `sfdt ui`
 * serves.
 *
 * Subcommands:
 *   stats           Show the telemetry snapshot the extension pushed.
 *   status          Report which browsers still have the native messaging host
 *                   that older versions of sfdt could install.
 *   uninstall-host  Remove that host's manifest and registry keys.
 */

import chalk from 'chalk';
import fs from 'fs-extra';
import path from 'path';
import { LEFTOVER_HOST_ADVICE, uninstallNativeHost, nativeHostStatus } from '../lib/native-host.js';
import { getConfigDir } from '../lib/config.js';
import { resolveExitCode } from '../lib/exit-codes.js';
import { emitJson, emitJsonError } from '../lib/output.js';

const BROWSER_CHOICES = ['chrome', 'edge', 'brave', 'chromium', 'vivaldi', 'all'];

export function registerExtensionCommand(program) {
  const extension = program
    .command('extension')
    .description('Chrome extension: telemetry snapshot, and removal of the native messaging host that older versions installed');

  extension
    .command('uninstall-host')
    .description('Remove the native messaging host that an older version installed (manifest and registry keys) from one or all browsers')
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
    .description('Report which browsers still have the native messaging host that an older version installed')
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
        if (status.browsers.some((b) => b.installed)) console.log(`\n${LEFTOVER_HOST_ADVICE}`);
      } catch (err) {
        console.error(chalk.red(`extension status failed: ${err.message}`));
        process.exitCode = resolveExitCode(err);
      }
    });
}
