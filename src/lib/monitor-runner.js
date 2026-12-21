import path from 'path';
import fs from 'fs-extra';
import { execa } from 'execa';
import { ORG_HEALTH_THRESHOLDS } from '@sfdt/flow-core';
import { query, safeParse, toSoqlDate } from './org-query.js';
import { result, errored, degraded, oneLine, summarize } from './check-result.js';
import { fetchOrgInventory } from './org-inventory.js';
import { parallelRetrieve } from './parallel-retrieve.js';
import { expectedGaApiVersion, detectOrgRelease } from './org-release.js';
import {
  downloadEventLogFile,
  countCallsByApiVersion,
  apiVersionBand,
  RETIRED_MAX,
  DEPRECATED_MAX,
} from './api-usage-log.js';

// Re-exported for back-compat: `expectedGaApiVersion` moved to org-release.js
// (shared with compare/retrofit) but was previously imported from here.
export { expectedGaApiVersion };

/**
 * Org monitoring & backup runner.
 *
 * Clean-room reimplementation of the scheduled org-health monitoring popular in
 * Salesforce DevOps tooling: org limit consumption, recent async-Apex failures,
 * security health-check score, and full metadata backup. Each check returns the
 * same normalised shape used by audit-runner so all surfaces render uniformly:
 *
 *   { id, title, status: 'ok'|'warn'|'fail'|'error', summary, findings: [...] }
 */

const DAY_MS = 24 * 60 * 60 * 1000;
// SOQL datetime literal helper (shared) — strips the milliseconds Salesforce rejects.
const ISODate = toSoqlDate;

/**
 * Single source of truth for monitoring-check fallback defaults. Usage and
 * health thresholds come from the shared @sfdt/flow-core rulebook
 * (ORG_HEALTH_THRESHOLDS) so the CLI, GUI, and Chrome extension band findings
 * identically. NOTE: limitWarnThreshold changed 0.8 → 0.75 here as part of that
 * unification — the CLI now warns at the same 75% point Chrome uses. CLI-only
 * knobs (errorLookbackDays) have no shared equivalent and stay local. Mirrored
 * in src/templates/sfdt.config.json (under `monitoring`), the canonical config.
 */
export const MONITOR_DEFAULTS = {
  limitWarnThreshold: ORG_HEALTH_THRESHOLDS.usageAmber, // 0.75 (was 0.8 before flow-core unification)
  errorLookbackDays: 7,
  healthMinScore: ORG_HEALTH_THRESHOLDS.healthMinScore, // 80
  orgInfoTrialWarnDays: 14,
  deployHistoryLookback: 20,
  deprecatedApiLookbackDays: 7,
};

/**
 * Org limit consumption — flags limits at/above the warn threshold.
 */
export async function checkLimits(orgAlias, { warnThreshold = MONITOR_DEFAULTS.limitWarnThreshold } = {}) {
  const id = 'limits';
  const title = 'Org limits';
  try {
    const limitsRun = await execa('sf', ['org', 'list', 'limits', '--target-org', orgAlias, '--json']);
    const rows = safeParse(limitsRun.stdout)?.result ?? [];
    const thresholdFindings = rows
      .map((r) => {
        const max = r.max ?? 0;
        const remaining = r.remaining ?? 0;
        const used = max - remaining;
        const ratio = max ? used / max : 0;
        return { name: r.name, used, max, ratio: Number(ratio.toFixed(2)) };
      })
      .filter((f) => f.max > 0 && f.ratio >= warnThreshold)
      .sort((a, b) => b.ratio - a.ratio);
    const findings = [...thresholdFindings];

    // Summer '26 elastic async Apex (Beta): when the limits payload carries the
    // elastic keys, report usage and warn when the org is running in the elastic
    // overflow band (usage above the standard daily async limit). Orgs without
    // the beta simply don't return these keys — silently skip them.
    const byName = new Map(rows.map((r) => [r.name, r]));
    const elastic = byName.get('DailyAsyncApexElasticExecutions');
    const processed = byName.get('DailyAsyncApexProcessed');
    let overflow = false;
    if (elastic || processed) {
      const standardMax = byName.get('DailyAsyncApexExecutions')?.max ?? 0;
      const src = processed ?? elastic;
      const used = (src.max ?? 0) - (src.remaining ?? 0);
      overflow = standardMax > 0 && used > standardMax;
      findings.push({
        name: 'DailyAsyncApexElastic (Beta)',
        used,
        standardLimit: standardMax,
        elasticLimit: elastic?.max ?? null,
        overflow,
        detail: overflow
          ? `Async Apex usage (${used}) exceeds the standard daily limit (${standardMax}) — running in the elastic overflow band`
          : 'Elastic async Apex available; usage within the standard daily limit',
      });
    }

    const overflowNote = overflow ? '; async Apex is in the elastic overflow band (Beta)' : '';
    return result(id, title, thresholdFindings.length || overflow ? 'warn' : 'ok',
      (thresholdFindings.length
        ? `${thresholdFindings.length} limit(s) at or above ${Math.round(warnThreshold * 100)}% usage`
        : 'All org limits have headroom') + overflowNote,
      findings);
  } catch (err) {
    return errored(id, title, err);
  }
}

/**
 * Recent async-Apex failures (batch / queueable / scheduled jobs).
 */
export async function checkErrors(orgAlias, { lookbackDays = MONITOR_DEFAULTS.errorLookbackDays } = {}) {
  const id = 'errors';
  const title = 'Recent Apex job failures';
  try {
    const since = ISODate(Date.now() - lookbackDays * DAY_MS);
    const records = await query(
      orgAlias,
      `SELECT Id, JobType, ApexClass.Name, Status, ExtendedStatus, NumberOfErrors, CompletedDate ` +
        `FROM AsyncApexJob WHERE Status = 'Failed' AND CompletedDate >= ${since} ` +
        `ORDER BY CompletedDate DESC LIMIT 200`,
    );
    const findings = records.map((r) => ({
      job: r.ApexClass?.Name ?? r.JobType,
      type: r.JobType,
      errors: r.NumberOfErrors ?? 0,
      status: r.ExtendedStatus,
      date: r.CompletedDate,
    }));
    return result(id, title, findings.length ? 'fail' : 'ok',
      findings.length
        ? `${findings.length} failed Apex job(s) in the last ${lookbackDays} days`
        : `No failed Apex jobs in the last ${lookbackDays} days`,
      findings);
  } catch (err) {
    return errored(id, title, err);
  }
}

/**
 * Security health-check score (Tooling API). Flags a score below the floor.
 */
export async function checkHealth(orgAlias, { minScore = MONITOR_DEFAULTS.healthMinScore } = {}) {
  const id = 'health';
  const title = 'Security health check';
  try {
    const rows = await query(orgAlias, 'SELECT Score FROM SecurityHealthCheck', { tooling: true });
    const score = rows[0]?.Score;
    if (score == null) {
      // No rows means the check failed silently or the user lacks permission —
      // not a healthy org. Surface it as a warning rather than a false 'ok'.
      return result(id, title, 'warn', 'Security health-check score unavailable (no rows returned)', []);
    }
    const rounded = Math.round(score);
    return result(id, title, rounded < minScore ? 'warn' : 'ok',
      `Security health-check score: ${rounded}% (floor ${minScore}%)`,
      [{ score: rounded, floor: minScore }]);
  } catch (err) {
    return errored(id, title, err);
  }
}

/**
 * Org info / instance — informational, with a trial/expiration warning. Also
 * reports the org's release version (and preview status) when determinable.
 */
export async function checkOrgInfo(orgAlias, { trialWarnDays = MONITOR_DEFAULTS.orgInfoTrialWarnDays, timeoutMs } = {}) {
  const id = 'org-info';
  const title = 'Org info';
  try {
    const rows = await query(
      orgAlias,
      `SELECT Name, InstanceName, OrganizationType, IsSandbox, TrialExpirationDate FROM Organization LIMIT 1`,
      { timeoutMs },
    );
    const org = rows[0];
    if (!org) return result(id, title, 'warn', 'Organization record unavailable', []);
    const releaseInfo = await detectOrgRelease(orgAlias, { timeoutMs });
    const finding = {
      name: org.Name,
      instance: org.InstanceName,
      type: org.OrganizationType,
      sandbox: org.IsSandbox,
      trialExpires: org.TrialExpirationDate ?? null,
      release: releaseInfo?.release ?? null,
      releaseApiVersion: releaseInfo?.apiVersion ?? null,
      preview: releaseInfo?.preview ?? null,
    };
    const releaseNote = releaseInfo
      ? ` — ${releaseInfo.release}${releaseInfo.preview ? ' (preview instance)' : ''}`
      : '';
    let status = 'ok';
    let summary = `${org.OrganizationType} on ${org.InstanceName}${org.IsSandbox ? ' (sandbox)' : ''}${releaseNote}`;
    if (org.TrialExpirationDate) {
      const daysLeft = Math.ceil((new Date(org.TrialExpirationDate).getTime() - Date.now()) / DAY_MS);
      finding.daysLeft = daysLeft;
      if (daysLeft <= trialWarnDays) {
        status = 'warn';
        summary = `Trial/expiration in ${daysLeft} day(s) (${org.InstanceName})`;
      }
    }
    return result(id, title, status, summary, [finding]);
  } catch (err) {
    return errored(id, title, err);
  }
}

/**
 * Recent deployment health (Tooling DeployRequest) — fails when the most recent
 * deployment failed, warns when any in the window failed.
 */
export async function checkDeployHistory(orgAlias, { lookback = MONITOR_DEFAULTS.deployHistoryLookback } = {}) {
  const id = 'deploy-history';
  const title = 'Recent deployments';
  try {
    // lookback is interpolated into SOQL LIMIT and may come from user config —
    // coerce to a safe integer (the checkApiVersions pattern).
    const lim = Number.parseInt(lookback, 10);
    if (!Number.isFinite(lim)) throw new Error(`monitoring.deployHistoryLookback must be a number, got: ${lookback}`);
    const rows = await query(
      orgAlias,
      `SELECT Status, StartDate, CompletedDate, NumberComponentErrors, CreatedBy.Name FROM DeployRequest ` +
        `ORDER BY CompletedDate DESC NULLS LAST LIMIT ${lim}`,
      { tooling: true },
    );
    if (rows.length === 0) return result(id, title, 'ok', 'No recent deployments found', []);
    const failed = rows.filter((r) => r.Status === 'Failed' || (r.NumberComponentErrors ?? 0) > 0);
    const latestFailed = rows[0].Status === 'Failed';
    const findings = failed.map((r) => ({
      status: r.Status,
      errors: r.NumberComponentErrors ?? 0,
      user: r.CreatedBy?.Name,
      date: r.CompletedDate ?? r.StartDate,
    }));
    const status = latestFailed ? 'fail' : failed.length ? 'warn' : 'ok';
    return result(id, title, status,
      latestFailed
        ? 'Most recent deployment failed'
        : failed.length
          ? `${failed.length} of last ${rows.length} deployment(s) failed`
          : `Last ${rows.length} deployment(s) succeeded`,
      findings);
  } catch (err) {
    // DeployRequest is a Tooling object that some orgs/permissions reject.
    return degraded(id, title, err, 'Deployment history');
  }
}

// At most this many EventLogFile rows are read per run (one daily log per day, so
// a window longer than this is cut, and the summary says so).
const API_USAGE_MAX_LOGS = 50;
// A log larger than this is not downloaded: the CSV arrives inside sf's JSON
// envelope and is held in memory several times over while it is parsed.
const API_USAGE_MAX_LOG_BYTES = 32 * 1024 * 1024;

const utcDay = (d) => new Date(d).toISOString().slice(0, 10);
const megabytes = (bytes) => `${(bytes / (1024 * 1024)).toFixed(1)} MB`;

/** The UTC day of an EventLogFile LogDate ("2026-12-17T00:00:00.000+0000"), or null when it cannot be read. */
function logDateDay(logDate) {
  if (typeof logDate !== 'string' || !logDate.trim()) return null;
  const ms = Date.parse(logDate.trim().replace(/([+-]\d{2})(\d{2})$/, '$1:$2'));
  return Number.isFinite(ms) ? utcDay(ms) : null;
}

/**
 * Legacy/deprecated API usage. Downloads each daily ApiTotalUsage event log of
 * the lookback window (the N whole UTC days before today), counts its calls by
 * API_VERSION and warns only for calls on a retired version (30.0 and below) or
 * a deprecated one (31.0-40.0). A log alone is not a finding: that event type
 * records every API call. Only daily logs are queried; an org with none falls
 * back to the logs of any interval.
 *
 * Status:
 * - 'ok' when every log that exists was read and holds no retired or deprecated
 *   call. A day of the window with no log is NOT a warning: an org without Event
 *   Monitoring keeps one day of these logs (Salesforce Help, Event Monitoring
 *   FAQ: "1-day data retention"; longer with Event Monitoring), a day with no
 *   API calls has no log, and yesterday's log is written some hours into today.
 * - 'warn' for retired or deprecated calls, and whenever something that exists
 *   was not read: EventLogFile not accessible, a query result that cannot be
 *   read, a log that cannot be downloaded or read (or is too large to read
 *   safely), a LogDate that cannot be read, and the row limit.
 * The summary always says how many days of the window were read, so an 'ok'
 * over one day is not mistaken for an 'ok' over the whole window.
 */
export async function checkDeprecatedApi(orgAlias, { lookbackDays = MONITOR_DEFAULTS.deprecatedApiLookbackDays } = {}) {
  const id = 'deprecated-api';
  const title = 'Legacy API usage';
  try {
    return await readApiUsageLogs(id, title, orgAlias, lookbackDays);
  } catch (err) {
    // Like every other check: never throw, so runMonitor keeps the other results.
    return errored(id, title, err);
  }
}

async function readApiUsageLogs(id, title, orgAlias, lookbackDays) {
  const days = Number.parseInt(lookbackDays, 10);
  if (!Number.isFinite(days) || days < 1) {
    return errored(id, title, new Error(`monitoring.deprecatedApiLookbackDays must be a whole number of days, got: ${lookbackDays}`));
  }
  const today = Date.parse(`${utcDay(Date.now())}T00:00:00Z`);
  const windowDays = Array.from({ length: days }, (_, i) => utcDay(today - (days - i) * DAY_MS));
  const base =
    `SELECT Id, LogDate, Interval, LogFileLength FROM EventLogFile ` +
    `WHERE EventType = 'ApiTotalUsage' AND LogDate >= ${ISODate(today - days * DAY_MS)}`;
  const order = ` ORDER BY LogDate DESC LIMIT ${API_USAGE_MAX_LOGS}`;

  let rows;
  let dailyOnly = true;
  try {
    rows = await query(orgAlias, `${base} AND Interval = 'Daily'${order}`, { strict: true });
    if (!rows.length) {
      // No daily logs (hourly logging only, or an org that sets no Interval): read what there is.
      dailyOnly = false;
      rows = await query(orgAlias, `${base}${order}`, { strict: true });
    }
  } catch (err) {
    if (err?.code === 'SFDT_QUERY_UNREADABLE') {
      return result(id, title, 'warn',
        `Legacy API usage unknown: could not read the EventLogFile query result (${oneLine(err.message)})`, []);
    }
    return result(id, title, 'warn',
      `Legacy API usage unavailable (EventLogFile not accessible — requires API/Event Monitoring): ${oneLine(err?.message)}`,
      []);
  }
  if (!rows.length) {
    // Nothing to read is not a fault, and it is not evidence either: say both.
    return result(id, title, 'ok',
      `Nothing was read: no API Total Usage log exists for the last ${days} days (covering 0 of the last ${days} days). ` +
        `That is normal when the org made no API calls, when yesterday's log is not written yet, or when the org ` +
        `generates no event log files; it is not a finding that no call used a retired or deprecated version`,
      []);
  }

  const rowLimitReached = rows.length >= API_USAGE_MAX_LOGS;
  const logs = dailyOnly ? rows.filter((r) => !r.Interval || r.Interval === 'Daily') : rows;
  const byVersion = new Map();
  const unread = [];
  const undated = [];
  const readDays = new Set();
  const loggedDays = new Set();
  let total = 0;
  for (const log of logs) {
    const logDay = logDateDay(log.LogDate);
    if (logDay) loggedDays.add(logDay);
    else undated.push(log.Id);
    const label = `log ${log.Id}${logDay ? ` of ${logDay}` : ''}`;
    const size = Number(log.LogFileLength);
    if (Number.isFinite(size) && size > API_USAGE_MAX_LOG_BYTES) {
      unread.push(`${label} is ${megabytes(size)}, over the ${megabytes(API_USAGE_MAX_LOG_BYTES)} this check downloads`);
      continue;
    }
    const got = await downloadEventLogFile(orgAlias, log.Id);
    if (got.error) {
      unread.push(`${label}: ${got.error}`);
      continue;
    }
    const counted = countCallsByApiVersion(got.csv);
    if (!counted.hasVersionColumn) {
      unread.push(`${label}: no API_VERSION column in the log`);
      continue;
    }
    total += counted.total;
    if (logDay) readDays.add(logDay);
    for (const [v, n] of counted.byVersion) byVersion.set(v, (byVersion.get(v) ?? 0) + n);
  }

  const findings = [...byVersion.entries()]
    .map(([version, calls]) => ({ version, calls, band: apiVersionBand(version) }))
    .filter((f) => f.band)
    .sort((a, b) => Number.parseFloat(a.version) - Number.parseFloat(b.version))
    .map((f) => ({
      name: `API ${f.version}: ${f.calls} call(s), ${f.band === 'retired' ? 'retired (calls fail)' : 'deprecated (calls fail from Summer \'28)'}`,
      ...f,
    }));
  const sum = (band) => findings.filter((f) => f.band === band).reduce((n, f) => n + f.calls, 0);
  const retired = sum('retired');
  const deprecated = sum('deprecated');
  const read = logs.length - unread.length;
  const daysRead = windowDays.filter((d) => readDays.has(d)).length;
  const missing = windowDays.filter((d) => !loggedDays.has(d));
  const coverage = `covering ${daysRead} of the last ${days} days`;

  // Something that exists was not read (or not placed on a day): these make the status 'warn'.
  const gaps = [];
  if (unread.length) gaps.push(`${unread.length} of ${logs.length} log file(s) could not be read (${oneLine(unread[0])})`);
  if (undated.length) {
    gaps.push(`${undated.length} log file(s) have a LogDate that could not be read, so their day is not counted ` +
      `(log ${oneLine(undated[0])})`);
  }
  if (rowLimitReached) gaps.push(`only the newest ${API_USAGE_MAX_LOGS} logs were read (the ${API_USAGE_MAX_LOGS}-log limit)`);

  // Days with no log are context, not a fault: they never change the status. Not
  // said when the row limit cut the list, or when a log could not be placed on a
  // day: then a day without a log here may well have one.
  const notes = [...gaps];
  if (missing.length && !rowLimitReached && !undated.length) {
    const shown = missing.slice(0, 5).join(', ') + (missing.length > 5 ? ', …' : '');
    notes.push(`no log exists for the other ${missing.length} day(s) (${shown}), which is normal: one day of logs is ` +
      `kept without Event Monitoring, a day with no API calls has no log, and yesterday's log may not be written yet`);
  }
  const noteText = notes.length ? `; ${notes.join('; ')}` : '';

  let summary;
  if (findings.length) {
    summary = `${retired + deprecated} of ${total} API call(s) in ${read} log file(s) ${coverage} ` +
      `used a retired or deprecated version: ${retired} on API ${RETIRED_MAX}.0 and below (retired), ` +
      `${deprecated} on API ${RETIRED_MAX + 1}.0-${DEPRECATED_MAX}.0 (deprecated)${noteText}`;
  } else if (gaps.length) {
    summary = `Legacy API usage not fully read: ${total} API call(s) in ${read} log file(s) ${coverage}, ` +
      `none on a retired or deprecated version${noteText}`;
  } else {
    summary = `${total} API call(s) in ${read} log file(s) ${coverage}, none on a retired or deprecated version${noteText}`;
  }
  return result(id, title, findings.length || gaps.length ? 'warn' : 'ok', summary, findings);
}

/**
 * Paused flow interviews — interviews stuck in a Paused state (often a Wait
 * element with no resume) that can pile up and mask automation problems.
 */
export async function checkFlowErrors(orgAlias) {
  const id = 'flow-errors';
  const title = 'Paused flow interviews';
  try {
    const rows = await query(
      orgAlias,
      `SELECT InterviewLabel, CurrentElement, CreatedDate FROM FlowInterview ` +
        `WHERE InterviewStatus = 'Paused' ORDER BY CreatedDate ASC LIMIT 200`,
    );
    const findings = rows.map((r) => ({ name: r.InterviewLabel, element: r.CurrentElement, date: r.CreatedDate }));
    return result(id, title, findings.length ? 'warn' : 'ok',
      findings.length
        ? `${findings.length} paused flow interview(s) (potentially stuck)`
        : 'No paused flow interviews',
      findings);
  } catch (err) {
    // FlowInterview / InterviewStatus is not queryable in every org.
    return degraded(id, title, err, 'Paused flow interviews');
  }
}

export const CHECKS = {
  limits: checkLimits,
  errors: checkErrors,
  health: checkHealth,
  'org-info': checkOrgInfo,
  'deploy-history': checkDeployHistory,
  'deprecated-api': checkDeprecatedApi,
  'flow-errors': checkFlowErrors,
};

export const CHECK_IDS = Object.keys(CHECKS);

/**
 * Full metadata backup — retrieves every metadata member from the org into a
 * timestamped directory under the configured backup root. Reuses the org
 * inventory and the parallel-retrieve engine.
 *
 * @param {string} orgAlias
 * @param {object} config - loaded sfdt config
 * @param {object} [options]
 * @param {function} [options.onProgress]
 * @returns {Promise<{id, title, status, summary, findings, outDir}>}
 */
export async function runBackup(orgAlias, config, { onProgress } = {}) {
  const id = 'backup';
  const title = 'Metadata backup';
  try {
    const backupRoot = path.isAbsolute(config.monitoring?.backupDir ?? 'monitoring-backup')
      ? config.monitoring.backupDir
      : path.join(config._projectRoot ?? process.cwd(), config.monitoring?.backupDir ?? 'monitoring-backup');
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const outDir = path.join(backupRoot, `${sanitize(orgAlias)}-${stamp}`);

    const inventory = await fetchOrgInventory(orgAlias, config);
    await fs.ensureDir(outDir);

    const { retrieved, total, errors } = await parallelRetrieve(inventory, config, {
      cwd: outDir,
      onProgress,
    });

    const status = errors.length > 0 ? 'warn' : 'ok';
    return {
      id,
      title,
      status,
      summary: `Backed up ${retrieved}/${total} component(s)${errors.length ? `, ${errors.length} batch error(s)` : ''} to ${outDir}`,
      findings: errors.slice(0, 20).map((e) => ({ batch: e.batch, error: oneLine(e.error) })),
      outDir,
      retrieved,
      total,
    };
  } catch (err) {
    return errored(id, title, err);
  }
}

/**
 * Run monitoring checks (and optionally backup) and assemble a snapshot.
 *
 * @param {string} orgAlias
 * @param {object} config
 * @param {object} [options]
 * @param {string[]} [options.checks] - subset of CHECK_IDS; defaults to all.
 * @param {boolean} [options.backup] - also run a metadata backup.
 * @param {object} [options.params] - per-check overrides keyed by id.
 */
export async function runMonitor(orgAlias, config, { checks = CHECK_IDS, backup = false, params = {} } = {}) {
  const selected = checks.filter((cid) => CHECKS[cid]);
  // Checks are independent and self-contained (each catches its own errors), so
  // run them concurrently. Backup runs after, only when requested.
  const results = await Promise.all(selected.map((cid) => CHECKS[cid](orgAlias, params[cid] ?? {})));
  if (backup) results.push(await runBackup(orgAlias, config, params.backup ?? {}));

  return { timestamp: new Date().toISOString(), org: orgAlias, checks: results, summary: summarize(results) };
}

function sanitize(s) {
  return String(s).replace(/[^a-z0-9_-]/gi, '_');
}

