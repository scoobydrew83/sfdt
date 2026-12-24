/**
 * Tests for flow-deploy-runner — mocks execa so the runner doesn't shell
 * out to the real `sf` CLI. Each test asserts the spawned argv plus the
 * structured return shape.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

const execaCalls = [];
let execaImpl = async () => ({ exitCode: 0, stdout: '{}', stderr: '' });

vi.mock('execa', () => ({
  execa: vi.fn(async (cmd, args, opts) => {
    execaCalls.push({ cmd, args, opts });
    return execaImpl(cmd, args, opts);
  }),
}));

// The runner reads the target org's id and username (one sf org display, via
// org-session) to check the id against the browser's org before it runs
// anything, and then names that username to sf. Answered here, per alias, so
// the execa mock below only ever sees the runner's own calls.
const ORG_ID = '00D000000000001AAA'; // placeholder in the shape of an org id
const OTHER_ORG_ID = '00D000000000002AAA';
const usernameOf = (alias) => `${alias}-user@example.invalid`;
let orgIds = {};
let usernames = {};
const getOrgIdCalls = [];
vi.mock('../../src/lib/org-session.js', () => ({
  getOrgIdentity: vi.fn(async (alias) => {
    getOrgIdCalls.push(alias);
    if (!orgIds[alias]) return null;
    return { id: orgIds[alias], username: alias in usernames ? usernames[alias] : usernameOf(alias) };
  }),
}));

vi.mock('../../src/lib/config.js', () => ({
  loadConfig: vi.fn(async () => ({
    _projectRoot: '/project',
    _configDir: '/project/.sfdt',
    defaultOrg: 'dev',
  })),
  ConfigError: class extends Error {},
}));

import { runFlowDeploy } from '../../src/lib/flow-deploy-runner.js';

beforeEach(() => {
  execaCalls.length = 0;
  getOrgIdCalls.length = 0;
  usernames = {};
  orgIds = { dev: ORG_ID, 'prod-alias': ORG_ID };
  execaImpl = async () => ({
    exitCode: 0,
    stdout: JSON.stringify({
      status: 0,
      result: {
        id: '0Af000000000001',
        status: 'Succeeded',
        numberComponentsTotal: 1,
        numberComponentErrors: 0,
        numberTestsCompleted: 0,
        details: { componentFailures: [] },
      },
    }),
    stderr: '',
  });
});

describe('runFlowDeploy', () => {
  it('validates required flowApiName', async () => {
    const r = await runFlowDeploy({});
    expect(r.ok).toBe(false);
    expect(r.code).toBe('REQUEST_INVALID');
  });

  it('rejects developer names that aren\'t valid Salesforce identifiers', async () => {
    const r = await runFlowDeploy({ orgId: ORG_ID, flowApiName: 'Has Space' });
    expect(r.ok).toBe(false);
    expect(r.code).toBe('REQUEST_INVALID');
  });

  it('spawns sf project deploy start with the right argv', async () => {
    const r = await runFlowDeploy({ orgId: ORG_ID, flowApiName: 'EB_Report_Record_Upload_File' });
    expect(r.ok).toBe(true);
    expect(execaCalls).toHaveLength(1);
    const { cmd, args } = execaCalls[0];
    expect(cmd).toBe('sf');
    expect(args).toContain('project');
    expect(args).toContain('deploy');
    expect(args).toContain('start');
    expect(args).toContain('--metadata');
    expect(args).toContain('Flow:EB_Report_Record_Upload_File');
    // The org is named by the username the org check resolved the alias to.
    expect(args[args.indexOf('--target-org') + 1]).toBe(usernameOf('dev'));
    expect(args).toContain('--json');
  });

  it('passes --dry-run when validateOnly is true', async () => {
    await runFlowDeploy({ orgId: ORG_ID, flowApiName: 'My_Flow', validateOnly: true });
    expect(execaCalls[0].args).toContain('--dry-run');
  });

  it('omits --dry-run by default', async () => {
    await runFlowDeploy({ orgId: ORG_ID, flowApiName: 'My_Flow' });
    expect(execaCalls[0].args).not.toContain('--dry-run');
  });

  it('honours an explicit targetOrg', async () => {
    await runFlowDeploy({ orgId: ORG_ID, flowApiName: 'My_Flow', targetOrg: 'prod-alias' });
    const targetIdx = execaCalls[0].args.indexOf('--target-org');
    expect(execaCalls[0].args[targetIdx + 1]).toBe(usernameOf('prod-alias'));
    expect(getOrgIdCalls).toEqual(['prod-alias']);
  });

  it('rejects a malformed targetOrg before invoking sf (defence in depth vs bridge contract)', async () => {
    const r = await runFlowDeploy({ orgId: ORG_ID, flowApiName: 'My_Flow', targetOrg: '--flag-injection' });
    expect(r.ok).toBe(false);
    expect(r.code).toBe('REQUEST_INVALID');
    expect(execaCalls).toHaveLength(0);
  });

  it('rejects an over-length targetOrg', async () => {
    const r = await runFlowDeploy({ orgId: ORG_ID, flowApiName: 'My_Flow', targetOrg: 'a'.repeat(81) });
    expect(r.ok).toBe(false);
    expect(r.code).toBe('REQUEST_INVALID');
    expect(execaCalls).toHaveLength(0);
  });

  it('returns a structured success report on a successful deploy', async () => {
    const r = await runFlowDeploy({ orgId: ORG_ID, flowApiName: 'My_Flow' });
    expect(r.ok).toBe(true);
    expect(r.data.status).toBe('Succeeded');
    expect(r.data.deployId).toBe('0Af000000000001');
    expect(r.data.numberComponentsTotal).toBe(1);
    expect(r.data.componentFailures).toEqual([]);
    expect(r.data.summary).toMatch(/deployed to dev/);
  });

  it('a successful deploy does not forward the raw sf output, which names the instance, a user and local paths', async () => {
    // The keys `sf project deploy start --json` returned from an org at API 68.0 (Salesforce CLI
    // 2.161.16) that identify something; every value here is a placeholder.
    const raw = JSON.stringify({
      status: 0,
      result: {
        id: '0Af000000000001AAA',
        status: 'Succeeded',
        success: true,
        createdBy: '005000000000001AAA',
        createdByName: 'Placeholder User',
        deployUrl: 'https://example.invalid/lightning/setup/DeployStatus/page?address=%2Fchangemgmt%2F0Af000000000001AAA',
        numberComponentsTotal: 1,
        numberComponentErrors: 0,
        numberTestsCompleted: 0,
        details: { componentFailures: [] },
        files: [{ fullName: 'My_Flow', type: 'Flow', state: 'Changed', filePath: '/placeholder/project/force-app/main/default/flows/My_Flow.flow-meta.xml' }],
      },
    });
    execaImpl = async () => ({ exitCode: 0, stdout: raw, stderr: '' });

    const r = await runFlowDeploy({ orgId: ORG_ID, flowApiName: 'My_Flow' });

    expect(r.ok).toBe(true);
    expect(r.data).toMatchObject({ status: 'Succeeded', deployId: '0Af000000000001AAA', numberComponentsTotal: 1 });
    // The field stays, so a client that reads it still gets a string.
    expect(r.data.stdout).toBe('');
    const sent = JSON.stringify(r.data);
    for (const identifying of ['example.invalid', '005000000000001AAA', 'Placeholder User', '/placeholder/project']) {
      expect(sent).not.toContain(identifying);
    }
  });

  it('a deploy that did not succeed still carries the start of the sf output, where the error message is', async () => {
    const raw = JSON.stringify({ status: 1, name: 'DeployFailed', message: 'Something the structured fields do not carry', exitCode: 1 });
    execaImpl = async () => ({ exitCode: 1, stdout: raw, stderr: '' });

    const r = await runFlowDeploy({ orgId: ORG_ID, flowApiName: 'My_Flow' });

    expect(r.ok).toBe(true);
    expect(r.data.status).toBe('Failed');
    expect(r.data.stdout).toBe(raw);
  });

  it('surfaces componentFailures when sf reports a Failed deploy', async () => {
    execaImpl = async () => ({
      exitCode: 1,
      stdout: JSON.stringify({
        status: 1,
        result: {
          id: '0Af000000000002',
          status: 'Failed',
          numberComponentsTotal: 1,
          numberComponentErrors: 1,
          details: {
            componentFailures: [
              {
                fullName: 'Flow.My_Flow',
                problem: 'Variable does not exist',
                problemType: 'Error',
              },
            ],
          },
        },
      }),
      stderr: '',
    });
    const r = await runFlowDeploy({ orgId: ORG_ID, flowApiName: 'My_Flow' });
    expect(r.ok).toBe(true); // bridge returns ok:true with structured data
    expect(r.data.status).toBe('Failed');
    expect(r.data.componentFailures).toHaveLength(1);
    expect(r.data.componentFailures[0].problem).toMatch(/Variable does not exist/);
    expect(r.data.summary).toMatch(/Deploy failed/);
  });

  it('returns INTERNAL_ERROR when sf CLI returns non-JSON output', async () => {
    execaImpl = async () => ({ exitCode: 0, stdout: 'not-json', stderr: '' });
    const r = await runFlowDeploy({ orgId: ORG_ID, flowApiName: 'My_Flow' });
    expect(r.ok).toBe(false);
    expect(r.code).toBe('INTERNAL_ERROR');
    expect(r.error).toMatch(/non-JSON/);
  });
});

describe('runFlowDeploy — the browser org must be the target org', () => {
  it('U151: refuses with ORG_MISMATCH when the target org is another org, before any sf call', async () => {
    orgIds = { dev: OTHER_ORG_ID };
    const r = await runFlowDeploy({ flowApiName: 'My_Flow', orgId: ORG_ID });
    expect(r.ok).toBe(false);
    expect(r.code).toBe('ORG_MISMATCH');
    expect(r.error).toContain('"dev"');
    expect(r.error).toMatch(/Nothing was deployed/);
    expect(getOrgIdCalls).toEqual(['dev']);
    expect(execaCalls).toHaveLength(0);
  });

  it('U151: checks the org it is about to deploy to, not the default one', async () => {
    orgIds = { dev: ORG_ID, 'prod-alias': OTHER_ORG_ID };
    const r = await runFlowDeploy({ flowApiName: 'My_Flow', targetOrg: 'prod-alias', orgId: ORG_ID });
    expect(r.code).toBe('ORG_MISMATCH');
    expect(getOrgIdCalls).toEqual(['prod-alias']);
    expect(execaCalls).toHaveLength(0);
  });

  it('U151: refuses a check-only deploy for the wrong org too', async () => {
    orgIds = { dev: OTHER_ORG_ID };
    const r = await runFlowDeploy({ flowApiName: 'My_Flow', validateOnly: true, orgId: ORG_ID });
    expect(r.code).toBe('ORG_MISMATCH');
    expect(execaCalls).toHaveLength(0);
  });

  it('U151: refuses with ORG_UNVERIFIED when the target org id cannot be read', async () => {
    orgIds = {};
    const r = await runFlowDeploy({ flowApiName: 'My_Flow', orgId: ORG_ID });
    expect(r.ok).toBe(false);
    expect(r.code).toBe('ORG_UNVERIFIED');
    expect(r.error).toContain('sf org display --target-org dev');
    expect(execaCalls).toHaveLength(0);
  });

  it('U151: refuses without an org id, and with one that is not an org id', async () => {
    for (const orgId of [undefined, '', 'dev', '001000000000001AAA', 42]) {
      const r = await runFlowDeploy({ flowApiName: 'My_Flow', orgId });
      expect(r.ok).toBe(false);
      expect(r.code).toBe('REQUEST_INVALID');
    }
    expect(execaCalls).toHaveLength(0);
  });

  it('U151: deploys to the username the check resolved, and does not name the alias to sf again', async () => {
    const r = await runFlowDeploy({ flowApiName: 'My_Flow', orgId: ORG_ID });
    expect(r.ok).toBe(true);
    expect(getOrgIdCalls).toEqual(['dev']);
    const { args } = execaCalls[0];
    expect(args[args.indexOf('--target-org') + 1]).toBe(usernameOf('dev'));
    expect(args).not.toContain('dev');
    // The summary still names the alias the user knows, not the username.
    expect(r.data.summary).toBe('Flow "My_Flow" deployed to dev');
  });

  it('U151: refuses with ORG_UNVERIFIED when the username behind the alias cannot be used', async () => {
    for (const username of [null, undefined, '', '--target-org', '-u', 'two words', 7]) {
      usernames = { dev: username };
      const r = await runFlowDeploy({ flowApiName: 'My_Flow', orgId: ORG_ID });
      expect(r.ok, String(username)).toBe(false);
      expect(r.code).toBe('ORG_UNVERIFIED');
      expect(r.error).toMatch(/Nothing was deployed/);
    }
    expect(execaCalls).toHaveLength(0);
  });

  it('U151: deploys when the browser gave the 15-character form of the same id', async () => {
    const r = await runFlowDeploy({ flowApiName: 'My_Flow', orgId: ORG_ID.slice(0, 15) });
    expect(r.ok).toBe(true);
    expect(execaCalls).toHaveLength(1);
    expect(execaCalls[0].args.slice(0, 3)).toEqual(['project', 'deploy', 'start']);
  });
});
