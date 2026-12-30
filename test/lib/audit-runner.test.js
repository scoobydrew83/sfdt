import fs from 'node:fs';
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../../src/lib/org-query.js', () => ({
  query: vi.fn(),
  safeParse: (text) => {
    if (!text) return null;
    try {
      return JSON.parse(text);
    } catch {
      return null;
    }
  },
  toSoqlDate: (d) => new Date(d).toISOString().replace(/\.\d{3}Z$/, 'Z'),
}));

vi.mock('../../src/lib/org-release.js', () => ({
  detectOrgRelease: vi.fn().mockResolvedValue(null),
}));

import { query } from '../../src/lib/org-query.js';
import { detectOrgRelease } from '../../src/lib/org-release.js';
import {
  runAudit,
  CHECK_IDS,
  AUDIT_DEFAULTS,
  checkAuditTrail,
  classifyAuditAction,
  detectVelocityAnomalies,
  checkLicenses,
  checkMfa,
  checkMfaReadiness,
  checkSoapLogins,
  checkOauthFlows,
  OAUTH_FLOW_LOGIN_SUBTYPES,
  OAUTH_NON_RETIRING_LOGIN_SUBTYPES,
  checkUnusedApex,
  checkInactiveUsers,
  checkApiVersions,
  checkInactiveFlows,
  checkUnusedPermsets,
  checkConnectedApps,
  checkFieldDescriptions,
  checkApexUnreferenced,
  checkLintAccess,
  checkInactiveValidations,
  checkInactiveWorkflows,
  checkLintAccessFields,
} from '../../src/lib/audit-runner.js';
import * as auditRunner from '../../src/lib/audit-runner.js';

const loginHistoryFixture = (name) =>
  JSON.parse(fs.readFileSync(new URL(`../fixtures/loginhistory-api68/${name}.json`, import.meta.url), 'utf8'));

const SEES_ALL_LOGINS = [{ PermissionsManageUsers: true, PermissionsMonitorLoginHistory: false }];
const SEES_OWN_LOGINS = [{ PermissionsManageUsers: false, PermissionsMonitorLoginHistory: false }];

beforeEach(() => vi.resetAllMocks());

describe('AUDIT_DEFAULTS', () => {
  it('sources usage/age thresholds from the shared flow-core rulebook', () => {
    // licenseWarnThreshold is 0.75 (not the old 0.9) after the flow-core unification.
    expect(AUDIT_DEFAULTS).toMatchObject({
      auditTrailLookbackDays: 30,
      licenseWarnThreshold: 0.75,
      inactiveUserDays: 90,
      minApiVersion: 45,
      soapLoginLookbackDays: 30,
    });
  });
});

describe('checkAuditTrail', () => {
  it('flags suspect actions and ignores benign ones', async () => {
    query.mockResolvedValueOnce([
      { Action: 'deactivateuser', Section: 'Manage Users', CreatedDate: '2026-06-01T00:00:00Z', CreatedBy: { Name: 'Admin' }, Display: 'x' },
      { Action: 'changedLayout', Section: 'Page Layouts', CreatedDate: '2026-06-01T00:00:00Z', CreatedBy: { Name: 'Admin' } },
    ]);
    const r = await checkAuditTrail('dev');
    expect(r.status).toBe('warn');
    expect(r.findings).toHaveLength(1);
    expect(r.findings[0].action).toBe('deactivateuser');
  });

  it('returns ok when there are no suspect changes', async () => {
    query.mockResolvedValueOnce([
      { Action: 'changedLayout', Section: 'Page Layouts', CreatedDate: '2026-06-01T00:00:00Z', CreatedBy: { Name: 'Admin' } },
    ]);
    const r = await checkAuditTrail('dev');
    expect(r.status).toBe('ok');
  });

  it('returns error status when the query throws', async () => {
    query.mockRejectedValueOnce(new Error('boom'));
    const r = await checkAuditTrail('dev');
    expect(r.status).toBe('error');
    expect(r.summary).toContain('boom');
  });
});

describe('checkLicenses', () => {
  it('flags licenses at or above the warn threshold', async () => {
    query.mockResolvedValueOnce([
      { Name: 'Salesforce', TotalLicenses: 100, UsedLicenses: 95, Status: 'Active' },
      { Name: 'Chatter', TotalLicenses: 100, UsedLicenses: 10, Status: 'Active' },
    ]);
    const r = await checkLicenses('dev', { warnThreshold: 0.9 });
    expect(r.status).toBe('warn');
    expect(r.findings.map((f) => f.name)).toEqual(['Salesforce']);
  });
});

describe('checkMfa', () => {
  it('flags active users without a registered MFA method', async () => {
    query
      .mockResolvedValueOnce([{ UserId: 'u1' }])
      .mockResolvedValueOnce([
        { Id: 'u1', Username: 'a@x.com', Name: 'A' },
        { Id: 'u2', Username: 'b@x.com', Name: 'B' },
      ]);
    const r = await checkMfa('dev');
    expect(r.status).toBe('warn');
    expect(r.findings).toEqual([{ username: 'b@x.com', name: 'B', license: undefined }]);
  });

  it('degrades to warn (not error) when TwoFactorMethodsInfo is not queryable', async () => {
    query.mockRejectedValueOnce(new Error("sObject type 'TwoFactorMethodsInfo' is not supported"));
    const r = await checkMfa('dev');
    expect(r.status).toBe('warn');
    expect(r.summary).toMatch(/unavailable/);
    expect(r.findings).toEqual([]);
  });
});

describe('MFA checks at the row cap', () => {
  const CAP = 2000;
  const methods = (n) => Array.from({ length: n }, (_, i) => ({ UserId: `u${i}`, HasSecurityKey: true }));
  const users = (n) => Array.from({ length: n }, (_, i) => ({ Id: `u${i}`, Username: `u${i}@x.com`, Name: `U${i}` }));

  it('checkMfa warns when the MFA method rows were cut off', async () => {
    query.mockResolvedValueOnce(methods(CAP)).mockResolvedValueOnce(users(1));
    const r = await checkMfa('dev');
    expect(r.status).toBe('warn');
    expect(r.summary).toMatch(/truncated at 2000 rows/);
  });

  it('checkMfa warns when the user rows were cut off', async () => {
    query.mockResolvedValueOnce(methods(CAP - 1)).mockResolvedValueOnce(users(CAP - 1).concat({ Id: 'u0' }));
    const r = await checkMfa('dev');
    expect(r.findings).toEqual([]);
    expect(r.status).toBe('warn');
    expect(r.summary).toMatch(/truncated at 2000 rows/);
  });

  it('checkMfaReadiness warns when its rows were cut off', async () => {
    query.mockResolvedValueOnce(methods(CAP)).mockResolvedValueOnce(users(1));
    const r = await checkMfaReadiness('dev');
    expect(r.findings).toEqual([]);
    expect(r.status).toBe('warn');
    expect(r.summary).toMatch(/truncated at 2000 rows/);
  });
});

describe('checkMfaReadiness', () => {
  it('is ok when every active user has a phishing-resistant method', async () => {
    query
      .mockResolvedValueOnce([
        { UserId: 'u1', HasTotp: false, HasU2F: true, HasBuiltInAuthenticator: false, HasSalesforceAuthenticator: false },
        { UserId: 'u2', HasTotp: false, HasU2F: false, HasSecurityKey: true, HasBuiltInAuthenticator: false, HasSalesforceAuthenticator: false },
      ])
      .mockResolvedValueOnce([
        { Id: 'u1', Username: 'a@x.com', Name: 'A' },
        { Id: 'u2', Username: 'b@x.com', Name: 'B' },
      ]);
    const r = await checkMfaReadiness('dev');
    expect(r.status).toBe('ok');
    expect(r.findings).toHaveLength(0);
    expect(r.summary).toMatch(/July 2026/);
  });

  it('flags unregistered users and TOTP-only users with distinct details', async () => {
    query
      .mockResolvedValueOnce([
        { UserId: 'u1', HasTotp: true, HasU2F: false, HasBuiltInAuthenticator: false, HasSalesforceAuthenticator: false },
        { UserId: 'u3', HasTotp: false, HasU2F: true, HasBuiltInAuthenticator: false, HasSalesforceAuthenticator: false },
      ])
      .mockResolvedValueOnce([
        { Id: 'u1', Username: 'totp@x.com', Name: 'Totp Only' },
        { Id: 'u2', Username: 'none@x.com', Name: 'No Mfa' },
        { Id: 'u3', Username: 'key@x.com', Name: 'Key User' },
      ]);
    const r = await checkMfaReadiness('dev');
    expect(r.status).toBe('warn');
    expect(r.findings).toHaveLength(2);
    expect(r.findings.find((f) => f.username === 'none@x.com').detail).toMatch(/No MFA method/);
    expect(r.findings.find((f) => f.username === 'totp@x.com').detail).toMatch(/non-phishing-resistant/);
    expect(r.summary).toMatch(/phishing-resistant MFA enforcement \(July 2026\)/);
  });

  it('aggregates multiple method rows per user', async () => {
    query
      .mockResolvedValueOnce([
        { UserId: 'u1', HasTotp: true, HasU2F: false, HasBuiltInAuthenticator: false, HasSalesforceAuthenticator: false },
        { UserId: 'u1', HasTotp: false, HasU2F: true, HasBuiltInAuthenticator: false, HasSalesforceAuthenticator: false },
      ])
      .mockResolvedValueOnce([{ Id: 'u1', Username: 'a@x.com', Name: 'A' }]);
    const r = await checkMfaReadiness('dev');
    expect(r.status).toBe('ok');
  });

  it('degrades to warn (not error) when TwoFactorMethodsInfo is not queryable', async () => {
    query.mockRejectedValueOnce(new Error("sObject type 'TwoFactorMethodsInfo' is not supported"));
    const r = await checkMfaReadiness('dev');
    expect(r.status).toBe('warn');
    expect(r.summary).toMatch(/unavailable/);
    expect(r.findings).toEqual([]);
  });
});

describe('checkSoapLogins', () => {
  it('flags SOAP login() traffic in the retiring 31.0-64.0 band, aggregated per client', async () => {
    query.mockResolvedValueOnce([
      { UserId: 'u1', ApiType: 'SOAP Partner', ApiVersion: '54.0', Application: 'DataLoader', logins: 1, lastLogin: '2026-06-20T00:00:00Z' },
      { UserId: 'u1', ApiType: 'SOAP Enterprise', ApiVersion: '54.0', Application: 'DataLoader', logins: 1, lastLogin: '2026-06-21T00:00:00Z' },
      { UserId: 'u2', ApiType: 'SOAP Enterprise', ApiVersion: '31.0', Application: 'LegacyBot', logins: 1, lastLogin: '2026-06-19T00:00:00Z' },
    ]);
    const r = await checkSoapLogins('dev', { lookbackDays: 30 });
    expect(r.status).toBe('warn');
    expect(r.findings).toHaveLength(2);
    const dl = r.findings.find((f) => f.application === 'DataLoader');
    expect(dl).toMatchObject({ userId: 'u1', apiVersion: 54, logins: 2, lastLogin: '2026-06-21T00:00:00Z' });
    expect(r.summary).toMatch(/SOAP login\(\)/);
    expect(r.summary).toMatch(/31\.0–64\.0/);
  });

  it('U109: the login query is one the org accepts: no filter on ApiType, grouped, SOAP picked client-side', async () => {
    query.mockResolvedValueOnce([
      ...loginHistoryFixture('soap-logins-grouped').records,
      { UserId: '005000000000002AAA', ApiType: 'SOAP Partner', ApiVersion: '58.0', Application: 'LegacyBot', logins: 7, lastLogin: '2026-12-11T00:00:00Z' },
      { UserId: '005000000000002AAA', ApiType: 'REST', ApiVersion: '58.0', Application: 'LegacyBot', logins: 3, lastLogin: '2026-12-12T00:00:00Z' },
    ]).mockResolvedValueOnce([]).mockResolvedValueOnce(SEES_ALL_LOGINS);
    const r = await checkSoapLogins('dev');
    const soql = query.mock.calls[0][1];
    expect(soql).not.toMatch(/ApiType\s+LIKE/i);
    expect(soql.split(/\bGROUP BY\b/)[0]).not.toMatch(/WHERE[^]*\b(ApiType|ApiVersion|Application)\b/);
    expect(soql).toMatch(/GROUP BY UserId, ApiType, ApiVersion, Application/);
    expect(soql).toMatch(/COUNT\(Id\) logins, MAX\(LoginTime\) lastLogin/);
    expect(r.findings).toEqual([
      expect.objectContaining({ userId: '005000000000002AAA', apiType: 'SOAP Partner', apiVersion: 58, logins: 7, useAnyApiAuth: false }),
    ]);
  });

  it('U109: a SOAP login outside the retirement band whose user holds Use Any API Auth is not a finding', async () => {
    query.mockResolvedValueOnce([
      { UserId: '005000000000001AAA', ApiType: 'SOAP Partner', ApiVersion: '65.0', Application: 'Modern', logins: 1, lastLogin: '2026-12-20T00:00:00Z' },
      { UserId: '005000000000002AAA', ApiType: 'SOAP Partner', ApiVersion: '30.0', Application: 'Ancient', logins: 1, lastLogin: '2026-12-20T00:00:00Z' },
    ])
      .mockResolvedValueOnce([{ AssigneeId: '005000000000001AAA' }, { AssigneeId: '005000000000002AAA' }])
      .mockResolvedValueOnce(SEES_ALL_LOGINS);
    const r = await checkSoapLogins('dev');
    const permCall = query.mock.calls[1][1];
    expect(permCall).toMatch(/FROM PermissionSetAssignment/);
    expect(permCall).toMatch(/'005000000000001AAA'/);
    expect(permCall).toMatch(/'005000000000002AAA'/);
    expect(r.status).toBe('ok');
    expect(r.complete).toBe(true);
    expect(r.findings).toHaveLength(0);
    expect(r.summary).toMatch(/No SOAP login\(\)/);
  });

  it('U109: a SOAP login on API 65.0 or later by a user without Use Any API Auth is a finding outside the retirement band', async () => {
    query
      .mockResolvedValueOnce([
        { UserId: '005000000000003AAA', ApiType: 'SOAP Partner', ApiVersion: '65.0', Application: 'NewBot', logins: 4, lastLogin: '2026-12-20T00:00:00Z' },
      ])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce(SEES_ALL_LOGINS);
    const r = await checkSoapLogins('dev');
    expect(query.mock.calls[1][1]).toMatch(/'005000000000003AAA'/);
    expect(r.findings).toEqual([
      expect.objectContaining({ userId: '005000000000003AAA', apiVersion: 65, inRetirementBand: false, useAnyApiAuth: false }),
    ]);
    expect(r.findings[0].detail).toMatch(/lacks the Use Any API Auth permission/);
    expect(r.findings[0].detail).not.toMatch(/retires/);
    expect(r.status).toBe('warn');
    expect(r.complete).toBe(true);
    expect(r.summary).toMatch(/No SOAP login\(\) traffic on retiring API versions 31\.0–64\.0/);
    expect(r.summary).toMatch(/1 user\(s\) without Use Any API Auth/);
    expect(r.summary).toMatch(/any API version/);
  });

  it('U109: a SOAP login with a missing or non-numeric API version still reaches the permission check', async () => {
    query
      .mockResolvedValueOnce([
        { UserId: '005000000000004AAA', ApiType: 'SOAP Enterprise', ApiVersion: null, Application: 'NoVersion', logins: 1, lastLogin: '2026-12-20T00:00:00Z' },
        { UserId: '005000000000005AAA', ApiType: 'SOAP Enterprise', ApiVersion: 'n/a', Application: 'OddVersion', logins: 2, lastLogin: '2026-12-19T00:00:00Z' },
      ])
      .mockResolvedValueOnce([{ AssigneeId: '005000000000005AAA' }])
      .mockResolvedValueOnce(SEES_ALL_LOGINS);
    const r = await checkSoapLogins('dev');
    const permCall = query.mock.calls[1][1];
    expect(permCall).toMatch(/'005000000000004AAA'/);
    expect(permCall).toMatch(/'005000000000005AAA'/);
    const none = r.findings.find((f) => f.userId === '005000000000004AAA');
    const odd = r.findings.find((f) => f.userId === '005000000000005AAA');
    expect(none).toMatchObject({ apiVersion: null, inRetirementBand: null, useAnyApiAuth: false });
    expect(odd).toMatchObject({ apiVersion: null, inRetirementBand: null, useAnyApiAuth: true });
    expect(r.status).toBe('warn');
    expect(r.summary).toMatch(/1 user\(s\) without Use Any API Auth/);
    expect(r.summary).toMatch(/2 client\(s\) whose API version was not recorded/);
  });

  it('U109: a revoked, inactive or expired assignment is not a grant', async () => {
    query
      .mockResolvedValueOnce([
        { UserId: '005000000000001AAA', ApiType: 'SOAP Partner', ApiVersion: '54.0', Application: 'DataLoader', logins: 1, lastLogin: '2026-12-10T00:00:00Z' },
      ])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce(SEES_ALL_LOGINS);
    await checkSoapLogins('dev');
    const permCall = query.mock.calls[1][1];
    expect(permCall).toMatch(/FROM PermissionSetAssignment/);
    expect(permCall).toMatch(/\bIsActive = true\b/);
    expect(permCall).toMatch(/\bIsRevoked = false\b/);
    expect(permCall).toMatch(/\(ExpirationDate = null OR ExpirationDate > \d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z\)/);
  });

  it('is ok when there is no SOAP traffic at all', async () => {
    query.mockResolvedValueOnce([]).mockResolvedValueOnce(SEES_ALL_LOGINS);
    const r = await checkSoapLogins('dev');
    expect(r.status).toBe('ok');
  });

  it('degrades to warn (not error) when LoginHistory is not accessible', async () => {
    query.mockRejectedValueOnce(new Error('INSUFFICIENT_ACCESS: LoginHistory'));
    const r = await checkSoapLogins('dev');
    expect(r.status).toBe('warn');
    expect(r.summary).toMatch(/unavailable/);
  });

  it('U109: flags SOAP login() users who lack the Use Any API Auth permission', async () => {
    query
      .mockResolvedValueOnce([
        { UserId: '005000000000001AAA', ApiType: 'SOAP Partner', ApiVersion: '54.0', Application: 'DataLoader', logins: 1, lastLogin: '2026-12-10T00:00:00Z' },
        { UserId: '005000000000002AAA', ApiType: 'SOAP Enterprise', ApiVersion: '60.0', Application: 'LegacyBot', logins: 1, lastLogin: '2026-12-11T00:00:00Z' },
      ])
      .mockResolvedValueOnce([{ AssigneeId: '005000000000001AAA' }])
      .mockResolvedValueOnce(SEES_ALL_LOGINS);
    const r = await checkSoapLogins('dev', { lookbackDays: 30 });

    const permCall = query.mock.calls[1][1];
    expect(permCall).toMatch(/FROM PermissionSetAssignment/);
    expect(permCall).toMatch(/PermissionSet\.PermissionsUseAnyApiAuth = true/);
    expect(permCall).toMatch(/'005000000000001AAA'/);
    expect(permCall).toMatch(/'005000000000002AAA'/);

    expect(r.status).toBe('warn');
    const ok = r.findings.find((f) => f.userId === '005000000000001AAA');
    const missing = r.findings.find((f) => f.userId === '005000000000002AAA');
    expect(ok.useAnyApiAuth).toBe(true);
    expect(missing.useAnyApiAuth).toBe(false);
    expect(missing.detail).toMatch(/lacks the Use Any API Auth permission/);
    expect(r.summary).toMatch(/1 user\(s\) without Use Any API Auth/);
    expect(r.summary).toMatch(/1 December 2026/);
    expect(r.summary).toMatch(/retires in Summer '27/);
    expect(r.complete).toBe(true);
  });

  it('U109: states the Summer \'27 retirement when there is no retiring traffic', async () => {
    query.mockResolvedValueOnce([]).mockResolvedValueOnce(SEES_ALL_LOGINS);
    const r = await checkSoapLogins('dev');
    expect(r.status).toBe('ok');
    expect(r.summary).toMatch(/retires in Summer '27/);
    expect(query.mock.calls.some(([, soql]) => /PermissionSetAssignment/.test(soql))).toBe(false);
  });

  it('U109: a caller who sees only their own logins never gets ok or complete', async () => {
    query.mockResolvedValueOnce([]).mockResolvedValueOnce(SEES_OWN_LOGINS);
    const r = await checkSoapLogins('dev');
    expect(query.mock.calls[1][1]).toMatch(/FROM UserPermissionAccess/);
    expect(r.status).toBe('warn');
    expect(r.complete).toBe(false);
    expect(r.summary).toMatch(/only the running user's own logins/);
  });

  it('U109: an unreadable permission leaves the user unknown, never cleared', async () => {
    query
      .mockResolvedValueOnce([
        { UserId: '005000000000002AAA', ApiType: 'SOAP Enterprise', ApiVersion: '60.0', Application: 'LegacyBot', logins: 1, lastLogin: '2026-12-11T00:00:00Z' },
      ])
      .mockRejectedValueOnce(new Error("No such column 'PermissionsUseAnyApiAuth' on entity 'PermissionSet'"));
    const r = await checkSoapLogins('dev');
    expect(r.status).toBe('warn');
    expect(r.findings[0].useAnyApiAuth).toBeNull();
    expect(r.summary).toMatch(/Use Any API Auth could not be checked/);
    expect(r.complete).toBe(false);
  });

  it('U109: user ids that are not Salesforce ids never reach the permission query', async () => {
    query
      .mockResolvedValueOnce([
        { UserId: "x' OR Name != '", ApiType: 'SOAP Enterprise', ApiVersion: '60.0', Application: 'Odd', logins: 1, lastLogin: '2026-12-11T00:00:00Z' },
      ]);
    const r = await checkSoapLogins('dev');
    expect(query.mock.calls.some(([, soql]) => /PermissionSetAssignment/.test(soql))).toBe(false);
    expect(r.findings[0].useAnyApiAuth).toBeNull();
  });

  it('degrades to warn on a non-numeric configured lookback', async () => {
    const r = await checkSoapLogins('dev', { lookbackDays: 'soon' });
    expect(r.status).toBe('warn');
    expect(r.summary).toMatch(/must be a number/);
    expect(query).not.toHaveBeenCalled();
  });
});

describe('checkOauthFlows', () => {
  const U1 = '005000000000001AAA';
  const U2 = '005000000000002AAA';
  const row = (over) => ({
    UserId: U1, LoginTime: '2026-12-10T00:00:00Z', LoginType: 'Remote Access 2.0',
    LoginSubType: null, Application: 'Ops Script', Status: 'Success', ...over,
  });
  const groupBy = (rows, keys, withLast) => {
    const groups = new Map();
    for (const r of rows) {
      const k = JSON.stringify(keys.map((f) => r[f] ?? null));
      const g = groups.get(k) ?? { ...Object.fromEntries(keys.map((f) => [f, r[f] ?? null])), logins: 0, ...(withLast ? { lastLogin: r.LoginTime } : {}) };
      g.logins += 1;
      if (withLast && r.LoginTime > g.lastLogin) g.lastLogin = r.LoginTime;
      groups.set(k, g);
    }
    return [...groups.values()];
  };
  const orgWith = (rows, perms = SEES_ALL_LOGINS) => query.mockImplementation(async (_alias, soql) => {
    if (/FROM UserPermissionAccess/.test(soql)) {
      if (perms instanceof Error) throw perms;
      return perms;
    }
    if (/GROUP BY LoginType, LoginSubType, Status LIMIT/.test(soql)) return groupBy(rows, ['LoginType', 'LoginSubType', 'Status'], false);
    const inList = /LoginSubType IN \(([^)]*)\)/.exec(soql);
    if (inList && /GROUP BY LoginSubType, Status, UserId, Application/.test(soql)) {
      const wanted = [...inList[1].matchAll(/'((?:[^'\\]|\\.)*)'/g)].map((m) => m[1].replace(/\\(.)/g, '$1').toLowerCase());
      const picked = rows.filter((r) => wanted.includes(String(r.LoginSubType ?? '').toLowerCase()));
      return groupBy(picked, ['LoginSubType', 'Status', 'UserId', 'Application'], true);
    }
    throw new Error(`unexpected query: ${soql}`);
  });
  const soqlMatching = (re) => query.mock.calls.map(([, soql]) => soql).find((soql) => re.test(soql));

  it('U111: is registered as an audit check', () => {
    expect(CHECK_IDS).toContain('oauth-flows');
    expect(AUDIT_DEFAULTS.oauthFlowLookbackDays).toBe(30);
  });

  it('U111: keeps the matched LoginSubType values in one named constant, by flow', () => {
    // The values a query returns, as the org's LoginSubType picklist spells them.
    expect(OAUTH_FLOW_LOGIN_SUBTYPES['username-password']).toEqual(['OAuth Username-Password']);
    expect(OAUTH_FLOW_LOGIN_SUBTYPES['user-agent']).toEqual(
      expect.arrayContaining(['OAuth User-Agent', 'OAuth User-Agent with ID Token', 'OAuth User-Agent for Hybrid Apps']),
    );
  });

  it('U111: every OAuth login subtype the org lists is in exactly one table, spelled as the org spells it', () => {
    const subTypes = loginHistoryFixture('picklists').find((f) => f.name === 'LoginSubType').picklist;
    // The org returns the label, and value equals label for every entry.
    for (const p of subTypes) expect(p.value).toBe(p.label);
    // Everything but the browser and SOAP subtypes can appear on an OAuth login.
    const oauthRelated = subTypes.map((p) => p.value).filter((v) => !/^(UI |SOAP API)/.test(v));
    const tables = {
      retiring: Object.values(OAUTH_FLOW_LOGIN_SUBTYPES).flat(),
      nonRetiring: [...OAUTH_NON_RETIRING_LOGIN_SUBTYPES],
      unsettled: [...(auditRunner.OAUTH_UNSETTLED_LOGIN_SUBTYPES ?? [])],
    };
    for (const v of oauthRelated) {
      const homes = Object.entries(tables).filter(([, values]) => values.includes(v)).map(([k]) => k);
      expect({ value: v, homes }).toEqual({ value: v, homes: [expect.any(String)] });
    }
    // And no table holds a value the org does not list.
    for (const v of Object.values(tables).flat()) expect(oauthRelated).toContain(v);
    expect(OAUTH_NON_RETIRING_LOGIN_SUBTYPES).toContain('OAuth JWT Bearer');
    expect(OAUTH_NON_RETIRING_LOGIN_SUBTYPES).not.toContain('OAuth JWT Bearer Token');
  });

  it('U111: the caveat says what a live org confirmed and what it did not', async () => {
    orgWith(loginHistoryFixture('rows').records);
    const r = await checkOauthFlows('dev');
    expect(r.summary).not.toMatch(/not yet confirmed/);
    expect(r.summary).toMatch(/Developer Edition org at API 68\.0/);
    expect(r.summary).toMatch(/username-password value from a real refused attempt/);
    expect(r.summary).toMatch(/JWT bearer value from real logins/);
    expect(r.summary).toMatch(/no real user-agent login and no successful username-password login/);
  });

  it('U111: real API 68.0 rows: the JWT bearer logins are recognised and only the username-password attempt is flagged', async () => {
    orgWith(loginHistoryFixture('rows').records);
    const r = await checkOauthFlows('dev');
    expect(r.summary).not.toMatch(/does not recognise/);
    expect(r.findings).toHaveLength(1);
    expect(r.findings[0]).toMatchObject({ flow: 'username-password', loginSubType: 'OAuth Username-Password', application: 'Probe App A' });
  });

  it('U111: counts logins with grouped queries the org accepts instead of capping rows', async () => {
    // The overview and detail answers a Developer Edition org at API 68.0 gave.
    query
      .mockResolvedValueOnce(loginHistoryFixture('oauth-flows-overview').records)
      .mockResolvedValueOnce(loginHistoryFixture('oauth-flows-detail').records)
      .mockResolvedValueOnce(SEES_ALL_LOGINS);
    const r = await checkOauthFlows('dev');
    const [overview, detail] = query.mock.calls.map(([, soql]) => soql);
    expect(overview).toMatch(/^SELECT LoginType, LoginSubType, Status, COUNT\(Id\) logins FROM LoginHistory WHERE LoginTime >= \S+ GROUP BY LoginType, LoginSubType, Status LIMIT 2000$/);
    expect(overview).not.toMatch(/5000/);
    expect(detail).toMatch(/AND LoginSubType IN \('OAuth Username-Password'\) GROUP BY LoginSubType, Status, UserId, Application ORDER BY MAX\(LoginTime\) DESC LIMIT 2000$/);
    expect(r.findings).toEqual([expect.objectContaining({
      flow: 'username-password', application: 'Probe App A', logins: 1, succeeded: 0, failed: 1,
      lastLogin: '2026-12-21T03:07:29.000+0000', lastStatus: 'Username-Password Flow Disabled',
    })]);
    expect(r.complete).toBe(true);
    expect(r.summary).not.toMatch(/does not recognise/);
  });

  it('U111: retiring logins in the overview whose clients the detail query misses are never an all-clear', async () => {
    query
      .mockResolvedValueOnce(loginHistoryFixture('oauth-flows-overview').records)
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce(SEES_ALL_LOGINS);
    const r = await checkOauthFlows('dev');
    expect(r.status).toBe('warn');
    expect(r.complete).toBe(false);
    expect(r.summary).toMatch(/1 login\(s\) with a retiring subtype were counted, but their clients could not be read/);
  });

  it('U111: a subtype value from the org is escaped before it goes back into the detail query', async () => {
    // Normalises to the username-password value, so it is sent back in the IN list.
    orgWith([row({ LoginSubType: "OAuth Username-Password' \\" })]);
    const r = await checkOauthFlows('dev');
    expect(soqlMatching(/LoginSubType IN/)).toContain("IN ('OAuth Username-Password\\' \\\\')");
    expect(r.findings).toHaveLength(1);
  });

  it('U111: flags username-password and user-agent logins, aggregated per flow, user and app', async () => {
    orgWith([
      row({ LoginSubType: 'OAuth Username-Password', LoginTime: '2026-12-10T00:00:00Z' }),
      row({ LoginSubType: 'OAuth Username-Password', LoginTime: '2026-12-12T00:00:00Z', Status: 'Failed: Invalid Password' }),
      row({ UserId: U2, LoginSubType: 'OAuth User-Agent for Hybrid Apps', Application: 'Field App' }),
      row({ UserId: U2, LoginSubType: 'OAuth Web Server', Application: 'sf CLI' }), // not retiring
      row({ LoginType: 'Application', LoginSubType: 'UI Username-Password', Application: 'Browser' }), // UI login
    ], SEES_ALL_LOGINS);
    const r = await checkOauthFlows('dev', { lookbackDays: 30 });
    expect(query.mock.calls[0][1]).toMatch(/LoginSubType/);
    expect(query.mock.calls[0][1]).toMatch(/FROM LoginHistory/);
    expect(r.id).toBe('oauth-flows');
    expect(r.status).toBe('warn');
    expect(r.findings).toHaveLength(2);
    const up = r.findings.find((f) => f.flow === 'username-password');
    expect(up).toMatchObject({ userId: U1, application: 'Ops Script', logins: 2, failed: 1, lastLogin: '2026-12-12T00:00:00Z' });
    const ua = r.findings.find((f) => f.flow === 'user-agent');
    expect(ua).toMatchObject({ userId: U2, application: 'Field App', logins: 1 });
    expect(r.summary).toMatch(/20 February 2027/);
    expect(r.summary).toMatch(/no real user-agent login/);
    expect(r.complete).toBe(true);
  });

  it('U111: a refused attempt is a failed attempt, not a sign-in, and still counts as exposure', async () => {
    // The only username-password row a live org wrote was refused ("Username-Password Flow Disabled").
    orgWith(loginHistoryFixture('rows').records, SEES_ALL_LOGINS);
    const r = await checkOauthFlows('dev');
    expect(r.status).toBe('warn');
    expect(r.findings).toHaveLength(1);
    expect(r.findings[0]).toMatchObject({ flow: 'username-password', logins: 1, succeeded: 0, failed: 1, signedIn: false,
      lastStatus: 'Username-Password Flow Disabled' });
    expect(r.findings[0].name).toMatch(/1 refused attempt\(s\), no successful sign-in/);
    expect(r.findings[0].detail).toMatch(/still trying/);
    expect(r.summary).not.toMatch(/signed in with/);
    expect(r.summary).toMatch(/0 signed in, 1 with refused attempts only/);
    expect(r.summary).toMatch(/a refused attempt still counts as exposure/);
  });

  it('U111: a client with at least one successful login is reported as signed in', async () => {
    orgWith([
      row({ LoginSubType: 'OAuth Username-Password', Status: 'Success' }),
      row({ LoginSubType: 'OAuth Username-Password', Status: 'Failed: Invalid Password' }),
    ], SEES_ALL_LOGINS);
    const r = await checkOauthFlows('dev');
    expect(r.findings[0]).toMatchObject({ logins: 2, succeeded: 1, failed: 1, signedIn: true });
    expect(r.findings[0].name).toMatch(/1 sign-in\(s\) and 1 refused attempt\(s\)/);
    expect(r.summary).toMatch(/1 signed in, 0 with refused attempts only/);
  });

  it('U111: keeps the known non-retiring OAuth subtypes in a second named constant', () => {
    expect(OAUTH_NON_RETIRING_LOGIN_SUBTYPES).toEqual(
      expect.arrayContaining(['OAuth Web Server', 'OAuth Refresh Token', 'OAuth JWT Bearer', 'OAuth Client Credentials']),
    );
    const retiring = Object.values(OAUTH_FLOW_LOGIN_SUBTYPES).flat();
    for (const v of OAUTH_NON_RETIRING_LOGIN_SUBTYPES) expect(retiring).not.toContain(v);
  });

  it('U111: matches the retiring values whatever their case, spaces, hyphens and underscores', async () => {
    orgWith([
      row({ LoginSubType: 'OAuth Username Password' }),
      row({ LoginSubType: 'OAUTH_USERNAME_PASSWORD' }),
      row({ UserId: U2, LoginSubType: 'Oauth_User_Agent', Application: 'Field App' }),
      row({ UserId: U2, LoginSubType: 'oauth user-agent for hybrid apps', Application: 'Field App' }),
    ], SEES_ALL_LOGINS);
    const r = await checkOauthFlows('dev');
    expect(r.status).toBe('warn');
    expect(r.findings.find((f) => f.flow === 'username-password')).toMatchObject({ userId: U1, logins: 2 });
    expect(r.findings.find((f) => f.flow === 'user-agent')).toMatchObject({ userId: U2, logins: 2 });
    expect(r.complete).toBe(true);
  });

  it('U111: an OAuth login whose subtype is not recognised is unknown, never an all-clear', async () => {
    orgWith([
      row({ LoginSubType: 'OAuth Web Server' }),
      row({ LoginSubType: 'SomethingNewOAuth' }),
      row({ LoginSubType: 'SomethingNewOAuth' }),
      row({ LoginSubType: 'OauthFutureFlow\u001b[31m' }),
    ]);
    const r = await checkOauthFlows('dev');
    expect(r.status).toBe('warn');
    expect(r.findings).toHaveLength(0);
    expect(r.complete).toBe(false);
    expect(r.summary).toMatch(/3 OAuth login\(s\) have a login subtype this check does not recognise/);
    expect(r.summary).toMatch(/SomethingNewOAuth/);
    expect(r.summary).toMatch(/OauthFutureFlow/);
    expect(r.summary).not.toMatch(/\u001b/);
    expect(r.summary).not.toMatch(/No logins with the OAuth/);
    expect(r.summary).toMatch(/no real user-agent login/);
  });

  it('U111: no login history at all is reported as unknown, never an all-clear', async () => {
    orgWith([]);
    const r = await checkOauthFlows('dev');
    expect(r.status).toBe('warn');
    expect(r.complete).toBe(false);
    expect(r.summary).toMatch(/No login history was returned/);
    expect(r.summary).not.toMatch(/No logins with the OAuth/);
    expect(r.summary).toMatch(/no real user-agent login/);
  });

  it('U111: is ok only when every OAuth login has a subtype on the known non-retiring list', async () => {
    orgWith([
      row({ LoginSubType: 'OAuth Web Server' }),
      row({ LoginSubType: 'OAuth Refresh Token' }),
      row({ LoginType: 'Application', LoginSubType: 'UI Username-Password' }),
    ], SEES_ALL_LOGINS);
    const r = await checkOauthFlows('dev');
    expect(r.status).toBe('ok');
    expect(r.findings).toHaveLength(0);
    expect(r.summary).toMatch(/No logins with the OAuth username-password or user-agent flows/);
    expect(r.summary).toMatch(/no real user-agent login/);
  });

  it('U111: a caller who sees only their own logins never gets ok or complete', async () => {
    // A live org answers such a caller with HTTP 200 and only their own rows.
    orgWith([
      row({ LoginSubType: 'OAuth Web Server' }),
      row({ LoginSubType: 'OAuth Refresh Token' }),
    ], SEES_OWN_LOGINS);
    const r = await checkOauthFlows('dev');
    expect(soqlMatching(/UserPermissionAccess/)).toMatch(/SELECT PermissionsManageUsers, PermissionsMonitorLoginHistory FROM UserPermissionAccess/);
    expect(r.status).toBe('warn');
    expect(r.complete).toBe(false);
    expect(r.seesAllUsers).toBe(false);
    expect(r.summary).not.toMatch(/No logins with the OAuth/);
    expect(r.summary).toMatch(/only the running user's own logins/);
    expect(r.summary).toMatch(/neither Manage Users nor Monitor Login History/);
  });

  it('U111: Monitor Login History alone establishes that other users\' logins are visible', async () => {
    orgWith([row({ LoginSubType: 'OAuth Web Server' })], [{ PermissionsManageUsers: false, PermissionsMonitorLoginHistory: true }]);
    const r = await checkOauthFlows('dev');
    expect(r.status).toBe('ok');
    expect(r.complete).toBe(true);
    expect(r.seesAllUsers).toBe(true);
  });

  it('U111: when the caller\'s permissions cannot be read the answer is unknown, with the reason', async () => {
    orgWith([row({ LoginSubType: 'OAuth Web Server' })], new Error("sObject type 'UserPermissionAccess' is not supported"));
    const r = await checkOauthFlows('dev');
    expect(r.status).toBe('warn');
    expect(r.complete).toBe(false);
    expect(r.seesAllUsers).toBeNull();
    expect(r.summary).toMatch(/whether other users' logins are visible could not be read/);
    expect(r.summary).toMatch(/UserPermissionAccess/);
  });

  it('U111: an empty history no longer claims the read needs a permission', async () => {
    orgWith([], SEES_ALL_LOGINS);
    const r = await checkOauthFlows('dev');
    expect(r.complete).toBe(false);
    expect(r.summary).not.toMatch(/needs the Manage Users/);
  });

  it('U111: OAuth logins without a subtype make the answer unknown, never an all-clear', async () => {
    orgWith([
      row({ LoginType: 'Remote Access 2.0', LoginSubType: null }),
      row({ LoginType: 'Remote Access 2.0', LoginSubType: '' }),
    ]);
    const r = await checkOauthFlows('dev');
    expect(r.status).toBe('warn');
    expect(r.findings).toHaveLength(0);
    expect(r.summary).toMatch(/2 OAuth login\(s\) have no login subtype/);
    expect(r.complete).toBe(false);
  });

  it('U111: a capped login history is never an all-clear', async () => {
    // 2000 distinct type, subtype and status groups: the overview hit its cap.
    orgWith(Array.from({ length: 2000 }, (_, i) => row({ LoginSubType: 'OAuth Web Server', Status: `Failed: reason ${i}` })));
    const r = await checkOauthFlows('dev');
    expect(r.status).toBe('warn');
    expect(r.summary).toMatch(/truncated at 2000/);
    expect(r.complete).toBe(false);
  });

  it('U111: degrades to warn when LoginHistory or LoginSubType cannot be read', async () => {
    query.mockRejectedValueOnce(new Error("No such column 'LoginSubType' on entity 'LoginHistory'"));
    const r = await checkOauthFlows('dev');
    expect(r.status).toBe('warn');
    expect(r.summary).toMatch(/unavailable/);
    expect(r.complete).toBeUndefined();
  });

  it('U111: rejects a non-numeric configured lookback without querying', async () => {
    const r = await checkOauthFlows('dev', { lookbackDays: 'soon' });
    expect(r.status).toBe('warn');
    expect(r.summary).toMatch(/oauthFlowLookbackDays must be a number/);
    expect(query).not.toHaveBeenCalled();
  });
});

describe('checkUnusedApex', () => {
  it('flags non-test classes with no coverage', async () => {
    query
      .mockResolvedValueOnce([
        { Id: 'c1', Name: 'Service', ApiVersion: 58 },
        { Id: 'c2', Name: 'ServiceTest', ApiVersion: 58 },
        { Id: 'c3', Name: 'Helper', ApiVersion: 58 },
      ])
      .mockResolvedValueOnce([{ ApexClassOrTriggerId: 'c1', NumLinesCovered: 10, NumLinesUncovered: 0 }]);
    const r = await checkUnusedApex('dev');
    // c1 covered, c2 is a test, c3 uncovered → only c3 flagged
    expect(r.findings.map((f) => f.name)).toEqual(['Helper']);
  });

  it('skips detection (warn, no findings) when coverage data is empty', async () => {
    query
      .mockResolvedValueOnce([{ Id: 'c1', Name: 'Service', ApiVersion: 58 }])
      .mockResolvedValueOnce([]); // no ApexCodeCoverageAggregate rows
    const r = await checkUnusedApex('dev');
    expect(r.status).toBe('warn');
    expect(r.findings).toEqual([]);
    expect(r.summary).toMatch(/coverage data/i);
  });
});

describe('checkInactiveUsers', () => {
  it('maps inactive users to findings', async () => {
    query.mockResolvedValueOnce([
      { Username: 'old@x.com', Name: 'Old', LastLoginDate: null, Profile: { Name: 'Std' } },
    ]);
    const r = await checkInactiveUsers('dev', { lookbackDays: 90 });
    expect(r.status).toBe('warn');
    expect(r.findings[0]).toMatchObject({ username: 'old@x.com', lastLogin: null });
  });
});

describe('checkApiVersions', () => {
  it('aggregates deprecated classes, triggers, and flows with below-floor reasons', async () => {
    detectOrgRelease.mockResolvedValueOnce(null);
    query
      .mockResolvedValueOnce([{ Name: 'OldClass', ApiVersion: 30 }]) // ApexClass
      .mockResolvedValueOnce([{ Name: 'OldTrigger', ApiVersion: 28 }]) // ApexTrigger
      .mockResolvedValueOnce([{ Definition: { DeveloperName: 'Old_Flow' }, ApiVersion: 33 }]); // Flow
    const r = await checkApiVersions('dev', { minApiVersion: 45 });
    expect(r.status).toBe('warn');
    expect(r.findings).toHaveLength(3);
    expect(r.findings.map((f) => f.type)).toEqual(['ApexClass', 'ApexTrigger', 'Flow']);
    expect(r.findings.every((f) => f.reason === 'below-floor')).toBe(true);
    expect(r.summary).toContain('below API v45');
  });

  it('adds the org ceiling to the summary when detectable', async () => {
    detectOrgRelease.mockResolvedValueOnce({ release: "Summer '26", apiVersion: 67, preview: false });
    query.mockResolvedValue([]);
    const r = await checkApiVersions('dev', { minApiVersion: 45 });
    expect(r.status).toBe('ok');
    expect(r.summary).toContain("org max: v67, Summer '26");
  });

  it('raises the floor to ceiling - warnBehind and tags behind-ceiling findings', async () => {
    detectOrgRelease.mockResolvedValueOnce({ release: "Summer '26", apiVersion: 67, preview: false });
    query
      .mockResolvedValueOnce([{ Name: 'Lagging', ApiVersion: 58 }]) // ApexClass: >= minApi, < 67-5=62
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([]);
    const r = await checkApiVersions('dev', { minApiVersion: 45, warnBehind: 5 });
    expect(r.status).toBe('warn');
    expect(r.findings[0]).toMatchObject({ name: 'Lagging', reason: 'behind-ceiling' });
    expect(r.summary).toContain('below API v62');
    // the effective floor reached the queries too
    expect(query.mock.calls[0][1]).toContain('ApiVersion < 62');
  });

  it('U102: the default floor is the org max minus nine and older, not a fixed 45', async () => {
    detectOrgRelease.mockResolvedValueOnce({ release: "Winter '27", apiVersion: 68, preview: false });
    query.mockResolvedValue([]);
    await checkApiVersions('dev');
    expect(query.mock.calls[0][1]).toContain('ApiVersion < 60');
  });

  it('rejects a non-numeric minApiVersion before it reaches a query', async () => {
    query.mockResolvedValue([]);
    const r = await checkApiVersions('dev', { minApiVersion: '45 OR Id != null' });
    expect(query.mock.calls.every(([, soql]) => !soql.includes('OR Id'))).toBe(true);
    const bad = await checkApiVersions('dev', { minApiVersion: 'latest' });
    expect(bad.status).toBe('error');
    expect(bad.summary).toMatch(/minApiVersion must be a number/);
  });

  it('warnBehind without a detectable ceiling falls back to the plain floor', async () => {
    detectOrgRelease.mockResolvedValueOnce(null);
    query.mockResolvedValue([]);
    const r = await checkApiVersions('dev', { minApiVersion: 45, warnBehind: 5 });
    expect(r.status).toBe('ok');
    expect(query.mock.calls[0][1]).toContain('ApiVersion < 45');
  });

  it('degrades to an Apex-only result when the Flow query is rejected', async () => {
    detectOrgRelease.mockResolvedValueOnce(null);
    query.mockImplementation(async (org, soql) => {
      if (soql.includes('FROM ApexClass')) return [{ Name: 'OldClass', ApiVersion: 30 }];
      if (soql.includes('FROM Flow')) throw new Error('sObject type Flow is not supported');
      return [];
    });
    const r = await checkApiVersions('dev', { minApiVersion: 45 });
    expect(r.status).toBe('warn'); // never errors the whole check
    expect(r.findings).toHaveLength(1);
    // Only the type that actually failed is named — LWC/Aura succeeded.
    expect(r.summary).toContain('Flow not queryable on this org');
    expect(r.summary).not.toContain('LWC');
  });

  it('reports below-floor LWC and Aura bundles alongside Apex and Flows', async () => {
    detectOrgRelease.mockResolvedValueOnce(null);
    query.mockImplementation(async (org, soql) => {
      if (soql.includes('FROM ApexClass')) return [{ Name: 'OldClass', ApiVersion: 30 }];
      if (soql.includes('LightningComponentBundle')) return [{ DeveloperName: 'oldCmp', ApiVersion: 41 }];
      if (soql.includes('AuraDefinitionBundle')) return [{ DeveloperName: 'oldAura', ApiVersion: 40 }];
      return [];
    });
    const r = await checkApiVersions('dev', { minApiVersion: 45 });
    expect(r.status).toBe('warn');
    // Apex first, then the optional types in declaration order.
    expect(r.findings.map((f) => [f.type, f.name])).toEqual([
      ['ApexClass', 'OldClass'],
      ['LWC', 'oldCmp'],
      ['Aura', 'oldAura'],
    ]);
    expect(r.summary).toContain('3 component(s) below API v45');
    expect(r.summary).not.toContain('not queryable');
  });

  it('degrades each optional type independently', async () => {
    detectOrgRelease.mockResolvedValueOnce(null);
    query.mockImplementation(async (org, soql) => {
      if (soql.includes('AuraDefinitionBundle')) throw new Error('no aura');
      if (soql.includes('LightningComponentBundle')) throw new Error('no lwc');
      return [];
    });
    const r = await checkApiVersions('dev', { minApiVersion: 45 });
    expect(r.status).toBe('ok');
    // Named in declaration order regardless of which rejected first.
    expect(r.summary).toContain('LWC/Aura not queryable on this org');
  });

  it('a detectOrgRelease failure never affects the result', async () => {
    detectOrgRelease.mockRejectedValueOnce(new Error('no sf api request on this CLI'));
    query.mockResolvedValue([]);
    const r = await checkApiVersions('dev', { minApiVersion: 45 });
    expect(r.status).toBe('ok');
    expect(r.summary).not.toContain('org max');
  });
});

describe('checkInactiveFlows', () => {
  it('flags flow definitions with no active version', async () => {
    query.mockResolvedValueOnce([
      { DeveloperName: 'Old_Flow', ActiveVersionId: null },
      { DeveloperName: 'Draft_Flow', ActiveVersionId: null },
    ]);
    const r = await checkInactiveFlows('dev');
    expect(r.status).toBe('warn');
    expect(r.findings.map((f) => f.name)).toEqual(['Old_Flow', 'Draft_Flow']);
  });

  it('returns ok when all flows are active', async () => {
    query.mockResolvedValueOnce([]);
    const r = await checkInactiveFlows('dev');
    expect(r.status).toBe('ok');
  });
});

describe('checkUnusedPermsets', () => {
  it('flags permission sets with no direct or group assignment', async () => {
    query
      .mockResolvedValueOnce([{ PermissionSetId: 'PS_ASSIGNED' }]) // PermissionSetAssignment
      .mockResolvedValueOnce([{ PermissionSetId: 'PS_IN_GROUP' }]) // PermissionSetGroupComponent
      .mockResolvedValueOnce([
        { Id: 'PS_ASSIGNED', Name: 'Assigned', Label: 'Assigned' },
        { Id: 'PS_IN_GROUP', Name: 'Grouped', Label: 'Grouped' },
        { Id: 'PS_ORPHAN', Name: 'Orphan', Label: 'Orphan PS' },
      ]);
    const r = await checkUnusedPermsets('dev');
    expect(r.status).toBe('warn');
    expect(r.findings.map((f) => f.name)).toEqual(['Orphan PS']);
  });
});

describe('checkConnectedApps', () => {
  it('flags apps that permit all users when flagPermissive is on', async () => {
    query.mockResolvedValueOnce([
      { Name: 'Open App', OptionsAllowAdminApprovedUsersOnly: false },
      { Name: 'Locked App', OptionsAllowAdminApprovedUsersOnly: true },
    ]);
    const r = await checkConnectedApps('dev', { flagPermissive: true });
    expect(r.status).toBe('warn');
    expect(r.findings.map((f) => f.name)).toEqual(['Open App']);
  });

  it('flags nothing when flagPermissive is off', async () => {
    query.mockResolvedValueOnce([{ Name: 'Open App', OptionsAllowAdminApprovedUsersOnly: false }]);
    const r = await checkConnectedApps('dev', { flagPermissive: false });
    expect(r.status).toBe('ok');
    expect(r.findings).toHaveLength(0);
  });

  it('recommends External Client Apps migration whenever connected apps exist (additive, status unchanged)', async () => {
    query.mockResolvedValueOnce([
      { Name: 'Open App', OptionsAllowAdminApprovedUsersOnly: false },
      { Name: 'Locked App', OptionsAllowAdminApprovedUsersOnly: true },
    ]);
    const r = await checkConnectedApps('dev', { flagPermissive: true });
    expect(r.status).toBe('warn'); // banding unchanged
    expect(r.summary).toMatch(/External Client Apps/);
    expect(r.findings[0].recommendation).toMatch(/External Client App/);

    // Locked-only org: status stays ok, note still present.
    query.mockResolvedValueOnce([{ Name: 'Locked App', OptionsAllowAdminApprovedUsersOnly: true }]);
    const r2 = await checkConnectedApps('dev', { flagPermissive: true });
    expect(r2.status).toBe('ok');
    expect(r2.summary).toMatch(/External Client Apps/);
  });

  it('omits the migration note when the org has no connected apps', async () => {
    query.mockResolvedValueOnce([]);
    const r = await checkConnectedApps('dev', { flagPermissive: true });
    expect(r.status).toBe('ok');
    expect(r.summary).not.toMatch(/External Client Apps/);
  });

  it('degrades to warn (not error) when the query is rejected', async () => {
    query.mockRejectedValueOnce(new Error('No such column'));
    const r = await checkConnectedApps('dev');
    expect(r.status).toBe('warn');
    expect(r.summary).toMatch(/unavailable/);
  });

  it('U110: the note states what Salesforce has already done, not what it "is moving" to do', async () => {
    query
      .mockResolvedValueOnce([{ Name: 'Locked App', OptionsAllowAdminApprovedUsersOnly: true }])
      .mockResolvedValueOnce([]);
    const r = await checkConnectedApps('dev');
    expect(r.summary).not.toMatch(/is moving|default-off/i);
    // Creation of new connected apps is already disabled by default in every org.
    expect(r.summary).toMatch(/creating new connected apps is disabled by default/i);
    // Uninstalled connected apps are already blocked for most users.
    expect(r.summary).toMatch(/uninstalled connected apps are blocked/i);
    expect(r.summary).toMatch(/External Client Apps/);
  });

  it('U110: inventories External Client Apps (Tooling ExternalClientApplication) beside ConnectedApplication', async () => {
    query
      .mockResolvedValueOnce([{ Name: 'Locked App', OptionsAllowAdminApprovedUsersOnly: true }])
      .mockResolvedValueOnce([
        { DeveloperName: 'Ci_Deploy', MasterLabel: 'CI Deploy', DistributionState: 'Local', NamespacePrefix: null },
        { DeveloperName: 'Partner_Sync', MasterLabel: 'Partner Sync', DistributionState: 'Packaged', NamespacePrefix: 'acme' },
      ]);
    const r = await checkConnectedApps('dev');
    const ecaCall = query.mock.calls[1];
    expect(ecaCall[1]).toMatch(/FROM ExternalClientApplication/);
    expect(ecaCall[2]).toEqual({ tooling: true });
    expect(r.status).toBe('ok'); // an inventory is not a finding
    expect(r.inventory).toEqual({
      connectedApps: 1,
      externalClientApps: [
        { name: 'Ci_Deploy', label: 'CI Deploy', distributionState: 'Local', namespace: null },
        { name: 'Partner_Sync', label: 'Partner Sync', distributionState: 'Packaged', namespace: 'acme' },
      ],
      externalClientAppsError: null,
    });
    expect(r.summary).toMatch(/1 connected app\(s\) and 2 External Client App\(s\)/);
  });

  it('U110: an unreadable External Client App inventory is reported, and the connected-app result stands', async () => {
    query
      .mockResolvedValueOnce([{ Name: 'Open App', OptionsAllowAdminApprovedUsersOnly: false }])
      .mockRejectedValueOnce(new Error("sObject type 'ExternalClientApplication' is not supported"));
    const r = await checkConnectedApps('dev');
    expect(r.status).toBe('warn');
    expect(r.findings.map((f) => f.name)).toEqual(['Open App']);
    expect(r.inventory.externalClientApps).toBeNull();
    expect(r.inventory.externalClientAppsError).toMatch(/not supported/);
    expect(r.summary).toMatch(/External Client App inventory unavailable/);
  });
});

describe('checkFieldDescriptions', () => {
  it('warns when missing descriptions exceed the threshold', async () => {
    query.mockResolvedValueOnce([
      { DeveloperName: 'Foo', TableEnumOrId: 'Account' },
      { DeveloperName: 'Bar', TableEnumOrId: 'Contact' },
    ]);
    const r = await checkFieldDescriptions('dev', { maxMissing: 0 });
    expect(r.status).toBe('warn');
    expect(r.findings).toHaveLength(2);
  });

  it('stays ok within the threshold', async () => {
    query.mockResolvedValueOnce([{ DeveloperName: 'Foo', TableEnumOrId: 'Account' }]);
    const r = await checkFieldDescriptions('dev', { maxMissing: 5 });
    expect(r.status).toBe('ok');
  });
});

describe('checkApexUnreferenced', () => {
  it('flags non-test classes absent from the dependency graph', async () => {
    query
      .mockResolvedValueOnce([{ Id: '01p1', Name: 'UsedClass' }, { Id: '01p2', Name: 'OrphanClass' }, { Id: '01p3', Name: 'MyTest' }]) // ApexClass
      .mockResolvedValueOnce([{ RefMetadataComponentId: '01p1' }]); // MetadataComponentDependency
    const r = await checkApexUnreferenced('dev');
    expect(r.status).toBe('warn');
    expect(r.findings.map((f) => f.name)).toEqual(['OrphanClass']);
  });

  const classesNamed = (count) => Array.from({ length: count }, (_, i) => ({ Id: `01p${i}`, Name: `Class${i}` }));
  const orgAnswering = (classes, references) => query.mockImplementation(async (_org, soql) => {
    if (soql.includes('FROM ApexClass')) return classes;
    const asked = soql.match(/IN \((.*)\)/)?.[1].split(',').map((id) => id.replaceAll("'", ''));
    return references.filter((id) => !asked || asked.includes(id)).slice(0, 2000).map((id) => ({ RefMetadataComponentId: id }));
  });

  it('I203: does not list a class whose reference was cut off by the 2,000-row limit', async () => {
    const references = [...Array(2000).fill('01p0'), ...Array(2500).fill('01p1'), '01p2', '01p450'];
    orgAnswering(classesNamed(451), references);
    const r = await checkApexUnreferenced('dev');
    const names = r.findings.map((f) => f.name);
    for (const used of ['Class0', 'Class1', 'Class2', 'Class450']) expect(names).not.toContain(used);
    expect(names).toHaveLength(447);
    expect(r.summary).not.toMatch(/could not be decided/);
  });

  it('I203: reports classes as undecided when a full answer names none of them', async () => {
    query.mockImplementation(async (_org, soql) => soql.includes('FROM ApexClass')
      ? classesNamed(2)
      : Array(2000).fill({ RefMetadataComponentId: 'other' }));
    const r = await checkApexUnreferenced('dev');
    expect(r.status).toBe('warn');
    expect(r.findings).toEqual([]);
    expect(r.summary).toMatch(/2 class\(es\) could not be decided/);
  });

  it('I203: asks once when the answer is below the limit, and says that reports are not covered', async () => {
    orgAnswering(classesNamed(300), ['01p0']);
    const r = await checkApexUnreferenced('dev');
    expect(query).toHaveBeenCalledTimes(2);
    expect(r.summary).toMatch(/Reports are not covered/);
  });

  it('skips (warn) when no dependency data is available', async () => {
    query
      .mockResolvedValueOnce([{ Name: 'AnyClass' }])
      .mockResolvedValueOnce([]);
    const r = await checkApexUnreferenced('dev');
    expect(r.status).toBe('warn');
    expect(r.summary).toContain('No dependency data');
  });

  it('degrades to warn (not error) when the Beta dependency API is rejected', async () => {
    query.mockRejectedValueOnce(new Error('MetadataComponentDependency is not supported'));
    const r = await checkApexUnreferenced('dev');
    expect(r.status).toBe('warn');
    expect(r.summary).toMatch(/unavailable/);
  });
});

describe('checkLintAccess', () => {
  it('flags custom objects with no Read grant and matches __c literally', async () => {
    query.mockResolvedValueOnce([
      { SobjectType: 'Visible__c', PermissionsRead: true },
      { SobjectType: 'Visible__c', PermissionsRead: false },
      { SobjectType: 'Hidden__c', PermissionsRead: false },
      { SobjectType: 'Account', PermissionsRead: false }, // standard object ignored
    ]);
    const r = await checkLintAccess('dev');
    expect(r.status).toBe('warn');
    expect(r.findings.map((f) => f.name)).toEqual(['Hidden__c']);
  });

  it('does not treat a name that only resembles the __c suffix as a custom object', async () => {
    query.mockResolvedValueOnce([{ SobjectType: 'Topic', PermissionsRead: false }]);
    const r = await checkLintAccess('dev');
    expect(r.findings).toEqual([]);
  });

  it('returns ok when there are no custom-object permission entries', async () => {
    query.mockResolvedValueOnce([{ SobjectType: 'Account', PermissionsRead: true }]);
    const r = await checkLintAccess('dev');
    expect(r.status).toBe('ok');
  });
});

describe('checkInactiveValidations', () => {
  it('flags inactive validation rules with object qualifier', async () => {
    query.mockResolvedValueOnce([
      { ValidationName: 'Rule1', EntityDefinition: { QualifiedApiName: 'Account' } },
      { ValidationName: 'Rule2', EntityDefinition: { QualifiedApiName: 'My__c' } },
    ]);
    const r = await checkInactiveValidations('dev');
    expect(r.status).toBe('warn');
    expect(r.findings.map((f) => f.name)).toEqual(['Account.Rule1', 'My__c.Rule2']);
  });

  it('is ok when all validation rules are active', async () => {
    query.mockResolvedValueOnce([]);
    const r = await checkInactiveValidations('dev');
    expect(r.status).toBe('ok');
  });

  it('degrades to warn when ValidationRule is not queryable', async () => {
    query.mockRejectedValueOnce(new Error('No such column Active'));
    const r = await checkInactiveValidations('dev');
    expect(r.status).toBe('warn');
    expect(r.summary).toMatch(/unavailable/);
  });
});

describe('checkInactiveWorkflows', () => {
  it('flags inactive workflow rules', async () => {
    query.mockResolvedValueOnce([{ Name: 'WF1', TableEnumOrId: 'Account', Active: false }]);
    const r = await checkInactiveWorkflows('dev');
    expect(r.status).toBe('warn');
    expect(r.findings[0].name).toBe('Account.WF1');
  });

  it('reports ok (not warn) when the org has no workflow feature', async () => {
    query.mockRejectedValueOnce(new Error('INVALID_TYPE: Cannot use: WorkflowRule in this organization'));
    const r = await checkInactiveWorkflows('dev');
    expect(r.status).toBe('ok');
    expect(r.summary).toMatch(/No workflow rules/);
  });

  it('degrades to warn on other query errors', async () => {
    query.mockRejectedValueOnce(new Error('No such column Active on WorkflowRule'));
    const r = await checkInactiveWorkflows('dev');
    expect(r.status).toBe('warn');
  });
});

describe('checkLintAccessFields', () => {
  it('flags custom fields with no Read grant', async () => {
    query.mockResolvedValueOnce([
      { Field: 'Account.Visible__c', PermissionsRead: true },
      { Field: 'Account.Visible__c', PermissionsRead: false },
      { Field: 'Account.Hidden__c', PermissionsRead: false },
      { Field: 'Account.Industry', PermissionsRead: false }, // standard field ignored
    ]);
    const r = await checkLintAccessFields('dev');
    expect(r.status).toBe('warn');
    expect(r.findings.map((f) => f.name)).toEqual(['Account.Hidden__c']);
  });

  it('is ok when there are no custom-field permission entries', async () => {
    query.mockResolvedValueOnce([{ Field: 'Account.Industry', PermissionsRead: true }]);
    const r = await checkLintAccessFields('dev');
    expect(r.status).toBe('ok');
  });

  it('degrades to warn on query error', async () => {
    query.mockRejectedValueOnce(new Error('boom'));
    const r = await checkLintAccessFields('dev');
    expect(r.status).toBe('warn');
  });
});

describe('runAudit', () => {
  it('runs all checks and builds a summary', async () => {
    query.mockResolvedValue([]); // every check sees no rows → ok
    const snapshot = await runAudit('dev');
    expect(snapshot.org).toBe('dev');
    expect(snapshot.checks).toHaveLength(CHECK_IDS.length);
    expect(snapshot.summary.total).toBe(CHECK_IDS.length);
    expect(snapshot.timestamp).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  });

  it('runs only the requested subset of checks', async () => {
    query.mockResolvedValue([]);
    const snapshot = await runAudit('dev', { checks: ['licenses'] });
    expect(snapshot.checks).toHaveLength(1);
    expect(snapshot.checks[0].id).toBe('licenses');
  });
});

// ---------------------------------------------------------------------------
// Setup Audit Trail: classification, velocity, truncation honesty
// ---------------------------------------------------------------------------

describe('classifyAuditAction', () => {
  it('rates identity and access changes critical', () => {
    for (const action of [
      'changedpasswordpolicy', 'changedsessionsettings', 'manageipranges',
      'suOrgAdminLogin', 'changedProfile', 'PermSetAssign', 'connectedapp',
      'namedcredential', 'certificate',
    ]) {
      expect(classifyAuditAction({ Action: action })?.severity, action).toBe('critical');
    }
  });

  it('rates routine-but-notable changes elevated', () => {
    for (const action of ['deleted', 'frozeUser', 'deactivateuser', 'resetpassword']) {
      expect(classifyAuditAction({ Action: action })?.severity, action).toBe('elevated');
    }
  });

  it('prefers the more specific match — a policy change is not just a password change', () => {
    const c = classifyAuditAction({ Action: 'changedpasswordpolicy' });
    expect(c).toEqual({ severity: 'critical', category: 'Password policy' });
  });

  it('matches on Section as well as Action, case-insensitively', () => {
    expect(classifyAuditAction({ Action: 'x', Section: 'Certificate and Key Management' })?.category)
      .toBe('Certificate or key');
  });

  it('returns null for benign rows and tolerates empty ones', () => {
    expect(classifyAuditAction({ Action: 'changedLayout', Section: 'Page Layouts' })).toBeNull();
    expect(classifyAuditAction({})).toBeNull();
    expect(classifyAuditAction(null)).toBeNull();
  });
});

describe('detectVelocityAnomalies', () => {
  const NOW = Date.parse('2026-08-22T12:00:00Z');
  const opts = { now: NOW, lookbackDays: 30, windowHours: 24, factor: 3, minEvents: 10 };
  const rowsAt = (user, count, hoursAgo) =>
    Array.from({ length: count }, () => ({
      CreatedBy: { Name: user },
      CreatedDate: new Date(NOW - hoursAgo * 3600_000).toISOString(),
    }));

  it('flags a user well above their own baseline, reporting both rates', () => {
    const rows = [...rowsAt('Mallory', 40, 2), ...rowsAt('Mallory', 29, 24 * 10)];
    const [a] = detectVelocityAnomalies(rows, opts);
    expect(a.user).toBe('Mallory');
    expect(a.observed).toBe(40);
    // 40/day observed against ~1/day baseline.
    expect(a.baselinePerDay).toBeCloseTo(1, 1);
    expect(a.ratio).toBeGreaterThanOrEqual(3);
  });

  it('does not flag a small absolute burst — 1 to 3 changes is not an incident', () => {
    const rows = [...rowsAt('Quiet', 3, 2), ...rowsAt('Quiet', 29, 24 * 10)];
    expect(detectVelocityAnomalies(rows, opts)).toEqual([]);
  });

  it('does not flag a first-seen user — no baseline is not a spike', () => {
    const rows = rowsAt('Newcomer', 50, 2);
    expect(detectVelocityAnomalies(rows, opts)).toEqual([]);
  });

  it('leaves a steady heavy user alone', () => {
    // 20/day now, ~20/day for the previous 29 days.
    const rows = [...rowsAt('Busy', 20, 2), ...rowsAt('Busy', 580, 24 * 10)];
    expect(detectVelocityAnomalies(rows, opts)).toEqual([]);
  });

  it('attributes delegated (Login-As) work to the delegate', () => {
    const rows = [
      ...Array.from({ length: 40 }, () => ({
        DelegateUser: 'contractor@x.com',
        CreatedDate: new Date(NOW - 2 * 3600_000).toISOString(),
      })),
      ...Array.from({ length: 29 }, () => ({
        DelegateUser: 'contractor@x.com',
        CreatedDate: new Date(NOW - 240 * 3600_000).toISOString(),
      })),
    ];
    expect(detectVelocityAnomalies(rows, opts)[0].user).toBe('contractor@x.com');
  });

  it('ignores rows with an unparseable date rather than throwing', () => {
    const rows = [{ CreatedBy: { Name: 'X' }, CreatedDate: 'not-a-date' }, ...rowsAt('X', 40, 2), ...rowsAt('X', 29, 240)];
    expect(() => detectVelocityAnomalies(rows, opts)).not.toThrow();
    expect(detectVelocityAnomalies(rows, opts)[0].observed).toBe(40);
  });

  it('sorts the loudest spike first', () => {
    const rows = [
      ...rowsAt('Small', 12, 2), ...rowsAt('Small', 90, 240),
      ...rowsAt('Huge', 60, 2), ...rowsAt('Huge', 29, 240),
    ];
    const out = detectVelocityAnomalies(rows, opts);
    expect(out[0].user).toBe('Huge');
  });
});

describe('checkAuditTrail severity and truncation', () => {
  const row = (over) => ({
    Action: 'changedLayout', Section: 'Page Layouts',
    CreatedDate: new Date().toISOString(), CreatedBy: { Name: 'Admin' }, ...over,
  });

  it('FAILS on a critical change, so it gates CI and clears the notify threshold', async () => {
    query.mockResolvedValueOnce([row({ Action: 'changedpasswordpolicy' })]);
    const r = await checkAuditTrail('dev');
    expect(r.status).toBe('fail');
    expect(r.findings[0].severity).toBe('critical');
    expect(r.findings[0].category).toBe('Password policy');
    expect(r.summary).toMatch(/1 critical/);
  });

  it('only warns when everything found is elevated', async () => {
    query.mockResolvedValueOnce([row({ Action: 'deleted' })]);
    const r = await checkAuditTrail('dev');
    expect(r.status).toBe('warn');
    expect(r.summary).toMatch(/1 elevated/);
  });

  it('fails on a velocity anomaly even with no suspect action at all', async () => {
    const now = Date.now();
    const rows = [
      ...Array.from({ length: 40 }, () => row({ CreatedDate: new Date(now - 3600_000).toISOString() })),
      ...Array.from({ length: 29 }, () => row({ CreatedDate: new Date(now - 240 * 3600_000).toISOString() })),
    ];
    query.mockResolvedValueOnce(rows);
    const r = await checkAuditTrail('dev');
    expect(r.status).toBe('fail');
    const anomaly = r.findings.find((f) => f.anomaly === 'velocity');
    expect(anomaly.user).toBe('Admin');
    expect(anomaly.ratio).toBeGreaterThanOrEqual(3);
    expect(r.summary).toMatch(/above 3× their own baseline/);
  });

  it('reports truncation instead of presenting a partial scan as clean', async () => {
    query.mockResolvedValueOnce(Array.from({ length: 5 }, () => row()));
    const r = await checkAuditTrail('dev', { maxRows: 5 });
    expect(r.summary).toMatch(/TRUNCATED at 5 rows/);
    // The baseline half is exactly what a truncated window loses, so velocity
    // must not be claimed off it.
    expect(r.summary).toMatch(/velocity was skipped/);
    expect(r.findings.some((f) => f.anomaly === 'velocity')).toBe(false);
  });

  it('puts the row cap into the query', async () => {
    query.mockResolvedValueOnce([]);
    await checkAuditTrail('dev', { maxRows: 1234 });
    expect(query.mock.calls[0][1]).toContain('LIMIT 1234');
  });
});
