import path from 'path';
import fs from 'fs-extra';
import ora from 'ora';
import chalk from 'chalk';
import { describeFinding } from '@sfdt/flow-core';
import { loadConfig } from '../lib/config.js';
import { runMonitor, runBackup, CHECK_IDS, MONITOR_DEFAULTS, loadRecordCountsBaseline } from '../lib/monitor-runner.js';
import { runRecordedBackup, describeChanges, notifyOfBackup } from '../lib/org-backup.js';
import { resolveExitCode } from '../lib/exit-codes.js';
import { dispatchSnapshot } from '../lib/notifier.js';
import { runCiInit } from './ci.js';
import { emitJson, emitJsonError } from '../lib/output.js';
import { archiveSnapshot } from '../lib/log-writer.js';
import { recordRun } from '../lib/run-history.js';
import { maxStatus } from '../lib/check-status.js';
import { getOrgId } from '../lib/org-session.js';
import { assertOwnFile } from '../lib/safe-path.js';

const STATUS_COLOR = {
  ok: chalk.green,
  warn: chalk.yellow,
  fail: chalk.red,
  error: chalk.red,
};

export function buildMonitorParams(config) {
  const m = config.monitoring ?? {};
  return {
    limits: { warnThreshold: m.limitWarnThreshold ?? MONITOR_DEFAULTS.limitWarnThreshold },
    errors: { lookbackDays: m.errorLookbackDays ?? MONITOR_DEFAULTS.errorLookbackDays },
    health: { minScore: m.healthMinScore ?? MONITOR_DEFAULTS.healthMinScore },
    'org-info': { trialWarnDays: m.orgInfoTrialWarnDays ?? MONITOR_DEFAULTS.orgInfoTrialWarnDays },
    'deploy-history': { lookback: m.deployHistoryLookback ?? MONITOR_DEFAULTS.deployHistoryLookback },
    'deprecated-api': { lookbackDays: m.deprecatedApiLookbackDays ?? MONITOR_DEFAULTS.deprecatedApiLookbackDays },
    'record-counts': {
      warnPercent: m.recordGrowthWarnPercent ?? MONITOR_DEFAULTS.recordGrowthWarnPercent,
      minRecords: m.recordGrowthMinRecords ?? MONITOR_DEFAULTS.recordGrowthMinRecords,
    },
  };
}

async function executeMonitor(checks, options, { backup = false } = {}) {
  const jsonMode = !!options.json;
  try {
    const config = await loadConfig();
    const orgAlias = options.org ?? config.defaultOrg;
    if (!orgAlias) {
      throw new Error('No org specified — pass --org <alias> or set defaultOrg in .sfdt/config.json');
    }
    const logDir = config.logDir ?? path.join(config._projectRoot, 'logs');
    const outPath = path.join(logDir, 'monitor-latest.json');

    const spinner = jsonMode ? null : ora(`Monitoring ${orgAlias}…`).start();
    let snapshot;
    try {
      // GUARD(test: test/commands/monitor.test.js::G12: passes the previous snapshot's record counts for the same org to the): record growth must not compare two orgs
      const orgId = await getOrgId(orgAlias);
      const params = buildMonitorParams(config);
      const previous = await loadRecordCountsBaseline(outPath, { org: orgAlias, orgId });
      if (previous) params['record-counts'].previous = previous;
      const snap = await runMonitor(orgAlias, config, {
        checks,
        backup: backup || !!options.backup,
        params,
      });
      snapshot = orgId ? { ...snap, orgId } : snap;
      spinner?.succeed(`Monitoring complete (${orgAlias})`);
    } catch (err) {
      spinner?.fail('Monitoring failed');
      throw err;
    }

    // GUARD(test: test/commands/monitor.test.js::warns on stderr but does not fail the run when the snapshot write fails): snapshot write failure must not fail the run
    try {
      assertOwnFile(outPath);
      await fs.ensureDir(logDir);
      await fs.writeJson(outPath, snapshot, { spaces: 2 });
    } catch (writeErr) {
      process.stderr.write(`Warning: could not write snapshot to ${outPath}: ${writeErr.message}\n`);
    }

    try {
      const s = snapshot?.summary ?? {};
      await archiveSnapshot(logDir, 'monitor-results', snapshot);
      await recordRun(logDir, {
        type: 'monitor',
        timestamp: snapshot?.timestamp,
        org: orgAlias,
        status: maxStatus(snapshot?.checks),
        summary: { ok: s.ok ?? 0, warn: s.warn ?? 0, fail: s.fail ?? 0, error: s.error ?? 0, total: s.total ?? (snapshot?.checks?.length ?? 0) },
      });
    } catch {
      // GUARD(test: test/commands/monitor.test.js::warns on stderr but does not fail the run when the snapshot write fails): history failure must not fail the run
    }

    if (options.notify) {
      try {
        const { results } = await dispatchSnapshot(snapshot, config, { type: 'monitor' });
        const sent = results.filter((r) => r.ok).map((r) => r.channel);
        if (!jsonMode) console.log(chalk.dim(`Notified: ${sent.length ? sent.join(', ') : 'no matching channel'}`));
      } catch (notifyErr) {
        process.stderr.write(`Warning: notification failed: ${notifyErr.message}\n`);
      }
    }

    if (jsonMode) {
      emitJson(snapshot);
    } else {
      printReport(snapshot);
      console.log(chalk.dim(`\nSnapshot written to ${outPath}`));
    }
    // GUARD(test: test/commands/monitor.test.js::exits 1 when a check errored): errored checks must exit non-zero
    if (snapshot.summary.fail > 0 || snapshot.summary.error > 0) process.exitCode = 1;
  } catch (err) {
    if (jsonMode) {
      emitJsonError(err);
    } else {
      console.error(chalk.red(`Monitoring failed: ${err.message}`));
      process.exitCode = resolveExitCode(err);
    }
  }
}

async function executeBackup(options) {
  const jsonMode = !!options.json;
  try {
    const needCommit = ['branch', 'push', 'notify'].filter((name) => options[name] !== undefined && !options.commit);
    if (needCommit.length > 0) throw new Error(`--${needCommit.join(' and --')} can only be used with --commit`);
    const config = await loadConfig();
    const orgAlias = options.org ?? config.defaultOrg;
    if (!orgAlias) {
      throw new Error('No org specified — pass --org <alias> or set defaultOrg in .sfdt/config.json');
    }
    const spinner = jsonMode ? null : ora(`Backing up metadata from ${orgAlias}…`).start();
    let res;
    try {
      const onProgress = ({ retrieved, total }) => {
        if (spinner) spinner.text = `Backing up ${orgAlias}… ${retrieved}/${total}`;
      };
      res = options.commit
        ? await runRecordedBackup(orgAlias, config, { branch: options.branch, push: options.push, onProgress })
        : await runBackup(orgAlias, config, { onProgress });
      // GUARD(test: test/commands/monitor.test.js::shows why a backup failed): backup error summary shown nowhere else
      if (res.status === 'error') spinner?.fail(res.summary || 'Backup failed');
      else if (res.status === 'warn') spinner?.warn(res.summary);
      else spinner?.succeed(res.summary);
    } catch (err) {
      spinner?.fail('Backup failed');
      throw err;
    }
    // GUARD(test: test/commands/monitor.test.js::sets exit code 1 and shows the summary when the backup returns an error status): envelope status must equal the exit code
    const exitCode = res.status === 'error' ? 1 : 0;
    const warnings = [];
    if (options.notify) {
      const told = await notifyOfBackup(res, orgAlias, config).catch((err) => ({ warnings: [`The notification failed: ${err.message}`] }));
      res = { ...res, notified: told.notified };
      warnings.push(...told.warnings);
    }
    if (jsonMode) emitJson(res, { exitCode, warnings });
    else {
      printFindings(res.findings ?? []);
      for (const line of res.commit ? describeChanges(res.commit) : []) console.log(line);
      if (res.notified?.sent.length > 0) console.log(chalk.dim(`Notified: ${res.notified.sent.join(', ')}`));
    }
    for (const warning of jsonMode ? [] : warnings) process.stderr.write(`Warning: ${warning}\n`);
    if (exitCode !== 0) process.exitCode = exitCode;
  } catch (err) {
    if (jsonMode) {
      emitJsonError(err);
    } else {
      console.error(chalk.red(`Backup failed: ${err.message}`));
      process.exitCode = resolveExitCode(err);
    }
  }
}

function printFindings(findings) {
  for (const f of findings.slice(0, 8)) {
    console.log(chalk.dim(`        · ${describeFinding(f)}`));
  }
  if (findings.length > 8) console.log(chalk.dim(`        … +${findings.length - 8} more`));
}

function printReport(snapshot) {
  console.log('');
  for (const c of snapshot.checks) {
    const color = STATUS_COLOR[c.status] ?? chalk.white;
    console.log(`${color(c.status.toUpperCase().padEnd(5))} ${chalk.bold(c.title)} — ${c.summary}`);
    printFindings(c.findings);
  }
  const s = snapshot.summary;
  console.log('');
  console.log(chalk.bold(`Summary: ${s.ok} ok · ${s.warn} warn · ${s.fail} fail · ${s.error} error`));
}


export function registerMonitorCommand(program) {
  const monitor = program
    .command('monitor')
    .description('Monitor org health — limits (incl. elastic async Apex), Apex failures, security score, org info & release version, deployment history, legacy API usage, paused flows, Apex compile status, record growth, and metadata backup');

  monitor
    .command('all', { isDefault: true })
    .description('Run every monitoring check (add --backup to include a metadata backup)')
    .option('--org <alias>', 'Org alias (defaults to config.defaultOrg)')
    .option('--backup', 'Also back up the metadata the org lists (see "monitor backup")')
    .option('--json', 'Emit structured JSON to stdout')
    .option('--notify', 'Send the snapshot to configured notification channels')
    .action((options) => executeMonitor(CHECK_IDS, options));

  for (const id of CHECK_IDS) {
    monitor
      .command(id)
      .description(`Run only the "${id}" monitoring check`)
      .option('--org <alias>', 'Org alias (defaults to config.defaultOrg)')
      .option('--json', 'Emit structured JSON to stdout')
      .action((options) => executeMonitor([id], options));
  }

  monitor
    .command('backup')
    .description('Back up the metadata the org lists into the configured backup directory; the result says what is missing or partial')
    .option('--org <alias>', 'Org alias (defaults to config.defaultOrg)')
    .option('--commit', 'Record the backup as a commit on a branch of its own and list what changed since the last one; your checkout is not touched')
    .option('--branch <name>', 'With --commit: the branch to record on (default: sfdt-backup/<org>)')
    .option('--push', 'With --commit: fetch the branch first and push it afterwards, never by force')
    .option('--notify', 'With --commit: send the list of changes to the configured notification channels, also when nothing changed')
    .option('--json', 'Emit structured JSON to stdout')
    .action((options) => executeBackup(options));

  monitor
    .command('schedule')
    .description('Generate a scheduled org-monitoring CI workflow (alias for "ci init --type monitor")')
    .requiredOption('--provider <name>', 'CI provider: github | gitlab | azure | bitbucket')
    .option('--auth <method>', 'Org authentication: sfdx-url | jwt (default: config ci.authMethod or jwt; sfdx-url warns about Refresh Token Rotation)')
    .option('--runner <name>', 'CLI runner: npx | docker (gitlab/bitbucket) | action (github)')
    .option('--cron <expr>', 'Cron schedule', '0 6 * * *')
    .option('--org <alias>', 'Target org alias (defaults to config.defaultOrg)')
    .option('--node <version>', 'Node.js version for the CI runner (@sfdt/cli requires >= 22.19)', '22')
    .option('--out <path>', 'Output file path (defaults to the provider convention)')
    .option('--print', 'Print to stdout instead of writing a file')
    .option('--force', 'Overwrite an existing file')
    .option('--json', 'Emit the result as JSON')
    .action((options) => runCiInit({ ...options, type: 'monitor' }));
}
