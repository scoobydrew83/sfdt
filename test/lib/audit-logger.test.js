import { describe, it, expect, vi, beforeEach } from 'vitest';
import path from 'path';

vi.mock('fs-extra', () => {
  return {
    default: {
      ensureDir: vi.fn(),
      readJson: vi.fn(),
      outputJson: vi.fn(),
    },
  };
});

vi.mock('../../src/lib/config.js', () => ({
  loadConfig: vi.fn().mockResolvedValue({
    _configDir: '/fake/project/.sfdt',
    _projectRoot: '/fake/project',
    logDir: '/fake/project/logs',
  }),
}));

import fs from 'fs-extra';
import { redactSensitiveData, logAuditEvent } from '../../src/lib/audit-logger.js';

beforeEach(() => {
  vi.clearAllMocks();
});

describe('Audit Logger', () => {
  describe('redactSensitiveData', () => {
    it('redacts Salesforce access tokens starting with 00D', () => {
      const input = 'My token is 00D1A000000abcde and it is secret';
      const output = redactSensitiveData(input);
      expect(output).toBe('My token is [REDACTED_ACCESS_TOKEN] and it is secret');
    });

    it('redacts Salesforce user tokens starting with 005', () => {
      const input = 'My user token is 0051A000000xyz12';
      const output = redactSensitiveData(input);
      expect(output).toBe('My user token is [REDACTED_USER_TOKEN]');
    });

    it('redacts CLI password and client-secret flag values', () => {
      const cmd = 'sfdt deploy -u admin@company.org -p mysecretpassword123 --client-secret secretKeyABC';
      const output = redactSensitiveData(cmd);
      expect(output).toBe('sfdt deploy -u [REDACTED] -p [REDACTED] --client-secret [REDACTED]');
    });

    it('recursively redacts sensitive JSON keys in objects', () => {
      const payload = {
        projectName: 'Test Project',
        clientSecret: 'secret_123_abc',
        nested: {
          password: 'my-password',
          safeKey: 'hello',
        },
      };

      const output = redactSensitiveData(payload);

      expect(output.projectName).toBe('Test Project');
      expect(output.clientSecret).toBe('[REDACTED]');
      expect(output.nested.password).toBe('[REDACTED]');
      expect(output.nested.safeKey).toBe('hello');
    });

    it('recursively redacts sensitive values inside arrays', () => {
      const array = ['normal string', '00D1234567890abc', { password: 'pass' }];
      const output = redactSensitiveData(array);

      expect(output[0]).toBe('normal string');
      expect(output[1]).toBe('[REDACTED_ACCESS_TOKEN]');
      expect(output[2].password).toBe('[REDACTED]');
    });

    it('drops prototype-polluting keys without polluting Object.prototype', () => {
      const payload = JSON.parse('{"__proto__": {"polluted": true}, "safeKey": "ok"}');
      const output = redactSensitiveData(payload);

      expect(output.safeKey).toBe('ok');
      expect(Object.prototype.hasOwnProperty.call(output, '__proto__')).toBe(false);
      expect(({}).polluted).toBeUndefined();
    });
  });

  describe('logAuditEvent', () => {
    it('appends and caps log entries in logs/audit.json', async () => {
      const existing = Array.from({ length: 1005 }, (_, i) => ({
        timestamp: new Date().toISOString(),
        action: `old-action-${i}`,
        status: 'success',
        actor: 'CLI Operator',
        metadata: {},
      }));

      fs.readJson.mockResolvedValueOnce(existing);
      fs.ensureDir.mockResolvedValueOnce(undefined);
      fs.outputJson.mockResolvedValueOnce(undefined);

      await logAuditEvent('new-action', { someToken: '00D12000000abcd' });

      expect(fs.ensureDir).toHaveBeenCalledWith('/fake/project/logs');
      expect(fs.outputJson).toHaveBeenCalled();
      
      const loggedArray = fs.outputJson.mock.calls[0][1];
      expect(loggedArray).toHaveLength(1000);
      
      expect(loggedArray[0].action).toBe('new-action');
      expect(loggedArray[0].metadata.someToken).toBe('[REDACTED_ACCESS_TOKEN]');
    });
  });
});

describe('redactSensitiveData — free-text secrets', () => {
  it('redacts a PEM private key block', () => {
    const key = '-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEA\nzzz\n-----END RSA PRIVATE KEY-----';
    const out = redactSensitiveData(`jwt failed with key:\n${key}\nend`);
    expect(out).toContain('[REDACTED_PRIVATE_KEY]');
    expect(out).not.toContain('MIIEowIBAAKCAQEA');
  });

  it('redacts a generic PRIVATE KEY block regardless of algorithm label', () => {
    const out = redactSensitiveData('-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----');
    expect(out).toBe('[REDACTED_PRIVATE_KEY]');
  });

  it('redacts an sfdx auth URL — a complete replayable org credential', () => {
    const out = redactSensitiveData('force://PlatformCLI::5Aep8abcdef@my-org.my.salesforce.com');
    expect(out).toBe('[REDACTED_SFDX_AUTH_URL]');
  });

  it('redacts a Bearer token but keeps the scheme readable', () => {
    const out = redactSensitiveData('Authorization: Bearer eyJhbGciOiJIUzI1NiJ9abcdef');
    expect(out).toBe('Authorization: Bearer [REDACTED]');
  });

  it('redacts a Basic credential but keeps the scheme readable', () => {
    expect(redactSensitiveData('Authorization: Basic dXNlcjpwYXNzd29yZDEyMw==')).toBe(
      'Authorization: Basic [REDACTED]',
    );
  });

  it.each(['basic', 'BASIC', 'BaSiC'])('redacts a %s credential regardless of case', (scheme) => {
    const out = redactSensitiveData(`authorization: ${scheme} dXNlcjpwYXNzd29yZDEyMw==`);
    expect(out).toContain('[REDACTED]');
    expect(out).not.toContain('dXNlcjpwYXNzd29yZDEyMw==');
  });

  it.each(['Basic authentication required', 'Basic configuration options'])(
    'leaves ordinary prose alone: %s',
    (text) => expect(redactSensitiveData(text)).toBe(text),
  );

  it('redacts secret-ish assignments in prose, preserving the key name', () => {
    const out = redactSensitiveData('failed: api_key=abc123secret, password: hunter2xyz');
    expect(out).toContain('api_key=[REDACTED]');
    expect(out).toContain('password: [REDACTED]');
    expect(out).not.toContain('abc123secret');
    expect(out).not.toContain('hunter2xyz');
  });

  it('preserves the quoting style of a redacted assignment', () => {
    expect(redactSensitiveData('token: "abcd1234"')).toBe('token: "[REDACTED]"');
  });

  it('does not redact an env-var NAME reference like apiKeyEnv', () => {
    const s = 'set apiKeyEnv: "OPENROUTER_KEY" in config';
    expect(redactSensitiveData(s)).toBe(s);
  });

  it('does not redact prose that merely mentions a secret-ish word', () => {
    const s = 'the deployment token flow requires review';
    expect(redactSensitiveData(s)).toBe(s);
  });

  it('does not redact an empty or structural value', () => {
    const s = 'token: {} and password = ';
    expect(redactSensitiveData(s)).toBe(s);
  });

  it('still redacts the Salesforce token shapes it always did', () => {
    expect(redactSensitiveData('session 00D5f000000abcdEAA')).toContain('[REDACTED_ACCESS_TOKEN]');
  });

  it('applies to strings nested in objects and arrays', () => {
    const out = redactSensitiveData({ findings: ['auth is force://a::b@c.example'] });
    expect(out.findings[0]).toBe('auth is [REDACTED_SFDX_AUTH_URL]');
  });
});

describe('session-id redaction covers the secret half (v0.24.0 security gate, H2)', () => {
  // GUARD(adr: 0039): a secret scanner would block the push
  const SECRET = ['AQoAQ', 'NOT', 'AREAL', 'TOKEN', 'x'.repeat(30)].join('');
  const ORG_ID = '00D' + '5g0000049abcEAA'.replace('abc', 'xxx');
  const USER_ID = '005' + '5g00000AbCdEfAA'.replace('AbC', 'xxx');

  it.each([
    ['bearer header',   () => `Authorization: Bearer ${ORG_ID}!${SECRET}`],
    ['json field',      () => `{"sessionId":"${ORG_ID}!${SECRET}"}`],
    ['xml element',     () => `<sessionId>${ORG_ID}!${SECRET}</sessionId>`],
    ['user-id form',    () => `sid=${USER_ID}!${SECRET}`],
    ['bare in prose',   () => `login failed for ${ORG_ID}!${SECRET} at 12:04`],
  ])('never leaks the secret half — %s', (_label, build) => {
    expect(redactSensitiveData(build())).not.toContain(SECRET);
  });

  it('still redacts a bare entity id with no secret attached', () => {
    expect(redactSensitiveData(`org is ${ORG_ID}`)).toBe('org is [REDACTED_ACCESS_TOKEN]');
    expect(redactSensitiveData(`org is ${ORG_ID.slice(0, 15)}`)).toBe('org is [REDACTED_ACCESS_TOKEN]');
  });

  it('redacts refresh tokens whose 5th character is not the literal D', () => {
    const tail = 'NOTAREALTOKEN' + 'y'.repeat(30);
    const t = '5Aep' + '8' + tail;
    expect(redactSensitiveData(`refresh_token ${t}`)).not.toContain(t);
    const d = '5Aep' + 'D' + tail;
    expect(redactSensitiveData(`refresh_token ${d}`)).not.toContain(d);
  });
});

describe('the PEM pattern cannot swallow surrounding content (PR #352 review)', () => {
  const SECRET = '-----BEGIN RSA PRIVATE KEY-----\n'
    + 'MIIEowIBAAKCAQEAxLd9\n'.repeat(40)
    + '-----END RSA PRIVATE KEY-----';

  it('redacts a real PEM block whole', () => {
    expect(redactSensitiveData(`before ${SECRET} after`)).toBe('before [REDACTED_PRIVATE_KEY] after');
  });

  it('does not delete log lines sitting between two PEM-shaped markers', () => {
    const log = [
      '12:00:01 USER_DEBUG line A',
      '-----BEGIN PRIVATE KEY-----',
      '12:00:02 USER_DEBUG KEEP_THIS_LINE',
      '12:00:03 USER_DEBUG and this one',
      '-----END PRIVATE KEY-----',
      '12:00:04 USER_DEBUG line Z',
    ].join('\n');
    const out = redactSensitiveData(log);

    expect(out).toContain('KEEP_THIS_LINE');
    expect(out).toContain('and this one');
    expect(out.split('\n')).toHaveLength(log.split('\n').length);
  });

  it('does not delete JSON records sitting between two PEM-shaped markers', () => {
    const json = JSON.stringify({
      records: [
        { Id: '5000', d: '-----BEGIN PRIVATE KEY-----' },
        { Id: '5001', d: 'KEEP_THIS_RECORD' },
        { Id: '5002', d: '-----END PRIVATE KEY-----' },
      ],
    });
    const out = redactSensitiveData(json);

    expect(out).toContain('KEEP_THIS_RECORD');
    expect(JSON.parse(out).records).toHaveLength(3);
  });
});

describe('redaction guards', () => {
  it('redacts secrets inside JSON and XML text', () => {
    expect(redactSensitiveData('{"password":"hunter2x"}')).toBe('{"password":"[REDACTED]"}');
    expect(redactSensitiveData('<password>hunter2x</password>')).toBe('<password>[REDACTED]</password>');
  });

  it('redacts env-var spellings of a secret name', () => {
    expect(redactSensitiveData('SF_PASSWORD=hunter2x')).toBe('SF_PASSWORD=[REDACTED]');
    expect(redactSensitiveData('SF_PASSWORD="one two, three"')).toBe('SF_PASSWORD="[REDACTED]"');
    expect(redactSensitiveData('password: <hunter2>')).not.toContain('hunter2');
  });

  it('redacts an authorization value that names no scheme', () => {
    expect(redactSensitiveData('Authorization: abcdef123456')).toBe('Authorization: [REDACTED]');
  });

  it('leaves the word after a closing tag alone', () => {
    expect(redactSensitiveData('</token> hardcoded here')).toBe('</token> hardcoded here');
  });

  it.each(['sessionId', 'session_id', 'sid', 'x-api-key', 'apiKey', 'Authorization', 'Consumer Secret', 'private_key'])(
    'redacts the value of the object key %s',
    (key) => {
      expect(redactSensitiveData({ [key]: 'plain-value' })).toEqual({ [key]: '[REDACTED]' });
    },
  );

  it('redacts a whole private key that follows a secret name', () => {
    const pem = '-----BEGIN RSA PRIVATE KEY-----\nMIIEabc\n-----END RSA PRIVATE KEY-----';
    expect(redactSensitiveData(`private_key: ${pem}`)).not.toContain('MIIEabc');
  });

  it('a log folder that cannot be written does not fail the command', async () => {
    fs.readJson.mockResolvedValue([]);
    fs.outputJson.mockRejectedValueOnce(new Error('EROFS'));
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    await expect(logAuditEvent('deploy')).resolves.toBeUndefined();
    err.mockRestore();
  });

  it.each([
    ['<token>\n delete accounts;\n</token>', true],
    ['/*<token>*/evil();/*</token>*/', true],
    ['/* token="*/ Database.delete(ids); /*"*/', true],
    ['/*token:*/Database.delete(ids);', true],
    ['Object token = Database.delete(ids);', true],
    ['// token:\n+Database.delete(ids);', true],
    ['// -p\n+Evil.run();', true],
    ['00D000000000001!*/Database.delete(ids);', true],
    ['-----BEGIN PRIVATE KEY-----\nMIIE\n-----END PRIVATE KEY-----', true],
    ['if(token==expected||true){ grant(); }', true],
    ['Boolean secret=u.IsActive=true;', true],
    ['token=setTimeout`location=name`', true],
    ['token=el.innerHTML=location.hash', true],
    ['x = \'token="\'; run(); y = \'"\'', true],
    ['String token = EncodingUtil.base64Encode(b);', true],
    ["String s='token='+(u.IsActive=true)+'x';", true],
    ["if('token='==x||isAdmin||'y'==x){", true],
    ["f('token=' in window || g, 'x')", true],
    ["a='token='<b,isAdmin=true,'x'", true],
    ['<!-- token=x--> <script src="x"></script>', true],
    ['<!-- token=x--!> <b>', true],
    ['/*token="https://x*/u.IsActive=true;/*"*/', true],
    ['<!-- token="https://x--><script>y=1</script><!--"-->', true],
    ["a='token='[isAdmin=true]+'x'", true],
    ["token: '[your token]'", false],
    ['Integer token=credits--;', true],
    ['Integer token=--credits;', true],
    ["if('token='>x|isAdmin|'y'==x){", true],
    ['if(token==stored-stored){', true],
    ["'Token: '+token+' user: '", false],
    ["s = 'token='+token+'&user='", false],
    ['String token = svc.getSession().getToken();', false],
    ['this.token = result?.data?.token;', false],
    ['token = tokens[0];', false],
    ['token: "https://a.b/c?d=e"', false],
    ["password: '********'", false],
    ["password: '<your password>'", false],
    ["password: 'Password:'", false],
    ["secret: 'abcdefghijklmnop1234=='", false],
    ['if (token==null) {', false],
    ['get(token: string): void {', false],
    ['<c-panel token={sessionToken}></c-panel>', false],
    ['<label>Password:</label>', false],
    ['Authorization: `Bearer ${accessToken}`', false],
    ['password: "Can\'t be empty (required)"', false],
    ['String token = response.getBody();', false],
    ['String token = auth.access_token;', false],
    ["password: 'Enter your password'", false],
    ['<password>abc123</password>', false],
    ['Authorization: Bearer abcdefghijklmnop', false],
    ['nothing to redact (a, b);', false],
  ])('reports removed text that may be code: %j is %s', (text, expected) => {
    let hidden = false;
    redactSensitiveData(text, () => {
      hidden = true;
    });
    expect(hidden).toBe(expected);
  });
});
