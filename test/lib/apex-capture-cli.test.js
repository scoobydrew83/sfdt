import { describe, it, expect, afterEach } from 'vitest';
import { execFileSync, spawn } from 'node:child_process';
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
  function start(args, { ownGroup = false, closed = [], stdio = ['ignore', 'pipe', 'pipe'] } = {}) {
    const child = spawn(process.execPath, [CLI, 'apex', 'capture', ...args], { cwd: dir, env: sf.env({ HOME: sf.root }), stdio, detached: ownGroup });
    const out = { stdout: '', stderr: '' };
    for (const name of ['stdout', 'stderr']) {
      if (closed.includes(name)) child[name].destroy();
      else child[name]?.on('data', (chunk) => { out[name] += chunk; });
    }
    const done = new Promise((resolve) => child.on('close', (code, signal) => resolve({ code, signal, ...out })));
    return { child, done };
  }
  function throughShell(script, values) {
    const shell = spawn('bash', ['-c', script], { cwd: dir, env: sf.env({ HOME: sf.root, ...values }), stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    shell.stdout.on('data', (chunk) => { stdout += chunk; });
    return new Promise((resolve) => shell.on('close', () => resolve(stdout)));
  }
  const run = (args) => start(args).done;
  const traceCalls = () => sf.calls().filter((argv) => argv[1] === 'trace').map((argv) => argv[2]);
  const called = (...words) => sf.calls().some((argv) => words.every((word, i) => argv[i] === word));
  const asTheTerminalDoes = (child, signal) => process.kill(-child.pid, signal);
  const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const isRunning = (pid) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };
  const processGroupOf = (pid) => Number(execFileSync('ps', ['-o', 'pgid=', '-p', String(pid)], { encoding: 'utf8' }).trim());
  const flagRow = (id, userId, extra = {}) => ({ ...JSON.parse(fixture('apex-trace-list.json')).result[1], Id: id, TracedEntityId: userId, ...extra });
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

  it.each(['SIGTERM', 'SIGINT', 'SIGHUP', 'SIGQUIT'])('G21: %s reaches the command, the trace flag is deleted and no log is read', async (signal) => {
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

  it('G21: SIGHUP that ends the command gives 129, and the flag is deleted', async () => {
    project([...ORG, ...NO_FLAG]);
    const ready = path.join(sf.root, 'ready');
    const script = `require('fs').writeFileSync(${JSON.stringify(ready)}, ''); setInterval(() => {}, 1000);`;
    const { child, done } = start(['--json', '--', process.execPath, '-e', script]);
    await until(() => fs.existsSync(ready));
    child.kill('SIGHUP');
    const res = await done;
    expect(res.code).toBe(129);
    expect(JSON.parse(res.stdout)).toMatchObject({ status: 129, result: { signal: 'SIGHUP', exitCode: 129, traceFlag: { deleted: true } } });
    expect(traceCalls()).toEqual(['list', 'create', 'delete']);
  }, 60_000);

  it('G21: Ctrl+C for the whole process group while sf apex trace create runs: the create ends, the command never starts and the flag is deleted', async () => {
    project([...ORG, ...NO_FLAG.map((rule) => (rule.match[2] === 'create' ? { ...rule, sleepMs: 1500 } : rule))]);
    const marker = path.join(sf.root, 'ran');
    const { child, done } = start(['--json', '--', process.execPath, '-e', `require('fs').writeFileSync(${JSON.stringify(marker)}, '')`], { ownGroup: true });
    await until(() => called('apex', 'trace', 'create'));
    await pause(300);
    asTheTerminalDoes(child, 'SIGINT');
    const res = await done;
    expect(traceCalls()).toEqual(['list', 'create', 'delete']);
    expect(fs.existsSync(marker)).toBe(false);
    expect(res.code, res.stderr).toBe(130);
    expect(JSON.parse(res.stdout)).toMatchObject({ status: 130, result: { signal: 'SIGINT', exitCode: 130, traceFlag: { id: '7tf000000000001AAA', created: true, deleted: true } } });
  }, 60_000);

  it('G21: a second Ctrl+C for the whole process group while the flag is being deleted does not stop the delete', async () => {
    project([...ORG, ...NO_FLAG.map((rule) => (rule.match[2] === 'delete' ? { ...rule, sleepMs: 1500 } : rule))]);
    const ready = path.join(sf.root, 'ready');
    const script = `require('fs').writeFileSync(${JSON.stringify(ready)}, ''); setInterval(() => {}, 1000);`;
    const { child, done } = start(['--json', '--', process.execPath, '-e', script], { ownGroup: true });
    await until(() => fs.existsSync(ready));
    asTheTerminalDoes(child, 'SIGINT');
    await until(() => called('apex', 'trace', 'delete'));
    await pause(300);
    asTheTerminalDoes(child, 'SIGINT');
    const res = await done;
    expect(res.stderr).not.toMatch(/could not be deleted/);
    expect(traceCalls()).toEqual(['list', 'create', 'delete']);
    expect(res.code, res.stderr).toBe(130);
    expect(JSON.parse(res.stdout)).toMatchObject({ status: 130, result: { exitCode: 130, traceFlag: { created: true, deleted: true } } });
  }, 60_000);

  it('G21: a create that was interrupted left a flag whose id is unknown: the flag of the user that was not there before is deleted, and no other', async () => {
    const before = [
      flagRow('7tf000000000007AAA', USER_ID, { StartDate: '2020-01-01T00:00:00.000+0000', ExpirationDate: '2020-01-01T01:00:00.000+0000' }),
      flagRow('7tf000000000008AAA', '005000000000099AAA', { ExpirationDate: '__IN_AN_HOUR__' }),
    ];
    const after = [...before, flagRow('7tf000000000001AAA', USER_ID, { ExpirationDate: '__IN_AN_HOUR__' })];
    const listed = (rows) => ({ stdout: { status: 0, result: rows, warnings: [] } });
    project([
      ...ORG,
      { match: ['apex', 'trace', 'list'], answers: [listed(before), listed(after)] },
      { match: ['apex', 'trace', 'create'], sleepMs: 1000, dieOf: 'SIGINT' },
      { match: ['apex', 'trace', 'delete'], stdout: fixture('apex-trace-delete.json') },
    ]);
    const marker = path.join(sf.root, 'ran');
    const { child, done } = start(['--', process.execPath, '-e', `require('fs').writeFileSync(${JSON.stringify(marker)}, '')`]);
    await until(() => called('apex', 'trace', 'create'));
    child.kill('SIGINT');
    const res = await done;
    const deleted = sf.calls().filter((argv) => argv[2] === 'delete').map((argv) => argv[argv.indexOf('--trace-flag-id') + 1]);
    expect(deleted, res.stderr).toEqual(['7tf000000000001AAA']);
    expect(traceCalls()).toEqual(['list', 'create', 'list', 'delete']);
    expect(res.stderr).toMatch(/The flag 7tf000000000001AAA of admin@example\.com was not there before the create, so sfdt takes it for the one it created and deletes it\./);
    expect(res.stderr).toMatch(/Trace flag 7tf000000000001AAA deleted/);
    expect(fs.existsSync(marker)).toBe(false);
    expect(res.code).toBe(130);
  }, 60_000);

  it('G21: a create that ended as the Salesforce CLI does after a signal, by itself with exit code 1 and EEXIT: 130, is followed by the search like one that died of the signal', async () => {
    const before = [flagRow('7tf000000000007AAA', USER_ID, { StartDate: '2020-01-01T00:00:00.000+0000', ExpirationDate: '2020-01-01T01:00:00.000+0000' })];
    const after = [...before, flagRow('7tf000000000001AAA', USER_ID, { ExpirationDate: '__IN_AN_HOUR__' })];
    const listed = (rows) => ({ stdout: { status: 0, result: rows, warnings: [] } });
    project([
      ...ORG,
      { match: ['apex', 'trace', 'list'], answers: [listed(before), listed(after)] },
      { match: ['apex', 'trace', 'create'], sleepMs: 1000, exitCode: 1, stderr: fixture('command-ended-by-signal.stderr.txt') },
      { match: ['apex', 'trace', 'delete'], stdout: fixture('apex-trace-delete.json') },
    ]);
    const { child, done } = start(['--', process.execPath, '-e', '0']);
    await until(() => called('apex', 'trace', 'create'));
    child.kill('SIGTERM');
    const res = await done;
    const deleted = sf.calls().filter((argv) => argv[2] === 'delete').map((argv) => argv[argv.indexOf('--trace-flag-id') + 1]);
    expect(deleted, res.stderr).toEqual(['7tf000000000001AAA']);
    expect(traceCalls()).toEqual(['list', 'create', 'list', 'delete']);
    expect(res.stderr).toMatch(/Stopped by SIGTERM: Command failed with exit code 1: sf apex trace create/);
    expect(res.stderr).not.toMatch(/ExitError|oclif/);
    expect(res.code).toBe(143);
  }, 60_000);

  it('G21: Ctrl+C while a create is pending that the org then refuses: no flag is looked for or deleted, and the refusal is reported', async () => {
    const before = [flagRow('7tf000000000007AAA', USER_ID, { StartDate: '2020-01-01T00:00:00.000+0000', ExpirationDate: '2020-01-01T01:00:00.000+0000' })];
    const after = [...before, flagRow('7tf000000000001AAA', USER_ID, { ExpirationDate: '__IN_AN_HOUR__' })];
    const listed = (rows) => ({ stdout: { status: 0, result: rows, warnings: [] } });
    project([
      ...ORG,
      { match: ['apex', 'trace', 'list'], answers: [listed(before), listed(after)] },
      { match: ['apex', 'trace', 'create'], sleepMs: 1000, exitCode: 1, stdout: fixture('apex-trace-create-already-traced.json') },
      { match: ['apex', 'trace', 'delete'], stdout: fixture('apex-trace-delete.json') },
    ]);
    const marker = path.join(sf.root, 'ran');
    const { child, done } = start(['--', process.execPath, '-e', `require('fs').writeFileSync(${JSON.stringify(marker)}, '')`]);
    await until(() => called('apex', 'trace', 'create'));
    child.kill('SIGINT');
    const res = await done;
    expect(traceCalls(), res.stderr).toEqual(['list', 'create']);
    expect(res.stderr).toMatch(/Stopped by SIGINT: This entity is already being traced/);
    expect(fs.existsSync(marker)).toBe(false);
    expect(res.code).toBe(130);
  }, 60_000);

  it('G21: a call of the start that fails while another hangs: sfdt reports it at once and ends the call that hangs', async () => {
    project([
      { match: ['api', 'request'], sleepMs: 120_000, stdout: '{}' },
      { match: ['org', 'display'], exitCode: 1, stdout: { status: 1, name: 'NamedOrgNotFoundError', message: 'No authorization information found for dev.' } },
      ...ORG,
      ...NO_FLAG,
    ]);
    const started = Date.now();
    const res = await run(['--', process.execPath, '-e', '0']);
    expect(Date.now() - started).toBeLessThan(15_000);
    expect(res.code, res.stderr).toBe(1);
    expect(res.stderr).toMatch(/Capture Apex logs failed: No authorization information found for dev\./);
    expect(traceCalls().filter((name) => name !== 'list')).toEqual([]);
    const hanging = sf.pids().find(({ argv }) => argv[0] === 'api');
    await until(() => !isRunning(hanging.pid));
  }, 40_000);

  it('G21: the command stays in the process group of sfdt, where the Ctrl+C of a terminal reaches it; the sf calls of sfdt do not', async () => {
    project([...ORG, ...NO_FLAG.map((rule) => (rule.match[2] === 'delete' ? { ...rule, sleepMs: 1500 } : rule))]);
    const ready = path.join(sf.root, 'ready');
    const script = `require('fs').writeFileSync(${JSON.stringify(ready)}, String(process.pid)); setInterval(() => {}, 1000);`;
    const { child, done } = start(['--', process.execPath, '-e', script], { ownGroup: true });
    await until(() => fs.existsSync(ready) && fs.readFileSync(ready, 'utf8') !== '');
    expect(processGroupOf(child.pid)).toBe(child.pid);
    expect(processGroupOf(Number(fs.readFileSync(ready, 'utf8')))).toBe(child.pid);
    child.kill('SIGTERM');
    await until(() => called('apex', 'trace', 'delete'));
    const deleting = sf.pids().find(({ argv }) => argv[2] === 'delete');
    expect(processGroupOf(deleting.pid)).not.toBe(child.pid);
    const res = await done;
    expect(res.code, res.stderr).toBe(143);
  }, 60_000);

  it('G21: a delete that was cut short is checked and tried once more', async () => {
    const there = { stdout: { status: 0, result: [flagRow('7tf000000000001AAA', USER_ID, { ExpirationDate: '__IN_AN_HOUR__' })], warnings: [] } };
    project([
      ...ORG,
      { match: ['apex', 'trace', 'list'], answers: [{ stdout: fixture('apex-trace-list-empty.json') }, there] },
      { match: ['apex', 'trace', 'create'], stdout: fixture('apex-trace-create.json') },
      { match: ['apex', 'trace', 'delete'], answers: [{ dieOf: 'SIGINT' }, { stdout: fixture('apex-trace-delete.json') }] },
    ]);
    const res = await run(['--wait', '0', '--json', '--', process.execPath, '-e', '0']);
    expect(traceCalls()).toEqual(['list', 'create', 'delete', 'list', 'delete']);
    expect(res.code, res.stderr).toBe(0);
    const envelope = JSON.parse(res.stdout);
    expect(envelope.result.traceFlag).toMatchObject({ created: true, deleted: true });
    expect(envelope.warnings.join('\n')).not.toMatch(/could not be deleted/);
  }, 60_000);

  it('G21: a third signal during a delete that hangs ends the wait: its sf call is ended, and the output names the flag and how to delete it', async () => {
    project([...ORG, ...NO_FLAG.map((rule) => (rule.match[2] === 'delete' ? { ...rule, sleepMs: 120_000 } : rule))]);
    const pidFile = path.join(sf.root, 'pid');
    const commandPid = () => fs.existsSync(pidFile) && Number(fs.readFileSync(pidFile, 'utf8'));
    const script = `require('fs').writeFileSync(${JSON.stringify(pidFile)}, String(process.pid)); setInterval(() => {}, 1000);`;
    const { child, done } = start(['--', process.execPath, '-e', script], { ownGroup: true });
    await until(() => commandPid() > 0);
    process.kill(commandPid(), 'SIGINT');
    await until(() => called('apex', 'trace', 'delete'));
    await pause(300);
    asTheTerminalDoes(child, 'SIGINT');
    await pause(300);
    asTheTerminalDoes(child, 'SIGINT');
    await pause(700);
    expect(isRunning(child.pid)).toBe(true);
    asTheTerminalDoes(child, 'SIGINT');
    const res = await done;
    expect(res.code, res.stderr).toBe(130);
    expect(res.stderr).toMatch(/trace flag 7tf000000000001AAA could not be deleted: sfdt stopped waiting for sf after 3 signals\..*Delete it with: sfdt apex trace stop --org dev --user admin@example\.com/s);
    const hanging = sf.pids().find(({ argv }) => argv[2] === 'delete');
    await until(() => !isRunning(hanging.pid));
  }, 60_000);

  it('G21: Ctrl+C while the logs are read ends the read and its sf call, after the flag was deleted, and gives 130', async () => {
    project([
      { match: ['data', 'query'], text: ['FROM ApexLog'], ...sfEnvelope({ records: [LOG_ROW] }), sleepMs: 120_000 },
      ...ORG,
      ...NO_FLAG,
    ]);
    const { child, done } = start(['--json', '--', process.execPath, '-e', '0'], { ownGroup: true });
    await until(() => sf.calls().some((argv) => argv.some((word) => word.includes('FROM ApexLog'))));
    await pause(300);
    asTheTerminalDoes(child, 'SIGINT');
    const res = await done;
    expect(res.code, res.stderr).toBe(130);
    const envelope = JSON.parse(res.stdout);
    expect(envelope.result).toMatchObject({ exitCode: 130, signal: 'SIGINT', logs: [], traceFlag: { created: true, deleted: true } });
    expect(envelope.warnings.join('\n')).toMatch(/Interrupted by SIGINT while the debug logs were read/);
    const reading = sf.pids().find(({ argv }) => argv.some((word) => word.includes('FROM ApexLog')));
    await until(() => !isRunning(reading.pid));
  }, 60_000);

  it('G21: with 2>&1 | head -1, which closes the pipe after the first line, the command runs, the flag is deleted, the log is saved and the exit code is the command\'s', async () => {
    project([...ORG, ...NO_FLAG]);
    const marker = path.join(sf.root, 'ran');
    const stdout = await throughShell(
      '"$NODE" "$CLI" apex capture --wait 0 -- "$NODE" -e "$COMMAND" 2>&1 | head -1; echo "sfdt ended with ${PIPESTATUS[0]}"',
      { NODE: process.execPath, CLI, COMMAND: `require('fs').writeFileSync(${JSON.stringify(marker)}, ''); process.exit(3)` },
    );
    expect(fs.existsSync(marker), stdout).toBe(true);
    expect(traceCalls()).toEqual(['list', 'create', 'delete']);
    expect(savedLogs()).toHaveLength(1);
    expect(stdout).toMatch(/sfdt ended with 3\n$/);
    expect(stdout.split('\n')).toHaveLength(3);
  }, 60_000);

  it('G21: with stderr closed from the start the command runs, the flag is deleted, the log is saved and the exit code is the command\'s', async () => {
    project([...ORG, ...NO_FLAG]);
    const marker = path.join(sf.root, 'ran');
    const script = `require('fs').writeFileSync(${JSON.stringify(marker)}, '')`;
    const res = await start(['--wait', '0', '--', process.execPath, '-e', script], { closed: ['stderr'] }).done;
    expect(fs.existsSync(marker)).toBe(true);
    expect(traceCalls()).toEqual(['list', 'create', 'delete']);
    expect(savedLogs()).toHaveLength(1);
    expect(res.code).toBe(0);
    expect(res.stdout).toBe('');
  }, 60_000);

  it.each([
    [0, 1],
    [3, 3],
  ])('G21: --json to a closed pipe: the flag is deleted, the log is saved, stderr says that stdout could not be written, and a command that ended with %i gives %i', async (commandCode, code) => {
    project([...ORG, ...NO_FLAG]);
    const res = await start(['--wait', '0', '--json', '--', process.execPath, '-e', `process.exit(${commandCode})`], { closed: ['stdout'] }).done;
    expect(traceCalls()).toEqual(['list', 'create', 'delete']);
    expect(savedLogs()).toHaveLength(1);
    expect(res.stderr).toMatch(/could not write to stdout: write EPIPE/);
    expect(res.stderr).not.toMatch(/\n\s+at /);
    expect(res.code, res.stderr).toBe(code);
  }, 60_000);

  it.skipIf(!fs.existsSync('/dev/full'))('G21: on a full disk the command runs and the flag is deleted; the exit code is the command\'s when stderr cannot be written, and 1 when the envelope of --json cannot', async () => {
    project([...ORG, ...NO_FLAG]);
    const marker = path.join(sf.root, 'ran');
    const script = `require('fs').writeFileSync(${JSON.stringify(marker)}, '')`;
    const fullDisk = fs.openSync('/dev/full', 'w');
    try {
      const plain = await start(['--wait', '0', '--', process.execPath, '-e', script], { stdio: ['ignore', 'pipe', fullDisk] }).done;
      expect(fs.existsSync(marker)).toBe(true);
      expect(traceCalls()).toEqual(['list', 'create', 'delete']);
      expect(plain.code).toBe(0);

      const json = await start(['--wait', '0', '--json', '--', process.execPath, '-e', '0'], { stdio: ['ignore', fullDisk, 'pipe'] }).done;
      expect(traceCalls()).toEqual(['list', 'create', 'delete', 'list', 'create', 'delete']);
      expect(savedLogs()).toHaveLength(2);
      expect(json.stderr).toMatch(/could not write to stdout: ENOSPC/);
      expect(json.code, json.stderr).toBe(1);
    } finally {
      fs.closeSync(fullDisk);
    }
  }, 60_000);

  it('G21: a terminal closed while the flag is created, as far as that goes without a terminal (stdout and stderr cannot be written, and SIGHUP arrives): the command never starts, the flag is deleted and the exit code is 129', async () => {
    project([...ORG, ...NO_FLAG.map((rule) => (rule.match[2] === 'create' ? { ...rule, sleepMs: 1500 } : rule))]);
    const marker = path.join(sf.root, 'ran');
    const { child, done } = start(['--json', '--', process.execPath, '-e', `require('fs').writeFileSync(${JSON.stringify(marker)}, '')`], { closed: ['stdout', 'stderr'] });
    await until(() => called('apex', 'trace', 'create'));
    await pause(300);
    child.kill('SIGHUP');
    const res = await done;
    expect(traceCalls()).toEqual(['list', 'create', 'delete']);
    expect(fs.existsSync(marker)).toBe(false);
    expect(res.code).toBe(129);
  }, 60_000);
});
