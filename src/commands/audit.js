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
import { runCallermapProbe, runCallerInventory, CALLERMAP_DEFAULTS } from '../lib/callermap-runner.js';
import { runEvidenceArchive, ARCHIVE_DEFAULTS } from '../lib/evidence-archive.js';
import { maskErrorText } from '../lib/api-callers.js';
import { runRetirementRadar, shouldFailRadar } from '../lib/retirement-radar.js';
import { assertOwnFile } from '../lib/safe-path.js';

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
      // GUARD(test: test/commands/audit.test.js::stamps the org ID on the snapshot so other surfaces can refuse a different org): snapshots of two orgs could be merged
      snapshot = orgId ? { ...snap, orgId } : snap;
      spinner?.succeed(`Audit complete (${orgAlias})`);
    } catch (err) {
      spinner?.fail('Audit failed');
      throw err;
    }

    // GUARD(test: test/commands/audit.test.js::warns but does not fail when the snapshot cannot be written): snapshot write failure must not fail the audit
    await writeSnapshot(outPath, snapshot);

    await recordHistory(logDir, 'audit', snapshot, orgAlias);
    if (options.notify) await notify(snapshot, config, 'audit', jsonMode);

    if (jsonMode) {
      emitJson(snapshot);
    } else {
      printReport(snapshot);
      console.log(chalk.dim(`\nSnapshot written to ${outPath}`));
    }

    // GUARD(test: test/commands/audit.test.js::sets a non-zero exit code when a check errors): errored checks must exit non-zero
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
    assertOwnFile(outPath);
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
    // GUARD(test: test/commands/audit.test.js::emits JSON to stdout AND persists the snapshot in --json mode): history failure must not fail the audit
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
    process.stderr.write(`Warning: notification${tag} failed: ${maskErrorText(notifyErr.message)}\n`);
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
  // GUARD(test: test/commands/audit-index.test.js::exits 1 when only a monitor check errored): combined audit+monitor run must keep the CI exit contract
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
 * `sfdt audit callermap`: the caller inventory, or with `--probe` the check of
 * which login and API-usage data the org exposes. Both are read-only and write
 * nothing to the org or to the project; stdout only.
 */
async function executeCallermap(options) {
  const jsonMode = !!options.json;
  try {
    const days = wholeNumber(options.days, '--days', CALLERMAP_DEFAULTS.lookbackDays, CALLERMAP_DEFAULTS.maxLookbackDays);
    const config = await loadConfig();
    const orgAlias = options.org ?? config.defaultOrg;
    if (!orgAlias) {
      throw new Error('No org specified — pass --org <alias> or set defaultOrg in .sfdt/config.json');
    }

    const label = options.probe ? 'Probe' : 'Caller inventory';
    const spinner = jsonMode ? null : ora(options.probe
      ? `Probing caller data sources in ${orgAlias} (read-only)…`
      : `Reading API callers of ${orgAlias} (read-only)…`).start();
    let report;
    try {
      report = options.probe
        ? await runCallermapProbe(orgAlias, { lookbackDays: days })
        : await runCallerInventory(orgAlias, {
          lookbackDays: days,
          logDir: path.resolve(config._projectRoot, config.logDir ?? 'logs'),
          onProgress: (text) => { if (spinner) spinner.text = `API callers of ${orgAlias}: ${text}`; },
        });
      spinner?.succeed(`${label} complete (${orgAlias})`);
    } catch (err) {
      spinner?.fail(`${label} failed`);
      throw err;
    }

    // GUARD(test: test/commands/audit.test.js::emits an error envelope with the probe as data): unreadable org must not read as clean
    const nothingReadable = options.probe ? report.summary.readable + report.summary.partial === 0 : report.status === 'unreadable';
    if (jsonMode) {
      if (nothingReadable) {
        emitJsonError(new Error(`No caller data source was readable in ${orgAlias}. This usually means an auth or connection problem; see data.sources for each error.`), { data: report });
      } else {
        emitJson(report);
      }
    } else {
      if (options.probe) printCallermapProbe(report);
      else printCallerInventory(report);
      if (nothingReadable) process.exitCode = 1;
    }
  } catch (err) {
    // GUARD(test: test/commands/audit.test.js::U112: callermap masks usernames in an error of the run too): sf error text names a username
    if (err instanceof Error) err.message = maskErrorText(err.message);
    if (jsonMode) {
      emitJsonError(err);
    } else {
      console.error(chalk.red(`Callermap failed: ${err.message}`));
      process.exitCode = resolveExitCode(err);
    }
  }
}

/** A whole-number option from 1 to `max`, or `fallback` when it was not given. */
function wholeNumber(value, flag, fallback, max) {
  const raw = String(value ?? fallback);
  const n = Number(raw);
  if (!/^\d+$/.test(raw) || n < 1 || n > max) throw new Error(`${flag} must be a whole number from 1 to ${max}`);
  return n;
}

const SOURCE_COLOR = { read: chalk.green, partial: chalk.yellow, empty: chalk.yellow, unreadable: chalk.red };
const CALLERS_SHOWN = 50;

function callerLine(c) {
  const name = c.client ?? '(no client name)';
  const what = [c.family ?? c.loginSubType ?? c.loginType, c.version ? `API ${c.version}` : 'API version unknown', c.soapLogin ? 'SOAP login()' : null]
    .filter(Boolean).join(', ');
  const who = [c.userId && `user ${c.userId}`, c.appId && `app ${c.appId}`].filter(Boolean).join(', ');
  const failed = c.failed ? `, ${c.failed} failed` : '';
  return `${name} — ${what} — ${c.count} ${c.unit}(s)${failed}, last ${c.lastSeen ?? 'unknown'}${who ? ` (${who})` : ''}`;
}

function printCallerInventory(report) {
  console.log('');
  for (const s of report.sources) {
    console.log(`${SOURCE_COLOR[s.status](s.status.toUpperCase().padEnd(10))} ${chalk.bold(s.title)}`);
    console.log(chalk.dim(`           asked for: ${s.asked}`));
    console.log(chalk.dim(`           available: ${s.available?.text ?? 'unknown'}; ${s.total} ${s.unit}(s) counted`));
    for (const m of s.missing) console.log(chalk.yellow(`           missing: ${m}`));
    for (const n of s.notes ?? []) console.log(chalk.dim(`           note: ${n}`));
  }
  console.log('');
  for (const rule of report.rules.rules) {
    for (const [kind, totals, heading, color] of [['affected', report.summary.byRule, '', chalk.red], ['possible', report.summary.possibleByRule, 'may be affected: ', chalk.yellow]]) {
      const hit = report.callers.filter((c) => c[kind].includes(rule.id));
      // GUARD(test: test/commands/audit.test.js::U112: a rule whose callers are not all listed shows its exact count, also when): callers beyond the list limit would vanish from the report
      const notListed = report.sources
        .map((s) => [s, (totals?.[rule.id]?.[s.id] ?? 0) - hit.filter((c) => c.source === s.id).reduce((n, c) => n + c.count, 0)])
        .filter(([, n]) => n > 0);
      if (!hit.length && !notListed.length) continue;
      console.log(`${color(`${heading}${rule.title}`)} — ${rule.when}`);
      console.log(chalk.dim(`  ${rule.source}`));
      for (const c of hit.slice(0, CALLERS_SHOWN)) console.log(`  · ${callerLine(c)}`);
      if (hit.length > CALLERS_SHOWN) console.log(chalk.dim(`  … +${hit.length - CALLERS_SHOWN} more (use --json for all)`));
      for (const [s, n] of notListed) console.log(chalk.yellow(`  · ${n} ${hit.length ? 'more ' : ''}${s.unit}(s) of callers that are not listed (${s.title})`));
    }
  }
  const others = report.callers.filter((c) => !c.affected.length && !c.possible.length).length;
  if (others) console.log(chalk.dim(`${others} other caller(s) that no rule names (use --json for the list)`));
  console.log('');
  console.log(chalk.bold(report.conclusion));
  console.log(chalk.dim(`Retirement table last checked against Salesforce's documentation on ${report.rules.checked}.`));
  for (const t of report.cannotTell) console.log(chalk.dim(`  · ${t}`));
  console.log(chalk.dim('Read-only. The report names client programs and user ids: check it before sharing.'));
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

const TREND_SHOWN = 14;

/**
 * `sfdt audit archive`: store today's evidence and compare it with the committed
 * baseline. Logic lives in evidence-archive.js. The output goes to CI logs, so it
 * holds counts and days only, and usernames in error texts are masked. Does not touch audit-latest.json.
 */
async function executeArchive(options) {
  const jsonMode = !!options.json;
  try {
    const days = wholeNumber(options.days, '--days', ARCHIVE_DEFAULTS.days, ARCHIVE_DEFAULTS.maxDays);
    const config = await loadConfig();
    const orgAlias = options.org ?? config.defaultOrg;
    if (!orgAlias) {
      throw new Error('No org specified — pass --org <alias> or set defaultOrg in .sfdt/config.json');
    }
    const spinner = jsonMode ? null : ora(`Archiving API usage evidence of ${orgAlias}…`).start();
    let report;
    try {
      report = await runEvidenceArchive(orgAlias, {
        orgId: await getOrgId(orgAlias),
        projectRoot: config._projectRoot,
        logDir: path.resolve(config._projectRoot, config.logDir ?? 'logs'),
        days,
        retentionDays: config.audit?.archiveRetentionDays ?? AUDIT_DEFAULTS.archiveRetentionDays,
        updateBaseline: !!options.updateBaseline,
        onProgress: (text) => { if (spinner) spinner.text = `Archiving ${orgAlias}: ${text}`; },
      });
      spinner?.succeed(`Archive run complete (${orgAlias})`);
    } catch (err) {
      spinner?.fail('Archive run failed');
      throw err;
    }
    if (options.notify) await notify(report, config, 'audit', jsonMode);
    if (jsonMode) emitJson(report);
    else printArchive(report);
    // GUARD(test: test/commands/audit.test.js::G06: a regression or a source that could not be read exits 1; a warning does not): archive exit contract
    if (report.summary.fail > 0 || report.summary.error > 0) process.exitCode = 1;
  } catch (err) {
    // GUARD(test: test/commands/audit.test.js::G06: masks usernames in an error of the run, on the console, in --json and in a): sf error text names a username in CI logs
    if (err instanceof Error) err.message = maskErrorText(err.message);
    if (jsonMode) {
      emitJsonError(err);
    } else {
      console.error(chalk.red(`Archive failed: ${err.message}`));
      process.exitCode = resolveExitCode(err);
    }
  }
}

function printArchive(report) {
  printReport(report);
  const a = report.archive;
  console.log(chalk.dim(`\nArchive: ${a.days} day(s) with API usage logs${a.days ? `, ${a.from} to ${a.to}` : ''} in ${report.archiveDir}`));
  if (report.removedDays) console.log(chalk.dim(`Removed ${report.removedDays} day(s) past the retention.`));
  if (report.gaps.length) {
    const shown = report.gaps.slice(-10).map((g) => `${g.day} (${g.reason})`).join(', ');
    console.log(chalk.dim(`Days without a log: ${report.gaps.length > 10 ? '… ' : ''}${shown}`));
  }
  if (report.trend.length) {
    const cell = (v) => String(v ?? '-').padStart(9);
    console.log(chalk.bold(`\n${'Day'.padEnd(10)}${['calls', 'affected', 'setup', 'critical', 'health'].map(cell).join('')}`));
    for (const t of report.trend.slice(-TREND_SHOWN)) {
      console.log(`${t.day}${[t.calls, t.affectedCalls, t.auditRows, t.critical, t.health].map(cell).join('')}`);
    }
    console.log(chalk.dim('calls and affected: API calls, and those a retirement affects; setup and critical: Setup Audit Trail rows; - : not read'));
  }
  console.log(chalk.dim('The archive holds user ids and client names: treat it as personal data.'));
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
    .description('List the clients that sign in to the org or call its APIs, per API type and version, and mark the ones an announced Salesforce retirement affects (read-only)')
    .option('--org <alias>', 'Org alias (defaults to config.defaultOrg)')
    .option('--json', 'Emit structured JSON to stdout')
    .option('--probe', 'Only check which login and API-usage data sources the org exposes')
    .option('--days <n>', `Lookback window in days (1-${CALLERMAP_DEFAULTS.maxLookbackDays})`, String(CALLERMAP_DEFAULTS.lookbackDays))
    .action((options) => executeCallermap(options));

  audit
    .command('archive')
    .description('Store the API usage logs, Setup Audit Trail rows and Security Health Check score that Salesforce deletes, and compare them with a committed baseline (run it daily)')
    .option('--org <alias>', 'Org alias (defaults to config.defaultOrg)')
    .option('--days <n>', `Whole days before today to fetch when they are not archived yet (1-${ARCHIVE_DEFAULTS.maxDays})`, String(ARCHIVE_DEFAULTS.days))
    .option('--update-baseline', 'Write the committed baseline (.sfdt/evidence-baseline.json, totals only) from the last 7 days instead of comparing with it')
    .option('--notify', 'Send the result to configured notification channels')
    .option('--json', 'Emit structured JSON to stdout')
    .action((options) => executeArchive(options));
}
