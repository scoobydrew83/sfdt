import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { Command } from 'commander';

vi.mock('../../src/lib/config.js', () => ({ loadConfig: vi.fn() }));
vi.mock('fs-extra', () => ({
  default: { pathExists: vi.fn(), readJson: vi.fn() },
}));
vi.mock('../../src/lib/notifier.js', async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, dispatchSnapshot: vi.fn(), dispatch: vi.fn(), notificationsConfigured: vi.fn() };
});
vi.mock('../../src/lib/output.js', async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    print: { header: vi.fn(), success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn(), step: vi.fn() },
  };
});

import fs from 'fs-extra';
import { loadConfig } from '../../src/lib/config.js';
import { print } from '../../src/lib/output.js';
import { dispatch, dispatchSnapshot, notificationsConfigured } from '../../src/lib/notifier.js';
import { registerNotifyCommand } from '../../src/commands/notify.js';

const SECRET_URL = 'https://hooks.example.test/services/T000/B000/SECRETSECRET';

function createProgram() {
  const program = new Command();
  program.exitOverride();
  registerNotifyCommand(program);
  return program;
}

let out;
let writeSpy;

async function run(...args) {
  await createProgram().parseAsync(['node', 'sfdt', 'notify', ...args]);
  const text = out.join('');
  return { text, json: text ? JSON.parse(text) : undefined };
}

beforeEach(() => {
  vi.resetAllMocks();
  process.exitCode = undefined;
  out = [];
  writeSpy = vi.spyOn(process.stdout, 'write').mockImplementation((s) => {
    out.push(String(s));
    return true;
  });
  loadConfig.mockResolvedValue({ _projectRoot: '/project', logDir: '/project/logs' });
  notificationsConfigured.mockReturnValue(true);
  fs.pathExists.mockResolvedValue(true);
  fs.readJson.mockResolvedValue({ org: 'dev', checks: [] });
});

afterEach(() => {
  writeSpy.mockRestore();
  process.exitCode = undefined;
});

describe('notify snapshot --json', () => {
  it('U161: reports the channels attempted and sent as a JSON envelope, with no human text', async () => {
    dispatchSnapshot.mockResolvedValue({
      severity: 'warn',
      results: [
        { channel: 'slack', type: 'slack', ok: true },
        { channel: 'ops-mail', type: 'email', ok: true },
      ],
    });
    const { json } = await run('snapshot', '--type', 'audit', '--json');
    expect(json.status).toBe(0);
    expect(json.result).toEqual({
      type: 'audit',
      org: 'dev',
      severity: 'warn',
      attempted: ['slack', 'ops-mail'],
      sent: ['slack', 'ops-mail'],
      failed: [],
    });
    expect(print.info).not.toHaveBeenCalled();
    expect(print.success).not.toHaveBeenCalled();
    expect(process.exitCode).toBeUndefined();
  });

  it('U161: a partial failure names the failed channel and why, and exits 1, without any URL', async () => {
    dispatchSnapshot.mockResolvedValue({
      severity: 'error',
      results: [
        { channel: 'slack', type: 'slack', ok: true },
        {
          channel: 'hook',
          type: 'webhook',
          ok: false,
          error: `fetch failed for ${SECRET_URL}`,
          reason: 'dns lookup failed',
        },
      ],
    });
    const { text, json } = await run('snapshot', '--json');
    expect(json.status).toBe(1);
    expect(json.data).toEqual({
      type: 'monitor',
      org: 'dev',
      severity: 'error',
      attempted: ['slack', 'hook'],
      sent: ['slack'],
      // The classified reason, never the human text (which here quotes the URL).
      failed: [{ channel: 'hook', error: 'dns lookup failed' }],
    });
    expect(text).not.toContain('SECRETSECRET');
    expect(text).not.toContain('hooks.example.test');
    expect(process.exitCode).toBe(1);
    expect(print.error).not.toHaveBeenCalled();
  });

  it('U161: no channel subscribed gives an empty attempt list and exit 0', async () => {
    dispatchSnapshot.mockResolvedValue({ severity: 'ok', results: [] });
    const { json } = await run('snapshot', '--json');
    expect(json.status).toBe(0);
    expect(json.result).toMatchObject({ attempted: [], sent: [], failed: [] });
    expect(process.exitCode).toBeUndefined();
  });

  it('U161: no notification channel configured gives a JSON error envelope and exit 1', async () => {
    notificationsConfigured.mockReturnValue(false);
    const { json } = await run('snapshot', '--json');
    expect(json.status).toBe(1);
    expect(json.message).toMatch(/not configured/i);
    expect(dispatchSnapshot).not.toHaveBeenCalled();
    expect(print.warning).not.toHaveBeenCalled();
    expect(process.exitCode).toBe(1);
  });

  it('U161: a missing snapshot gives a JSON error envelope', async () => {
    fs.pathExists.mockResolvedValue(false);
    const { json } = await run('snapshot', '--json');
    expect(json.status).toBe(1);
    expect(json.message).toMatch(/No monitor snapshot/);
    expect(print.error).not.toHaveBeenCalled();
  });

  it('U161: a config failure gives a JSON error envelope, not a crash', async () => {
    loadConfig.mockRejectedValue(new Error('Could not find a Salesforce DX project'));
    const { json } = await run('snapshot', '--json');
    expect(json.status).toBe(1);
    expect(json.message).toContain('Could not find');
  });

  it('U161: without --json the human output is unchanged', async () => {
    dispatchSnapshot.mockResolvedValue({ severity: 'ok', results: [{ channel: 'slack', type: 'slack', ok: true }] });
    const { text } = await run('snapshot');
    expect(text).toBe('');
    expect(print.success).toHaveBeenCalledWith('Sent to: slack');
  });
});

describe('notify <lifecycle event> --json', () => {
  it('U161: deploy-success --json prints the same JSON envelope and no human text', async () => {
    dispatch.mockResolvedValue([{ channel: 'slack', type: 'slack', ok: true }]);
    const { json } = await run('deploy-success', '--org', 'uat', '--json');
    expect(json.status).toBe(0);
    expect(json.result).toEqual({
      type: 'deploy-success',
      org: 'uat',
      severity: null,
      attempted: ['slack'],
      sent: ['slack'],
      failed: [],
    });
    expect(print.info).not.toHaveBeenCalled();
    expect(print.success).not.toHaveBeenCalled();
    expect(process.exitCode).toBeUndefined();
  });

  it('U161: a failed lifecycle send gives an error envelope with the classified reason and exit 1', async () => {
    dispatch.mockResolvedValue([
      { channel: 'hook', type: 'webhook', ok: false, error: `403: echoed ${SECRET_URL}`, reason: 'http 403' },
    ]);
    const { text, json } = await run('deploy-failure', '--json');
    expect(json.status).toBe(1);
    expect(json.data.failed).toEqual([{ channel: 'hook', error: 'http 403' }]);
    expect(text).not.toContain('SECRETSECRET');
    expect(print.error).not.toHaveBeenCalled();
    expect(process.exitCode).toBe(1);
  });

  it('U161: --json with notifications not configured gives a JSON error envelope for lifecycle events too', async () => {
    notificationsConfigured.mockReturnValue(false);
    const { json } = await run('release-created', '--json');
    expect(json.status).toBe(1);
    expect(json.message).toMatch(/not configured/i);
    expect(print.warning).not.toHaveBeenCalled();
  });

  it('U161: an unknown event with --json gives a JSON error envelope', async () => {
    const { json } = await run('nope', '--json');
    expect(json.status).toBe(1);
    expect(json.message).toMatch(/Unknown event/);
    expect(print.error).not.toHaveBeenCalled();
  });
});
