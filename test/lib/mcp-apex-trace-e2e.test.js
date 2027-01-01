import { describe, it, expect, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { createScriptedSf, sfEnvelope } from '../helpers/scripted-sf.js';

const CLI = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../bin/sfdt.js');
const fixture = (name) => fs.readFileSync(new URL(`../fixtures/${name}`, import.meta.url), 'utf8');
const USER_ID = '005000000000003AAA';
const LOOKUPS = [
  { match: ['data', 'query'], has: ['--use-tooling-api'], ...sfEnvelope({ records: [{ Id: '7dl000000000004AAA' }] }) },
  { match: ['data', 'query'], ...sfEnvelope({ records: [{ Id: USER_ID }] }) },
];

describe.skipIf(process.platform === 'win32')('sfdt_apex_trace through the real server and CLI', () => {
  let sf;
  let client;

  async function startTrace(rules) {
    sf = createScriptedSf(rules);
    const dir = path.join(sf.root, 'project');
    fs.mkdirSync(path.join(dir, '.sfdt'), { recursive: true });
    fs.writeFileSync(path.join(dir, '.sfdt', 'config.json'), JSON.stringify({ defaultOrg: 'dev', features: {} }));
    fs.writeFileSync(path.join(dir, 'sfdx-project.json'), '{"packageDirectories":[{"path":"force-app","default":true}],"sourceApiVersion":"68.0"}');
    client = new Client({ name: 'test-client', version: '1.0.0' }, { capabilities: {} });
    await client.connect(new StdioClientTransport({
      command: process.execPath, args: [CLI, 'mcp', 'start'], cwd: dir, env: sf.env({ HOME: sf.root }), stderr: 'ignore',
    }));
    const res = await client.callTool(
      { name: 'sfdt_apex_trace', arguments: { action: 'start', org: 'dev', user: 'admin@example.com', duration: 30, confirmExecution: true, confirmOrg: 'dev' } },
      undefined,
      { timeout: 90_000 },
    );
    return { res, body: JSON.parse(res.content[0].text) };
  }
  const traceCalls = () => sf.calls().map((argv) => argv.slice(0, 3).join(' ')).filter((c) => /^apex trace|^data create/.test(c));

  afterEach(async () => {
    await client?.close().catch(() => {});
    sf?.cleanup();
  });

  it('V19: the tool result keeps startDate and expirationDate when the flag is made by sf apex trace create', async () => {
    const { res, body } = await startTrace([
      { match: ['apex', 'trace', 'create'], stdout: fixture('sf-2.161.16/apex-trace-create.json') },
      ...LOOKUPS,
    ]);
    expect(res.isError ?? false, res.content[0].text).toBe(false);
    expect(body).toMatchObject({ org: 'dev', user: 'admin@example.com', userId: USER_ID, traceFlagId: '7tf000000000001AAA', debugLevel: 'SFDT_Trace', durationMinutes: 30 });
    expect(Date.parse(body.expirationDate) - Date.parse(body.startDate)).toBe(30 * 60_000);
    expect(traceCalls()).toEqual(['apex trace create']);
  }, 120_000);

  it('V19: with a CLI that lacks the command the tool falls back to the Tooling write and returns the same fields', async () => {
    const { res, body } = await startTrace([
      { match: ['apex', 'trace'], exitCode: 127, stderr: fixture('sf-2.152.14/apex-trace-create.stderr.txt') },
      { match: ['data', 'create', 'record'], ...sfEnvelope({ id: '7tf000000000001AAA', success: true }) },
      ...LOOKUPS,
    ]);
    expect(res.isError ?? false, res.content[0].text).toBe(false);
    expect(body).toMatchObject({ traceFlagId: '7tf000000000001AAA', durationMinutes: 30 });
    expect(Date.parse(body.expirationDate) - Date.parse(body.startDate)).toBe(30 * 60_000);
    expect(traceCalls()).toEqual(['apex trace create', 'data create record']);
  }, 120_000);

  it('V19: a create the org refuses is an error of the tool and writes nothing through the Tooling API', async () => {
    const { res } = await startTrace([
      { match: ['apex', 'trace', 'create'], exitCode: 1, stdout: fixture('sf-2.161.16/apex-trace-create-already-traced.json') },
      { match: ['data', 'create', 'record'], ...sfEnvelope({ id: '7tf000000000009AAA', success: true }) },
      ...LOOKUPS,
    ]);
    expect(res.isError).toBe(true);
    expect(res.content[0].text).toMatch(/already being traced/);
    expect(traceCalls()).toEqual(['apex trace create']);
  }, 120_000);
});
