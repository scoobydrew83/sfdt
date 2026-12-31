import os from 'os';
import path from 'path';
import fs from 'fs-extra';
import { execa } from './exec.js';
import { query, safeParse } from './org-query.js';
import { getOrgUsername } from './org-session.js';

/**
 * Apex observability runner — trace flags, debug log retrieve/watch, and
 * Anonymous Apex execution. Complements the `test` runner (which owns test
 * execution; targeted tests live there, not here).
 *
 * Native clean-room implementation (inspired by sf-pi's SF Apex extension, no
 * code shared): everything shells out to the Salesforce CLI —
 *   - debug logs / Anonymous Apex via `sf apex list log` / `sf apex get log` /
 *     `sf apex run` (same execa + stdout-JSON conventions as data-runner.js);
 *   - user trace flags via `sf apex trace create|list|delete`, and via the
 *     Tooling API (`org-query` for reads, `sf data create|delete record
 *     --use-tooling-api` for writes) when the installed CLI answers that the
 *     command does not exist;
 *   - class and trigger trace flags via the Tooling API only: `sf apex trace
 *     create` offers no log type the org accepts for them.
 *
 * Arg-building and the watch loop are pure/injectable so they can be
 * unit-tested without a live org.
 */

/** Default DebugLevel DeveloperName owned by sfdt (created on demand). */
export const DEFAULT_DEBUG_LEVEL = 'SFDT_Trace';

/** Field values used when sfdt creates its own DebugLevel. */
export const DEBUG_LEVEL_DEFAULTS = {
  ApexCode: 'DEBUG',
  ApexProfiling: 'INFO',
  Callout: 'INFO',
  Database: 'INFO',
  System: 'DEBUG',
  Validation: 'INFO',
  Visualforce: 'INFO',
  Workflow: 'INFO',
};

/** Salesforce caps a TraceFlag window at 24 hours. */
export const MAX_TRACE_MINUTES = 24 * 60;

/** Escape a value for interpolation into a SOQL single-quoted literal. */
export function soqlQuote(value) {
  return String(value).replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

/** Format a Date for Tooling API datetime field values (no milliseconds). */
export function toApiDateTime(d) {
  return new Date(d).toISOString().replace(/\.\d{3}Z$/, 'Z');
}

/**
 * Rethrow an sf/execa failure with the CLI's structured JSON error message
 * (from stdout or stderr) instead of the opaque "Command failed…" string.
 * When the failure looks like a missing `sf apex` plugin, degrade gracefully
 * with an actionable install hint rather than fabricating any result.
 */
export function sfError(err) {
  const text = `${err?.stderr ?? ''}\n${err?.shortMessage ?? err?.message ?? ''}`;
  if (/not a sf command|NonExistentCommand|command .*apex.* not found/i.test(text)) {
    const e = new Error(
      'The Salesforce CLI apex plugin is unavailable — run `sf plugins install @salesforce/plugin-apex` (bundled with recent sf releases) and retry.',
    );
    e.code = 'SF_APEX_PLUGIN_MISSING';
    return e;
  }
  const msg = safeParse(err?.stdout)?.message ?? safeParse(err?.stderr)?.message;
  if (msg) {
    const e = new Error(msg);
    e.stderr = err?.stderr;
    return e;
  }
  return err;
}

async function sfJson(args) {
  let result;
  try {
    result = await execa('sf', args);
  } catch (err) {
    throw sfError(err);
  }
  return safeParse(result.stdout)?.result ?? null;
}

/** Resolve the username the org alias is authenticated as. */
export async function getDefaultUsername(orgAlias) {
  let username;
  try {
    username = await getOrgUsername(orgAlias);
  } catch (err) {
    throw sfError(err);
  }
  if (!username) throw new Error(`Could not resolve the username for org "${orgAlias}".`);
  return username;
}

/** Resolve a username to its User Id. */
export async function resolveUserId(orgAlias, username) {
  const records = await query(
    orgAlias,
    `SELECT Id, Username FROM User WHERE Username = '${soqlQuote(username)}' LIMIT 1`,
  );
  if (records.length === 0) throw new Error(`User "${username}" not found in org "${orgAlias}".`);
  return records[0].Id;
}

/**
 * Resolve a DebugLevel DeveloperName to its Id. The sfdt-owned default level
 * (SFDT_Trace) is created on demand; any other missing name is an error — we
 * never silently create a level the user believes already exists.
 */
export async function ensureDebugLevel(orgAlias, developerName = DEFAULT_DEBUG_LEVEL) {
  const records = await query(
    orgAlias,
    `SELECT Id FROM DebugLevel WHERE DeveloperName = '${soqlQuote(developerName)}' LIMIT 1`,
    { tooling: true },
  );
  if (records.length > 0) return { id: records[0].Id, created: false };
  if (developerName !== DEFAULT_DEBUG_LEVEL) {
    throw new Error(
      `Debug level "${developerName}" not found in org "${orgAlias}" — pass an existing DebugLevel DeveloperName, or omit --level to use the sfdt-managed "${DEFAULT_DEBUG_LEVEL}".`,
    );
  }
  const values = Object.entries({
    DeveloperName: DEFAULT_DEBUG_LEVEL,
    MasterLabel: DEFAULT_DEBUG_LEVEL,
    ...DEBUG_LEVEL_DEFAULTS,
  })
    .map(([k, v]) => `${k}=${v}`)
    .join(' ');
  const result = await sfJson([
    'data', 'create', 'record', '--use-tooling-api', '--sobject', 'DebugLevel',
    '--values', values, '--target-org', orgAlias, '--json',
  ]);
  const id = result?.id;
  if (!id) throw new Error(`Could not create debug level "${DEFAULT_DEBUG_LEVEL}" in org "${orgAlias}".`);
  return { id, created: true };
}

function flagValue(value, what) {
  const text = String(value ?? '');
  if (text === '' || text.startsWith('-')) throw new Error(`${what} must not be empty and must not start with "-" (got "${text}").`);
  return text;
}

const isMissingCommand = (err) => err?.exitCode === 127 && /is not a sf command/i.test(String(err?.stderr ?? ''));

async function sfTrace(args, viaToolingApi) {
  let result;
  try {
    result = await execa('sf', ['apex', 'trace', ...args, '--json']);
  } catch (err) {
    // GUARD(test: test/lib/apex-runner.test.js::V14: a create the org refuses is reported as it is and no second flag is tried): only a CLI without the command may use the Tooling API; any other failure tried again could write a second flag
    if (isMissingCommand(err)) return viaToolingApi();
    throw sfError(err);
  }
  return safeParse(result.stdout)?.result ?? null;
}

const TRACE_FLAG_SOQL =
  'SELECT Id, TracedEntityId, LogType, StartDate, ExpirationDate, DebugLevel.DeveloperName FROM TraceFlag ORDER BY ExpirationDate DESC';

const expiry = (record) => Date.parse(record.ExpirationDate ?? '') || 0;

async function traceFlagRecords(orgAlias) {
  const records = await sfTrace(['list', '--target-org', flagValue(orgAlias, 'The org')], () =>
    query(orgAlias, TRACE_FLAG_SOQL, { tooling: true }),
  );
  if (!Array.isArray(records)) throw new Error('sf apex trace list printed no readable result.');
  return [...records].sort((a, b) => expiry(b) - expiry(a));
}

async function createTraceFlagRecord(orgAlias, { entityId, logType, debugLevelId, start, expiration }) {
  const values = [
    `TracedEntityId=${entityId}`,
    `LogType=${logType}`,
    `DebugLevelId=${debugLevelId}`,
    `StartDate=${toApiDateTime(start)}`,
    `ExpirationDate=${toApiDateTime(expiration)}`,
  ].join(' ');
  return sfJson([
    'data', 'create', 'record', '--use-tooling-api', '--sobject', 'TraceFlag',
    '--values', values, '--target-org', orgAlias, '--json',
  ]);
}

export async function deleteTraceFlag(orgAlias, id) {
  await sfTrace(['delete', '--trace-flag-id', flagValue(id, 'The trace flag id'), '--target-org', flagValue(orgAlias, 'The org')], () =>
    sfJson([
      'data', 'delete', 'record', '--use-tooling-api', '--sobject', 'TraceFlag',
      '--record-id', id, '--target-org', orgAlias, '--json',
    ]),
  );
}

const CODE_KINDS = {
  class: { sobject: 'ApexClass', label: 'Apex class' },
  trigger: { sobject: 'ApexTrigger', label: 'Apex trigger' },
};

function oneTarget({ user, all, className, triggerName }) {
  const named = [user && '--user', all && '--all', className && '--class', triggerName && '--trigger'].filter(Boolean);
  if (named.length > 1) throw new Error(`Use only one of ${named.join(', ')}.`);
  if (className) return { kind: 'class', name: className };
  if (triggerName) return { kind: 'trigger', name: triggerName };
  return null;
}

async function resolveCodeId(orgAlias, { kind, name }) {
  const { sobject, label } = CODE_KINDS[kind];
  const records = await query(orgAlias, `SELECT Id, NamespacePrefix FROM ${sobject} WHERE Name = '${soqlQuote(name)}'`);
  const own = records.find((r) => !r.NamespacePrefix) ?? (records.length === 1 ? records[0] : null);
  if (own) return own.Id;
  if (records.length === 0) throw new Error(`${label} "${name}" not found in org "${orgAlias}".`);
  throw new Error(
    `${label} "${name}" exists only in installed packages, more than once (namespaces ${records.map((r) => r.NamespacePrefix).join(', ')}); sfdt cannot tell which one is meant.`,
  );
}

/**
 * Start (create) a trace flag: a USER_DEBUG flag for a user, or a
 * CLASS_TRACING flag that sets the log levels of one Apex class or trigger.
 *
 * @param {string} orgAlias
 * @param {object} [options]
 * @param {string} [options.user] - Username to trace (default: the org's authenticated user).
 * @param {string} [options.className] - Apex class whose log levels to set, in place of a user.
 * @param {string} [options.triggerName] - Apex trigger whose log levels to set, in place of a user.
 * @param {number} [options.durationMinutes] - Trace window in minutes (default 60, capped at 24 h).
 * @param {string} [options.debugLevel] - DebugLevel DeveloperName (default SFDT_Trace, created on demand).
 */
export async function startTrace(
  orgAlias,
  { user, className, triggerName, durationMinutes = 60, debugLevel = DEFAULT_DEBUG_LEVEL } = {},
) {
  const code = oneTarget({ user, className, triggerName });
  const org = flagValue(orgAlias, 'The org');
  const levelName = flagValue(debugLevel, 'The debug level');
  const minutes = Math.min(Math.max(Number(durationMinutes) || 60, 1), MAX_TRACE_MINUTES);
  const username = code ? null : (user ?? (await getDefaultUsername(orgAlias)));
  const entityId = code ? await resolveCodeId(orgAlias, code) : await resolveUserId(orgAlias, username);
  const level = await ensureDebugLevel(orgAlias, debugLevel);
  const start = new Date();
  const expiration = new Date(start.getTime() + minutes * 60_000);
  const logType = code ? 'CLASS_TRACING' : 'USER_DEBUG';
  const viaToolingApi = () =>
    createTraceFlagRecord(orgAlias, { entityId, logType, debugLevelId: level.id, start, expiration });
  const result = code
    ? await viaToolingApi()
    : await sfTrace(
        ['create', '--traced-entity-id', entityId, '--debug-level', levelName, '--log-type', logType, '--duration', String(minutes), '--target-org', org],
        viaToolingApi,
      );
  const traceFlagId = result?.id;
  if (!traceFlagId) {
    throw new Error(`Could not create a trace flag for ${code ? `${code.kind} ${code.name}` : username} in org "${orgAlias}".`);
  }
  return {
    org: orgAlias,
    user: username,
    userId: code ? null : entityId,
    ...(code ? { [code.kind]: code.name, tracedEntityId: entityId } : {}),
    logType,
    traceFlagId,
    debugLevel,
    debugLevelCreated: level.created,
    durationMinutes: minutes,
    startDate: toApiDateTime(start),
    expirationDate: toApiDateTime(expiration),
  };
}

/** List trace flags in the org (USER_DEBUG and otherwise), newest expiry first. Read-only. */
export async function listTraceFlags(orgAlias) {
  const records = await traceFlagRecords(orgAlias);
  const now = Date.now();
  return {
    org: orgAlias,
    traceFlags: records.map((r) => ({
      id: r.Id,
      tracedEntityId: r.TracedEntityId,
      logType: r.LogType,
      startDate: r.StartDate ?? null,
      expirationDate: r.ExpirationDate ?? null,
      debugLevel: r.DebugLevel?.DeveloperName ?? null,
      active: !!r.ExpirationDate && Date.parse(r.ExpirationDate) > now,
    })),
  };
}

/**
 * Stop (delete) trace flags.
 *
 * @param {string} orgAlias
 * @param {object} [options]
 * @param {string} [options.user] - Only this username's USER_DEBUG flags (default: the org's authenticated user).
 * @param {boolean} [options.all] - Delete every USER_DEBUG trace flag in the org.
 * @param {string} [options.className] - Only the CLASS_TRACING flags of this Apex class.
 * @param {string} [options.triggerName] - Only the CLASS_TRACING flags of this Apex trigger.
 */
export async function stopTrace(orgAlias, { user, all = false, className, triggerName } = {}) {
  const code = oneTarget({ user, all, className, triggerName });
  const username = code || all ? null : (user ?? (await getDefaultUsername(orgAlias)));
  const entityId = code ? await resolveCodeId(orgAlias, code) : username ? await resolveUserId(orgAlias, username) : null;
  const logType = code ? 'CLASS_TRACING' : 'USER_DEBUG';
  const records = (await traceFlagRecords(orgAlias)).filter(
    (r) => r.LogType === logType && (entityId === null || r.TracedEntityId === entityId),
  );
  const deleted = [];
  for (const r of records) {
    await deleteTraceFlag(orgAlias, r.Id);
    deleted.push(r.Id);
  }
  return { org: orgAlias, user: username, ...(code ? { [code.kind]: code.name } : {}), deleted: deleted.length, ids: deleted };
}

/** Map a raw ApexLog record to the compact shape sfdt reports. */
export function mapLogRecord(r) {
  return {
    id: r.Id,
    user: r.LogUser?.Name ?? null,
    operation: r.Operation ?? null,
    application: r.Application ?? null,
    status: r.Status ?? null,
    request: r.Request ?? null,
    durationMs: r.DurationMilliseconds ?? null,
    lengthBytes: r.LogLength ?? null,
    startTime: r.StartTime ?? null,
  };
}

/**
 * List recent debug logs (newest first). Read-only.
 *
 * @param {string} orgAlias
 * @param {object} [options]
 * @param {number} [options.limit] - Maximum logs to return (default 20).
 * @param {string} [options.user] - Only logs generated by this user (display name).
 */
export async function listLogs(orgAlias, { limit = 20, user } = {}) {
  const result = await sfJson(['apex', 'list', 'log', '--target-org', orgAlias, '--json']);
  let records = Array.isArray(result) ? result : [];
  if (user) records = records.filter((r) => r.LogUser?.Name === user);
  records = [...records].sort(
    (a, b) => (Date.parse(b.StartTime ?? 0) || 0) - (Date.parse(a.StartTime ?? 0) || 0),
  );
  const max = Math.max(Number(limit) || 20, 1);
  return { org: orgAlias, total: records.length, logs: records.slice(0, max).map(mapLogRecord) };
}

/**
 * Retrieve one debug log's body.
 *
 * @param {string} orgAlias
 * @param {string} logId
 * @param {object} [options]
 * @param {string} [options.outputFile] - Also write the raw body to this path
 *   (raw on disk; the JSON envelope stays a stdout-only concern).
 */
export async function getLog(orgAlias, logId, { outputFile } = {}) {
  if (!logId) throw new Error('A debug log Id is required.');
  const result = await sfJson(['apex', 'get', 'log', '--log-id', logId, '--target-org', orgAlias, '--json']);
  // GUARD(test: test/lib/apex-runner.test.js::handles the array result shape): sf apex get log returns two shapes across versions
  const body = Array.isArray(result) ? (result[0]?.log ?? '') : (result?.log ?? '');
  if (outputFile) {
    // GUARD(test: test/lib/apex-runner.test.js::handles the object result shape and writes --output raw, owner-only): a debug log holds org data and must be 0600
    await fs.outputFile(outputFile, body, { mode: 0o600 });
  }
  return { org: orgAlias, id: logId, lengthBytes: Buffer.byteLength(body, 'utf8'), log: body, outputFile: outputFile ?? null };
}

/**
 * Watch (tail) debug logs: poll for new ApexLog entries and stream each new
 * log through `onLog`. Bounded by design so it is CI-safe — the loop stops at
 * `durationMs` (default 5 minutes) or after `maxLogs` new logs; `durationMs: 0`
 * means watch until the process is interrupted (interactive use).
 *
 * Pre-existing logs are seeded as "seen" so only logs generated after the
 * watch starts are reported.
 *
 * @param {string} orgAlias
 * @param {object} [options]
 * @param {number} [options.intervalMs] - Poll interval (default 5000).
 * @param {number} [options.durationMs] - Total watch window; 0 = unbounded (default 300000).
 * @param {number} [options.maxLogs] - Stop after this many new logs (default Infinity).
 * @param {boolean} [options.fetchBody] - Fetch each new log's body (default true).
 * @param {(entry: {meta: object, body: string|null}) => void} [options.onLog]
 * @param {object} [deps] - Injectable for tests: { list, get, sleep, now }.
 */
export async function watchLogs(orgAlias, options = {}, deps = {}) {
  const {
    intervalMs = 5000,
    durationMs = 300_000,
    maxLogs = Infinity,
    fetchBody = true,
    onLog = () => {},
  } = options;
  const list = deps.list ?? listLogs;
  const get = deps.get ?? getLog;
  const sleep = deps.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  const now = deps.now ?? (() => Date.now());

  const startedAt = now();
  const seen = new Set();
  const initial = await list(orgAlias, { limit: 200 });
  for (const l of initial.logs) seen.add(l.id);

  const collected = [];
  const timedOut = () => durationMs > 0 && now() - startedAt >= durationMs;

  while (!timedOut() && collected.length < maxLogs) {
    await sleep(intervalMs);
    if (timedOut()) break;
    const { logs } = await list(orgAlias, { limit: 200 });
    // GUARD(test: test/lib/apex-runner.test.js::streams only logs newer than the watch start, oldest-first): a tail must read oldest first
    const fresh = logs.filter((l) => !seen.has(l.id)).reverse();
    for (const meta of fresh) {
      if (collected.length >= maxLogs) break;
      seen.add(meta.id);
      let body = null;
      if (fetchBody) {
        body = (await get(orgAlias, meta.id)).log;
      }
      collected.push(meta);
      onLog({ meta, body });
    }
  }
  return { org: orgAlias, watchedMs: now() - startedAt, newLogs: collected.length, logs: collected };
}

function logLevelFlags({ debugLevel, categoryLevels }) {
  const categories = categoryLevels ?? [];
  if (debugLevel && categories.length > 0) throw new Error('Use --debug-level or --category-level, not both.');
  if (debugLevel && !/^[A-Za-z_]+$/.test(debugLevel)) {
    throw new Error(`--debug-level must be a level name such as DETAIL (got "${debugLevel}").`);
  }
  for (const entry of categories) {
    if (!/^[A-Za-z_]+=[A-Za-z_]+$/.test(String(entry))) {
      throw new Error(`--category-level must have the form Category=Level, for example Apex_code=FINEST (got "${entry}").`);
    }
  }
  return [...(debugLevel ? ['--debug-level', debugLevel] : []), ...categories.flatMap((entry) => ['--category-level', entry])];
}

/**
 * Execute Anonymous Apex from a file or an inline code string.
 * Mutating — the code runs with the authenticated user's permissions.
 *
 * Returns the compile/execution diagnostics whether or not the run succeeded;
 * callers decide the exit code. Throws only for transport-level failures
 * (org unreachable, plugin missing, unreadable file).
 *
 * @param {string} orgAlias
 * @param {object} options
 * @param {string} [options.file] - Path to a .apex file.
 * @param {string} [options.code] - Inline Apex code (written to a temp file).
 * @param {string} [options.debugLevel] - `sf apex run --debug-level`, passed as it is.
 * @param {string[]} [options.categoryLevels] - `sf apex run --category-level`, one `Category=Level` each.
 */
export async function runAnonymous(orgAlias, { file, code, debugLevel, categoryLevels = [] } = {}) {
  if (!file && !code) throw new Error('Provide Apex code via a file or inline string.');
  const logFlags = logLevelFlags({ debugLevel, categoryLevels });
  let apexFile = file;
  let tmpDir = null;
  if (!apexFile) {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'sfdt-apex-'));
    apexFile = path.join(tmpDir, 'anonymous.apex');
    await fs.writeFile(apexFile, code);
  }
  try {
    // GUARD(test: test/lib/apex-runner.test.js::returns diagnostics for a successful run from a file): sf apex run exits non-zero yet prints its result
    const proc = await execa('sf', ['apex', 'run', '--file', apexFile, '--target-org', orgAlias, '--json', ...logFlags], {
      reject: false,
    });
    const parsed = safeParse(proc.stdout);
    const r = parsed?.result ?? (parsed?.compiled != null ? parsed : null);
    if (!r || typeof r !== 'object') {
      throw sfError({ stdout: proc.stdout, stderr: proc.stderr, message: proc.shortMessage ?? `sf apex run exited with code ${proc.exitCode}` });
    }
    return {
      org: orgAlias,
      file: file ?? null,
      success: !!r.success,
      compiled: !!r.compiled,
      compileProblem: r.compileProblem || null,
      exceptionMessage: r.exceptionMessage || null,
      exceptionStackTrace: r.exceptionStackTrace || null,
      line: r.line ?? null,
      column: r.column ?? null,
      logs: r.logs ?? null,
    };
  } finally {
    if (tmpDir) await fs.remove(tmpDir).catch(() => {});
  }
}
