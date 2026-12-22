/**
 * `sfdt notify snapshot --json` is what the `sfdt_notify` MCP tool hands to an
 * agent, so nothing a channel was configured with (webhook URL, header token,
 * SMTP host, mail addresses) and no free text a remote service sent back may
 * reach that output. These run the real command and the real notifier — only
 * the network edges (fetch, nodemailer) are stubbed — then feed the command's
 * stdout through the MCP tool, so a leak anywhere on the path fails here.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import os from 'os';
import path from 'path';
import fs from 'fs';
import { Command } from 'commander';

const mockRegisteredHandlers = new Map();

vi.mock('@modelcontextprotocol/sdk/server/index.js', () => ({
  Server: class {
    setRequestHandler(schema, handler) {
      mockRegisteredHandlers.set(schema, handler);
    }
    async connect() {}
  },
}));
vi.mock('@modelcontextprotocol/sdk/server/stdio.js', () => ({ StdioServerTransport: vi.fn() }));
vi.mock('@modelcontextprotocol/sdk/types.js', () => ({
  CallToolRequestSchema: 'call-tool',
  ListToolsRequestSchema: 'list-tools',
}));
vi.mock('execa', () => ({ execa: vi.fn() }));
vi.mock('../../src/lib/config.js', () => ({ loadConfig: vi.fn(), findProjectRoot: vi.fn().mockReturnValue(null) }));
vi.mock('../../src/lib/mcp-parking.js', () => ({
  parkIfNeeded: vi.fn().mockImplementation((val) => val),
  getParkedResult: vi.fn(),
}));

const sendMail = vi.fn();
vi.mock('nodemailer', () => ({ default: { createTransport: vi.fn(() => ({ sendMail })) } }));

import { execa } from 'execa';
import { loadConfig } from '../../src/lib/config.js';
import { registerNotifyCommand } from '../../src/commands/notify.js';
import { SfdtMcpServer } from '../../src/lib/mcp-server.js';

const ENV_KEYS = ['N11_HOOK', 'N11_TOKEN', 'N11_SMTP_HOST', 'N11_SMTP_USER', 'N11_SMTP_PASS'];

let projectRoot;
let out;
let writeSpy;

function configWith(channel) {
  return {
    _projectRoot: projectRoot,
    _configDir: path.join(projectRoot, '.sfdt'),
    logDir: path.join(projectRoot, 'logs'),
    notifications: { enabled: true, channels: [{ severityThreshold: 'ok', ...channel }] },
  };
}

/** Run the real `sfdt notify snapshot --json`; return stdout and the parsed envelope. */
async function runNotify(config) {
  loadConfig.mockResolvedValue(config);
  const program = new Command();
  program.exitOverride();
  registerNotifyCommand(program);
  await program.parseAsync(['node', 'sfdt', 'notify', 'snapshot', '--json']);
  const stdout = out.join('');
  return { stdout, json: JSON.parse(stdout) };
}

/** Hand that stdout to the sfdt_notify MCP tool the way #runCliCommand would; return its text. */
async function mcpResultFor(stdout, config) {
  mockRegisteredHandlers.clear();
  loadConfig.mockResolvedValue(config);
  const server = new SfdtMcpServer();
  await server.start();
  execa.mockResolvedValueOnce({ exitCode: 1, stdout, stderr: '' });
  const res = await mockRegisteredHandlers.get('call-tool')({
    params: { name: 'sfdt_notify', arguments: { confirmExecution: true } },
  });
  return res.content.map((c) => c.text).join('\n');
}

function expectAbsent(text, values) {
  for (const v of values) expect(text, `"${v}" leaked`).not.toContain(v);
}

beforeEach(() => {
  vi.clearAllMocks();
  process.exitCode = undefined;
  projectRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sfdt-notify-secrets-'));
  fs.mkdirSync(path.join(projectRoot, 'logs'));
  fs.writeFileSync(
    path.join(projectRoot, 'logs', 'monitor-latest.json'),
    JSON.stringify({ org: 'dev', checks: [{ id: 'a', title: 'A', status: 'warn', summary: 'x' }], summary: {} }),
  );
  out = [];
  writeSpy = vi.spyOn(process.stdout, 'write').mockImplementation((s) => {
    out.push(String(s));
    return true;
  });
});

afterEach(() => {
  writeSpy.mockRestore();
  vi.unstubAllGlobals();
  for (const k of ENV_KEYS) delete process.env[k];
  fs.rmSync(projectRoot, { recursive: true, force: true });
  process.exitCode = undefined;
});

describe('U161: notify snapshot --json and sfdt_notify never carry configured secrets', () => {
  it('U161: a scheme-less webhook URL is refused before posting and its path never reaches stdout or the MCP result', async () => {
    process.env.N11_HOOK = 'hooks.example.invalid/services/T000/B000/SECRETSECRET';
    // What undici really does with a scheme-less URL: it throws before any I/O,
    // quoting the whole value.
    const fetchMock = vi.fn(async (url) => {
      throw new TypeError(`Failed to parse URL from ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);
    const config = configWith({ type: 'slack', name: 'ops-slack', webhookUrlEnv: 'N11_HOOK' });

    const { stdout, json } = await runNotify(config);
    const secrets = ['SECRETSECRET', 'T000/B000', 'hooks.example.invalid'];
    expectAbsent(stdout, secrets);
    expect(json.status).toBe(1);
    expect(json.data.failed).toEqual([{ channel: 'ops-slack', error: 'webhook URL is not a valid http(s) URL' }]);
    expect(fetchMock).not.toHaveBeenCalled();

    const mcpText = await mcpResultFor(stdout, config);
    expect(mcpText).toContain('ops-slack');
    expectAbsent(mcpText, secrets);
  });

  it('U161: an SMTP rejection that quotes addresses reports "recipient rejected" and no address', async () => {
    process.env.N11_SMTP_HOST = 'smtp.internal.example.test';
    const err = new Error(
      "Can't send mail - all recipients were rejected: 550 5.1.1 <alerts@example.test> mailbox unavailable; " +
        'contact postmaster@relay.example.test',
    );
    Object.assign(err, {
      code: 'EENVELOPE',
      command: 'RCPT TO',
      responseCode: 550,
      response: '550 5.1.1 <alerts@example.test> mailbox unavailable',
      rejected: ['alerts@example.test'],
    });
    sendMail.mockRejectedValueOnce(err);
    const config = configWith({
      type: 'email',
      name: 'ops-mail',
      from: 'sfdt-bot@example.test',
      to: ['alerts@example.test'],
      smtp: { hostEnv: 'N11_SMTP_HOST' },
    });

    const { stdout, json } = await runNotify(config);
    const secrets = ['@example.test', 'alerts', 'postmaster', 'smtp.internal.example.test'];
    expectAbsent(stdout, secrets);
    expect(json.data.failed).toEqual([{ channel: 'ops-mail', error: 'recipient rejected' }]);
    expectAbsent(await mcpResultFor(stdout, config), secrets);
  });

  it('U161: a remote response body echoing a token reports only the HTTP status', async () => {
    process.env.N11_HOOK = 'https://hooks.example.invalid/services/T000/B000/SECRETSECRET';
    process.env.N11_TOKEN = 'gw-HEADERTOKEN-0123456789';
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: false,
        status: 403,
        headers: { get: () => null },
        // The remote echoes the configured header token, the path, and a token
        // of its own that no pattern in sfdt knows about.
        text: async () =>
          'invalid_auth: token gw-HEADERTOKEN-0123456789 rejected for /services/T000/B000/SECRETSECRET; ' +
          'expected xoxb-1111-2222-remote-ROTATED',
      })),
    );
    const config = configWith({
      type: 'webhook',
      name: 'gw',
      webhookUrlEnv: 'N11_HOOK',
      headersEnv: { 'X-Api-Key': 'N11_TOKEN' },
    });

    const { stdout, json } = await runNotify(config);
    const secrets = ['HEADERTOKEN', 'SECRETSECRET', 'xoxb-', 'ROTATED', 'invalid_auth'];
    expectAbsent(stdout, secrets);
    expect(json.data.failed).toEqual([{ channel: 'gw', error: 'http 403' }]);
    expectAbsent(await mcpResultFor(stdout, config), secrets);
  });

  it('U161: an SMTP DNS failure naming the host reports "dns lookup failed" and no host', async () => {
    process.env.N11_SMTP_HOST = 'smtp.internal.example.test';
    sendMail.mockRejectedValueOnce(
      Object.assign(new Error('getaddrinfo ENOTFOUND smtp.internal.example.test'), { code: 'EDNS', command: 'CONN' }),
    );
    const config = configWith({
      type: 'email',
      name: 'ops-mail',
      to: ['alerts@example.test'],
      smtp: { hostEnv: 'N11_SMTP_HOST' },
    });

    const { stdout, json } = await runNotify(config);
    const secrets = ['smtp.internal.example.test', 'ENOTFOUND'];
    expectAbsent(stdout, secrets);
    expect(json.data.failed).toEqual([{ channel: 'ops-mail', error: 'dns lookup failed' }]);
    expectAbsent(await mcpResultFor(stdout, config), secrets);
  });

  it('U161: a webhook DNS failure is classified, not forwarded', async () => {
    process.env.N11_HOOK = 'https://hooks.internal.example.test/services/T000/B000/SECRETSECRET';
    const cause = Object.assign(new Error('getaddrinfo ENOTFOUND hooks.internal.example.test'), {
      code: 'ENOTFOUND',
      hostname: 'hooks.internal.example.test',
    });
    vi.stubGlobal('fetch', vi.fn(async () => {
      throw new TypeError('fetch failed', { cause });
    }));
    const config = configWith({ type: 'webhook', name: 'gw', webhookUrlEnv: 'N11_HOOK' });

    const { stdout, json } = await runNotify(config);
    expect(json.data.failed).toEqual([{ channel: 'gw', error: 'dns lookup failed' }]);
    expectAbsent(stdout, ['hooks.internal.example.test', 'SECRETSECRET']);
  });
});
