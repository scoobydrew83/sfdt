/**
 * `sfdt mcp start` as a client sees it: the real server process, spoken to with
 * the MCP SDK's own client over stdio, in a temporary project with a fake `sf`
 * on PATH. The fake never says that the org is a sandbox, so it is one sfdt
 * cannot confirm to be a sandbox. No org is involved.
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll } from 'vitest';
import { spawnSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { ElicitRequestSchema } from '@modelcontextprotocol/sdk/types.js';

const CLI = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../bin/sfdt.js');
const JOB_ID = '0Af000000000001AAA';
const hasJq = spawnSync('bash', ['-c', 'command -v jq'], { encoding: 'utf8' }).status === 0;
const suite = hasJq ? describe : describe.skip;

const FAKE_SF = `#!/usr/bin/env bash
echo "$*" >> "$SF_LOG"
case "$1 $2 $3" in
  "org display "*) exit 1 ;;
  "project deploy quick") echo "Deploy ID: ${JOB_ID}"; echo "Successfully done." ;;
esac
exit 0
`;

suite('sfdt mcp start', () => {
  let dir;
  let env;
  const open = [];
  const sfLog = () => (fs.existsSync(env.SF_LOG) ? fs.readFileSync(env.SF_LOG, 'utf8') : '');

  const git = (...args) => {
    const r = spawnSync('git', args, { cwd: dir, env, encoding: 'utf8' });
    if (r.status !== 0) throw new Error(`git ${args[0]} failed: ${r.stderr}`);
  };

  async function connect({ capabilities = {}, answer, flags = [] } = {}) {
    const client = new Client({ name: 'test-client', version: '1.0.0' }, { capabilities });
    const asked = [];
    if (answer) {
      client.setRequestHandler(ElicitRequestSchema, async (request) => {
        asked.push(request.params);
        return answer;
      });
    }
    await client.connect(new StdioClientTransport({
      command: process.execPath, args: [CLI, 'mcp', 'start', ...flags], cwd: dir, env, stderr: 'ignore',
    }));
    open.push(client);
    return { client, asked };
  }
  const quickDeploy = (client, extra = {}) => client.callTool(
    { name: 'sfdt_quick_deploy', arguments: { targetOrg: 'my-org', validationJobId: JOB_ID, confirmExecution: true, ...extra } },
    undefined,
    { timeout: 90_000 },
  );

  beforeAll(() => {
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sfdt-mcp-start-')));
    env = { HOME: dir, PATH: `${path.join(dir, 'bin')}:${process.env.PATH}`, SF_LOG: path.join(dir, 'sf.log'), GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_AUTHOR_NAME: 'Example', GIT_AUTHOR_EMAIL: 'user@example.invalid', GIT_COMMITTER_NAME: 'Example', GIT_COMMITTER_EMAIL: 'user@example.invalid' };
    const w = (rel, text, opts) => {
      fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
      fs.writeFileSync(path.join(dir, rel), text, opts);
    };
    w('bin/sf', FAKE_SF, { mode: 0o755 });
    w('.sfdt/config.json', JSON.stringify({ defaultOrg: 'my-org', features: {}, deployment: { preflight: { enforceTests: false } } }));
    w('sfdx-project.json', '{"packageDirectories":[{"path":"force-app","default":true}],"sourceApiVersion":"66.0"}');
    w('.gitignore', 'bin/\nsf.log\nlogs/\n.cache/\n.local/\n.sf/\n.config/\n');
    w(
      'manifest/release/rl-1.0.0-package.xml',
      '<?xml version="1.0" encoding="UTF-8"?>\n<Package xmlns="http://soap.sforce.com/2006/04/metadata"><version>66.0</version></Package>\n',
    );
    git('init', '-q', '-b', 'main');
    git('add', '-A');
    git('commit', '-q', '-m', 'first');
    git('tag', 'start');
  });
  beforeEach(() => {
    fs.rmSync(env.SF_LOG, { force: true });
    git('reset', '-q', '--hard', 'start');
    git('clean', '-fdq');
  });
  afterAll(async () => {
    await Promise.all(open.map((c) => c.close().catch(() => {})));
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it.each([
    ['form elicitation', { elicitation: { form: {} } }],
    ['elicitation without a mode', { elicitation: {} }],
  ])('U155, U158: a client with %s is asked, and the deploy runs after the person typed the alias', async (_label, capabilities) => {
    const { client, asked } = await connect({ capabilities, answer: { action: 'accept', content: { org: 'my-org' } } });
    const res = await quickDeploy(client);
    expect(asked).toHaveLength(1);
    expect(asked[0].message).toContain('"my-org"');
    expect(asked[0].message).toContain(JOB_ID);
    expect(res.isError ?? false, res.content[0].text).toBe(false);
    expect(JSON.parse(res.content[0].text)).toMatchObject({ status: 0, result: { operation: 'quick-deploy', org: 'my-org', deployed: true } });
    expect(sfLog()).toMatch(/project deploy quick .*--target-org my-org/);
  }, 120_000);

  it('U155, U158: when the person declines, nothing is deployed, whatever the call claims', async () => {
    const { client, asked } = await connect({ capabilities: { elicitation: {} }, answer: { action: 'decline' } });
    const res = await quickDeploy(client, { confirmOrg: 'my-org' });
    expect(asked).toHaveLength(1);
    expect(res.isError).toBe(true);
    expect(res.content[0].text).toMatch(/did not agree/);
    const apex = await client.callTool({ name: 'sfdt_apex_run', arguments: { org: 'my-org', apexCode: 'Integer i = 1;', confirmExecution: true } });
    expect(apex.isError).toBe(true);
    expect((await client.listTools()).tools.length).toBeGreaterThan(0); // the server is still running
    expect(sfLog()).not.toMatch(/project deploy/);
  }, 120_000);

  it('U158: a client that cannot ask is told to, and goes on with confirmOrg', async () => {
    const { client } = await connect();
    const refused = await quickDeploy(client);
    expect(refused.isError).toBe(true);
    expect(refused.content[0].text).toContain('confirmOrg: "my-org"');
    expect(sfLog()).not.toMatch(/project deploy/);
    const res = await quickDeploy(client, { confirmOrg: 'my-org' });
    expect(res.isError ?? false, res.content[0].text).toBe(false);
    expect(sfLog()).toMatch(/project deploy quick/);
  }, 120_000);

  it('U154: --read-only and --toolsets shape the list the client gets', async () => {
    const all = (await (await connect()).client.listTools()).tools;
    const some = (await (await connect({ flags: ['--read-only', '--toolsets', 'core'] })).client.listTools()).tools;
    expect(all.length).toBeGreaterThan(some.length);
    expect(some.map((t) => t.name)).toContain('sfdt_validate');
    expect(some.every((t) => t.annotations.readOnlyHint)).toBe(true);
    expect(all.find((t) => t.name === 'sfdt_deploy').annotations).toEqual({ readOnlyHint: false, destructiveHint: true });
  }, 60_000);

  it('U154: an unknown toolset ends the command with a message on stderr and nothing on stdout', () => {
    const r = spawnSync(process.execPath, [CLI, 'mcp', 'start', '--toolsets', 'mistyped'], { cwd: dir, env, encoding: 'utf8', input: '', timeout: 60_000 });
    expect(r.status).toBe(2);
    expect(r.stderr).toMatch(/Unknown MCP toolset: mistyped/);
    expect(r.stdout).toBe('');
  }, 60_000);
});
