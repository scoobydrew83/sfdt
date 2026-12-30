import { describe, it, expect, vi } from 'vitest';
import { readFileSync, existsSync, statSync, mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { generateKeyPairSync, X509Certificate } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Command } from 'commander';
import { execa } from 'execa';

import { registerCiCommand } from '../../src/commands/ci.js';
import {
  runCiDoctor,
  checkLogin,
  checkSecrets,
  checkAuthUrlSecret,
  checkJwtCertificate,
  checkScratchSignupVars,
  checkCliNodeFloor,
  checkPluginTrust,
} from '../../src/lib/ci-doctor.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SF_FIXTURES = path.resolve(__dirname, '..', 'fixtures', 'sf-cli');
const sfFixture = (name) => readFileSync(path.join(SF_FIXTURES, name), 'utf-8');
const CERT = path.resolve(__dirname, '..', 'fixtures', 'ci-doctor', 'jwt-placeholder.crt');

const AUTH_URL = 'force://PlatformCLI::placeholder-refresh-token-0123456789@example.invalid';
const JWT_ENV = {
  SFDX_CONSUMER_KEY: 'placeholder-consumer-key-0123456789',
  SFDX_JWT_SECRET_KEY: '-----BEGIN PRIVATE KEY-----\nplaceholder\n-----END PRIVATE KEY-----',
  SFDX_USERNAME: 'ci-user@example.invalid',
};
const LOGIN_OK = JSON.stringify({
  status: 0,
  result: { username: 'ci-user@example.invalid', orgId: '00D000000000000AAA', instanceUrl: 'https://example.invalid' },
  warnings: [],
});

const byId = (results, id) => results.find((r) => r.id === id);

/** A stub `sf` for execa: records each call and answers from `respond`. */
function stubSf(respond) {
  const calls = [];
  const impl = vi.fn(async (file, args, opts) => {
    const call = { file, args, opts, keyFile: null };
    const keyIdx = args.indexOf('--jwt-key-file');
    if (keyIdx >= 0) {
      const keyFile = args[keyIdx + 1];
      call.keyFile = { path: keyFile, mode: statSync(keyFile).mode & 0o777, content: readFileSync(keyFile, 'utf-8') };
    }
    calls.push(call);
    return respond(file, args, opts);
  });
  return { impl, calls };
}

const sfVersion = (node = '22.23.5') => ({ exitCode: 0, stdout: `@salesforce/cli/2.161.16 linux-x64 node-v${node}\n` });

describe('sfdt ci doctor — command', () => {
  it('G02: `sfdt ci doctor` is registered with --auth, --cert, --no-login and --json', () => {
    const program = new Command();
    registerCiCommand(program);
    const ci = program.commands.find((c) => c.name() === 'ci');
    const doctor = ci.commands.find((c) => c.name() === 'doctor');
    expect(doctor, 'ci doctor').toBeDefined();
    const flags = doctor.options.map((o) => o.long);
    expect(flags).toEqual(expect.arrayContaining(['--auth', '--cert', '--no-login', '--json']));
  });
});

describe('sfdt ci doctor — the stored secret still signs in', () => {
  it('G02: verifies SFDX_AUTH_URL through stdin, in a throwaway home directory that is removed afterwards', async () => {
    const { impl, calls } = stubSf(() => ({ exitCode: 0, stdout: LOGIN_OK }));
    const r = await checkLogin('sfdx-url', { PATH: '/usr/bin', SFDX_AUTH_URL: AUTH_URL }, { execaImpl: impl });
    expect(r.status).toBe('ok');
    const [call] = calls;
    expect(call.file).toBe('sf');
    expect(call.args).toEqual(['org', 'login', 'sfdx-url', '--sfdx-url-stdin', '--json']);
    expect(call.opts.input).toBe(AUTH_URL);
    expect(call.args.join(' ')).not.toContain(AUTH_URL);
    expect(call.opts.env.HOME).not.toBe(os.homedir());
    expect(call.opts.env.HOME.startsWith(os.tmpdir())).toBe(true);
    expect(existsSync(call.opts.env.HOME)).toBe(false);
    expect(call.opts.extendEnv).toBe(false);
  });

  it('G02: a stored SFDX auth URL that no longer signs in fails, with sf\'s reason', async () => {
    const { impl } = stubSf(() => ({ exitCode: 1, stdout: sfFixture('org-login-sfdx-url-rejected.json') }));
    const r = await checkLogin('sfdx-url', { SFDX_AUTH_URL: AUTH_URL }, { execaImpl: impl });
    expect(r.status).toBe('fail');
    expect(r.detail).toContain('RefreshTokenAuthError');
    expect(r.detail).toContain('expired access/refresh token');
    expect(r.detail).toMatch(/rotated/);
    expect(r.detail).toMatch(/show-sfdx-auth-url|--auth jwt/);
  });

  it('G02: a network failure is an error the check could not complete, not a secret that no longer signs in', async () => {
    const { impl } = stubSf(() => ({ exitCode: 10, stdout: sfFixture('org-login-sfdx-url-refresh-token-error.json') }));
    const r = await checkLogin('sfdx-url', { SFDX_AUTH_URL: AUTH_URL }, { execaImpl: impl });
    expect(r.status).toBe('error');
    expect(r.detail).toMatch(/Could not reach Salesforce/);
    expect(r.detail).toContain('fetch failed');
    expect(r.detail).not.toMatch(/does not sign in|no longer valid/);
  });

  it('G02: redacts a secret that sf prints without its trailing newline', async () => {
    const { impl } = stubSf(() => ({ exitCode: 1, stdout: '', stderr: `cannot read ${AUTH_URL} here` }));
    const r = await checkLogin('sfdx-url', { SFDX_AUTH_URL: `${AUTH_URL}\n` }, { execaImpl: impl });
    expect(JSON.stringify(r)).toContain('cannot read');
    expect(JSON.stringify(r)).not.toContain('placeholder-refresh-token');
  });

  it('G02: the sign-in disables sf telemetry, whose detached process would recreate the removed home directory', async () => {
    const { impl, calls } = stubSf(() => ({ exitCode: 0, stdout: LOGIN_OK }));
    await checkLogin('sfdx-url', { SFDX_AUTH_URL: AUTH_URL }, { execaImpl: impl });
    await checkLogin('jwt', { ...JWT_ENV }, { execaImpl: impl });
    expect(calls).toHaveLength(2);
    for (const call of calls) expect(call.opts.env.SF_DISABLE_TELEMETRY).toBe('true');
  });

  it.each([470, 480, 495])(
    'G02: a secret sf echoes across the 500-character cut is redacted, never left as a fragment (offset %i)',
    async (pad) => {
      const stderr = `${'x'.repeat(pad)} ${AUTH_URL} trailing`;
      const { impl } = stubSf(() => ({ exitCode: 1, stdout: '', stderr }));
      const r = await checkLogin('sfdx-url', { SFDX_AUTH_URL: AUTH_URL }, { execaImpl: impl });
      expect(r.status).toBe('fail');
      expect(r.detail).not.toContain('force://');
      expect(r.detail).not.toContain('placeholder-refresh-token');
      expect(r.detail).toContain('<redacted>');
    },
  );

  it('G02: a malformed SFDX_AUTH_URL fails with sf\'s INVALID_SFDX_AUTH_URL', async () => {
    const { impl } = stubSf(() => ({ exitCode: 1, stdout: sfFixture('org-login-sfdx-url-invalid.json') }));
    const r = await checkLogin('sfdx-url', { SFDX_AUTH_URL: 'not-an-auth-url' }, { execaImpl: impl });
    expect(r.status).toBe('fail');
    expect(r.detail).toContain('INVALID_SFDX_AUTH_URL');
  });

  it('G02: verifies the JWT secret with a 0600 key file that is deleted afterwards', async () => {
    const { impl, calls } = stubSf(() => ({ exitCode: 0, stdout: LOGIN_OK }));
    const r = await checkLogin('jwt', { ...JWT_ENV }, { execaImpl: impl });
    expect(r.status).toBe('ok');
    const [call] = calls;
    expect(call.args.slice(0, 3)).toEqual(['org', 'login', 'jwt']);
    expect(call.args).toEqual(
      expect.arrayContaining([
        '--client-id',
        JWT_ENV.SFDX_CONSUMER_KEY,
        '--username',
        JWT_ENV.SFDX_USERNAME,
        '--instance-url',
        'https://login.salesforce.com',
        '--json',
      ]),
    );
    expect(call.keyFile.content.trim()).toBe(JWT_ENV.SFDX_JWT_SECRET_KEY);
    if (process.platform !== 'win32') expect(call.keyFile.mode).toBe(0o600);
    expect(existsSync(call.keyFile.path)).toBe(false);
    expect(call.args.join(' ')).not.toContain('PRIVATE KEY');
  });

  it('G02: honours SFDX_INSTANCE_URL for the JWT sign-in', async () => {
    const { impl, calls } = stubSf(() => ({ exitCode: 0, stdout: LOGIN_OK }));
    await checkLogin('jwt', { ...JWT_ENV, SFDX_INSTANCE_URL: 'https://test.salesforce.com' }, { execaImpl: impl });
    const args = calls[0].args;
    expect(args[args.indexOf('--instance-url') + 1]).toBe('https://test.salesforce.com');
  });

  it('G02: a JWT secret that no longer signs in fails, with sf\'s JwtGrantError', async () => {
    const { impl } = stubSf(() => ({ exitCode: 1, stdout: sfFixture('org-login-jwt-grant-error.json') }));
    const r = await checkLogin('jwt', { ...JWT_ENV }, { execaImpl: impl });
    expect(r.status).toBe('fail');
    expect(r.detail).toContain('JwtGrantError');
  });

  it('G02: secret values never appear in the result, even when sf echoes them', async () => {
    const echoed = JSON.stringify({ status: 1, name: 'Weird', message: `bad url ${AUTH_URL}`, exitCode: 1 });
    const { impl } = stubSf(() => ({ exitCode: 1, stdout: echoed, stderr: AUTH_URL }));
    const r = await checkLogin('sfdx-url', { SFDX_AUTH_URL: AUTH_URL }, { execaImpl: impl });
    expect(JSON.stringify(r)).not.toContain(AUTH_URL);
    expect(r.detail).toContain('<redacted>');
  });

  it('G02: when sf cannot be run the check reports an error, not a pass', async () => {
    const { impl } = stubSf(() => ({ failed: true, exitCode: undefined, code: 'ENOENT', stdout: '', stderr: '', message: 'spawn sf ENOENT' }));
    const r = await checkLogin('sfdx-url', { SFDX_AUTH_URL: AUTH_URL }, { execaImpl: impl });
    expect(r.status).toBe('error');
    expect(r.detail).toMatch(/sf/);
  });

  it('G02: when sf cannot be run the detail names the error, not the command line with the username', async () => {
    const r = await checkLogin('jwt', { PATH: '/nonexistent-dir', ...JWT_ENV }, { execaImpl: execa });
    expect(r.status).toBe('error');
    expect(r.detail).toContain('ENOENT');
    expect(r.detail).not.toContain(JWT_ENV.SFDX_USERNAME);
    expect(r.detail).not.toContain(JWT_ENV.SFDX_CONSUMER_KEY);
    expect(r.detail).not.toContain('--jwt-key-file');
  });

  it('G02: SFDX_USERNAME is redacted like the other sign-in secrets when sf echoes it', async () => {
    const echoed = JSON.stringify({ status: 1, name: 'JwtGrantError', message: `user ${JWT_ENV.SFDX_USERNAME} has not approved this consumer`, exitCode: 1 });
    const { impl } = stubSf(() => ({ exitCode: 1, stdout: echoed }));
    const r = await checkLogin('jwt', { ...JWT_ENV }, { execaImpl: impl });
    expect(r.status).toBe('fail');
    expect(r.detail).not.toContain(JWT_ENV.SFDX_USERNAME);
    expect(r.detail).toContain('<redacted>');
  });
});

describe('sfdt ci doctor — which secret is stored', () => {
  it('G02: flags an SFDX auth URL secret with a Refresh Token Rotation warning, never a failure', () => {
    const r = checkAuthUrlSecret({ SFDX_AUTH_URL: AUTH_URL });
    expect(r.status).toBe('warn');
    expect(r.detail).toMatch(/Refresh Token Rotation/);
    expect(r.detail).toMatch(/30 days without use/);
    expect(r.detail).toMatch(/works only once/);
    expect(r.detail).toMatch(/--auth jwt/);
    expect(r.detail).not.toContain(AUTH_URL);
    expect(checkAuthUrlSecret({ ...JWT_ENV }).status).toBe('ok');
  });

  it('G02: no secret in the environment warns and names what it looked for', () => {
    const r = checkSecrets({}, undefined);
    expect(r.status).toBe('warn');
    expect(r.detail).toMatch(/SFDX_AUTH_URL/);
    expect(r.detail).toMatch(/SFDX_JWT_SECRET_KEY/);
  });

  it('G02: an incomplete JWT secret warns and names the missing variable', () => {
    const { SFDX_USERNAME, ...partial } = JWT_ENV;
    const r = checkSecrets(partial, undefined);
    expect(r.status).toBe('warn');
    expect(r.detail).toContain('SFDX_USERNAME');
    expect(SFDX_USERNAME).toBeTruthy();
  });

  it('G02: the whole run warns on an auth URL secret but stays ok when it signs in', async () => {
    const { impl } = stubSf((file, args) => (args[0] === '--version' ? sfVersion() : { exitCode: 0, stdout: LOGIN_OK }));
    const out = await runCiDoctor({ env: { SFDX_AUTH_URL: AUTH_URL }, execaImpl: impl, cwd: os.tmpdir(), sfConfigDir: '/nonexistent' });
    expect(byId(out.results, 'auth-url').status).toBe('warn');
    expect(byId(out.results, 'login-sfdx-url').status).toBe('ok');
    expect(out.ok).toBe(true);
  });

  it('G02: the whole run is not ok when the stored secret no longer signs in', async () => {
    const { impl } = stubSf((file, args) =>
      args[0] === '--version' ? sfVersion() : { exitCode: 1, stdout: sfFixture('org-login-sfdx-url-rejected.json') },
    );
    const out = await runCiDoctor({ env: { SFDX_AUTH_URL: AUTH_URL }, execaImpl: impl, cwd: os.tmpdir(), sfConfigDir: '/nonexistent' });
    expect(byId(out.results, 'login-sfdx-url').status).toBe('fail');
    expect(out.ok).toBe(false);
  });

  it('G02: a network failure during the sign-in does not mark the run as failed', async () => {
    const { impl } = stubSf((file, args) =>
      args[0] === '--version' ? sfVersion() : { exitCode: 10, stdout: sfFixture('org-login-sfdx-url-refresh-token-error.json') },
    );
    const out = await runCiDoctor({ env: { SFDX_AUTH_URL: AUTH_URL }, execaImpl: impl, cwd: os.tmpdir(), sfConfigDir: '/nonexistent' });
    expect(byId(out.results, 'login-sfdx-url').status).toBe('error');
    expect(out.ok).toBe(true);
  });

  it('G02: --no-login skips the sign-in and never runs sf org login', async () => {
    const { impl, calls } = stubSf(() => sfVersion());
    const out = await runCiDoctor({ env: { SFDX_AUTH_URL: AUTH_URL }, login: false, execaImpl: impl, cwd: os.tmpdir(), sfConfigDir: '/nonexistent' });
    expect(byId(out.results, 'login-sfdx-url').status).toBe('skip');
    expect(calls.some((c) => c.args[0] === 'org')).toBe(false);
  });
});

describe('sfdt ci doctor — JWT certificate', () => {
  const cert = new X509Certificate(readFileSync(CERT));
  const validTo = new Date(cert.validTo);
  const day = 24 * 60 * 60 * 1000;

  it('G02: a certificate valid for more than 30 days passes', () => {
    const r = checkJwtCertificate({ certPath: CERT, env: {}, now: new Date(validTo.getTime() - 365 * day) });
    expect(r.status).toBe('ok');
  });

  it('G02: flags a certificate that expires within 30 days', () => {
    const r = checkJwtCertificate({ certPath: CERT, env: {}, now: new Date(validTo.getTime() - 10 * day) });
    expect(r.status).toBe('warn');
    expect(r.detail).toMatch(/expires in 10 days|expires in 9 days/);
  });

  it('G02: an expired certificate fails', () => {
    const r = checkJwtCertificate({ certPath: CERT, env: {}, now: new Date(validTo.getTime() + day) });
    expect(r.status).toBe('fail');
    expect(r.detail).toMatch(/expired/);
  });

  it('G02: a certificate that does not match SFDX_JWT_SECRET_KEY fails', () => {
    const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const key = privateKey.export({ type: 'pkcs8', format: 'pem' });
    const r = checkJwtCertificate({ certPath: CERT, env: { SFDX_JWT_SECRET_KEY: key }, now: new Date(validTo.getTime() - 365 * day) });
    expect(r.status).toBe('fail');
    expect(r.detail).toMatch(/does not match/);
  });

  let openssl = true;
  try {
    execFileSync('openssl', ['version'], { stdio: 'ignore' });
  } catch {
    openssl = false;
  }
  it.skipIf(!openssl)('G02: a certificate that matches SFDX_JWT_SECRET_KEY passes', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'sfdt-ci-doctor-test-'));
    try {
      const keyPath = path.join(dir, 'k.pem');
      const certPath = path.join(dir, 'c.pem');
      execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', keyPath, '-out', certPath, '-days', '400', '-subj', '/CN=placeholder.example.invalid'], { stdio: 'ignore' });
      const r = checkJwtCertificate({ certPath, env: { SFDX_JWT_SECRET_KEY: readFileSync(keyPath, 'utf-8') }, now: new Date() });
      expect(r.status).toBe('ok');
      expect(r.detail).toMatch(/matches SFDX_JWT_SECRET_KEY/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('G02: without --cert the expiry check is skipped with a hint, not passed', () => {
    const r = checkJwtCertificate({ certPath: undefined, env: { ...JWT_ENV }, now: new Date() });
    expect(r.status).toBe('skip');
    expect(r.detail).toMatch(/--cert/);
  });
});

describe('sfdt ci doctor — External Client App Dev Hub variables', () => {
  it('G02: both workaround variables set is ok', () => {
    const r = checkScratchSignupVars({
      SF_SCRATCH_SIGNUP_CONNECTED_APP: 'PlatformCLI',
      SF_SCRATCH_SIGNUP_CALLBACK_URL: 'http://localhost:1717/OauthRedirect',
    });
    expect(r.status).toBe('ok');
  });

  it('G02: only one of the two variables set warns', () => {
    const r = checkScratchSignupVars({ SF_SCRATCH_SIGNUP_CONNECTED_APP: 'PlatformCLI' });
    expect(r.status).toBe('warn');
    expect(r.detail).toContain('SF_SCRATCH_SIGNUP_CALLBACK_URL');
  });

  it('G02: a variable set to an empty string warns (sf sends an empty callback URL as-is)', () => {
    const r = checkScratchSignupVars({ SF_SCRATCH_SIGNUP_CONNECTED_APP: 'PlatformCLI', SF_SCRATCH_SIGNUP_CALLBACK_URL: '' });
    expect(r.status).toBe('warn');
    expect(r.detail).toMatch(/empty/);
  });

  it('G02: neither set is ok and says when they are needed', () => {
    const r = checkScratchSignupVars({});
    expect(r.status).toBe('ok');
    expect(r.detail).toMatch(/External Client App/);
    expect(r.detail).toMatch(/C-1016/);
  });
});

describe('sfdt ci doctor — the Salesforce CLI Node floor', () => {
  it('G02: Node below ^22.20.0 || >=24.5.0 warns that the next CLI will not support it', async () => {
    const { impl } = stubSf(() => sfVersion('22.15.0'));
    const r = await checkCliNodeFloor({ nodeVersion: '22.15.0', execaImpl: impl });
    expect(r.status).toBe('warn');
    expect(r.detail).toContain('2.162.7');
    expect(r.detail).toContain('^22.20.0 || >=24.5.0');
  });

  it.each(['22.20.0', '22.23.5', '24.5.0'])('G02: Node %s satisfies the floor', async (node) => {
    const { impl } = stubSf(() => sfVersion(node));
    const r = await checkCliNodeFloor({ nodeVersion: node, execaImpl: impl });
    expect(r.status).toBe('ok');
  });

  it('G02: without sf on PATH it checks the Node of the job', async () => {
    const impl = vi.fn(async () => { throw Object.assign(new Error('spawn sf ENOENT'), { code: 'ENOENT' }); });
    const r = await checkCliNodeFloor({ nodeVersion: '22.15.0', execaImpl: impl });
    expect(r.status).toBe('warn');
    expect(r.detail).toContain('22.15.0');
  });

  it('G02: Node 24.4 is between the two ranges and warns', async () => {
    const { impl } = stubSf(() => sfVersion('24.4.0'));
    const r = await checkCliNodeFloor({ nodeVersion: '24.4.0', execaImpl: impl });
    expect(r.status).toBe('warn');
  });

  it('G02: checks the Node the installed sf reports when it differs from this process', async () => {
    const { impl } = stubSf(() => sfVersion('20.11.0'));
    const r = await checkCliNodeFloor({ nodeVersion: '22.23.5', execaImpl: impl });
    expect(r.status).toBe('warn');
    expect(r.detail).toContain('20.11.0');
  });
});

describe('sfdt ci doctor — unsigned-plugin trust prompts', () => {
  function project(files) {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'sfdt-ci-doctor-proj-'));
    for (const [rel, text] of Object.entries(files)) {
      const p = path.join(dir, rel);
      mkdirSync(path.dirname(p), { recursive: true });
      writeFileSync(p, text);
    }
    return dir;
  }

  it('G02: flags a pipeline that installs a non-Salesforce plugin without allow-listing it', async () => {
    const dir = project({ '.github/workflows/ci.yml': 'steps:\n  - run: sf plugins install sfdx-git-delta\n' });
    try {
      const r = await checkPluginTrust({ cwd: dir, sfConfigDir: '/nonexistent' });
      expect(r.status).toBe('warn');
      expect(r.detail).toContain('sfdx-git-delta');
      expect(r.detail).toContain('sf plugins trust allowlist add --name sfdx-git-delta');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it.each(['echo y |', 'yes |'])('G02: an install whose prompt is answered by "%s" is not flagged', async (answer) => {
    const dir = project({ '.github/workflows/ci.yml': `steps:\n  - run: ${answer} sf plugins install sfdx-git-delta\n` });
    try {
      expect((await checkPluginTrust({ cwd: dir, sfConfigDir: '/nonexistent' })).status).toBe('ok');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('G02: Salesforce plugins and allow-listed plugins are not flagged', async () => {
    const dir = project({
      '.gitlab-ci.yml':
        'script:\n  - sf plugins install @salesforce/plugin-code-analyzer\n  - sf plugins install code-analyzer\n' +
        '  - sf plugins trust allowlist add --name @sfdt/plugin\n  - sf plugins install @sfdt/plugin\n',
    });
    try {
      const r = await checkPluginTrust({ cwd: dir, sfConfigDir: '/nonexistent' });
      expect(r.status).toBe('ok');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('G02: a plugin in the local unsignedPluginAllowList.json is not flagged', async () => {
    const dir = project({ 'bitbucket-pipelines.yml': '- sf plugins install @sfdt/plugin\n' });
    const cfg = mkdtempSync(path.join(os.tmpdir(), 'sfdt-ci-doctor-cfg-'));
    writeFileSync(path.join(cfg, 'unsignedPluginAllowList.json'), JSON.stringify(['@sfdt/plugin']));
    try {
      const r = await checkPluginTrust({ cwd: dir, sfConfigDir: cfg });
      expect(r.status).toBe('ok');
    } finally {
      rmSync(dir, { recursive: true, force: true });
      rmSync(cfg, { recursive: true, force: true });
    }
  });

  it('G02: no pipeline files is a skip, not a pass', async () => {
    const dir = project({});
    try {
      const r = await checkPluginTrust({ cwd: dir, sfConfigDir: '/nonexistent' });
      expect(r.status).toBe('skip');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
