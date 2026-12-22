import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

import { loadRetirementRegistry, retirementEntry, retirementDateText } from '../../src/lib/retirement-registry.js';
import { OAUTH_FLOWS_MAPPING_CAVEAT } from '../../src/lib/audit-runner.js';
import {
  RADAR_CHECKS,
  daysUntil,
  scanRepository,
  runRetirementRadar,
  shouldFailRadar,
} from '../../src/lib/retirement-radar.js';

// A fixed clock: 18 December 2026, mid-morning UTC.
const NOW = new Date('2026-12-18T09:30:00Z');

function tmpProject(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'radar-'));
  for (const [rel, text] of Object.entries(files)) {
    const p = path.join(dir, rel);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, text);
  }
  return dir;
}

const check = (id, over = {}) => ({ id, title: id, status: 'ok', summary: `${id} summary`, findings: [], complete: true, ...over });

let dirs = [];
beforeEach(() => { dirs = []; });
afterEach(() => { for (const d of dirs) fs.rmSync(d, { recursive: true, force: true }); });

describe('retirement registry', () => {
  it('G01: every entry is dated (or names its release) and quotes a Salesforce source', () => {
    const reg = loadRetirementRegistry();
    expect(reg.updated).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    const ids = reg.entries.map((e) => e.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const e of reg.entries) {
      expect(e.title, e.id).toBeTruthy();
      expect(e.date || e.window, `${e.id} needs a date or a release window`).toBeTruthy();
      if (e.date) expect(Number.isNaN(Date.parse(`${e.date}T00:00:00Z`)), e.id).toBe(false);
      expect(e.sources.length, e.id).toBeGreaterThan(0);
      for (const s of e.sources) {
        expect(s.url, e.id).toMatch(/^https:\/\//);
        expect(s.quote, e.id).toBeTruthy();
      }
      for (const p of e.repo?.patterns ?? []) expect(() => new RegExp(p.regex, 'i'), `${e.id} ${p.label}`).not.toThrow();
      if (e.org) expect(Object.keys(RADAR_CHECKS), e.id).toContain(e.org.check);
    }
  });

  it('G01: carries the dated sign-in changes with the dates Salesforce gives', () => {
    expect(retirementEntry('oauth-username-password-flow').date).toBe('2027-02-20');
    expect(retirementEntry('oauth-user-agent-flow').date).toBe('2027-02-20');
    expect(retirementEntry('soap-login-use-any-api-auth').date).toBe('2026-12-01');
    expect(retirementEntry('soap-login-retirement')).toMatchObject({ date: null, window: "Summer '27" });
    expect(retirementDateText('oauth-username-password-flow')).toBe('20 February 2027');
    expect(retirementDateText('soap-login-retirement')).toBe("Summer '27");
    expect(() => retirementEntry('no-such-entry')).toThrow(/no-such-entry/);
  });
});

describe('daysUntil', () => {
  it('G01: counts whole days left, zero or less once in effect, null without a date', () => {
    expect(daysUntil('2027-02-20', NOW)).toBe(64);
    expect(daysUntil('2026-12-18', NOW)).toBe(0);
    expect(daysUntil('2026-12-01', NOW)).toBe(-17);
    expect(daysUntil(null, NOW)).toBeNull();
  });
});

describe('scanRepository', () => {
  it.skipIf(process.platform === 'win32')('CodeQL #146: a symlinked CI file is not followed, a regular one is read', async () => {
    const outside = tmpProject({ 'secret.yml': 'run: curl -d "grant_type=password" https://example.invalid\n' });
    const dir = tmpProject({ '.github/workflows/real.yml': 'run: sf org login device\n' });
    dirs.push(dir, outside);
    fs.symlinkSync(path.join(outside, 'secret.yml'), path.join(dir, '.github/workflows/linked.yml'));
    fs.symlinkSync(path.join(outside, 'secret.yml'), path.join(dir, '.gitlab-ci.yml'));
    const scan = await scanRepository(dir, loadRetirementRegistry());
    expect(scan.files).toEqual(['.github/workflows/real.yml']);
    expect(scan.byEntry['oauth-username-password-flow'] ?? []).toEqual([]);
  });

  it.skipIf(process.platform === 'win32')('CodeQL #146: a FIFO named like a CI file is skipped without blocking', async () => {
    const dir = tmpProject({ '.github/workflows/real.yml': 'run: sf org login device\n' });
    dirs.push(dir);
    execFileSync('mkfifo', [path.join(dir, '.gitlab-ci.yml')]);
    const scan = await scanRepository(dir, loadRetirementRegistry());
    expect(scan.files).toEqual(['.github/workflows/real.yml']);
  }, 3000);

  it('G01: finds exposure in CI config and sfdx-project.json, naming file and line but never the line text', async () => {
    const dir = tmpProject({
      '.github/workflows/deploy.yml': 'jobs:\n  x:\n    run: curl -d "grant_type=password&password=SECRET" https://example.invalid/services/oauth2/token\n',
      '.gitlab-ci.yml': 'script:\n  - sfdx force:user:permset:assign -n Admin\n',
      'sfdx-project.json': JSON.stringify({ sourceApiVersion: '39.0' }),
      'src/notes.yml': 'grant_type=password\n', // not CI config: not scanned
    });
    dirs.push(dir);
    const scan = await scanRepository(dir, loadRetirementRegistry());
    expect(scan.files).toEqual(['.github/workflows/deploy.yml', '.gitlab-ci.yml', 'sfdx-project.json']);
    const up = scan.byEntry['oauth-username-password-flow'];
    expect(up).toEqual([{ file: '.github/workflows/deploy.yml', line: 3, label: 'OAuth token request with grant_type=password' }]);
    expect(JSON.stringify(scan)).not.toMatch(/SECRET/);
    expect(scan.byEntry['sf-cli-force-user-commands']).toEqual([
      { file: '.gitlab-ci.yml', line: 2, label: 'force user permset assign' },
    ]);
    expect(scan.byEntry['api-31-40-deprecation']).toEqual([
      { file: 'sfdx-project.json', line: null, label: 'sourceApiVersion 39.0 is in 31.0-40.0' },
    ]);
  });
});

describe('scanRepository hardening', () => {
  it('G01: matches grant_type=password with a quoted JSON key, with or without spaces', async () => {
    const dir = tmpProject({
      '.github/workflows/a.yml': [
        'run: curl -d \'{"grant_type":"password","password":"SECRET"}\' https://example.invalid',
        'run: curl -d \'{ "grant_type" : "password" }\' https://example.invalid',
        'body: "{\\"grant_type\\":\\"password\\"}"',
        "data: {'grant_type': 'password'}",
        'run: echo grant_type_password_hint', // not a token request
      ].join('\n'),
    });
    dirs.push(dir);
    const scan = await scanRepository(dir, loadRetirementRegistry());
    expect(scan.byEntry['oauth-username-password-flow'].map((m) => m.line)).toEqual([1, 2, 3, 4]);
    expect(JSON.stringify(scan)).not.toMatch(/SECRET/);
  });

  it('G01: prints the parsed sourceApiVersion number, never the raw string', async () => {
    const hostile = '38.0 TOPSECRET\u001b[31m\nline two';
    const dir = tmpProject({ 'sfdx-project.json': JSON.stringify({ sourceApiVersion: hostile }) });
    dirs.push(dir);
    const scan = await scanRepository(dir, loadRetirementRegistry());
    expect(scan.byEntry['api-31-40-deprecation']).toEqual([
      { file: 'sfdx-project.json', line: null, label: 'sourceApiVersion 38.0 is in 31.0-40.0' },
    ]);
    expect(JSON.stringify(scan)).not.toMatch(/TOPSECRET|line two|\\u001b/);
  });
});

describe('runRetirementRadar', () => {
  it('G01: every org measured by oauth-flows carries the mapping caveat', async () => {
    const dir = tmpProject({});
    dirs.push(dir);
    const runAudit = vi.fn(async (org) => {
      if (org === 'down') throw new Error('No authorization information found for down');
      return {
        org,
        checks: [
          org === 'prod'
            ? check('oauth-flows', { status: 'warn', findings: [{ flow: 'username-password', userId: 'u1' }, { flow: 'user-agent', userId: 'u1' }] })
            : org === 'uat' ? check('oauth-flows') : check('oauth-flows', { status: 'warn', complete: false }),
          check('soap-logins'),
        ],
      };
    });
    const report = await runRetirementRadar({ orgs: ['prod', 'uat', 'part', 'down'], projectRoot: dir, now: NOW, runAudit });
    for (const id of ['oauth-username-password-flow', 'oauth-user-agent-flow']) {
      const orgs = report.entries.find((e) => e.id === id).exposure.orgs;
      expect(orgs.map((o) => o.exposure)).toEqual(['exposed', 'clear', 'unknown', 'unknown']);
      for (const o of orgs) expect(o.caveat).toMatch(/no real user-agent login/);
    }
    for (const id of ['soap-login-use-any-api-auth', 'oauth-device-flow-restricted']) {
      for (const o of report.entries.find((e) => e.id === id).exposure.orgs) expect(o.caveat).toBeUndefined();
    }
  });


  it('G01: reports exposure and days left per org and for the repository CI config', async () => {
    const dir = tmpProject({ '.github/workflows/ci.yml': 'run: sf org login device\n' });
    dirs.push(dir);
    const runAudit = vi.fn(async (org) => ({
      org,
      checks: org === 'prod'
        ? [
            check('oauth-flows', { status: 'warn', findings: [{ flow: 'username-password', userId: 'u1' }] }),
            check('soap-logins', { status: 'warn', findings: [{ userId: 'u2', inRetirementBand: true, useAnyApiAuth: false }] }),
          ]
        : [
            check('oauth-flows'),
            check('soap-logins', { status: 'warn', summary: 'SOAP login history (LoginHistory) unavailable in this org: x', complete: undefined }),
          ],
    }));
    const report = await runRetirementRadar({ orgs: ['prod', 'uat'], projectRoot: dir, now: NOW, runAudit, auditParams: { 'oauth-flows': { lookbackDays: 7 } } });

    expect(runAudit).toHaveBeenCalledWith('prod', { checks: ['oauth-flows', 'soap-logins'], params: { 'oauth-flows': { lookbackDays: 7 } } });
    expect(report.orgs).toEqual(['prod', 'uat']);
    const up = report.entries.find((e) => e.id === 'oauth-username-password-flow');
    expect(up).toMatchObject({ date: '2027-02-20', daysLeft: 64, state: 'upcoming' });
    expect(up.exposure.orgs).toEqual([
      { org: 'prod', exposure: 'exposed', count: 1, detail: 'oauth-flows summary', caveat: OAUTH_FLOWS_MAPPING_CAVEAT },
      { org: 'uat', exposure: 'clear', count: 0, detail: 'oauth-flows summary', caveat: OAUTH_FLOWS_MAPPING_CAVEAT },
    ]);
    expect(up.exposure.repo).toMatchObject({ exposure: 'clear', matches: [] });

    const perm = report.entries.find((e) => e.id === 'soap-login-use-any-api-auth');
    expect(perm).toMatchObject({ daysLeft: -17, state: 'in-effect' });
    expect(perm.exposure.orgs[0]).toMatchObject({ org: 'prod', exposure: 'exposed', count: 1 });
    // A degraded check is unknown, never clear.
    expect(perm.exposure.orgs[1]).toMatchObject({ org: 'uat', exposure: 'unknown' });

    const soap = report.entries.find((e) => e.id === 'soap-login-retirement');
    expect(soap).toMatchObject({ date: null, window: "Summer '27", daysLeft: null, state: 'date-not-announced' });

    const device = report.entries.find((e) => e.id === 'oauth-device-flow-restricted');
    expect(device.exposure.orgs).toEqual([
      { org: 'prod', exposure: 'not-measured', count: null, detail: null },
      { org: 'uat', exposure: 'not-measured', count: null, detail: null },
    ]);
    expect(device.exposure.repo.exposure).toBe('exposed');

    const mcp = report.entries.find((e) => e.id === 'headless-360-mcp-beta');
    expect(mcp.exposure.repo.exposure).toBe('not-measured');

    expect(report.summary).toMatchObject({ entries: report.entries.length });
    expect(report.summary.exposed).toBeGreaterThanOrEqual(3);
  });

  it('U109: the SOAP retirement entry counts only in-band logins; the permission entry counts users at any version', async () => {
    const dir = tmpProject({});
    dirs.push(dir);
    const runAudit = vi.fn(async (org) => ({
      org,
      checks: [
        check('oauth-flows'),
        check('soap-logins', {
          status: 'warn',
          findings: org === 'modern'
            // API 65.0+ only: nothing retires, but the user still lacks the permission.
            ? [
                { userId: 'u1', apiVersion: 65, inRetirementBand: false, useAnyApiAuth: false },
                { userId: 'u1', apiVersion: 66, inRetirementBand: false, useAnyApiAuth: false },
              ]
            : [
                { userId: 'u2', apiVersion: 54, inRetirementBand: true, useAnyApiAuth: true },
                { userId: 'u3', apiVersion: 66, inRetirementBand: false, useAnyApiAuth: false },
                { userId: 'u4', apiVersion: 60, inRetirementBand: true, useAnyApiAuth: false },
              ],
        }),
      ],
    }));
    const report = await runRetirementRadar({ orgs: ['modern', 'mixed'], projectRoot: dir, now: NOW, runAudit });
    const retire = report.entries.find((e) => e.id === 'soap-login-retirement').exposure.orgs;
    const perm = report.entries.find((e) => e.id === 'soap-login-use-any-api-auth').exposure.orgs;
    expect(retire[0]).toMatchObject({ org: 'modern', exposure: 'clear', count: 0 });
    expect(perm[0]).toMatchObject({ org: 'modern', exposure: 'exposed', count: 1 });
    expect(retire[1]).toMatchObject({ org: 'mixed', exposure: 'exposed', count: 2 });
    expect(perm[1]).toMatchObject({ org: 'mixed', exposure: 'exposed', count: 2 });
  });

  it('U109: a SOAP finding whose API version is unknown keeps the retirement entry from reading clear', async () => {
    const dir = tmpProject({});
    dirs.push(dir);
    const runAudit = vi.fn(async (org) => ({
      org,
      checks: [
        check('oauth-flows'),
        check('soap-logins', { status: 'warn', findings: [{ userId: 'u1', apiVersion: null, inRetirementBand: null, useAnyApiAuth: true }] }),
      ],
    }));
    const report = await runRetirementRadar({ orgs: ['prod'], projectRoot: dir, now: NOW, runAudit });
    expect(report.entries.find((e) => e.id === 'soap-login-retirement').exposure.orgs[0]).toMatchObject({ exposure: 'unknown' });
    expect(report.entries.find((e) => e.id === 'soap-login-use-any-api-auth').exposure.orgs[0]).toMatchObject({ exposure: 'clear' });
  });

  it('G01: runs no org check when no org is given (repository only)', async () => {
    const dir = tmpProject({});
    dirs.push(dir);
    const runAudit = vi.fn();
    const report = await runRetirementRadar({ orgs: [], projectRoot: dir, now: NOW, runAudit });
    expect(runAudit).not.toHaveBeenCalled();
    expect(report.repo.files).toEqual([]);
    for (const e of report.entries) expect(e.exposure.orgs).toEqual([]);
  });

  it('G01: an org whose audit throws is unknown for every measured entry', async () => {
    const dir = tmpProject({});
    dirs.push(dir);
    const runAudit = vi.fn().mockRejectedValue(new Error('No authorization information found for bad'));
    const report = await runRetirementRadar({ orgs: ['bad'], projectRoot: dir, now: NOW, runAudit });
    const up = report.entries.find((e) => e.id === 'oauth-username-password-flow');
    expect(up.exposure.orgs[0]).toMatchObject({ org: 'bad', exposure: 'unknown' });
    expect(up.exposure.orgs[0].detail).toMatch(/No authorization/);
  });
});

describe('shouldFailRadar', () => {
  const entry = (daysLeft, orgExposure, repoExposure = 'clear') => ({
    daysLeft,
    exposure: { orgs: [{ org: 'prod', exposure: orgExposure }], repo: { exposure: repoExposure } },
  });

  it('G01: fails when an exposed entry is within the given number of days, or already in effect', () => {
    expect(shouldFailRadar({ entries: [entry(64, 'exposed')] }, 90)).toBe(true);
    expect(shouldFailRadar({ entries: [entry(64, 'exposed')] }, 30)).toBe(false);
    expect(shouldFailRadar({ entries: [entry(-17, 'clear', 'exposed')] }, 0)).toBe(true);
    expect(shouldFailRadar({ entries: [entry(10, 'clear')] }, 90)).toBe(false);
    expect(shouldFailRadar({ entries: [entry(10, 'unknown')] }, 90)).toBe(false);
    expect(shouldFailRadar({ entries: [entry(null, 'exposed')] }, 9999)).toBe(false);
  });
});
