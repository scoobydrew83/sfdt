import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { execFile, execFileSync } from 'child_process';
import fs from 'fs';
import http from 'http';
import os from 'os';
import path from 'path';
import { pathToFileURL } from 'url';
import { sfFixture } from '../helpers/sf-flags.js';

const SFDT = path.join(import.meta.dirname, '..', '..', 'bin', 'sfdt.js');
const ANSWER = 'STAND-IN ANSWER';
const KEY = 'plainkey0123456789';
const GATEWAY_VALUE = 'gatewayvalue987';

const STUB_CLAUDE = `#!/bin/sh
if [ "$1" = "--version" ]; then echo "0.0.0 (stub)"; exit 0; fi
if [ -n "$STUB_AI_FAILS" ]; then echo "stub refused the prompt" >&2; exit 3; fi
echo "${ANSWER}"
`;

const STUB_SF = `#!/usr/bin/env node
const fs = require('fs');
const argv = process.argv.slice(2);
if (argv[0] === 'data' && argv[1] === 'query') {
  process.stdout.write(JSON.stringify({ status: 0, result: { records: [{ IsSandbox: true }], totalSize: 1, done: true }, warnings: [] }));
} else if (argv[0] === 'project' && argv[1] === 'deploy') {
  process.stdout.write(fs.readFileSync(process.env.STUB_SF_JSON));
  process.exitCode = Number(process.env.STUB_SF_EXIT);
} else {
  process.exitCode = 9;
}
`;

const REPLIES = {
  answers: (res) => res.end(JSON.stringify({ choices: [{ message: { content: ANSWER }, finish_reason: 'stop' }] })),
  cutsOff: (res) => res.end(JSON.stringify({ choices: [{ message: { content: ANSWER }, finish_reason: 'length' }] })),
  saysNothing: (res) => res.end(JSON.stringify({ choices: [{ message: { content: '' }, finish_reason: 'stop' }] })),
  fails: (res, req) => {
    res.statusCode = 401;
    res.end(JSON.stringify({ error: { message: `model refused: ${req.headers.authorization} via ${req.headers['x-gateway']}` } }, null, 2));
  },
};

const suite = process.platform === 'win32' ? describe.skip : describe;

suite('the person sees the AI answer, or why there is none (#164)', () => {
  let root;
  let project;
  let server;
  let terminal;
  let bin;
  const deployed = {};

  beforeAll(async () => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sfdt-ai-answer-')));
    project = path.join(root, 'project');
    bin = path.join(root, 'bin');
    const write = (name, content, mode) => {
      const file = path.join(root, name);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, content, { mode });
      return file;
    };
    write('bin/claude', STUB_CLAUDE, 0o755);
    write('bin/sf', STUB_SF, 0o755);
    terminal = pathToFileURL(write('terminal.mjs', 'process.stdin.isTTY = true;\n')).href;
    deployed.failed = write('failed.json', sfFixture('project-deploy-start-dry-run-failed.json'));
    deployed.succeeded = write('succeeded.json', sfFixture('project-deploy-validate-succeeded.json'));

    const meta = '<?xml version="1.0" encoding="UTF-8"?>\n<ApexClass xmlns="http://soap.sforce.com/2006/04/metadata"><apiVersion>62.0</apiVersion><status>Active</status></ApexClass>\n';
    const git = (...args) =>
      execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd: project });
    write('project/sfdx-project.json', JSON.stringify({ packageDirectories: [{ path: 'force-app', default: true }], sourceApiVersion: '62.0' }));
    write('project/deploy.log', 'DEPLOYMENT FAILED\n');
    write('project/force-app/main/default/classes/Keep.cls', 'public class Keep {}\n');
    write('project/force-app/main/default/classes/Keep.cls-meta.xml', meta);
    git('init', '-q');
    git('symbolic-ref', 'HEAD', 'refs/heads/main');
    git('add', '-A');
    git('commit', '-q', '-m', 'base');
    git('checkout', '-q', '-b', 'feat');
    write('project/force-app/main/default/classes/Added.cls', 'public class Added {}\n');
    write('project/force-app/main/default/classes/Added.cls-meta.xml', meta);
    git('add', '-A');
    git('commit', '-q', '-m', 'feat');

    server = http.createServer((req, res) => {
      let body = '';
      req.on('data', (chunk) => (body += chunk));
      req.on('end', () => (req.method === 'POST' ? REPLIES[JSON.parse(body).model](res, req) : res.end('{}')));
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  }, 60_000);

  afterAll(async () => {
    if (server) await new Promise((resolve) => server.close(resolve));
    if (root) fs.rmSync(root, { recursive: true, force: true });
  });

  const httpAi = (model) => ({
    provider: 'http',
    baseURL: `http://127.0.0.1:${server.address().port}/v1`,
    model,
    apiKeyEnv: 'STUB_AI_KEY',
    headersEnv: { 'X-Gateway': 'STUB_GATEWAY' },
  });

  function sfdt(args, ai, { env = {}, atTerminal = false } = {}) {
    fs.mkdirSync(path.join(project, '.sfdt'), { recursive: true });
    fs.writeFileSync(path.join(project, '.sfdt', 'config.json'), JSON.stringify({ defaultOrg: 'dev', features: { ai: true }, ai }));
    return new Promise((resolve) => {
      const child = execFile(
        process.execPath,
        [...(atTerminal ? ['--import', terminal] : []), SFDT, ...args],
        {
          cwd: project,
          env: {
            PATH: [bin, process.env.PATH].join(path.delimiter),
            HOME: root,
            TMPDIR: os.tmpdir(),
            NO_COLOR: '1',
            STUB_AI_KEY: KEY,
            STUB_GATEWAY: GATEWAY_VALUE,
            ...env,
          },
          timeout: 60_000,
        },
        (error, stdout, stderr) => resolve({ status: error ? error.code : 0, stdout, stderr, all: `${stdout}\n${stderr}` }),
      );
      child.stdin.end();
    });
  }

  const SMART = ['deploy', '--smart', '--dry-run', '--skip-preflight', '--delta-base', 'main', '--delta-head', 'feat', '--org', 'dev'];
  const failedDeploy = () => ({ STUB_SF_JSON: deployed.failed, STUB_SF_EXIT: '1' });
  const passedDeploy = () => ({ STUB_SF_JSON: deployed.succeeded, STUB_SF_EXIT: '0' });
  const none = () => ({});

  const CALLERS = [
    { name: 'explain', args: ['explain', 'deploy.log'], agent: ['--agent'], env: none, normal: 0, onFailure: 1 },
    { name: 'ai prompt', args: ['ai', 'prompt', 'hello'], agent: null, env: none, normal: 0, onFailure: 1 },
    { name: 'deploy --ai-fix', args: [...SMART, '--ai-fix'], agent: ['--agent'], env: failedDeploy, normal: 1, onFailure: 1 },
    { name: 'deploy --ai-deps', args: [...SMART, '--ai-deps'], agent: ['--agent'], env: passedDeploy, normal: 0, onFailure: 0 },
    { name: 'quality --fix-plan', args: ['quality', '--fix-plan', '--skip-apexguru'], agent: ['--agent'], env: none, normal: 0, onFailure: 0 },
    { name: 'manifest --ai-cleanup', args: ['manifest', '--ai-cleanup'], agent: [], env: none, normal: 0, onFailure: 0 },
  ];
  const timesShown = (text) => text.split(ANSWER).length - 1;

  describe.each(CALLERS)('$name', ({ args, agent, env, normal, onFailure }) => {
    it('at a terminal shows the http answer once', async () => {
      const run = await sfdt(args, httpAi('answers'), { env: env(), atTerminal: true });
      expect(timesShown(run.stdout), run.all).toBe(1);
      expect(run.status).toBe(normal);
    }, 90_000);

    it('at a terminal shows why the http request failed, without the key or a header value', async () => {
      const run = await sfdt(args, httpAi('fails'), { env: env(), atTerminal: true });
      expect(run.all).toMatch(/The AI provider failed: HTTP 401 .*model refused/);
      expect(run.all).not.toContain(KEY);
      expect(run.all).not.toContain(GATEWAY_VALUE);
      expect(run.status).toBe(onFailure);
    }, 90_000);

    it('at a terminal adds nothing to what a CLI provider printed itself', async () => {
      const run = await sfdt(args, { provider: 'claude' }, { env: env(), atTerminal: true });
      expect(timesShown(run.stdout), run.all).toBe(1);
      expect(run.all).not.toMatch(/The AI (provider|answer)/);
      expect(run.status).toBe(normal);
    }, 90_000);

    it.runIf(agent)('without a session shows the answer of a CLI provider once, and why it failed', async () => {
      const answered = await sfdt([...args, ...agent], { provider: 'claude' }, { env: env() });
      expect(timesShown(answered.stdout), answered.all).toBe(1);
      expect(answered.status).toBe(normal);

      const failed = await sfdt([...args, ...agent], { provider: 'claude' }, { env: { ...env(), STUB_AI_FAILS: '1' } });
      expect(failed.all).toContain('The AI provider failed: stub refused the prompt.');
      expect(failed.status).toBe(onFailure);
    }, 90_000);
  });

  it('shows a cut-off answer and says it is not complete, and says when the answer is empty', async () => {
    const cut = await sfdt(['ai', 'prompt', 'hello'], httpAi('cutsOff'));
    expect(cut.stdout.trim()).toBe(ANSWER);
    expect(cut.stderr).toContain('The AI answer is not complete: the endpoint ended the answer early (finish_reason: length).');
    expect(cut.status).toBe(1);

    const empty = await sfdt(['ai', 'prompt', 'hello'], httpAi('saysNothing'));
    expect(empty.stderr).toContain('The AI provider returned no answer.');
    expect(empty.status).toBe(1);
  }, 90_000);

  it('with --json keeps the answer and the failure off stdout, but for the envelope', async () => {
    for (const [args, env, status] of [
      [[...SMART, '--ai-fix', '--agent', '--json'], failedDeploy(), 1],
      [[...SMART, '--ai-deps', '--agent', '--json'], passedDeploy(), 0],
      [['manifest', '--ai-cleanup', '--json'], {}, 0],
    ]) {
      const answered = await sfdt(args, httpAi('answers'), { env });
      const envelope = JSON.parse(answered.stdout);
      expect(envelope).toMatchObject({ status, warnings: [] });
      if (args[0] === 'manifest') expect(envelope.result.aiAnswer).toBe(ANSWER);
      else expect(timesShown(answered.stderr)).toBe(1);

      const failed = await sfdt(args, httpAi('fails'), { env });
      expect(JSON.parse(failed.stdout)).toMatchObject({ status, warnings: [expect.stringMatching(/^The AI provider failed: HTTP 401 /)] });
      expect(failed.all).not.toContain(KEY);
      expect(failed.status).toBe(status);
    }
  }, 180_000);
});
