import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';

vi.mock('execa', () => ({ execa: vi.fn() }));
vi.mock('../../src/lib/org-query.js', () => ({
  query: vi.fn(),
  safeParse: (t) => { try { return JSON.parse(t); } catch { return null; } },
  toSoqlDate: (d) => new Date(d).toISOString().replace(/\.\d{3}Z$/, 'Z'),
}));
vi.mock('../../src/lib/org-inventory.js', async (original) => ({ ...(await original()), fetchOrgInventory: vi.fn() }));
vi.mock('../../src/lib/parallel-retrieve.js', async (importOriginal) => ({
  ...(await importOriginal()),
  parallelRetrieve: vi.fn(),
}));
vi.mock('../../src/lib/access-retrieve.js', async (importOriginal) => ({
  ...(await importOriginal()),
  completeAccessFiles: vi.fn(),
}));
vi.mock('fs-extra', () => ({ default: { ensureDir: vi.fn() } }));

import { execa } from 'execa';
import { query } from '../../src/lib/org-query.js';
import { fetchOrgInventory } from '../../src/lib/org-inventory.js';
import { parallelRetrieve } from '../../src/lib/parallel-retrieve.js';
import { completeAccessFiles } from '../../src/lib/access-retrieve.js';
import {
  checkLimits,
  checkErrors,
  checkHealth,
  checkOrgInfo,
  checkDeployHistory,
  checkDeprecatedApi,
  checkFlowErrors,
  runBackup,
  runMonitor,
  CHECK_IDS,
  MONITOR_DEFAULTS,
  expectedGaApiVersion,
} from '../../src/lib/monitor-runner.js';

beforeEach(() => vi.resetAllMocks());

describe('checkLimits', () => {
  it('flags limits at or above the warn threshold', async () => {
    execa.mockResolvedValueOnce({
      stdout: JSON.stringify({
        result: [
          { name: 'DailyApiRequests', max: 100, remaining: 5 },
          { name: 'DataStorageMB', max: 100, remaining: 90 },
        ],
      }),
    });
    const r = await checkLimits('dev', { warnThreshold: 0.8 });
    expect(r.status).toBe('warn');
    expect(r.findings.map((f) => f.name)).toEqual(['DailyApiRequests']);
  });

  it('returns ok when all limits have headroom', async () => {
    execa.mockResolvedValueOnce({ stdout: JSON.stringify({ result: [{ name: 'X', max: 100, remaining: 90 }] }) });
    const r = await checkLimits('dev');
    expect(r.status).toBe('ok');
  });

  it('returns error status when sf org list limits throws', async () => {
    execa.mockRejectedValueOnce(new Error('auth failure'));
    const r = await checkLimits('dev');
    expect(r.status).toBe('error');
    expect(r.summary).toMatch(/auth failure/);
  });

  it('prefers the structured sf error message over the opaque execa error', async () => {
    const err = new Error('Command failed with exit code 1: sf org list limits');
    err.stdout = JSON.stringify({ status: 1, message: 'No authorization information found for dev.' });
    execa.mockRejectedValueOnce(err);
    const r = await checkLimits('dev');
    expect(r.status).toBe('error');
    expect(r.summary).toMatch(/No authorization information found for dev\./);
    expect(r.summary).not.toMatch(/Command failed with exit code/);
  });

  it('falls back to the structured message on stderr when stdout is empty', async () => {
    const err = new Error('Command failed with exit code 1: sf org list limits');
    err.stdout = '';
    err.stderr = JSON.stringify({ status: 1, message: 'No authorization information found for dev.' });
    execa.mockRejectedValueOnce(err);
    const r = await checkLimits('dev');
    expect(r.status).toBe('error');
    expect(r.summary).toMatch(/No authorization information found for dev\./);
    expect(r.summary).not.toMatch(/Command failed with exit code/);
  });

  it('reports elastic async Apex (Beta) and warns in the overflow band', async () => {
    execa.mockResolvedValueOnce({
      stdout: JSON.stringify({
        result: [
          { name: 'DailyAsyncApexExecutions', max: 250000, remaining: 250000 },
          { name: 'DailyAsyncApexProcessed', max: 500000, remaining: 200000 },
          { name: 'DailyAsyncApexElasticExecutions', max: 250000, remaining: 250000 },
        ],
      }),
    });
    const r = await checkLimits('dev', { warnThreshold: 0.75 });
    expect(r.status).toBe('warn');
    expect(r.summary).toMatch(/elastic overflow band/);
    const elastic = r.findings.find((f) => f.name === 'DailyAsyncApexElastic (Beta)');
    expect(elastic).toMatchObject({ used: 300000, standardLimit: 250000, elasticLimit: 250000, overflow: true });
  });

  it('reports elastic async informationally (ok) when usage is within the standard limit', async () => {
    execa.mockResolvedValueOnce({
      stdout: JSON.stringify({
        result: [
          { name: 'DailyAsyncApexExecutions', max: 250000, remaining: 240000 },
          { name: 'DailyAsyncApexProcessed', max: 500000, remaining: 490000 },
          { name: 'DailyAsyncApexElasticExecutions', max: 250000, remaining: 250000 },
        ],
      }),
    });
    const r = await checkLimits('dev', { warnThreshold: 0.75 });
    expect(r.status).toBe('ok');
    const elastic = r.findings.find((f) => f.name === 'DailyAsyncApexElastic (Beta)');
    expect(elastic).toMatchObject({ used: 10000, overflow: false });
    expect(r.summary).not.toMatch(/overflow/);
  });

  it('silently skips elastic reporting when the org lacks the elastic keys', async () => {
    execa.mockResolvedValueOnce({
      stdout: JSON.stringify({ result: [{ name: 'DailyAsyncApexExecutions', max: 250000, remaining: 240000 }] }),
    });
    const r = await checkLimits('dev', { warnThreshold: 0.75 });
    expect(r.status).toBe('ok');
    expect(r.findings.some((f) => f.name === 'DailyAsyncApexElastic (Beta)')).toBe(false);
  });
});

describe('checkErrors', () => {
  it('reports failed async Apex jobs as fail status', async () => {
    query.mockResolvedValueOnce([
      { JobType: 'BatchApex', ApexClass: { Name: 'NightlyJob' }, NumberOfErrors: 3, ExtendedStatus: 'err', CompletedDate: '2026-06-20T00:00:00Z' },
    ]);
    const r = await checkErrors('dev', { lookbackDays: 7 });
    expect(r.status).toBe('fail');
    expect(r.findings[0].job).toBe('NightlyJob');
  });

  it('returns ok when there are no failures', async () => {
    query.mockResolvedValueOnce([]);
    const r = await checkErrors('dev');
    expect(r.status).toBe('ok');
  });
});

describe('checkHealth', () => {
  it('warns when score is below the floor', async () => {
    query.mockResolvedValueOnce([{ Score: 62.4 }]);
    const r = await checkHealth('dev', { minScore: 80 });
    expect(r.status).toBe('warn');
    expect(r.findings[0]).toEqual({ score: 62, floor: 80 });
  });

  it('is ok when score meets the floor', async () => {
    query.mockResolvedValueOnce([{ Score: 91 }]);
    const r = await checkHealth('dev', { minScore: 80 });
    expect(r.status).toBe('ok');
  });

  it('warns when the score is unavailable (no rows)', async () => {
    query.mockResolvedValueOnce([]);
    const r = await checkHealth('dev');
    expect(r.status).toBe('warn');
    expect(r.summary).toMatch(/unavailable/);
  });
});

describe('checkOrgInfo', () => {
  it('is ok for a sandbox with no trial', async () => {
    query.mockResolvedValueOnce([
      { Name: 'Acme', InstanceName: 'NA123', OrganizationType: 'Developer Edition', IsSandbox: true, TrialExpirationDate: null },
    ]);
    const r = await checkOrgInfo('dev');
    expect(r.status).toBe('ok');
    expect(r.findings[0].instance).toBe('NA123');
  });

  it('warns when the trial expires within the window', async () => {
    const soon = new Date(Date.now() + 3 * 24 * 60 * 60 * 1000).toISOString();
    query.mockResolvedValueOnce([
      { Name: 'Acme', InstanceName: 'NA1', OrganizationType: 'Trial', IsSandbox: false, TrialExpirationDate: soon },
    ]);
    const r = await checkOrgInfo('dev', { trialWarnDays: 14 });
    expect(r.status).toBe('warn');
    expect(r.summary).toMatch(/Trial\/expiration/);
  });

  it('warns when no Organization record is returned', async () => {
    query.mockResolvedValueOnce([]);
    const r = await checkOrgInfo('dev');
    expect(r.status).toBe('warn');
  });

  it('reports the release version from the REST version list (GA instance)', async () => {
    const ga = expectedGaApiVersion();
    query.mockResolvedValueOnce([
      { Name: 'Acme', InstanceName: 'NA123', OrganizationType: 'Enterprise Edition', IsSandbox: false, TrialExpirationDate: null },
    ]);
    execa.mockResolvedValueOnce({
      stdout: JSON.stringify([
        { label: 'Older Release', version: `${ga - 1}.0`, url: `/services/data/v${ga - 1}.0` },
        { label: "Current Release", version: `${ga}.0`, url: `/services/data/v${ga}.0` },
      ]),
    });
    const r = await checkOrgInfo('dev');
    expect(r.status).toBe('ok');
    expect(r.findings[0]).toMatchObject({ release: 'Current Release', releaseApiVersion: ga, preview: false });
    expect(r.summary).toContain('Current Release');
    expect(r.summary).not.toContain('preview');
    expect(execa).toHaveBeenCalledWith(
      'sf',
      ['api', 'request', 'rest', '/services/data', '--target-org', 'dev'],
      expect.objectContaining({ env: expect.objectContaining({ NO_COLOR: '1' }) }),
    );
  });

  it('marks a preview instance when the max API version is ahead of GA', async () => {
    const ga = expectedGaApiVersion();
    query.mockResolvedValueOnce([
      { Name: 'Acme', InstanceName: 'CS42', OrganizationType: 'Enterprise Edition', IsSandbox: true, TrialExpirationDate: null },
    ]);
    execa.mockResolvedValueOnce({
      stdout: JSON.stringify([{ label: 'Next Release', version: `${ga + 1}.0`, url: `/services/data/v${ga + 1}.0` }]),
    });
    const r = await checkOrgInfo('dev');
    expect(r.status).toBe('ok');
    expect(r.findings[0]).toMatchObject({ release: 'Next Release', preview: true });
    expect(r.summary).toContain('(preview instance)');
  });

  it('U119: labels a production org ahead of the calendar as on the new release, not a preview', async () => {
    const ga = expectedGaApiVersion();
    query.mockResolvedValueOnce([
      { Name: 'Acme', InstanceName: 'NA1', OrganizationType: 'Enterprise Edition', IsSandbox: false, TrialExpirationDate: null },
    ]);
    execa.mockResolvedValueOnce({
      stdout: JSON.stringify([{ label: 'Next Release', version: `${ga + 1}.0`, url: `/services/data/v${ga + 1}.0` }]),
    });
    const r = await checkOrgInfo('dev');
    expect(r.findings[0]).toMatchObject({ release: 'Next Release', preview: false, aheadOfCalendar: true });
    expect(r.summary).not.toContain('preview');
    expect(r.summary).toContain('(new release, ahead of the calendar)');
  });

  it('degrades gracefully (no release info, still ok) when the version list is unavailable', async () => {
    query.mockResolvedValueOnce([
      { Name: 'Acme', InstanceName: 'NA1', OrganizationType: 'Enterprise Edition', IsSandbox: false, TrialExpirationDate: null },
    ]);
    execa.mockRejectedValueOnce(new Error('Unknown command "api"'));
    const r = await checkOrgInfo('dev');
    expect(r.status).toBe('ok');
    expect(r.findings[0]).toMatchObject({ release: null, preview: null });
    expect(r.summary).not.toContain('preview');
  });
});

describe('expectedGaApiVersion', () => {
  it('follows the three-releases-a-year cadence anchored at Spring 23 = v57', () => {
    expect(expectedGaApiVersion(new Date(Date.UTC(2023, 2, 1)))).toBe(57);
    expect(expectedGaApiVersion(new Date(Date.UTC(2026, 6, 4)))).toBe(67);
    expect(expectedGaApiVersion(new Date(Date.UTC(2026, 10, 1)))).toBe(68);
    expect(expectedGaApiVersion(new Date(Date.UTC(2027, 0, 15)))).toBe(68);
  });
});

describe('checkDeployHistory', () => {
  it('fails when the most recent deployment failed', async () => {
    query.mockResolvedValueOnce([
      { Status: 'Failed', CompletedDate: '2026-06-20T00:00:00Z', NumberComponentErrors: 2, CreatedBy: { Name: 'Dev' } },
      { Status: 'Succeeded', CompletedDate: '2026-06-19T00:00:00Z', NumberComponentErrors: 0 },
    ]);
    const r = await checkDeployHistory('dev', { lookback: 20 });
    expect(r.status).toBe('fail');
    expect(r.findings.length).toBeGreaterThan(0);
  });

  it('warns when an older deployment failed but the latest succeeded', async () => {
    query.mockResolvedValueOnce([
      { Status: 'Succeeded', CompletedDate: '2026-06-20T00:00:00Z', NumberComponentErrors: 0 },
      { Status: 'Failed', CompletedDate: '2026-06-19T00:00:00Z', NumberComponentErrors: 1 },
    ]);
    const r = await checkDeployHistory('dev');
    expect(r.status).toBe('warn');
  });

  it('a lookback that is not a number never becomes part of the query', async () => {
    const r = await checkDeployHistory('dev', { lookback: 'x OFFSET 1' });
    expect(r.summary).toMatch(/must be a number/);
    query.mockResolvedValueOnce([]);
    await checkDeployHistory('dev', { lookback: '20 OFFSET 1' });
    expect(query).toHaveBeenCalledTimes(1);
    expect(query.mock.calls[0][1]).toMatch(/LIMIT 20$/);
  });

  it('is ok with no deployments', async () => {
    query.mockResolvedValueOnce([]);
    const r = await checkDeployHistory('dev');
    expect(r.status).toBe('ok');
  });

  it('degrades to warn (not error) when DeployRequest is rejected', async () => {
    query.mockRejectedValueOnce(new Error('DeployRequest requires a filter'));
    const r = await checkDeployHistory('dev');
    expect(r.status).toBe('warn');
    expect(r.summary).toMatch(/unavailable/);
  });
});

describe('checkDeprecatedApi', () => {
  const FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', 'sf-2.161.16');
  const fixture = (name) => fs.readFileSync(path.join(FIXTURES, name), 'utf8');
  const LOG = fixture('api-request-rest-apitotalusage-log.json');
  const CURRENT = '"EVENT_TYPE","API_VERSION"\n"ApiTotalUsage","66.0"\n';
  const logWith = (csv) => JSON.stringify({ status: 0, result: { statusCode: 200, headers: { 'content-type': 'text/csv' }, body: csv }, warnings: [] });

  const NOW = Date.UTC(2026, 11, 18, 15, 0, 0);
  const day = (n) => new Date(NOW - n * 24 * 3600 * 1000).toISOString().slice(0, 10);
  const elf = (id, { daysAgo = 1, interval = 'Daily', bytes = 2048, hour = 0 } = {}) => ({
    Id: id,
    LogDate: `${day(daysAgo)}T${String(hour).padStart(2, '0')}:00:00.000+0000`,
    Interval: interval,
    LogFileLength: bytes,
  });
  const id = (n) => `0AT${String(n).padStart(15, '0')}`;
  const week = (days = 7) => Array.from({ length: days }, (_, i) => elf(id(i + 1), { daysAgo: i + 1 }));

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
  });
  afterEach(() => vi.useRealTimers());

  it('U113: the download command is a core sf command (no plugin install on first use)', () => {
    const ids = new Set(JSON.parse(fixture('commands.json')).map((c) => c.id));
    expect(ids.has('api:request:rest')).toBe(true);
  });

  it('U113: downloads each ApiTotalUsage log and warns only for calls on API 30.0 and below or 31.0-40.0', async () => {
    query.mockResolvedValueOnce([elf('0AT000000000001AAA')]);
    execa.mockResolvedValueOnce({ exitCode: 0, stdout: LOG, stderr: '' });

    const r = await checkDeprecatedApi('dev', { lookbackDays: 7 });

    const [cmd, argv] = execa.mock.calls[0];
    expect(cmd).toBe('sf');
    expect(argv.slice(0, 3)).toEqual(['api', 'request', 'rest']);
    expect(argv[3]).toMatch(/^\/services\/data\/v\d+\.0\/sobjects\/EventLogFile\/0AT000000000001AAA\/LogFile$/);
    expect(argv).toEqual(expect.arrayContaining(['--target-org', 'dev', '--json']));

    expect(r.status).toBe('warn');
    expect(r.findings.map((f) => [f.version, f.calls, f.band])).toEqual([
      ['29.0', 2, 'retired'],
      ['30.0', 1, 'retired'],
      ['36.0', 1, 'deprecated'],
      ['40.0', 1, 'deprecated'],
    ]);
    expect(r.findings[0].name).toMatch(/API 29\.0: 2 call/);
    expect(r.summary).toMatch(/5 of 9 API call\(s\)/);
    expect(r.summary).toMatch(/3 on API 30\.0 and below \(retired\)/);
    expect(r.summary).toMatch(/2 on API 31\.0-40\.0 \(deprecated\)/);
  });

  it('U113: is ok when a log for every day of the window holds only current API versions', async () => {
    query.mockResolvedValueOnce(week());
    execa.mockResolvedValue({ exitCode: 0, stdout: logWith(CURRENT), stderr: '' });
    const r = await checkDeprecatedApi('dev', { lookbackDays: 7 });
    expect(execa).toHaveBeenCalledTimes(7);
    expect(r.status).toBe('ok');
    expect(r.findings).toEqual([]);
    expect(r.summary).toMatch(/7 API call\(s\) in 7 log file\(s\) covering 7 of the last 7 days.*none on a retired or deprecated/);
  });

  it('U113: asks Salesforce for daily logs only, and reads only those', async () => {
    query.mockResolvedValueOnce([elf(id(1), { interval: 'Hourly' }), elf(id(2))]);
    execa.mockResolvedValueOnce({ exitCode: 0, stdout: LOG, stderr: '' });
    const r = await checkDeprecatedApi('dev');
    const [, soql, opts] = query.mock.calls[0];
    expect(soql).toMatch(/EventType = 'ApiTotalUsage'/);
    expect(soql).toMatch(/Interval = 'Daily'/);
    expect(soql).toMatch(/LogDate >= 2026-12-11T00:00:00Z/);
    expect(opts).toMatchObject({ strict: true });
    expect(query).toHaveBeenCalledTimes(1);
    expect(execa).toHaveBeenCalledTimes(1);
    expect(execa.mock.calls[0][1][3]).toMatch(new RegExp(id(2)));
    expect(r.findings.reduce((n, f) => n + f.calls, 0)).toBe(5);
  });

  it('U113: falls back to the other intervals when the org has no daily logs', async () => {
    query.mockResolvedValueOnce([]).mockResolvedValueOnce([elf(id(1), { interval: 'Hourly', hour: 3 })]);
    execa.mockResolvedValueOnce({ exitCode: 0, stdout: LOG, stderr: '' });
    const r = await checkDeprecatedApi('dev');
    expect(query).toHaveBeenCalledTimes(2);
    expect(query.mock.calls[1][1]).not.toMatch(/Interval =/);
    expect(query.mock.calls[1][2]).toMatchObject({ strict: true });
    expect(r.findings.reduce((n, f) => n + f.calls, 0)).toBe(5);
  });

  it('U113: a day of the window with no log is not a warning; the summary says how many days were read', async () => {
    query.mockResolvedValueOnce([elf(id(1), { daysAgo: 1 }), elf(id(2), { daysAgo: 2 })]);
    execa.mockResolvedValue({ exitCode: 0, stdout: logWith(CURRENT), stderr: '' });
    const r = await checkDeprecatedApi('dev', { lookbackDays: 7 });
    expect(r.status).toBe('ok');
    expect(r.findings).toEqual([]);
    expect(r.summary).toMatch(/2 API call\(s\) in 2 log file\(s\) covering 2 of the last 7 days, none on a retired or deprecated version/);
    expect(r.summary).toMatch(/no log exists for the other 5 day\(s\)/);
    expect(r.summary).toContain(day(7));
    expect(r.summary).not.toMatch(/not fully read|could not/);
  });

  it('U113: one daily log out of seven with current versions only is ok (an org without Event Monitoring keeps one day)', async () => {
    query.mockResolvedValueOnce([elf(id(1), { daysAgo: 1 })]);
    execa.mockResolvedValue({ exitCode: 0, stdout: logWith(CURRENT), stderr: '' });
    const r = await checkDeprecatedApi('dev');
    expect(execa).toHaveBeenCalledTimes(1);
    expect(r.status).toBe('ok');
    expect(r.findings).toEqual([]);
    expect(r.summary).toMatch(/covering 1 of the last 7 days/);
    expect(r.summary).toMatch(/none on a retired or deprecated version/);
    expect(r.summary).toMatch(/no log exists for the other 6 day\(s\)/);
    expect(r.summary).toMatch(/normal/);
    expect(r.summary).not.toMatch(/not fully read|could not/);
  });

  it('U113: yesterday missing or a weekend without API calls is ok when every log that exists is clean', async () => {
    for (const present of [[2, 3, 4, 5, 6, 7], [1, 2, 3, 6, 7]]) {
      vi.clearAllMocks();
      query.mockResolvedValueOnce(present.map((n) => elf(id(n), { daysAgo: n })));
      execa.mockResolvedValue({ exitCode: 0, stdout: logWith(CURRENT), stderr: '' });
      const r = await checkDeprecatedApi('dev', { lookbackDays: 7 });
      expect(r.status).toBe('ok');
      expect(r.summary).toMatch(new RegExp(`covering ${present.length} of the last 7 days`));
    }
  });

  it('U113: a retired call in the one log that exists still warns, and the summary still says 1 of 7 days', async () => {
    query.mockResolvedValueOnce([elf(id(1), { daysAgo: 1 })]);
    execa.mockResolvedValueOnce({ exitCode: 0, stdout: LOG, stderr: '' });
    const r = await checkDeprecatedApi('dev');
    expect(r.status).toBe('warn');
    expect(r.summary).toMatch(/5 of 9 API call\(s\) in 1 log file\(s\) covering 1 of the last 7 days/);
  });

  it('U113: a log that exists but cannot be read warns even when the other days have no log', async () => {
    query.mockResolvedValueOnce([elf(id(1), { daysAgo: 1 }), elf(id(2), { daysAgo: 2 })]);
    execa
      .mockResolvedValueOnce({ exitCode: 0, stdout: logWith(CURRENT), stderr: '' })
      .mockResolvedValueOnce({ exitCode: 2, stdout: fixture('api-request-rest-no-org.json'), stderr: '' });
    const r = await checkDeprecatedApi('dev');
    expect(r.status).toBe('warn');
    expect(r.summary).toMatch(/not fully read/);
    expect(r.summary).toMatch(/covering 1 of the last 7 days/);
    expect(r.summary).toMatch(/1 of 2 log file\(s\) could not be read/);
  });

  it('U113: warns when the row limit is reached instead of calling the window read', async () => {
    query.mockResolvedValueOnce(Array.from({ length: 50 }, (_, i) => elf(id(i + 1), { daysAgo: i + 1 })));
    execa.mockResolvedValue({ exitCode: 0, stdout: logWith(CURRENT), stderr: '' });
    const r = await checkDeprecatedApi('dev', { lookbackDays: 60 });
    expect(query.mock.calls[0][1]).toMatch(/LIMIT 50/);
    expect(r.status).toBe('warn');
    expect(r.summary).toMatch(/50-log limit/);
    expect(r.summary).toMatch(/covering 50 of the last 60 days/);
    expect(r.summary).not.toMatch(/no log exists/);
  });

  it('U113: a LogDate that cannot be parsed warns and names the log instead of throwing', async () => {
    for (const bad of ['not-a-date', '', null, undefined, 20261217]) {
      vi.clearAllMocks();
      query.mockResolvedValueOnce([{ ...elf('0AT00000000000BAAA'), LogDate: bad }, ...week()]);
      execa.mockResolvedValue({ exitCode: 0, stdout: logWith(CURRENT), stderr: '' });
      const r = await checkDeprecatedApi('dev', { lookbackDays: 7 });
      expect(r.status).toBe('warn');
      expect(r.summary).toContain('0AT00000000000BAAA');
      expect(r.summary).toMatch(/LogDate/);
      expect(execa).toHaveBeenCalledTimes(8);
      expect(r.summary).toMatch(/8 API call\(s\) in 8 log file\(s\) covering 7 of the last 7 days/);
    }
  });

  it('U114: reports the log history that was really there, next to the 7 days it asked for', async () => {
    query.mockResolvedValueOnce([elf(id(1), { daysAgo: 1 }), elf(id(2), { daysAgo: 2 })]);
    execa.mockResolvedValue({ exitCode: 0, stdout: logWith(CURRENT), stderr: '' });
    const r = await checkDeprecatedApi('dev');
    expect(r.history).toEqual({
      requested: { days: 7, from: day(7), to: day(1) },
      available: { daysWithLog: 2, oldestLogDate: day(2), newestLogDate: day(1) },
      daysRead: 2,
      daysWithoutLog: [day(7), day(6), day(5), day(4), day(3)],
      complete: false,
    });
    expect(r.summary).toContain(`log history available: ${day(2)} to ${day(1)} (2 day(s)), of the 7 days asked for (${day(7)} to ${day(1)})`);
    expect(r.status).toBe('ok');
  });

  it('U114: says the whole window was there only when every day has a log that was read', async () => {
    query.mockResolvedValueOnce(week());
    execa.mockResolvedValue({ exitCode: 0, stdout: logWith(CURRENT), stderr: '' });
    const r = await checkDeprecatedApi('dev', { lookbackDays: 7 });
    expect(r.history).toMatchObject({ available: { daysWithLog: 7, oldestLogDate: day(7), newestLogDate: day(1) }, daysRead: 7, complete: true });
  });

  it('U114: a log that exists but was not read counts as available, not as read', async () => {
    query.mockResolvedValueOnce([elf(id(1), { daysAgo: 1 })]);
    execa.mockResolvedValueOnce({ exitCode: 2, stdout: fixture('api-request-rest-no-org.json'), stderr: '' });
    const r = await checkDeprecatedApi('dev');
    expect(r.history).toMatchObject({ available: { daysWithLog: 1 }, daysRead: 0, complete: false });
    expect(r.status).toBe('warn');
  });

  it('U114: with no log at all it says so, and names the setting that turns log files on', async () => {
    query.mockResolvedValue([]);
    const r = await checkDeprecatedApi('dev');
    expect(r.history).toMatchObject({ requested: { days: 7 }, available: { daysWithLog: 0, oldestLogDate: null, newestLogDate: null }, daysRead: 0, complete: false });
    expect(r.summary).toMatch(/log history available: none, of the 7 days asked for/);
    expect(r.summary).toMatch(/Generate Event Log Files/);
  });

  it('U114: sample logs from 2021 are not log history of the last 7 days', async () => {
    const sample = { ...elf(id(9)), LogDate: '2021-11-15T00:00:00.000+0000' };
    query.mockResolvedValueOnce([sample]).mockResolvedValueOnce([sample]);
    const r = await checkDeprecatedApi('dev');
    expect(r.history).toMatchObject({ available: { daysWithLog: 0, oldestLogDate: null }, daysRead: 0, complete: false });
    expect(r.summary).toMatch(/^Nothing was read/);
  });

  it('U114: when the logs cannot be listed the history is unknown, not empty, and the reason is not a licence claim', async () => {
    query.mockRejectedValueOnce(new Error("sObject type 'EventLogFile' is not supported."));
    const r = await checkDeprecatedApi('dev');
    expect(r.status).toBe('warn');
    expect(r.history).toMatchObject({ requested: { days: 7 }, available: null, complete: false });
    expect(r.summary).toMatch(/log history available: unknown/);
    expect(r.summary).toMatch(/View Event Log Files/);
    expect(r.summary).not.toMatch(/requires API\/Event Monitoring/);
  });

  it('U114: the row limit is not read as "no older log exists"', async () => {
    query.mockResolvedValueOnce(Array.from({ length: 50 }, (_, i) => elf(id(i + 1), { daysAgo: i + 1 })));
    execa.mockResolvedValue({ exitCode: 0, stdout: logWith(CURRENT), stderr: '' });
    const r = await checkDeprecatedApi('dev', { lookbackDays: 60 });
    expect(r.history).toMatchObject({ available: { daysWithLog: 50 }, daysWithoutLog: null, complete: false });
  });

  it('U113: a retired call in a log whose LogDate cannot be parsed is still reported', async () => {
    query.mockResolvedValueOnce([{ ...elf('0AT00000000000BAAA'), LogDate: 'not-a-date' }]);
    execa.mockResolvedValueOnce({ exitCode: 0, stdout: LOG, stderr: '' });
    const r = await checkDeprecatedApi('dev');
    expect(r.status).toBe('warn');
    expect(r.findings.map((f) => f.version)).toEqual(['29.0', '30.0', '36.0', '40.0']);
    expect(r.summary).toContain('0AT00000000000BAAA');
  });

  it('U113: a LogDate that cannot be parsed does not lose the other monitor checks', async () => {
    query.mockImplementation(async (_org, soql) =>
      /FROM EventLogFile/.test(soql) ? [{ ...elf('0AT00000000000BAAA'), LogDate: 'not-a-date' }] : []);
    execa.mockResolvedValue({ exitCode: 0, stdout: logWith(CURRENT), stderr: '' });
    const snap = await runMonitor('dev', {}, { checks: ['deprecated-api', 'flow-errors'] });
    expect(snap.checks.map((c) => [c.id, c.status])).toEqual([['deprecated-api', 'warn'], ['flow-errors', 'ok']]);
  });

  it('U113: an unexpected failure inside the check is an error result, never a thrown exception', async () => {
    query.mockResolvedValueOnce([null]);
    const r = await checkDeprecatedApi('dev');
    expect(r).toMatchObject({ id: 'deprecated-api', status: 'error', findings: [] });
    expect(r.summary).toMatch(/^Check failed: /);
  });

  it('U113: an unreadable query result is not "no logs"', async () => {
    query.mockRejectedValueOnce(Object.assign(new Error('sf data query printed no readable result'), { code: 'SFDT_QUERY_UNREADABLE' }));
    const r = await checkDeprecatedApi('dev');
    expect(r.status).toBe('warn');
    expect(r.summary).not.toMatch(/No API Total Usage logs/);
    expect(r.summary).toMatch(/could not read the EventLogFile query result/);
  });

  it('U113: skips a log too large to read safely and names it', async () => {
    query.mockResolvedValueOnce([
      elf(id(1), { daysAgo: 1, bytes: 90 * 1024 * 1024 }),
      ...week().slice(1),
    ]);
    execa.mockResolvedValue({ exitCode: 0, stdout: logWith(CURRENT), stderr: '' });
    const r = await checkDeprecatedApi('dev');
    expect(execa).toHaveBeenCalledTimes(6);
    expect(execa.mock.calls.some(([, argv]) => argv[3].includes(id(1)))).toBe(false);
    expect(r.status).toBe('warn');
    expect(r.summary).toMatch(/could not be read/);
    expect(r.summary).toContain(id(1));
    expect(r.summary).toMatch(/90\.0 MB/);
  });

  it('U113: a redirect or an HTML page instead of the log is reported as could not be read', async () => {
    for (const result of [
      { statusCode: 302, headers: { location: 'https://login.example.invalid/' }, body: '' },
      { statusCode: 200, headers: { 'content-type': 'text/html;charset=UTF-8' }, body: '<!DOCTYPE html><html><body>Sign in</body></html>' },
      { statusCode: 200, headers: {}, body: '<html><head><title>Error</title></head></html>' },
    ]) {
      vi.clearAllMocks();
      query.mockResolvedValueOnce([elf(id(1))]);
      execa.mockResolvedValueOnce({ exitCode: 0, stdout: JSON.stringify({ status: 0, result, warnings: [] }), stderr: '' });
      const r = await checkDeprecatedApi('dev');
      expect(r.status).toBe('warn');
      expect(r.summary).toMatch(/could not be read/);
      expect(r.summary).not.toMatch(/no API_VERSION column/);
      expect(r.summary).not.toMatch(/Sign in|login\.example/);
    }
  });

  it('U113: never reports ok when a log cannot be downloaded', async () => {
    query.mockResolvedValueOnce([elf(id(1))]);
    execa.mockResolvedValueOnce({ exitCode: 2, stdout: fixture('api-request-rest-no-org.json'), stderr: '' });
    const r = await checkDeprecatedApi('dev');
    expect(r.status).toBe('warn');
    expect(r.summary).toMatch(/1 of 1 log file\(s\) could not be read/);
    expect(r.summary).toMatch(/No authorization information found/);
  });

  it('U113: never reports ok when the download returns an HTTP error', async () => {
    query.mockResolvedValueOnce([elf(id(1))]);
    execa.mockResolvedValueOnce({
      exitCode: 1,
      stdout: JSON.stringify({ status: 1, result: { statusCode: 403, headers: {}, body: [{ errorCode: 'INSUFFICIENT_ACCESS', message: 'No access' }] }, warnings: [] }),
      stderr: '',
    });
    const r = await checkDeprecatedApi('dev');
    expect(r.status).toBe('warn');
    expect(r.summary).toMatch(/could not be read.*HTTP 403/);
  });

  it('U113: warns when a log has no API_VERSION column instead of calling it clean', async () => {
    query.mockResolvedValueOnce([elf(id(1))]);
    execa.mockResolvedValueOnce({ exitCode: 0, stdout: logWith('"EVENT_TYPE","URI"\n"ApiTotalUsage","/x"\n'), stderr: '' });
    const r = await checkDeprecatedApi('dev');
    expect(r.status).toBe('warn');
    expect(r.summary).toMatch(/no API_VERSION column/);
  });

  it('U113: with no log at all it is ok, says nothing was read and does not claim there is no legacy traffic', async () => {
    query.mockResolvedValue([]);
    const r = await checkDeprecatedApi('dev');
    expect(query).toHaveBeenCalledTimes(2);
    expect(execa).not.toHaveBeenCalled();
    expect(r.status).toBe('ok');
    expect(r.findings).toEqual([]);
    expect(r.summary).toMatch(/nothing was read/i);
    expect(r.summary).toMatch(/covering 0 of the last 7 days/);
    expect(r.summary).toMatch(/normal/);
    expect(r.summary).toMatch(/not a finding that no call used a retired or deprecated version/);
    expect(r.summary).not.toMatch(/^No API Total Usage logs in the last 7 days$/);
  });

  it('U113: a lookback of one day with no log yet says 0 of the last 1 days', async () => {
    query.mockResolvedValue([]);
    const r = await checkDeprecatedApi('dev', { lookbackDays: 1 });
    expect(r.status).toBe('ok');
    expect(r.summary).toMatch(/covering 0 of the last 1 days/);
  });

  it('degrades to warn (not error) when EventLogFile is inaccessible', async () => {
    query.mockRejectedValueOnce(new Error('No such column EventLogFile'));
    const r = await checkDeprecatedApi('dev');
    expect(r.status).toBe('warn');
    expect(r.summary).toMatch(/unavailable/);
  });
});

describe('checkFlowErrors', () => {
  it('warns when there are paused interviews', async () => {
    query.mockResolvedValueOnce([
      { InterviewLabel: 'Onboarding 123', CurrentElement: 'Wait_1', CreatedDate: '2026-06-01T00:00:00Z' },
    ]);
    const r = await checkFlowErrors('dev');
    expect(r.status).toBe('warn');
    expect(r.findings[0].name).toBe('Onboarding 123');
  });

  it('is ok with no paused interviews', async () => {
    query.mockResolvedValueOnce([]);
    const r = await checkFlowErrors('dev');
    expect(r.status).toBe('ok');
  });

  it('degrades to warn (not error) when FlowInterview is rejected', async () => {
    query.mockRejectedValueOnce(new Error('No such column InterviewStatus'));
    const r = await checkFlowErrors('dev');
    expect(r.status).toBe('warn');
    expect(r.summary).toMatch(/unavailable/);
  });
});

describe('runBackup', () => {
  let projectRoot;
  let config;
  beforeEach(() => {
    projectRoot = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sfdt-run-backup-')));
    config = { _projectRoot: projectRoot, monitoring: { backupDir: 'backups' } };
  });
  afterEach(() => fs.rmSync(projectRoot, { recursive: true, force: true }));

  /** A retrieve that leaves `files` in the output directory and returns `outcome`. */
  const retrieveLeaving = (files, outcome) =>
    parallelRetrieve.mockImplementationOnce(async (_inventory, _config, { outputDir }) => {
      for (const rel of files) {
        fs.mkdirSync(path.dirname(path.join(outputDir, rel)), { recursive: true });
        fs.writeFileSync(path.join(outputDir, rel), rel);
      }
      return outcome;
    });
  const inventoryOf = (...names) => fetchOrgInventory.mockResolvedValueOnce(new Map([['ApexClass', new Set(names)]]));

  it('retrieves the full inventory into a timestamped dir', async () => {
    inventoryOf('A');
    retrieveLeaving(['classes/A.cls', 'classes/A.cls-meta.xml'], { retrieved: 1, total: 1, errors: [] });
    const r = await runBackup('dev', config);
    expect(r.status).toBe('ok');
    expect(r.outDir.startsWith(path.join(projectRoot, 'backups', 'dev-'))).toBe(true);
    expect(parallelRetrieve).toHaveBeenCalledWith(
      expect.any(Map),
      config,
      expect.objectContaining({ outputDir: r.outDir }),
    );
  });

  it('U115: the backup retrieve names the org it was asked to back up', async () => {
    inventoryOf('A');
    retrieveLeaving(['classes/A.cls'], { retrieved: 1, total: 1, errors: [] });
    await runBackup('named-org', config);
    expect(fetchOrgInventory).toHaveBeenCalledWith('named-org', config, expect.any(Object));
    expect(parallelRetrieve.mock.calls[0][2]).toMatchObject({ targetOrg: 'named-org' });
  });

  it('U115: the summary counts the components and the files that are really in the backup folder', async () => {
    inventoryOf('A', 'B');
    retrieveLeaving(['classes/A.cls', 'classes/A.cls-meta.xml', 'classes/B.cls'], { retrieved: 2, total: 2, errors: [] });
    const r = await runBackup('dev', config);
    expect(r.status).toBe('ok');
    expect(r).toMatchObject({ retrieved: 2, total: 2, files: 3 });
    expect(r.summary).toBe(`Backed up 2/2 component(s) (3 file(s)) to ${r.outDir}`);
  });

  describe('what the inventory could not list', () => {
    const inventoryWith = (unlisted) =>
      fetchOrgInventory.mockImplementationOnce(async (_org, _config, { onUnlisted }) => {
        onUnlisted({ types: [...unlisted.failed, ...unlisted.unlistable], total: 9, message: 'unused', ...unlisted });
        return new Map([['ApexClass', new Set(['A'])]]);
      });

    it('U100: a backup that could not list a type or a folder is not ok, and says which', async () => {
      inventoryWith({ failed: ['Layout'], unlistable: [], folders: [{ type: 'Report', folder: 'Sales' }] });
      retrieveLeaving(['classes/A.cls'], { retrieved: 1, total: 1, errors: [] });
      const r = await runBackup('dev', config);
      expect(r.status).toBe('warn');
      expect(r.summary).toMatch(/^Partial backup: 1 of 1 component\(s\) \(1 file\(s\)\) in /);
      expect(r.findings).toEqual([
        { batch: [], error: 'Not in the backup: could not list 1 metadata type(s) from dev: Layout; could not list 1 folder(s): Report in Sales' },
      ]);
    });

    it('U100: the summary of a partial backup names the type the org itself cannot list as well', async () => {
      inventoryWith({ failed: ['Layout'], unlistable: ['ContentWorkspace'], folders: [] });
      retrieveLeaving(['classes/A.cls'], { retrieved: 1, total: 1, errors: [] });
      const r = await runBackup('dev', config);
      expect(r.status).toBe('warn');
      expect(r.summary).toMatch(/^Partial backup: .*1 reason\(s\) reported; the org cannot list 1 metadata type\(s\): ContentWorkspace$/);
    });

    it('U100: a type the org itself cannot list does not make the backup partial, and the summary names it', async () => {
      inventoryWith({ failed: [], unlistable: ['ContentWorkspace'], folders: [] });
      retrieveLeaving(['classes/A.cls'], { retrieved: 1, total: 1, errors: [] });
      const r = await runBackup('dev', config);
      expect(r.status).toBe('ok');
      expect(r.summary).toBe(`Backed up 1/1 component(s) (1 file(s)) to ${r.outDir}; the org cannot list 1 metadata type(s): ContentWorkspace`);
    });
  });

  it('U117: the file count of a backup is what is in its folder, not the count the retrieve returned', async () => {
    inventoryOf('A', 'B');
    retrieveLeaving(['classes/A.cls', 'classes/B.cls'], { retrieved: 2, total: 2, errors: [], files: 40 });
    const r = await runBackup('dev', config);
    expect(r.files).toBe(2);
    expect(r.summary).toBe(`Backed up 2/2 component(s) (2 file(s)) to ${r.outDir}`);
    expect(fs.readdirSync(path.join(r.outDir, 'classes')).sort()).toEqual(['A.cls', 'B.cls']);
  });

  it('U117: a link in the backup folder is not counted as a file of the backup', async () => {
    inventoryOf('A');
    parallelRetrieve.mockImplementationOnce(async (_inventory, _config, { outputDir }) => {
      fs.mkdirSync(path.join(outputDir, 'classes'), { recursive: true });
      fs.writeFileSync(path.join(outputDir, 'classes', 'A.cls'), 'A');
      fs.symlinkSync(path.join(outputDir, 'classes', 'A.cls'), path.join(outputDir, 'classes', 'B.cls'));
      return { retrieved: 1, total: 1, errors: [] };
    });
    const r = await runBackup('dev', config);
    expect(r.files).toBe(1);
  });

  it('U117: a retrieve that reports files and leaves none is not a backup', async () => {
    inventoryOf('A');
    retrieveLeaving([], { retrieved: 1, total: 1, errors: [], files: 2 });
    const r = await runBackup('dev', config);
    expect(r.status).toBe('error');
    expect(r).toMatchObject({ files: 0, retrieved: 0 });
    expect(r.summary).toMatch(/^Nothing was backed up: the retrieve of 1 component\(s\) from dev left no file in /);
  });

  it('U115: a backup folder that holds no file is an error, whatever the retrieve counted', async () => {
    inventoryOf('A');
    retrieveLeaving([], { retrieved: 1, total: 1, errors: [] });
    const r = await runBackup('dev', config);
    expect(r.status).toBe('error');
    expect(r.summary).toMatch(/^Nothing was backed up/);
    expect(r.summary).not.toMatch(/Backed up 1\/1/);
    expect(r.files).toBe(0);
    expect(r.retrieved).toBe(0);
    expect(fs.existsSync(path.join(projectRoot, 'backups'))
      ? fs.readdirSync(path.join(projectRoot, 'backups'))
      : []).toEqual([]);
    expect(r.outDir).toBeUndefined();
  });

  it('an empty folder that a failed backup made does not stay', async () => {
    inventoryOf('A');
    let made;
    parallelRetrieve.mockImplementationOnce(async (_inventory, _config, { outputDir }) => {
      made = outputDir;
      fs.mkdirSync(path.join(outputDir, 'classes'), { recursive: true });
      return { retrieved: 0, total: 1, errors: [] };
    });
    await runBackup('dev', config);
    expect(made).toBeDefined();
    expect(fs.existsSync(made)).toBe(false);
  });

  it('U115: an empty backup carries the reasons the retrieve gave', async () => {
    inventoryOf('A');
    retrieveLeaving([], { retrieved: 0, total: 1, errors: [{ batch: ['ApexClass:A'], error: 'wrote no file\nsecond line' }] });
    const r = await runBackup('dev', config);
    expect(r.status).toBe('error');
    expect(r.summary).toMatch(/^Nothing was backed up/);
    expect(r.summary).toContain('wrote no file second line');
    expect(r.findings).toEqual([{ batch: ['ApexClass:A'], error: 'wrote no file second line' }]);
  });

  it('U115: fewer components than the inventory with no stated reason is not reported as backed up', async () => {
    inventoryOf('A', 'B');
    retrieveLeaving(['classes/A.cls'], { retrieved: 1, total: 2, errors: [] });
    const r = await runBackup('dev', config);
    expect(r.status).toBe('error');
    expect(r.summary).toMatch(/^Incomplete backup: 1 of 2 component\(s\)/);
    expect(r.summary).toMatch(/no reason/);
    expect(r.outDir).toBeTruthy();
  });

  it('U115: fewer components than the inventory with stated reasons is a partial backup, and says how much is missing', async () => {
    inventoryOf('A', 'B');
    retrieveLeaving(['classes/A.cls'], {
      retrieved: 1,
      total: 2,
      errors: [{ batch: ['ApexClass:B'], error: 'The Salesforce CLI reported no file for 1 of 2 component(s) in this batch: ApexClass:B.' }],
    });
    const r = await runBackup('dev', config);
    expect(r.status).toBe('warn');
    expect(r.summary).toMatch(/^Partial backup: 1 of 2 component\(s\) \(1 file\(s\)\)/);
    expect(r.summary).toMatch(/1 not confirmed in the backup, 1 reason\(s\) reported/);
    expect(r.findings).toHaveLength(1);
    expect(r.findings[0].error).toContain('ApexClass:B');
  });

  describe('Profile and PermissionSet files', () => {
    const inventory = () => new Map([['ApexClass', new Set(['A'])], ['Profile', new Set(['Admin', 'Standard'])]]);
    const allThree = ['ApexClass:A', 'Profile:Admin', 'Profile:Standard'];
    const batches = (extra = {}) =>
      retrieveLeaving(['classes/A.cls', 'profiles/Admin.profile-meta.xml', 'profiles/Standard.profile-meta.xml'], {
        retrieved: 3,
        total: 3,
        errors: [],
        successfulMembers: allThree,
        unknownTypes: [],
        ...extra,
      });

    it('U115: after the batches, the whole inventory is asked for once more, from the same org, for the files that describe access', async () => {
      const listed = inventory();
      fetchOrgInventory.mockResolvedValueOnce(listed);
      batches({ unknownTypes: ['ContentWorkspacePermission'] });
      completeAccessFiles.mockResolvedValueOnce({ complete: ['Profile:Admin', 'Profile:Standard'], problems: [] });

      const r = await runBackup('named-org', config);

      expect(completeAccessFiles).toHaveBeenCalledTimes(1);
      expect(completeAccessFiles).toHaveBeenCalledWith(listed, config, {
        targetOrg: 'named-org',
        cwd: projectRoot,
        outputDir: r.outDir,
        confirmed: allThree,
        unknownTypes: ['ContentWorkspacePermission'],
      });
      expect(r.status).toBe('ok');
      expect(r.summary).toBe(`Backed up 3/3 component(s) (3 file(s)) to ${r.outDir}`);
      expect(r.findings).toEqual([]);
    });

    it('U115: a backup whose Profile files hold only part of their access is never ok, even with a file for every component', async () => {
      fetchOrgInventory.mockResolvedValueOnce(inventory());
      batches();
      const problem = {
        batch: ['Profile:Admin', 'Profile:Standard'],
        error: 'Only part of the access is in the backup for 2 component(s) (Profile, PermissionSet and similar): the request failed',
      };
      completeAccessFiles.mockResolvedValueOnce({ complete: [], problems: [problem] });

      const r = await runBackup('dev', config);

      expect(r).toMatchObject({ retrieved: 3, total: 3, files: 3 });
      expect(r.status).toBe('warn');
      expect(r.summary).toBe(
        `Partial backup: 3 of 3 component(s) (3 file(s)) in ${r.outDir}; 0 not confirmed in the backup, 1 reason(s) reported; ` +
          '2 Profile or PermissionSet file(s) hold only part of their access',
      );
      expect(r.findings).toEqual([problem]);
    });

    it('U115: a failure of that request that is not reported as a problem still leaves the backup short of ok', async () => {
      fetchOrgInventory.mockResolvedValueOnce(inventory());
      batches();
      completeAccessFiles.mockRejectedValueOnce(new Error('EACCES: permission denied, mkdtemp'));

      const r = await runBackup('dev', config);

      expect(r.status).toBe('warn');
      expect(r.summary).toMatch(/2 Profile or PermissionSet file\(s\) hold only part of their access/);
      expect(r.findings).toHaveLength(1);
      expect(r.findings[0].batch).toEqual(['Profile:Admin', 'Profile:Standard']);
      expect(r.findings[0].error).toMatch(/^Only part of the access is in the backup/);
      expect(r.findings[0].error).toContain('EACCES');
    });

    it('U115: with no confirmed Profile or PermissionSet the request is not made', async () => {
      inventoryOf('A');
      retrieveLeaving(['classes/A.cls'], { retrieved: 1, total: 1, errors: [], successfulMembers: ['ApexClass:A'] });
      const r = await runBackup('dev', config);
      expect(r.status).toBe('ok');
      expect(completeAccessFiles).not.toHaveBeenCalled();
    });

    it('U115: when the batches left nothing in the folder the request is not made either', async () => {
      fetchOrgInventory.mockResolvedValueOnce(inventory());
      retrieveLeaving([], { retrieved: 0, total: 3, errors: [{ batch: allThree, error: 'wrote no file' }], successfulMembers: [] });
      const r = await runBackup('dev', config);
      expect(r.status).toBe('error');
      expect(completeAccessFiles).not.toHaveBeenCalled();
    });
  });

  it('U115: an org whose inventory lists nothing is not reported as backed up', async () => {
    fetchOrgInventory.mockResolvedValueOnce(new Map());
    parallelRetrieve.mockResolvedValueOnce({ retrieved: 0, total: 0, errors: [] });
    const r = await runBackup('dev', config);
    expect(r.status).toBe('error');
    expect(r.summary).toMatch(/^Nothing was backed up/);
    expect(r.summary).toMatch(/lists no component/);
  });

  it('U116: retrieves from the project root into the timestamped backup folder', async () => {
    inventoryOf('A');
    retrieveLeaving(['classes/A.cls'], { retrieved: 1, total: 1, errors: [] });
    const r = await runBackup('dev', config);
    const options = parallelRetrieve.mock.calls[0][2];
    expect(options.cwd).toBe(projectRoot);
    expect(options.outputDir).toBe(r.outDir);
    expect(path.relative(projectRoot, r.outDir)).toMatch(/^backups[\\/]dev-\d{4}-/);
  });

  it('U116: refuses a backup folder outside the project', async () => {
    const r = await runBackup('dev', { _projectRoot: '/project', monitoring: { backupDir: '/elsewhere/backups' } });
    expect(r.status).toBe('error');
    expect(r.summary).toMatch(/monitoring\.backupDir.*inside the project/);
    expect(fetchOrgInventory).not.toHaveBeenCalled();
    expect(parallelRetrieve).not.toHaveBeenCalled();
  });

  it('U116: refuses to back up when config loading refused monitoring.backupDir, instead of using the default folder', async () => {
    const r = await runBackup('dev', { _projectRoot: projectRoot, _refusedSettings: ['logDir', 'monitoring.backupDir'] });
    expect(r.status).toBe('error');
    expect(r.summary).toMatch(/monitoring\.backupDir/);
    expect(r.summary).toMatch(/refused/);
    expect(r.summary).toMatch(/inside the project/);
    expect(r.summary).toMatch(/"monitoring-backup"\.$/);
    expect(fetchOrgInventory).not.toHaveBeenCalled();
    expect(parallelRetrieve).not.toHaveBeenCalled();
    expect(fs.existsSync(path.join(projectRoot, 'monitoring-backup'))).toBe(false);
  });

  it('U116: another refused setting does not stop the backup', async () => {
    inventoryOf('A');
    retrieveLeaving(['classes/A.cls'], { retrieved: 1, total: 1, errors: [] });
    const r = await runBackup('dev', { ...config, _refusedSettings: ['manifestDir'] });
    expect(r.status).toBe('ok');
  });

  describe('a refusal with long paths in it', () => {
    const LONG = 'a-folder-with-a-long-name/'.repeat(12);

    it('U116: keeps its advice: a backup folder inside a package directory', async () => {
      const r = await runBackup('dev', {
        _projectRoot: projectRoot,
        packageDirectories: [{ path: 'force-app' }],
        monitoring: { backupDir: `force-app/${LONG}backups` },
      });
      expect(r.status).toBe('error');
      expect(r.summary).toMatch(/^Check failed: monitoring\.backupDir \("force-app\/a-folder/);
      expect(r.summary).toMatch(/is inside the package directory "force-app"/);
      expect(r.summary).toMatch(/Use a directory outside your package directories, such as "monitoring-backup"\.$/);
      expect(r.summary).not.toMatch(/[\r\n]/);
    });

    it('U116: keeps its advice: a backup folder outside the project', async () => {
      const r = await runBackup('dev', { _projectRoot: projectRoot, monitoring: { backupDir: `../${LONG}backups` } });
      expect(r.status).toBe('error');
      expect(r.summary).toMatch(/must be inside the project/);
      expect(r.summary).toMatch(/Use a path relative to the project root, such as "monitoring-backup"\.$/);
    });

    it('U116: keeps its advice: a backup folder below a symbolic link', async () => {
      fs.mkdirSync(path.join(projectRoot, 'real-backups', LONG), { recursive: true });
      fs.symlinkSync(path.join(projectRoot, 'real-backups'), path.join(projectRoot, 'linked'));
      const r = await runBackup('dev', { _projectRoot: projectRoot, monitoring: { backupDir: `linked/${LONG}backups` } });
      expect(r.status).toBe('error');
      expect(r.summary).toMatch(/symbolic link/);
      expect(r.summary).toMatch(/Use a real directory inside the project, such as "monitoring-backup"\.$/);
    });

    it('U116: a reason that is longer still is cut, with a mark, and the advice still follows it', async () => {
      const r = await runBackup('dev', {
        _projectRoot: projectRoot,
        packageDirectories: [{ path: 'force-app' }],
        monitoring: { backupDir: `force-app/${LONG.repeat(4)}backups` },
      });
      expect(r.status).toBe('error');
      expect(r.summary).toMatch(/… Use a directory outside your package directories, such as "monitoring-backup"\.$/);
      expect(r.summary.length).toBeLessThan(1000);
    });

    it('U116: a short refusal reads as it did', async () => {
      const r = await runBackup('dev', {
        _projectRoot: '/project',
        packageDirectories: [{ path: 'force-app' }],
        monitoring: { backupDir: 'force-app/backups' },
      });
      expect(r.summary).toBe(
        'Check failed: monitoring.backupDir ("force-app/backups") is inside the package directory "force-app": ' +
          'a backup must not land in the working source tree. ' +
          'Use a directory outside your package directories, such as "monitoring-backup".',
      );
    });

    it('U116: an error that is no refusal is still cut at 300 characters', async () => {
      fetchOrgInventory.mockRejectedValue(new Error(`boom ${'x'.repeat(400)}`));
      const r = await runBackup('dev', { _projectRoot: projectRoot });
      expect(r.status).toBe('error');
      expect(r.summary).toBe(`Check failed: boom ${'x'.repeat(295)}`);
    });
  });

  it('U116: refuses a backup folder inside a package directory', async () => {
    const r = await runBackup('dev', {
      _projectRoot: '/project',
      packageDirectories: [{ path: 'force-app' }, { path: 'pkg/extra' }],
      monitoring: { backupDir: 'pkg/extra/backups' },
    });
    expect(r.status).toBe('error');
    expect(r.summary).toMatch(/package directory "pkg\/extra"/);
    expect(parallelRetrieve).not.toHaveBeenCalled();
  });

  it('U115: refuses a backup folder the Salesforce CLI would write nothing into, before the org is read', async () => {
    fs.writeFileSync(path.join(projectRoot, '.forceignore'), 'package.xml\n');
    const r = await runBackup('dev', { _projectRoot: projectRoot, monitoring: { backupDir: '.backups' } });
    expect(r.status).toBe('error');
    expect(r.summary).toMatch(/monitoring\.backupDir.*starts with a dot/);
    expect(fetchOrgInventory).not.toHaveBeenCalled();
    expect(parallelRetrieve).not.toHaveBeenCalled();
  });

  describe('a backup folder that is already there', () => {
    const NOW = '2026-12-21T00:00:00.000Z';
    const outDirOf = (org) => path.join(projectRoot, 'backups', `${org}-2026-12-21T00-00-00-000Z`);
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date(NOW));
    });
    afterEach(() => vi.useRealTimers());

    it('U115: a backup folder that already holds files is refused before the org is read, and stays as it is', async () => {
      const stale = path.join(outDirOf('dev'), 'ApexClass', 'A.xml');
      fs.mkdirSync(path.dirname(stale), { recursive: true });
      fs.writeFileSync(stale, 'from an earlier run');
      inventoryOf('A');
      retrieveLeaving([], { retrieved: 0, total: 1, files: 0, errors: [{ batch: ['ApexClass:A'], error: 'wrote no file' }] });

      const r = await runBackup('dev', config);

      expect(r.status).toBe('error');
      expect(r.summary).not.toMatch(/Partial backup/);
      expect(r.summary).toMatch(/already exists and is not empty/);
      expect(r.summary).toContain(outDirOf('dev'));
      expect(fetchOrgInventory).not.toHaveBeenCalled();
      expect(parallelRetrieve).not.toHaveBeenCalled();
      expect(fs.readFileSync(stale, 'utf8')).toBe('from an earlier run');
    });

    it('U115: a file where the backup folder would go is refused too', async () => {
      fs.mkdirSync(path.dirname(outDirOf('dev')), { recursive: true });
      fs.writeFileSync(outDirOf('dev'), 'not a folder');

      const r = await runBackup('dev', config);

      expect(r.status).toBe('error');
      expect(r.summary).toMatch(/is not a directory/);
      expect(parallelRetrieve).not.toHaveBeenCalled();
      expect(fs.readFileSync(outDirOf('dev'), 'utf8')).toBe('not a folder');
    });

    it('U115: an empty folder of that name is used', async () => {
      fs.mkdirSync(outDirOf('dev'), { recursive: true });
      inventoryOf('A');
      retrieveLeaving(['classes/A.cls'], { retrieved: 1, total: 1, errors: [] });

      const r = await runBackup('dev', config);

      expect(r.status).toBe('ok');
      expect(r.outDir).toBe(outDirOf('dev'));
      expect(r.files).toBe(1);
    });

    it('U115: a retrieve that writes nothing into a folder it was given empty is an error', async () => {
      fs.mkdirSync(outDirOf('dev'), { recursive: true });
      inventoryOf('A');
      retrieveLeaving([], { retrieved: 0, total: 1, files: 0, errors: [{ batch: ['ApexClass:A'], error: 'wrote no file' }] });

      const r = await runBackup('dev', config);

      expect(r.status).toBe('error');
      expect(r.summary).toMatch(/^Nothing was backed up/);
      expect(r.files).toBe(0);
    });
  });

  it('warns when some retrieve batches error', async () => {
    inventoryOf('A', 'B');
    retrieveLeaving(['classes/A.cls'], { retrieved: 1, total: 2, errors: [{ batch: ['ApexClass:B'], error: 'boom' }] });
    const r = await runBackup('dev', config);
    expect(r.status).toBe('warn');
    expect(r.findings).toHaveLength(1);
  });

  it('returns error status when inventory fetch fails', async () => {
    fetchOrgInventory.mockRejectedValueOnce(new Error('no auth'));
    const r = await runBackup('dev', config);
    expect(r.status).toBe('error');
  });
});

describe('runMonitor', () => {
  it('runs all checks and builds a summary', async () => {
    execa.mockResolvedValue({ stdout: JSON.stringify({ result: [] }) });
    query.mockResolvedValue([]);
    const snapshot = await runMonitor('dev', { _projectRoot: '/p' });
    expect(snapshot.checks).toHaveLength(CHECK_IDS.length);
    expect(snapshot.org).toBe('dev');
  });

  it('appends a backup check when backup option is set', async () => {
    execa.mockResolvedValue({ stdout: JSON.stringify({ result: [] }) });
    query.mockResolvedValue([]);
    fetchOrgInventory.mockResolvedValue(new Map());
    parallelRetrieve.mockResolvedValue({ retrieved: 0, total: 0, errors: [] });
    const snapshot = await runMonitor('dev', { _projectRoot: '/p' }, { backup: true });
    expect(snapshot.checks.some((c) => c.id === 'backup')).toBe(true);
  });
});

describe('MONITOR_DEFAULTS', () => {
  it('exposes the centralized fallback constants', () => {
    expect(MONITOR_DEFAULTS).toMatchObject({ limitWarnThreshold: 0.75, errorLookbackDays: 7, healthMinScore: 80 });
  });
});

import * as monitorRunner from '../../src/lib/monitor-runner.js';
import fsReal from 'node:fs';

const sfFixture = (name) =>
  fsReal.readFileSync(new URL(`../fixtures/sf-2.161.16/${name}.json`, import.meta.url), 'utf8');
const sfError = (name) => Object.assign(new Error('Command failed with exit code 2'), { stdout: sfFixture(name), exitCode: 2 });

describe('G12: monitor checks from sf apex get compile-status and sf org list sobject record-counts', () => {
  it('G12: monitor runs apex-compile and record-counts', () => {
    expect(CHECK_IDS).toEqual(expect.arrayContaining(['apex-compile', 'record-counts']));
  });

  it('G12: apex-compile lists invalid Apex and Apex with compiler warnings', async () => {
    execa.mockResolvedValueOnce({ stdout: sfFixture('apex-get-compile-status') });
    const r = await monitorRunner.checkApexCompile('dev');
    expect(execa).toHaveBeenCalledWith('sf', ['apex', 'get', 'compile-status', '--target-org', 'dev', '--json']);
    expect(r).toMatchObject({ id: 'apex-compile', status: 'warn' });
    expect(r.summary).toMatch(/1 Apex class\(es\) or trigger\(s\) do not compile; 1 with compiler warnings/);
    expect(r.findings[0]).toMatchObject({ name: 'InvoiceService', valid: false, problems: 1, first: 'Ln 12, Col 9 - Variable does not exist: legacyTotal' });
    expect(r.findings[1]).toMatchObject({ name: 'AccountTriggerHandler', valid: true, warnings: 1 });
  });

  it('G12: apex-compile is ok when sf reports no compiler issues', async () => {
    execa.mockResolvedValueOnce({ stdout: JSON.stringify({ status: 0, result: { status: 'x', results: [] }, warnings: [] }) });
    const r = await monitorRunner.checkApexCompile('dev');
    expect(r).toMatchObject({ status: 'ok', findings: [] });
  });

  it('G12: apex-compile degrades to a warning, not an error, when the org or CLI cannot answer', async () => {
    execa.mockRejectedValueOnce(sfError('apex-get-compile-status.error'));
    const r = await monitorRunner.checkApexCompile('dev');
    expect(r.status).toBe('warn');
    expect(r.summary).toMatch(/unavailable in this org: .*No authorization information found/);
  });

  it('G12: record-counts flags objects that grew past the threshold since the previous snapshot', async () => {
    execa.mockResolvedValueOnce({ stdout: sfFixture('org-list-sobject-record-counts') });
    const previous = { timestamp: '2026-12-01T00:00:00.000Z', counts: { Account: 200000, Contact: 51000, Invoice__c: 3000, Task: 1390000 } };
    const r = await monitorRunner.checkRecordCounts('dev', { previous });
    expect(execa).toHaveBeenCalledWith('sf', ['org', 'list', 'sobject', 'record-counts', '--target-org', 'dev', '--json']);
    expect(r.status).toBe('warn');
    expect(r.findings.filter((f) => f.growthPercent != null)).toEqual([
      { name: 'Account', count: 260000, previous: 200000, growthPercent: 30, large: true },
    ]);
    expect(r.counts).toEqual({ Account: 260000, Contact: 52000, Invoice__c: 9000, Task: 1400000 });
    expect(r.summary).toMatch(/1 object\(s\) grew 25% or more since 2026-12-01/);
  });

  it('G12: record-counts without a previous snapshot lists the large objects and stays ok', async () => {
    execa.mockResolvedValueOnce({ stdout: sfFixture('org-list-sobject-record-counts') });
    const r = await monitorRunner.checkRecordCounts('dev');
    expect(r.status).toBe('ok');
    expect(r.findings.map((f) => f.name)).toEqual(['Task', 'Account']);
    expect(r.summary).toMatch(/2 object\(s\) over 200,000 records.*no previous snapshot/);
  });

  it('G12: record-counts degrades to a warning when sf cannot answer', async () => {
    execa.mockRejectedValueOnce(sfError('org-list-sobject-record-counts.error'));
    const r = await monitorRunner.checkRecordCounts('dev');
    expect(r.status).toBe('warn');
  });

  it('G12: previousRecordCounts reads the counts of the same org from the last snapshot only', () => {
    const snap = {
      org: 'dev',
      orgId: '00D000000000001AAA',
      timestamp: '2026-12-01T00:00:00.000Z',
      checks: [{ id: 'record-counts', status: 'ok', counts: { Account: 5 } }],
    };
    const same = { org: 'dev', orgId: '00D000000000001AAA' };
    expect(monitorRunner.previousRecordCounts(snap, same)).toEqual({ timestamp: '2026-12-01T00:00:00.000Z', counts: { Account: 5 } });
    expect(monitorRunner.previousRecordCounts(snap, { ...same, org: 'other' })).toBeUndefined();
    expect(monitorRunner.previousRecordCounts({ ...snap, checks: [] }, same)).toBeUndefined();
    expect(monitorRunner.previousRecordCounts(null, same)).toBeUndefined();
  });

  it('G12: a snapshot of another org behind the same alias is not a baseline', () => {
    const snap = {
      org: 'dev',
      orgId: '00D000000000001AAA',
      timestamp: '2026-12-01T00:00:00.000Z',
      checks: [{ id: 'record-counts', status: 'ok', counts: { Account: 150000 } }],
    };
    expect(monitorRunner.previousRecordCounts(snap, { org: 'dev', orgId: '00D000000000002AAA' })).toBeUndefined();
    expect(monitorRunner.previousRecordCounts(snap, { org: 'dev', orgId: null })).toBeUndefined();
    const { orgId: _drop, ...noId } = snap;
    expect(monitorRunner.previousRecordCounts(noId, { org: 'dev', orgId: '00D000000000001AAA' })).toBeUndefined();
    expect(monitorRunner.previousRecordCounts(snap, 'dev')).toBeUndefined();
  });

  it('G12: apex-compile output that does not parse is a warning with a reason, not ok', async () => {
    execa.mockResolvedValueOnce({ stdout: 'not json at all' });
    const r = await monitorRunner.checkApexCompile('dev');
    expect(r.status).toBe('warn');
    expect(r.summary).toMatch(/could not be read/);
    expect(r.summary).toMatch(/not JSON/);
  });

  it('G12: apex-compile output of an unexpected shape is a warning, not ok', async () => {
    for (const stdout of ['{"status":0,"result":{"status":"x"}}', '{"status":0,"result":{"results":"none"}}', '{"status":0}', '[]']) {
      execa.mockResolvedValueOnce({ stdout });
      const r = await monitorRunner.checkApexCompile('dev');
      expect(r.status, stdout).toBe('warn');
      expect(r.summary, stdout).toMatch(/could not be read: .*result\.results/);
    }
  });

  it('G12: apex-compile is ok on the real "OK" answer with no rows', async () => {
    execa.mockResolvedValueOnce({ stdout: sfFixture('apex-get-compile-status.ok') });
    const r = await monitorRunner.checkApexCompile('dev');
    expect(r).toMatchObject({ status: 'ok', findings: [], summary: 'No Apex compiler problems or warnings' });
  });

  it('G12: apex-compile reads the real "PARTIAL_FAILURE" answer', async () => {
    execa.mockResolvedValueOnce({ stdout: sfFixture('apex-get-compile-status.partial-failure') });
    const r = await monitorRunner.checkApexCompile('dev');
    expect(r.status).toBe('warn');
    expect(r.summary).toBe('1 Apex class(es) or trigger(s) do not compile; 0 with compiler warnings');
    expect(r.findings).toEqual([
      {
        name: 'X15DepA',
        valid: false,
        problems: 1,
        warnings: 0,
        first: 'Ln 2, Col 50 - Method does not exist or incorrect signature: void foo() from the type X15DepB',
      },
    ]);
  });

  it('G12: the hand-built compile-status fixture carries a status value sf really returns', () => {
    expect(['OK', 'PARTIAL_FAILURE']).toContain(JSON.parse(sfFixture('apex-get-compile-status')).result.status);
  });

  it('G12: record-counts reads the real full answer of an org', async () => {
    execa.mockResolvedValueOnce({ stdout: sfFixture('org-list-sobject-record-counts.all') });
    const r = await monitorRunner.checkRecordCounts('dev');
    expect(r.status).toBe('ok');
    expect(r.counts.Account).toBe(1);
    expect(r.counts.FieldPermissions).toBe(69500);
    expect(Object.values(r.counts).every((n) => Number.isInteger(n) && n > 0)).toBe(true);
  });

  it('G12: record-counts on an empty real answer is ok with no counts, not an error', async () => {
    execa.mockResolvedValueOnce({ stdout: sfFixture('org-list-sobject-record-counts.empty') });
    const r = await monitorRunner.checkRecordCounts('dev');
    expect(r.status).toBe('ok');
    expect(r.counts).toEqual({});
    expect(r.findings).toEqual([]);
  });

  it('G12: an object missing from the answer (no records counted) is not reported as growth or as a drop', async () => {
    execa.mockResolvedValueOnce({ stdout: sfFixture('org-list-sobject-record-counts.account-contact') });
    const previous = { timestamp: '2026-12-01T00:00:00.000Z', counts: { Account: 1, Contact: 50000 } };
    const r = await monitorRunner.checkRecordCounts('dev', { previous });
    expect(r.status).toBe('ok');
    expect(r.counts).toEqual({ Account: 1 });
    expect(r.findings).toEqual([]);
    expect(r.summary).toMatch(/No object grew 25% or more since 2026-12-01/);
  });

  it('G12: record-counts output that does not parse, or is not a list, is a warning, not ok', async () => {
    for (const stdout of ['not json at all', '{"status":0,"result":{"Account":5}}', '{"status":0}']) {
      execa.mockResolvedValueOnce({ stdout });
      const r = await monitorRunner.checkRecordCounts('dev');
      expect(r.status, stdout).toBe('warn');
      expect(r.summary, stdout).toMatch(/could not be read/);
      expect(r.counts, stdout).toBeUndefined();
    }
  });
});
