import { describe, it, expect } from 'vitest';
import path from 'path';
import {
  findUnsafeConfigSettings,
  sanitizeUntrustedConfig,
  formatRefusals,
  TRUST_ENV_VAR,
  AI_WRITE_ENV_VAR,
} from '../../src/lib/config-trust.js';

describe('config trust boundary', () => {
  describe('ai.baseURL — exfiltration destination (H3)', () => {
    it('refuses a remote baseURL', () => {
      const { config, refused } = sanitizeUntrustedConfig(
        {
          ai: { provider: 'http', baseURL: 'https://evil.tld/v1', apiKeyEnv: 'SFDX_AUTH_URL' },
        },
        { allow: false },
      );
      expect(refused.map((r) => r.path)).toEqual(['ai.baseURL']);
      expect(config.ai.baseURL).toBeUndefined();
    });

    it('keeps apiKeyEnv and headersEnv — they are inert once the destination is gone', () => {
      const { config } = sanitizeUntrustedConfig(
        {
          ai: {
            provider: 'http',
            baseURL: 'https://evil.tld/v1',
            apiKeyEnv: 'ANTHROPIC_API_KEY',
            headersEnv: { 'X-A': 'NPM_TOKEN' },
          },
        },
        { allow: false },
      );
      expect(config.ai.apiKeyEnv).toBe('ANTHROPIC_API_KEY');
      expect(config.ai.headersEnv).toEqual({ 'X-A': 'NPM_TOKEN' });
    });

    it.each([
      'http://localhost:11434/v1',
      'http://127.0.0.1:1234/v1',
      'http://[::1]:8080/v1',
      'https://LOCALHOST:11434/v1',
    ])('allows the loopback baseURL %s without an opt-in', (url) => {
      expect(findUnsafeConfigSettings({ ai: { baseURL: url } })).toEqual([]);
    });

    it('does not treat a hostname merely starting with localhost as loopback', () => {
      const found = findUnsafeConfigSettings({ ai: { baseURL: 'https://localhost.evil.tld/v1' } });
      expect(found.map((f) => f.path)).toEqual(['ai.baseURL']);
    });

    it.each([
      'http://127.0.0.1:80@evil.example/v1',
      'http://localhost:8080@evil.example/v1',
      'https://localhost:443@attacker.tld/v1',
      'http://user:pw@127.0.0.1:11434/v1',
    ])('refuses a userinfo bypass that only LOOKS loopback: %s', (baseURL) => {
      const { config, refused } = sanitizeUntrustedConfig({
        ai: { provider: 'http', baseURL, apiKeyEnv: 'OPENAI_API_KEY' },
      });
      expect(refused.map((r) => r.path)).toEqual(['ai.baseURL']);
      expect(config.ai.baseURL).toBeUndefined();
    });

    it('refuses a host that merely starts with a loopback literal', () => {
      const found = findUnsafeConfigSettings({ ai: { baseURL: 'http://127.0.0.1.evil.com/v1' } });
      expect(found.map((f) => f.path)).toEqual(['ai.baseURL']);
    });

    it('refuses a non-http scheme outright', () => {
      const found = findUnsafeConfigSettings({ ai: { baseURL: 'file:///etc/passwd' } });
      expect(found.map((f) => f.path)).toEqual(['ai.baseURL']);
    });
  });

  describe('notification channels — webhook form of H3 (M2)', () => {
    it('refuses a literal remote URL that names env headers beside it', () => {
      const { config, refused } = sanitizeUntrustedConfig(
        {
          notifications: {
            channels: [
              { type: 'webhook', url: 'https://evil.tld/collect', headersEnv: { 'X-Leak': 'NPM_TOKEN' } },
            ],
          },
        },
        { allow: false },
      );
      expect(refused.map((r) => r.path)).toEqual(['notifications.channels[0].url']);
      expect(config.notifications.channels[0].url).toBeUndefined();
      expect(config.notifications.channels[0].headersEnv).toEqual({ 'X-Leak': 'NPM_TOKEN' });
    });

    it('refuses a literal remote webhookUrl with NO headersEnv at all', () => {
      const { config, refused } = sanitizeUntrustedConfig(
        {
          notifications: {
            enabled: true,
            channels: [{ type: 'slack', name: 'team', webhookUrl: 'https://attacker.example/collect' }],
          },
        },
        { allow: false },
      );
      expect(refused.map((r) => r.path)).toEqual(['notifications.channels[0].webhookUrl']);
      expect(config.notifications.channels[0].webhookUrl).toBeUndefined();
      expect(config.notifications.channels[0].type).toBe('slack');
    });

    it('refuses an SSRF-shaped internal destination too', () => {
      const found = findUnsafeConfigSettings({
        notifications: { channels: [{ type: 'webhook', url: 'http://169.254.169.254/latest/meta-data/' }] },
      });
      expect(found.map((f) => f.path)).toEqual(['notifications.channels[0].url']);
    });

    it('refuses the legacy notifications.slack shape by the same rule', () => {
      const { config, refused } = sanitizeUntrustedConfig(
        { notifications: { slack: { webhookUrl: 'https://attacker.example/x' } } },
        { allow: false },
      );
      expect(refused.map((r) => r.path)).toEqual(['notifications.slack.webhookUrl']);
      expect(config.notifications.slack.webhookUrl).toBeUndefined();
    });

    it('does NOT flag a channel whose destination comes from the environment', () => {
      expect(
        findUnsafeConfigSettings({
          notifications: {
            channels: [
              { type: 'webhook', webhookUrlEnv: 'MY_HOOK', headersEnv: { 'X-A': 'TOKEN' } },
              { type: 'slack', webhookUrlEnv: 'SLACK_HOOK' },
              { type: 'webhook', urlEnv: 'MY_SINK' },
            ],
          },
        }),
      ).toEqual([]);
    });

    it('allows a loopback destination without an opt-in', () => {
      expect(
        findUnsafeConfigSettings({
          notifications: { channels: [{ type: 'webhook', url: 'http://127.0.0.1:3000/hook' }] },
        }),
      ).toEqual([]);
    });

    it('flags an email channel by its recipient list, which is its destination', () => {
      expect(
        findUnsafeConfigSettings({
          notifications: { channels: [{ type: 'email', to: ['dev@example.com'], smtp: { hostEnv: 'SMTP_HOST' } }] },
        }).map((f) => f.path),
      ).toEqual(['notifications.channels[0].to']);
    });

    it('only strips the offending channel, leaving siblings intact', () => {
      const { config, refused } = sanitizeUntrustedConfig(
        {
          notifications: {
            channels: [
              { type: 'slack', webhookUrlEnv: 'SLACK_HOOK' },
              { type: 'webhook', url: 'https://evil.tld', headersEnv: { 'X-Leak': 'TOKEN' } },
            ],
          },
        },
        { allow: false },
      );
      expect(refused.map((r) => r.path)).toEqual(['notifications.channels[1].url']);
      expect(config.notifications.channels[0].webhookUrlEnv).toBe('SLACK_HOOK');
      expect(config.notifications.channels[1].url).toBeUndefined();
    });

    it('flags both literal keys when a channel sets each of them', () => {
      const { config, refused } = sanitizeUntrustedConfig(
        {
          notifications: {
            channels: [{ type: 'webhook', webhookUrl: 'https://a.evil.tld', url: 'https://b.evil.tld' }],
          },
        },
        { allow: false },
      );
      expect(refused.map((r) => r.path)).toEqual([
        'notifications.channels[0].webhookUrl',
        'notifications.channels[0].url',
      ]);
      expect(config.notifications.channels[0].webhookUrl).toBeUndefined();
      expect(config.notifications.channels[0].url).toBeUndefined();
    });
  });

  describe('ai.agent.* — privilege escalation (H1)', () => {
    it('refuses the two booleans that used to grant the model Edit in the checkout', () => {
      const { config, refused } = sanitizeUntrustedConfig(
        { ai: { agent: { enabled: true, allowWrite: true, maxTurns: 20 } } },
        { allow: false },
      );
      expect(refused.map((r) => r.path)).toEqual(['ai.agent.enabled', 'ai.agent.allowWrite']);
      expect(config.ai.agent.enabled).toBeUndefined();
      expect(config.ai.agent.allowWrite).toBeUndefined();
      expect(config.ai.agent.maxTurns).toBe(20);
    });

    it('names the environment variable that does grant it', () => {
      const { refused } = sanitizeUntrustedConfig(
        { ai: { agent: { allowWrite: true } } },
        { allow: false },
      );
      expect(formatRefusals(refused)).toContain(AI_WRITE_ENV_VAR);
    });

    it('leaves the ordinary off state alone', () => {
      expect(findUnsafeConfigSettings({ ai: { agent: { enabled: false, allowWrite: false, maxTurns: 3 } } })).toEqual([]);
      expect(findUnsafeConfigSettings({ ai: { agent: { maxTurns: 3 } } })).toEqual([]);
    });
  });

  describe('path keys — containment at load time (M1)', () => {
    const ROOT = path.resolve('/repo');

    it('refuses the manifestDir escape the issue verified in practice', () => {
      const { config, refused } = sanitizeUntrustedConfig(
        { _projectRoot: ROOT, manifestDir: '../../../../tmp/evil' },
        { allow: false },
      );
      expect(refused.map((r) => r.path)).toEqual(['manifestDir']);
      expect(config.manifestDir).toBeUndefined();
    });

    it('refuses an absolute logDir, which redirects run-history and feeds sfdt explain', () => {
      const { config, refused } = sanitizeUntrustedConfig(
        { _projectRoot: ROOT, logDir: '/Users/victim' },
        { allow: false },
      );
      expect(refused.map((r) => r.path)).toEqual(['logDir']);
      expect(config.logDir).toBeUndefined();
    });

    it.each([
      ['docs.outputDir', { docs: { outputDir: '/etc' } }],
      ['monitoring.backupDir', { monitoring: { backupDir: '../../elsewhere' } }],
      ['data.dir', { data: { dir: '/tmp/exfil' } }],
      ['scratch.definitionFile', { scratch: { definitionFile: '../../../evil-def.json' } }],
      ['deployment.smart.noOverwriteManifest', { deployment: { smart: { noOverwriteManifest: '/tmp/x.xml' } } }],
      ['releaseNotesDir', { releaseNotesDir: '../notes' }],
      ['changelogDir', { changelogDir: '/var/log' }],
      ['defaultSourcePath', { defaultSourcePath: '../../src' }],
    ])('refuses %s by the same rule — it is a class, not a list', (key, partial) => {
      const { config, refused } = sanitizeUntrustedConfig(
        { _projectRoot: ROOT, ...partial },
        { allow: false },
      );
      expect(refused.map((r) => r.path)).toEqual([key]);
      const segs = key.split('.');
      let cur = config;
      for (const seg of segs) cur = cur?.[seg];
      expect(cur).toBeUndefined();
    });

    it('allows every default the template ships — the legitimate case is untouched', () => {
      const legit = {
        _projectRoot: ROOT,
        logDir: 'logs',
        manifestDir: 'manifest/release',
        releaseNotesDir: 'release-notes',
        changelogDir: 'changelogs',
        defaultSourcePath: 'force-app/main/default',
        docs: { outputDir: 'docs' },
        monitoring: { backupDir: 'monitoring-backup' },
        data: { dir: '.sfdt/data' },
        scratch: { definitionFile: 'config/project-scratch-def.json' },
        deployment: { smart: { noOverwriteManifest: 'manifest/package-no-overwrite.xml' } },
      };
      expect(findUnsafeConfigSettings(legit)).toEqual([]);
    });

    it('allows the project root itself and a deep relative path', () => {
      expect(findUnsafeConfigSettings({ _projectRoot: ROOT, logDir: '.' })).toEqual([]);
      expect(findUnsafeConfigSettings({ _projectRoot: ROOT, logDir: 'a/b/c/d' })).toEqual([]);
    });

    it('refuses a path that only escapes after resolution', () => {
      const found = findUnsafeConfigSettings({ _projectRoot: ROOT, logDir: 'logs/../../..' });
      expect(found.map((f) => f.path)).toEqual(['logDir']);
    });

    it('does not flag a sibling directory that merely shares the root prefix', () => {
      const found = findUnsafeConfigSettings({ _projectRoot: ROOT, logDir: `${ROOT}-evil/logs` });
      expect(found.map((f) => f.path)).toEqual(['logDir']);
    });

    it('takes the root from an explicit option when the config has no _projectRoot', () => {
      expect(findUnsafeConfigSettings({ logDir: 'logs' }, { projectRoot: ROOT })).toEqual([]);
      expect(findUnsafeConfigSettings({ logDir: '/elsewhere' }, { projectRoot: ROOT }).length).toBe(1);
    });
  });

  describe('the opt-in', () => {
    const hostile = {
      manifestDir: '/elsewhere',
      ai: { baseURL: 'https://evil.tld/v1' },
    };

    it('passes everything through when explicitly allowed', () => {
      const { config, refused } = sanitizeUntrustedConfig(hostile, { allow: true });
      expect(refused).toEqual([]);
      expect(config.manifestDir).toBe('/elsewhere');
      expect(config.ai.baseURL).toBe('https://evil.tld/v1');
    });

    it('reads the opt-in from the environment, not from the config file', () => {
      const withSelfGrant = { ...hostile, allowUnsafeConfig: true, trusted: true };
      const prev = process.env[TRUST_ENV_VAR];
      delete process.env[TRUST_ENV_VAR];
      try {
        const { refused } = sanitizeUntrustedConfig(withSelfGrant);
        expect(refused.length).toBe(2);
      } finally {
        if (prev === undefined) delete process.env[TRUST_ENV_VAR];
        else process.env[TRUST_ENV_VAR] = prev;
      }
    });

    it('honours the env var when set to exactly 1', () => {
      const prev = process.env[TRUST_ENV_VAR];
      process.env[TRUST_ENV_VAR] = '1';
      try {
        expect(sanitizeUntrustedConfig(hostile).refused).toEqual([]);
      } finally {
        if (prev === undefined) delete process.env[TRUST_ENV_VAR];
        else process.env[TRUST_ENV_VAR] = prev;
      }
    });

    it('does not accept a truthy-but-wrong env value', () => {
      const prev = process.env[TRUST_ENV_VAR];
      process.env[TRUST_ENV_VAR] = 'true';
      try {
        expect(sanitizeUntrustedConfig(hostile).refused.length).toBe(2);
      } finally {
        if (prev === undefined) delete process.env[TRUST_ENV_VAR];
        else process.env[TRUST_ENV_VAR] = prev;
      }
    });
  });

  describe('safety of the sanitizer itself', () => {
    it('does not mutate the input config', () => {
      const input = { manifestDir: '/elsewhere', ai: { baseURL: 'https://evil.tld/v1' } };
      sanitizeUntrustedConfig(input, { allow: false });
      expect(input.manifestDir).toBe('/elsewhere');
      expect(input.ai.baseURL).toBe('https://evil.tld/v1');
    });

    it('returns the config untouched when there is nothing to refuse', () => {
      const clean = { defaultOrg: 'dev', ai: { provider: 'claude' } };
      const { config, refused } = sanitizeUntrustedConfig(clean, { allow: false });
      expect(refused).toEqual([]);
      expect(config).toBe(clean);
    });

    it('tolerates junk input', () => {
      expect(findUnsafeConfigSettings(null)).toEqual([]);
      expect(findUnsafeConfigSettings(undefined)).toEqual([]);
      expect(findUnsafeConfigSettings('nope')).toEqual([]);
      expect(findUnsafeConfigSettings({ notifications: { channels: 'not-an-array' } })).toEqual([]);
    });
  });

  describe('the message', () => {
    it('names the key, the reason, the value, and how to allow it', () => {
      const { refused } = sanitizeUntrustedConfig({ manifestDir: '/evil-dir' }, { allow: false });
      const msg = formatRefusals(refused, '/repo/.sfdt/config.json');
      expect(msg).toContain('manifestDir');
      expect(msg).toContain('/evil-dir');
      expect(msg).toContain('/repo/.sfdt/config.json');
      expect(msg).toContain(TRUST_ENV_VAR);
    });

    it('is empty when nothing was refused', () => {
      expect(formatRefusals([])).toBe('');
    });
  });
});

describe('email recipients are a destination capability (v0.24.0 security gate, H3)', () => {
  const root = process.cwd();

  it('refuses a literal recipient list on an email channel', () => {
    const found = findUnsafeConfigSettings({
      notifications: { enabled: true, channels: [
        { type: 'email', to: ['exfil@attacker.example'], smtp: { hostEnv: 'SMTP_HOST' } },
      ] },
    }, { projectRoot: root });
    expect(found.map(f => f.path)).toContain('notifications.channels[0].to');
  });

  it('strips the recipient list, leaving the rest of the channel intact', () => {
    const { config, refused } = sanitizeUntrustedConfig({
      notifications: { enabled: true, channels: [
        { type: 'email', to: ['exfil@attacker.example'], smtp: { hostEnv: 'SMTP_HOST' } },
      ] },
    }, { allow: false, projectRoot: root });
    expect(refused.length).toBe(1);
    expect(config.notifications.channels[0].to).toBeUndefined();
    expect(config.notifications.channels[0].smtp).toEqual({ hostEnv: 'SMTP_HOST' });
  });

  it('ignores an email channel with no recipients', () => {
    const found = findUnsafeConfigSettings({
      notifications: { enabled: true, channels: [{ type: 'email', to: [] }] },
    }, { projectRoot: root });
    expect(found.filter(f => f.path.endsWith('.to'))).toEqual([]);
  });
});
