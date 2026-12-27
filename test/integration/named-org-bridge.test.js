/**
 * The bridge acts only on the org that is open in the browser (U151).
 *
 * The browser extension sends deploy and rollback (activate / deactivate)
 * requests to the bridge that `sfdt ui` serves. The bridge acts on the
 * project's target org; the click happens in whatever org the browser tab is
 * signed in to. These tests run the real `sfdt ui` server against a fake `sf`
 * that records every call, in a project whose target org (`default-org`) is a
 * different org from the one the "browser" reports, and check which `sf`
 * commands ran and against which org.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { spawn } from 'node:child_process';
import {
  createFakeSfProject,
  flagValue,
  SFDT_BIN,
  NAMED_ORG,
  DEFAULT_ORG,
  NAMED_ORG_ID,
  DEFAULT_ORG_ID,
  NAMED_ORG_USERNAME,
  DEFAULT_ORG_USERNAME,
} from '../helpers/fake-sf.js';

const FLOW_DEFINITION_ID = '300000000000001AAA';
const flowDefinition = {
  Id: FLOW_DEFINITION_ID,
  ActiveVersionId: '301000000000001AAA',
  ActiveVersion: { VersionNumber: 2 },
};

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

let project;
let server;
let base;
let token;
let serverOutput = '';

async function exchange(body) {
  const res = await fetch(`${base}/api/bridge/exchange`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ requestId: 'r1', ...body }),
  });
  return { status: res.status, body: await res.json() };
}

/** Recorded sf calls, without the `sf org display` the org check itself makes. */
const actions = () => project.calls().filter((c) => c.command !== 'org:display');
const displays = () => project.calls().filter((c) => c.command === 'org:display');

beforeAll(async () => {
  project = createFakeSfProject({
    orgs: {
      [DEFAULT_ORG]: { records: [flowDefinition] },
      [NAMED_ORG]: { records: [flowDefinition] },
    },
  });
  const home = path.join(project.root, 'home');
  fs.mkdirSync(home, { recursive: true });
  const port = await freePort();
  base = `http://127.0.0.1:${port}`;

  server = spawn(process.execPath, [SFDT_BIN, 'ui', '--port', String(port), '--no-open'], {
    cwd: project.dir,
    env: project.env({ HOME: home, USERPROFILE: home }),
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  server.stdout.on('data', (d) => (serverOutput += d));
  server.stderr.on('data', (d) => (serverOutput += d));

  const deadline = Date.now() + 30_000;
  let up = false;
  while (!up && Date.now() < deadline) {
    try {
      up = (await fetch(`${base}/api/bridge/ping`)).ok;
    } catch {
      await new Promise((r) => setTimeout(r, 150));
    }
  }
  if (!up) throw new Error(`sfdt ui did not start:\n${serverOutput}`);

  await fetch(`${base}/api/bridge/exchange`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer not-the-token-not-the-token' },
    body: '{}',
  });
  token = fs.readFileSync(path.join(home, '.sfdt', 'bridge-token'), 'utf8').trim();
}, 60_000);

afterAll(async () => {
  if (server && server.exitCode === null) {
    const gone = new Promise((r) => server.once('exit', r));
    server.kill('SIGTERM');
    await Promise.race([gone, new Promise((r) => setTimeout(r, 3000))]);
    if (server.exitCode === null) server.kill('SIGKILL');
  }
  project?.cleanup();
});

beforeEach(() => {
  fs.rmSync(project.log, { force: true });
  project.setState();
});

describe('bridge deploy', () => {
  it('U151: is refused when the browser org is not the bridge target org, and no deploy runs', async () => {
    const res = await exchange({ kind: 'deploy', flowApiName: 'My_Flow', orgId: NAMED_ORG_ID });

    expect(res.body.ok).toBe(false);
    expect(res.body.code).toBe('ORG_MISMATCH');
    expect(res.body.error).toContain(DEFAULT_ORG);
    expect(res.body.error).toMatch(/nothing was (deployed|changed)/i);
    expect(displays().map((c) => flagValue(c.argv, '--target-org'))).toEqual([DEFAULT_ORG]);
    expect(actions()).toEqual([]);
  });

  it('U151: runs against the target org when it is the org open in the browser', async () => {
    const res = await exchange({ kind: 'deploy', flowApiName: 'My_Flow', orgId: DEFAULT_ORG_ID });

    expect(res.body.ok).toBe(true);
    const deploys = actions();
    expect(deploys.map((c) => c.command)).toEqual(['project:deploy:start']);
    expect(flagValue(deploys[0].argv, '--metadata')).toBe('Flow:My_Flow');
    expect(deploys[0].orgId).toBe(DEFAULT_ORG_ID);
    expect(displays().map((c) => flagValue(c.argv, '--target-org'))).toEqual([DEFAULT_ORG]);
    expect(flagValue(deploys[0].argv, '--target-org')).toBe(DEFAULT_ORG_USERNAME);
    expect(res.body.data.summary).toContain(DEFAULT_ORG);
    expect(JSON.stringify(res.body)).not.toContain(DEFAULT_ORG_USERNAME);
  });

  it('U151: the deploy goes to the org that was checked, also when the alias is re-pointed right after the check', async () => {
    project.setState({ afterOrgDisplay: { alias: DEFAULT_ORG, pointTo: NAMED_ORG } });

    const res = await exchange({ kind: 'deploy', flowApiName: 'My_Flow', orgId: DEFAULT_ORG_ID });

    expect(res.body.ok).toBe(true);
    const deploys = actions();
    expect(deploys.map((c) => c.command)).toEqual(['project:deploy:start']);
    expect(deploys[0].orgId).toBe(DEFAULT_ORG_ID);
    expect(deploys[0].orgId).not.toBe(NAMED_ORG_ID);

    const next = await exchange({ kind: 'deploy', flowApiName: 'My_Flow', orgId: DEFAULT_ORG_ID });
    expect(next.body.code).toBe('ORG_MISMATCH');
    expect(actions()).toHaveLength(1);
  });

  it('U151: accepts the 15-character form of the same org id', async () => {
    const res = await exchange({
      kind: 'deploy',
      flowApiName: 'My_Flow',
      orgId: DEFAULT_ORG_ID.slice(0, 15),
    });
    expect(res.body.ok).toBe(true);
    expect(actions().map((c) => c.orgId)).toEqual([DEFAULT_ORG_ID]);
  });

  it('U151: a check-only deploy is refused for the wrong org too', async () => {
    const res = await exchange({
      kind: 'deploy',
      flowApiName: 'My_Flow',
      validateOnly: true,
      orgId: NAMED_ORG_ID,
    });
    expect(res.body.code).toBe('ORG_MISMATCH');
    expect(actions()).toEqual([]);
  });

  it('U151: with targetOrg named, the browser org must be that org', async () => {
    const wrong = await exchange({
      kind: 'deploy',
      flowApiName: 'My_Flow',
      targetOrg: NAMED_ORG,
      orgId: DEFAULT_ORG_ID,
    });
    expect(wrong.body.code).toBe('ORG_MISMATCH');
    expect(wrong.body.error).toContain(NAMED_ORG);
    expect(actions()).toEqual([]);

    const right = await exchange({
      kind: 'deploy',
      flowApiName: 'My_Flow',
      targetOrg: NAMED_ORG,
      orgId: NAMED_ORG_ID,
    });
    expect(right.body.ok).toBe(true);
    expect(actions().map((c) => [c.command, flagValue(c.argv, '--target-org'), c.orgId])).toEqual([
      ['project:deploy:start', NAMED_ORG_USERNAME, NAMED_ORG_ID],
    ]);
  });

  it('U151: without an org id the request is rejected before any sf call', async () => {
    const res = await exchange({ kind: 'deploy', flowApiName: 'My_Flow' });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('REQUEST_INVALID');
    expect(res.body.error).toContain('orgId');
    expect(project.calls()).toEqual([]);
  });

  it('U151: a target org whose id cannot be read is refused, not assumed', async () => {
    const res = await exchange({
      kind: 'deploy',
      flowApiName: 'My_Flow',
      targetOrg: 'not-signed-in',
      orgId: DEFAULT_ORG_ID,
    });
    expect(res.body.ok).toBe(false);
    expect(res.body.code).toBe('ORG_UNVERIFIED');
    expect(res.body.error).toContain('not-signed-in');
    expect(actions()).toEqual([]);
  });
});

describe('bridge rollback (activate / deactivate a flow)', () => {
  it('U151: deactivating is refused when the browser org is not the bridge target org', async () => {
    const res = await exchange({
      kind: 'rollback',
      flowApiName: 'My_Flow',
      toVersion: 0,
      orgId: NAMED_ORG_ID,
    });

    expect(res.body.ok).toBe(false);
    expect(res.body.code).toBe('ORG_MISMATCH');
    expect(actions()).toEqual([]);
  });

  it('U151: activating is refused when the browser org is not the bridge target org', async () => {
    const res = await exchange({
      kind: 'rollback',
      flowApiName: 'My_Flow',
      toVersion: 3,
      orgId: NAMED_ORG_ID,
    });
    expect(res.body.code).toBe('ORG_MISMATCH');
    expect(actions()).toEqual([]);
  });

  it('U151: deactivating runs against the target org when it is the org open in the browser', async () => {
    const res = await exchange({
      kind: 'rollback',
      flowApiName: 'My_Flow',
      toVersion: 0,
      orgId: DEFAULT_ORG_ID,
    });

    expect(res.body.ok).toBe(true);
    const ran = actions();
    expect(ran.map((c) => c.command)).toEqual(['data:query', 'data:update:record']);
    expect(ran.map((c) => c.orgId)).toEqual([DEFAULT_ORG_ID, DEFAULT_ORG_ID]);
    expect(displays().map((c) => flagValue(c.argv, '--target-org'))).toEqual([DEFAULT_ORG]);
    expect(ran.map((c) => flagValue(c.argv, '--target-org'))).toEqual([DEFAULT_ORG_USERNAME, DEFAULT_ORG_USERNAME]);
    expect(flagValue(ran[1].argv, '--record-id')).toBe(FLOW_DEFINITION_ID);
    expect(res.body.data.summary).toContain(DEFAULT_ORG);
  });

  for (const [label, toVersion] of [['Deactivate', 0], ['Activate', 3]]) {
    it(`U150: a matching ${label} succeeds, sending Metadata as JSON inside single quotes`, async () => {
      const res = await exchange({ kind: 'rollback', flowApiName: 'My_Flow', toVersion, orgId: DEFAULT_ORG_ID });

      expect(res.body.ok, JSON.stringify(res.body)).toBe(true);
      expect(res.body.data.newActiveVersion).toBe(toVersion);
      const update = actions().find((c) => c.command === 'data:update:record');
      expect(update.argv).toEqual([
        'data',
        'update',
        'record',
        '--use-tooling-api',
        '--sobject',
        'FlowDefinition',
        '--record-id',
        FLOW_DEFINITION_ID,
        '--values',
        `Metadata='{"activeVersionNumber":${toVersion}}'`,
        '--target-org',
        DEFAULT_ORG_USERNAME,
        '--json',
      ]);
      expect(update.orgId).toBe(DEFAULT_ORG_ID);
    });
  }

  it('U151: activating and deactivating reach the org that was checked, also when the alias is re-pointed right after the check', async () => {
    for (const toVersion of [0, 3]) {
      fs.rmSync(project.log, { force: true });
      project.setState({ afterOrgDisplay: { alias: DEFAULT_ORG, pointTo: NAMED_ORG } });

      const res = await exchange({ kind: 'rollback', flowApiName: 'My_Flow', toVersion, orgId: DEFAULT_ORG_ID });

      expect(res.body.ok, JSON.stringify(res.body)).toBe(true);
      const ran = actions();
      expect(ran.map((c) => c.command)).toEqual(['data:query', 'data:update:record']);
      expect(ran.map((c) => c.orgId)).toEqual([DEFAULT_ORG_ID, DEFAULT_ORG_ID]);
    }
  });

  it('U151: without an org id the request is rejected before any sf call', async () => {
    const res = await exchange({ kind: 'rollback', flowApiName: 'My_Flow', toVersion: 0 });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('REQUEST_INVALID');
    expect(project.calls()).toEqual([]);
  });
});

describe('bridge ping', () => {
  it('reports the protocol version that carries the org id', async () => {
    const res = await fetch(`${base}/api/bridge/ping`);
    const body = await res.json();
    expect(body.data.protocolVersion).toBe('1.5');
  });
});
