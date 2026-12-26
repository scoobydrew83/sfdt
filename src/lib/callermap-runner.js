import { query, toSoqlDate } from './org-query.js';
import { oneLine } from './check-result.js';
import { loginHistoryVisibility } from './audit-runner.js';
import { listEventLogs, logDateDay, logHistory, normalizeVersion, utcDay, wholeDaysBefore } from './api-usage-log.js';
import { archivedUsage, bestLogs, hasArchive, whyPartial } from './evidence-archive.js';
import { getOrgId } from './org-session.js';
import { callerRules, cleanClientName, CallerTally, maskErrorText, readCallerLog } from './api-callers.js';

/**
 * Two parts: the probe below, and the caller inventory (`runCallerInventory`)
 * at the end of the file.
 *
 * `sfdt audit callermap --probe` — find out which login and API-usage data an
 * org exposes before the caller inventory is read from it.
 *
 * Read-only: every source is a SELECT with a LIMIT. Nothing is written to the
 * org or to disk. The result holds counts, Salesforce field names and picklist
 * values only — no user IDs, app names, IP addresses or other org records — so
 * the org data in it is safe to paste into an issue. The org alias and sf error
 * messages are passed through as-is and can name the org or its username.
 */

export const CALLERMAP_DEFAULTS = { lookbackDays: 30, maxLookbackDays: 180 };

const ROW_LIMIT = 2000;

/** Salesforce returns these when a field or relationship does not exist on the object. */
const MISSING_FIELD = /INVALID_FIELD|No such column|Didn't understand relationship/i;

const isApiLogin = (r) => !!r.ApiType && r.ApiType !== 'N/A';
const hasValue = (v) => v != null && v !== '' && v !== 'N/A';
const distinct = (values) => new Set(values.filter(hasValue)).size;
/**
 * Strip control characters (C0, DEL, C1) from an org-derived string, so nothing
 * odd reaches a terminal, a JSON consumer or a pasted report. Exported so every
 * output path uses the same rule.
 */
export const stripControl = (v) => String(v ?? '').replace(/[\u0000-\u001f\u007f-\u009f]/g, '');
/** One-line, control-free text of an error, as stored in a source's `error`. */
// GUARD(test: test/lib/callermap-runner.test.js::keeps words apart when an error contains tabs): removed instead of spaced control characters would join two words
const cleanText = (text, mask = (t) => t) => oneLine(mask(String(text ?? '').replace(/[\u0000-\u001f\u007f-\u009f]/g, ' '))).replace(/ {2,}/g, ' ').trim();
const errorText = (err) => cleanText(err?.message);
/** The same for the inventory, which masks usernames and addresses. The probe passes sf's text on, as documented. */
const problemText = (text) => cleanText(text, maskErrorText);
const tally = (values) => {
  const out = {};
  for (const v of values) {
    // GUARD(test: test/lib/callermap-runner.test.js::treats a value made only of control characters as blank): a value of only control characters must count as blank
    const cleaned = v == null ? v : stripControl(v);
    const key = hasValue(cleaned) ? cleaned : '(blank)';
    out[key] = (out[key] ?? 0) + 1;
  }
  return out;
};
const get = (record, dotted) => dotted.split('.').reduce((o, k) => (o == null ? o : o[k]), record);

/** ApiTotalUsage columns that could name or classify the calling app. */
const APP_COLUMNS = ['API_CLIENT_CATEGORY', 'CONNECTED_APP_ID', 'CONNECTED_APP_NAME', 'CLIENT_NAME', 'USER_ID', 'CLIENT_IP'];

/**
 * Each source is one read-only query. `fields` are probed one by one when the
 * full query is rejected for a missing field, so the report names exactly which
 * fields this org lacks. `stats` turns records into counts — never raw values
 * that identify a user, app or address. `has(field)` says whether a field was
 * readable: a stat built on a missing field is `null` (unknown), never a
 * misleading zero.
 */
export const PROBE_SOURCES = [
  {
    id: 'login-history',
    object: 'LoginHistory',
    purpose: 'Who logs in, through which API and version, and from which app',
    fields: ['UserId', 'LoginTime', 'LoginType', 'LoginSubType', 'ApiType', 'ApiVersion', 'Application', 'ClientVersion', 'Platform', 'SourceIp', 'Status'],
    where: ({ since }) => `LoginTime >= ${since}`,
    orderBy: 'LoginTime DESC',
    orderByField: 'LoginTime',
    limit: ROW_LIMIT,
    stats: (rows, _ctx, has) => {
      const api = has('ApiType') ? rows.filter(isApiLogin) : null;
      const app = has('Application');
      return {
        rows: rows.length,
        apiLogins: api ? api.length : null,
        apiLoginsWithApplication: api && app ? api.filter((r) => hasValue(r.Application)).length : null,
        distinctApplications: api && app ? distinct(api.map((r) => r.Application)) : null,
        apiTypes: api ? tally(api.map((r) => r.ApiType)) : null,
        loginTypes: has('LoginType') ? tally(rows.map((r) => r.LoginType)) : null,
        loginSubTypes: has('LoginSubType') ? tally(rows.map((r) => r.LoginSubType)) : null,
      };
    },
  },
  {
    id: 'oauth-tokens',
    object: 'OauthToken',
    purpose: 'Connected app usage per user: last used and use count',
    fields: ['AppName', 'UserId', 'LastUsedDate', 'UseCount', 'CreatedDate'],
    orderBy: 'LastUsedDate DESC NULLS LAST',
    orderByField: 'LastUsedDate',
    limit: ROW_LIMIT,
    stats: (rows, { sinceMs }, has) => ({
      rows: rows.length,
      distinctApps: has('AppName') ? distinct(rows.map((r) => r.AppName)) : null,
      rowsWithLastUsed: has('LastUsedDate') ? rows.filter((r) => hasValue(r.LastUsedDate)).length : null,
      usedInWindow: has('LastUsedDate') ? rows.filter((r) => hasValue(r.LastUsedDate) && Date.parse(r.LastUsedDate) >= sinceMs).length : null,
      rowsWithUseCount: has('UseCount') ? rows.filter((r) => typeof r.UseCount === 'number').length : null,
    }),
  },
  {
    id: 'api-permission',
    object: 'PermissionSet',
    purpose: 'Permission sets and profiles that grant API access, and the newer "Use Any API Client" permission',
    fields: ['IsOwnedByProfile', 'PermissionsApiEnabled', 'PermissionsUseAnyApiClient'],
    where: () => 'PermissionsApiEnabled = true',
    limit: ROW_LIMIT,
    stats: (rows, _ctx, has) => ({
      apiEnabledPermsets: has('IsOwnedByProfile') ? rows.filter((r) => !r.IsOwnedByProfile).length : null,
      apiEnabledProfiles: has('IsOwnedByProfile') ? rows.filter((r) => r.IsOwnedByProfile).length : null,
      withUseAnyApiClient: has('PermissionsUseAnyApiClient') ? rows.filter((r) => r.PermissionsUseAnyApiClient).length : null,
    }),
  },
  {
    id: 'api-permission-assignments',
    object: 'PermissionSetAssignment',
    purpose: 'Active users who hold API access, with and without "Use Any API Client"',
    fields: ['AssigneeId', 'PermissionSet.IsOwnedByProfile', 'PermissionSet.PermissionsApiEnabled', 'PermissionSet.PermissionsUseAnyApiClient'],
    // GUARD(test: test/lib/callermap-runner.test.js::combines API access and "Use Any API Client" across a user's assignments): API access and Use Any API Client can come from different grants
    where: (_ctx, fields) =>
      fields.includes('PermissionSet.PermissionsUseAnyApiClient')
        ? 'Assignee.IsActive = true AND (PermissionSet.PermissionsApiEnabled = true OR PermissionSet.PermissionsUseAnyApiClient = true)'
        : 'Assignee.IsActive = true AND PermissionSet.PermissionsApiEnabled = true',
    limit: ROW_LIMIT,
    stats: (rows, _ctx, has) => {
      if (!has('AssigneeId') || !has('PermissionSet.PermissionsApiEnabled')) {
        return { activeApiUsers: null, withUseAnyApiClient: null, withoutUseAnyApiClient: null };
      }
      const apiUsers = new Set(rows.filter((r) => r.PermissionSet?.PermissionsApiEnabled).map((r) => r.AssigneeId));
      if (!has('PermissionSet.PermissionsUseAnyApiClient')) {
        return { activeApiUsers: apiUsers.size, withUseAnyApiClient: null, withoutUseAnyApiClient: null };
      }
      const clientUsers = new Set(rows.filter((r) => r.PermissionSet?.PermissionsUseAnyApiClient).map((r) => r.AssigneeId));
      const withClient = [...apiUsers].filter((u) => clientUsers.has(u)).length;
      return { activeApiUsers: apiUsers.size, withUseAnyApiClient: withClient, withoutUseAnyApiClient: apiUsers.size - withClient };
    },
  },
  {
    id: 'users',
    object: 'User',
    purpose: 'Active users by license and profile, to spot integration users on admin profiles',
    fields: ['UserType', 'Profile.Name', 'Profile.UserLicense.Name', 'Profile.PermissionsApiUserOnly', 'Profile.PermissionsModifyAllData'],
    where: () => 'IsActive = true',
    limit: ROW_LIMIT,
    stats: (rows, _ctx, has) => {
      const admin = (r) => get(r, 'Profile.Name') === 'System Administrator' || get(r, 'Profile.PermissionsModifyAllData') === true;
      const apiOnly = (r) => get(r, 'Profile.PermissionsApiUserOnly') === true;
      const integrationLicense = (r) => /integration/i.test(get(r, 'Profile.UserLicense.Name') ?? '');
      const canAdmin = has('Profile.Name') || has('Profile.PermissionsModifyAllData');
      const canApiOnly = has('Profile.PermissionsApiUserOnly');
      const canLicense = has('Profile.UserLicense.Name');
      const countIf = (ok, pred) => (ok ? rows.filter(pred).length : null);
      return {
        activeUsers: rows.length,
        userTypes: has('UserType') ? tally(rows.map((r) => r.UserType)) : null,
        onAdminProfile: countIf(canAdmin, admin),
        apiOnlyOnAdminProfile: countIf(canAdmin && canApiOnly, (r) => admin(r) && apiOnly(r)),
        integrationLicense: countIf(canLicense, integrationLicense),
        integrationLicenseOnAdminProfile: countIf(canAdmin && canLicense, (r) => admin(r) && integrationLicense(r)),
      };
    },
  },
  {
    id: 'api-total-usage',
    object: 'EventLogFile',
    purpose: 'ApiTotalUsage event logs (free tier keeps one day) and whether they classify AI and MCP clients',
    fields: ['EventType', 'LogDate', 'Interval', 'LogFileLength', 'LogFileFieldNames'],
    where: () => "EventType = 'ApiTotalUsage'",
    orderBy: 'LogDate DESC',
    orderByField: 'LogDate',
    limit: 7,
    stats: (rows, { sinceMs }, has) => {
      // GUARD(test: test/lib/callermap-runner.test.js::U112: the probe says when the only API usage logs are older than the window): orgs hold sample logs that are years old
      const logFilesInWindow = has('LogDate') ? rows.filter((r) => logDateDay(r.LogDate) >= utcDay(sinceMs)).length : null;
      if (!has('LogFileFieldNames')) {
        return { logFiles: rows.length, logFilesInWindow, newestLogDate: has('LogDate') ? rows[0]?.LogDate ?? null : null, columnsFromLogDate: null, columns: null, appColumnsPresent: null, hasApiClientCategory: null };
      }
      // GUARD(test: test/lib/callermap-runner.test.js::reads ApiTotalUsage columns from the first log that lists them): the newest log can still lack its field names
      const withNames = rows.find((r) => String(r.LogFileFieldNames ?? '').trim());
      const columns = String(withNames?.LogFileFieldNames ?? '')
        .split(',')
        .map((c) => c.trim())
        .filter(Boolean);
      return {
        logFiles: rows.length,
        logFilesInWindow,
        newestLogDate: rows[0]?.LogDate ?? null,
        columnsFromLogDate: withNames?.LogDate ?? null,
        columns: columns.length,
        appColumnsPresent: APP_COLUMNS.filter((c) => columns.includes(c)),
        hasApiClientCategory: columns.includes('API_CLIENT_CATEGORY'),
      };
    },
  },
];

export function buildSoql(source, fields, ctx) {
  let soql = `SELECT ${fields.join(', ')} FROM ${source.object}`;
  if (source.where) soql += ` WHERE ${source.where(ctx, fields)}`;
  // GUARD(test: test/lib/callermap-runner.test.js::drops the ORDER BY when its field is missing, so the source stays partial): a partial source would fail again on its ORDER BY
  if (source.orderBy && fields.includes(source.orderByField)) soql += ` ORDER BY ${source.orderBy}`;
  if (source.limit) soql += ` LIMIT ${source.limit}`;
  return soql;
}

/**
 * Probe one source. A rejected query is retried field by field only when the
 * error says a field is missing; any other error (object not supported, no
 * access) means the whole source is unreadable in this org.
 */
export async function probeSource(orgAlias, source, ctx, { queryFn = query } = {}) {
  const base = { id: source.id, object: source.object, purpose: source.purpose };
  const run = async (fields) => {
    const soql = buildSoql(source, fields, ctx);
    const rows = await queryFn(orgAlias, soql);
    return { soql, rows };
  };

  let firstError;
  try {
    const { soql, rows } = await run(source.fields);
    return { ...base, status: 'readable', soql, fieldsReadable: [...source.fields], fieldsMissing: [], truncated: rows.length >= source.limit, stats: source.stats(rows, ctx, () => true) };
  } catch (err) {
    firstError = err;
    if (!MISSING_FIELD.test(err?.message ?? '')) {
      return { ...base, status: 'unreadable', soql: buildSoql(source, source.fields, ctx), fieldsReadable: [], fieldsMissing: [], error: errorText(err), stats: null };
    }
  }

  const fieldsReadable = [];
  const fieldsMissing = [];
  for (const field of source.fields) {
    try {
      await queryFn(orgAlias, `SELECT ${field} FROM ${source.object} LIMIT 1`);
      fieldsReadable.push(field);
    } catch (err) {
      // GUARD(test: test/lib/callermap-runner.test.js::does not report a field as missing when its probe fails for another reason): a timeout or expired session would be reported as missing fields
      if (!MISSING_FIELD.test(err?.message ?? '')) {
        return { ...base, status: 'unreadable', soql: buildSoql(source, source.fields, ctx), fieldsReadable: [], fieldsMissing: [], error: errorText(err), stats: null };
      }
      fieldsMissing.push(field);
    }
  }
  if (!fieldsReadable.length) {
    return { ...base, status: 'unreadable', soql: buildSoql(source, source.fields, ctx), fieldsReadable, fieldsMissing, error: 'None of the probed fields are readable', stats: null };
  }
  if (!fieldsMissing.length) {
    // GUARD(test: test/lib/callermap-runner.test.js::does not query again when no selected field is missing): the rejection came from elsewhere, so a retry only hides the original error
    return { ...base, status: 'unreadable', soql: buildSoql(source, source.fields, ctx), fieldsReadable, fieldsMissing, error: errorText(firstError), stats: null };
  }
  try {
    const { soql, rows } = await run(fieldsReadable);
    return { ...base, status: 'partial', soql, fieldsReadable, fieldsMissing, truncated: rows.length >= source.limit, stats: source.stats(rows, ctx, (f) => fieldsReadable.includes(f)) };
  } catch (err) {
    // GUARD(test: test/lib/callermap-runner.test.js::reports the source as unreadable when the WHERE clause uses the missing field): the WHERE clause itself can use a missing field
    return { ...base, status: 'unreadable', soql: buildSoql(source, fieldsReadable, ctx), fieldsReadable, fieldsMissing, error: errorText(err), stats: null };
  }
}

/**
 * The biggest risk in the caller inventory: can the org's data name the app
 * behind each API login? A heuristic over the probe results, labeled as such.
 */
export function assessAppNaming(sources) {
  const by = Object.fromEntries(sources.map((s) => [s.id, s]));
  const lh = by['login-history'];
  const oauth = by['oauth-tokens'];
  const elf = by['api-total-usage'];

  // GUARD(test: test/lib/callermap-runner.test.js::reports stats built on a missing field as unknown, not zero): an unreadable field must read as unknown, never as "names nothing"
  const signals = [];
  let coverage = null;
  const lhStats = lh?.stats;
  if (!lhStats) {
    signals.push('LoginHistory is not readable');
  } else if (lhStats.apiLogins == null) {
    signals.push('LoginHistory.ApiType is not readable, so API logins cannot be told apart');
  } else if (lhStats.apiLogins === 0) {
    signals.push('LoginHistory has no API logins in the window');
  } else if (lhStats.apiLoginsWithApplication == null) {
    signals.push('LoginHistory.Application is not readable');
  } else {
    coverage = lhStats.apiLoginsWithApplication / lhStats.apiLogins;
    signals.push(`LoginHistory names an application on ${Math.round(coverage * 100)}% of ${lhStats.apiLogins} API logins`);
    if (lh.truncated) signals.push('LoginHistory hit its row limit, so coverage covers only the newest logins');
  }

  const oauthApps = oauth?.stats ? oauth.stats.distinctApps : null;
  if (!oauth?.stats) signals.push('OauthToken is not readable');
  else if (oauthApps == null) signals.push('OauthToken.AppName is not readable');
  else signals.push(`OauthToken lists ${oauthApps} connected app(s)`);

  const elfCols = elf?.stats?.appColumnsPresent ?? null;
  if (!elf?.stats) signals.push('EventLogFile is not readable');
  else if (!elf.stats.logFiles) signals.push('No ApiTotalUsage log files available');
  else if (elf.stats.logFilesInWindow === 0) signals.push(`Every ApiTotalUsage log is older than the window (newest: ${elf.stats.newestLogDate}), so there is no log history to read`);
  else if (elfCols == null) signals.push('EventLogFile.LogFileFieldNames is not readable');
  else signals.push(`ApiTotalUsage log columns that identify callers: ${elfCols.length ? elfCols.join(', ') : 'none'}`);

  const elfNamesApp = elf?.stats?.logFilesInWindow !== 0 && (elfCols ?? []).some((c) => c !== 'USER_ID' && c !== 'CLIENT_IP');
  let verdict;
  // GUARD(test: test/lib/callermap-runner.test.js::does not say yes from a LoginHistory sample that hit its row limit): a capped sample can miss older integrations, so it cannot support a yes
  if (coverage != null && coverage >= 0.8 && !lh.truncated) verdict = 'yes';
  else if ((coverage ?? 0) > 0 || (oauthApps ?? 0) > 0 || elfNamesApp) verdict = 'partly';
  else if (coverage === 0 && oauthApps === 0) verdict = 'no';
  else verdict = 'unknown';

  return { verdict, heuristic: true, signals };
}

/**
 * Run every probe source against one org. Sources run one after another so a
 * large org is not hit with parallel 2,000-row queries.
 */
export async function runCallermapProbe(orgAlias, { lookbackDays = CALLERMAP_DEFAULTS.lookbackDays, now = Date.now(), queryFn = query } = {}) {
  const sinceMs = now - lookbackDays * 24 * 60 * 60 * 1000;
  const ctx = { since: toSoqlDate(sinceMs), sinceMs, lookbackDays };
  const sources = [];
  for (const source of PROBE_SOURCES) {
    sources.push(await probeSource(orgAlias, source, ctx, { queryFn }));
  }
  const count = (status) => sources.filter((s) => s.status === status).length;
  return {
    probe: true,
    timestamp: new Date(now).toISOString(),
    org: orgAlias,
    lookbackDays,
    sources,
    appNaming: assessAppNaming(sources),
    summary: { total: sources.length, readable: count('readable'), partial: count('partial'), unreadable: count('unreadable') },
  };
}

/** Groups one aggregate query can return: Salesforce does not page an aggregate query. */
const LOGIN_GROUP_LIMIT = 2000;
const LOGIN_MAX_QUERIES = 100;
const LOGIN_MIN_SLICE_MS = 10 * 60 * 1000;
const USAGE_MAX_LOGS = 2000;
const DAY_MS = 24 * 60 * 60 * 1000;

const LOGIN_GROUP_FIELDS = ['UserId', 'LoginType', 'LoginSubType', 'ApiType', 'ApiVersion', 'Application', 'ClientVersion', 'Status'];

/**
 * LoginHistory, grouped. ApiType and ApiVersion cannot be filtered in a query, so
 * every sign-in is grouped and sorted out here. A full answer (2,000 groups) is
 * thrown away and its window read again in two halves, newest half first, until
 * the slices are 10 minutes or 100 queries were sent.
 */
async function readLoginGroups(orgAlias, fromMs, toMs, { queryFn, onGroup }) {
  const stack = [[fromMs, toMs]];
  const missing = [];
  let queries = 0;
  while (stack.length) {
    const [a, b] = stack.pop();
    if (queries >= LOGIN_MAX_QUERIES) {
      missing.push(`sign-ins before ${toSoqlDate(b)} were not read (the ${LOGIN_MAX_QUERIES}-query limit)`);
      break;
    }
    queries++;
    let rows;
    try {
      rows = await queryFn(
        orgAlias,
        `SELECT ${LOGIN_GROUP_FIELDS.join(', ')}, COUNT(Id) logins, MIN(LoginTime) firstLogin, MAX(LoginTime) lastLogin FROM LoginHistory ` +
          `WHERE LoginTime >= ${toSoqlDate(a)} AND LoginTime < ${toSoqlDate(b)} ` +
          `GROUP BY ${LOGIN_GROUP_FIELDS.join(', ')} LIMIT ${LOGIN_GROUP_LIMIT}`,
        { strict: true },
      );
    } catch (err) {
      // GUARD(test: test/lib/caller-inventory.test.js::U112: a source that cannot be read is named with its reason, and both together): with nothing read yet the error must surface
      if (b === toMs) throw err;
      missing.push(`sign-ins before ${toSoqlDate(b)} were not read: ${problemText(err?.message)}`);
      break;
    }
    if (rows.length >= LOGIN_GROUP_LIMIT) {
      const mid = Math.floor((a + b) / 2000) * 1000;
      if (b - a > LOGIN_MIN_SLICE_MS && mid > a) {
        stack.push([a, mid], [mid, b]);
        continue;
      }
      missing.push(`some sign-ins from ${toSoqlDate(a)} to ${toSoqlDate(b)} were not read (the ${LOGIN_GROUP_LIMIT}-group limit of one query)`);
    }
    for (const r of rows) onGroup(r);
  }
  return missing;
}

/** Login types that SOAP login() is recorded under (Help 005132110). */
const MAYBE_SOAP = /^(other apex api|partner product)$/i;

const blank = (v) => (hasValue(v) ? String(v) : null);

/**
 * A sign-in through a browser: the standard login page (`Application`) or single
 * sign-on (application `Browser`), and nothing that says API, SOAP or OAuth. A
 * connected app may be named "Browser" too, and SOAP login() can come without an
 * API type, so those login types stay callers.
 */
function isBrowserSignIn({ LoginType: type, Application: application }, { apiType, version, subType }) {
  if (apiType || version || /^(soap|oauth)/i.test(subType ?? '') || /^remote access/i.test(type ?? '') || MAYBE_SOAP.test(type ?? '')) return false;
  return type === 'Application' || /^browser$/i.test(application ?? '') || /^ui /i.test(subType ?? '');
}

/** The caller a LoginHistory group stands for; null for a browser sign-in. */
function loginCaller(r) {
  const apiType = blank(r.ApiType);
  const subType = blank(r.LoginSubType);
  const version = normalizeVersion(r.ApiVersion);
  if (isBrowserSignIn(r, { apiType, version, subType })) return null;
  // GUARD(test: test/lib/caller-inventory.test.js::U112: says "unknown" for a possible SOAP login without a login subtype or API): without subtype and API type a SOAP login cannot be told
  let soapLogin = /^soap/i.test(apiType ?? '') || /^soap api/i.test(subType ?? '');
  if (!soapLogin && !apiType && !subType && MAYBE_SOAP.test(r.LoginType ?? '')) soapLogin = null;
  const application = cleanClientName(r.Application);
  const client = application ?? cleanClientName(r.ClientVersion);
  return {
    client,
    clientFrom: application ? 'application' : client ? 'client version' : null,
    userId: r.UserId ?? null,
    family: apiType && stripControl(apiType),
    version,
    soapLogin,
    loginType: blank(r.LoginType),
    loginSubType: subType,
  };
}

const spanText = (oldest, newest) => `${oldest} to ${newest}`;

async function loginSource(orgAlias, { fromMs, now, days, queryFn }) {
  const base = { id: 'login-history', title: 'Login history', unit: 'login', asked: `sign-ins from ${toSoqlDate(fromMs)} to ${toSoqlDate(now)} (${days} days)` };
  const tally = new CallerTally();
  let browser = 0;
  let oldest = null;
  let newest = null;
  let missing;
  try {
    missing = await readLoginGroups(orgAlias, fromMs, now, {
      queryFn,
      onGroup: (r) => {
        const n = Number(r.logins) || 0;
        const first = utcDay(r.firstLogin);
        const last = utcDay(r.lastLogin);
        if (!oldest || first < oldest) oldest = first;
        if (!newest || last > newest) newest = last;
        const caller = loginCaller(r);
        if (!caller) browser += n;
        else tally.add(caller, n, { firstSeen: first, lastSeen: last, failed: r.Status === 'Success' ? 0 : n });
      },
    });
  } catch (err) {
    return { source: { ...base, status: 'unreadable', available: null, missing: [problemText(err?.message)], notes: [], total: 0 }, tally: new CallerTally() };
  }
  const visibility = await loginHistoryVisibility(orgAlias);
  if (visibility.all !== true) missing.push(problemText(visibility.reason));
  if (tally.unlistedCalls) missing.push(`${tally.unlistedCalls} sign-in(s) are counted but not listed (the ${tally.maxCallers}-caller limit)`);
  const notes = [];
  if (browser) notes.push(`${browser} browser sign-in(s) were left out: they are not API callers`);
  const seen = tally.total + browser;
  const available = seen
    ? { oldest, newest, text: `rows dated ${spanText(oldest, newest)}` }
    : { oldest: null, newest: null, text: 'no sign-in in the window' };
  return { source: { ...base, status: missing.length ? 'partial' : seen ? 'read' : 'empty', available, missing, notes, total: tally.total }, tally };
}

async function usageSource(orgAlias, { windowDays, queryFn, readLog, onProgress, archive }) {
  const days = windowDays.length;
  const base = {
    id: 'api-total-usage', title: 'API Total Usage event logs', unit: 'call',
    asked: `the daily logs of ${spanText(windowDays[0], windowDays.at(-1))} (${days} whole UTC days)`,
  };
  const tally = new CallerTally();
  const missing = [];
  let list;
  try {
    list = await listEventLogs(orgAlias, 'ApiTotalUsage', windowDays, { limit: USAGE_MAX_LOGS, queryFn });
  } catch (err) {
    const why = `${problemText(err?.message)}. Reading event log files takes the View Event Log Files and API Enabled user permissions`;
    if (!archive.days.size) {
      return { source: { ...base, status: 'unreadable', available: null, missing: [why, ...archive.problems], notes: [], total: 0 }, tally };
    }
    missing.push(`the org's own logs could not be listed, so only the archive was read: ${why}`);
    list = { logs: [], limitReached: false, loggedDays: new Set(), undated: [] };
  }
  missing.push(...archive.problems);

  const readDays = new Set();
  const columnsMissing = new Set();
  // GUARD(test: test/lib/caller-inventory.test.js::U112: does not guess about connected apps when the log has no CONNECTED_APP_ID): logs without the app id column would count as calls without an app
  const byApp = { calls: 0, without: 0 };
  const countLog = (log, day) => {
    for (const c of log.columnsMissing ?? []) columnsMissing.add(c);
    if (!log.columnsMissing?.includes('CONNECTED_APP_ID')) {
      for (const { calls, appId } of log.callers) {
        byApp.calls += calls;
        if (!appId) byApp.without += calls;
      }
    }
    // GUARD(test: test/lib/caller-inventory.test.js::U112: a retired version whose callers are not listed still counts per rule, in): the caller list is limited; only the totals hold every call
    tally.addLog(log, { firstSeen: day });
  };
  // GUARD(test: test/lib/caller-inventory.test.js::U112: an archived day and a live day add up once each, and a day in both is): archived days would be counted twice
  const fromArchive = [];
  const partialDays = new Map();
  for (const [day, held] of archive.days) {
    list.loggedDays.add(day);
    if (held.partial) {
      partialDays.set(day, [...held.logs]);
      continue;
    }
    readDays.add(day);
    fromArchive.push(day);
    for (const l of held.logs) countLog(l, day);
  }
  const live = list.logs.filter((l) => !readDays.has(l.day));
  const hourlyDays = new Set();
  for (const [i, log] of live.entries()) {
    const label = log.day ? `the log of ${log.day}` : `log ${log.Id}, whose date could not be read,`;
    onProgress?.(`reading ${label} (${i + 1} of ${live.length})`);
    const got = await readLog(orgAlias, log, { eventType: 'ApiTotalUsage' });
    if (got.error) {
      missing.push(`${label} could not be read: ${problemText(got.error)}`);
      continue;
    }
    const incomplete = got.incomplete ? problemText(got.incomplete) : null;
    const read = { ...got, incomplete, id: log.Id, interval: log.Interval ?? 'Daily' };
    if (partialDays.has(log.day)) {
      partialDays.get(log.day).push(read);
      continue;
    }
    if (incomplete) missing.push(`${label} was only partly read: ${incomplete}`);
    else if (log.day && read.interval !== 'Daily') hourlyDays.add(log.day);
    else if (log.day) readDays.add(log.day);
    countLog(read, log.day);
  }
  for (const [day, known] of partialDays) {
    const best = bestLogs(known);
    for (const l of best) countLog(l, day);
    if (best.some((l) => archive.days.get(day).logs.includes(l))) fromArchive.push(day);
    const why = whyPartial(best);
    if (why) missing.push(`only part of ${day} could be read: ${why}`);
    else readDays.add(day);
  }
  if (hourlyDays.size) missing.push(`there are only hourly logs of ${[...hourlyDays].sort().join(', ')}, which may not cover the whole day`);

  const history = logHistory(windowDays, {
    loggedDays: list.loggedDays, readDays, listComplete: !list.limitReached && !list.undated.length, allRead: !missing.length,
  });
  if (list.limitReached) missing.push(`only the newest ${USAGE_MAX_LOGS} logs were listed (the log limit)`);
  if (!list.logs.length && !archive.days.size) {
    missing.push(`no log exists for the ${days} days. That is normal when the org made no API calls, when yesterday's log is not written yet, ` +
      'or when the org writes no event log files (Setup, Event Monitoring Settings, "Generate Event Log Files")');
  } else if (history.daysWithoutLog?.length) {
    missing.push(`no log for ${history.daysWithoutLog.length} of the ${days} days: an org without the Event Monitoring add-on keeps one day, ` +
      'and a day without API calls has no log');
  }
  if (columnsMissing.size) missing.push(`the logs have no ${[...columnsMissing].join(', ')} column(s), so those details are unknown`);
  if (tally.unlistedCalls) missing.push(`${tally.unlistedCalls} call(s) are not listed by caller (the ${tally.maxCallers}-caller limit)`);
  const notes = [];
  if (fromArchive.length) {
    fromArchive.sort();
    notes.push(`${fromArchive.length} day(s) come from the local archive (\`sfdt audit archive\`): ${spanText(fromArchive[0], fromArchive.at(-1))}`);
  }
  if (byApp.without) {
    const covers = tally.unlistedCalls ? ' of the listed callers' : '';
    notes.push(`${byApp.without} of ${byApp.calls} call(s)${covers} have no connected app id: they came through SOAP login() or through a session made another way, and the log does not say which`);
  }
  const { oldestLogDate: oldest, newestLogDate: newest } = history.available;
  const available = oldest
    ? { oldest, newest, text: `logs dated ${spanText(oldest, newest)} (${history.available.daysWithLog} of ${days} days)` }
    : { oldest: null, newest: null, text: list.logs.length ? 'logs without a date in the window' : 'no log' };
  const status = missing.length === 0 ? 'read' : list.logs.length || archive.days.size ? 'partial' : 'empty';
  return { source: { ...base, status, available, missing, notes, total: tally.total, history }, tally };
}

/** The days the local archive holds for this org. The org id is only asked for when there is an archive. */
async function readArchive(orgAlias, logDir, windowDays, orgIdFn) {
  const none = { days: new Map(), problems: [] };
  if (!logDir || !hasArchive(logDir)) return none;
  const orgId = await orgIdFn(orgAlias);
  if (!orgId) return { ...none, problems: ['there is a local archive, but the org id could not be read, so it was not used'] };
  try {
    return { days: await archivedUsage(logDir, orgId, windowDays), problems: [] };
  } catch (err) {
    return { ...none, problems: [problemText(err?.message)] };
  }
}

/** What neither source can show, whatever was read. Part of every result. */
const CANNOT_TELL = [
  'A SOAP login() sign-in usually has the application "N/A" in LoginHistory, so it can name the user but not the program. Ask the user\'s owner.',
  'LoginHistory holds sign-ins, not calls: a caller that reuses a session or token does not appear, and an OAuth sign-in has no API version.',
  'CLIENT_NAME in the usage logs is whatever the client sends, and many send nothing.',
  'A composite request is logged once with its own version: requests inside it on another version are not visible in API Total Usage.',
];

/**
 * `sfdt audit callermap`: which clients call the org's APIs, on which version,
 * and which of them an announced retirement affects.
 *
 * Read-only. Event logs pass through a temporary folder that is deleted; nothing
 * else is written. With `logDir`, days stored by `sfdt audit archive` fill in for
 * logs the org no longer has. Sign-ins and calls are counted apart (`source`, `unit`) and
 * never added together: one integration can be in both.
 *
 * `status`: 'affected' (at least one caller a rule names), 'possible' (only
 * callers that may be: the data cannot say), 'none-found' (none in what was read;
 * `complete` says whether that was everything asked for), 'no-data' (no API
 * sign-in and no call anywhere) or 'unreadable' (no source could be read).
 */
export async function runCallerInventory(orgAlias, {
  lookbackDays = CALLERMAP_DEFAULTS.lookbackDays, now = Date.now(), queryFn = query, readLog = readCallerLog, onProgress,
  logDir = null, orgIdFn = getOrgId,
} = {}) {
  const toMs = Math.floor(now / 1000) * 1000;
  const fromMs = toMs - lookbackDays * DAY_MS;
  const windowDays = wholeDaysBefore(lookbackDays, now);
  const archive = await readArchive(orgAlias, logDir, windowDays, orgIdFn);
  const parts = [
    await loginSource(orgAlias, { fromMs, now: toMs, days: lookbackDays, queryFn }),
    await usageSource(orgAlias, { windowDays, queryFn, readLog, onProgress, archive }),
  ];
  const sources = parts.map((p) => p.source);
  const callers = parts.flatMap(({ source, tally }) => tally.callers().map(({ calls, ...c }) => ({ source: source.id, unit: source.unit, count: calls, ...c })));
  const byRule = {};
  const possibleByRule = {};
  for (const { source, tally } of parts) {
    for (const [id, n] of Object.entries(tally.byRule)) byRule[id] = { ...byRule[id], [source.id]: n };
    for (const [id, n] of Object.entries(tally.possibleByRule)) possibleByRule[id] = { ...possibleByRule[id], [source.id]: n };
  }
  const affected = callers.filter((c) => c.affected.length);
  const possible = callers.filter((c) => !c.affected.length && c.possible.length);
  const notListed = (exact, listed) => Math.max(0, parts.reduce((n, p) => n + p.tally[exact], 0) - listed.reduce((n, c) => n + c.count, 0));
  const summary = {
    callers: callers.length,
    affected: affected.length,
    possible: possible.length,
    notListed: { affected: notListed('affectedCalls', affected), possible: notListed('possibleCalls', possible) },
    unknownVersion: parts.reduce((n, p) => n + p.tally.unknownVersion, 0),
    byRule,
    possibleByRule,
  };
  const anyAffected = Object.keys(byRule).length > 0;
  const anyPossible = parts.some((p) => Object.keys(p.tally.possibleByRule).length);
  const complete = sources.every((s) => s.status === 'read' || (s.id === 'login-history' && s.status === 'empty'));
  let status;
  if (sources.every((s) => s.status === 'unreadable')) status = 'unreadable';
  else if (anyAffected) status = 'affected';
  else if (anyPossible) status = 'possible';
  else status = sources.some((s) => s.total) ? 'none-found' : 'no-data';
  return {
    timestamp: new Date(now).toISOString(),
    org: orgAlias,
    requested: { days: lookbackDays, from: toSoqlDate(fromMs), to: toSoqlDate(toMs) },
    status,
    complete,
    conclusion: conclude({ status, complete, summary, sources, days: lookbackDays }),
    rules: callerRules(),
    sources,
    callers,
    summary,
    cannotTell: CANNOT_TELL,
  };
}

/** The callers that are listed and, when the caller limit left some out, the sign-ins or calls of those. */
function withNotListed(listedText, listed, notListed) {
  if (!notListed) return listedText;
  const rest = 'sign-in(s) or call(s) of callers that are not listed';
  return listed ? `${listedText} and ${notListed} more ${rest}` : `${notListed} ${rest}`;
}

function conclude({ status, complete, summary, sources, days }) {
  const read = sources.filter((s) => s.total).map((s) => `${s.title.toLowerCase().replace('api total usage', 'API Total Usage')} (${s.available.text})`).join(' and ');
  const unreadable = sources.filter((s) => s.status === 'unreadable').map((s) => `${s.title} could not be read`);
  const tail = [];
  if (status !== 'unreadable' && unreadable.length) tail.push(...unreadable);
  const counted = sources.reduce((n, s) => n + s.total, 0);
  const unknown = summary.unknownVersion ? `${summary.unknownVersion} of ${counted} sign-in(s) or call(s) have no API version on record, so they are neither cleared nor counted as old` : '';
  const lead = unknown && summary.unknownVersion === counted ? `${unknown}. ` : '';
  if (unknown && !lead) tail.push(unknown);
  if (!complete && status !== 'unreadable') tail.push(`this is not an answer for the whole ${days} days: see what is missing per source`);
  const end = tail.length ? `. ${tail.map((t) => t[0].toUpperCase() + t.slice(1)).join('. ')}.` : '.';
  const affected = withNotListed(`${summary.affected} caller(s)`, summary.affected, summary.notListed.affected);
  const mayBe = summary.possible || summary.notListed.possible ? withNotListed(summary.possible, summary.possible, summary.notListed.possible) : '';
  switch (status) {
    case 'unreadable': return 'No source could be read, so there is no answer.';
    case 'no-data': return `No API sign-in or API call was there to read, so there is no answer${end}`;
    case 'affected': return `${lead}${affected} affected by an announced retirement${mayBe ? `, and ${mayBe} that may be,` : ''} in what was read: ${read}${end}`;
    case 'possible': return `${lead}No caller is certainly affected, but ${mayBe} may be, in what was read: ${read}${end}`;
    default: return `${lead}No affected callers in what was read: ${read}${end}`;
  }
}
