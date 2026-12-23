import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';

vi.mock('execa', () => ({ execa: vi.fn() }));

import { execa } from 'execa';
import * as advisories from '../../src/lib/deploy-advisories.js';

// Shape from @salesforce/source-deploy-retrieve's DeployNotification type
// (`notifications?: DeployNotification | DeployNotification[]`, each
// `{ messageCode, messageText }`) as `sf project deploy start|validate|report
// --json` returns it under `result`. The fixture is derived from that type and
// scrubbed; the real message text is not reproduced (no captured deploy has
// returned a notification yet — see test/fixtures/sf-2.161.16/README.md).
const FIXTURE = fs.readFileSync(
  new URL('../fixtures/sf-2.161.16/project-deploy-report.notifications.json', import.meta.url),
  'utf8',
);

// Deploy job ids are made up; the captured fixtures carry the placeholder
// `<deploy-id>` where the real id was (see the fixtures README).
const JOB = '0Af000000000001AAA';
const OTHER_JOB = '0Af000000000002AAA';
const withId = (text, id) => text.replaceAll('"<deploy-id>"', JSON.stringify(id));

beforeEach(() => vi.resetAllMocks());

describe('deploy advisories (DeployNotification)', () => {
  it('G03: reads a single notification from deploy or validate JSON', () => {
    expect(advisories.extractAdvisories(FIXTURE)).toEqual([
      {
        code: 'ApexApiVersionRetirement',
        message: '<message text naming the Apex classes saved at a retiring API version>',
      },
    ]);
  });

  it('G03: reads an array of notifications, a bare result, and a failure envelope\'s data', () => {
    const list = [
      { messageCode: 'ApexApiVersionRetirement', messageText: 'a' },
      { messageCode: 'SomeOtherAdvisory', messageText: 'b' },
    ];
    expect(advisories.extractAdvisories({ status: 1, result: { notifications: list } }).map((a) => a.code))
      .toEqual(['ApexApiVersionRetirement', 'SomeOtherAdvisory']);
    expect(advisories.extractAdvisories({ notifications: list[1] })).toEqual([{ code: 'SomeOtherAdvisory', message: 'b' }]);
    expect(advisories.extractAdvisories({ status: 1, name: 'DeployFailed', data: { notifications: list[0] } }))
      .toEqual([{ code: 'ApexApiVersionRetirement', message: 'a' }]);
    expect(advisories.extractAdvisories('not json')).toEqual([]);
    expect(advisories.extractAdvisories({ status: 0, result: { success: true } })).toEqual([]);
  });

  it('G03: the gate blocks only the chosen advisory types ("*" for any)', () => {
    const found = [{ code: 'ApexApiVersionRetirement', message: 'a' }, { code: 'Other', message: 'b' }];
    expect(advisories.blockingAdvisories(found, [])).toEqual([]);
    expect(advisories.blockingAdvisories(found, ['ApexApiVersionRetirement']).map((a) => a.code)).toEqual(['ApexApiVersionRetirement']);
    expect(advisories.blockingAdvisories(found, ['*'])).toHaveLength(2);
    expect(advisories.blockingAdvisories(found, undefined)).toEqual([]);
  });

  it('G03: formats advisories for a PR comment and a notification', () => {
    const found = [{ code: 'ApexApiVersionRetirement', message: 'Classes at API 31.0-40.0 | retire' }];
    const md = advisories.formatAdvisoriesMarkdown(found, { blocking: found });
    expect(md).toContain('**Salesforce advisories:**');
    expect(md).toContain('`ApexApiVersionRetirement` (blocks: deployment.advisories.failOn)');
    expect(advisories.formatAdvisoriesMarkdown([])).toBe('');
    expect(advisories.formatAdvisoriesText(found)).toBe('Salesforce advisories: ApexApiVersionRetirement — Classes at API 31.0-40.0 | retire');
    expect(advisories.formatAdvisoriesText([])).toBe('');
  });

  it('G03: fetches the advisories of a named deploy job by --job-id, never --use-most-recent', async () => {
    execa.mockResolvedValueOnce({ stdout: withId(FIXTURE, JOB) });
    const found = await advisories.fetchDeployAdvisories(JOB, 'dev');
    expect(execa).toHaveBeenCalledWith(
      'sf',
      ['project', 'deploy', 'report', '--job-id', JOB, '--target-org', 'dev', '--json'],
      expect.objectContaining({ reject: false }),
    );
    expect(execa.mock.calls[0][1]).not.toContain('--use-most-recent');
    expect(found.map((a) => a.code)).toEqual(['ApexApiVersionRetirement']);
  });

  it('G03: a report that cannot be read yields null, never an exception', async () => {
    execa.mockRejectedValueOnce(new Error('spawn sf ENOENT'));
    expect(await advisories.fetchDeployAdvisories(JOB, 'dev')).toBeNull();
    execa.mockResolvedValueOnce({ stdout: '{"status":1,"name":"NoOrgFound","message":"x"}', exitCode: 1 });
    expect(await advisories.fetchDeployAdvisories(JOB, 'dev')).toBeNull();
  });
});

describe('G03: deployment.advisories.failOn config key', () => {
  it('G03: is in the config template (empty: no gate) and accepted by the schema', async () => {
    const template = JSON.parse(fs.readFileSync(new URL('../../src/templates/sfdt.config.json', import.meta.url), 'utf8'));
    expect(template.deployment.advisories).toEqual({ failOn: [] });
    const schema = JSON.parse(fs.readFileSync(new URL('../../src/lib/config-schema.json', import.meta.url), 'utf8'));
    expect(schema.properties.deployment.properties.advisories.properties.failOn.type).toBe('array');
  });

  it('G03: checkDeployAdvisories gates nothing and calls nothing without failOn', async () => {
    const r = await advisories.checkDeployAdvisories({ deployment: {} });
    expect(r).toMatchObject({ checked: false, found: false, failed: false, advisories: [], blocking: [] });
    expect(execa).not.toHaveBeenCalled();
  });
});

describe('G03: a configured gate never passes on a result it could not read', () => {
  const failOn = ['ApexApiVersionRetirement'];

  it('G03: readDeployResult tells "read, no advisories" from "could not read"', () => {
    expect(advisories.readDeployResult('{"status":0,"result":{"done":true,"success":true,"status":"Succeeded"}}'))
      .toEqual({ advisories: [], reason: null });
    expect(advisories.readDeployResult(FIXTURE).advisories.map((a) => a.code)).toEqual(['ApexApiVersionRetirement']);
    for (const bad of ['this is not json {', '{}', '[]', '"text"', '', null, '{"status":0,"result":{}}',
      '{"status":1,"name":"NoOrgFound","message":"No default environment found."}']) {
      const r = advisories.readDeployResult(bad);
      expect(r.advisories, String(bad)).toBeNull();
      expect(r.reason, String(bad)).toMatch(/\S/);
    }
    // An sf error envelope names the error.
    expect(advisories.readDeployResult('{"status":1,"name":"NoOrgFound","message":"No default environment found."}').reason)
      .toContain('NoOrgFound');
  });

  it('G03: preflight --deploy-result with unparseable text fails the gate with a reason', async () => {
    const r = await advisories.checkDeployAdvisories(
      { deployment: { advisories: { failOn } } },
      { file: 'bad.json', readFile: async () => 'this is not json {' },
    );
    expect(r).toMatchObject({ checked: true, found: false, failed: true });
    expect(r.message).toMatch(/could not read/i);
    expect(r.message).toContain('bad.json');
  });

  it('G03: preflight --deploy-result {} (not a deploy result) fails the gate', async () => {
    const r = await advisories.checkDeployAdvisories(
      { deployment: { advisories: { failOn } } },
      { file: 'empty.json', readFile: async () => '{}' },
    );
    expect(r).toMatchObject({ checked: true, found: false, failed: true });
    expect(r.message).toMatch(/not a deploy or validate result/i);
  });

  it('G03: preflight --deploy-result naming a missing file fails the gate', async () => {
    const r = await advisories.checkDeployAdvisories(
      { deployment: { advisories: { failOn } } },
      { file: 'missing.json', readFile: async () => { throw Object.assign(new Error('ENOENT: no such file'), { code: 'ENOENT' }); } },
    );
    expect(r).toMatchObject({ checked: true, found: false, failed: true });
    expect(r.message).toContain('missing.json');
  });

  it('G03: a readable result with no advisories passes the configured gate', async () => {
    const r = await advisories.checkDeployAdvisories(
      { deployment: { advisories: { failOn } } },
      { file: 'ok.json', readFile: async () => '{"status":0,"result":{"done":true,"success":true}}' },
    );
    expect(r).toMatchObject({ checked: true, found: true, failed: false, advisories: [], blocking: [] });
  });

  it('G03: with failOn empty a --deploy-result file is not read, only warned about', async () => {
    const readFile = vi.fn();
    const r = await advisories.checkDeployAdvisories({ deployment: {} }, { file: 'x.json', readFile });
    expect(readFile).not.toHaveBeenCalled();
    expect(r).toMatchObject({ checked: false, failed: false });
    expect(r.warning).toMatch(/failOn is empty/);
  });

  it('G03: evaluateAdvisoryGate fails an unread result only when failOn lists something', () => {
    const unread = { advisories: null, reason: 'sf project deploy report printed no JSON' };
    const gated = advisories.evaluateAdvisoryGate(unread, failOn);
    expect(gated).toMatchObject({ readable: false, failed: true, blocking: [] });
    expect(gated.message).toContain('sf project deploy report printed no JSON');
    const ungated = advisories.evaluateAdvisoryGate(unread, []);
    expect(ungated).toMatchObject({ readable: false, failed: false });
    expect(ungated.message).toMatch(/could not read/i);
    const clean = advisories.evaluateAdvisoryGate({ advisories: [], reason: null }, failOn);
    expect(clean).toMatchObject({ readable: true, failed: false, message: null });
  });

  it('G03: deployOutcome fails the outcome on a failed gate and keeps whether Salesforce completed the run', () => {
    const blocked = advisories.evaluateAdvisoryGate({ advisories: [{ code: 'ApexApiVersionRetirement', message: 'm' }], reason: null }, failOn);
    const unread = advisories.evaluateAdvisoryGate({ advisories: null, reason: 'empty' }, failOn);
    const passing = advisories.evaluateAdvisoryGate({ advisories: [], reason: null }, failOn);

    const gated = advisories.deployOutcome(true, blocked);
    expect(gated).toEqual({ ok: false, salesforceOk: true, advisoryGate: { failed: true, unread: false, blocking: ['ApexApiVersionRetirement'] } });
    expect(advisories.formatGateFailureText(gated)).toBe(
      'Salesforce completed the deploy and the metadata is in the org, but the advisory gate (deployment.advisories.failOn) failed: blocking advisories ApexApiVersionRetirement.',
    );
    expect(advisories.formatGateFailureText(gated, { validation: true })).toMatch(/^Salesforce completed the validation \(no changes applied\), but/);

    const notRead = advisories.deployOutcome(true, unread);
    expect(notRead).toMatchObject({ ok: false, advisoryGate: { unread: true, blocking: [] } });
    expect(advisories.formatGateFailureText(notRead)).toMatch(/failed: the deploy report could not be read\.$/);

    // Salesforce rejected the run: no "completed" claim, the gate is still named.
    const both = advisories.deployOutcome(false, blocked);
    expect(both).toMatchObject({ ok: false, salesforceOk: false });
    expect(advisories.formatGateFailureText(both)).toBe('The advisory gate (deployment.advisories.failOn) also failed: blocking advisories ApexApiVersionRetirement.');

    expect(advisories.deployOutcome(true, passing)).toEqual({ ok: true, salesforceOk: true, advisoryGate: null });
    expect(advisories.deployOutcome(true, null)).toEqual({ ok: true, salesforceOk: true, advisoryGate: null });
    expect(advisories.formatGateFailureText(advisories.deployOutcome(true, null))).toBe('');
  });

  it('G03: fetchDeployResult carries the reason a report could not be read', async () => {
    execa.mockResolvedValueOnce({ stdout: 'not json at all', exitCode: 0 });
    const r = await advisories.fetchDeployResult(JOB, 'dev');
    expect(r.advisories).toBeNull();
    expect(r.reason).toMatch(/sf project deploy report/);
    execa.mockRejectedValueOnce(new Error('spawn sf ENOENT'));
    expect((await advisories.fetchDeployResult(JOB, 'dev')).reason).toContain('ENOENT');
  });

  it('G03: an unread result is said in the PR comment and the notification, not left out', () => {
    expect(advisories.formatAdvisoriesMarkdown([], { unread: true })).toMatch(/could not be read/);
    expect(advisories.formatAdvisoriesText([], { unread: true })).toMatch(/could not be read/);
  });
});

// Real deploy results from a live API 68.0 org (2026-12-21), scrubbed. Over
// SOAP the `notifications` key is absent; over REST it is []. Real results
// carry keys the hand-built fixture did not (deployExtensionResults, zipSize,
// numberFiles, startDate, completedDate, and deployUrl on start).
describe('G03: real deploy results with no advisories', () => {
  const real = (name) => fs.readFileSync(new URL(`../fixtures/sf-2.161.16/${name}.json`, import.meta.url), 'utf8');
  const CASES = [
    ['project-deploy-report.soap-no-notifications', false],
    ['project-deploy-start.dry-run-soap', false],
    ['project-deploy-start.rest-empty-notifications', true],
  ];

  it('G03: the captured results are the shapes the fixtures README describes', () => {
    for (const [name, hasKey] of CASES) {
      const r = JSON.parse(real(name)).result;
      expect('notifications' in r, name).toBe(hasKey);
      if (hasKey) expect(r.notifications, name).toEqual([]);
      for (const k of ['deployExtensionResults', 'zipSize', 'numberFiles', 'startDate', 'completedDate']) {
        expect(k in r, `${name} ${k}`).toBe(true);
      }
    }
    // Over SOAP `report` gives numberFiles and zipSize as strings.
    const soap = JSON.parse(real('project-deploy-report.soap-no-notifications')).result;
    expect(typeof soap.numberFiles).toBe('string');
    expect(typeof soap.zipSize).toBe('string');
  });

  it('G03: a real result with no notifications key, or an empty list, reads as "no advisories", not "could not read"', () => {
    for (const [name] of CASES) {
      expect(advisories.readDeployResult(real(name)), name).toEqual({ advisories: [], reason: null });
    }
  });

  it('G03: a configured gate passes on real results with no advisories', () => {
    for (const [name] of CASES) {
      const gate = advisories.evaluateAdvisoryGate(advisories.readDeployResult(real(name)), ['ApexApiVersionRetirement']);
      expect(gate, name).toMatchObject({ readable: true, failed: false, advisories: [], blocking: [], message: null });
    }
  });

  it('G03: the hand-built notifications fixture carries the keys real results carry', () => {
    const r = JSON.parse(FIXTURE).result;
    for (const k of ['deployExtensionResults', 'zipSize', 'numberFiles', 'startDate', 'completedDate']) {
      expect(k in r, k).toBe(true);
    }
  });
});

// G03 binding: the deploy cache `sf project deploy report --use-most-recent`
// reads is global to the machine (plugin-deploy-retrieve 4.4.7,
// lib/utils/deployCache.js: `isGlobal: true`; `resolveLatest` takes the newest
// key of any project or org), so the advisories are read by the job id of the
// run they belong to, and the report is checked to be that job.
describe('G03: advisories are read from the intended deploy job only', () => {
  const failOn = ['ApexApiVersionRetirement'];
  const real = (name) => fs.readFileSync(new URL(`../fixtures/sf-2.161.16/${name}.json`, import.meta.url), 'utf8');

  it('G03: reads the job id from start --async --json output', () => {
    expect(advisories.deployJobIdFrom(withId(real('project-deploy-start.async'), JOB))).toBe(JOB);
    // A 15-character id is accepted as sf accepts it (Flags.salesforceId length 'both').
    expect(advisories.deployJobIdFrom({ status: 0, result: { id: JOB.slice(0, 15) } })).toBe(JOB.slice(0, 15));
    for (const bad of ['', 'not json', '{}', '{"status":0,"result":{"id":"<deploy-id>"}}',
      '{"status":0,"result":{"id":"0Ab000000000001AAA"}}', '{"status":0,"result":{"id":"--use-most-recent"}}',
      '{"status":0,"result":{"status":"Nothing to deploy","files":[]}}', null]) {
      expect(advisories.deployJobIdFrom(bad), String(bad)).toBeNull();
    }
  });

  it('G03: reads the job id from the "Deploy ID:" line sf prints for people', () => {
    const text = fs.readFileSync(new URL('../fixtures/sf-2.161.16/project-deploy-validate.failed.txt', import.meta.url), 'utf8');
    expect(advisories.deployJobIdFromText(text.replaceAll('<deploy-id>', JOB))).toBe(JOB);
    expect(advisories.deployJobIdFromText(`\u001b[1mDeploy ID:\u001b[22m \u001b[1m${JOB}\u001b[22m\n`)).toBe(JOB);
    // The first one is the run's own; an id in other text is not taken.
    expect(advisories.deployJobIdFromText(`Deploy ID: ${JOB}\nDeploy ID: ${OTHER_JOB}\n`)).toBe(JOB);
    for (const none of [text, `Foo ${JOB}\n`, 'Deploy ID: 0Af123\n', `Deploy ID: ${JOB}A\n`, `Deploy ID: ${JOB.slice(0, 16)}`, '', null]) {
      expect(advisories.deployJobIdFromText(none), String(none)).toBeNull();
    }
  });

  it('G03: a job that has not finished is unread, never "no advisories"', async () => {
    for (const holder of [{ id: JOB, done: false, status: 'InProgress', success: false }, JSON.parse(withId(real('project-deploy-start.async'), JOB)).result]) {
      const r = advisories.readDeployResult({ status: 0, result: holder });
      expect(r).toMatchObject({ advisories: null, unfinished: true });
      expect(advisories.evaluateAdvisoryGate(r, failOn)).toMatchObject({ failed: true, readable: false });
    }
  });

  it('G03: with no job id nothing is fetched and the result is unread', async () => {
    for (const id of [null, undefined, '', 'latest', '0Af1']) {
      const r = await advisories.fetchDeployResult(id, 'dev');
      expect(r.advisories, String(id)).toBeNull();
      expect(r.reason, String(id)).toMatch(/job id/);
    }
    expect(execa).not.toHaveBeenCalled();
  });

  it('G03: a report of another job than the one asked for is not used', async () => {
    execa.mockResolvedValueOnce({ stdout: withId(FIXTURE, OTHER_JOB), exitCode: 0 });
    const r = await advisories.fetchDeployResult(JOB, 'dev');
    expect(r.advisories).toBeNull();
    expect(r.reason).toContain(OTHER_JOB);
    // A report with no id at all is not taken for the job either.
    execa.mockResolvedValueOnce({ stdout: '{"status":0,"result":{"done":true,"success":true}}', exitCode: 0 });
    expect((await advisories.fetchDeployResult(JOB, 'dev')).advisories).toBeNull();
    // The 18-character id sf returns matches the 15-character id asked for.
    execa.mockResolvedValueOnce({ stdout: withId(FIXTURE, JOB), exitCode: 0 });
    expect((await advisories.fetchDeployResult(JOB.slice(0, 15), 'dev')).advisories.map((a) => a.code)).toEqual(['ApexApiVersionRetirement']);
  });

  describe('preflight with no --deploy-result', () => {
    let dir;
    beforeEach(() => { dir = fs.mkdtempSync(`${os.tmpdir()}/sfdt-g03-bind-`); });
    afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));
    const config = (extra = {}) => ({ _projectRoot: dir, defaultOrg: 'dev', deployment: { advisories: { failOn } }, ...extra });
    const saveSnapshot = (data) => {
      fs.mkdirSync(`${dir}/logs`, { recursive: true });
      fs.writeFileSync(`${dir}/logs/deploy-summary-latest.json`, JSON.stringify(data));
    };

    it('G03: reads the job this project\'s last sfdt deploy saved, for the same org, by --job-id', async () => {
      saveSnapshot({ validation: true, ok: true, org: 'dev', jobId: JOB });
      execa.mockResolvedValueOnce({ stdout: withId(FIXTURE, JOB), exitCode: 0 });
      const r = await advisories.checkDeployAdvisories(config());
      expect(execa.mock.calls[0][1]).toEqual(['project', 'deploy', 'report', '--job-id', JOB, '--target-org', 'dev', '--json']);
      expect(r).toMatchObject({ checked: true, found: true, failed: true });
      expect(r.blocking.map((a) => a.code)).toEqual(['ApexApiVersionRetirement']);
    });

    it('G03: never takes the machine\'s latest job: no saved job, an old snapshot without one, or another org\'s fails the gate', async () => {
      const cases = [
        ['no snapshot', null, /no deploy or validation/i],
        ['snapshot written before job ids were saved', { validation: true, ok: true, org: 'dev' }, /no job id/i],
        ['snapshot of another org', { validation: true, ok: true, org: 'uat', jobId: JOB }, /"uat", not "dev"/],
        ['snapshot with a malformed job id', { validation: true, ok: true, org: 'dev', jobId: '--use-most-recent' }, /no job id/i],
      ];
      for (const [name, snapshot, why] of cases) {
        fs.rmSync(`${dir}/logs`, { recursive: true, force: true });
        if (snapshot) saveSnapshot(snapshot);
        const r = await advisories.checkDeployAdvisories(config());
        expect(r, name).toMatchObject({ checked: true, found: false, failed: true });
        expect(r.message, name).toMatch(why);
        expect(r.message, name).toMatch(/sfdt deploy --smart --dry-run/);
        expect(r.message, name).toMatch(/--deploy-result/);
      }
      expect(execa).not.toHaveBeenCalled();
    });

    // What a smart deploy saves since it keeps the advisories it read.
    const READ = { jobId: JOB, readAt: '2026-12-22T10:00:00.000Z', complete: true, found: [] };
    const RUN = { validation: true, ok: true, org: 'dev', jobId: JOB, jobOrg: 'dev', jobAdvisories: READ };
    const BLOCKED = [{ code: 'ApexApiVersionRetirement', message: 'x' }];

    it('G03: gates on the advisories saved with the job, and does not ask sf for them again', async () => {
      saveSnapshot(RUN);
      expect(await advisories.checkDeployAdvisories(config())).toMatchObject({ checked: true, found: true, failed: false, advisories: [] });
      saveSnapshot({ ...RUN, jobAdvisories: { ...READ, found: [{ code: 'Other', message: 'y' }] } });
      expect(await advisories.checkDeployAdvisories(config())).toMatchObject({ found: true, failed: false, advisories: [{ code: 'Other' }] });
      saveSnapshot({ ...RUN, jobAdvisories: { ...READ, found: BLOCKED } });
      const r = await advisories.checkDeployAdvisories(config());
      expect(r).toMatchObject({ found: true, failed: true, blocking: BLOCKED });
      // The reader sees which run it is and how old.
      expect(r.message).toContain(`job ${JOB}, read 2026-12-22T10:00:00.000Z`);
      expect(execa).not.toHaveBeenCalled();
    });

    it('G03: a summary with a job id and no saved advisories (an older one) still goes through sf project deploy report', async () => {
      for (const older of [{ jobOrg: 'dev' }, {}]) {
        execa.mockReset();
        execa.mockResolvedValueOnce({ stdout: withId(real('project-deploy-report.soap-no-notifications'), JOB), exitCode: 0 });
        saveSnapshot({ validation: true, ok: true, org: 'dev', jobId: JOB, ...older });
        expect(await advisories.checkDeployAdvisories(config())).toMatchObject({ found: true, failed: false });
        expect(execa.mock.calls.map((c) => c[1])).toEqual([['project', 'deploy', 'report', '--job-id', JOB, '--target-org', 'dev', '--json']]);
      }
    });

    it('G03: saved advisories never make a job of another org, an alias, an unread or unfinished job, or no job pass the gate', async () => {
      const cases = [
        ['another org', { ...RUN, org: 'uat', jobOrg: 'uat' }, /was for "uat", not "dev"/],
        ['another org, this org\'s later run', { ...RUN, jobOrg: 'uat' }, /was for "uat", not "dev"/],
        ['the username of the alias', { ...RUN, jobOrg: 'user@example.invalid' }, /was for "user@example.invalid", not "dev"/],
        ['no job', { ...RUN, jobId: null, jobOrg: null }, /no job id/],
        ['a malformed job id', { ...RUN, jobId: '--use-most-recent' }, /no job id/],
        ['the advisories of another job', { ...RUN, jobAdvisories: { ...READ, jobId: OTHER_JOB } }, /not usable/],
        ['not finished', { ...RUN, jobAdvisories: { ...READ, complete: false, reason: 'the deploy has not finished (status InProgress)' } }, /has not finished/],
        ['not read', { ...RUN, jobAdvisories: { ...READ, complete: false, reason: 'sf project deploy report: not JSON' } }, /not JSON/],
      ];
      for (const [name, snapshot, why] of cases) {
        saveSnapshot(snapshot);
        const r = await advisories.checkDeployAdvisories(config());
        expect(r, name).toMatchObject({ checked: true, found: false, failed: true });
        expect(r.message, name).toMatch(why);
      }
      fs.writeFileSync(`${dir}/logs/deploy-summary-latest.json`, `${JSON.stringify(RUN)} trailing`);
      expect(await advisories.checkDeployAdvisories(config())).toMatchObject({ found: false, failed: true });
      saveSnapshot(RUN);
      expect(await advisories.checkDeployAdvisories(config({ defaultOrg: undefined }))).toMatchObject({ found: false, failed: true });
      expect(execa).not.toHaveBeenCalled();
    });

    it('G03: malformed saved advisories are unread, not empty', async () => {
      const without = (key) => Object.fromEntries(Object.entries(READ).filter(([k]) => k !== key));
      const bad = [
        null, [], 'none', 0, {}, without('found'), without('complete'), without('readAt'), without('jobId'),
        { ...READ, complete: 'true' }, { ...READ, readAt: 'yesterday' }, { ...READ, readAt: 5 },
        { ...READ, found: null }, { ...READ, found: {} }, { ...READ, found: ['ApexApiVersionRetirement'] },
        { ...READ, found: [null] }, { ...READ, found: [{ message: 'x' }] }, { ...READ, found: [{ code: 7, message: 'x' }] },
      ];
      for (const jobAdvisories of bad) {
        saveSnapshot({ ...RUN, jobAdvisories });
        const r = await advisories.checkDeployAdvisories(config());
        expect(r, JSON.stringify(jobAdvisories)).toMatchObject({ checked: true, found: false, failed: true });
        expect(r.message, JSON.stringify(jobAdvisories)).toMatch(/not usable/);
      }
      expect(execa).not.toHaveBeenCalled();
    });

    it('G03: a saved job whose report turns out to be another job fails the gate', async () => {
      saveSnapshot({ validation: true, ok: true, org: 'dev', jobId: JOB });
      execa.mockResolvedValueOnce({ stdout: withId(real('project-deploy-report.soap-no-notifications'), OTHER_JOB), exitCode: 0 });
      const r = await advisories.checkDeployAdvisories(config());
      expect(r).toMatchObject({ checked: true, found: false, failed: true });
      expect(r.message).toContain(OTHER_JOB);
    });
  });
});
