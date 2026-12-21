import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

vi.mock('execa', () => ({ execa: vi.fn() }));
vi.mock('../../src/lib/org-query.js', () => ({
  query: vi.fn(),
  // checkLimits parses `sf org list limits` output with safeParse; provide the
  // real (trivial) implementation so the mock doesn't break JSON parsing.
  safeParse: (t) => { try { return JSON.parse(t); } catch { return null; } },
  toSoqlDate: (d) => new Date(d).toISOString().replace(/\.\d{3}Z$/, 'Z'),
}));
vi.mock('../../src/lib/org-inventory.js', () => ({ fetchOrgInventory: vi.fn() }));
vi.mock('../../src/lib/parallel-retrieve.js', () => ({ parallelRetrieve: vi.fn() }));
// runBackup dynamically imports fs-extra for ensureDir; mock it so the unit test
// never touches the real filesystem (the timestamped backup dir is an absolute
// path like /project/backups/... that is unwritable in CI -> EACCES).
vi.mock('fs-extra', () => ({ default: { ensureDir: vi.fn() } }));

import { execa } from 'execa';
import { query } from '../../src/lib/org-query.js';
import { fetchOrgInventory } from '../../src/lib/org-inventory.js';
import { parallelRetrieve } from '../../src/lib/parallel-retrieve.js';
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
          { name: 'DailyApiRequests', max: 100, remaining: 5 }, // 95% used
          { name: 'DataStorageMB', max: 100, remaining: 90 }, // 10% used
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
          // Processed shows total async usage above the standard daily limit.
          { name: 'DailyAsyncApexProcessed', max: 500000, remaining: 200000 }, // used 300000 > 250000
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
          { name: 'DailyAsyncApexProcessed', max: 500000, remaining: 490000 }, // used 10000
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
    // env forces color off — sf colorizes `api request rest` output even
    // without a TTY, which would break the JSON parse.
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

  it('degrades gracefully (no release info, still ok) when the version list is unavailable', async () => {
    query.mockResolvedValueOnce([
      { Name: 'Acme', InstanceName: 'NA1', OrganizationType: 'Enterprise Edition', IsSandbox: false, TrialExpirationDate: null },
    ]);
    execa.mockRejectedValueOnce(new Error('Unknown command "api"')); // older sf CLI
    const r = await checkOrgInfo('dev');
    expect(r.status).toBe('ok');
    expect(r.findings[0]).toMatchObject({ release: null, preview: null });
    expect(r.summary).not.toContain('preview');
  });
});

describe('expectedGaApiVersion', () => {
  it('follows the three-releases-a-year cadence anchored at Spring 23 = v57', () => {
    expect(expectedGaApiVersion(new Date(Date.UTC(2023, 2, 1)))).toBe(57); // Mar 2023 → Spring '23
    expect(expectedGaApiVersion(new Date(Date.UTC(2026, 6, 4)))).toBe(67); // Jul 2026 → Summer '26
    expect(expectedGaApiVersion(new Date(Date.UTC(2026, 10, 1)))).toBe(68); // Nov 2026 → Winter '27
    expect(expectedGaApiVersion(new Date(Date.UTC(2027, 0, 15)))).toBe(68); // Jan 2027 → still Winter '27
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
  // Fixtures (test/fixtures/sf-2.161.16), Salesforce CLI 2.161.16:
  // - commands.json is CAPTURED from the installed CLI: `api:request:rest` is a core command
  //   (plugin-api 2.0.34 is bundled, not installed on first use).
  // - api-request-rest-no-org.json is CAPTURED from the installed CLI (`sf api request rest …
  //   --target-org no-such-org --json`, no org signed in), stack trace dropped.
  // - api-request-rest-apitotalusage-log.json is TAKEN FROM THE SOURCE of the installed
  //   plugin-api 2.0.34 (lib/shared/shared.js returns { statusCode, headers, body }, a non-JSON
  //   body as the raw string; sf-plugins-core wraps it as { status, result, warnings }). The CSV
  //   is illustrative: Salesforce names the version column API_VERSION and says to look for
  //   "API_VERSION of 30 and below" (Help article 000389618); the other columns and every id,
  //   name and address are placeholders.
  const FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', 'sf-2.161.16');
  const fixture = (name) => fs.readFileSync(path.join(FIXTURES, name), 'utf8');
  const LOG = fixture('api-request-rest-apitotalusage-log.json');
  const CURRENT = '"EVENT_TYPE","API_VERSION"\n"ApiTotalUsage","66.0"\n';
  const logWith = (csv) => JSON.stringify({ status: 0, result: { statusCode: 200, headers: { 'content-type': 'text/csv' }, body: csv }, warnings: [] });

  // "Today" is 2026-12-18 (UTC); the default 7-day window is 2026-12-11 .. 2026-12-17.
  const NOW = Date.UTC(2026, 11, 18, 15, 0, 0);
  const day = (n) => new Date(NOW - n * 24 * 3600 * 1000).toISOString().slice(0, 10);
  const elf = (id, { daysAgo = 1, interval = 'Daily', bytes = 2048, hour = 0 } = {}) => ({
    Id: id,
    LogDate: `${day(daysAgo)}T${String(hour).padStart(2, '0')}:00:00.000+0000`,
    Interval: interval,
    LogFileLength: bytes,
  });
  const id = (n) => `0AT${String(n).padStart(15, '0')}`;
  // One daily log for each day of a window of `days` days.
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
    // The 10 older days were cut by the limit, not found empty.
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
      // The log is still read: its calls are counted, only its day is unknown.
      expect(execa).toHaveBeenCalledTimes(8);
      expect(r.summary).toMatch(/8 API call\(s\) in 8 log file\(s\) covering 7 of the last 7 days/);
    }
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
    // A row that is not an object: nothing the check plans for.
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
  const config = { _projectRoot: '/project', monitoring: { backupDir: 'backups' } };

  it('retrieves the full inventory into a timestamped dir', async () => {
    fetchOrgInventory.mockResolvedValueOnce(new Map([['ApexClass', new Set(['A'])]]));
    parallelRetrieve.mockResolvedValueOnce({ retrieved: 1, total: 1, errors: [] });
    const r = await runBackup('dev', config);
    expect(r.status).toBe('ok');
    expect(r.outDir).toMatch(/\/project\/backups\/dev-/);
    expect(parallelRetrieve).toHaveBeenCalledWith(
      expect.any(Map),
      config,
      expect.objectContaining({ cwd: expect.stringContaining('/project/backups/dev-') }),
    );
  });

  it('warns when some retrieve batches error', async () => {
    fetchOrgInventory.mockResolvedValueOnce(new Map([['ApexClass', new Set(['A'])]]));
    parallelRetrieve.mockResolvedValueOnce({ retrieved: 0, total: 1, errors: [{ batch: ['ApexClass:A'], error: 'boom' }] });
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
