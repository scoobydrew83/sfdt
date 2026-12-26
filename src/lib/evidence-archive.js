import { createHash } from 'node:crypto';
import path from 'node:path';
import fs from 'fs-extra';
import { query, toSoqlDate } from './org-query.js';
import { checkHealth } from './monitor-runner.js';
import { AUDIT_DEFAULTS, classifyAuditAction } from './audit-runner.js';
import { oneLine, result, summarize } from './check-result.js';
import { ensureDirContained, isPathWithinRoot, writeFileAtomicContained } from './safe-path.js';
import { withFileLock } from './file-lock.js';
import { ARCHIVE_DIR } from './ci-templates.js';
import { listEventLogs, utcDay, wholeDaysBefore } from './api-usage-log.js';
import { callerRules, maskErrorText, matchCallerRules, readCallerLog } from './api-callers.js';

/**
 * `sfdt audit archive`: keep the evidence Salesforce deletes. An org without the
 * Event Monitoring add-on has one day of API usage logs, so a job has to fetch
 * them every day.
 *
 * What is stored, one JSON file per UTC day under
 * `<logDir>/evidence-archive/<org id>/days/`:
 * - API Total Usage and Composite API logs, reduced to callers (api-callers.js):
 *   client name (scrubbed), connected app id, user id, API family and version,
 *   SOAP login() or not, and a count. The log itself is not kept, and neither are
 *   its columns with IP addresses, URIs, request ids and session keys.
 * - Setup Audit Trail rows: id, time, action, section, user id, whether it was
 *   done as another user. The Display text and the delegate's user name are not
 *   kept: they hold names and addresses.
 * - the Security Health Check score of the day of the run.
 * User ids and client names are personal data, so the folder ignores itself in
 * git. The committed baseline holds totals only.
 *
 * Running twice changes nothing: logs are keyed by id, audit rows by day, and
 * only whole UTC days are stored. One run at a time works on an org's archive (a
 * lock, see file-lock.js), and every file is replaced in one step. Folders are 0700, files 0600.
 */

export const ARCHIVE_DEFAULTS = { days: 7, maxDays: 180, retentionDays: AUDIT_DEFAULTS.archiveRetentionDays };
export const BASELINE_FILE = path.join('.sfdt', 'evidence-baseline.json');

/** When a regression is reported (documented in USAGE.md: change both). */
export const REGRESSION = { windowDays: 7, growthFactor: 1.5, growthCalls: 100, healthDrop: 5 };

const SCHEMA = 1;
const MAX_LOGS = 2000;
const MAX_CALLERS_PER_LOG = 2000;
const AUDIT_ROWS_PER_DAY = 10_000;
/** Longer than a weekend: this many whole days in a row without a log is worth a warning. */
const SILENT_DAYS = 4;
const TREND_DAYS = 90;
const DAY_MS = 86_400_000;
const ORG_ID = /^00D[A-Za-z0-9]{12}(?:[A-Za-z0-9]{3})?$/;
const DAY_FILE = /^(\d{4}-\d{2}-\d{2})\.json$/;
const LEFTOVER = /^\.\d{4}-\d{2}-\d{2}\.json\..+\.tmp$/;

const addDays = (day, n) => utcDay(Date.parse(`${day}T00:00:00Z`) + n * DAY_MS);
const daysBetween = (from, to) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS);
const weekday = (day) => new Date(`${day}T00:00:00Z`).getUTCDay();
const orgDir = (logDir, orgId) => path.join(logDir, ARCHIVE_DIR, orgId);
const daysDir = (logDir, orgId) => path.join(orgDir(logDir, orgId), 'days');

/** What went wrong, on one line and without a username or an address: it is printed, sent and shown in CI logs. */
const problemText = (text) => oneLine(maskErrorText(text));

/** Throws when a stored day does not have the fields the code below reads. */
function checkRecord(record, day) {
  const need = (ok, what) => { if (!ok) throw new Error(`${what} is missing or not as expected`); };
  const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
  if (record?.schema !== SCHEMA) throw new Error(`unknown schema ${record?.schema}`);
  need(record.day === day, 'day');
  for (const part of ['usage', 'composite']) {
    if (record[part] === undefined) continue;
    need(isObject(record[part]) && Array.isArray(record[part].logs), `${part}.logs`);
    record[part].logs.forEach((l, i) => {
      const at = `${part}.logs[${i}]`;
      need(isObject(l) && typeof l.id === 'string' && typeof l.interval === 'string', at);
      need(Number.isFinite(l.rows) && Number.isFinite(l.unlistedCalls), `${at}.rows or unlistedCalls`);
      for (const list of ['totals', 'callers']) need(Array.isArray(l[list]) && l[list].every((e) => isObject(e) && Number.isFinite(e.calls)), `${at}.${list}`);
      need(l.columnsMissing === undefined || Array.isArray(l.columnsMissing), `${at}.columnsMissing`);
    });
  }
  if (record.auditTrail !== undefined) {
    need(isObject(record.auditTrail) && Array.isArray(record.auditTrail.rows) && record.auditTrail.rows.every(isObject), 'auditTrail.rows');
  }
}

/**
 * The stored days of one org, oldest first: Map of day to record. Only the days
 * in `withCallers` keep their caller lists, so a year of a busy org does not sit
 * in memory; the others are for totals and are never written back.
 */
async function loadDays(logDir, orgId, { withCallers, only = false }) {
  const dir = daysDir(logDir, orgId);
  const out = new Map();
  if (!(await fs.pathExists(dir))) return out;
  for (const name of (await fs.readdir(dir)).sort()) {
    const day = DAY_FILE.exec(name)?.[1];
    if (!day || (only && !withCallers.has(day))) continue;
    try {
      const record = await fs.readJson(path.join(dir, name));
      checkRecord(record, day);
      if (!withCallers.has(day)) {
        for (const l of [...(record.usage?.logs ?? []), ...(record.composite?.logs ?? [])]) delete l.callers;
      }
      out.set(day, record);
    } catch (err) {
      // GUARD(test: test/lib/evidence-archive.test.js::G06: names an archive file whose fields are missing, before it downloads or): going on would overwrite the day with less than it had
      throw new Error(`The archive file ${path.join(dir, name)} cannot be read (${oneLine(err.message)}). Move it away or restore it, then run again.`, { cause: err });
    }
  }
  return out;
}

const isDaily = (log) => (log.interval ?? 'Daily') === 'Daily';

/** Why the logs of one day do not hold the whole day for certain, or null when they do. */
export function whyPartial(logs) {
  const cut = logs.find((l) => l.incomplete);
  if (cut) return `its log was only partly read: ${cut.incomplete}`;
  return logs.every(isDaily) ? null : 'it has hourly logs, which may not cover the whole day';
}

/** A day whose API usage logs were all read completely. */
const fullyRead = (part) => part?.logs?.length > 0 && whyPartial(part.logs) === null;

/**
 * Which logs of one day to count. Of two copies of one log (the later one last) a
 * complete copy wins over a partial one, then the one with more rows, then the
 * later one. A daily log holds the whole day, so daily and hourly logs are never
 * counted together: a complete daily log wins, else the kind with more rows.
 */
export function bestLogs(logs) {
  const byId = new Map();
  for (const log of logs) {
    const held = byId.get(log.id);
    if (!held || !log.incomplete || (held.incomplete && log.rows > held.rows)) byId.set(log.id, log);
  }
  const best = [...byId.values()];
  const daily = best.filter(isDaily);
  const hourly = best.filter((l) => !isDaily(l));
  if (!daily.length || !hourly.length) return best;
  const rows = (list) => list.reduce((n, l) => n + l.rows, 0);
  return daily.some((l) => !l.incomplete) || rows(daily) >= rows(hourly) ? daily : hourly;
}

/** Totals of one part of a day over its logs, by API family, version and login(). */
function dayTotals(part) {
  const map = new Map();
  for (const t of (part?.logs ?? []).flatMap((l) => l.totals)) {
    const key = JSON.stringify([t.family, t.version, t.soapLogin]);
    const entry = map.get(key) ?? { family: t.family, version: t.version, soapLogin: t.soapLogin, calls: 0 };
    entry.calls += t.calls;
    map.set(key, entry);
  }
  return [...map.values()].sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
}

const rangeText = (list) => (list.length > 1 ? `${list[0]} to ${list.at(-1)}` : list[0]);

/**
 * Fetch the logs of one event type that the archive does not hold yet.
 * `days` is changed in place; returns what happened, in counts and days.
 */
async function collectLogs(orgAlias, eventType, part, { window, today, start, days, queryFn, readLog, onProgress }) {
  const list = await listEventLogs(orgAlias, eventType, window, { limit: MAX_LOGS, queryFn });
  const out = { found: list.logs.length, added: 0, known: 0, problems: [], columnsMissing: new Set() };
  if (list.limitReached) out.problems.push(`only the newest ${MAX_LOGS} logs were listed`);
  if (list.undated.length) out.problems.push(`${list.undated.length} log(s) have no readable date and were not stored`);
  const unread = new Set();
  for (const log of list.logs) {
    // GUARD(test: test/lib/evidence-archive.test.js::G06: fails when affected calls grow by half and by at least 100, not for less): a log of today is not complete yet
    if (!log.day || log.day >= today || !window.includes(log.day)) continue;
    const record = days.get(log.day);
    record[part] ??= { logs: [] };
    const { logs } = record[part];
    const interval = log.Interval ?? 'Daily';
    const length = Number(log.LogFileLength) || null;
    const held = logs.find((l) => l.id === log.Id);
    const coveredByDaily = interval !== 'Daily' && logs.some((l) => isDaily(l) && !l.incomplete);
    if (coveredByDaily || (held && held.length === length && !held.incomplete)) {
      out.known++;
      continue;
    }
    onProgress?.(`${eventType} log of ${log.day}`);
    const got = await readLog(orgAlias, log, { eventType, maxCallers: MAX_CALLERS_PER_LOG });
    if (got.error) {
      unread.add(log.day);
      out.problems.push(`the log of ${log.day} could not be read: ${problemText(got.error)}`);
      continue;
    }
    const incomplete = got.incomplete ? problemText(got.incomplete) : null;
    got.columnsMissing.forEach((c) => out.columnsMissing.add(c));
    const fresh = {
      id: log.Id, interval, length, rows: got.rows, incomplete, columnsMissing: got.columnsMissing,
      totals: got.totals, unlistedCalls: got.unlistedCalls, callers: got.callers,
    };
    const best = bestLogs([...logs, fresh]);
    if (incomplete) {
      out.problems.push(`the log of ${log.day} was only partly read: ${incomplete}${best.includes(fresh) ? '' : ', so what was stored before was kept'}`);
    }
    if (!best.includes(fresh)) continue;
    record[part].logs = best.sort((x, y) => x.id.localeCompare(y.id));
    delete record[part].firstLooked;
    out.added++;
  }
  // GUARD(test: test/lib/evidence-archive.test.js::G06: keeps the day on which a day without a log was first looked for): a day first looked for too late may have had a log
  for (const day of window) {
    const record = days.get(day);
    if (day < start || unread.has(day)) {
      if (record[part] && !record[part].logs.length) delete record[part];
      continue;
    }
    if (!record[part]?.logs.length) record[part] = { logs: [], firstLooked: record[part]?.firstLooked ?? today };
  }
  return out;
}

/** Store the Setup Audit Trail rows of the days that are not complete yet. */
async function collectAuditTrail(orgAlias, { window, days, queryFn }) {
  const out = { added: 0, problems: [] };
  for (const day of window) {
    const record = days.get(day);
    if (record.auditTrail?.complete) continue;
    const rows = await queryFn(
      orgAlias,
      'SELECT Id, CreatedDate, Action, Section, CreatedById, DelegateUser FROM SetupAuditTrail ' +
        `WHERE CreatedDate >= ${toSoqlDate(`${day}T00:00:00Z`)} AND CreatedDate < ${toSoqlDate(`${addDays(day, 1)}T00:00:00Z`)} ` +
        `ORDER BY CreatedDate DESC LIMIT ${AUDIT_ROWS_PER_DAY}`,
      { strict: true },
    );
    const complete = rows.length < AUDIT_ROWS_PER_DAY;
    if (!complete) out.problems.push(`${day} has more than the ${AUDIT_ROWS_PER_DAY} rows that are read per day; its oldest rows are missing`);
    out.added += rows.length - (record.auditTrail?.rows.length ?? 0);
    record.auditTrail = {
      complete,
      rows: rows
        .map((r) => ({
          id: r.Id, at: r.CreatedDate, action: r.Action ?? null, section: r.Section ?? null, by: r.CreatedById ?? null,
          delegated: Boolean(r.DelegateUser), severity: classifyAuditAction(r)?.severity ?? null,
        }))
        .sort((a, b) => a.at.localeCompare(b.at) || a.id.localeCompare(b.id)),
    };
  }
  return out;
}

const missingColumns = (got) => (got.columnsMissing.size ? [`not in the log: ${[...got.columnsMissing].join(', ')}, so what they would say is stored as unknown`] : []);

/** Days since the archive began that have no usage log, and why. */
function findGaps(days, start, today) {
  const gaps = [];
  for (let day = start; day < today; day = addDays(day, 1)) {
    const usage = days.get(day)?.usage;
    if (usage?.logs.length) continue;
    let reason = 'not-read';
    if (usage) reason = usage.firstLooked > addDays(day, 1) ? 'late' : 'no-log';
    gaps.push({ day, reason });
  }
  return gaps;
}

const affectedCallsOf = (totals) => totals.reduce((n, t) => n + (matchCallerRules(t).affected.length ? t.calls : 0), 0);

function trendOf(days, today) {
  return [...days.entries()]
    .filter(([day]) => day < today)
    .slice(-TREND_DAYS)
    .map(([day, d]) => {
      const logged = d.usage?.logs.length > 0;
      const totals = dayTotals(d.usage);
      return {
        day,
        calls: logged ? totals.reduce((n, t) => n + t.calls, 0) : null,
        affectedCalls: logged ? affectedCallsOf(totals) : null,
        complete: logged ? fullyRead(d.usage) : null,
        auditRows: d.auditTrail ? d.auditTrail.rows.length : null,
        critical: d.auditTrail ? d.auditTrail.rows.filter((r) => r.severity === 'critical').length : null,
        health: d.health ?? null,
      };
    });
}

/** The baseline is committed: it names the org by a hash and holds totals only. */
const orgKey = (orgId) => createHash('sha256').update(orgId.slice(0, 15)).digest('hex').slice(0, 16);

async function readBaseline(projectRoot, orgId) {
  const file = path.join(projectRoot, BASELINE_FILE);
  if (!(await fs.pathExists(file))) return { file: null, entry: null };
  const data = await fs.readJson(file);
  if (data?.schema !== SCHEMA || typeof data.orgs !== 'object' || data.orgs === null) throw new Error(`${BASELINE_FILE} is not a baseline this version can read`);
  const entry = data.orgs[orgKey(orgId)] ?? null;
  if (entry && !Array.isArray(entry.days)) throw new Error(`${BASELINE_FILE} has no days for this org`);
  return { file: data, entry };
}

/** The whole days of the last week whose usage logs were fully read. */
const recentFullDays = (days, today) => wholeDaysBefore(REGRESSION.windowDays, Date.parse(`${today}T00:00:00Z`)).filter((d) => fullyRead(days.get(d)?.usage));

/**
 * Compare the last week with the baseline, weekday by weekday, using only
 * weekdays that were fully read on both sides, so a missing day or a shorter
 * window cannot look like a change.
 */
function compareWithBaseline(entry, days, today, health) {
  const byWeekday = new Map(entry.days.map((d) => [weekday(d.day), d]));
  const pairs = recentFullDays(days, today)
    .map((day) => ({ day, base: byWeekday.get(weekday(day)) }))
    .filter(({ day, base }) => base && day > base.day);
  const add = (map, totals, keyOf) => {
    for (const t of totals) {
      for (const rule of matchCallerRules(t).affected) {
        const key = keyOf(rule, t);
        const e = map.get(key) ?? { rule, family: t.family, version: t.version, calls: 0 };
        e.calls += t.calls;
        map.set(key, e);
      }
    }
  };
  const pairKey = (rule, t) => JSON.stringify([rule, t.family, t.version]);
  const titles = new Map(callerRules().rules.map((r) => [r.id, r.title]));
  const findings = [];

  const known = new Map();
  for (const d of entry.days) add(known, d.totals, pairKey);
  const knownRules = new Set([...known.values()].map((e) => e.rule));
  const now = new Map();
  const nowByRule = new Map();
  const baseByRule = new Map();
  for (const { day, base } of pairs) {
    const totals = dayTotals(days.get(day).usage);
    add(now, totals, pairKey);
    add(nowByRule, totals, (rule) => rule);
    add(baseByRule, base.totals, (rule) => rule);
  }
  for (const [key, e] of now) {
    if (known.has(key)) continue;
    findings.push({
      name: `New: ${e.calls} call(s) on ${e.family ?? 'unknown API type'} ${e.version}, which the baseline does not have (${titles.get(e.rule)})`,
      kind: 'new', rule: e.rule, family: e.family, version: e.version, baseline: 0, current: e.calls,
    });
  }
  for (const [rule, e] of nowByRule) {
    // GUARD(test: test/lib/evidence-archive.test.js::G06: affected calls that grow on a weekday without any in the baseline are a): no calls on these weekdays is a baseline of zero
    const base = baseByRule.get(rule)?.calls ?? 0;
    if (knownRules.has(rule) && e.calls >= base * REGRESSION.growthFactor && e.calls - base >= REGRESSION.growthCalls) {
      findings.push({ name: `Growth: ${e.calls} affected call(s) against ${base} on the same weekdays of the baseline (${titles.get(rule)})`, kind: 'growth', rule, baseline: base, current: e.calls });
    }
  }
  const scores = Number.isFinite(entry.health) && Number.isFinite(health);
  if (scores && entry.health - health >= REGRESSION.healthDrop) {
    findings.push({ name: `Security Health Check score fell from ${entry.health} to ${health}`, kind: 'health', baseline: entry.health, current: health });
  }
  return { compared: pairs.map((p) => p.day), findings, scores };
}

/** Run one part; a failure becomes an `error` result and leaves the other parts alone. */
async function part(id, title, fn) {
  try {
    return await fn();
  } catch (err) {
    return result(id, title, 'error', `Check failed: ${problemText(err?.message)}`, []);
  }
}

/**
 * Create the archive folder of one org and return the folder every write has to
 * stay in: the project, or the log folder when it lies outside (loadConfig only
 * lets such a `logDir` through with SFDT_ALLOW_UNSAFE_CONFIG=1).
 */
async function prepareFolder(projectRoot, logDir, orgId) {
  const root = path.join(logDir, ARCHIVE_DIR);
  const inProject = isPathWithinRoot(projectRoot, path.relative(path.resolve(projectRoot), path.resolve(logDir)) || '.');
  const within = inProject ? projectRoot : logDir;
  if (!inProject) await fs.ensureDir(logDir);
  const label = `archive folder ${root} (its parent is \`logDir\` in .sfdt/config.json)`;
  await ensureDirContained(within, logDir, { label });
  for (const dir of [root, orgDir(logDir, orgId), daysDir(logDir, orgId)]) {
    await ensureDirContained(within, dir, { mode: 0o700, label });
    // GUARD(test: test/lib/evidence-archive.test.js::G06: only the user can read the files and folders, also ones restored with): a CI cache restores folders with wider rights
    await fs.chmod(dir, 0o700);
  }
  // GUARD(test: test/lib/evidence-archive.test.js::G06: git ignores the archive in a project that ignores nothing): the archive holds personal data and must stay out of git
  await writeFileAtomicContained(within, path.join(root, '.gitignore'), '*\n', { mode: 0o600, label });
  return { root, within };
}

/**
 * Collect, store, compare. See the file header for what is stored.
 *
 * The returned report goes to CI logs and notifications, so it holds counts,
 * days, API types and versions only: no caller, user or client name. `org` is
 * the org as the caller named it.
 */
export async function runEvidenceArchive(orgAlias, options = {}) {
  const { orgId, projectRoot, logDir } = options;
  if (!ORG_ID.test(orgId ?? '')) {
    throw new Error(`The org id of ${orgAlias} could not be read, so nothing was archived: the archive is kept per org id. Check the sign-in with \`sf org display\`.`);
  }
  const folder = await prepareFolder(projectRoot, logDir, orgId);
  // GUARD(test: test/lib/evidence-archive.test.js::G06: a slow run whose download fails does not erase what another run stored): the run reads first and writes last, so it needs the whole lock
  return withFileLock(path.join(orgDir(logDir, orgId), '.lock'), (assertHeld) => archiveRun(orgAlias, { ...options, ...folder, assertHeld }));
}

async function archiveRun(orgAlias, {
  orgId, projectRoot, logDir, root, within, assertHeld, now = Date.now(), days: windowAsked = ARCHIVE_DEFAULTS.days, retentionDays = ARCHIVE_DEFAULTS.retentionDays,
  updateBaseline = false, queryFn = query, readLog = readCallerLog, healthFn = checkHealth, onProgress,
}) {
  // GUARD(test: test/lib/evidence-archive.test.js::G06: looks back no further than the days it keeps, and says so): days past the retention would be fetched and deleted on every run
  const windowLength = Math.min(windowAsked, retentionDays);
  const today = utcDay(now);
  const window = wholeDaysBefore(windowLength, now);
  const writable = new Set([...window, today]);
  const days = await loadDays(logDir, orgId, { withCallers: writable });
  const stored = new Set(days.keys());
  const startedEmpty = ![...stored].some((day) => day < today);
  const before = new Map([...days].filter(([day]) => writable.has(day)).map(([day, d]) => [day, JSON.stringify(d)]));

  const ranOn = [...days].filter(([, d]) => d.ran).map(([day]) => day);
  const start = addDays(ranOn[0] ?? today, -1);
  const lastRun = ranOn.filter((d) => d < today).at(-1) ?? null;
  for (const day of writable) if (!days.has(day)) days.set(day, { schema: SCHEMA, day });
  days.get(today).ran = true;
  const ctx = { window, today, start, days, queryFn, readLog, onProgress };

  const permission = 'Reading event log files takes the View Event Log Files and API Enabled user permissions';
  const problemFindings = (problems) => problems.map((name) => ({ name }));

  const usageCheck = await part('usage-logs', 'API Total Usage logs', async () => {
    let got;
    try {
      got = await collectLogs(orgAlias, 'ApiTotalUsage', 'usage', ctx);
    } catch (err) {
      return result('usage-logs', 'API Total Usage logs', 'error', `The logs could not be listed: ${problemText(err?.message)}. ${permission}. Logs that expire before this works are lost`, []);
    }
    const gaps = findGaps(days, start, today);
    const text = [`${got.added} new log(s) archived, ${got.known} already archived`, ...missingColumns(got)];
    if (windowLength < windowAsked) text.push(`only the last ${windowLength} days were looked at: audit.archiveRetentionDays keeps no more`);
    const warnings = [...got.problems];
    const missed = lastRun ? daysBetween(lastRun, today) - 1 : 0;
    if (missed > 0) {
      const when = `the job did not run on ${missed} day(s) (${rangeText(missed > 1 ? [addDays(lastRun, 1), addDays(today, -1)] : [addDays(lastRun, 1)])})`;
      // GUARD(test: test/lib/evidence-archive.test.js::G06: warns when the day of the last run itself has no log): the day of the last run is at risk too
      const without = gaps.filter((g) => g.day >= lastRun && g.day < addDays(today, -1)).length;
      if (without) warnings.push(`${when}, and ${without} day(s) in that time have no log in the archive: a log that expired before this run is lost`);
      else text.push(`${when}; their logs were still there`);
    }
    const anyLog = [...days.values()].some((d) => d.usage?.logs.length);
    if (!anyLog && !got.found) {
      warnings.push('no API Total Usage log exists. That is normal in an org without API calls and before the first log is written; otherwise turn on ' +
        '"Generate Event Log Files" in Setup, Event Monitoring Settings. It is not a finding that no old API version is in use');
    } else {
      const silent = gaps.filter((g) => g.day >= addDays(today, -SILENT_DAYS)).length;
      if (silent === SILENT_DAYS) warnings.push(`no log for the last ${SILENT_DAYS} days: check "Generate Event Log Files" in Setup, Event Monitoring Settings`);
      if (gaps.length) text.push(`${gaps.length} day(s) without a log since ${start}`);
    }
    return result('usage-logs', 'API Total Usage logs', warnings.length ? 'warn' : 'ok', [...text, ...warnings].join('; '), problemFindings(got.problems));
  });

  const compositeCheck = await part('composite-logs', 'Composite API logs', async () => {
    let got;
    try {
      got = await collectLogs(orgAlias, 'CompositeApi', 'composite', ctx);
    } catch (err) {
      return result('composite-logs', 'Composite API logs', 'error', `The logs could not be listed: ${problemText(err?.message)}. ${permission}`, []);
    }
    const text = [`${got.added} new log(s) archived, ${got.known} already archived`, ...missingColumns(got)];
    if (!got.found) text.push('no Composite API log exists: the org made no composite call, or it does not write this event type (Salesforce does not list it among the types that are free without the Event Monitoring add-on)');
    return result('composite-logs', 'Composite API logs', got.problems.length ? 'warn' : 'ok', [...text, ...got.problems].join('; '), problemFindings(got.problems));
  });

  const trailCheck = await part('audit-trail', 'Setup Audit Trail', async () => {
    const got = await collectAuditTrail(orgAlias, ctx);
    return result('audit-trail', 'Setup Audit Trail', got.problems.length ? 'warn' : 'ok',
      [`${got.added} new row(s) archived for ${rangeText(window)}`, ...got.problems].join('; '), problemFindings(got.problems));
  });

  let health = null;
  const healthCheck = await part('health-score', 'Security Health Check score', async () => {
    const r = await healthFn(orgAlias, { minScore: 0 });
    health = r.findings?.[0]?.score ?? null;
    if (health !== null) days.get(today).health = health;
    return result('health-score', 'Security Health Check score', health !== null ? 'ok' : r.status === 'error' ? 'error' : 'warn',
      health !== null ? `Score ${health}, stored for ${today}` : problemText(r.summary), []);
  });

  const oldest = addDays(today, -retentionDays);
  await assertHeld();
  for (const name of await fs.readdir(daysDir(logDir, orgId))) {
    const file = path.join(daysDir(logDir, orgId), name);
    // GUARD(test: test/lib/evidence-archive.test.js::G06: an interrupted write leaves the day as it was, and its leftover is removed): an interrupted write leaves a temporary file
    if (LEFTOVER.test(name)) await fs.remove(file);
    else if (DAY_FILE.test(name)) await fs.chmod(file, 0o600);
  }
  let removedDays = 0;
  for (const [day, d] of [...days].sort(([a], [b]) => a.localeCompare(b))) {
    const file = path.join(daysDir(logDir, orgId), `${day}.json`);
    // GUARD(test: test/lib/evidence-archive.test.js::G06: names the first and last day right when a longer window adds earlier days): earlier days would otherwise end up last in the map
    days.delete(day);
    if (day < oldest) {
      if (stored.has(day)) {
        await fs.remove(file);
        removedDays++;
      }
      continue;
    }
    days.set(day, d);
    if (!writable.has(day)) continue;
    const text = JSON.stringify(d);
    if (text === before.get(day)) continue;
    // GUARD(test: test/lib/evidence-archive.test.js::G06: writes no file for a day about which it learned nothing): a day about which nothing is known gets no file
    if (Object.keys(d).length === 2) days.delete(day);
    else await writeFileAtomicContained(within, file, text, { mode: 0o600, label: `archive file ${file}` });
  }

  const baseline = { updated: false, file: BASELINE_FILE };
  const regressionCheck = await part('regression', 'Regression against the baseline', async () => {
    const id = 'regression';
    const title = 'Regression against the baseline';
    const { entry } = await readBaseline(projectRoot, orgId);
    // GUARD(test: test/lib/evidence-archive.test.js::G06: warns when the baseline knows the org but no earlier day is stored, once): a lost archive would otherwise pass as a first run
    const lost = entry && startedEmpty
      ? ['the baseline has this org, but no earlier day is stored: unless this is the first run here, the archive was lost (in CI: the artifact or cache was not restored). ' +
        'Put a stored copy back, or the history starts with this run']
      : [];
    const answer = (status, texts, findings = []) => result(id, title, lost.length && status === 'ok' ? 'warn' : status, [...texts, ...lost].join('; '), findings);
    if (updateBaseline) {
      const full = recentFullDays(days, today);
      if (!full.length) return answer('warn', ['The baseline was not written: no day of the last week has a fully read usage log']);
      await ensureDirContained(projectRoot, path.join(projectRoot, '.sfdt'));
      // GUARD(test: test/lib/evidence-archive.test.js::G06: waits for another run that writes the baseline and keeps the org it added): all orgs share this file; a stale read loses another org
      await withFileLock(path.join(root, '.baseline.lock'), async (assertBaselineHeld) => {
        const { file } = await readBaseline(projectRoot, orgId);
        const orgs = { ...file?.orgs, [orgKey(orgId)]: { days: full.map((day) => ({ day, totals: dayTotals(days.get(day).usage) })), health } };
        await assertBaselineHeld();
        await writeFileAtomicContained(projectRoot, path.join(projectRoot, BASELINE_FILE), `${JSON.stringify({ schema: SCHEMA, orgs }, null, 2)}\n`);
      });
      Object.assign(baseline, { updated: true, days: full.length });
      return answer('ok', [`Baseline written from ${full.length} fully read day(s) (${rangeText(full)}). Commit ${BASELINE_FILE}`]);
    }
    if (!entry) return answer('ok', [`Not compared: no baseline for this org. Write one with \`sfdt audit archive --update-baseline\` and commit ${BASELINE_FILE}`]);
    const { compared, findings, scores } = compareWithBaseline(entry, days, today, health);
    const scoreText = scores ? `health score ${health} against ${entry.health}` : 'health score not compared';
    const texts = compared.length
      ? [`${compared.length} day(s) compared with the same weekdays of the baseline`, scoreText, `${findings.length} regression(s)`]
      // GUARD(test: test/lib/evidence-archive.test.js::G06: "Not compared" never comes with a count of regressions; a score alone says): a count would read as an answer about the calls
      : ['Not compared: no weekday is fully read both in the last 7 days and in the baseline',
        scores ? `${scoreText}: ${findings.length ? 'a' : 'no'} fall of ${REGRESSION.healthDrop} points or more` : scoreText];
    return answer(findings.length ? 'fail' : 'ok', texts, findings);
  });

  const checks = [usageCheck, compositeCheck, trailCheck, healthCheck, regressionCheck];
  const withLogs = [...days].filter(([, d]) => d.usage?.logs.length).map(([day]) => day);
  return {
    timestamp: new Date(now).toISOString(),
    org: orgAlias,
    archiveDir: root,
    checks,
    summary: summarize(checks),
    archive: { days: withLogs.length, from: withLogs[0] ?? null, to: withLogs.at(-1) ?? null },
    gaps: findGaps(days, start, today).filter((g) => g.day >= oldest),
    trend: trendOf(days, today),
    baseline,
    removedDays,
  };
}

export const hasArchive = (logDir) => fs.pathExistsSync(path.join(logDir, ARCHIVE_DIR));

/**
 * The usage days the archive holds for an org, for the caller inventory: Map of
 * day to `{ logs, partial }`. `partial` says why the logs may not hold the whole
 * day, or is null. Empty when there is no archive.
 */
export async function archivedUsage(logDir, orgId, windowDays) {
  const out = new Map();
  if (!ORG_ID.test(orgId ?? '')) return out;
  for (const [day, d] of await loadDays(logDir, orgId, { withCallers: new Set(windowDays), only: true })) {
    const logs = d.usage?.logs ?? [];
    if (logs.length) out.set(day, { logs, partial: whyPartial(logs) });
  }
  return out;
}
