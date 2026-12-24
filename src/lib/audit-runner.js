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
  // Row cap for the SetupAuditTrail sweep. Deliberately a cap rather than an
  // unbounded fetch: `sf data query` auto-paginates, but the whole result
  // crosses a subprocess stdout buffer on its way back, so an unbounded sweep
  // of a busy org trades a silent truncation for an ENOBUFS. The check reports
  // when it hits this, which is the part that was missing.
  auditTrailMaxRows: 5000,
  // The most recent N hours are the observation window; the rest of the
  // lookback is the baseline each user is measured against.
  auditTrailVelocityWindowHours: 24,
  // Observed daily rate must exceed this multiple of the user's own baseline.
  auditTrailVelocityFactor: 3,
  // …and clear this absolute floor, so a user going from 1 change to 3 is not
  // an incident. Without it every quiet admin trips the multiple on any busy day.
  auditTrailVelocityMinEvents: 10,
  licenseWarnThreshold: ORG_HEALTH_THRESHOLDS.usageAmber, // 0.75 (was 0.9 before flow-core unification)
  inactiveUserDays: ORG_HEALTH_THRESHOLDS.inactiveUserDays, // 90
  minApiVersion: ORG_HEALTH_THRESHOLDS.minApiVersionFloor, // 45
  // Org max minus nine and older, as Salesforce's AvoidOldSalesforceApiVersions
  // rule (see api-version-floor.js). 0 disables the relative check.
  apiVersionWarnBehind: DEFAULT_API_VERSION_WARN_BEHIND,
  fieldDescriptionMaxMissing: 0,
  connectedAppFlagPermissive: true,
  soapLoginLookbackDays: 30,
  oauthFlowLookbackDays: 30,
  archiveRetentionDays: 400,
};

// SOAP login() retirement window: SOAP login() on API versions 31.0 through
// 64.0 retires in Summer '27, and since 1 December 2026 every user who signs in
// with SOAP login() needs the Use Any API Auth permission. The dates and their
// sources live in the retirement registry (src/lib/data/retirement-registry.json).
const SOAP_LOGIN_RETIREMENT = { minApi: 31, maxApi: 64, retires: retirementDateText('soap-login-retirement') };
const USE_ANY_API_AUTH_SINCE = retirementDateText('soap-login-use-any-api-auth');
const LOGIN_HISTORY_CAP = 2000;
// User ids are interpolated into SOQL, so only real Salesforce ids get through.
const SALESFORCE_ID = /^[a-zA-Z0-9]{15}(?:[a-zA-Z0-9]{3})?$/;
const ID_CHUNK = 100;

// Where Salesforce stands on connected apps today, surfaced whenever an org
// has any:
// - Creating new connected apps is disabled by default in every org, and
//   re-enabling it needs Salesforce Customer Support; existing connected apps
//   keep working (Winter '27 identity changes, Trailhead).
// - Since early September 2025, uninstalled connected apps are blocked for
//   most users; Approve Uninstalled Connected Apps and Use Any API Client
//   bypass that (Salesforce Admins blog, 25 August 2025).
// - External Client Apps are the replacement.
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
  // Authentication and session posture.
  { pattern: 'changedpasswordpolicy', severity: 'critical', category: 'Password policy' },
  { pattern: 'changedsessionsettings', severity: 'critical', category: 'Session settings' },
  { pattern: 'manageipranges', severity: 'critical', category: 'Login IP ranges' },
  { pattern: 'changedpassword', severity: 'elevated', category: 'Password change' },
  { pattern: 'resetpassword', severity: 'elevated', category: 'Password reset' },
  // Identity and impersonation.
  { pattern: 'suorgadminlogin', severity: 'critical', category: 'Login as another user' },
  { pattern: 'changedprofile', severity: 'critical', category: 'Profile assignment' },
  { pattern: 'changedadmin', severity: 'critical', category: 'Admin change' },
  { pattern: 'permsetassign', severity: 'critical', category: 'Permission set assignment' },
  { pattern: 'permsetlicenseassign', severity: 'critical', category: 'Permission set licence' },
  { pattern: 'frozeuser', severity: 'elevated', category: 'User frozen' },
  { pattern: 'deactivateuser', severity: 'elevated', category: 'User deactivated' },
  // Integration surface — each of these is a door into the org.
  { pattern: 'connectedapp', severity: 'critical', category: 'Connected app' },
  { pattern: 'remoteaccess', severity: 'critical', category: 'Remote access' },
  { pattern: 'namedcredential', severity: 'critical', category: 'Named credential' },
  { pattern: 'certificate', severity: 'critical', category: 'Certificate or key' },
  // Destructive, but routine enough that it is not a pipeline stopper.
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
  // Loudest first: the report truncates, so the biggest spike must survive it.
  return anomalies.sort((a, b) => b.ratio - a.ratio);
}

// SOQL datetime literal helper (shared) — strips the milliseconds Salesforce rejects.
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

    // Hitting the cap means the window is INCOMPLETE, and the rows we lost are
    // the oldest — which is exactly the baseline half of the velocity split.
    // Say so. A truncated scan reported as a clean result is the failure mode
    // this check exists to prevent (same reasoning as checkMfa's cap note).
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

    // Velocity runs over EVERY row, not just the classified ones: a burst of
    // ordinary changes from one account at 3am is the signal, and filtering to
    // the suspect list first would discard exactly the volume that makes it one.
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

    // `fail` is what makes this check gate CI and clear the notifier's default
    // `warn` threshold — both of which already exist and neither of which this
    // check could ever reach while its worst status was `warn`.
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
    // Users that have registered at least one verification method.
    // NOTE: this returns a single page (~2000 rows). A server-side semi-join
    // (`User WHERE Id NOT IN (SELECT UserId FROM TwoFactorMethodsInfo)`) would be
    // ideal but Salesforce rejects it (INVALID_TYPE — not semi-join-able), so we
    // diff client-side; very large orgs may under-count enrolled users.
    // Both queries return a single SOQL page (~2000 rows). The two truncations
    // compound in opposite directions: a capped TwoFactorMethodsInfo over-reports
    // non-compliance (enrolled users past the cap look unenrolled), while a capped
    // User list under-reports it (non-enrolled users past the cap are invisible).
    // We can't reliably page both, so flag when either hits the cap.
    const PAGE = 2000;
    const mfaRows = await query(orgAlias, 'SELECT UserId FROM TwoFactorMethodsInfo');
    const enrolled = new Set(mfaRows.map((r) => r.UserId));
    // Active, human (non-integration) users.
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
    // TwoFactorMethodsInfo is permission-gated and unsupported in some orgs
    // (e.g. Dev Hub / Developer Edition returns INVALID_TYPE). A rejected query
    // means "this org can't run the check", not "the org is broken" — degrade to
    // warn so `audit all` doesn't fail CI over a missing API, matching
    // checkMfaReadiness which queries the same object.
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
    // Same single-page caveat as checkMfa: both queries return one SOQL page
    // (~2000 rows) and Salesforce rejects the semi-join, so diff client-side and
    // flag when either result hits the cap.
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
    // lookbackDays is interpolated into SOQL and may come from user config —
    // coerce to a safe integer (the checkApiVersions pattern).
    const days = Number.parseInt(lookbackDays, 10);
    if (!Number.isFinite(days)) {
      throw new Error(`audit.soapLoginLookbackDays must be a number, got: ${lookbackDays}`);
    }
    const since = ISODate(Date.now() - days * DAY_MS);
    // LoginHistory's ApiType and ApiVersion can be grouped but not filtered (a
    // live org refuses `ApiType LIKE 'SOAP%'` in WHERE and in HAVING), so only
    // LoginTime is filtered: logins are counted per user, API type, API version
    // and application, newest first, and SOAP is picked out client-side. The cap
    // is on groups, not rows.
    const rows = await query(
      orgAlias,
      'SELECT UserId, ApiType, ApiVersion, Application, COUNT(Id) logins, MAX(LoginTime) lastLogin FROM LoginHistory ' +
        `WHERE LoginTime >= ${since} GROUP BY UserId, ApiType, ApiVersion, Application ` +
        `ORDER BY MAX(LoginTime) DESC LIMIT ${LOGIN_HISTORY_CAP}`,
    );
    // Version banding is client-side too: ApiVersion is returned as a string.
    // Two rules, two sets: the Use Any API Auth rule covers SOAP login() at any
    // API version, so every SOAP login is a permission candidate; the Summer '27
    // retirement covers only 31.0–64.0, kept per login as `inRetirementBand`
    // (null when the version is missing or not a number, so it may be in band).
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
    // A login is a finding when it retires (or may) or its user lacks the
    // permission (or may); a 65.0+ login by a user who holds it is neither.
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
    'OAuth Username-Password', // the username-password flow for connected apps, named in the retirement
  ]),
  'user-agent': Object.freeze([
    'OAuth User-Agent', // the user-agent flow, named in the retirement
    'OAuth User-Agent for Hybrid Apps', // the hybrid user-agent flow, named in the retirement
    'OAuth User-Agent with ID Token', // the user-agent flow asking for an ID token as well: still the user-agent flow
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
  'OAuth Web Server', // the web server flow: Salesforce's named replacement for people
  'OAuth Web Server for Hybrid Apps', // the hybrid web server flow: the retirement names only the hybrid user-agent flow
  'OAuth Refresh Token', // the refresh token flow: not named in the retirement
  'OAuth Refresh Token for Hybrid Apps', // the hybrid refresh token flow: not named in the retirement
  'OAuth Client Credentials', // the client credentials flow: Salesforce's named replacement for server-to-server
  'OAuth JWT Bearer', // the JWT bearer flow (seen on real logins): not named in the retirement
  'OAuth SAML Bearer Assertion', // the SAML bearer assertion flow: not named in the retirement
  'OAuth Token Exchange', // the token exchange flow: not named in the retirement
  'OAuth Device', // the device flow: restricted from 30 November 2026 (its own radar entry), not retired on 20 February 2027
]);

/**
 * OAuth-related LoginSubType values left unrecognised on purpose: Salesforce's
 * documentation of the retirement does not settle whether they are one of the
 * retiring flows, and its OAuth documentation does not tie them to a named
 * flow. An OAuth login with one of these subtypes counts as unrecognised, so
 * the answer stays unknown rather than guessing either way.
 */
export const OAUTH_UNSETTLED_LOGIN_SUBTYPES = Object.freeze([
  'OAuth Token Exchange for Hybrid Apps', // a hybrid-app flow the retirement does not mention; whether it rests on the retiring hybrid user-agent flow is not documented
  'OAuth User JWT Bearer API Login Token', // not a flow Salesforce's OAuth or retirement documentation names
  'OAuth OTP Login', // not a flow Salesforce's OAuth or retirement documentation names
  'Enterprise-Managed Authorization Token Exchange', // on a Remote Access login; not named in the retirement
  'Internal Salesforce Authentication', // on a Remote Access login; Salesforce's own sign-in, which the retirement does not cover or exclude
]);

// Both flows share the date; it lives in the retirement registry.
const OAUTH_FLOWS_RETIRE = retirementDateText('oauth-username-password-flow');
// The most groups one aggregate SOQL query returns.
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

// LoginType values the LoginHistory reference lists for OAuth logins
// ("Oauth, Remote Access Client" and "Oauth2, Remote Access 2.0").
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
    // Two grouped counts, so the answer covers every login in the window
    // instead of the newest N rows. LoginType, LoginSubType and Status can all
    // be grouped, and LoginSubType can be filtered (the org's describe of
    // LoginHistory). First the whole window by type, subtype and status, which
    // classifies every login; then, only for the retiring subtypes it found,
    // the clients: per subtype, status, user and application.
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
    // The subtype values go back into SOQL exactly as the org returned them,
    // quoted and escaped.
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
      // Only Status "Success" is a sign-in; anything else (for example
      // "Username-Password Flow Disabled") is a refused attempt.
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
    // Every retiring login the overview counted must reach a finding.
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
    // Aggregate coverage per class id. Note: this returns at most one page
    // (~2000 rows); very large orgs may under-report coverage here.
    const coverage = await query(
      orgAlias,
      `SELECT ApexClassOrTriggerId, NumLinesCovered, NumLinesUncovered FROM ApexCodeCoverageAggregate`,
      { tooling: true },
    );
    // ApexCodeCoverageAggregate is empty until tests have been run in the org.
    // Without that data every class would look "uncovered", so don't flag a
    // storm of false positives — report that coverage data is unavailable.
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
    // minApiVersion/warnBehind are interpolated into SOQL and may originate
    // from user-editable config — coerce to safe numbers to prevent SOQL
    // injection.
    const minApi = Number.parseInt(minApiVersion, 10);
    if (!Number.isFinite(minApi)) {
      throw new Error(`audit.minApiVersion must be a number, got: ${minApiVersion}`);
    }
    const behind = Number.parseInt(warnBehind, 10) || 0;

    // Best-effort org ceiling (max API version) — adds context to the summary
    // and drives the warnBehind threshold. Never fails the check.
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

    // ApexClass and ApexTrigger are independent Tooling queries — run them in
    // parallel. Iterate the types in order afterwards so findings stay stable
    // (all ApexClass rows before ApexTrigger rows).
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

    // Flow / LWC / Aura coverage — below-floor components of each type. These
    // degrade silently and INDEPENDENTLY, like the beta-gated checks: some
    // orgs/API versions reject these Tooling queries, and that must not error
    // the whole check (Apex above is the required core). Queried in parallel
    // but consumed in declaration order so findings and the note stay stable.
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
    // A permission set used only inside an assigned permission set group has no
    // direct PermissionSetAssignment row, so fold in group membership to avoid
    // false positives.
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
    // Additive context only — the ok/warn banding above is unchanged. Whenever
    // the org has connected apps at all, state where Salesforce stands on them.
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
    // ConnectedApplication is not queryable for every user/permission set.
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
      `SELECT Name FROM ApexClass WHERE NamespacePrefix = null ORDER BY Name`,
      { tooling: true },
    );
    const deps = await query(
      orgAlias,
      `SELECT RefMetadataComponentName FROM MetadataComponentDependency WHERE RefMetadataComponentType = 'ApexClass'`,
      { tooling: true },
    );
    // MetadataComponentDependency is empty/unsupported in some orgs; without it
    // every class would look unreferenced, so skip rather than false-positive.
    if (deps.length === 0) {
      return result(id, title, 'warn',
        'No dependency data available (MetadataComponentDependency empty or unsupported); unreferenced-Apex detection skipped', []);
    }
    const referenced = new Set(deps.map((d) => d.RefMetadataComponentName));
    const findings = classes
      .filter((c) => !/(^test|test$)/i.test(c.Name) && !referenced.has(c.Name))
      .map((c) => ({ name: c.Name }));
    return result(id, title, findings.length ? 'warn' : 'ok',
      findings.length
        ? `${findings.length} Apex class(es) not referenced by any component (review for removal)`
        : 'All Apex classes are referenced',
      findings);
  } catch (err) {
    // MetadataComponentDependency is a Beta Tooling object with limited WHERE
    // support and isn't available/queryable in every org.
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
    // Filter custom objects client-side: SOQL LIKE treats '_' as a wildcard, so
    // a `LIKE '%__c'` filter would over-match — fetch grants and match the
    // literal '__c' suffix in JS instead.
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
    // "Cannot use: WorkflowRule in this organization" (INVALID_TYPE) means the
    // org simply has no workflow rules — that's fine, report ok.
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
    // FieldPermissions.Field is "SObject.FieldApiName"; custom fields end in __c.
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
  // Each check makes independent SOQL/Tooling calls and catches its own errors
  // (returning an 'error'-status result), so run them concurrently rather than
  // serialising ~18 round-trips.
  const results = await Promise.all(selected.map((id) => CHECKS[id](orgAlias, params[id] ?? {})));
  return { timestamp: new Date().toISOString(), org: orgAlias, checks: results, summary: summarize(results) };
}

