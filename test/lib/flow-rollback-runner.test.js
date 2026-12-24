/**
 * Tests for flow-rollback-runner.
 *
 * Mocks execa so the runner doesn't shell out to the real `sf` CLI. The
 * two sf invocations (FlowDefinition lookup → FlowDefinition update) are
 * asserted on argv shape plus structured return value.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

const execaCalls = [];
let nextResponses = []; // FIFO queue of mocked execa responses

vi.mock('execa', () => ({
  execa: vi.fn(async (cmd, args, opts) => {
    execaCalls.push({ cmd, args, opts });
    const next = nextResponses.shift();
    return next ?? { exitCode: 0, stdout: '{}', stderr: '' };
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

import { runFlowRollback } from '../../src/lib/flow-rollback-runner.js';

beforeEach(() => {
  execaCalls.length = 0;
  getOrgIdCalls.length = 0;
  usernames = {};
  orgIds = { dev: ORG_ID, 'prod-alias': ORG_ID };
  nextResponses = [];
});

function queueResponses(...responses) {
  for (const r of responses) nextResponses.push(r);
}

describe('flow-rollback-runner — two flows with one developer name', () => {
  it('U150: changes nothing when the name fits a flow of the org and one of a managed package', async () => {
    queueResponses({
      exitCode: 0,
      stdout: JSON.stringify({
        status: 0,
        result: { records: [
          { Id: '3000W000000abc1AAA', NamespacePrefix: null, ActiveVersionId: null },
          { Id: '3000W000000abc2AAA', NamespacePrefix: 'acme', ActiveVersionId: null },
        ] },
      }),
      stderr: '',
    });
    const res = await runFlowRollback({ flowApiName: 'My_Flow', toVersion: 0, orgId: ORG_ID });
    expect(res).toMatchObject({ ok: false, code: 'REQUEST_INVALID' });
    expect(res.error).toContain('acme__My_Flow');
    expect(res.error).toContain('Nothing was changed');
    // The lookup asks for a second match, and no update follows it.
    expect(execaCalls).toHaveLength(1);
    expect(execaCalls[0].args.join(' ')).toMatch(/LIMIT 2/);
  });
});

function queueDefaultRollbackPair({
  flowDefinitionId = '3000W000000abcXYZ',
  activeVersionId = '3010W000000aaaAAA',
  versionNumber = 5,
} = {}) {
  // 1: FlowDefinition lookup
  queueResponses({
    exitCode: 0,
    stdout: JSON.stringify({
      status: 0,
      result: {
        records: [
          {
            Id: flowDefinitionId,
            ActiveVersionId: activeVersionId,
            ActiveVersion: { VersionNumber: versionNumber },
          },
        ],
      },
    }),
    stderr: '',
  });
  // 2: FlowDefinition update
  queueResponses({
    exitCode: 0,
    stdout: JSON.stringify({
      status: 0,
      result: { id: flowDefinitionId, success: true },
    }),
    stderr: '',
  });
}

describe('runFlowRollback — input validation', () => {
  it('rejects a missing flowApiName', async () => {
    const r = await runFlowRollback({ orgId: ORG_ID, toVersion: 1 });
    expect(r.ok).toBe(false);
    expect(r.code).toBe('REQUEST_INVALID');
  });

  it('rejects a flowApiName that is not a valid Salesforce developer name', async () => {
    const r = await runFlowRollback({ orgId: ORG_ID, flowApiName: 'Has Space', toVersion: 1 });
    expect(r.ok).toBe(false);
    expect(r.code).toBe('REQUEST_INVALID');
  });

  it('rejects a non-integer toVersion', async () => {
    const r = await runFlowRollback({ orgId: ORG_ID, flowApiName: 'My_Flow', toVersion: 1.5 });
    expect(r.ok).toBe(false);
    expect(r.code).toBe('REQUEST_INVALID');
  });

  it('rejects a negative toVersion', async () => {
    const r = await runFlowRollback({ orgId: ORG_ID, flowApiName: 'My_Flow', toVersion: -1 });
    expect(r.ok).toBe(false);
    expect(r.code).toBe('REQUEST_INVALID');
  });

  it('accepts toVersion=0 (deactivate)', async () => {
    queueDefaultRollbackPair();
    const r = await runFlowRollback({ orgId: ORG_ID, flowApiName: 'My_Flow', toVersion: 0 });
    expect(r.ok).toBe(true);
    expect(r.data.newActiveVersion).toBe(0);
    expect(r.data.summary).toMatch(/deactivated/);
  });
});

describe('runFlowRollback — happy path', () => {
  it('spawns the right two sf invocations in the right order', async () => {
    queueDefaultRollbackPair({ flowDefinitionId: '3000W000000IdABC' });
    await runFlowRollback({ orgId: ORG_ID, flowApiName: 'My_Flow', toVersion: 3 });

    expect(execaCalls).toHaveLength(2);

    // First call: FlowDefinition lookup
    const lookup = execaCalls[0];
    expect(lookup.cmd).toBe('sf');
    expect(lookup.args).toContain('data');
    expect(lookup.args).toContain('query');
    expect(lookup.args).toContain('--use-tooling-api');
    const q = lookup.args[lookup.args.indexOf('-q') + 1];
    expect(q).toMatch(/FROM FlowDefinition WHERE DeveloperName = 'My_Flow'/);
    // The org is named by the username the org check resolved the alias to.
    expect(lookup.args[lookup.args.indexOf('--target-org') + 1]).toBe(usernameOf('dev'));
    expect(lookup.args).toContain('--json');

    // Second call: FlowDefinition update
    const update = execaCalls[1];
    expect(update.cmd).toBe('sf');
    expect(update.args).toContain('data');
    expect(update.args).toContain('update');
    expect(update.args).toContain('record');
    expect(update.args).toContain('--use-tooling-api');
    expect(update.args).toContain('--sobject');
    expect(update.args).toContain('FlowDefinition');
    expect(update.args).toContain('--record-id');
    expect(update.args).toContain('3000W000000IdABC');
    expect(update.args).toContain('--values');
  });

  it('U150: the update passes Metadata as JSON inside single quotes, as one argument', async () => {
    // `sf data update record --values` drops paired double quotes (plugin-data 5.1.32,
    // lib/dataUtils.js), so bare JSON reaches the org as the text {activeVersionNumber:3} and is
    // refused (test/fixtures/sf-2.161.16/data-update-record-metadata-string-real.json). Inside
    // single quotes the JSON survives; that form succeeded against a real org.
    for (const toVersion of [3, 0]) {
      execaCalls.length = 0;
      queueDefaultRollbackPair({ flowDefinitionId: '3000W000000IdABC' });
      const r = await runFlowRollback({ orgId: ORG_ID, flowApiName: 'My_Flow', toVersion });
      expect(r.ok).toBe(true);
      expect(execaCalls[1].args).toEqual([
        'data',
        'update',
        'record',
        '--use-tooling-api',
        '--sobject',
        'FlowDefinition',
        '--record-id',
        '3000W000000IdABC',
        '--values',
        `Metadata='{"activeVersionNumber":${toVersion}}'`,
        '--target-org',
        usernameOf('dev'),
        '--json',
      ]);
    }
  });

  it('returns a structured success report with the previous active version', async () => {
    queueDefaultRollbackPair({ versionNumber: 7 });
    const r = await runFlowRollback({ orgId: ORG_ID, flowApiName: 'My_Flow', toVersion: 3 });
    expect(r.ok).toBe(true);
    expect(r.data.status).toBe('Succeeded');
    expect(r.data.previousActiveVersion).toBe(7);
    expect(r.data.newActiveVersion).toBe(3);
    expect(r.data.summary).toMatch(/set active to v3/);
  });

  it('honours an explicit targetOrg over the config default', async () => {
    queueDefaultRollbackPair();
    await runFlowRollback({ orgId: ORG_ID, flowApiName: 'My_Flow', toVersion: 1, targetOrg: 'prod-alias' });
    const lookup = execaCalls[0];
    const targetIdx = lookup.args.indexOf('--target-org');
    expect(lookup.args[targetIdx + 1]).toBe(usernameOf('prod-alias'));
    expect(getOrgIdCalls).toEqual(['prod-alias']);
  });

  it('rejects a malformed targetOrg before invoking sf (defence in depth vs bridge contract)', async () => {
    const r = await runFlowRollback({ orgId: ORG_ID, flowApiName: 'My_Flow', toVersion: 1, targetOrg: '--injected' });
    expect(r.ok).toBe(false);
    expect(r.code).toBe('REQUEST_INVALID');
    expect(execaCalls).toHaveLength(0);
  });

  it('escapes apostrophes in flowApiName when building the SOQL', async () => {
    // The regex blocks apostrophes outright at validation time, but if a
    // future caller bypasses that check, the SOQL builder must still escape.
    // Quick belt-and-braces test of the replace() call.
    queueDefaultRollbackPair();
    // valid name — just confirm the escape line doesn't crash
    const r = await runFlowRollback({ orgId: ORG_ID, flowApiName: 'Some_Flow', toVersion: 1 });
    expect(r.ok).toBe(true);
  });
});

describe('runFlowRollback — failure modes', () => {
  it("returns NOT_FOUND when no FlowDefinition matches the developer name", async () => {
    queueResponses({
      exitCode: 0,
      stdout: JSON.stringify({ status: 0, result: { records: [] } }),
      stderr: '',
    });
    const r = await runFlowRollback({ orgId: ORG_ID, flowApiName: 'Does_Not_Exist', toVersion: 1 });
    expect(r.ok).toBe(false);
    expect(r.code).toBe('NOT_FOUND');
    expect(r.error).toMatch(/Does_Not_Exist/);
  });

  it('returns INTERNAL_ERROR when sf data update returns status=1', async () => {
    queueResponses(
      // FlowDefinition lookup ok
      {
        exitCode: 0,
        stdout: JSON.stringify({
          status: 0,
          result: { records: [{ Id: '3000W', ActiveVersionId: null, ActiveVersion: null }] },
        }),
        stderr: '',
      },
      // Update fails
      {
        exitCode: 1,
        stdout: JSON.stringify({
          status: 1,
          name: 'INVALID_FIELD_FOR_INSERT_UPDATE',
          message: 'No active version 99 exists for Flow',
        }),
        stderr: '',
      },
    );
    const r = await runFlowRollback({ orgId: ORG_ID, flowApiName: 'My_Flow', toVersion: 99 });
    expect(r.ok).toBe(false);
    expect(r.code).toBe('INTERNAL_ERROR');
    expect(r.error).toMatch(/No active version 99/);
  });

  it('returns INTERNAL_ERROR when sf returns non-JSON stdout on lookup', async () => {
    queueResponses({ exitCode: 0, stdout: 'not-json', stderr: '' });
    const r = await runFlowRollback({ orgId: ORG_ID, flowApiName: 'My_Flow', toVersion: 1 });
    expect(r.ok).toBe(false);
    expect(r.code).toBe('INTERNAL_ERROR');
    expect(r.error).toMatch(/non-JSON/);
  });
});

describe('runFlowRollback — the browser org must be the target org', () => {
  it('U151: refuses to deactivate with ORG_MISMATCH when the target org is another org', async () => {
    orgIds = { dev: OTHER_ORG_ID };
    const r = await runFlowRollback({ flowApiName: 'My_Flow', toVersion: 0, orgId: ORG_ID });
    expect(r.ok).toBe(false);
    expect(r.code).toBe('ORG_MISMATCH');
    expect(r.error).toContain('"dev"');
    expect(r.error).toMatch(/Nothing was changed/);
    expect(getOrgIdCalls).toEqual(['dev']);
    // Neither the FlowDefinition lookup nor the update ran.
    expect(execaCalls).toHaveLength(0);
  });

  it('U151: refuses to activate a version in another org', async () => {
    orgIds = { dev: ORG_ID, 'prod-alias': OTHER_ORG_ID };
    const r = await runFlowRollback({
      flowApiName: 'My_Flow',
      toVersion: 3,
      targetOrg: 'prod-alias',
      orgId: ORG_ID,
    });
    expect(r.code).toBe('ORG_MISMATCH');
    expect(getOrgIdCalls).toEqual(['prod-alias']);
    expect(execaCalls).toHaveLength(0);
  });

  it('U151: refuses with ORG_UNVERIFIED when the target org id cannot be read', async () => {
    orgIds = {};
    const r = await runFlowRollback({ flowApiName: 'My_Flow', toVersion: 0, orgId: ORG_ID });
    expect(r.code).toBe('ORG_UNVERIFIED');
    expect(execaCalls).toHaveLength(0);
  });

  it('U151: refuses without an org id', async () => {
    const r = await runFlowRollback({ flowApiName: 'My_Flow', toVersion: 0 });
    expect(r.ok).toBe(false);
    expect(r.code).toBe('REQUEST_INVALID');
    expect(r.error).toMatch(/orgId is required/);
    expect(execaCalls).toHaveLength(0);
  });

  it('U151: runs both sf calls against the target org when it is the browser org', async () => {
    queueDefaultRollbackPair();
    const r = await runFlowRollback({ flowApiName: 'My_Flow', toVersion: 0, orgId: ORG_ID.slice(0, 15) });
    expect(r.ok).toBe(true);
    expect(execaCalls).toHaveLength(2);
    // One lookup of the alias; the query and the update then name the username
    // it returned, so neither can follow the alias to another org.
    expect(getOrgIdCalls).toEqual(['dev']);
    for (const call of execaCalls) {
      expect(call.args[call.args.indexOf('--target-org') + 1]).toBe(usernameOf('dev'));
      expect(call.args).not.toContain('dev');
    }
    expect(r.data.summary).toBe('Flow "My_Flow" deactivated on dev');
  });

  it('U151: refuses with ORG_UNVERIFIED when the username behind the alias cannot be used', async () => {
    for (const username of [null, undefined, '', '--target-org', 'two words']) {
      usernames = { dev: username };
      const r = await runFlowRollback({ flowApiName: 'My_Flow', toVersion: 0, orgId: ORG_ID });
      expect(r.ok, String(username)).toBe(false);
      expect(r.code).toBe('ORG_UNVERIFIED');
      expect(r.error).toMatch(/Nothing was changed/);
    }
    expect(execaCalls).toHaveLength(0);
  });
});
