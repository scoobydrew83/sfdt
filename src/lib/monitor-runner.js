import path from 'path';
import fs from 'fs-extra';
import { lstatSync, readdirSync, realpathSync } from 'node:fs';
import { readdir, rm } from 'node:fs/promises';
import { execa } from 'execa';
import { ORG_HEALTH_THRESHOLDS } from '@sfdt/flow-core';
import { query, safeParse, toSoqlDate } from './org-query.js';
import { result, errored, degraded, unreadable, oneLine, summarize } from './check-result.js';
import { fetchOrgInventory } from './org-inventory.js';
import { parallelRetrieve, stagingDirName } from './parallel-retrieve.js';
import { ACCESS_TYPES, completeAccessFiles } from './access-retrieve.js';
import { forceIgnoredDirectory } from './forceignore.js';
import { expectedGaApiVersion, detectOrgRelease } from './org-release.js';
import { fetchRecordCounts, LARGE_OBJECT_ROWS } from './record-counts.js';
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
 * security health-check score, and a metadata backup. Each check returns the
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
  recordGrowthWarnPercent: 25,
  recordGrowthMinRecords: 10000,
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
    const releaseInfo = await detectOrgRelease(orgAlias, {
      timeoutMs,
      org: {
        isSandbox: org.IsSandbox,
        organizationType: org.OrganizationType,
        trialExpirationDate: org.TrialExpirationDate,
      },
    });
    const finding = {
      name: org.Name,
      instance: org.InstanceName,
      type: org.OrganizationType,
      sandbox: org.IsSandbox,
      trialExpires: org.TrialExpirationDate ?? null,
      release: releaseInfo?.release ?? null,
      releaseApiVersion: releaseInfo?.apiVersion ?? null,
      preview: releaseInfo?.preview ?? null,
      aheadOfCalendar: releaseInfo?.aheadOfCalendar ?? null,
    };
    const releaseTag = releaseInfo?.preview
      ? ' (preview instance)'
      : releaseInfo?.aheadOfCalendar
        ? ' (new release, ahead of the calendar)'
        : '';
    const releaseNote = releaseInfo ? ` — ${releaseInfo.release}${releaseTag}` : '';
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

/**
 * Apex that does not compile, or compiles with warnings — `sf apex get
 * compile-status` (GA, @salesforce/plugin-apex). It reads the Tooling
 * apexCompileResults resource, which only lists classes and triggers with
 * problems or warnings, so it is cheap; it needs API 68.0 or later. Invalid
 * code is a `warn`, not a `fail`, so adding the check does not turn an
 * existing scheduled monitor red; it degrades to `warn` when the org or CLI
 * cannot answer.
 */
export async function checkApexCompile(orgAlias) {
  const id = 'apex-compile';
  const title = 'Apex compile status';
  try {
    const run = await execa('sf', ['apex', 'get', 'compile-status', '--target-org', orgAlias, '--json']);
    const parsed = safeParse(run?.stdout);
    if (parsed == null || typeof parsed !== 'object') {
      return unreadable(id, title, 'Apex compile status', 'sf apex get compile-status printed output that is not JSON');
    }
    const rows = parsed.result?.results;
    if (!Array.isArray(rows)) {
      return unreadable(id, title, 'Apex compile status', 'sf apex get compile-status printed JSON without a result.results list');
    }
    const first = (list) => (list?.[0] ? `Ln ${list[0].line}, Col ${list[0].column} - ${oneLine(list[0].message)}` : undefined);
    const findings = rows.map((r) => {
      const problems = r.problems?.length ?? 0;
      const warnings = r.warnings?.length ?? 0;
      return {
        name: r.namespace ? `${r.namespace}.${r.name}` : r.name,
        valid: r.success !== false && problems === 0,
        problems,
        warnings,
        first: first(r.problems) ?? first(r.warnings),
      };
    });
    findings.sort((a, b) => Number(a.valid) - Number(b.valid));
    const invalid = findings.filter((f) => !f.valid).length;
    const warned = findings.filter((f) => f.warnings > 0).length;
    return result(id, title, findings.length ? 'warn' : 'ok',
      findings.length
        ? `${invalid} Apex class(es) or trigger(s) do not compile; ${warned} with compiler warnings`
        : 'No Apex compiler problems or warnings',
      findings);
  } catch (err) {
    // Needs API 68.0+ and the apexCompileResults resource; older CLIs lack the command.
    return degraded(id, title, err, 'Apex compile status');
  }
}

/**
 * The previous `record-counts` result for the same org, from the last monitor
 * snapshot (logs/monitor-latest.json), as `{ timestamp, counts }`. "Same org"
 * means the same alias AND the same org id: an alias can be re-pointed to
 * another org, so a snapshot without an org id, or a current org whose id is
 * unknown, is not a baseline (the check then behaves as on a first run).
 *
 * @param {object|null} snapshot
 * @param {{ org: string, orgId: string|null }} current
 */
export function previousRecordCounts(snapshot, current) {
  const { org, orgId } = current && typeof current === 'object' ? current : {};
  if (!snapshot || !org || snapshot.org !== org) return undefined;
  if (!orgId || !snapshot.orgId || snapshot.orgId !== orgId) return undefined;
  const prev = (snapshot.checks ?? []).find((c) => c.id === 'record-counts' && c.counts);
  return prev ? { timestamp: snapshot.timestamp, counts: prev.counts } : undefined;
}

/**
 * Read the record-counts baseline for `current` from the last snapshot file.
 * Best effort: a missing or unreadable file means no baseline.
 */
export async function loadRecordCountsBaseline(snapshotPath, current) {
  try {
    return previousRecordCounts(await fs.readJson(snapshotPath), current);
  } catch {
    return undefined;
  }
}

/**
 * Per-object record growth — `sf org list sobject record-counts` (GA,
 * @salesforce/plugin-limits). Counts are approximate and lag (Storage Usage).
 * Warns when an object with at least `minRecords` records grew by
 * `warnPercent` or more since the previous snapshot; lists objects over
 * 200,000 records (the large-object line for selective trigger queries) for
 * context. The full counts ride on the result (`counts`) so the next run can
 * compare. sf leaves out objects with no counted records, so an object missing
 * from this run's answer is not growth and is not reported as a drop either:
 * missing means "no records counted", which only ever shrinks a count.
 */
export async function checkRecordCounts(orgAlias, {
  warnPercent = MONITOR_DEFAULTS.recordGrowthWarnPercent,
  minRecords = MONITOR_DEFAULTS.recordGrowthMinRecords,
  previous,
} = {}) {
  const id = 'record-counts';
  const title = 'Record growth';
  try {
    const counts = await fetchRecordCounts(orgAlias);
    const before = previous?.counts ?? null;
    const grown = [];
    if (before) {
      for (const [name, count] of Object.entries(counts)) {
        const was = before[name];
        if (typeof was !== 'number' || was <= 0 || count < minRecords) continue;
        const growthPercent = Math.round(((count - was) / was) * 100);
        if (growthPercent >= warnPercent) {
          grown.push({ name, count, previous: was, growthPercent, large: count > LARGE_OBJECT_ROWS });
        }
      }
      grown.sort((a, b) => b.growthPercent - a.growthPercent);
    }
    const listed = new Set(grown.map((g) => g.name));
    const large = Object.entries(counts)
      .filter(([name, count]) => count > LARGE_OBJECT_ROWS && !listed.has(name))
      .sort((a, b) => b[1] - a[1])
      .map(([name, count]) => ({ name, count, large: true }));
    const since = previous?.timestamp ? String(previous.timestamp).slice(0, 10) : null;
    const largeCount = large.length + grown.filter((g) => g.large).length;
    const parts = [
      grown.length
        ? `${grown.length} object(s) grew ${warnPercent}% or more since ${since ?? 'the previous snapshot'}`
        : before
          ? `No object grew ${warnPercent}% or more since ${since ?? 'the previous snapshot'}`
          : null,
      `${largeCount} object(s) over 200,000 records`,
      before ? null : 'no previous snapshot to compare (growth shows from the next run)',
    ].filter(Boolean);
    return {
      ...result(id, title, grown.length ? 'warn' : 'ok', `${parts.join('; ')} (approximate counts)`, [...grown, ...large]),
      counts,
    };
  } catch (err) {
    if (err?.unreadable) return unreadable(id, title, 'Record counts', err.message);
    return degraded(id, title, err, 'Record counts');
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
  'apex-compile': checkApexCompile,
  'record-counts': checkRecordCounts,
};

export const CHECK_IDS = Object.keys(CHECKS);

/**
 * Where `absPath` really is on disk: every symbolic link on the way followed.
 *
 * The path does not have to exist. The deepest part that does is resolved and
 * the rest, which has nothing on disk that could be a link, is appended as it is
 * written. A link that cannot be followed (it leads nowhere, or in a circle)
 * throws: nobody can say where a write through it would land.
 *
 * @param {string} absPath - absolute path
 * @returns {string}
 */
function physicalPath(absPath) {
  const rest = [];
  let existing = absPath;
  for (;;) {
    try {
      // lstat: a link that leads nowhere still "exists" here, and must not be
      // skipped as if it were a folder that is only missing.
      lstatSync(existing);
      break;
    } catch (err) {
      // ELOOP belongs to the path as it is: its parent would look clean.
      if (err?.code === 'ELOOP') throw err;
      const parent = path.dirname(existing);
      if (parent === existing) break;
      rest.unshift(path.basename(existing));
      existing = parent;
    }
  }
  return path.join(realpathSync(existing), ...rest);
}

/**
 * The first symbolic link among the path parts below `root`, down to and
 * including `target`; null when there is none. `root` itself is not looked at,
 * and a part that is not on disk is not a link.
 *
 * @param {string} root - absolute directory
 * @param {string} target - absolute path at or below `root`
 * @returns {string|null} absolute path of the link
 */
function symlinkBelow(root, target) {
  const parts = path.relative(root, target).split(path.sep).filter(Boolean);
  for (let i = 0; i < parts.length; i++) {
    const candidate = path.join(root, ...parts.slice(0, i + 1));
    try {
      if (lstatSync(candidate).isSymbolicLink()) return candidate;
    } catch {
      // Nothing there (yet): nothing that could be a link.
    }
  }
  return null;
}

/**
 * Where a backup of `orgAlias` goes: a timestamped directory under
 * `monitoring.backupDir`.
 *
 * The directory has to be inside the project, because a project's config must
 * not send files anywhere else, and outside its package directories, because a
 * backup must not land in the working source tree. The Salesforce CLI checks
 * neither: it retrieves into a throwaway project (src/lib/throwaway-project.js),
 * and sfdt moves the files. So both conditions are checked here, before anything
 * is retrieved, with the config key named.
 *
 * Both are checked on where the paths LEAD, not on how they are spelled. A
 * write follows symbolic links, so a `backups` that is a link to
 * `force-app/main/default`, or to a folder outside the project, passes any
 * comparison of names and then puts the org's metadata over the working source
 * tree or outside the project. A cloned repository can bring such a link along.
 * The project root and the package directories are resolved the same way, so a
 * project reached through a link is not refused for it and a package directory
 * that is a link is still recognised.
 *
 * A link that leads to an ordinary folder of the project is refused as well,
 * with the link named: the files would be in another folder than the one that is
 * configured, and where the link leads can change between this check and the
 * moves. The Salesforce CLI does the same for its own retrieves (the
 * `StandardWriter` of @salesforce/source-deploy-retrieve 13.14.5 writes no file
 * through a symbolic link below the project directory). The directory has to be
 * a real one all the way down from the project root.
 *
 * A third condition is checked the way the Salesforce CLI reads it, on the path
 * as it is spelled: `.forceignore` must not exclude the directory. The file that
 * applies is the nearest `.forceignore` at or above the directory, looked for up
 * to the filesystem root, so it need not be the project's. With one, the
 * Salesforce CLI normally writes nothing into a directory that the rules of the
 * file exclude, or that has, below the folder holding the file, a path part
 * starting with a dot (or one of the few other names it normally skips), and
 * still reports the retrieve as successful, so the backup would be an empty
 * folder. Such a part is refused even where a rule of the file would re-include
 * it. The file applies in the throwaway projects too: it is copied there, and
 * the folders keep their places relative to it. With none it excludes nothing
 * and nothing is refused on this ground (src/lib/forceignore.js).
 *
 * Last, the timestamped folder itself must not hold anything yet: the backup
 * counts the files in it afterwards, and files that were already there would be
 * counted as retrieved by this run.
 *
 * Before any of that: a `monitoring.backupDir` that config loading itself
 * refused (`config._refusedSettings`) stops the backup. The loader has already
 * removed the value, so without this the backup would run into the default
 * folder and succeed.
 *
 * What this cannot rule out: a link put in place after the check and before the
 * files are moved. The returned paths are the configured ones, unresolved.
 *
 * @param {string} orgAlias
 * @param {object} config - loaded sfdt config
 * @returns {{ projectRoot: string, outDir: string }}
 */
export function resolveBackupDir(orgAlias, config) {
  // Config loading drops a `monitoring.backupDir` that is absolute or has a `..`
  // part, also one that names a directory inside the project, and warns
  // (src/lib/config-trust.js, `isPathWithinRoot`). Carrying on with the default
  // would put a backup where nobody asked for it and report success.
  if (config._refusedSettings?.includes('monitoring.backupDir')) {
    throw new BackupRefused(
      'monitoring.backupDir was refused when the config was loaded: its value leads outside the project ' +
        '(see the warning printed with this result). No backup was made; the default folder is not used instead.',
      'Set it to a directory inside the project, such as "monitoring-backup".',
    );
  }
  const projectRoot = path.resolve(config._projectRoot ?? process.cwd());
  const configured = config.monitoring?.backupDir ?? 'monitoring-backup';
  const backupRoot = path.resolve(projectRoot, configured);

  const within = (parent, child) => {
    const rel = path.relative(parent, child);
    return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
  };

  let realBackupRoot;
  try {
    realBackupRoot = physicalPath(backupRoot);
  } catch (err) {
    // ENOENT here is a link whose target is missing (a folder that is only missing
    // was walked past above); ELOOP is a link that leads back to itself.
    const why = ['ENOENT', 'ELOOP'].includes(err?.code)
      ? `is, or is below, a symbolic link that cannot be followed (${err.code})`
      : `cannot be resolved on disk (${err?.code ?? err?.message ?? 'unknown error'}); it may be, or be below, a symbolic link`;
    throw new BackupRefused(
      `monitoring.backupDir ("${configured}") ${why}, so there is no telling where a backup would land.`,
      'Use a real directory inside the project, such as "monitoring-backup".',
    );
  }
  // A directory that cannot be resolved cannot hold the backup directory either:
  // fall back to its spelling rather than fail on a path nobody asked about.
  const physicalOrSelf = (p) => {
    try {
      return physicalPath(p);
    } catch {
      return p;
    }
  };
  const realProjectRoot = physicalOrSelf(projectRoot);
  // Named in the message when the place the files would land is not the place configured.
  const viaLink =
    realBackupRoot === path.join(realProjectRoot, path.relative(projectRoot, backupRoot))
      ? ''
      : ` leads through a symbolic link to ${realBackupRoot}`;

  if (!within(projectRoot, backupRoot) || !within(realProjectRoot, realBackupRoot)) {
    throw new BackupRefused(
      `monitoring.backupDir ("${configured}")${viaLink && `${viaLink}, but`} must be inside the project (${projectRoot}): ` +
        'a backup is not written anywhere else.',
      'Use a path relative to the project root, such as "monitoring-backup".',
    );
  }
  const packageDirs = (config.packageDirectories?.map((d) => d?.path).filter(Boolean)) ?? [];
  const overlapping = packageDirs.find((dir) => {
    const packageDir = path.resolve(projectRoot, dir);
    return within(packageDir, backupRoot) || within(physicalOrSelf(packageDir), realBackupRoot);
  });
  if (overlapping) {
    throw new BackupRefused(
      `monitoring.backupDir ("${configured}")${viaLink && `${viaLink}, which`} is inside the package directory "${overlapping}": ` +
        'a backup must not land in the working source tree.',
      'Use a directory outside your package directories, such as "monitoring-backup".',
    );
  }

  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const outDir = path.join(backupRoot, `${sanitize(orgAlias)}-${stamp}`);

  // Whatever is left leads to an ordinary folder of the project.
  const link = symlinkBelow(projectRoot, outDir);
  if (link) {
    throw new BackupRefused(
      `monitoring.backupDir ("${configured}") is, or is below, a symbolic link: "${path.relative(projectRoot, link)}" ` +
        `leads to ${physicalOrSelf(link)}. A backup does not write through a symbolic link: ` +
        'its files would not be in the folder that is configured.',
      'Use a real directory inside the project, such as "monitoring-backup".',
    );
  }

  // Asked about the place of a batch's folder: in its throwaway project the batch
  // is retrieved into the same path, read by a copy of the same file.
  const excluded = forceIgnoredDirectory(path.join(outDir, stagingDirName(1), 'main', 'default'));
  if (excluded) {
    const consequence =
      'The Salesforce CLI normally writes nothing into such a directory and still reports success, and the backup would then be empty.';
    // The file that applies is the nearest one at or above the folder: it can be above the project.
    const forceignore = path.relative(projectRoot, excluded.file) || excluded.file;
    if (excluded.reason === 'rule') {
      throw new BackupRefused(
        `monitoring.backupDir ("${configured}") is excluded by ${forceignore}: the rules there exclude ` +
          `"${excluded.relative}", where the files would be written. ${consequence}`,
        'Remove the rule that excludes it from .forceignore (keep backups out of git with .gitignore instead), or use another directory.',
      );
    }
    const why =
      excluded.reason === 'hidden'
        ? `is in a hidden directory: "${excluded.part}" starts with a dot`
        : `has the path part "${excluded.part}", a name the Salesforce CLI normally skips`;
    throw new BackupRefused(
      `monitoring.backupDir ("${configured}") ${why} (in "${excluded.relative}", the path as ${forceignore} reads it). ${consequence}`,
      'Use a directory with no such part in its path, such as "monitoring-backup".',
    );
  }

  // The backup reports what its folder holds afterwards, so the folder has to start
  // empty: files that were already there would be counted as this run's.
  let present;
  try {
    present = readdirSync(outDir);
  } catch (err) {
    if (err?.code === 'ENOTDIR') {
      throw new BackupRefused(
        `The backup folder ${outDir} cannot be used: something with that name exists and is not a directory.`,
        'Remove it, or run the backup again (the folder name carries the time).',
        { cause: err },
      );
    }
    if (err?.code !== 'ENOENT') {
      throw new BackupRefused(`The backup folder ${outDir} cannot be read (${err?.code ?? err?.message}), so it cannot be checked to be empty.`, '', {
        cause: err,
      });
    }
    present = [];
  }
  if (present.length > 0) {
    throw new BackupRefused(
      `The backup folder ${outDir} already exists and is not empty (${present.length} entr${present.length === 1 ? 'y' : 'ies'}). ` +
        'A backup goes into a new folder, so that what the folder holds afterwards is what this run retrieved.',
      'Remove the folder, or run the backup again (the folder name carries the time).',
    );
  }

  return { projectRoot, outDir };
}

// One line of a backup finding: what happened to the components, then the reason given for it.
const FINDING_MAX_LENGTH = 700;

// How much of the reason of a refused backup is shown. The reason holds the
// configured path and the project's, which can be long; the advice that follows
// it is shown whole.
const REFUSAL_REASON_MAX_LENGTH = 600;

/**
 * The backup was refused before anything was retrieved. `reason` says what is
 * wrong with the folder, `advice` what to do about it: kept apart so that a
 * long path in the reason can never push the advice out of the summary.
 */
export class BackupRefused extends Error {
  constructor(reason, advice = '', options) {
    super(advice ? `${reason} ${advice}` : reason, options);
    this.name = 'BackupRefused';
    this.reason = reason;
    this.advice = advice;
  }
}

/** The summary of a refused backup: the reason, cut if it must be, then all of the advice. */
function refusalSummary(err) {
  const reason = oneLine(err.reason, REFUSAL_REASON_MAX_LENGTH + 1);
  const shown = reason.length > REFUSAL_REASON_MAX_LENGTH ? `${reason.slice(0, REFUSAL_REASON_MAX_LENGTH)}…` : reason;
  return `Check failed: ${shown}${err.advice ? ` ${oneLine(err.advice)}` : ''}`;
}

/**
 * How many files are below `dir`; 0 when it is not there. A folder that cannot
 * be read throws: "could not look" must never be taken for "empty".
 */
async function countFiles(dir) {
  try {
    const entries = await readdir(dir, { recursive: true, withFileTypes: true });
    return entries.filter((entry) => entry.isFile()).length;
  } catch (err) {
    if (err?.code === 'ENOENT') return 0;
    throw err;
  }
}

/**
 * Metadata backup: retrieves every metadata member the org's inventory lists
 * into a timestamped directory under the configured backup root. Reuses the org
 * inventory and the parallel-retrieve engine.
 *
 * Every retrieve names the org (`--target-org`): without it, it would read the
 * Salesforce CLI's default org. None runs in the project: each runs in a
 * throwaway project of its own (src/lib/throwaway-project.js), and the files are
 * moved from there into the backup folder. So a backup changes neither the
 * project's source nor its source-tracking store.
 *
 * What is reported is what is in the backup folder afterwards, not what the
 * retrieve was asked for. The Salesforce CLI can exit 0 having written nothing,
 * so the files are counted on disk. The folder is new or empty when the retrieve
 * starts (`resolveBackupDir` refuses any other), so every file counted is one
 * this run wrote:
 *
 * - `ok`: every component of the inventory has a file in the folder, and the
 *   files that describe access (Profile, PermissionSet, MutingPermissionSet,
 *   PermissionSetGroup) come from one request that named the whole inventory.
 * - `warn`: some could not be confirmed there, or some of those access files
 *   hold only the access for the components of their own batch, and the
 *   findings say which and why.
 * - `error`: the folder holds nothing (it is removed again), the inventory was
 *   empty, or components are missing and nothing says why.
 *
 * The Metadata API fills a Profile or PermissionSet file only with the access
 * for the components named in the same request, so the copies the batches
 * write are partial. After the batches the whole inventory is therefore asked
 * for once more, in one request, and only these files are taken from it
 * (src/lib/access-retrieve.js). When that request cannot be made or fails, the
 * batch copies stay and the backup says so: it is `warn`, never `ok`.
 *
 * @param {string} orgAlias
 * @param {object} config - loaded sfdt config
 * @param {object} [options]
 * @param {function} [options.onProgress]
 * @returns {Promise<{id, title, status, summary, findings, outDir?, retrieved?, total?, files?}>}
 */
export async function runBackup(orgAlias, config, { onProgress } = {}) {
  const id = 'backup';
  const title = 'Metadata backup';
  try {
    const { projectRoot, outDir } = resolveBackupDir(orgAlias, config);

    const inventory = await fetchOrgInventory(orgAlias, config);
    await fs.ensureDir(outDir);

    const { retrieved, total, errors, successfulMembers = [], unknownTypes = [] } = await parallelRetrieve(inventory, config, {
      targetOrg: orgAlias,
      // The project the throwaway projects are made after; no retrieve runs in it.
      cwd: projectRoot,
      outputDir: outDir,
      onProgress,
    });

    // The Profile and PermissionSet files the batches wrote hold only part of their access.
    const accessMembers = successfulMembers.filter((member) => ACCESS_TYPES.includes(member.split(':')[0]));
    let partialAccess = 0;
    if (accessMembers.length > 0 && (await countFiles(outDir)) > 0) {
      let problems;
      try {
        ({ problems } = await completeAccessFiles(inventory, config, {
          targetOrg: orgAlias,
          cwd: projectRoot,
          outputDir: outDir,
          confirmed: successfulMembers,
          unknownTypes,
        }));
      } catch (err) {
        problems = [
          {
            batch: accessMembers,
            error:
              `Only part of the access is in the backup for ${accessMembers.length} component(s) (Profile, PermissionSet and similar): ` +
              `each file holds the access for the components of its own batch only. The one request for the whole inventory ` +
              `could not be made: ${err?.message ?? err}`,
          },
        ];
      }
      errors.push(...problems);
      partialAccess = new Set(problems.flatMap((problem) => problem.batch)).size;
    }

    const files = await countFiles(outDir);
    // A finding ends with the reason the Salesforce CLI gave: room for the whole of it.
    const findings = errors.slice(0, 20).map((e) => ({ batch: e.batch, error: oneLine(e.error, FINDING_MAX_LENGTH) }));

    if (files === 0) {
      // An empty folder would pass for a backup: it does not stay.
      await rm(outDir, { recursive: true, force: true }).catch(() => {});
      const why =
        total === 0
          ? `the inventory of ${orgAlias} lists no component, so there was nothing to retrieve`
          : `the retrieve of ${total} component(s) from ${orgAlias} left no file in ${outDir}` +
            `${findings.length ? `. ${findings[0].error}` : ''}`;
      return { id, title, status: 'error', summary: `Nothing was backed up: ${why}`, findings, retrieved: 0, total, files };
    }

    const missing = total - retrieved;
    const counted = `${retrieved} of ${total} component(s) (${files} file(s))`;
    if (missing > 0 && errors.length === 0) {
      return {
        id,
        title,
        status: 'error',
        summary: `Incomplete backup: ${counted} in ${outDir}, and the retrieve gave no reason for the other ${missing}`,
        findings,
        outDir,
        retrieved,
        total,
        files,
      };
    }
    if (missing > 0 || errors.length > 0) {
      return {
        id,
        title,
        status: 'warn',
        summary:
          `Partial backup: ${counted} in ${outDir}; ${missing} not confirmed in the backup, ${errors.length} reason(s) reported` +
          (partialAccess > 0 ? `; ${partialAccess} Profile or PermissionSet file(s) hold only part of their access` : ''),
        findings,
        outDir,
        retrieved,
        total,
        files,
      };
    }
    return {
      id,
      title,
      status: 'ok',
      summary: `Backed up ${retrieved}/${total} component(s) (${files} file(s)) to ${outDir}`,
      findings,
      outDir,
      retrieved,
      total,
      files,
    };
  } catch (err) {
    // A refusal that has advice ends with it: that part is never cut away. (One
    // has none: a timestamped folder that cannot be read.)
    if (err instanceof BackupRefused) return result(id, title, 'error', refusalSummary(err), []);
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

