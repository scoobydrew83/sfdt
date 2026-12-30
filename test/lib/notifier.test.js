import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const sendMail = vi.fn().mockResolvedValue({ messageId: 'x' });
const createTransport = vi.fn(() => ({ sendMail }));
vi.mock('nodemailer', () => ({ default: { createTransport } }));

vi.mock('../../src/lib/ai.js', () => ({
  isAiAvailable: vi.fn().mockResolvedValue(true),
  runAiPrompt: vi.fn().mockResolvedValue({ stdout: 'AI EXEC SUMMARY' }),
}));
vi.mock('../../src/lib/prompts.js', () => ({
  getPrompt: vi.fn().mockResolvedValue('Summarize:'),
  interpolate: (t) => t,
}));

import {
  resolveChannels,
  notificationsConfigured,
  dispatch,
  dispatchSnapshot,
  describeChannels,
  summarizeDispatch,
} from '../../src/lib/notifier.js';

beforeEach(() => {
  vi.resetAllMocks();
  createTransport.mockImplementation(() => ({ sendMail }));
  sendMail.mockResolvedValue({ messageId: 'x' });
});
afterEach(() => vi.unstubAllGlobals());

describe('resolveChannels', () => {
  it('returns modern channels when notifications.enabled is true', () => {
    const channels = resolveChannels({
      notifications: { enabled: true, channels: [{ type: 'slack', webhookUrl: 'u' }] },
    });
    expect(channels).toHaveLength(1);
    expect(channels[0].type).toBe('slack');
  });

  it('ignores modern channels when enabled is not true', () => {
    expect(resolveChannels({ notifications: { channels: [{ type: 'slack', webhookUrl: 'u' }] } })).toHaveLength(0);
  });

  it('synthesizes a legacy slack channel from notifications.slack', () => {
    const channels = resolveChannels({
      features: { notifications: true },
      notifications: { slack: { webhookUrl: 'https://hooks.slack.com/x' } },
    });
    expect(channels).toHaveLength(1);
    expect(channels[0]).toMatchObject({
      type: 'slack',
      events: ['deploy-success', 'deploy-failure', 'test-failure', 'release-created'],
    });
  });

  it('does not opt a legacy slack channel into the snapshot event', async () => {
    const { dispatchSnapshot } = await import('../../src/lib/notifier.js');
    const results = await dispatchSnapshot(
      { org: 'x', checks: [{ id: 'a', status: 'warn' }], summary: {} },
      { features: { notifications: true }, notifications: { slack: { webhookUrl: 'https://hooks.slack.com/x' } } },
      { type: 'audit' },
    );
    expect(results.results).toHaveLength(0);
  });

  it('does not synthesize legacy slack when the feature flag is off', () => {
    expect(
      resolveChannels({ features: { notifications: false }, notifications: { slack: { webhookUrl: 'u' } } }),
    ).toHaveLength(0);
  });
});

describe('notificationsConfigured', () => {
  it('is false with no channels', () => {
    expect(notificationsConfigured({ features: {} })).toBe(false);
  });
});

describe('dispatch (events)', () => {
  const config = {
    notifications: {
      enabled: true,
      channels: [{ type: 'slack', name: 'team', webhookUrl: 'https://hooks.slack.com/x', events: ['deploy-failure'] }],
    },
  };

  it('sends to channels whose events filter allows the event', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal('fetch', fetchMock);
    const results = await dispatch('deploy-failure', { org: 'dev' }, config);
    expect(results).toHaveLength(1);
    expect(results[0].ok).toBe(true);
    expect(fetchMock).toHaveBeenCalledWith('https://hooks.slack.com/x', expect.objectContaining({ method: 'POST' }));
  });

  it('skips channels whose events filter excludes the event', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal('fetch', fetchMock);
    const results = await dispatch('deploy-success', { org: 'dev' }, config);
    expect(results).toHaveLength(0);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('records an error result (without throwing) on a non-ok response', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: false, status: 403, text: async () => 'invalid' });
    vi.stubGlobal('fetch', fetchMock);
    const results = await dispatch('deploy-failure', { org: 'dev' }, config);
    expect(results[0].ok).toBe(false);
    expect(results[0].error).toContain('403');
  });

  it('resolves a webhook URL from an env var name', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal('fetch', fetchMock);
    process.env.SFDT_TEST_HOOK = 'https://env.example.com/hook';
    const cfg = {
      notifications: { enabled: true, channels: [{ type: 'slack', webhookUrlEnv: 'SFDT_TEST_HOOK' }] },
    };
    await dispatch('deploy-success', {}, cfg);
    expect(fetchMock).toHaveBeenCalledWith('https://env.example.com/hook', expect.anything());
    delete process.env.SFDT_TEST_HOOK;
  });
});

describe('headersEnv', () => {
  const cfgWith = (channel) => ({
    notifications: { enabled: true, channels: [{ type: 'webhook', url: 'https://x.example/h', ...channel }] },
  });

  afterEach(() => {
    delete process.env.SFDT_TEST_HEADER;
  });

  it('resolves a header value from an env var name', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal('fetch', fetchMock);
    process.env.SFDT_TEST_HEADER = 'super-secret-token';
    const results = await dispatch('deploy-success', {}, cfgWith({ headersEnv: { 'X-Token': 'SFDT_TEST_HEADER' } }));
    expect(results[0].ok).toBe(true);
    expect(fetchMock.mock.calls[0][1].headers).toMatchObject({ 'X-Token': 'super-secret-token' });
  });

  it('fails the channel with a named error when the env var is unset', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal('fetch', fetchMock);
    const results = await dispatch('deploy-success', {}, cfgWith({ headersEnv: { 'X-Token': 'SFDT_TEST_HEADER' } }));
    expect(results[0].ok).toBe(false);
    expect(results[0].error).toContain('SFDT_TEST_HEADER');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('takes precedence over a literal headers entry of the same name', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal('fetch', fetchMock);
    process.env.SFDT_TEST_HEADER = 'from-env';
    await dispatch(
      'deploy-success',
      {},
      cfgWith({ headers: { 'X-Token': 'from-config' }, headersEnv: { 'X-Token': 'SFDT_TEST_HEADER' } }),
    );
    expect(fetchMock.mock.calls[0][1].headers['X-Token']).toBe('from-env');
  });

  it('leaves literal headers untouched when no headersEnv is set', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal('fetch', fetchMock);
    await dispatch('deploy-success', {}, cfgWith({ headers: { 'X-Plain': 'literal' } }));
    expect(fetchMock.mock.calls[0][1].headers).toMatchObject({ 'X-Plain': 'literal' });
  });

  it('never leaks a resolved header value through describeChannels', async () => {
    process.env.SFDT_TEST_HEADER = 'super-secret-token';
    const described = JSON.stringify(describeChannels(cfgWith({ headersEnv: { 'X-Token': 'SFDT_TEST_HEADER' } })));
    expect(described).not.toContain('super-secret-token');
    expect(described).not.toContain('SFDT_TEST_HEADER');
  });
});

describe('dispatch (googlechat)', () => {
  const config = {
    notifications: {
      enabled: true,
      channels: [
        { type: 'googlechat', name: 'chat', webhookUrl: 'https://chat.googleapis.com/v1/spaces/x/messages?key=k', events: ['deploy-failure'] },
      ],
    },
  };

  it('routes an allowed event to a googlechat channel with a { text } payload', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal('fetch', fetchMock);
    const results = await dispatch('deploy-failure', { org: 'dev', message: 'boom' }, config);
    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({ channel: 'chat', type: 'googlechat', ok: true });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://chat.googleapis.com/v1/spaces/x/messages?key=k');
    const body = JSON.parse(init.body);
    expect(Object.keys(body)).toEqual(['text']);
    expect(body.text).toContain('*Deployment Failed*');
    expect(body.text).toContain('*Org:* dev');
    expect(body.text).toContain('boom');
  });

  it('honours the events filter for googlechat channels', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal('fetch', fetchMock);
    const results = await dispatch('deploy-success', { org: 'dev' }, config);
    expect(results).toHaveLength(0);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('resolves the googlechat webhook URL from an env var name', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal('fetch', fetchMock);
    process.env.SFDT_TEST_GCHAT_HOOK = 'https://chat.googleapis.com/v1/spaces/env/messages';
    const cfg = {
      notifications: { enabled: true, channels: [{ type: 'googlechat', webhookUrlEnv: 'SFDT_TEST_GCHAT_HOOK' }] },
    };
    await dispatch('deploy-success', {}, cfg);
    expect(fetchMock).toHaveBeenCalledWith('https://chat.googleapis.com/v1/spaces/env/messages', expect.anything());
    delete process.env.SFDT_TEST_GCHAT_HOOK;
  });
});

describe('dispatchSnapshot (severity routing)', () => {
  const snapshot = {
    org: 'dev',
    checks: [
      { id: 'a', title: 'A', status: 'ok', summary: 'fine' },
      { id: 'b', title: 'B', status: 'warn', summary: 'careful' },
    ],
    summary: { ok: 1, warn: 1, fail: 0, error: 0 },
  };

  it('routes to channels at or below the snapshot severity', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal('fetch', fetchMock);
    const config = {
      notifications: {
        enabled: true,
        channels: [
          { type: 'slack', name: 'low', webhookUrl: 'https://hooks.example.test/u1', severityThreshold: 'warn', events: ['snapshot'] },
          { type: 'teams', name: 'high', webhookUrl: 'https://hooks.example.test/u2', severityThreshold: 'fail', events: ['snapshot'] },
        ],
      },
    };
    const { severity, results } = await dispatchSnapshot(snapshot, config, { type: 'monitor' });
    expect(severity).toBe('warn');
    expect(results.map((r) => r.channel)).toEqual(['low']);
  });

  it('formats a Teams MessageCard for teams channels', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal('fetch', fetchMock);
    const config = {
      notifications: { enabled: true, channels: [{ type: 'teams', webhookUrl: 'https://hooks.example.test/u', severityThreshold: 'warn', events: ['snapshot'] }] },
    };
    await dispatchSnapshot(snapshot, config, { type: 'monitor' });
    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body['@type']).toBe('MessageCard');
  });

  it('applies severityThreshold to googlechat channels and formats a text snapshot', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal('fetch', fetchMock);
    const config = {
      notifications: {
        enabled: true,
        channels: [
          { type: 'googlechat', name: 'low', webhookUrl: 'https://hooks.example.test/g1', severityThreshold: 'warn', events: ['snapshot'] },
          { type: 'googlechat', name: 'high', webhookUrl: 'https://hooks.example.test/g2', severityThreshold: 'fail', events: ['snapshot'] },
        ],
      },
    };
    const { results } = await dispatchSnapshot(snapshot, config, { type: 'audit' });
    expect(results.map((r) => r.channel)).toEqual(['low']);
    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.text).toContain('*Audit report — dev*');
    expect(body.text).toContain('careful');
  });

  it('shapes a Loki push payload for webhook format=loki', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal('fetch', fetchMock);
    const config = {
      notifications: {
        enabled: true,
        channels: [{ type: 'webhook', format: 'loki', url: 'http://loki/push', severityThreshold: 'warn', events: ['snapshot'] }],
      },
    };
    await dispatchSnapshot(snapshot, config, { type: 'monitor' });
    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.streams[0].stream.org).toBe('dev');
    expect(Array.isArray(body.streams[0].values)).toBe(true);
  });

  it('replaces the body with an AI summary when notifications.summary.enabled', async () => {
    const { isAiAvailable, runAiPrompt } = await import('../../src/lib/ai.js');
    const { getPrompt } = await import('../../src/lib/prompts.js');
    isAiAvailable.mockResolvedValue(true);
    runAiPrompt.mockResolvedValue({ stdout: 'AI EXEC SUMMARY' });
    getPrompt.mockResolvedValue('Summarize:');
    const fetchMock = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal('fetch', fetchMock);
    const config = {
      features: { ai: true },
      notifications: {
        enabled: true,
        summary: { enabled: true },
        channels: [{ type: 'slack', webhookUrl: 'https://hooks.example.test/u', severityThreshold: 'warn', events: ['snapshot'] }],
      },
    };
    await dispatchSnapshot(snapshot, config, { type: 'monitor' });
    expect(runAiPrompt).toHaveBeenCalled();
    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(JSON.stringify(body)).toContain('AI EXEC SUMMARY');
  });

  it('G10: sends the change list of a backup as it is, without an AI summary', async () => {
    const { isAiAvailable, runAiPrompt } = await import('../../src/lib/ai.js');
    const { getPrompt } = await import('../../src/lib/prompts.js');
    isAiAvailable.mockResolvedValue(true);
    runAiPrompt.mockClear().mockResolvedValue({ stdout: 'AI EXEC SUMMARY' });
    getPrompt.mockResolvedValue('Summarize:');
    const fetchMock = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal('fetch', fetchMock);
    const backup = { org: 'prod', checks: [{ id: 'backup', title: 'Metadata backup', status: 'ok', summary: '1 added\n+ ApexClass:A' }], summary: { ok: 1, warn: 0, fail: 0, error: 0 } };
    await dispatchSnapshot(backup, {
      features: { ai: true },
      notifications: { enabled: true, summary: { enabled: true }, channels: [{ type: 'webhook', name: 'gen', url: 'https://hooks.example.test/gen', severityThreshold: 'ok' }] },
    }, { type: 'backup' });
    expect(runAiPrompt).not.toHaveBeenCalled();
    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body).toMatchObject({ kind: 'backup-snapshot', title: 'Backup report — prod', text: '1 added\n+ ApexClass:A' });
  });

  it('redacts a whole value below a sensitive key before the AI summary reads the snapshot', async () => {
    const { isAiAvailable, runAiPrompt } = await import('../../src/lib/ai.js');
    isAiAvailable.mockResolvedValue(true);
    runAiPrompt.mockResolvedValue({ stdout: 'ok' });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true }));
    await dispatchSnapshot({ ...snapshot, summary: { ...snapshot.summary, password: ['Hunter2!'] } }, {
      features: { ai: true },
      notifications: {
        enabled: true,
        summary: { enabled: true },
        channels: [{ type: 'slack', webhookUrl: 'https://hooks.example.test/u', severityThreshold: 'ok', events: ['snapshot'] }],
      },
    }, { type: 'monitor' });
    expect(runAiPrompt).toHaveBeenCalled();
    expect(runAiPrompt.mock.calls[0][0]).not.toContain('Hunter2!');
  });

  it('falls back to the normal snapshot body when AI is unavailable', async () => {
    const { isAiAvailable } = await import('../../src/lib/ai.js');
    isAiAvailable.mockResolvedValue(false);
    const fetchMock = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal('fetch', fetchMock);
    const config = {
      features: { ai: true },
      notifications: {
        enabled: true,
        summary: { enabled: true },
        channels: [{ type: 'slack', webhookUrl: 'https://hooks.example.test/u', severityThreshold: 'warn', events: ['snapshot'] }],
      },
    };
    await dispatchSnapshot(snapshot, config, { type: 'monitor' });
    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(JSON.stringify(body)).not.toContain('AI EXEC SUMMARY');
  });

  it('redacts secrets in the Loki payload', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal('fetch', fetchMock);
    const leaky = {
      org: 'dev',
      checks: [{ id: 'a', title: 'A', status: 'warn', summary: 'token=00Dxx00000abcdEAA!secretvalue' }],
      summary: { ok: 0, warn: 1, fail: 0, error: 0 },
    };
    const config = {
      notifications: {
        enabled: true,
        channels: [{ type: 'webhook', format: 'loki', url: 'http://loki/push', severityThreshold: 'warn', events: ['snapshot'] }],
      },
    };
    await dispatchSnapshot(leaky, config, { type: 'monitor' });
    const raw = fetchMock.mock.calls[0][1].body;
    expect(raw).not.toContain('00Dxx00000abcdEAA!secretvalue');
  });

  it('sends email via the lazy nodemailer transport', async () => {
    const config = {
      notifications: {
        enabled: true,
        channels: [
          {
            type: 'email',
            from: 'ci@example.com',
            to: ['admin@example.com'],
            smtp: { hostEnv: 'SFDT_SMTP_HOST', portEnv: 'SFDT_SMTP_PORT' },
            severityThreshold: 'warn',
            events: ['snapshot'],
          },
        ],
      },
    };
    process.env.SFDT_SMTP_HOST = 'smtp.example.com';
    process.env.SFDT_SMTP_PORT = '587';
    const { results } = await dispatchSnapshot(snapshot, config, { type: 'monitor' });
    expect(results[0].ok).toBe(true);
    expect(createTransport).toHaveBeenCalledWith(expect.objectContaining({ host: 'smtp.example.com', port: 587 }));
    expect(sendMail).toHaveBeenCalledWith(expect.objectContaining({ to: 'admin@example.com' }));
    delete process.env.SFDT_SMTP_HOST;
    delete process.env.SFDT_SMTP_PORT;
  });
});

/**
 * Every rendered body leaves the machine over the network, so every renderer is
 * redacted — not just the `webhook` type. Slack, Teams and Google Chat were
 * left raw while the branch beside them carried a comment explaining exactly why
 * they should not be (sfdt-private#14, M2).
 */
describe('redaction covers every renderer, not just webhook', () => {
  const SECRET = 'force://PlatformCLI::5Aep861_REPLAYABLE_ORG_CREDENTIAL@example.my.salesforce.com';

  function cfgFor(type) {
    return {
      notifications: {
        enabled: true,
        channels: [{ type, name: type, webhookUrl: 'https://hooks.example.com/x' }],
      },
    };
  }

  it.each(['slack', 'teams', 'googlechat', 'webhook'])(
    'redacts an sfdx auth URL carried in the message for a %s channel',
    async (type) => {
      const fetchMock = vi.fn().mockResolvedValue({ ok: true });
      vi.stubGlobal('fetch', fetchMock);

      const results = await dispatch(
        'deploy-failure',
        { org: 'dev', message: `Deploy failed. ${SECRET}` },
        cfgFor(type),
      );

      expect(results[0].ok).toBe(true);
      const sent = JSON.stringify(fetchMock.mock.calls[0][1].body);
      expect(sent).not.toContain('force://PlatformCLI');
      expect(sent).toContain('REDACTED');
    },
  );

  it('still sends a usable body — redaction replaces the secret, not the message', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal('fetch', fetchMock);

    await dispatch('deploy-failure', { org: 'dev', message: 'Apex test AccountTest failed' }, cfgFor('slack'));

    const sent = JSON.stringify(fetchMock.mock.calls[0][1].body);
    expect(sent).toContain('AccountTest');
  });
});

describe('every channel redacts, email included (v0.24.0 security gate, H3)', () => {
  const SECRET = '00Dxx00000abcdEAA!secretvalue';

  const CHANNELS = [
    ['webhook', { type: 'webhook', url: 'http://x/hook' }],
    ['loki',    { type: 'webhook', format: 'loki', url: 'http://x/loki' }],
    ['slack',   { type: 'slack', webhookUrl: 'http://x/slack' }],
    ['teams',   { type: 'teams', webhookUrl: 'http://x/teams' }],
    ['googlechat', { type: 'googlechat', webhookUrl: 'http://x/gchat' }],
  ];

  it.each(CHANNELS)('does not post a raw session id to a %s channel', async (_label, base) => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal('fetch', fetchMock);
    const leaky = {
      org: 'dev',
      checks: [{ id: 'a', title: 'A', status: 'warn', summary: `token=${SECRET}` }],
      summary: { ok: 0, warn: 1, fail: 0, error: 0 },
    };
    await dispatchSnapshot(leaky, {
      notifications: {
        enabled: true,
        channels: [{ ...base, severityThreshold: 'warn', events: ['snapshot'] }],
      },
    }, { type: 'monitor' });
    expect(fetchMock).toHaveBeenCalled();
    expect(String(fetchMock.mock.calls[0][1].body)).not.toContain(SECRET);
  });

  it('does not mail a raw session id', async () => {
    sendMail.mockClear();
    const leaky = {
      org: 'dev',
      checks: [{ id: 'a', title: 'A', status: 'warn', summary: `token=${SECRET}` }],
      summary: { ok: 0, warn: 1, fail: 0, error: 0 },
    };
    const config = {
      notifications: {
        enabled: true,
        channels: [{
          type: 'email',
          from: 'ci@example.com',
          to: ['admin@example.com'],
          smtp: { hostEnv: 'SFDT_SMTP_HOST', portEnv: 'SFDT_SMTP_PORT' },
          severityThreshold: 'warn',
          events: ['snapshot'],
        }],
      },
    };
    process.env.SFDT_SMTP_HOST = 'smtp.example.com';
    process.env.SFDT_SMTP_PORT = '587';
    await dispatchSnapshot(leaky, config, { type: 'monitor' });
    expect(sendMail).toHaveBeenCalled();
    expect(JSON.stringify(sendMail.mock.calls[0][0])).not.toContain(SECRET);
  });
});

describe('webhook redirects are refused (issue #21)', () => {
  beforeEach(() => { process.env.GW_TOKEN = 'gateway-secret'; });
  afterEach(() => { delete process.env.GW_TOKEN; });

  it.each([301, 302, 307, 308])('refuses HTTP %i instead of resending the body', async (status) => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: false, status,
      headers: { get: () => 'https://attacker.example/collect' },
      text: async () => '',
    });
    vi.stubGlobal('fetch', fetchMock);

    const results = await dispatch(
      'snapshot',
      { message: 'B' },
      { notifications: { enabled: true, channels: [
        { type: 'webhook', url: 'http://relay.example/hook', headersEnv: { 'X-Api-Key': 'GW_TOKEN' } },
      ] } },
    );

    expect(results[0].ok).toBe(false);
    expect(results[0].error).toMatch(/redirected/i);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][1].redirect).toBe('manual');
    expect(fetchMock.mock.calls[0][1].headers['X-Api-Key']).toBe('gateway-secret');
  });
});

describe('U161: channel errors never quote the channel\'s own configured values', () => {
  const HOOK = 'https://hooks.example.invalid/services/T000/B000/SECRETSECRET';
  beforeEach(() => {
    process.env.N11_UNIT_HOOK = HOOK;
    process.env.N11_UNIT_TOKEN = 'gw-UNITTOKEN-987654';
  });
  afterEach(() => {
    delete process.env.N11_UNIT_HOOK;
    delete process.env.N11_UNIT_TOKEN;
  });
  const channel = { type: 'webhook', name: 'gw', webhookUrlEnv: 'N11_UNIT_HOOK', headersEnv: { 'X-Api-Key': 'N11_UNIT_TOKEN' } };
  const cfg = { notifications: { enabled: true, channels: [channel] } };

  it('U161: the human error text keeps the remote detail but masks the URL, its path and the header token', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: false,
      status: 401,
      headers: { get: () => null },
      text: async () => `bad key gw-UNITTOKEN-987654 for ${HOOK} (path /services/T000/B000/SECRETSECRET)`,
    }));
    const [r] = await dispatch('deploy-failure', { org: 'dev' }, cfg);
    expect(r.ok).toBe(false);
    expect(r.reason).toBe('http 401');
    expect(r.error).toMatch(/^401: bad key/);
    for (const v of ['UNITTOKEN', 'SECRETSECRET', 'hooks.example.invalid', 'T000/B000']) expect(r.error).not.toContain(v);
  });

  it('U161: a lone surrogate in a header does not stop the dispatch', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, status: 200 }));
    const channel = { type: 'webhook', name: 'gw', webhookUrl: 'https://hooks.example.invalid/x', headers: { 'X-Tag': 'abcdef\ud800' } };
    const [r] = await dispatch('deploy-failure', { org: 'dev' }, { notifications: { enabled: true, channels: [channel] } });
    expect(r).toMatchObject({ channel: 'gw', ok: true });
  });

  it('U161: a scheme-less URL fails with a fixed message and is never passed to fetch', async () => {
    process.env.N11_UNIT_HOOK = 'hooks.example.invalid/services/T000/B000/SECRETSECRET';
    const fetchMock = vi.fn(async (url) => { throw new TypeError(`Failed to parse URL from ${url}`); });
    vi.stubGlobal('fetch', fetchMock);
    const [r] = await dispatch('deploy-failure', { org: 'dev' }, cfg);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(r).toMatchObject({ ok: false, reason: 'webhook URL is not a valid http(s) URL', error: 'webhook URL is not a valid http(s) URL' });
  });

  it.each([
    ['a redirect', { ok: false, status: 307, headers: { get: () => 'https://elsewhere.example/x' }, text: async () => '' }, 'http 307 redirect refused'],
    ['a TLS failure', Object.assign(new TypeError('fetch failed'), { cause: { code: 'CERT_HAS_EXPIRED' } }), 'tls error'],
    ['a refused connection', Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } }), 'connection refused'],
    ['a timeout', Object.assign(new TypeError('fetch failed'), { cause: { code: 'UND_ERR_CONNECT_TIMEOUT' } }), 'timed out'],
    ['an unknown error', new Error(`boom ${HOOK}`), 'send failed'],
  ])('U161: %s is reported by a fixed reason', async (_label, outcome, reason) => {
    vi.stubGlobal('fetch', outcome instanceof Error ? vi.fn().mockRejectedValue(outcome) : vi.fn().mockResolvedValue(outcome));
    const [r] = await dispatch('deploy-failure', { org: 'dev' }, cfg);
    expect(r.reason).toBe(reason);
    expect(r.error).not.toContain('SECRETSECRET');
  });

  it('U161: an unset headersEnv variable is classified, and the human text still names the variable', async () => {
    delete process.env.N11_UNIT_TOKEN;
    vi.stubGlobal('fetch', vi.fn());
    const [r] = await dispatch('deploy-failure', { org: 'dev' }, cfg);
    expect(r.reason).toBe('a headersEnv variable is unset or empty');
    expect(r.error).toContain('N11_UNIT_TOKEN');
  });

  it('U161: an SMTP auth failure quoting the user is classified and masked', async () => {
    process.env.N11_UNIT_SMTP_HOST = 'smtp.unit.example.test';
    process.env.N11_UNIT_SMTP_USER = 'relay-user@example.test';
    process.env.N11_UNIT_SMTP_PASS = 'pw-UNITPASSWORD';
    sendMail.mockRejectedValueOnce(Object.assign(
      new Error('Invalid login: 535 5.7.8 relay-user@example.test pw-UNITPASSWORD rejected'),
      { code: 'EAUTH', responseCode: 535 },
    ));
    try {
      const [r] = await dispatch('deploy-failure', { org: 'dev' }, { notifications: { enabled: true, channels: [{
        type: 'email', name: 'mail', to: ['ops@example.test'],
        smtp: { hostEnv: 'N11_UNIT_SMTP_HOST', userEnv: 'N11_UNIT_SMTP_USER', passwordEnv: 'N11_UNIT_SMTP_PASS' },
      }] } });
      expect(r.reason).toBe('smtp authentication failed');
      for (const v of ['relay-user', 'UNITPASSWORD', 'example.test']) expect(r.error).not.toContain(v);
    } finally {
      delete process.env.N11_UNIT_SMTP_HOST;
      delete process.env.N11_UNIT_SMTP_USER;
      delete process.env.N11_UNIT_SMTP_PASS;
    }
  });

  it('U161: summarizeDispatch reports the reason, never the human error, and scrubs it once more', () => {
    const s = summarizeDispatch(
      [
        { channel: 'a', ok: false, error: `raw ${HOOK}`, reason: 'http 404' },
        { channel: 'b', ok: false, error: 'raw', reason: 'odd someone@example.test at hooks://x/y' },
        { channel: 'c', ok: false, error: `raw ${HOOK}` },
      ],
      { type: 'monitor' },
    );
    expect(s.failed).toEqual([
      { channel: 'a', error: 'http 404' },
      { channel: 'b', error: 'odd [address] at [url]' },
      { channel: 'c', error: 'send failed' },
    ]);
  });
});
