/**
 * What the MCP tools do to a project and an org, end to end: the real server
 * process, the real commands and scripts, a committed git project, and fake
 * `sf` and `gh` programs on PATH that write down how they were called. The fake
 * answers with the scrubbed 2.161.16 fixtures where one exists. No org, no
 * GitHub and no AI provider is involved.
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll } from 'vitest';
import { spawnSync } from 'child_process';
import fs from 'fs';
import http from 'http';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { ElicitRequestSchema } from '@modelcontextprotocol/sdk/types.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CLI = path.resolve(HERE, '../../bin/sfdt.js');
const FIXTURES = path.resolve(HERE, '../fixtures/sf-2.161.16');
const JOB_ID = '0Af000000000001AAA';
const hasJq = spawnSync('bash', ['-c', 'command -v jq'], { encoding: 'utf8' }).status === 0;
const suite = hasJq ? describe : describe.skip;

const FAKE_SF = `#!/usr/bin/env node
const fs = require('fs');
const path = require('path');
const a = process.argv.slice(2);
const cmd = a.join(' ');
const mode = JSON.parse(fs.readFileSync(process.env.FAKE_MODE, 'utf8'));
const val = (flag) => { const i = a.lastIndexOf(flag); return i < 0 ? null : a[i + 1]; };
const fixture = (name) => fs.readFileSync(path.join(process.env.FIXTURES, name), 'utf8');
const out = (text, code = 0) => { process.stdout.write(typeof text === 'string' ? text : JSON.stringify(text)); process.exitCode = code; };
fs.appendFileSync(process.env.SF_LOG, 'sf ' + cmd + '\\n');
if (cmd.startsWith('org display')) {
  out({ status: 0, result: { id: '00D000000000000AAA', username: 'user@example.invalid', instanceUrl: 'https://example.invalid' } });
} else if (cmd.includes('IsSandbox')) {
  const records = val('--target-org') === 'sandbox' ? [{ IsSandbox: true }] : [];
  out({ status: 0, result: { records, totalSize: records.length, done: true } });
} else if (cmd.startsWith('org list metadata-types')) out({ status: 0, result: { metadataObjects: [{ xmlName: 'ApexClass' }] } });
else if (cmd.startsWith('org list metadata')) {
  if (mode.unlisted === 'all' || mode.unlisted === val('--metadata-type')) out({ status: 2, name: 'NamedOrgNotFoundError', message: 'No authorization information found for no-such-org.', exitCode: 2 }, 2);
  else out({ status: 0, result: mode.empty ? [] : [{ type: 'ApexClass', fullName: 'One' }] });
}
else if (cmd.startsWith('org list')) out({ status: 0, result: { nonScratchOrgs: [], sandboxes: [], scratchOrgs: [], other: [] } });
else if (cmd.startsWith('project retrieve preview')) out({ status: 0, result: { ignored: [], conflicts: [], toDelete: [], toRetrieve: [] } });
else if (cmd.startsWith('project retrieve start')) {
  if (mode.fail) out({ status: 1, name: 'Error', message: 'the retrieve failed' }, 1);
  else {
    const file = path.join(process.cwd(), 'force-app/main/default/classes/One.cls');
    if (mode.changes) fs.writeFileSync(file, 'public class One { /* from the org */ }\\n');
    out({ status: 0, result: { success: true, status: 'Succeeded', files: [{ type: 'ApexClass', fullName: 'One', state: 'Changed', filePath: file }] } });
  }
} else if (cmd.startsWith('project deploy report')) out({ status: 0, result: { details: {} } });
else if (cmd.startsWith('project deploy')) {
  if (a.includes('--json')) {
    out(mode.fail ? { status: 1, name: 'DeployFailed', message: 'the deploy failed', result: { id: '${JOB_ID}', status: 'Failed', success: false, details: {} } }
      : { status: 0, result: { id: '${JOB_ID}', status: 'Succeeded', success: true, details: {} } }, mode.fail ? 1 : 0);
  } else out('Deploy ID: ${JOB_ID}\\n' + (mode.fail ? 'Error: the deploy failed\\n' : 'Successfully done.\\n'), mode.fail ? 1 : 0);
} else if (cmd.startsWith('apex run test')) out(fixture(mode.fail ? 'apex-run-test-fail.json' : 'apex-run-test-pass-coverage.json'), mode.fail ? 100 : 0);
else if (cmd.startsWith('agent test run')) out(fixture(mode.fail ? 'agent-test-run-legacy-assertion-failure.json' : 'agent-test-run-legacy-pass.json'), mode.fail ? 1 : 0);
else if (cmd.startsWith('data export tree')) {
  const dir = val('--output-dir');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'Account.json'), '{"records":[]}');
  out({ status: 0, result: [] });
} else out({ status: 0, result: { records: [], totalSize: 0, done: true } });
`;
const FAKE_GH = `#!/usr/bin/env bash
echo "gh $1 $2" >> "$SF_LOG"
grep -q '"fail":true' "$FAKE_MODE" && [ "$1 $2" != "--version " ] && { echo "gh says no" >&2; exit 1; }
[ "$1 $2" = "pr view" ] && echo 7
exit 0
`;
const PACKAGE_XML = '<?xml version="1.0" encoding="UTF-8"?>\n<Package xmlns="http://soap.sforce.com/2006/04/metadata"><version>66.0</version></Package>\n';

suite('MCP tools against a project and an org', () => {
  let dir;
  let project;
  let env;
  let webhook;
  let hits = 0;
  let client;
  let readOnly;
  const open = [];

  const mode = (value = {}) => fs.writeFileSync(env.FAKE_MODE, JSON.stringify(value));
  const ran = () => (fs.existsSync(env.SF_LOG) ? fs.readFileSync(env.SF_LOG, 'utf8') : '');
  const git = (...args) => {
    const r = spawnSync('git', args, { cwd: project, env, encoding: 'utf8' });
    if (r.status !== 0) throw new Error(`git ${args[0]} failed: ${r.stderr}`);
    return r.stdout.trim();
  };
  const changed = () => git('status', '--porcelain');
  const write = (rel, text, opts) => {
    fs.mkdirSync(path.dirname(path.join(project, rel)), { recursive: true });
    fs.writeFileSync(path.join(project, rel), text, opts);
  };
  async function connect(...flags) {
    const c = new Client({ name: 'test-client', version: '1.0.0' }, { capabilities: {} });
    await c.connect(new StdioClientTransport({
      command: process.execPath, args: [CLI, 'mcp', 'start', ...flags], cwd: project, env, stderr: 'ignore',
    }));
    open.push(c);
    return c;
  }
  async function call(c, name, args = {}) {
    const res = await c.callTool({ name, arguments: args }, undefined, { timeout: 90_000 });
    const { text } = res.content[0];
    let body = null;
    try {
      body = JSON.parse(text);
    } catch {
    }
    return { isError: res.isError === true, text, body };
  }

  beforeAll(async () => {
    webhook = http.createServer((req, res) => {
      hits += 1;
      req.resume();
      res.end('ok');
    });
    await new Promise((r) => { webhook.listen(0, '127.0.0.1', r); });
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sfdt-mcp-tools-')));
    project = path.join(dir, 'project');
    const bin = path.join(dir, 'bin');
    fs.mkdirSync(project);
    fs.mkdirSync(bin);
    fs.writeFileSync(path.join(bin, 'sf'), FAKE_SF, { mode: 0o755 });
    fs.writeFileSync(path.join(bin, 'gh'), FAKE_GH, { mode: 0o755 });
    env = {
      HOME: dir, PATH: `${bin}:${process.env.PATH}`, FIXTURES,
      SF_LOG: path.join(dir, 'calls.log'), FAKE_MODE: path.join(dir, 'mode.json'),
      TEST_WEBHOOK: `http://127.0.0.1:${webhook.address().port}/x`,
      GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1',
      GIT_AUTHOR_NAME: 'Example', GIT_AUTHOR_EMAIL: 'user@example.invalid',
      GIT_COMMITTER_NAME: 'Example', GIT_COMMITTER_EMAIL: 'user@example.invalid',
    };
    mode();
    write('.gitignore', 'logs/\n.sfdt/cache/\n');
    write('.sfdt/config.json', JSON.stringify({
      defaultOrg: 'sandbox',
      features: { notifications: true },
      deployment: { preflight: { enforceTests: false, enforceBranchNaming: false, enforceChangelog: false } },
      notifications: { enabled: true, channels: [{ type: 'webhook', name: 'hook', webhookUrlEnv: 'TEST_WEBHOOK', severityThreshold: 'ok' }] },
    }));
    write('.sfdt/test-config.json', JSON.stringify({ testClasses: ['ExampleSmokeTest'] }));
    write('.sfdt/data/seed/queries.json', '["SELECT Id FROM Account"]');
    write('sfdx-project.json', '{"packageDirectories":[{"path":"force-app","default":true}],"sourceApiVersion":"66.0"}');
    write('CHANGELOG.md', '# Changelog\n\n## [Unreleased]\n\n- A thing.\n');
    write('manifest/release/rl-1.0.0-package.xml', PACKAGE_XML);
    write('docs/index.md', '# Written by hand\n');
    write('force-app/main/default/classes/One.cls', 'public class One {}\n');
    git('init', '-q', '-b', 'main');
    git('add', '-A');
    git('commit', '-q', '-m', 'first');
    git('tag', '-a', 'v1.0.0', '-m', 'first');
    write('force-app/main/default/classes/Two.cls', 'public class Two {}\n');
    git('add', '-A');
    git('commit', '-q', '-m', 'second');
    git('branch', 'start');
    [client, readOnly] = await Promise.all([connect(), connect('--read-only')]);
  }, 60_000);

  beforeEach(() => {
    git('reset', '-q', '--hard', 'start');
    git('clean', '-fdq');
    for (const tag of git('tag', '--list').split('\n').filter((t) => t !== 'v1.0.0')) git('tag', '-d', tag);
    fs.rmSync(path.join(project, 'logs'), { recursive: true, force: true });
    fs.rmSync(env.SF_LOG, { force: true });
    hits = 0;
    mode();
  });

  afterAll(async () => {
    await Promise.all(open.map((c) => c.close().catch(() => {})));
    webhook?.close();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  });

  it('U154: a value that is not a check never becomes an option of the command, in either mode', async () => {
    for (const c of [client, readOnly]) {
      for (const name of ['sfdt_monitor', 'sfdt_audit']) {
        for (const check of ['--notify', 'limits --notify', ['--notify']]) {
          const res = await call(c, name, { check });
          expect(res.isError, `${name} ${check}`).toBe(true);
          expect(res.text).toMatch(/check/);
        }
      }
    }
    expect(hits).toBe(0);
    expect(ran()).toBe('');
  }, 60_000);

  const READS = {
    sfdt_agent_test: { spec: 'ExampleEval' },
    sfdt_compare: { source: 'local', target: 'sandbox' },
    sfdt_data_export: { set: 'seed' },
    sfdt_dependencies: { name: 'One' },
    sfdt_events_tail: { channel: 'Example__e', timeoutSeconds: 1 },
    sfdt_field_impact: { field: 'Account.Name' },
    sfdt_field_usage: { object: 'Account' },
    sfdt_get_parked_result: { ref: 'parked://00000000-0000-0000-0000-000000000000' },
    sfdt_logs: { type: 'quality' },
    sfdt_manifest_from_git: { base: 'HEAD~1', name: '1.0.0' },
    sfdt_packages_compare: { source: 'sandbox', target: 'other' },
    sfdt_permissions_drift: { object: 'Account' },
    sfdt_permissions_matrix: { object: 'Account' },
    sfdt_record_get: { id: '001000000000001AAA' },
    sfdt_soql_describe: { sobject: 'Account' },
    sfdt_soql_plan: { query: 'SELECT Id FROM Account' },
    sfdt_soql_query: { query: 'SELECT Id FROM Account' },
    sfdt_soql_validate: { query: 'SELECT Id FROM Account' },
    sfdt_validate: { targetOrg: 'other', manifest: 'manifest/release/rl-1.0.0-package.xml' },
  };
  const WRITES = /sf (agent test run|apex run --|data (create|update|delete|import|upsert|export (tree|bulk))|project (deploy (start|quick)|retrieve start)|org (create|delete|assign)|api request .*--method)/;

  it('U154, U155: no tool of a read-only server changes a project file or writes to the org', async () => {
    const { tools } = await readOnly.listTools();
    expect(tools.length).toBeGreaterThan(25);
    expect(tools.every((t) => t.annotations.readOnlyHint)).toBe(true);
    const wrote = [];
    for (const { name } of tools) {
      const { text } = await call(readOnly, name, READS[name]);
      if (/(needs "|Argument ")/.test(text)) wrote.push(`${name} was not run: ${text}`);
      if (changed()) wrote.push(`${name}: ${changed()}`);
      const orgWrites = ran().split('\n').filter((l) => WRITES.test(l));
      if (orgWrites.length) wrote.push(`${name}: ${orgWrites}`);
      git('reset', '-q', '--hard', 'start');
      git('clean', '-fdq');
      fs.rmSync(env.SF_LOG, { force: true });
    }
    expect(wrote).toEqual([]);
  }, 180_000);

  it('U154, U155: what writes project files or runs in the org is refused in read-only mode, and is not hinted read-only', async () => {
    const hints = Object.fromEntries((await client.listTools()).tools.map((t) => [t.name, t.annotations.readOnlyHint]));
    const offered = (await readOnly.listTools()).tools;
    for (const [name, args] of [
      ['sfdt_agent_test', { spec: 'ExampleEval', confirmExecution: true }],
      ['sfdt_manifest_from_git', READS.sfdt_manifest_from_git],
      ['sfdt_docs', {}],
      ['sfdt_data_export', { set: 'seed' }],
      ['sfdt_monitor', { backup: true }],
      ['sfdt_monitor', { check: 'backup' }],
    ]) {
      expect(hints[name], name).toBe(false);
      const res = await call(readOnly, name, args);
      expect(res.isError, name).toBe(true);
      expect(res.text, name).toMatch(/read-only/);
    }
    expect(changed()).toBe('');
    expect(ran()).toBe('');
    const monitor = offered.find((t) => t.name === 'sfdt_monitor').inputSchema.properties;
    expect(monitor.backup).toBeUndefined();
    expect(monitor.check.enum).toContain('limits');
    expect(monitor.check.enum).not.toContain('backup');
    expect(offered.map((t) => t.name)).not.toEqual(expect.arrayContaining(['sfdt_docs']));
  }, 60_000);

  it('U158: an answer that comes after the client stopped waiting runs nothing; the same answer in time does', async () => {
    const asks = new Client({ name: 'test-client', version: '1.0.0' }, { capabilities: { elicitation: { form: {} } } });
    let delay = 1500;
    let asked = 0;
    asks.setRequestHandler(ElicitRequestSchema, async () => {
      asked += 1;
      await new Promise((r) => { setTimeout(r, delay); });
      return { action: 'accept', content: { org: 'other' } };
    });
    await asks.connect(new StdioClientTransport({
      command: process.execPath, args: [CLI, 'mcp', 'start'], cwd: project, env, stderr: 'ignore',
    }));
    open.push(asks);
    const args = { targetOrg: 'other', smart: true, deltaBase: 'HEAD~1', confirmExecution: true };
    const waiting = asks.callTool({ name: 'sfdt_deploy', arguments: args }, undefined, { timeout: 1000 });
    await expect(waiting).rejects.toThrow(/timed out/i);
    expect(asked).toBe(1);
    await new Promise((r) => { setTimeout(r, 2500); });
    expect(ran()).not.toMatch(/project deploy/);

    delay = 0;
    const res = await call(asks, 'sfdt_deploy', args);
    expect(res.isError, res.text).toBe(false);
    expect(ran()).toMatch(/sf project deploy start .*--target-org other/);
  }, 60_000);

  const X = { confirmExecution: true };
  const snapshot = () => write('logs/monitor-latest.json', JSON.stringify({ org: 'sandbox', timestamp: '2026-01-01T00:00:00Z', checks: [], summary: { ok: 1, warn: 0, fail: 0, error: 0 } }));
  const manifest = 'manifest/release/rl-1.0.0-package.xml';
  /** tool, arguments, what makes it fail, and what the result says when it does not */
  const ENVELOPES = [
    ['sfdt_preflight', {}, () => write('force-app/main/default/classes/One.cls', 'x\n'), { passed: true }],
    ['sfdt_test', { classNames: ['ExampleSmokeTest'] }, null, { failed: 0 }],
    ['sfdt_agent_test', { spec: 'ExampleEval', ...X }, null, { outcome: 'pass' }],
    ['sfdt_retrieve', { metadata: ['ApexClass:One'], ...X }, null, { retrieved: 1 }],
    ['sfdt_manifest_from_git', { base: 'HEAD~1', name: '2.0.0' }, { base: 'no-such-ref' }, { base: 'HEAD~1' }],
    ['sfdt_validate', { targetOrg: 'sandbox', manifest }, null, { validated: true, deployed: false }],
    ['sfdt_validate', { targetOrg: 'sandbox', smart: true, deltaBase: 'HEAD~1' }, null, { ok: true, validation: true }],
    ['sfdt_deploy', { targetOrg: 'sandbox', manifest, ...X }, null, { deployed: true }],
    ['sfdt_deploy', { targetOrg: 'sandbox', smart: true, deltaBase: 'HEAD~1', ...X }, null, { ok: true, validation: false }],
    ['sfdt_quick_deploy', { targetOrg: 'sandbox', validationJobId: JOB_ID, ...X }, null, { deployed: true }],
    ['sfdt_release', { ...X }, () => git('tag', '-a', 'v1.0.1', '-m', 'nothing after it'), { version: '1.0.1', committed: false }],
    ['sfdt_retrofit', { source: 'other', target: 'sandbox', metadata: 'ApexClass', ...X }, null, { ok: true, committed: true, validateOnly: true }],
    ['sfdt_retrofit', { source: 'other', target: 'sandbox', metadata: 'ApexClass', execute: true, ...X }, null, { ok: true, committed: true, deployed: true, validateOnly: false }],
    ['sfdt_pr_comment', { type: 'monitor', ...X }, null, { ok: true, host: 'github' }],
  ];

  it.each(ENVELOPES)('U159: %s returns the envelope its real command prints, a success as a success (%o)', async (name, args, _fail, result) => {
    snapshot();
    mode({ changes: true });
    const res = await call(client, name, args);
    expect(res.isError, res.text).toBe(false);
    expect(res.body).toMatchObject({ status: 0, result, warnings: expect.any(Array) });
  }, 60_000);

  it.each(ENVELOPES)('U159: a failure of the real command behind %s is an error in the same shape (%o)', async (name, args, fail) => {
    snapshot();
    mode({ changes: true, fail: typeof fail !== 'function' });
    if (typeof fail === 'function') fail();
    const res = await call(client, name, { ...args, ...(typeof fail === 'object' && fail) });
    expect(res.isError, res.text).toBe(true);
    expect(res.body).toMatchObject({ status: expect.any(Number), message: expect.any(String), exitCode: expect.any(Number) });
    expect(res.body.status).toBeGreaterThan(0);
    expect(res.body.name).not.toBe('UnreadableOutput');
  }, 60_000);

  /** One retrofit as a text run, a --json run and an MCP call, each on a fresh project. */
  async function retrofits(state, { metadata = 'ApexClass', execute = false } = {}) {
    const fresh = () => { git('reset', '-q', '--hard', 'start'); fs.rmSync(env.SF_LOG, { force: true }); mode(state); };
    const cli = (...flags) => {
      fresh();
      return spawnSync(process.execPath, [CLI, 'retrofit', '--source', 'other', '--target', 'sandbox', '--metadata', metadata, ...(execute ? ['--execute'] : []), ...flags], { cwd: project, env, encoding: 'utf8' });
    };
    const text = cli();
    const json = cli('--json');
    fresh();
    const mcp = await call(client, 'sfdt_retrofit', { source: 'other', target: 'sandbox', metadata, execute, ...X });
    return { text, all: text.stdout + text.stderr, json, body: JSON.parse(json.stdout), mcp };
  }

  it('U043: --include-deletions removes the class the source org does not have in the retrofit commit, on the command line and through MCP', async () => {
    const fresh = () => { git('reset', '-q', '--hard', 'start'); fs.rmSync(env.SF_LOG, { force: true }); mode({}); };
    const committed = () => git('show', '--name-status', '--format=', 'HEAD').split('\n').sort();
    const DELETED = ['D\tforce-app/main/default/classes/Two.cls'];

    fresh();
    const cli = spawnSync(process.execPath, [CLI, 'retrofit', '--source', 'other', '--target', 'sandbox', '--metadata', 'ApexClass', '--include-deletions'], { cwd: project, env, encoding: 'utf8' });
    const all = cli.stdout + cli.stderr;
    expect(all).toMatch(/ApexClass Two \(removed from the local source\)/);
    expect(committed(), all).toEqual(DELETED);
    expect(fs.existsSync(path.join(project, 'force-app/main/default/classes/One.cls'))).toBe(true);

    fresh();
    const mcp = await call(client, 'sfdt_retrofit', { source: 'other', target: 'sandbox', metadata: 'ApexClass', includeDeletions: true, ...X });
    expect(mcp.body.result ?? mcp.body.data, mcp.text).toMatchObject({ committed: true, changed: 1, notInSource: [{ type: 'ApexClass', name: 'Two', removed: true }] });
    expect(committed()).toEqual(DELETED);
  }, 60_000);

  it.each([[false], [true]])('U159: a retrofit that can list nothing in the source org fails and changes nothing (execute: %s)', async (execute) => {
    const { text, all, json, body, mcp } = await retrofits({ unlisted: 'all', changes: true }, { metadata: 'ApexClass,Layout', execute });
    expect(text.status).toBeGreaterThan(0);
    expect(all).toMatch(/Retrofit failed: .*other/);
    expect(all).not.toMatch(/matches local source|Nothing to retrofit/);
    expect(json.status).toBe(body.status);
    expect(mcp.isError).toBe(true);
    for (const b of [body, mcp.body]) {
      expect(b.status).toBeGreaterThan(0);
      expect(b).toMatchObject({ message: expect.stringMatching(/could not list 2 metadata type.*(ApexClass, Layout|Layout, ApexClass)/), data: { ok: false, retrieved: 0, committed: false, deployed: false } });
    }
    expect(ran()).not.toMatch(/project (retrieve|deploy)/);
    expect(git('rev-parse', 'HEAD')).toBe(git('rev-parse', 'start'));
  }, 60_000);

  it.each([
    ['nothing changed in the rest', {}, { committed: false }],
    ['the rest has none of the types', { empty: true }, { retrieved: 0, committed: false }],
    ['something changed in the rest', { changes: true }, { retrieved: 1, committed: true }],
  ])('U159: a retrofit that can list only a part names the rest and never says that the source matches: %s', async (_what, state, result) => {
    const { text, all, json, body, mcp } = await retrofits({ ...state, unlisted: 'Layout' }, { metadata: 'ApexClass,Layout' });
    expect(text.status, all).toBe(0);
    expect(all.match(/could not list 1 metadata type\(s\) from other: Layout/g)).toHaveLength(1);
    expect(all).not.toMatch(/matches local source|Nothing to retrofit/);
    expect(json.status).toBe(0);
    expect(mcp.isError).toBe(false);
    for (const b of [body, mcp.body]) {
      expect(b).toMatchObject({ status: 0, result: { ok: true, ...result } });
      expect(b.warnings).toContainEqual(expect.stringMatching(/could not list .*Layout/));
    }
  }, 60_000);

  it.each([
    ['has none of the types', { empty: true }, 0, /2 local component\(s\) are not in the listing of other, .* so they were not judged/, { notJudged: [{ type: 'ApexClass', name: 'One' }, { type: 'ApexClass', name: 'Two' }] }],
    ['does not differ', {}, 1, /1 local component\(s\) are not in other\. Each was deleted there, or was never there:\n\s+ApexClass Two\n/, { notInSource: [{ type: 'ApexClass', name: 'Two', removed: false }] }],
  ])('U159, U043: a source org that was read and %s is a success without a warning, and names the local components it lacks', async (_what, state, retrieved, report, reported) => {
    const { text, all, json, body, mcp } = await retrofits(state);
    expect(text.status, all).toBe(0);
    expect(all).toMatch(report);
    expect(all).toMatch(/No changes in what was retrieved\./);
    expect(all).not.toMatch(/Nothing to retrofit/);
    expect(json.status).toBe(0);
    expect(mcp.isError).toBe(false);
    for (const b of [body, mcp.body]) expect(b).toMatchObject({ status: 0, warnings: [], result: { ok: true, retrieved, changed: 0, ...reported } });
  }, 60_000);

  it.each([['quality', 'quality-latest.json'], ['deploy', 'deploy-results']])('sfdt_logs gives the model nothing from behind a link: %s', async (type, at) => {
    const outside = path.join(dir, `outside-${type}`);
    fs.mkdirSync(outside);
    fs.writeFileSync(path.join(outside, '1.json'), '{"secret":"canary"}');
    const place = path.join(project, 'logs', at);
    fs.mkdirSync(path.dirname(place), { recursive: true });
    fs.rmSync(place, { recursive: true, force: true });
    fs.symlinkSync(type === 'deploy' ? outside : path.join(outside, '1.json'), place);
    const res = await call(client, 'sfdt_logs', { type });
    fs.unlinkSync(place);
    expect(res.isError).toBe(true);
    expect(res.text).toMatch(/not allowed|outside the project/);
    expect(res.text).not.toContain('canary');
  }, 60_000);

  it('U159: sfdt_drift returns the drift, not an unreadable run', async () => {
    const res = await call(client, 'sfdt_drift');
    expect(res.isError, res.text).toBe(false);
    expect(res.body).toMatchObject({ org: 'sandbox', driftStatus: 'clean', components: [] });
  }, 60_000);
});
