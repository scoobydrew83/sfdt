import { describe, it, expect, afterEach } from 'vitest';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createScriptedSf, sfEnvelope } from '../helpers/scripted-sf.js';

const CLI = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../bin/sfdt.js');
const fixture = (name) => fs.readFileSync(new URL(`../fixtures/sf-2.161.16/${name}`, import.meta.url), 'utf8');
const USER_ID = '005000000000003AAA';
const LOG_ID = '07L000000000031AAA';
const LOG_ROW = {
  Id: LOG_ID, LogUserId: USER_ID, Operation: 'Api', Request: 'Api', Status: 'Success', LogLength: 2821, DurationMilliseconds: 1469, StartTime: '__NOW__',
};
const ORG = [
  { match: ['org', 'display'], ...sfEnvelope({ username: 'admin@example.com' }) },
  { match: ['data', 'query'], has: ['--use-tooling-api'], ...sfEnvelope({ records: [{ Id: '7dl000000000004AAA' }] }) },
  { match: ['data', 'query'], text: ['FROM ApexLog'], ...sfEnvelope({ records: [LOG_ROW] }) },
  { match: ['data', 'query'], ...sfEnvelope({ records: [{ Id: USER_ID }] }) },
  { match: ['apex', 'get', 'log'], stdout: fixture('apex-get-log.json') },
];
const NO_FLAG = [
  { match: ['apex', 'trace', 'list'], stdout: fixture('apex-trace-list-empty.json') },
  { match: ['apex', 'trace', 'create'], stdout: fixture('apex-trace-create.json') },
  { match: ['apex', 'trace', 'delete'], stdout: fixture('apex-trace-delete.json') },
];

describe.skipIf(process.platform === 'win32')('sfdt apex capture as a process', () => {
  let sf;
  let dir;

  function project(rules) {
    sf = createScriptedSf(rules);
    dir = path.join(sf.root, 'project');
    fs.mkdirSync(path.join(dir, '.sfdt'), { recursive: true });
    fs.writeFileSync(path.join(dir, '.sfdt', 'config.json'), JSON.stringify({ defaultOrg: 'dev', features: {}, logDir: 'logs' }));
    fs.writeFileSync(path.join(dir, 'sfdx-project.json'), '{"packageDirectories":[{"path":"force-app","default":true}],"sourceApiVersion":"68.0"}');
  }
  function start(args) {
    const child = spawn(process.execPath, [CLI, 'apex', 'capture', ...args], { cwd: dir, env: sf.env({ HOME: sf.root }), stdio: ['ignore', 'pipe', 'pipe'] });
    const out = { stdout: '', stderr: '' };
    child.stdout.on('data', (chunk) => { out.stdout += chunk; });
    child.stderr.on('data', (chunk) => { out.stderr += chunk; });
    const done = new Promise((resolve) => child.on('close', (code, signal) => resolve({ code, signal, ...out })));
    return { child, done };
  }
  const run = (args) => start(args).done;
  const traceCalls = () => sf.calls().filter((argv) => argv[1] === 'trace').map((argv) => argv[2]);
  const captures = () => path.join(dir, 'logs', 'apex-capture');
  const savedLogs = () => (fs.existsSync(captures())
    ? fs.readdirSync(captures(), { recursive: true }).map(String).filter((name) => name.endsWith('.log'))
    : []);
  async function until(test) {
    for (let i = 0; i < 300 && !test(); i++) await new Promise((resolve) => setTimeout(resolve, 100));
    expect(test()).toBe(true);
  }

  afterEach(() => sf?.cleanup());

  it('G21: runs the command with its arguments as they are, keeps its stdout clean, deletes the flag and saves the log 0600', async () => {
    project([...ORG, ...NO_FLAG]);
    const script = 'console.log(JSON.stringify(process.argv.slice(1)))';
    const res = await run(['--wait', '0', '--', process.execPath, '-e', script, '--', '--json', '--org', 'other', '-x', 'a b', '$HOME', '*']);
    expect(res.code, res.stderr).toBe(0);
    expect(res.stdout).toBe(`${JSON.stringify(['--json', '--org', 'other', '-x', 'a b', '$HOME', '*'])}\n`);
    expect(traceCalls()).toEqual(['list', 'create', 'delete']);
    expect(res.stderr).toMatch(/Trace flag 7tf000000000001AAA created for admin@example\.com/);
    expect(res.stderr).toMatch(/Trace flag 7tf000000000001AAA deleted/);
    expect(res.stderr).toMatch(/1 debug log\(s\) of admin@example\.com saved in logs[\\/]apex-capture/);
    expect(res.stderr).toMatch(/Governor limits/);
    expect(savedLogs()).toHaveLength(1);
    const file = path.join(captures(), savedLogs()[0]);
    expect(path.basename(file)).toBe(`${LOG_ID}.log`);
    expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    expect(fs.readFileSync(file, 'utf8')).toBe(JSON.parse(fixture('apex-get-log.json')).result[0].log);
    const order = sf.calls().map((argv) => argv.slice(0, 3).join(' '));
    expect(order.indexOf('apex trace delete')).toBeLessThan(order.indexOf('apex get log'));
  }, 60_000);

  it('G21: with --json stdout holds only the envelope, the output of the command goes to stderr, and the status is its exit code', async () => {
    project([...ORG, ...NO_FLAG]);
    const res = await run(['--wait', '0', '--json', '--', process.execPath, '-e', 'console.log("from the command"); process.exit(3)']);
    expect(res.code).toBe(3);
    const envelope = JSON.parse(res.stdout);
    expect(envelope.status).toBe(3);
    expect(envelope.result).toMatchObject({
      org: 'dev',
      user: 'admin@example.com',
      exitCode: 3,
      traceFlag: { id: '7tf000000000001AAA', created: true, deleted: true },
    });
    expect(envelope.result.logs).toHaveLength(1);
    expect(envelope.result.limits.length).toBeGreaterThan(0);
    expect(res.stderr).toContain('from the command');
    expect(traceCalls()).toEqual(['list', 'create', 'delete']);
  }, 60_000);

  it('G21: a command that does not exist exits 127 and the flag is deleted', async () => {
    project([...ORG, ...NO_FLAG]);
    const res = await run(['--wait', '0', '--', 'no-such-command-sfdt-test', '--flag']);
    expect(res.code).toBe(127);
    expect(res.stderr).toMatch(/could not be run/);
    expect(traceCalls()).toEqual(['list', 'create', 'delete']);
  }, 60_000);

  it('G21: an active flag of the user is used, and neither created nor deleted', async () => {
    const listed = JSON.parse(fixture('apex-trace-list.json'));
    listed.result = [{ ...listed.result[1], StartDate: '2020-01-01T00:00:00.000+0000', ExpirationDate: '__IN_AN_HOUR__' }];
    project([...ORG, { match: ['apex', 'trace', 'list'], stdout: listed }, ...NO_FLAG]);
    const res = await run(['--wait', '0', '--', process.execPath, '-e', '0']);
    expect(res.code, res.stderr).toBe(0);
    expect(traceCalls()).toEqual(['list']);
    expect(res.stderr).toMatch(/Using the active trace flag 7tf000000000001AAA of admin@example\.com.*left as it is/);
  }, 60_000);

  it('G21: without -- nothing runs, so that an option of the command is never taken for one of sfdt', async () => {
    project([...ORG, ...NO_FLAG]);
    const marker = path.join(sf.root, 'ran');
    const script = path.join(sf.root, 'mark.js');
    fs.writeFileSync(script, `require('fs').writeFileSync(${JSON.stringify(marker)}, '')`);
    const res = await run([process.execPath, script, '--json']);
    expect(res.code).toBe(1);
    expect(JSON.parse(res.stdout).message).toMatch(/Put "--" before the command/);
    expect(fs.existsSync(marker)).toBe(false);
    expect(sf.calls()).toEqual([]);
  }, 60_000);

  it.each(['SIGTERM', 'SIGINT'])('G21: %s reaches the command, the trace flag is deleted and no log is read', async (signal) => {
    project([...ORG, ...NO_FLAG]);
    const ready = path.join(sf.root, 'ready');
    const got = path.join(sf.root, 'got');
    const script = `
      const fs = require('fs');
      process.on('${signal}', () => { fs.writeFileSync(${JSON.stringify(got)}, '${signal}'); setTimeout(() => process.exit(0), 300); });
      fs.writeFileSync(${JSON.stringify(ready)}, '');
      setInterval(() => {}, 1000);
    `;
    const { child, done } = start(['--', process.execPath, '-e', script]);
    await until(() => fs.existsSync(ready));
    child.kill(signal);
    const res = await done;
    expect(fs.readFileSync(got, 'utf8')).toBe(signal);
    expect(traceCalls()).toEqual(['list', 'create', 'delete']);
    expect(res.stderr).toMatch(new RegExp(`Interrupted by ${signal}: no debug logs were collected`));
    expect(sf.calls().some((argv) => argv[0] === 'apex' && argv[1] === 'get')).toBe(false);
    expect(savedLogs()).toEqual([]);
    expect(res.code).toBe(0);
  }, 60_000);

  it('G21: a command that dies of the signal gives 128 plus the signal number, and the flag is deleted', async () => {
    project([...ORG, ...NO_FLAG]);
    const ready = path.join(sf.root, 'ready');
    const script = `require('fs').writeFileSync(${JSON.stringify(ready)}, ''); setInterval(() => {}, 1000);`;
    const { child, done } = start(['--json', '--', process.execPath, '-e', script]);
    await until(() => fs.existsSync(ready));
    child.kill('SIGTERM');
    const res = await done;
    expect(res.code).toBe(143);
    expect(JSON.parse(res.stdout)).toMatchObject({ status: 143, result: { signal: 'SIGTERM', exitCode: 143, traceFlag: { deleted: true } } });
    expect(traceCalls()).toEqual(['list', 'create', 'delete']);
  }, 60_000);
});
