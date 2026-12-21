import path from 'path';
import fs from 'fs-extra';
import ora from 'ora';
import chalk from 'chalk';
import { describeFinding, renderIndexMarkdown } from '@sfdt/flow-core';
import { loadConfig } from '../lib/config.js';
import { runAudit, CHECK_IDS, AUDIT_DEFAULTS } from '../lib/audit-runner.js';
import { resolveExitCode } from '../lib/exit-codes.js';
import { dispatchSnapshot } from '../lib/notifier.js';
import { emitJson, emitJsonError } from '../lib/output.js';
import { archiveSnapshot } from '../lib/log-writer.js';
import { recordRun } from '../lib/run-history.js';
import { maxStatus } from '../lib/check-status.js';
import { runIndexEvidence } from '../lib/readiness-index.js';
import { getOrgId } from '../lib/org-session.js';
import { buildMonitorParams } from './monitor.js';
import { runCallermapProbe, CALLERMAP_DEFAULTS } from '../lib/callermap-runner.js';
import { runRetirementRadar, shouldFailRadar } from '../lib/retirement-radar.js';

const STATUS_COLOR = {
  ok: chalk.green,
  warn: chalk.yellow,
  fail: chalk.red,
  error: chalk.red,
};

function buildParams(config) {
  const a = config.audit ?? {};
  return {
    audittrail: {
      lookbackDays: a.auditTrailLookbackDays ?? AUDIT_DEFAULTS.auditTrailLookbackDays,
      maxRows: a.auditTrailMaxRows ?? AUDIT_DEFAULTS.auditTrailMaxRows,
      velocityWindowHours: a.auditTrailVelocityWindowHours ?? AUDIT_DEFAULTS.auditTrailVelocityWindowHours,
      velocityFactor: a.auditTrailVelocityFactor ?? AUDIT_DEFAULTS.auditTrailVelocityFactor,
      velocityMinEvents: a.auditTrailVelocityMinEvents ?? AUDIT_DEFAULTS.auditTrailVelocityMinEvents,
    },
    licenses: { warnThreshold: a.licenseWarnThreshold ?? AUDIT_DEFAULTS.licenseWarnThreshold },
    'inactive-users': { lookbackDays: a.inactiveUserDays ?? AUDIT_DEFAULTS.inactiveUserDays },
    'api-versions': {
      minApiVersion: a.minApiVersion ?? AUDIT_DEFAULTS.minApiVersion,
      warnBehind: a.apiVersionWarnBehind ?? AUDIT_DEFAULTS.apiVersionWarnBehind,
    },
    'connected-apps': { flagPermissive: a.connectedAppFlagPermissive ?? AUDIT_DEFAULTS.connectedAppFlagPermissive },
    'field-descriptions': { maxMissing: a.fieldDescriptionMaxMissing ?? AUDIT_DEFAULTS.fieldDescriptionMaxMissing },
    'soap-logins': { lookbackDays: a.soapLoginLookbackDays ?? AUDIT_DEFAULTS.soapLoginLookbackDays },
    'oauth-flows': { lookbackDays: a.oauthFlowLookbackDays ?? AUDIT_DEFAULTS.oauthFlowLookbackDays },
  };
}

async function executeAudit(checks, options) {
  const jsonMode = !!options.json;
  try {
    const config = await loadConfig();
    const orgAlias = options.org ?? config.defaultOrg;
    if (!orgAlias) {
      throw new Error('No org specified — pass --org <alias> or set defaultOrg in .sfdt/config.json');
    }
    const logDir = config.logDir ?? path.join(config._projectRoot, 'logs');
    const outPath = path.join(logDir, 'audit-latest.json');

    if (options.index) return await executeIndex(orgAlias, config, logDir, options);

    const spinner = jsonMode ? null : ora(`Running org audit against ${orgAlias}…`).start();
    let snapshot;
    try {
      const [snap, orgId] = await Promise.all([
        runAudit(orgAlias, { checks, params: buildParams(config) }),
        getOrgId(orgAlias),
      ]);
      // The org ID lets the bridge / Chrome refuse to merge two orgs' snapshots.
      snapshot = orgId ? { ...snap, orgId } : snap;
      spinner?.succeed(`Audit complete (${orgAlias})`);
    } catch (err) {
      spinner?.fail('Audit failed');
      throw err;
    }

    // Always persist the snapshot — the GUI (/api/audit) and bridge org-health
    // handler read this file, so --json runs (CI/automation) must update it too.
    // A write failure must not fail the (successful) audit or emit a second JSON
    // envelope to stdout — warn on stderr and carry on.
    await writeSnapshot(outPath, snapshot);

    await recordHistory(logDir, 'audit', snapshot, orgAlias);
    if (options.notify) await notify(snapshot, config, 'audit', jsonMode);

    if (jsonMode) {
      emitJson(snapshot);
    } else {
      printReport(snapshot);
      console.log(chalk.dim(`\nSnapshot written to ${outPath}`));
    }

    // Non-zero exit when any check failed outright OR errored (e.g. an
    // unreachable org / missing permission) — but not for warnings. An errored
    // check must not read as a healthy org in CI.
    if (snapshot.summary.fail > 0 || snapshot.summary.error > 0) process.exitCode = 1;
  } catch (err) {
    if (jsonMode) {
      emitJsonError(err);
    } else {
      console.error(chalk.red(`Audit failed: ${err.message}`));
      process.exitCode = resolveExitCode(err);
    }
  }
}

/**
 * Best-effort snapshot write: the GUI, bridge and Chrome read these files, but
 * a write failure must not fail a successful run or emit a second JSON envelope.
 */
async function writeSnapshot(outPath, data, { text = false } = {}) {
  try {
    await fs.ensureDir(path.dirname(outPath));
    if (text) await fs.writeFile(outPath, data);
    else await fs.writeJson(outPath, data, { spaces: 2 });
  } catch (writeErr) {
    process.stderr.write(`Warning: could not write snapshot to ${outPath}: ${writeErr.message}\n`);
  }
}

/**
 * History: a timestamped snapshot archive + a compact run-index row so the
 * org's posture can be trended over time (`sfdt history`). Best-effort — never
 * fails the run or emits to stdout. `type` is 'audit' or 'monitor'; the archive
 * names match what `sfdt monitor` writes.
 */
async function recordHistory(logDir, type, snapshot, orgAlias) {
  try {
    const s = snapshot?.summary ?? {};
    await archiveSnapshot(logDir, `${type}-results`, snapshot);
    await recordRun(logDir, {
      type,
      timestamp: snapshot?.timestamp,
      org: orgAlias,
      status: maxStatus(snapshot?.checks),
      summary: { ok: s.ok ?? 0, warn: s.warn ?? 0, fail: s.fail ?? 0, error: s.error ?? 0, total: s.total ?? (snapshot?.checks?.length ?? 0) },
    });
  } catch {
    // History is best-effort.
  }
}

/**
 * Dispatch a snapshot to the configured channels; a failure only warns.
 * `labelled` names the type in the output — used when one run sends two.
 */
async function notify(snapshot, config, type, jsonMode, { labelled = false } = {}) {
  const tag = labelled ? ` (${type})` : '';
  try {
    const { results } = await dispatchSnapshot(snapshot, config, { type });
    const sent = results.filter((r) => r.ok).map((r) => r.channel);
    if (!jsonMode) console.log(chalk.dim(`Notified${tag}: ${sent.length ? sent.join(', ') : 'no matching channel'}`));
  } catch (notifyErr) {
    process.stderr.write(`Warning: notification${tag} failed: ${notifyErr.message}\n`);
  }
}

/**
 * `sfdt audit --index`: run audit + monitor and group the results under the
 * AI-Readiness Index dimensions. Refreshes audit-latest.json and
 * monitor-latest.json (so the GUI and Chrome panel see the same run) and writes
 * the evidence as index-latest.json plus a paste-ready index-latest.md.
 */
async function executeIndex(orgAlias, config, logDir, options) {
  const jsonMode = !!options.json;
  const spinner = jsonMode ? null : ora(`Gathering AI-Readiness Index evidence for ${orgAlias}…`).start();
  let run;
  try {
    run = await runIndexEvidence(orgAlias, config, {
      auditParams: buildParams(config),
      monitorParams: buildMonitorParams(config),
    });
    spinner?.succeed(`Evidence gathered (${orgAlias})`);
  } catch (err) {
    spinner?.fail('Evidence gathering failed');
    throw err;
  }
  const { audit, monitor, evidence } = run;
  const mdPath = path.join(logDir, 'index-latest.md');
  await writeSnapshot(path.join(logDir, 'audit-latest.json'), audit);
  await writeSnapshot(path.join(logDir, 'monitor-latest.json'), monitor);
  await writeSnapshot(path.join(logDir, 'index-latest.json'), evidence);
  await writeSnapshot(mdPath, renderIndexMarkdown(evidence), { text: true });
  // Same lifecycle as running `sfdt audit` and `sfdt monitor` separately: the
  // runs are archived and indexed, and --notify dispatches both snapshots.
  await recordHistory(logDir, 'audit', audit, orgAlias);
  await recordHistory(logDir, 'monitor', monitor, orgAlias);
  if (options.notify) {
    await notify(audit, config, 'audit', jsonMode, { labelled: true });
    await notify(monitor, config, 'monitor', jsonMode, { labelled: true });
  }

  if (jsonMode) {
    emitJson(evidence);
  } else {
    printIndexReport(evidence);
    console.log(chalk.dim(`\nEvidence pack written to ${mdPath}`));
  }
  // Same CI contract as a plain audit: a failed or errored check is non-zero.
  const failing = [audit, monitor].some((s) => s.summary.fail > 0 || s.summary.error > 0);
  if (failing) process.exitCode = 1;
}

const DIMENSION_COLOR = { ...STATUS_COLOR, none: chalk.dim };

function printIndexReport(evidence) {
  console.log('');
  for (const dim of evidence.dimensions) {
    const color = DIMENSION_COLOR[dim.status] ?? chalk.white;
    const label = dim.status === 'none' ? 'NODATA' : dim.status.toUpperCase();
    console.log(`${color(label.padEnd(6))} ${chalk.bold(dim.title)}`);
    for (const c of dim.checks) {
      const cColor = STATUS_COLOR[c.status] ?? chalk.white;
      console.log(`         ${cColor('•')} ${c.title} — ${c.summary}`);
    }
    console.log(chalk.dim(`         Assessor: ${dim.manualNote}`));
  }
  console.log('');
  console.log(chalk.dim('Per-dimension status is the worst check under it — evidence for an assessor, not a score.'));
}

function printReport(snapshot) {
  console.log('');
  for (const c of snapshot.checks) {
    const color = STATUS_COLOR[c.status] ?? chalk.white;
    console.log(`${color(c.status.toUpperCase().padEnd(5))} ${chalk.bold(c.title)} — ${c.summary}`);
    for (const f of c.findings.slice(0, 10)) {
      console.log(chalk.dim(`        · ${describeFinding(f)}`));
    }
    if (c.findings.length > 10) {
      console.log(chalk.dim(`        … +${c.findings.length - 10} more`));
    }
  }
  const s = snapshot.summary;
  console.log('');
  console.log(chalk.bold(`Summary: ${s.ok} ok · ${s.warn} warn · ${s.fail} fail · ${s.error} error`));
}

const PROBE_COLOR = { readable: chalk.green, partial: chalk.yellow, unreadable: chalk.red };

/**
 * `sfdt audit callermap --probe`: read-only check of which login and API-usage
 * data the org exposes. Writes nothing to the org or to disk; stdout only.
 */
async function executeCallermap(options) {
  const jsonMode = !!options.json;
  try {
    if (!options.probe) {
      throw new Error('Only `sfdt audit callermap --probe` is available so far. It checks which login and API-usage data this org exposes, before the full caller inventory is built.');
    }
    const rawDays = String(options.days ?? CALLERMAP_DEFAULTS.lookbackDays);
    const days = Number(rawDays);
    if (!/^\d+$/.test(rawDays) || days < 1 || days > CALLERMAP_DEFAULTS.maxLookbackDays) {
      throw new Error(`--days must be a whole number from 1 to ${CALLERMAP_DEFAULTS.maxLookbackDays}`);
    }
    const config = await loadConfig();
    const orgAlias = options.org ?? config.defaultOrg;
    if (!orgAlias) {
      throw new Error('No org specified — pass --org <alias> or set defaultOrg in .sfdt/config.json');
    }

    const spinner = jsonMode ? null : ora(`Probing caller data sources in ${orgAlias} (read-only)…`).start();
    let probe;
    try {
      probe = await runCallermapProbe(orgAlias, { lookbackDays: days });
      spinner?.succeed(`Probe complete (${orgAlias})`);
    } catch (err) {
      spinner?.fail('Probe failed');
      throw err;
    }

    // Nothing readable usually means an auth or connection problem, not an org
    // without login data, so it must not read as a clean run in CI. In JSON mode
    // that is an error envelope (with the probe kept under `data`), so a consumer
    // reading stdout sees the failure, not only the exit code.
    const nothingReadable = probe.summary.readable + probe.summary.partial === 0;
    if (jsonMode) {
      if (nothingReadable) {
        emitJsonError(new Error(`No caller data source was readable in ${orgAlias}. This usually means an auth or connection problem; see data.sources for each error.`), { data: probe });
      } else {
        emitJson(probe);
      }
    } else {
      printCallermapProbe(probe);
      if (nothingReadable) process.exitCode = 1;
    }
  } catch (err) {
    if (jsonMode) {
      emitJsonError(err);
    } else {
      console.error(chalk.red(`Callermap failed: ${err.message}`));
      process.exitCode = resolveExitCode(err);
    }
  }
}

function formatStats(stats) {
  return Object.entries(stats ?? {})
    .map(([k, v]) => {
      if (v && typeof v === 'object' && !Array.isArray(v)) {
        const inner = Object.entries(v).map(([ik, iv]) => `${ik}=${iv}`).join(', ');
        return `${k}: {${inner || 'none'}}`;
      }
      if (Array.isArray(v)) return `${k}: [${v.join(', ') || 'none'}]`;
      return `${k}: ${v ?? 'n/a'}`;
    });
}

function printCallermapProbe(probe) {
  console.log('');
  for (const s of probe.sources) {
    const color = PROBE_COLOR[s.status] ?? chalk.white;
    console.log(`${color(s.status.toUpperCase().padEnd(10))} ${chalk.bold(s.object)} — ${s.purpose}`);
    if (s.fieldsMissing.length) console.log(chalk.yellow(`           missing fields: ${s.fieldsMissing.join(', ')}`));
    if (s.error) console.log(chalk.dim(`           ${s.error}`));
    if (s.truncated) console.log(chalk.dim('           (row limit reached: counts come from a partial sample and may be off)'));
    for (const line of formatStats(s.stats)) console.log(chalk.dim(`           · ${line}`));
  }
  const a = probe.appNaming;
  console.log('');
  console.log(chalk.bold(`Can the data name the calling app? ${a.verdict} (heuristic)`));
  for (const sig of a.signals) console.log(chalk.dim(`  · ${sig}`));
  const s = probe.summary;
  console.log('');
  console.log(chalk.bold(`Summary: ${s.readable} readable · ${s.partial} partial · ${s.unreadable} unreadable (last ${probe.lookbackDays} days)`));
  console.log(chalk.dim('Read-only. Org data is reduced to counts and Salesforce field names (no user IDs, app names or IP addresses). The org alias and any sf error text are shown as-is, so check those before sharing.'));
}

const EXPOSURE_COLOR = { exposed: chalk.red, unknown: chalk.yellow, clear: chalk.green, 'not-measured': chalk.dim };

/**
 * `sfdt audit retirements`: the retirement radar. Logic lives in
 * retirement-radar.js; this resolves the orgs, prints, and sets the exit code.
 */
async function executeRetirements(options) {
  const jsonMode = !!options.json;
  try {
    let failWithin = null;
    if (options.failWithin !== undefined) {
      if (!/^\d+$/.test(String(options.failWithin))) {
        throw new Error('--fail-within must be a whole number of days (0 or more)');
      }
      failWithin = Number(options.failWithin);
    }
    const config = await loadConfig();
    const orgs = options.repoOnly
      ? []
      : options.org?.length ? [...new Set(options.org)] : config.defaultOrg ? [config.defaultOrg] : [];

    const spinner = jsonMode ? null : ora(orgs.length
      ? `Checking Salesforce retirements against ${orgs.join(', ')} and the repository…`
      : 'Checking Salesforce retirements against the repository…').start();
    let report;
    try {
      report = await runRetirementRadar({
        orgs,
        projectRoot: config._projectRoot,
        runAudit,
        auditParams: buildParams(config),
      });
      spinner?.succeed('Retirement radar complete');
    } catch (err) {
      spinner?.fail('Retirement radar failed');
      throw err;
    }

    if (jsonMode) emitJson(report);
    else printRetirements(report, failWithin);
    if (failWithin !== null && shouldFailRadar(report, failWithin)) process.exitCode = 1;
  } catch (err) {
    if (jsonMode) {
      emitJsonError(err);
    } else {
      console.error(chalk.red(`Retirement radar failed: ${err.message}`));
      process.exitCode = resolveExitCode(err);
    }
  }
}

function printRetirements(report, failWithin) {
  console.log('');
  if (!report.orgs.length) console.log(chalk.dim('No org given: repository CI config only.'));
  for (const e of report.entries) {
    const when = e.state === 'in-effect'
      ? chalk.red('IN EFFECT'.padEnd(12))
      : e.state === 'upcoming' ? chalk.yellow(`${e.daysLeft} days`.padEnd(12)) : chalk.dim(String(e.window ?? 'undated').padEnd(12));
    console.log(`${when} ${chalk.bold(e.title)} — ${e.when}`);
    for (const o of e.exposure.orgs) {
      const color = EXPOSURE_COLOR[o.exposure] ?? chalk.white;
      const count = o.exposure === 'exposed' ? ` (${o.count})` : '';
      console.log(`             org ${o.org}: ${color(o.exposure)}${count}`);
      if (o.exposure === 'unknown' && o.detail) console.log(chalk.dim(`               ${o.detail}`));
      if (o.caveat && !(o.exposure === 'unknown' && o.detail?.includes(o.caveat))) {
        console.log(chalk.dim(`               ${o.caveat}`));
      }
    }
    const r = e.exposure.repo;
    const where = r.matches.slice(0, 5).map((m) => `${m.file}${m.line ? `:${m.line}` : ''} (${m.label})`).join('; ');
    const more = r.matches.length > 5 ? `; … +${r.matches.length - 5} more` : '';
    console.log(`             repo: ${(EXPOSURE_COLOR[r.exposure] ?? chalk.white)(r.exposure)}${where ? ` — ${where}${more}` : ''}`);
    if (e.exposure.orgs.some((o) => o.exposure === 'exposed') || r.exposure === 'exposed') {
      console.log(chalk.dim(`             ${e.action}`));
    }
  }
  const s = report.summary;
  console.log('');
  console.log(chalk.bold(`Summary: ${s.entries} entries · ${s.exposed} exposed · ${s.unknown} unknown · ${s.inEffect} in effect`));
  console.log(chalk.dim(`Registry updated ${report.registryUpdated}. Scanned ${report.repo.files.length} repository file(s).` +
    (failWithin === null ? ' Pass --fail-within <days> to exit non-zero on exposure that close.' : '')));
}

const collect = (value, previous) => [...(previous ?? []), value];

export function registerAuditCommand(program) {
  const audit = program
    .command('audit')
    .description('Diagnose org health — audit trail, licenses, MFA coverage & enforcement readiness, SOAP login() retirement, retiring OAuth flows, unused/unreferenced Apex, inactive users/flows/validations/workflows, API versions, permission sets, connected apps, field descriptions, object & field access');

  audit
    .command('all', { isDefault: true })
    .description('Run every audit check and write a snapshot')
    .option('--org <alias>', 'Org alias (defaults to config.defaultOrg)')
    .option('--json', 'Emit structured JSON to stdout')
    .option('--notify', 'Send the snapshot to configured notification channels')
    .option('--index', 'Also run monitor checks and group all results under the AI-Readiness Index dimensions (evidence, not a score); writes logs/index-latest.md')
    .action((options) => executeAudit(CHECK_IDS, options));

  for (const id of CHECK_IDS) {
    audit
      .command(id)
      .description(`Run only the "${id}" audit check`)
      .option('--org <alias>', 'Org alias (defaults to config.defaultOrg)')
      .option('--json', 'Emit structured JSON to stdout')
      .action((options) => executeAudit([id], options));
  }

  audit
    .command('retirements')
    .description('Retirement radar: dated Salesforce retirements, with exposure and days left per org and for the repository CI config (read-only)')
    .option('--org <alias>', 'Org alias; repeat for several orgs (defaults to config.defaultOrg)', collect)
    .option('--repo-only', 'Scan only the repository CI config and sfdx-project.json; query no org')
    .option('--fail-within <days>', 'Exit non-zero when an entry with exposure takes effect within <days> days, or already has')
    .option('--json', 'Emit structured JSON to stdout')
    .action((options) => executeRetirements(options));

  audit
    .command('callermap')
    .description('Inventory what signs into the org (read-only). Only --probe is available so far: it checks which login and API-usage data the org exposes')
    .option('--org <alias>', 'Org alias (defaults to config.defaultOrg)')
    .option('--json', 'Emit structured JSON to stdout')
    .option('--probe', 'Check which login and API-usage data sources the org exposes (read-only, writes nothing)')
    .option('--days <n>', `Lookback window in days for LoginHistory and OAuth usage (1-${CALLERMAP_DEFAULTS.maxLookbackDays})`, String(CALLERMAP_DEFAULTS.lookbackDays))
    .action((options) => executeCallermap(options));
}
