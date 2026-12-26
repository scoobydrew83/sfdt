import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';

import { runEvidenceArchive, archivedUsage, BASELINE_FILE } from '../../src/lib/evidence-archive.js';
import { withFileLock } from '../../src/lib/file-lock.js';

const ORG = '00D000000000001AAA';
const U = '005000000000000AAA';
const at = (day, hour = 6) => Date.parse(`${day}T${String(hour).padStart(2, '0')}:00:00Z`);

let root;
let org;
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'evidence-'));
  org = { logs: {}, composite: {}, trail: [], health: 81, contents: {}, fail: null, reads: 0 };
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

const call = (over = {}) => ({ client: 'Loader', clientFrom: 'client name', appId: null, userId: U, family: 'REST', version: '66.0', soapLogin: false, calls: 10, ...over });
const old = (calls, over = {}) => call({ client: 'Old ETL', family: 'SOAP', version: '29.0', calls, ...over });

/** One daily log of `day`, holding `callers`. */
function putLog(day, callers, { type = 'logs', length = 100, interval = 'Daily' } = {}) {
  const Id = `0AT${day.replaceAll('-', '')}${type === 'logs' ? 'A' : 'C'}${interval === 'Daily' ? 'D' : 'H'}00`;
  org[type][day] = { Id, LogDate: `${day}T00:00:00.000+0000`, Interval: interval, LogFileLength: length };
  org.contents[Id] = callers;
}

const deps = () => ({
  queryFn: vi.fn(async (_org, soql) => {
    if (org.fail?.test(soql)) throw new Error('INSUFFICIENT_ACCESS');
    if (/FROM EventLogFile/.test(soql)) {
      const type = /'CompositeApi'/.test(soql) ? 'composite' : 'logs';
      const daily = /Interval = 'Daily'/.test(soql);
      const from = /LogDate >= (\S+)T/.exec(soql)[1];
      return Object.entries(org[type]).filter(([d, l]) => d >= from && (!daily || l.Interval === 'Daily')).map(([, l]) => l).reverse();
    }
    if (/FROM SetupAuditTrail/.test(soql)) {
      const [, from, to] = /CreatedDate >= (\S+) AND CreatedDate < (\S+)/.exec(soql);
      return org.trail.filter((r) => Date.parse(r.CreatedDate) >= Date.parse(from) && Date.parse(r.CreatedDate) < Date.parse(to));
    }
    throw new Error(`unexpected query: ${soql}`);
  }),
  readLog: vi.fn(async (_org, log) => {
    org.reads++;
    const callers = org.contents[log.Id];
    if (callers instanceof Error) return { rows: 0, columnsMissing: [], callers: [], totals: [], unlistedCalls: 0, error: callers.message, incomplete: null };
    const totals = callers.map(({ family, version, soapLogin, calls }) => ({ family, version, soapLogin, calls }));
    return { rows: callers.length, columnsMissing: [], callers, totals, unlistedCalls: 0, error: null, incomplete: null };
  }),
  healthFn: vi.fn(async () => (org.health == null
    ? { status: 'error', summary: 'Check failed: no access', findings: [] }
    : { status: 'ok', summary: '', findings: [{ score: org.health }] })),
});
const run = (day, opts = {}) => runEvidenceArchive('dev', { orgId: ORG, projectRoot: root, logDir: path.join(root, 'logs'), now: at(day), ...deps(), ...opts });

const archiveDir = () => path.join(root, 'logs', 'evidence-archive');
const dayFile = (day) => path.join(archiveDir(), ORG, 'days', `${day}.json`);
const readDay = (day) => JSON.parse(fs.readFileSync(dayFile(day), 'utf8'));
const tree = () => {
  const out = {};
  const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).forEach((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : (out[path.join(d, e.name)] = fs.readFileSync(path.join(d, e.name), 'utf8'))));
  walk(archiveDir());
  return out;
};
const check = (r, id) => r.checks.find((c) => c.id === id);
/** Run every day from the 1st of December so that `days` holds one log per day. */
async function runDays(from, count, callersOf, opts) {
  let r;
  for (let i = 0; i < count; i++) {
    const day = new Date(at(from) + i * 86_400_000).toISOString().slice(0, 10);
    putLog(day, callersOf(day, i));
    r = await run(new Date(at(from) + (i + 1) * 86_400_000).toISOString().slice(0, 10), opts);
  }
  return r;
}

describe('evidence archive: storing', () => {
  it('G06: the first run works without a baseline and stores one file per day', async () => {
    putLog('2026-12-22', [old(4), call()]);
    putLog('2026-12-22', [call({ client: null, clientFrom: null, calls: 2 })], { type: 'composite' });
    org.trail = [{ Id: '0Ym000000000001AAA', CreatedDate: '2026-12-22T08:00:00.000+0000', Action: 'PermSetAssign', Section: 'Manage Users', CreatedById: U, DelegateUser: 'admin@example.com', Display: 'Assigned X to jane@example.com' }];
    const r = await run('2026-12-23');
    expect(r.checks.map((c) => [c.id, c.status])).toEqual([['usage-logs', 'ok'], ['composite-logs', 'ok'], ['audit-trail', 'ok'], ['health-score', 'ok'], ['regression', 'ok']]);
    expect(check(r, 'regression').summary).toMatch(/^Not compared: no baseline/);
    const d = readDay('2026-12-22');
    expect(d.usage.logs[0].callers).toHaveLength(2);
    expect(d.composite.logs).toHaveLength(1);
    expect(d.auditTrail.rows).toEqual([{ id: '0Ym000000000001AAA', at: '2026-12-22T08:00:00.000+0000', action: 'PermSetAssign', section: 'Manage Users', by: U, delegated: true, severity: 'critical' }]);
    expect(readDay('2026-12-23').health).toBe(81);
  });

  it('G06: keeps no audit-trail text, user name or address, and prints no caller', async () => {
    putLog('2026-12-22', [old(4)]);
    org.trail = [{ Id: '0Ym000000000001AAA', CreatedDate: '2026-12-22T08:00:00.000+0000', Action: 'x', Section: 'y', CreatedById: U, DelegateUser: 'admin@example.com', Display: 'secret text jane@example.com' }];
    const r = await run('2026-12-23');
    expect(JSON.stringify(tree())).not.toMatch(/example\.com|secret text/);
    expect(JSON.stringify(r)).not.toMatch(/Old ETL|Loader|005000000000000/);
  });

  it('G06: a second run on the same day adds nothing and downloads nothing', async () => {
    putLog('2026-12-22', [old(4)]);
    org.trail = [{ Id: '0Ym000000000001AAA', CreatedDate: '2026-12-22T08:00:00.000+0000', Action: 'x', Section: 'y', CreatedById: U }];
    await run('2026-12-23');
    const before = tree();
    const reads = org.reads;
    const r = await run('2026-12-23', { now: at('2026-12-23', 18) });
    expect(tree()).toEqual(before);
    expect(org.reads).toBe(reads);
    expect(check(r, 'usage-logs').summary).toMatch(/^0 new log\(s\)/);
  });

  it('G06: a log that failed is not stored as read, and the next run reads it', async () => {
    putLog('2026-12-22', new Error('HTTP 500'));
    let r = await run('2026-12-23');
    expect(check(r, 'usage-logs').status).toBe('warn');
    expect(check(r, 'usage-logs').summary).toMatch(/2026-12-22.*HTTP 500/);
    putLog('2026-12-22', [old(4)]);
    r = await run('2026-12-23');
    expect(check(r, 'usage-logs').status).toBe('ok');
    expect(readDay('2026-12-22').usage.logs).toHaveLength(1);
  });

  it('G06: names the columns a log does not have', async () => {
    putLog('2026-12-22', [call()], { type: 'composite' });
    const { readLog } = deps();
    const r = await run('2026-12-23', { readLog: async (...a) => ({ ...(await readLog(...a)), columnsMissing: ['API_VERSION'] }) });
    expect(check(r, 'composite-logs').summary).toMatch(/not in the log: API_VERSION/);
  });

  it('G06: a day keeps its daily log and drops hourly ones stored before it, so calls are not counted twice', async () => {
    putLog('2026-12-22', [old(4)], { interval: 'Hourly' });
    await run('2026-12-23');
    putLog('2026-12-22', [old(9)]);
    await run('2026-12-23');
    expect(readDay('2026-12-22').usage.logs.map((l) => l.interval)).toEqual(['Daily']);
  });

  it('G06: logs that Salesforce no longer has stay in the archive', async () => {
    putLog('2026-12-21', [old(4)]);
    await run('2026-12-22');
    delete org.logs['2026-12-21'];
    putLog('2026-12-22', [old(5)]);
    const r = await run('2026-12-23');
    expect(readDay('2026-12-21').usage.logs).toHaveLength(1);
    expect(r.trend.filter((t) => t.calls !== null).map((t) => [t.day, t.affectedCalls])).toEqual([['2026-12-21', 4], ['2026-12-22', 5]]);
  });

  it('G06: an empty answer says that nothing was archived and why, not that there are no old callers', async () => {
    const r = await run('2026-12-23');
    expect(check(r, 'usage-logs').status).toBe('warn');
    expect(check(r, 'usage-logs').summary).toMatch(/no API Total Usage log.*Generate Event Log Files/);
    expect(check(r, 'composite-logs').status).toBe('ok');
  });

  it('G06: a source that cannot be read fails the job and does not stop the others', async () => {
    org.fail = /EventLogFile/;
    org.health = null;
    org.trail = [{ Id: '0Ym000000000001AAA', CreatedDate: '2026-12-22T08:00:00.000+0000', Action: 'x', Section: 'y', CreatedById: U }];
    const r = await run('2026-12-23');
    expect(r.checks.map((c) => [c.id, c.status])).toEqual([['usage-logs', 'error'], ['composite-logs', 'error'], ['audit-trail', 'ok'], ['health-score', 'error'], ['regression', 'ok']]);
    expect(check(r, 'usage-logs').summary).toMatch(/View Event Log Files/);
    expect(readDay('2026-12-22').auditTrail.rows).toHaveLength(1);
  });

  it('G06: git ignores the archive in a project that ignores nothing', async () => {
    putLog('2026-12-22', [old(4)]);
    await run('2026-12-23');
    expect(root.startsWith(os.tmpdir())).toBe(true);
    execFileSync('git', ['init', '-q'], { cwd: root });
    expect(execFileSync('git', ['status', '--porcelain', '-uall'], { cwd: root, encoding: 'utf8' })).toBe('');
  });

  it('G06: refuses to store under an org id it does not know, and removes days past the retention', async () => {
    await expect(run('2026-12-23', { orgId: null })).rejects.toThrow(/org id/);
    await expect(run('2026-12-23', { orgId: '../../x' })).rejects.toThrow(/org id/);
    putLog('2026-12-01', [old(1)]);
    await run('2026-12-02');
    const r = await run('2026-12-23', { retentionDays: 10 });
    expect(fs.existsSync(dayFile('2026-12-01'))).toBe(false);
    expect(r.removedDays).toBe(8);
  });
});

describe('evidence archive: gaps', () => {
  it('G06: reports the days on which the job did not run, once, and lists every gap', async () => {
    putLog('2026-12-15', [old(1)]);
    await run('2026-12-16');
    delete org.logs['2026-12-15'];
    putLog('2026-12-19', [old(1)]);
    let r = await run('2026-12-20');
    expect(check(r, 'usage-logs').status).toBe('warn');
    expect(check(r, 'usage-logs').summary).toMatch(/the job did not run on 3 day\(s\) \(2026-12-17 to 2026-12-19\)/);
    expect(r.gaps).toEqual([
      { day: '2026-12-16', reason: 'late' }, { day: '2026-12-17', reason: 'late' }, { day: '2026-12-18', reason: 'late' },
    ]);
    delete org.logs['2026-12-19'];
    putLog('2026-12-20', [old(1)]);
    r = await run('2026-12-21');
    expect(check(r, 'usage-logs').status).toBe('ok');
    expect(r.gaps).toHaveLength(3);
  });

  it('G06: keeps the day on which a day without a log was first looked for', async () => {
    await run('2026-12-16');
    await run('2026-12-17');
    expect(readDay('2026-12-15').usage.firstLooked).toBe('2026-12-16');
  });

  it('G06: warns when the day of the last run itself has no log', async () => {
    for (const d of ['2026-12-15', '2026-12-17']) putLog(d, [old(1)]);
    await run('2026-12-16');
    const r = await run('2026-12-18');
    expect(check(r, 'usage-logs').summary).toMatch(/did not run on 1 day\(s\) \(2026-12-17\), and 1 day\(s\) in that time have no log/);
  });

  it('G06: names the first and last day right when a longer window adds earlier days', async () => {
    for (const d of ['2026-12-10', '2026-12-22']) putLog(d, [old(1)]);
    await run('2026-12-23', { days: 2 });
    const r = await run('2026-12-23', { days: 20 });
    expect(r.archive).toEqual({ days: 2, from: '2026-12-10', to: '2026-12-22' });
  });

  it('G06: writes no file for a day about which it learned nothing', async () => {
    org.health = null;
    org.fail = /./;
    await run('2026-12-23');
    expect(fs.readdirSync(path.dirname(dayFile('x')))).toEqual(['2026-12-23.json']);
  });

  it('G06: waits for another run that writes the baseline and keeps the org it added', async () => {
    putLog('2026-12-22', [old(4)]);
    fs.mkdirSync(archiveDir(), { recursive: true });
    fs.mkdirSync(path.join(root, '.sfdt'));
    const file = path.join(root, BASELINE_FILE);
    let mine;
    await withFileLock(path.join(archiveDir(), '.baseline.lock'), async () => {
      mine = run('2026-12-23', { updateBaseline: true });
      await new Promise((r) => setTimeout(r, 400));
      expect(fs.existsSync(file)).toBe(false);
      fs.writeFileSync(file, JSON.stringify({ schema: 1, orgs: { other: { days: [], health: 80 } } }));
    });
    expect((await mine).baseline.updated).toBe(true);
    const { orgs } = JSON.parse(fs.readFileSync(file, 'utf8'));
    expect(Object.keys(orgs)).toHaveLength(2);
    expect(orgs.other.health).toBe(80);
  });

  it('G06: days without a run do not warn when their logs were still there', async () => {
    for (const d of ['2026-12-15', '2026-12-16', '2026-12-17', '2026-12-18']) putLog(d, [old(1)]);
    await run('2026-12-16', { now: at('2026-12-16') });
    const r = await run('2026-12-19');
    expect(check(r, 'usage-logs').status).toBe('ok');
    expect(check(r, 'usage-logs').summary).toMatch(/did not run on 2 day\(s\).*still there/);
    expect(r.gaps).toEqual([]);
  });

  it('G06: a day the job looked for in time and found no log is "no-log" and does not warn', async () => {
    putLog('2026-12-15', [old(1)]);
    await run('2026-12-16');
    const r = await run('2026-12-17');
    expect(r.gaps).toEqual([{ day: '2026-12-16', reason: 'no-log' }]);
    expect(check(r, 'usage-logs').status).toBe('ok');
    expect(check(r, 'usage-logs').summary).toMatch(/1 day\(s\) without a log/);
  });
});

describe('evidence archive: baseline and regression', () => {
  const baseline = async (callersOf = () => [old(100), call()]) => runDays('2026-12-01', 7, callersOf, { updateBaseline: true });
  const second = (callersOf, count = 7) => runDays('2026-12-08', count, callersOf);

  it('G06: the baseline holds totals only: no client, user or org id', async () => {
    const r = await baseline();
    const text = fs.readFileSync(path.join(root, BASELINE_FILE), 'utf8');
    expect(text).not.toMatch(/Old ETL|Loader|005000|00D000/);
    const [entry] = Object.values(JSON.parse(text).orgs);
    expect(entry.days.map((d) => d.day)).toHaveLength(7);
    expect(entry.health).toBe(81);
    expect(r.baseline).toMatchObject({ updated: true, days: 7 });
  });

  it('G06: the same traffic a week later is not a regression', async () => {
    await baseline();
    const r = await second(() => [old(120), call()]);
    expect(check(r, 'regression')).toMatchObject({ status: 'ok', findings: [] });
    expect(check(r, 'regression').summary).toMatch(/7 day\(s\) compared/);
  });

  it('G06: fails for an affected API version that the baseline does not have', async () => {
    await baseline();
    const r = await second((_d, i) => [old(100), ...(i === 6 ? [old(1, { version: '58.0', soapLogin: true })] : [])]);
    expect(check(r, 'regression').status).toBe('fail');
    expect(check(r, 'regression').findings).toEqual([expect.objectContaining({ kind: 'new', rule: 'soap-login-retirement', family: 'SOAP', version: '58.0', current: 1, baseline: 0 })]);
    expect(r.summary.fail).toBe(1);
  });

  it('G06: fails when affected calls grow by half and by at least 100, not for less', async () => {
    await baseline(() => [old(100)]);
    let r = await second(() => [old(149)]);
    expect(check(r, 'regression').status).toBe('ok');
    fs.rmSync(archiveDir(), { recursive: true });
    r = await second(() => [old(151)]);
    expect(check(r, 'regression').findings).toEqual([expect.objectContaining({ kind: 'growth', rule: 'api-7-30-retired', baseline: 700, current: 1057 })]);
  });

  it('G06: small numbers that double do not alert', async () => {
    await baseline(() => [old(5)]);
    expect(check(await second(() => [old(10)]), 'regression').status).toBe('ok');
  });

  it('G06: a missing day is left out on both sides, so it neither hides nor fakes growth', async () => {
    await baseline((_d, i) => (i === 0 ? [old(5000)] : [old(100)]));
    const r = await runDays('2026-12-09', 6, () => [old(100)]);
    expect(check(r, 'regression').status).toBe('ok');
    expect(check(r, 'regression').summary).toMatch(/6 day\(s\) compared/);
  });

  it('G06: affected calls that grow on a weekday without any in the baseline are a regression', async () => {
    await baseline((_d, i) => (i === 0 ? [old(100)] : [call()]));
    fs.rmSync(archiveDir(), { recursive: true });
    org.logs = {};
    putLog('2026-12-09', [old(5000)]);
    const r = await run('2026-12-10');
    expect(check(r, 'regression').findings).toEqual([expect.objectContaining({ kind: 'growth', rule: 'api-7-30-retired', baseline: 0, current: 5000 })]);
  });

  it('G06: a new affected version is reported once, not also as growth from nothing', async () => {
    await baseline(() => [call()]);
    const r = await second(() => [old(5000)]);
    expect(check(r, 'regression').findings.map((f) => f.kind)).toEqual(['new']);
  });

  it('G06: "Not compared" never comes with a count of regressions; a score alone says what it covers', async () => {
    await baseline();
    org.health = null;
    let r = await run('2026-12-23');
    expect(check(r, 'regression').summary).toMatch(/^Not compared: .*health score not compared/);
    expect(check(r, 'regression').summary).not.toMatch(/regression\(s\)/);
    org.health = 81;
    r = await run('2026-12-23');
    expect(check(r, 'regression').summary).toMatch(/^Not compared: .*health score 81 against 81: no fall of 5 points or more/);
    expect(check(r, 'regression').summary).not.toMatch(/regression\(s\)/);
  });

  it('G06: with no comparable day it says so instead of "no regression"', async () => {
    await runDays('2026-12-01', 1, () => [old(1)], { updateBaseline: true });
    const r = await runDays('2026-12-02', 1, () => [old(9000)]);
    expect(check(r, 'regression').status).toBe('ok');
    expect(check(r, 'regression').summary).toMatch(/^Not compared: /);
  });

  it('G06: fails when the health score drops by 5 points or more', async () => {
    await baseline();
    org.health = 77;
    let r = await second(() => [old(100)], 1);
    expect(check(r, 'regression').status).toBe('ok');
    org.health = 76;
    r = await run('2026-12-09');
    expect(check(r, 'regression').findings).toEqual([expect.objectContaining({ kind: 'health', baseline: 81, current: 76 })]);
  });

  it('G06: a baseline that cannot be read is an error, not "no baseline"', async () => {
    fs.mkdirSync(path.join(root, '.sfdt'), { recursive: true });
    fs.writeFileSync(path.join(root, BASELINE_FILE), '{ broken');
    expect(check(await run('2026-12-23'), 'regression').status).toBe('error');
  });

  it('G06: does not write a baseline when no day was fully read', async () => {
    const r = await run('2026-12-23', { updateBaseline: true });
    expect(fs.existsSync(path.join(root, BASELINE_FILE))).toBe(false);
    expect(r.baseline.updated).toBe(false);
  });
});

describe('evidence archive: a lost archive', () => {
  const lose = () => fs.rmSync(archiveDir(), { recursive: true });

  it('G06: warns when the baseline knows the org but no earlier day is stored, once', async () => {
    let r = await runDays('2026-12-01', 7, () => [call()], { updateBaseline: true });
    expect(check(r, 'regression').status).toBe('ok');
    lose();
    putLog('2026-12-08', [call()]);
    r = await run('2026-12-09');
    expect(check(r, 'regression').status).toBe('warn');
    expect(check(r, 'regression').summary).toMatch(/no earlier day is stored.*lost/);
    expect(r.summary.fail + r.summary.error).toBe(0);
    putLog('2026-12-09', [call()]);
    expect(check(await run('2026-12-10'), 'regression').status).toBe('ok');
  });

  it('G06: also says so when the baseline is written again, and a regression stays a failure', async () => {
    await runDays('2026-12-01', 7, () => [call()], { updateBaseline: true });
    lose();
    putLog('2026-12-08', [old(1)]);
    let r = await run('2026-12-09');
    expect(check(r, 'regression')).toMatchObject({ status: 'fail', summary: expect.stringMatching(/no earlier day is stored/) });
    lose();
    r = await run('2026-12-09', { updateBaseline: true });
    expect(check(r, 'regression')).toMatchObject({ status: 'warn', summary: expect.stringMatching(/Baseline written.*no earlier day is stored/) });
  });

  it('G06: a first run without a baseline, or with the baseline of another org, does not warn', async () => {
    putLog('2026-12-22', [call()]);
    expect(check(await run('2026-12-23', { updateBaseline: true }), 'regression').status).toBe('ok');
    expect(check(await run('2026-12-23', { orgId: '00D000000000002AAA' }), 'regression').status).toBe('ok');
  });
});

describe('evidence archive: error texts', () => {
  it('G06: no username or address of an error message is printed or stored', async () => {
    const text = 'The org identified by username jane@example.com (192.0.2.9) does not appear to exist.';
    const clean = async (opts) => {
      const r = await run('2026-12-23', opts);
      expect(JSON.stringify([r, tree()])).not.toMatch(/jane|example\.com|192\.0\.2\.9/);
      return r;
    };
    const queryFn = async () => { throw new Error(text); };
    const r = await clean({ queryFn, healthFn: async () => ({ status: 'error', summary: `Check failed: ${text}`, findings: [] }) });
    expect(r.checks.filter((c) => c.status === 'error')).toHaveLength(4);
    for (const c of r.checks.slice(0, 4)) expect(c.summary).toContain('<email>');
    putLog('2026-12-22', new Error(text));
    await clean({ healthFn: async () => { throw new Error(text); } });
    putLog('2026-12-22', [call()]);
    const { readLog } = deps();
    await clean({ readLog: async (...a) => ({ ...(await readLog(...a)), incomplete: text }) });
  });
});

describe('evidence archive: files', () => {
  const lockFile = () => path.join(archiveDir(), ORG, '.lock');

  it('G06: a slow run whose download fails does not erase what another run stored meanwhile', async () => {
    putLog('2026-12-22', [old(4)]);
    let started;
    const reading = new Promise((r) => { started = r; });
    let fail;
    const slow = run('2026-12-23', { readLog: () => { started(); return new Promise((r) => { fail = () => r({ error: 'HTTP 500', columnsMissing: [] }); }); } });
    await reading;
    const quick = run('2026-12-23');
    await new Promise((r) => setTimeout(r, 300));
    fail();
    await Promise.all([slow, quick]);
    expect(readDay('2026-12-22').usage.logs).toHaveLength(1);
    expect(fs.existsSync(lockFile())).toBe(false);
  });

  it('G06: a lock left by a crashed run does not block the next one', async () => {
    fs.mkdirSync(lockFile(), { recursive: true });
    fs.writeFileSync(path.join(lockFile(), 'x'), JSON.stringify({ token: 'x', pid: spawnSync(process.execPath, ['-e', '']).pid, host: os.hostname() }));
    putLog('2026-12-22', [old(4)]);
    await run('2026-12-23');
    expect(readDay('2026-12-22').usage.logs).toHaveLength(1);
  });

  it('G06: an interrupted write leaves the day as it was, and its leftover is removed', async () => {
    putLog('2026-12-22', [old(4)]);
    await run('2026-12-23');
    const before = fs.readFileSync(dayFile('2026-12-22'), 'utf8');
    fs.writeFileSync(path.join(path.dirname(dayFile('x')), '.2026-12-22.json.1-abc.tmp'), before.slice(0, 20));
    await run('2026-12-23');
    expect(fs.readFileSync(dayFile('2026-12-22'), 'utf8')).toBe(before);
    expect(fs.readdirSync(path.dirname(dayFile('x'))).filter((n) => /tmp/.test(n))).toEqual([]);
  });

  it.skipIf(process.platform === 'win32')('G06: only the user can read the files and folders, also ones restored with wider rights', async () => {
    putLog('2026-12-22', [old(4)]);
    await run('2026-12-23');
    const mode = (p) => (fs.statSync(p).mode & 0o777).toString(8);
    const folders = () => [archiveDir(), path.join(archiveDir(), ORG), path.dirname(dayFile('x'))];
    expect(folders().map(mode)).toEqual(['700', '700', '700']);
    expect(['2026-12-22', '2026-12-23'].map((d) => mode(dayFile(d)))).toEqual(['600', '600']);
    folders().forEach((d) => fs.chmodSync(d, 0o755));
    fs.chmodSync(dayFile('2026-12-22'), 0o644);
    await run('2026-12-23');
    expect(folders().map(mode)).toEqual(['700', '700', '700']);
    expect(mode(dayFile('2026-12-22'))).toBe('600');
  });

  it.skipIf(process.platform === 'win32')('G06: an archive folder that is a link out of the project is refused before anything is created or downloaded', async () => {
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'outside-'));
    try {
      fs.mkdirSync(path.join(root, 'logs'));
      fs.symlinkSync(outside, archiveDir());
      putLog('2026-12-22', [old(4)]);
      await expect(run('2026-12-23')).rejects.toThrow(/evidence-archive.*outside the project/);
      expect(fs.readdirSync(outside)).toEqual([]);
      expect(org.reads).toBe(0);
    } finally {
      fs.rmSync(outside, { recursive: true, force: true });
    }
  });

  it('G06: works in a log folder outside the project, which loadConfig only lets through when it was allowed', async () => {
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'outside-'));
    try {
      putLog('2026-12-22', [old(4)]);
      const logDir = path.join(outside, 'new', 'logs');
      const r = await run('2026-12-23', { logDir, updateBaseline: true });
      expect(r.archiveDir).toBe(path.join(logDir, 'evidence-archive'));
      expect([...(await archivedUsage(logDir, ORG, ['2026-12-22'])).keys()]).toEqual(['2026-12-22']);
      expect(fs.existsSync(path.join(root, BASELINE_FILE))).toBe(true);
    } finally {
      fs.rmSync(outside, { recursive: true, force: true });
    }
  });

  it('G06: names an archive file whose fields are missing, before it downloads or changes anything', async () => {
    putLog('2026-12-22', [old(4)]);
    await run('2026-12-23');
    const good = readDay('2026-12-22');
    const reads = org.reads;
    for (const [bad, what] of [
      [{ schema: 1, day: '2026-12-22', usage: {} }, /usage/],
      [{ ...good, usage: { logs: [{ ...good.usage.logs[0], totals: undefined }] } }, /totals/],
      [{ ...good, usage: { logs: [{ ...good.usage.logs[0], callers: null }] } }, /callers/],
      [{ ...good, composite: { logs: [null] } }, /composite/],
      [{ ...good, auditTrail: { complete: true } }, /auditTrail/],
      [{ ...good, day: '2026-12-01' }, /day/],
      [[], /schema/],
    ]) {
      fs.writeFileSync(dayFile('2026-12-22'), JSON.stringify(bad));
      await expect(run('2026-12-23')).rejects.toThrow(/2026-12-22\.json cannot be read/);
      await expect(run('2026-12-23')).rejects.toThrow(what);
      expect(JSON.parse(fs.readFileSync(dayFile('2026-12-22'), 'utf8'))).toEqual(JSON.parse(JSON.stringify(bad)));
    }
    expect(org.reads).toBe(reads);
  });
});

describe('evidence archive: a log that is read again', () => {
  const partial = (rows) => async (...a) => ({ ...(await deps().readLog(...a)), rows, incomplete: 'only 5 of 200 bytes came back' });

  it('G06: a partial second read never replaces a complete copy', async () => {
    putLog('2026-12-22', [old(4)]);
    await run('2026-12-23');
    const before = readDay('2026-12-22').usage.logs;
    putLog('2026-12-22', [old(1)], { length: 200 });
    let r = await run('2026-12-23', { readLog: partial(99) });
    expect(readDay('2026-12-22').usage.logs).toEqual(before);
    expect(check(r, 'usage-logs')).toMatchObject({ status: 'warn', summary: expect.stringMatching(/^0 new log.*2026-12-22 was only partly read.*stored before was kept/) });
    putLog('2026-12-22', [old(9)], { length: 200 });
    r = await run('2026-12-23');
    expect(readDay('2026-12-22').usage.logs[0].callers[0].calls).toBe(9);
    expect(check(r, 'usage-logs').status).toBe('ok');
  });

  it('G06: of two partial reads the one with more rows stays', async () => {
    putLog('2026-12-22', [old(4)]);
    await run('2026-12-23', { readLog: partial(10) });
    putLog('2026-12-22', [old(1)]);
    await run('2026-12-23', { readLog: partial(3) });
    expect(readDay('2026-12-22').usage.logs[0].rows).toBe(10);
    await run('2026-12-23', { readLog: partial(12) });
    expect(readDay('2026-12-22').usage.logs[0].rows).toBe(12);
  });

  it('G06: hourly logs never count on top of a complete daily one, and are not downloaded for it', async () => {
    putLog('2026-12-22', [old(4)]);
    await run('2026-12-23');
    putLog('2026-12-22', [old(4)], { interval: 'Hourly' });
    const reads = org.reads;
    const r = await run('2026-12-23');
    expect(org.reads).toBe(reads);
    expect(readDay('2026-12-22').usage.logs.map((l) => l.interval)).toEqual(['Daily']);
    expect(r.trend.find((t) => t.day === '2026-12-22').calls).toBe(4);
  });
});

describe('evidence archive: the window', () => {
  it('G06: looks back no further than the days it keeps, and says so', async () => {
    for (let i = 1; i <= 20; i++) putLog(new Date(at('2026-12-23') - i * 86_400_000).toISOString().slice(0, 10), [call()]);
    let r = await run('2026-12-23', { days: 20, retentionDays: 10 });
    expect(check(r, 'usage-logs').summary).toMatch(/^10 new log\(s\) archived.*10 days.*archiveRetentionDays/);
    expect(r.archive.days).toBe(10);
    expect(r.removedDays).toBe(0);
    const reads = org.reads;
    r = await run('2026-12-23', { days: 20, retentionDays: 10 });
    expect(org.reads).toBe(reads);
    expect(check(r, 'usage-logs').summary).toMatch(/^0 new log\(s\) archived, 10 already/);
  });

  it('G06: sample logs from 2021 are not stored and do not hide that there is no log', async () => {
    const sample = { Id: '0AT000000000021AAA', LogDate: '2021-11-15T00:00:00.000+0000', Interval: 'Daily', LogFileLength: 5 };
    const { queryFn } = deps();
    const r = await run('2026-12-23', { queryFn: async (o, soql) => (/FROM EventLogFile/.test(soql) ? [sample] : queryFn(o, soql)) });
    expect(org.reads).toBe(0);
    expect(check(r, 'usage-logs')).toMatchObject({ status: 'warn', summary: expect.stringMatching(/no API Total Usage log exists/) });
    expect(r.archive.days).toBe(0);
  });
});

describe('evidence archive: reading it back', () => {
  it('G06: gives the inventory the stored days, and says which ones hold only a part', async () => {
    putLog('2026-12-21', [old(3)], { interval: 'Hourly' });
    await run('2026-12-22');
    putLog('2026-12-22', [old(4)]);
    await run('2026-12-23');
    const got = await archivedUsage(path.join(root, 'logs'), ORG, ['2026-12-20', '2026-12-21', '2026-12-22']);
    expect([...got.keys()]).toEqual(['2026-12-21', '2026-12-22']);
    expect(got.get('2026-12-22')).toMatchObject({ partial: null, logs: [expect.objectContaining({ callers: [expect.objectContaining({ client: 'Old ETL', calls: 4 })] })] });
    expect(got.get('2026-12-21').partial).toMatch(/hourly/);
    expect(await archivedUsage(path.join(root, 'logs'), '00D000000000002AAA', ['2026-12-22'])).toEqual(new Map());
  });
});
