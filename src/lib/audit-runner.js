import { ORG_HEALTH_THRESHOLDS } from '@sfdt/flow-core';
import { query, toSoqlDate } from './org-query.js';
import { result, errored, degraded, summarize, oneLine } from './check-result.js';
import { DEFAULT_API_VERSION_WARN_BEHIND } from './api-version-floor.js';
import { retirementDateText } from './retirement-registry.js';

/**
 * Org diagnose & audit runner.
 *
 * Clean-room reimplementation of the read-only org-health diagnostics popular
 * in Salesforce DevOps tooling (audit trail, license usage, MFA coverage,
 * unused Apex, inactive users, deprecated API versions). Each check is a pure
 * async function that returns a normalised result object so the CLI, GUI, and
 * MCP surfaces can render them uniformly:
 *
 *   { id, title, status: 'ok'|'warn'|'fail'|'error', summary, findings: [...] }
 *
 * Checks never throw to the orchestrator — a failed query is captured as an
 * `error` status so `audit all` always produces a complete snapshot.
 */

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Single source of truth for audit-check fallback defaults.
 *
 * Usage/coverage/age thresholds come from the shared @sfdt/flow-core rulebook
 * (ORG_HEALTH_THRESHOLDS) so the CLI, GUI, and Chrome extension band findings
 * identically. NOTE: licenseWarnThreshold changed 0.9 → 0.75 here as part of
 * that unification — the CLI now warns at the same 75% point Chrome uses.
 * CLI-only knobs (auditTrailLookbackDays) have no shared equivalent and stay
 * local. These values are mirrored in src/templates/sfdt.config.json (under
 * `audit`), which remains the canonical config the user edits.
 */
export const AUDIT_DEFAULTS = {
  auditTrailLookbackDays: 30,
  // GUARD(test: test/lib/audit-runner.test.js::puts the row cap into the query): an unbounded sweep overflows the stdout buffer with ENOBUFS
  auditTrailMaxRows: 5000,
  auditTrailVelocityWindowHours: 24,
  auditTrailVelocityFactor: 3,
  // GUARD(test: test/lib/audit-runner.test.js::does not flag a small absolute burst — 1 to 3 changes is not an incident): without a floor, every quiet admin trips the multiple
  auditTrailVelocityMinEvents: 10,
  licenseWarnThreshold: ORG_HEALTH_THRESHOLDS.usageAmber,
  inactiveUserDays: ORG_HEALTH_THRESHOLDS.inactiveUserDays,
  minApiVersion: ORG_HEALTH_THRESHOLDS.minApiVersionFloor,
  apiVersionWarnBehind: DEFAULT_API_VERSION_WARN_BEHIND,
  fieldDescriptionMaxMissing: 0,
  connectedAppFlagPermissive: true,
  soapLoginLookbackDays: 30,
  oauthFlowLookbackDays: 30,
  archiveRetentionDays: 400,
};

const SOAP_LOGIN_RETIREMENT = { minApi: 31, maxApi: 64, retires: retirementDateText('soap-login-retirement') };
const USE_ANY_API_AUTH_SINCE = retirementDateText('soap-login-use-any-api-auth');
const LOGIN_HISTORY_CAP = 2000;
// GUARD(test: test/lib/audit-runner.test.js::U109: user ids that are not Salesforce ids never reach the permission query): ids go into SOQL, so anything else is injection
const SALESFORCE_ID = /^[a-zA-Z0-9]{15}(?:[a-zA-Z0-9]{3})?$/;
const ID_CHUNK = 100;

const ECA_MIGRATION_NOTE =
  'Creating new connected apps is disabled by default in every org (re-enabling needs Salesforce Support), and uninstalled connected apps are blocked for most users since September 2025. Existing connected apps keep working; build new integrations as External Client Apps and plan to move these.';

/**
 * Setup-audit-trail actions worth a closer look, each carrying a severity and a
 * plain-English category.
 *
 * The list used to be flat strings, which made every hit equal: a deleted
 * report and a changed password policy produced the same undifferentiated
 * "suspicious change" line, and the check could only ever return `warn`. That
 * is why it never gated anything.
 *
 * `critical` means the change alters who can get in or what they can reach —
 * the class of change a reviewer wants to see the same day. `elevated` is worth
 * reading but not worth failing a pipeline over. Patterns are matched
 * case-insensitively as substrings against `Action` and `Section`, as before.
 */
const SUSPECT_PATTERNS = [
  { pattern: 'changedpasswordpolicy', severity: 'critical', category: 'Password policy' },
  { pattern: 'changedsessionsettings', severity: 'critical', category: 'Session settings' },
  { pattern: 'manageipranges', severity: 'critical', category: 'Login IP ranges' },
  { pattern: 'changedpassword', severity: 'elevated', category: 'Password change' },
  { pattern: 'resetpassword', severity: 'elevated', category: 'Password reset' },
  { pattern: 'suorgadminlogin', severity: 'critical', category: 'Login as another user' },
  { pattern: 'changedprofile', severity: 'critical', category: 'Profile assignment' },
  { pattern: 'changedadmin', severity: 'critical', category: 'Admin change' },
  { pattern: 'permsetassign', severity: 'critical', category: 'Permission set assignment' },
  { pattern: 'permsetlicenseassign', severity: 'critical', category: 'Permission set licence' },
  { pattern: 'frozeuser', severity: 'elevated', category: 'User frozen' },
  { pattern: 'deactivateuser', severity: 'elevated', category: 'User deactivated' },
  { pattern: 'connectedapp', severity: 'critical', category: 'Connected app' },
  { pattern: 'remoteaccess', severity: 'critical', category: 'Remote access' },
  { pattern: 'namedcredential', severity: 'critical', category: 'Named credential' },
  { pattern: 'certificate', severity: 'critical', category: 'Certificate or key' },
  { pattern: 'deleted', severity: 'elevated', category: 'Deletion' },
];

/**
 * Classify one SetupAuditTrail row.
 *
 * Returns null when nothing matches. The FIRST match wins and the list is
 * ordered most-specific first, so `changedpasswordpolicy` is a policy change
 * rather than being swallowed by the `changedpassword` entry underneath it.
 */
export function classifyAuditAction(row) {
  const hay = `${row?.Action || ''} ${row?.Section || ''}`.toLowerCase();
  if (!hay.trim()) return null;
  for (const entry of SUSPECT_PATTERNS) {
    if (hay.includes(entry.pattern)) {
      return { severity: entry.severity, category: entry.category };
    }
  }
  return null;
}

/** Who a row is attributed to. Delegated (Login-As) work is still that user's. */
function auditActor(row) {
  return row?.CreatedBy?.Name ?? row?.DelegateUser ?? 'Unknown';
}

/**
 * Per-user change velocity, measured against each user's own baseline.
 *
 * The window is split rather than compared across runs: the most recent
 * `windowHours` is the observation, everything older in the same lookback is
 * the baseline, and both are expressed as changes per day so windows of
 * different lengths are comparable.
 *
 * Why not read past runs out of logs/history.db? `queryRuns` is right there and
 * exported, but the stored summary carries only {ok, warn, fail, error, total}
 * — no per-user counts — so a cross-run baseline would need new persisted
 * state. Worse, past runs have heterogeneous lookback windows and orgs, so the
 * baseline would silently depend on how often the user happens to run an audit.
 * One query, split in two, depends on nothing but itself.
 *
 * A user with no baseline activity is NOT reported: first-seen is not a spike,
 * and treating it as one makes every new admin an incident on their first day.
 */
export function detectVelocityAnomalies(rows, { now, lookbackDays, windowHours, factor, minEvents }) {
  const windowMs = windowHours * 60 * 60 * 1000;
  const cutoff = now - windowMs;
  const lookbackMs = lookbackDays * DAY_MS;
  const baselineDays = Math.max((lookbackMs - windowMs) / DAY_MS, 1);
  const observedDays = Math.max(windowMs / DAY_MS, 1 / 24);

  const perUser = new Map();
  for (const row of rows) {
    const at = Date.parse(row?.CreatedDate ?? '');
    if (!Number.isFinite(at)) continue;
    const user = auditActor(row);
    const bucket = perUser.get(user) ?? { observed: 0, baseline: 0 };
    if (at >= cutoff) bucket.observed += 1;
    else bucket.baseline += 1;
    perUser.set(user, bucket);
  }

  const anomalies = [];
  for (const [user, { observed, baseline }] of perUser) {
    if (observed < minEvents) continue;
    if (baseline === 0) continue;
    const observedRate = observed / observedDays;
    const baselineRate = baseline / baselineDays;
    if (baselineRate <= 0) continue;
    const ratio = observedRate / baselineRate;
    if (ratio < factor) continue;
    anomalies.push({
      user,
      observed,
      windowHours,
      observedPerDay: Number(observedRate.toFixed(2)),
      baselinePerDay: Number(baselineRate.toFixed(2)),
      ratio: Number(ratio.toFixed(1)),
    });
  }
  // GUARD(test: test/lib/audit-runner.test.js::sorts the loudest spike first): the report truncates, so the biggest spike must come first
  return anomalies.sort((a, b) => b.ratio - a.ratio);
}

const ISODate = toSoqlDate;

/**
 * Recent suspicious setup activity from SetupAuditTrail.
 */
export async function checkAuditTrail(orgAlias, {
  lookbackDays = AUDIT_DEFAULTS.auditTrailLookbackDays,
  maxRows = AUDIT_DEFAULTS.auditTrailMaxRows,
  velocityWindowHours = AUDIT_DEFAULTS.auditTrailVelocityWindowHours,
  velocityFactor = AUDIT_DEFAULTS.auditTrailVelocityFactor,
  velocityMinEvents = AUDIT_DEFAULTS.auditTrailVelocityMinEvents,
} = {}) {
  const id = 'audittrail';
  const title = 'Suspicious setup activity';
  try {
    const now = Date.now();
    const since = ISODate(now - lookbackDays * DAY_MS);
    const records = await query(
      orgAlias,
      `SELECT Action, Section, CreatedDate, CreatedBy.Name, Display, DelegateUser ` +
        `FROM SetupAuditTrail WHERE CreatedDate >= ${since} ORDER BY CreatedDate DESC LIMIT ${maxRows}`,
    );

    // GUARD(test: test/lib/audit-runner.test.js::reports truncation instead of presenting a partial scan as clean): a truncated scan loses the baseline and must not read as clean
    const truncated = records.length >= maxRows;

    const findings = [];
    let criticalCount = 0;
    for (const r of records) {
      const classified = classifyAuditAction(r);
      if (!classified) continue;
      if (classified.severity === 'critical') criticalCount += 1;
      findings.push({
        action: r.Action,
        section: r.Section,
        user: auditActor(r),
        date: r.CreatedDate,
        detail: r.Display,
        severity: classified.severity,
        category: classified.category,
      });
    }

    // GUARD(test: test/lib/audit-runner.test.js::fails on a velocity anomaly even with no suspect action at all): filtering to suspect actions first discards the volume that signals a burst
    const anomalies = truncated
      ? []
      : detectVelocityAnomalies(records, {
          now,
          lookbackDays,
          windowHours: velocityWindowHours,
          factor: velocityFactor,
          minEvents: velocityMinEvents,
        });
    for (const a of anomalies) {
      findings.push({
        anomaly: 'velocity',
        user: a.user,
        observed: a.observed,
        windowHours: a.windowHours,
        observedPerDay: a.observedPerDay,
        baselinePerDay: a.baselinePerDay,
        ratio: a.ratio,
      });
    }

    // GUARD(test: test/lib/audit-runner.test.js::FAILS on a critical change, so it gates CI and clears the notify threshold): only fail gates CI and clears the notify threshold
    const status = criticalCount > 0 || anomalies.length > 0
      ? 'fail'
      : findings.length > 0
        ? 'warn'
        : 'ok';

    const parts = [];
    if (criticalCount) parts.push(`${criticalCount} critical`);
    const elevated = findings.filter((f) => f.severity === 'elevated').length;
    if (elevated) parts.push(`${elevated} elevated`);
    if (anomalies.length) {
      parts.push(`${anomalies.length} user(s) above ${velocityFactor}× their own baseline`);
    }
    let summary = parts.length
      ? `${parts.join(', ')} in the last ${lookbackDays} days`
      : `No suspicious setup changes in the last ${lookbackDays} days`;
    if (truncated) {
      summary += ` — TRUNCATED at ${maxRows} rows, so older changes were not read and velocity was skipped; narrow the window or raise audit.auditTrailMaxRows`;
    }

    return result(id, title, status, summary, findings);
  } catch (err) {
    return errored(id, title, err);
  }
}

/**
 * License usage — flags licenses near or at their limit.
 */
export async function checkLicenses(orgAlias, { warnThreshold = AUDIT_DEFAULTS.licenseWarnThreshold } = {}) {
  const id = 'licenses';
  const title = 'License usage';
  try {
    const records = await query(
      orgAlias,
      `SELECT Name, TotalLicenses, UsedLicenses, Status FROM UserLicense ` +
        `WHERE Status = 'Active' AND TotalLicenses > 0 ORDER BY Name`,
    );
    const findings = records
      .map((r) => {
        const ratio = r.TotalLicenses ? r.UsedLicenses / r.TotalLicenses : 0;
        return {
          name: r.Name,
          used: r.UsedLicenses,
          total: r.TotalLicenses,
          ratio: Number(ratio.toFixed(2)),
          atRisk: ratio >= warnThreshold,
        };
      })
      .filter((f) => f.atRisk);
    return result(id, title, findings.length ? 'warn' : 'ok',
      findings.length
        ? `${findings.length} license type(s) at or above ${Math.round(warnThreshold * 100)}% usage`
        : 'All license types have headroom',
      findings);
  } catch (err) {
    return errored(id, title, err);
  }
}

/**
 * MFA coverage — active human users with no registered MFA method.
 */
export async function checkMfa(orgAlias) {
  const id = 'mfa';
  const title = 'MFA coverage';
  try {
    // GUARD(test: test/lib/audit-runner.test.js::checkMfa warns when the user rows were cut off): capped lists give wrong counts; Salesforce rejects the semi-join that would avoid them
    const PAGE = 2000;
    const mfaRows = await query(orgAlias, 'SELECT UserId FROM TwoFactorMethodsInfo');
    const enrolled = new Set(mfaRows.map((r) => r.UserId));
    const users = await query(
      orgAlias,
      `SELECT Id, Username, Name, Profile.UserLicense.Name FROM User ` +
        `WHERE IsActive = true AND UserType = 'Standard' ORDER BY Name LIMIT ${PAGE}`,
    );
    const truncated = mfaRows.length >= PAGE || users.length >= PAGE;
    const findings = users
      .filter((u) => !enrolled.has(u.Id))
      .map((u) => ({ username: u.Username, name: u.Name, license: u.Profile?.UserLicense?.Name }));
    const truncNote = truncated
      ? ` (results truncated at ${PAGE} rows — MFA coverage count may be incomplete)`
      : '';
    return result(id, title, findings.length || truncated ? 'warn' : 'ok',
      (findings.length
        ? `${findings.length} active user(s) without a registered MFA method`
        : 'All active standard users have MFA registered') + truncNote,
      findings);
  } catch (err) {
    // GUARD(test: test/lib/audit-runner.test.js::when TwoFactorMethodsInfo is not queryable): some orgs reject TwoFactorMethodsInfo; that must not fail CI
    return degraded(id, title, err, 'MFA coverage (TwoFactorMethodsInfo)');
  }
}

/**
 * MFA enforcement readiness — active users who are not ready for Salesforce's
 * phishing-resistant MFA enforcement (July 2026): no MFA method registered at
 * all, or only non-phishing-resistant methods (TOTP / Salesforce Authenticator /
 * temporary code). Phishing-resistant = security key (HasSecurityKey for modern
 * WebAuthn registrations, HasU2F for legacy U2F ones) or built-in (platform)
 * authenticator (HasBuiltInAuthenticator), per TwoFactorMethodsInfo.
 *
 * TwoFactorMethodsInfo is queryable in most orgs but is permission-gated, so a
 * rejected query degrades to warn (never error) — a missing API must not fail CI.
 */
export async function checkMfaReadiness(orgAlias) {
  const id = 'mfa-readiness';
  const title = 'MFA enforcement readiness';
  try {
    // GUARD(test: test/lib/audit-runner.test.js::checkMfaReadiness warns when its rows were cut off): capped lists give wrong counts; Salesforce rejects the semi-join that would avoid them
    const PAGE = 2000;
    const methods = await query(
      orgAlias,
      'SELECT UserId, HasTotp, HasU2F, HasSecurityKey, HasBuiltInAuthenticator, HasSalesforceAuthenticator, HasTempCode FROM TwoFactorMethodsInfo',
    );
    const byUser = new Map();
    for (const m of methods) {
      const prev = byUser.get(m.UserId) ?? { any: false, phishingResistant: false };
      const phishingResistant =
        m.HasSecurityKey === true || m.HasU2F === true || m.HasBuiltInAuthenticator === true;
      byUser.set(m.UserId, {
        any: prev.any || phishingResistant || m.HasTotp === true ||
          m.HasSalesforceAuthenticator === true || m.HasTempCode === true,
        phishingResistant: prev.phishingResistant || phishingResistant,
      });
    }
    const users = await query(
      orgAlias,
      `SELECT Id, Username, Name FROM User WHERE IsActive = true AND UserType = 'Standard' ORDER BY Name LIMIT ${PAGE}`,
    );
    const truncated = methods.length >= PAGE || users.length >= PAGE;
    const findings = [];
    for (const u of users) {
      const reg = byUser.get(u.Id);
      if (!reg || !reg.any) {
        findings.push({ username: u.Username, name: u.Name, detail: 'No MFA method registered' });
      } else if (!reg.phishingResistant) {
        findings.push({
          username: u.Username,
          name: u.Name,
          detail: 'Only non-phishing-resistant MFA (TOTP/authenticator app/temp code) — no security key or built-in authenticator',
        });
      }
    }
    const truncNote = truncated
      ? ` (results truncated at ${PAGE} rows — readiness count may be incomplete)`
      : '';
    return result(id, title, findings.length || truncated ? 'warn' : 'ok',
      (findings.length
        ? `${findings.length} active user(s) not ready for Salesforce's phishing-resistant MFA enforcement (July 2026)`
        : `All active standard users have a phishing-resistant MFA method ahead of the July 2026 enforcement`) + truncNote,
      findings);
  } catch (err) {
    return degraded(id, title, err, 'MFA readiness (TwoFactorMethodsInfo)');
  }
}

/**
 * SOAP login() rules — recent logins that used the SOAP login() call, read
 * against two rules: the Summer '27 retirement of login() on API 31.0–64.0,
 * and Use Any API Auth, which SOAP login() has needed at any API version in
 * every org since 1 December 2026. LoginHistory's ApiType/ApiVersion fields
 * identify SOAP traffic; logins are aggregated per user + API version +
 * client application so one chatty integration doesn't flood the report.
 * A query failure degrades to warn.
 *
 * Every SOAP login's user is checked for the permission (`useAnyApiAuth`:
 * true, false, or null when it could not be checked); `inRetirementBand` says
 * whether the login's version retires (true, false, or null when the version
 * is missing or not a number). A login is a finding when either rule may
 * apply to it: in or possibly in the band, or a user without or possibly
 * without the permission. The permission is read from PermissionSetAssignment
 * (active, unrevoked, unexpired assignments), which covers profiles,
 * permission sets and permission set groups; a muting permission set that
 * removes it is not applied, so `true` means "granted", not "not muted".
 * `complete` is true only when the history was not capped, every SOAP user's
 * permission was read, and the caller can see other users' logins
 * (loginHistoryVisibility).
 */
export async function checkSoapLogins(orgAlias, { lookbackDays = AUDIT_DEFAULTS.soapLoginLookbackDays } = {}) {
  const id = 'soap-logins';
  const title = 'SOAP login() retirement';
  try {
    // GUARD(test: test/lib/audit-runner.test.js::degrades to warn on a non-numeric configured lookback): lookbackDays comes from user config and goes into SOQL
    const days = Number.parseInt(lookbackDays, 10);
    if (!Number.isFinite(days)) {
      throw new Error(`audit.soapLoginLookbackDays must be a number, got: ${lookbackDays}`);
    }
    const since = ISODate(Date.now() - days * DAY_MS);
    // GUARD(test: test/lib/audit-runner.test.js::U109: the login query is one the org accepts: no filter on ApiType, grouped): a live org refuses an ApiType filter in WHERE and HAVING
    const rows = await query(
      orgAlias,
      'SELECT UserId, ApiType, ApiVersion, Application, COUNT(Id) logins, MAX(LoginTime) lastLogin FROM LoginHistory ' +
        `WHERE LoginTime >= ${since} GROUP BY UserId, ApiType, ApiVersion, Application ` +
        `ORDER BY MAX(LoginTime) DESC LIMIT ${LOGIN_HISTORY_CAP}`,
    );
    // GUARD(test: test/lib/audit-runner.test.js::U109: a SOAP login with a missing or non-numeric API version still reaches the): a login with no usable API version may still be in the band
    const { minApi, maxApi, retires } = SOAP_LOGIN_RETIREMENT;
    const agg = new Map();
    for (const r of rows) {
      if (!/^soap/i.test(String(r.ApiType ?? ''))) continue;
      const parsed = Number.parseFloat(r.ApiVersion);
      const v = Number.isFinite(parsed) ? parsed : null;
      const key = `${r.UserId}|${v ?? '?'}|${r.Application ?? ''}`;
      const entry = agg.get(key) ?? {
        userId: r.UserId,
        apiType: r.ApiType,
        apiVersion: v,
        inRetirementBand: v === null ? null : v >= minApi && v <= maxApi,
        application: r.Application ?? null,
        logins: 0,
        lastLogin: r.lastLogin,
      };
      entry.logins += Number(r.logins) || 0;
      if (r.lastLogin > entry.lastLogin) entry.lastLogin = r.lastLogin;
      agg.set(key, entry);
    }
    const candidates = [...agg.values()];
    const perm = await usersWithUseAnyApiAuth(orgAlias, candidates.map((f) => f.userId));
    for (const f of candidates) {
      f.useAnyApiAuth = perm.checked.has(f.userId) ? perm.granted.has(f.userId) : null;
      const notes = [];
      if (f.inRetirementBand === true) notes.push(`SOAP login() on API ${f.apiVersion.toFixed(1)} retires in ${retires}`);
      if (f.inRetirementBand === null) notes.push(`API version not recorded, so it may be in ${minApi}.0–${maxApi}.0, which retires in ${retires}`);
      if (f.useAnyApiAuth === false) {
        notes.push(`User lacks the Use Any API Auth permission, which SOAP login() needs at any API version since ${USE_ANY_API_AUTH_SINCE}`);
      }
      if (notes.length) f.detail = notes.join('; ');
    }
    // GUARD(test: test/lib/audit-runner.test.js::U109: a SOAP login on API 65.0 or later by a user without Use Any API Auth is a): the permission rule covers every API version, not only the band
    const findings = candidates.filter((f) => f.inRetirementBand !== false || f.useAnyApiAuth !== true);
    const truncated = rows.length >= LOGIN_HISTORY_CAP;
    const visibility = await loginHistoryVisibility(orgAlias);
    const truncNote = (truncated
      ? ` (login history truncated at ${LOGIN_HISTORY_CAP} groups of user, API type, API version and application — older logins were not read)`
      : '') + (visibility.all === true ? '' : `; ${visibility.reason}`);
    const retireNote = `SOAP login() on API ${minApi}.0–${maxApi}.0 retires in ${retires}`;
    const inBand = findings.filter((f) => f.inRetirementBand === true).length;
    const noVersion = findings.filter((f) => f.inRetirementBand === null).length;
    const parts = [
      inBand
        ? `${inBand} client(s) used SOAP login() on retiring API versions ${minApi}.0–${maxApi}.0 in the last ${days} days`
        : `No SOAP login() traffic on retiring API versions ${minApi}.0–${maxApi}.0 in the last ${days} days`,
    ];
    if (noVersion) parts.push(`${noVersion} client(s) whose API version was not recorded used SOAP login()`);
    if (candidates.length) {
      const users = (pred) => new Set(candidates.filter(pred).map((f) => f.userId)).size;
      const missing = users((f) => f.useAnyApiAuth === false);
      const unknown = users((f) => f.useAnyApiAuth === null);
      parts.push(`${missing} user(s) without Use Any API Auth, which SOAP login() needs at any API version since ${USE_ANY_API_AUTH_SINCE}` +
        (unknown ? `; Use Any API Auth could not be checked for ${unknown} user(s)${perm.error ? `: ${perm.error}` : ''}` : ''));
    }
    const summary = `${parts.join('; ')}. ${retireNote}` +
      `${findings.length ? ' — move these integrations to OAuth with an External Client App' : ''}${truncNote}`;
    const res = result(id, title, findings.length || truncated || visibility.all !== true ? 'warn' : 'ok', summary, findings);
    res.complete = !truncated && visibility.all === true && candidates.every((f) => f.useAnyApiAuth !== null);
    res.seesAllUsers = visibility.all;
    return res;
  } catch (err) {
    return degraded(id, title, err, 'SOAP login history (LoginHistory)');
  }
}

/**
 * LoginHistory.LoginSubType values that identify the OAuth flows Salesforce
 * retires on 20 February 2027 ("The username-password flow for connected apps
 * stops working on February 20, 2027 … The user-agent and hybrid user-agent
 * flows are retired on February 20, 2027": Trailhead, "What's New with
 * Platform Identity and Access Management for Winter '27").
 *
 * The three tables below (retiring, not retiring, deliberately unsettled) hold
 * every OAuth-related value of the LoginSubType picklist of a Developer
 * Edition org at API 68.0, spelled as that org returns them: a query returns
 * the label, and the value equals the label for every entry
 * (test/fixtures/loginhistory-api68). Each value sits in exactly one table,
 * with the reason beside it. Values are still compared after normalising case,
 * spaces, hyphens and underscores (normaliseSubType).
 */
export const OAUTH_FLOW_LOGIN_SUBTYPES = Object.freeze({
  'username-password': Object.freeze([
    'OAuth Username-Password',
  ]),
  'user-agent': Object.freeze([
    'OAuth User-Agent',
    'OAuth User-Agent for Hybrid Apps',
    'OAuth User-Agent with ID Token',
  ]),
});

/**
 * LoginHistory.LoginSubType values of OAuth flows that are NOT retiring on
 * 20 February 2027: Salesforce documents each as its own flow, and the
 * retirement names none of them.
 *
 * Only an OAuth login whose subtype is on this list counts as "not retiring".
 * Any other subtype on an OAuth login is reported as unrecognised, which makes
 * the answer unknown (warn, `complete: false`), never an all-clear. A value
 * missing here therefore costs a warning, not a wrong answer.
 */
export const OAUTH_NON_RETIRING_LOGIN_SUBTYPES = Object.freeze([
  'OAuth Web Server',
  'OAuth Web Server for Hybrid Apps',
  'OAuth Refresh Token',
  'OAuth Refresh Token for Hybrid Apps',
  'OAuth Client Credentials',
  'OAuth JWT Bearer',
  'OAuth SAML Bearer Assertion',
  'OAuth Token Exchange',
  'OAuth Device',
]);

/**
 * OAuth-related LoginSubType values left unrecognised on purpose: Salesforce's
 * documentation of the retirement does not settle whether they are one of the
 * retiring flows, and its OAuth documentation does not tie them to a named
 * flow. An OAuth login with one of these subtypes counts as unrecognised, so
 * the answer stays unknown rather than guessing either way.
 */
export const OAUTH_UNSETTLED_LOGIN_SUBTYPES = Object.freeze([
  'OAuth Token Exchange for Hybrid Apps',
  'OAuth User JWT Bearer API Login Token',
  'OAuth OTP Login',
  'Enterprise-Managed Authorization Token Exchange',
  'Internal Salesforce Authentication',
]);

const OAUTH_FLOWS_RETIRE = retirementDateText('oauth-username-password-flow');
// GUARD(test: test/lib/audit-runner.test.js::U111: counts logins with grouped queries the org accepts instead of capping rows): one aggregate SOQL query returns 2000 groups at most
const OAUTH_FLOW_CAP = 2000;
const UNRECOGNISED_NAMED = 5;

/**
 * The caveat every oauth-flows summary carries; the retirement radar prints it
 * too. What a live org showed (org check CHK-01) and what it could not show:
 * Salesforce refuses the user-agent flow in that org, and the username-password
 * flow only ever produced a refused attempt.
 */
export const OAUTH_FLOWS_MAPPING_CAVEAT =
  'Login-subtype values checked in a live Developer Edition org at API 68.0: the username-password value from a real ' +
  "refused attempt, the JWT bearer value from real logins, the rest from the org's picklist; no real user-agent login " +
  'and no successful username-password login has been seen.';

/** Lower-case and drop everything but letters and digits: "OAuth User-Agent", "Oauth_User_Agent" → "oauthuseragent". */
function normaliseSubType(value) {
  return String(value ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

const RETIRING_BY_NORMALISED = new Map(
  Object.entries(OAUTH_FLOW_LOGIN_SUBTYPES).flatMap(([flow, values]) => values.map((v) => [normaliseSubType(v), flow])),
);
const NON_RETIRING_NORMALISED = new Set(OAUTH_NON_RETIRING_LOGIN_SUBTYPES.map(normaliseSubType));

// GUARD(test: test/lib/audit-runner.test.js::U111: an OAuth login whose subtype is not recognised is unknown, never an): LoginType has both "Oauth" and "Remote Access" forms
const OAUTH_LOGIN_TYPE = /remote access|^oauth/i;

/** A value as a quoted SOQL string literal. */
function soqlString(value) {
  return `'${String(value).replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
}

/** An org value (a subtype, a status) as it may be shown in a summary: one line, printable, short. */
function printable(value) {
  return String(value).replace(/[^\x20-\x7e]/g, '').trim().slice(0, 60);
}

/**
 * OAuth username-password and user-agent flows — recent logins that use a flow
 * Salesforce retires on 20 February 2027. Counts LoginHistory over the
 * lookback by type, subtype and status, classifies each group by LoginSubType
 * against OAUTH_FLOW_LOGIN_SUBTYPES (retiring) and
 * OAUTH_NON_RETIRING_LOGIN_SUBTYPES (not retiring), then reads the clients of
 * the retiring subtypes; findings are aggregated per flow + user + application.
 *
 * Never an all-clear it cannot back: the check is `ok` only when login history
 * was returned (at least one group), was not capped, every retiring login
 * reached a finding, and every OAuth login (by
 * LoginType, or a subtype that starts with "OAuth") has a subtype on one of
 * the two lists. An OAuth login without a subtype, or with one on neither
 * list, is counted as unknown and makes the check `warn` with
 * `complete: false`. So does a caller who cannot be shown to see other users'
 * logins (loginHistoryVisibility): without Manage Users or Monitor Login
 * History, LoginHistory quietly returns only the caller's own logins. A query
 * failure degrades to warn.
 */
export async function checkOauthFlows(orgAlias, { lookbackDays = AUDIT_DEFAULTS.oauthFlowLookbackDays } = {}) {
  const id = 'oauth-flows';
  const title = 'OAuth username-password and user-agent flows';
  try {
    const days = Number.parseInt(lookbackDays, 10);
    if (!Number.isFinite(days)) {
      throw new Error(`audit.oauthFlowLookbackDays must be a number, got: ${lookbackDays}`);
    }
    const since = ISODate(Date.now() - days * DAY_MS);
    // GUARD(test: test/lib/audit-runner.test.js::U111: counts logins with grouped queries the org accepts instead of capping rows): grouped counts cover every login, not just the newest rows
    const groups = await query(
      orgAlias,
      'SELECT LoginType, LoginSubType, Status, COUNT(Id) logins FROM LoginHistory ' +
        `WHERE LoginTime >= ${since} GROUP BY LoginType, LoginSubType, Status LIMIT ${OAUTH_FLOW_CAP}`,
    );
    let blank = 0;
    let unrecognised = 0;
    const unrecognisedValues = new Set();
    const retiringValues = new Set();
    let retiringLogins = 0;
    for (const g of groups) {
      const n = Number(g.logins) || 0;
      const norm = normaliseSubType(g.LoginSubType);
      if (RETIRING_BY_NORMALISED.has(norm)) {
        retiringValues.add(String(g.LoginSubType));
        retiringLogins += n;
        continue;
      }
      const isOauth = OAUTH_LOGIN_TYPE.test(String(g.LoginType ?? '')) || norm.startsWith('oauth');
      if (!isOauth) continue;
      if (!norm) blank += n;
      else if (!NON_RETIRING_NORMALISED.has(norm)) {
        unrecognised += n;
        unrecognisedValues.add(printable(g.LoginSubType));
      }
    }
    // GUARD(test: test/lib/audit-runner.test.js::U111: a subtype value from the org is escaped before it goes back into the): values from the org go back into SOQL and must be escaped
    const clients = retiringValues.size
      ? await query(
        orgAlias,
        'SELECT LoginSubType, Status, UserId, Application, COUNT(Id) logins, MAX(LoginTime) lastLogin FROM LoginHistory ' +
          `WHERE LoginTime >= ${since} AND LoginSubType IN (${[...retiringValues].map(soqlString).join(', ')}) ` +
          `GROUP BY LoginSubType, Status, UserId, Application ORDER BY MAX(LoginTime) DESC LIMIT ${OAUTH_FLOW_CAP}`,
      )
      : [];
    const agg = new Map();
    for (const r of clients) {
      const flow = RETIRING_BY_NORMALISED.get(normaliseSubType(r.LoginSubType));
      if (!flow) continue;
      const n = Number(r.logins) || 0;
      const status = r.Status == null ? null : printable(r.Status);
      const key = `${flow}|${r.UserId}|${r.Application ?? ''}`;
      const entry = agg.get(key) ?? {
        flow,
        userId: r.UserId,
        application: r.Application ?? null,
        loginSubType: r.LoginSubType,
        logins: 0,
        succeeded: 0,
        failed: 0,
        lastLogin: r.lastLogin,
        lastStatus: status,
      };
      // GUARD(test: test/lib/audit-runner.test.js::U111: a refused attempt): any status but Success is a refused attempt
      entry.logins += n;
      if (/^success$/i.test(String(r.Status ?? ''))) entry.succeeded += n;
      else entry.failed += n;
      if (r.lastLogin > entry.lastLogin) {
        entry.lastLogin = r.lastLogin;
        entry.lastStatus = status;
      }
      agg.set(key, entry);
    }
    const findings = [...agg.values()].map((f) => {
      const signedIn = f.succeeded > 0;
      return {
        ...f,
        signedIn,
        name: `${f.application ?? 'Unknown application'} (user ${f.userId}): OAuth ${f.flow} flow, ` +
          (signedIn ? `${f.succeeded} sign-in(s) and ${f.failed} refused attempt(s)` : `${f.failed} refused attempt(s), no successful sign-in`) +
          `, last ${f.lastLogin}`,
        detail: signedIn
          ? `The OAuth ${f.flow} flow stops working on ${OAUTH_FLOWS_RETIRE}`
          : `The client is still trying the OAuth ${f.flow} flow, which stops working on ${OAUTH_FLOWS_RETIRE}; ` +
            `every attempt in the window was refused${f.lastStatus ? ` (last: ${f.lastStatus})` : ''}`,
      };
    });
    const empty = groups.length === 0;
    const truncated = groups.length >= OAUTH_FLOW_CAP || clients.length >= OAUTH_FLOW_CAP;
    const visibility = await loginHistoryVisibility(orgAlias);
    // GUARD(test: test/lib/audit-runner.test.js::U111: retiring logins in the overview whose clients the detail query misses are): a retiring login with no finding must block the all-clear
    const missed = retiringLogins - findings.reduce((sum, f) => sum + f.logins, 0);
    const complete = !empty && !truncated && blank === 0 && unrecognised === 0 && missed <= 0 && visibility.all === true;
    const parts = [];
    if (findings.length) {
      const count = (flow) => findings.filter((f) => f.flow === flow).length;
      const signedIn = findings.filter((f) => f.signedIn).length;
      parts.push(`${findings.length} client(s) used OAuth flows that stop working on ${OAUTH_FLOWS_RETIRE} ` +
        `in the last ${days} days (username-password: ${count('username-password')}, user-agent: ${count('user-agent')}): ` +
        `${signedIn} signed in, ${findings.length - signedIn} with refused attempts only ` +
        '(a refused attempt still counts as exposure: the client is set up to use the retiring flow) — ' +
        'move them to the web server flow with PKCE or the client credentials flow in an External Client App');
    } else if (empty) {
      parts.push(`No login history was returned for the last ${days} days, so whether the OAuth username-password ` +
        'or user-agent flows are in use is unknown');
    } else if (complete) {
      parts.push(`No logins with the OAuth username-password or user-agent flows in the last ${days} days`);
    } else {
      parts.push(`No logins identified with the OAuth username-password or user-agent flows in the last ${days} days, but the answer is incomplete`);
    }
    if (blank) parts.push(`${blank} OAuth login(s) have no login subtype, so their flow is unknown`);
    if (unrecognised) {
      const named = [...unrecognisedValues].slice(0, UNRECOGNISED_NAMED).map((v) => `"${v}"`).join(', ');
      const more = unrecognisedValues.size > UNRECOGNISED_NAMED ? ` and ${unrecognisedValues.size - UNRECOGNISED_NAMED} more` : '';
      parts.push(`${unrecognised} OAuth login(s) have a login subtype this check does not recognise (${named}${more}), so their flow is unknown`);
    }
    if (missed > 0) parts.push(`${missed} login(s) with a retiring subtype were counted, but their clients could not be read`);
    if (truncated) parts.push(`login history truncated at ${OAUTH_FLOW_CAP} groups — some logins were not read`);
    if (visibility.all !== true) parts.push(visibility.reason);
    const summary = `${parts.join('; ')}. ${OAUTH_FLOWS_MAPPING_CAVEAT}`;
    const res = result(id, title, findings.length || !complete ? 'warn' : 'ok', summary, findings);
    res.complete = complete;
    res.seesAllUsers = visibility.all;
    return res;
  } catch (err) {
    return degraded(id, title, err, 'OAuth flow login history (LoginHistory.LoginSubType)');
  }
}

/**
 * Whether the running user can see other users' LoginHistory rows.
 *
 * A user without Manage Users or Monitor Login History is not refused: a live
 * org answers their LoginHistory query with their own rows only (CHK-01). So a
 * clean result is an all-clear for the org only once this says `all: true`.
 * Read from UserPermissionAccess, the running user's effective permissions.
 * Never throws: `all` is true, false, or null when it could not be read, and
 * `reason` says why it is not true.
 */
export async function loginHistoryVisibility(orgAlias) {
  try {
    const rows = await query(orgAlias, 'SELECT PermissionsManageUsers, PermissionsMonitorLoginHistory FROM UserPermissionAccess');
    const r = Array.isArray(rows) ? rows[0] : null;
    if (!r) {
      return { all: null, reason: "whether other users' logins are visible could not be read: UserPermissionAccess returned nothing" };
    }
    if (r.PermissionsManageUsers === true || r.PermissionsMonitorLoginHistory === true) return { all: true, reason: null };
    return {
      all: false,
      reason: "the result covers only the running user's own logins: they have neither Manage Users nor Monitor Login History, " +
        'and without one of them LoginHistory returns only their own logins',
    };
  } catch (err) {
    return { all: null, reason: `whether other users' logins are visible could not be read: ${oneLine(err?.message)}` };
  }
}

/**
 * Which of `userIds` hold Use Any API Auth (PermissionSet.PermissionsUseAnyApiAuth)
 * through any profile, permission set or permission set group assignment that
 * is in force: active, not revoked and not expired.
 * Never throws: `checked` holds the ids whose answer is known, and `error` the
 * reason the rest are not. Ids that are not Salesforce ids are never queried.
 *
 * PermissionSetAssignment carries IsActive (system-set, not updateable),
 * IsRevoked (updateable) and ExpirationDate (nullable), all filterable (describe
 * of a live API 68.0 org). Salesforce does not document whether a revoked or
 * expired assignment also reads IsActive = false, so the two flags are treated
 * as independent and an assignment counts only when IsActive is true, IsRevoked
 * is false and ExpirationDate is unset or still ahead. The same org answered
 * `IsRevoked = false` for every assignment, so the condition does not drop
 * ordinary grants. If an org refuses the fields, the query fails and the users
 * stay unknown.
 */
async function usersWithUseAnyApiAuth(orgAlias, userIds) {
  const ids = [...new Set(userIds.filter((u) => typeof u === 'string' && SALESFORCE_ID.test(u)))];
  const checked = new Set();
  const granted = new Set();
  let error = null;
  const now = ISODate(Date.now());
  for (let i = 0; i < ids.length; i += ID_CHUNK) {
    const chunk = ids.slice(i, i + ID_CHUNK);
    try {
      const rows = await query(
        orgAlias,
        `SELECT AssigneeId FROM PermissionSetAssignment WHERE PermissionSet.PermissionsUseAnyApiAuth = true ` +
          `AND IsActive = true AND IsRevoked = false AND (ExpirationDate = null OR ExpirationDate > ${now}) ` +
          `AND AssigneeId IN (${chunk.map((u) => `'${u}'`).join(', ')})`,
      );
      for (const r of Array.isArray(rows) ? rows : []) granted.add(r.AssigneeId);
      for (const u of chunk) checked.add(u);
    } catch (err) {
      error = oneLine(err?.message);
      break;
    }
  }
  return { checked, granted, error };
}

/**
 * Potentially unused Apex classes — non-test classes with zero code coverage
 * (never exercised by any test). Heuristic: zero coverage strongly correlates
 * with dead or untested code; flagged for review, not auto-deletion.
 */
export async function checkUnusedApex(orgAlias) {
  const id = 'unused-apex';
  const title = 'Potentially unused Apex';
  try {
    const classes = await query(
      orgAlias,
      `SELECT Id, Name, ApiVersion FROM ApexClass WHERE NamespacePrefix = null ORDER BY Name`,
      { tooling: true },
    );
    const coverage = await query(
      orgAlias,
      `SELECT ApexClassOrTriggerId, NumLinesCovered, NumLinesUncovered FROM ApexCodeCoverageAggregate`,
      { tooling: true },
    );
    // GUARD(test: test/lib/audit-runner.test.js::when coverage data is empty): coverage is empty until tests run; every class would look unused
    if (coverage.length === 0) {
      return result(id, title, 'warn',
        'No Apex code-coverage data in this org (run tests first); unused-class detection skipped', []);
    }
    const covered = new Set(
      coverage
        .filter((c) => (c.NumLinesCovered ?? 0) > 0)
        .map((c) => c.ApexClassOrTriggerId),
    );
    const findings = classes
      .filter((c) => !/(^test|test$)/i.test(c.Name) && !covered.has(c.Id))
      .map((c) => ({ name: c.Name, apiVersion: c.ApiVersion }));
    return result(id, title, findings.length ? 'warn' : 'ok',
      findings.length
        ? `${findings.length} Apex class(es) with no test coverage (review for removal)`
        : 'All Apex classes have some coverage',
      findings);
  } catch (err) {
    return errored(id, title, err);
  }
}

/**
 * Inactive users — active licenses held by users who have not logged in
 * within the lookback window (or never).
 */
export async function checkInactiveUsers(orgAlias, { lookbackDays = AUDIT_DEFAULTS.inactiveUserDays } = {}) {
  const id = 'inactive-users';
  const title = 'Inactive users';
  try {
    const cutoff = ISODate(Date.now() - lookbackDays * DAY_MS);
    const records = await query(
      orgAlias,
      `SELECT Username, Name, LastLoginDate, Profile.Name FROM User ` +
        `WHERE IsActive = true AND UserType = 'Standard' ` +
        `AND (LastLoginDate < ${cutoff} OR LastLoginDate = null) ORDER BY LastLoginDate NULLS FIRST LIMIT 2000`,
    );
    const findings = records.map((r) => ({
      username: r.Username,
      name: r.Name,
      lastLogin: r.LastLoginDate ?? null,
      profile: r.Profile?.Name,
    }));
    return result(id, title, findings.length ? 'warn' : 'ok',
      findings.length
        ? `${findings.length} active user(s) inactive for >${lookbackDays} days`
        : `No users inactive beyond ${lookbackDays} days`,
      findings);
  } catch (err) {
    return errored(id, title, err);
  }
}

/**
 * Deprecated API versions — Apex classes/triggers/Flows on an API version
 * below the effective floor. Salesforce hard-blocks very old versions, so this
 * surfaces remediation work before it becomes a breaking change. The floor is
 * `minApiVersion`, optionally raised to `orgCeiling - warnBehind` when
 * `audit.apiVersionWarnBehind` > 0 and the org's max API version is
 * detectable — so components can also warn for lagging far behind the org,
 * not only for nearing hard deprecation.
 */
export async function checkApiVersions(orgAlias, {
  minApiVersion = AUDIT_DEFAULTS.minApiVersion,
  warnBehind = AUDIT_DEFAULTS.apiVersionWarnBehind,
} = {}) {
  const id = 'api-versions';
  const title = 'Deprecated API versions';
  try {
    // GUARD(test: test/lib/audit-runner.test.js::rejects a non-numeric minApiVersion before it reaches a query): config values go into SOQL; anything but a number is injection
    const minApi = Number.parseInt(minApiVersion, 10);
    if (!Number.isFinite(minApi)) {
      throw new Error(`audit.minApiVersion must be a number, got: ${minApiVersion}`);
    }
    const behind = Number.parseInt(warnBehind, 10) || 0;

    // GUARD(test: test/lib/audit-runner.test.js::a detectOrgRelease failure never affects the result): the org release lookup is best effort and must not fail the check
    let release = null;
    try {
      const { detectOrgRelease } = await import('./org-release.js');
      release = await detectOrgRelease(orgAlias);
    } catch {
      release = null;
    }
    const ceiling = release?.apiVersion ? Number.parseInt(release.apiVersion, 10) : null;
    const effectiveFloor = Math.max(
      minApi,
      behind > 0 && Number.isFinite(ceiling) ? ceiling - behind : 0,
    );

    // GUARD(test: test/lib/audit-runner.test.js::reports below-floor LWC and Aura bundles alongside Apex and Flows): findings must keep Apex classes before triggers
    const types = ['ApexClass', 'ApexTrigger'];
    const rowsByType = await Promise.all(
      types.map((type) => query(
        orgAlias,
        `SELECT Name, ApiVersion FROM ${type} WHERE NamespacePrefix = null AND ApiVersion < ${effectiveFloor} ORDER BY ApiVersion`,
        { tooling: true },
      )),
    );
    const findings = [];
    const reasonFor = (v) => (v < minApi ? 'below-floor' : 'behind-ceiling');
    types.forEach((type, i) => {
      for (const r of rowsByType[i]) {
        findings.push({ type, name: r.Name, apiVersion: r.ApiVersion, reason: reasonFor(r.ApiVersion) });
      }
    });

    // GUARD(test: test/lib/audit-runner.test.js::degrades to an Apex-only result when the Flow query is rejected): some orgs reject these queries; each must degrade on its own
    const optionalTypes = [
      {
        type: 'Flow',
        soql: `SELECT Definition.DeveloperName, ApiVersion FROM Flow WHERE Status = 'Active' AND ApiVersion < ${effectiveFloor} ORDER BY ApiVersion`,
      },
      {
        type: 'LWC',
        soql: `SELECT DeveloperName, ApiVersion FROM LightningComponentBundle WHERE NamespacePrefix = null AND ApiVersion < ${effectiveFloor} ORDER BY ApiVersion`,
      },
      {
        type: 'Aura',
        soql: `SELECT DeveloperName, ApiVersion FROM AuraDefinitionBundle WHERE NamespacePrefix = null AND ApiVersion < ${effectiveFloor} ORDER BY ApiVersion`,
      },
    ];
    const optionalRows = await Promise.all(
      optionalTypes.map(async ({ type, soql }) => {
        try {
          return { type, rows: await query(orgAlias, soql, { tooling: true }) };
        } catch {
          return { type, rows: null };
        }
      }),
    );
    const unavailable = [];
    for (const { type, rows } of optionalRows) {
      if (!rows) {
        unavailable.push(type);
        continue;
      }
      for (const r of rows) {
        findings.push({
          type,
          name: r.Definition?.DeveloperName ?? r.DeveloperName ?? r.Name ?? '(unknown)',
          apiVersion: r.ApiVersion,
          reason: reasonFor(r.ApiVersion),
        });
      }
    }
    const flowNote = unavailable.length
      ? `; ${unavailable.join('/')} not queryable on this org`
      : '';

    const ceilingNote = Number.isFinite(ceiling)
      ? ` (org max: v${ceiling}${release?.release ? `, ${release.release}` : ''})`
      : '';
    return result(id, title, findings.length ? 'warn' : 'ok',
      findings.length
        ? `${findings.length} component(s) below API v${effectiveFloor}${ceilingNote}${flowNote}`
        : `All components on API v${effectiveFloor} or newer${ceilingNote}${flowNote}`,
      findings);
  } catch (err) {
    return errored(id, title, err);
  }
}

/**
 * Inactive flows — flow definitions with no active version (deactivated or
 * draft-only automations that clutter the org and can mask intent).
 */
export async function checkInactiveFlows(orgAlias) {
  const id = 'inactive-flows';
  const title = 'Inactive flows';
  try {
    const rows = await query(
      orgAlias,
      `SELECT DeveloperName, ActiveVersionId FROM FlowDefinition WHERE ActiveVersionId = null ORDER BY DeveloperName`,
      { tooling: true },
    );
    const findings = rows.map((r) => ({ name: r.DeveloperName }));
    return result(id, title, findings.length ? 'warn' : 'ok',
      findings.length
        ? `${findings.length} flow(s) with no active version`
        : 'All flow definitions have an active version',
      findings);
  } catch (err) {
    return errored(id, title, err);
  }
}

/**
 * Unused permission sets — custom permission sets (not profile-owned) with no
 * user assignments, directly or via an assigned permission set group. Mirrors
 * the client-side diff used by checkMfa because Salesforce rejects the semi-join
 * (PermissionSet WHERE Id NOT IN (SELECT PermissionSetId FROM
 * PermissionSetAssignment)).
 */
export async function checkUnusedPermsets(orgAlias) {
  const id = 'unused-permsets';
  const title = 'Unused permission sets';
  try {
    const assignments = await query(orgAlias, 'SELECT PermissionSetId FROM PermissionSetAssignment');
    const assigned = new Set(assignments.map((a) => a.PermissionSetId));
    // GUARD(test: test/lib/audit-runner.test.js::flags permission sets with no direct or group assignment): a set used only inside a group has no direct assignment
    const groupComponents = await query(orgAlias, 'SELECT PermissionSetId FROM PermissionSetGroupComponent');
    for (const g of groupComponents) assigned.add(g.PermissionSetId);
    const permsets = await query(
      orgAlias,
      `SELECT Id, Name, Label FROM PermissionSet WHERE IsOwnedByProfile = false ORDER BY Name`,
    );
    const findings = permsets
      .filter((p) => !assigned.has(p.Id))
      .map((p) => ({ name: p.Label || p.Name }));
    return result(id, title, findings.length ? 'warn' : 'ok',
      findings.length
        ? `${findings.length} permission set(s) with no user assignments`
        : 'All custom permission sets are assigned',
      findings);
  } catch (err) {
    return errored(id, title, err);
  }
}

/**
 * Connected apps review — surfaces connected apps that permit all users (admin
 * approval not required), which widens the integration attack surface, and
 * inventories the org's External Client Apps beside them.
 *
 * The External Client App inventory reads the Tooling object
 * ExternalClientApplication. It is an inventory, not a finding: it never
 * changes the status. When the object cannot be read (an older org, or one
 * without External Client Apps) the summary says so and the connected-app
 * result stands.
 */
export async function checkConnectedApps(orgAlias, { flagPermissive = AUDIT_DEFAULTS.connectedAppFlagPermissive } = {}) {
  const id = 'connected-apps';
  const title = 'Connected apps review';
  try {
    const rows = await query(
      orgAlias,
      `SELECT Name, OptionsAllowAdminApprovedUsersOnly FROM ConnectedApplication ORDER BY Name`,
    );
    const findings = flagPermissive
      ? rows
          .filter((r) => r.OptionsAllowAdminApprovedUsersOnly === false)
          .map((r) => ({
            name: r.Name,
            detail: 'All users permitted (admin approval not required)',
            recommendation: 'Migrate to an External Client App',
          }))
      : [];
    const eca = await inventoryExternalClientApps(orgAlias);
    const note = rows.length ? ` Note: ${ECA_MIGRATION_NOTE}` : '';
    const ecaText = eca.apps
      ? `${rows.length} connected app(s) and ${eca.apps.length} External Client App(s)`
      : `${rows.length} connected app(s) (External Client App inventory unavailable: ${eca.error})`;
    const res = result(id, title, findings.length ? 'warn' : 'ok',
      (findings.length
        ? `${findings.length} connected app(s) permit all users; ${ecaText}`
        : `${ecaText}; none flagged`) + note,
      findings);
    res.inventory = {
      connectedApps: rows.length,
      externalClientApps: eca.apps,
      externalClientAppsError: eca.error,
    };
    return res;
  } catch (err) {
    // GUARD(test: test/lib/audit-runner.test.js::when the query is rejected): ConnectedApplication is not queryable for every user
    return degraded(id, title, err, 'Connected apps review');
  }
}

/**
 * External Client Apps in the org, from the Tooling object
 * ExternalClientApplication (fields as typed in @salesforce/types' Tooling
 * definitions). Never throws: an unreadable object comes back as
 * `{ apps: null, error }` so the caller can say so.
 */
async function inventoryExternalClientApps(orgAlias) {
  try {
    const rows = await query(
      orgAlias,
      'SELECT DeveloperName, MasterLabel, DistributionState, NamespacePrefix FROM ExternalClientApplication ORDER BY DeveloperName',
      { tooling: true },
    );
    const apps = (Array.isArray(rows) ? rows : []).map((r) => ({
      name: r.DeveloperName,
      label: r.MasterLabel ?? null,
      distributionState: r.DistributionState ?? null,
      namespace: r.NamespacePrefix ?? null,
    }));
    return { apps, error: null };
  } catch (err) {
    return { apps: null, error: oneLine(err?.message) };
  }
}

/**
 * Missing field descriptions — custom fields without a Description, which hurts
 * maintainability and auto-generated docs. Capped to keep the Tooling query
 * bounded; very large orgs may under-count (documented).
 */
export async function checkFieldDescriptions(orgAlias, { maxMissing = AUDIT_DEFAULTS.fieldDescriptionMaxMissing } = {}) {
  const id = 'field-descriptions';
  const title = 'Missing field descriptions';
  try {
    const rows = await query(
      orgAlias,
      `SELECT DeveloperName, TableEnumOrId FROM CustomField WHERE NamespacePrefix = null AND Description = null ORDER BY TableEnumOrId LIMIT 2000`,
      { tooling: true },
    );
    const findings = rows.map((r) => ({ name: `${r.TableEnumOrId}.${r.DeveloperName}` }));
    const over = findings.length > maxMissing;
    return result(id, title, over ? 'warn' : 'ok',
      over
        ? `${findings.length} custom field(s) missing a description (threshold ${maxMissing})`
        : `${findings.length} custom field(s) missing a description (within threshold ${maxMissing})`,
      findings);
  } catch (err) {
    return errored(id, title, err);
  }
}

const DEPENDENCY_ROW_CAP = 2000;
const DEPENDENCY_ID_BATCH = 200;
const APEX_DEPENDENCY_SOQL =
  "SELECT RefMetadataComponentId FROM MetadataComponentDependency WHERE RefMetadataComponentType = 'ApexClass'";

async function readReferencedApexIds(orgAlias, classIds) {
  const referenced = new Set();
  const undecided = new Set();
  const readRows = async (soql) => {
    const rows = await query(orgAlias, soql, { tooling: true });
    for (const row of rows) referenced.add(row.RefMetadataComponentId);
    return rows.length;
  };

  if (await readRows(APEX_DEPENDENCY_SOQL) < DEPENDENCY_ROW_CAP) return { referenced, undecided };

  const unseen = (ids) => ids.filter((id) => !referenced.has(id));
  let pending = unseen(classIds);
  while (pending.length > 0) {
    const batch = pending.slice(0, DEPENDENCY_ID_BATCH);
    const later = pending.slice(DEPENDENCY_ID_BATCH);
    const idList = batch.map((id) => `'${id}'`).join(',');
    const rowCount = await readRows(`${APEX_DEPENDENCY_SOQL} AND RefMetadataComponentId IN (${idList})`);
    const left = rowCount < DEPENDENCY_ROW_CAP ? [] : unseen(batch);
    if (left.length === batch.length) for (const id of left) undecided.add(id);
    pending = left.length === batch.length ? later : [...left, ...later];
  }
  return { referenced, undecided };
}

/**
 * Unreferenced Apex — non-test classes that no other metadata component depends
 * on (Tooling MetadataComponentDependency). Complements the coverage-based
 * `unused-apex` heuristic with a dependency-graph view.
 */
export async function checkApexUnreferenced(orgAlias) {
  const id = 'apex-unreferenced';
  const title = 'Unreferenced Apex';
  try {
    const classes = await query(
      orgAlias,
      `SELECT Id, Name FROM ApexClass WHERE NamespacePrefix = null ORDER BY Name`,
      { tooling: true },
    );
    const candidates = classes.filter((c) => !/(^test|test$)/i.test(c.Name));
    const { referenced, undecided } = await readReferencedApexIds(orgAlias, candidates.map((c) => c.Id));
    // GUARD(test: test/lib/audit-runner.test.js::when no dependency data is available): with no dependency data every class would look unreferenced
    if (referenced.size === 0) {
      return result(id, title, 'warn',
        'No dependency data available (MetadataComponentDependency empty or unsupported); unreferenced-Apex detection skipped', []);
    }
    const findings = candidates
      .filter((c) => !referenced.has(c.Id) && !undecided.has(c.Id))
      .map((c) => ({ name: c.Name }));
    const undecidedNote = undecided.size
      ? `; ${undecided.size} class(es) could not be decided because Salesforce cut off the dependency data`
      : '';
    const summary = findings.length
      ? `${findings.length} Apex class(es) not referenced by any component (review for removal)`
      : undecided.size ? 'No unreferenced Apex class found' : 'All Apex classes are referenced';
    return result(id, title, findings.length || undecided.size ? 'warn' : 'ok',
      `${summary}${undecidedNote}. Reports are not covered by this data.`,
      findings);
  } catch (err) {
    // GUARD(test: test/lib/audit-runner.test.js::when the Beta dependency API is rejected): the Beta dependency object is not available in every org
    return degraded(id, title, err, 'Dependency analysis');
  }
}

/**
 * Object access lint — custom objects that have permission entries but grant
 * Read to nobody. Objects-only heuristic via ObjectPermissions aggregation;
 * full field-level lint is deferred to a later phase. Objects with NO permission
 * rows at all are not surfaced here (a separate, known gap).
 */
export async function checkLintAccess(orgAlias) {
  const id = 'lint-access';
  const title = 'Object access';
  try {
    // GUARD(test: test/lib/audit-runner.test.js::does not treat a name that only resembles the __c suffix as a custom object): SOQL LIKE treats _ as a wildcard and over-matches
    const rows = await query(orgAlias, `SELECT SobjectType, PermissionsRead FROM ObjectPermissions`);
    const custom = rows.filter((r) => typeof r.SobjectType === 'string' && r.SobjectType.endsWith('__c'));
    if (custom.length === 0) {
      return result(id, title, 'ok', 'No custom-object permission entries to evaluate', []);
    }
    const readByType = new Map();
    for (const r of custom) {
      readByType.set(r.SobjectType, (readByType.get(r.SobjectType) || false) || r.PermissionsRead === true);
    }
    const findings = [...readByType.entries()]
      .filter(([, hasRead]) => !hasRead)
      .map(([type]) => ({ name: type, detail: 'No profile or permission set grants Read' }));
    return result(id, title, findings.length ? 'warn' : 'ok',
      findings.length
        ? `${findings.length} custom object(s) with no Read access granted`
        : 'All custom objects with permission entries grant Read',
      findings);
  } catch (err) {
    return errored(id, title, err);
  }
}

/**
 * Inactive validation rules. ValidationRule is Tooling-queryable with an Active
 * flag, so this is a fast SOQL check (no metadata retrieve needed).
 */
export async function checkInactiveValidations(orgAlias) {
  const id = 'inactive-validations';
  const title = 'Inactive validation rules';
  try {
    const rows = await query(
      orgAlias,
      `SELECT ValidationName, EntityDefinition.QualifiedApiName FROM ValidationRule WHERE Active = false ORDER BY ValidationName`,
      { tooling: true },
    );
    const findings = rows.map((r) => ({
      name: `${r.EntityDefinition?.QualifiedApiName ?? '?'}.${r.ValidationName}`,
    }));
    return result(id, title, findings.length ? 'warn' : 'ok',
      findings.length
        ? `${findings.length} inactive validation rule(s)`
        : 'All validation rules are active',
      findings);
  } catch (err) {
    return degraded(id, title, err, 'Validation rule status');
  }
}

/**
 * Inactive workflow rules. Workflow rules are a legacy (deprecated) automation;
 * WorkflowRule's Active field is not queryable in every org, so this attempts a
 * Tooling query and degrades gracefully: an org without the workflow feature
 * rejects WorkflowRule outright (treated as "none"), other failures degrade to warn.
 */
export async function checkInactiveWorkflows(orgAlias) {
  const id = 'inactive-workflows';
  const title = 'Inactive workflow rules';
  try {
    const rows = await query(
      orgAlias,
      `SELECT Name, TableEnumOrId, Active FROM WorkflowRule WHERE Active = false ORDER BY Name`,
      { tooling: true },
    );
    const findings = rows.map((r) => ({ name: `${r.TableEnumOrId}.${r.Name}` }));
    return result(id, title, findings.length ? 'warn' : 'ok',
      findings.length ? `${findings.length} inactive workflow rule(s)` : 'No inactive workflow rules',
      findings);
  } catch (err) {
    // GUARD(test: test/lib/audit-runner.test.js::when the org has no workflow feature): an org without workflow rules rejects the query; that is ok
    if (/cannot use|invalid_type/i.test(String(err?.message || ''))) {
      return result(id, title, 'ok', 'No workflow rules in this org', []);
    }
    return degraded(id, title, err, 'Workflow rule status');
  }
}

/**
 * Field access lint — custom fields that grant Read to no profile or permission
 * set (via FieldPermissions). Complements the object-level `lint-access` check.
 * Client-side aggregation (the checkMfa diff pattern). Note: `sf data query`
 * auto-paginates, but FieldPermissions is large in big orgs — this scans every
 * FLS grant row.
 */
export async function checkLintAccessFields(orgAlias) {
  const id = 'lint-access-fields';
  const title = 'Field access';
  try {
    const rows = await query(orgAlias, `SELECT Field, PermissionsRead FROM FieldPermissions`);
    const custom = rows.filter((r) => typeof r.Field === 'string' && r.Field.endsWith('__c'));
    if (custom.length === 0) {
      return result(id, title, 'ok', 'No custom-field permission entries to evaluate', []);
    }
    const readByField = new Map();
    for (const r of custom) {
      readByField.set(r.Field, (readByField.get(r.Field) || false) || r.PermissionsRead === true);
    }
    const findings = [...readByField.entries()]
      .filter(([, hasRead]) => !hasRead)
      .map(([field]) => ({ name: field, detail: 'No profile or permission set grants Read' }));
    return result(id, title, findings.length ? 'warn' : 'ok',
      findings.length
        ? `${findings.length} custom field(s) with no Read access granted`
        : 'All custom fields with permission entries grant Read',
      findings);
  } catch (err) {
    return degraded(id, title, err, 'Field access lint');
  }
}

export const CHECKS = {
  audittrail: checkAuditTrail,
  licenses: checkLicenses,
  mfa: checkMfa,
  'mfa-readiness': checkMfaReadiness,
  'soap-logins': checkSoapLogins,
  'oauth-flows': checkOauthFlows,
  'unused-apex': checkUnusedApex,
  'inactive-users': checkInactiveUsers,
  'api-versions': checkApiVersions,
  'inactive-flows': checkInactiveFlows,
  'unused-permsets': checkUnusedPermsets,
  'connected-apps': checkConnectedApps,
  'field-descriptions': checkFieldDescriptions,
  'apex-unreferenced': checkApexUnreferenced,
  'lint-access': checkLintAccess,
  'inactive-validations': checkInactiveValidations,
  'inactive-workflows': checkInactiveWorkflows,
  'lint-access-fields': checkLintAccessFields,
};

export const CHECK_IDS = Object.keys(CHECKS);

/**
 * Run one or all audit checks and assemble a snapshot.
 *
 * @param {string} orgAlias
 * @param {object} [options]
 * @param {string[]} [options.checks] - subset of CHECK_IDS; defaults to all.
 * @param {object} [options.params] - per-check option overrides keyed by id.
 * @returns {Promise<{timestamp, org, checks, summary}>}
 */
export async function runAudit(orgAlias, { checks = CHECK_IDS, params = {} } = {}) {
  const selected = checks.filter((id) => CHECKS[id]);
  const results = await Promise.all(selected.map((id) => CHECKS[id](orgAlias, params[id] ?? {})));
  return { timestamp: new Date().toISOString(), org: orgAlias, checks: results, summary: summarize(results) };
}

