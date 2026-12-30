/**
 * `sfdt ci doctor` — checks the sign-in a CI pipeline depends on, which breaks
 * silently: the stored secret stops working, an auth URL's refresh token is
 * rotated, a JWT certificate expires, an External Client App Dev Hub needs two
 * signup variables, the next Salesforce CLI raises its Node floor, or a plugin
 * install stops at a trust prompt. `sf doctor` checks the CLI install, not any
 * of this.
 *
 * Meant to run as a pipeline step with the same secrets mapped in as the
 * sign-in step. Secrets are read from the environment by NAME and never
 * printed: anything sf echoes back is redacted before it reaches a result.
 *
 * The sign-in check runs `sf org login` exactly as the generated pipelines do,
 * but in a throwaway home directory, so it never touches the user's own sf
 * state and leaves nothing behind. sf telemetry is disabled for that run: its
 * detached process inherits HOME and would recreate the directory after it is
 * removed. It does not log out: a logout could revoke the very token the
 * pipeline stores. A sign-in that cannot reach Salesforce is an `error` (the
 * secret was not tested), not a `fail`.
 *
 * Result shape: { id, name, status: 'ok'|'warn'|'fail'|'error'|'skip', detail }.
 * `skip` ranks as ok (check-status.js ignores it): a check that could not apply.
 */

import os from 'os';
import path from 'path';
import { X509Certificate, createPrivateKey } from 'crypto';
import chalk from 'chalk';
import fs from 'fs-extra';
import { execa } from './exec.js';
import { glob } from 'glob';
import semver from 'semver';
import { safeParse } from './org-query.js';
import { maxStatus } from './check-status.js';
import { ECA_SIGNUP_WORKAROUND } from './scratch-pool.js';

/**
 * Node range @salesforce/cli declares from 2.162.7 on (its package.json
 * `engines.node`, read from the npm registry on 2026-12-18; 2.161.16 declared
 * `>=22.0.0`). A pipeline that runs `npm install --global @salesforce/cli`
 * gets the newest release, so this is the floor that matters in CI.
 */
export const CLI_NODE_FLOOR = '^22.20.0 || >=24.5.0';
export const CLI_NODE_FLOOR_SINCE = '2.162.7';

/** Warn when the JWT certificate expires within this many days. */
export const CERT_WARN_DAYS = 30;

const JWT_VARS = ['SFDX_CONSUMER_KEY', 'SFDX_JWT_SECRET_KEY', 'SFDX_USERNAME'];
const SECRET_VARS = ['SFDX_AUTH_URL', 'SFDX_JWT_SECRET_KEY', 'SFDX_CONSUMER_KEY', 'SFDX_USERNAME'];
const DEFAULT_LOGIN_URL = 'https://login.salesforce.com';
const LOGIN_TIMEOUT_MS = 120_000;
/** Longest stretch of raw sf output kept in a result when sf prints no JSON envelope. */
const RAW_OUTPUT_MAX = 500;

/**
 * Network errors as sf reports them (Node's fetch says `fetch failed`; the
 * socket codes come from DNS and TCP). sf wraps them in the same error names as
 * a rejected secret (RefreshTokenAuthError, JwtGrantError), so the reasons are
 * read from the message.
 */
const NETWORK_FAILURE = /fetch failed|socket hang up|\b(?:ENOTFOUND|ECONNREFUSED|ECONNRESET|ETIMEDOUT|EAI_AGAIN|EHOSTUNREACH|ENETUNREACH)\b/i;

/**
 * Salesforce plugins that sf installs just in time (the `oclif.jitPlugins` of
 * CLI 2.161.16). A bare `sf plugins install <name>` resolves to
 * `@salesforce/plugin-<name>` when that package exists, so these short names
 * are Salesforce-signed too.
 */
const SALESFORCE_SHORT_NAMES = new Set([
  'code-analyzer',
  'community',
  'custom-metadata',
  'dev',
  'devops-center',
  'flow',
  'lightning-dev',
  'signups',
  'ui-bundle-dev',
]);

/** Pipeline files the plugin-trust check reads, relative to the project root. */
const CI_FILE_PATTERNS = [
  '.github/workflows/*.{yml,yaml}',
  '.gitlab-ci.yml',
  'azure-pipelines.yml',
  'bitbucket-pipelines.yml',
  '.circleci/config.yml',
  'Jenkinsfile',
  '.sfdt/ci/*.{yml,yaml}',
];

const result = (id, name, status, detail) => ({ id, name, status, detail });

const REDACTED = '<redacted>';

/** Replace every secret value present in `env` with a placeholder. */
function redact(text, env) {
  let out = String(text ?? '');
  for (const name of SECRET_VARS) {
    const value = env[name];
    if (typeof value === 'string' && value.trim().length >= 8) {
      out = out.split(value).join(REDACTED);
      // GUARD(test: test/lib/ci-doctor.test.js::G02: redacts a secret that sf prints without its trailing newline): sf may print the secret without its trailing newline, unredacted
      const trimmed = value.trim();
      if (trimmed !== value) out = out.split(trimmed).join(REDACTED);
    }
  }
  return out;
}

/** Cut already-redacted text to `max` characters, keeping a placeholder whole. */
function truncate(text, max) {
  const start = text.lastIndexOf(REDACTED, max - 1);
  if (start >= 0 && start < max && start + REDACTED.length > max) return text.slice(0, start + REDACTED.length);
  return text.slice(0, max);
}

/**
 * The underlying reasons in an sf login error message: the list after
 * `Errors encountered:` (a JWT sign-in tries several login URLs), else the text
 * after `due to:` (refresh token), else the whole message.
 */
function loginFailureReasons(message) {
  const text = String(message ?? '');
  const list = text.split(/Errors encountered:\s*\n/)[1];
  if (list !== undefined) return list.split('\n').map((l) => l.trim()).filter(Boolean);
  const due = text.match(/due to:\s*([\s\S]*)$/);
  return [(due ? due[1] : text).trim()].filter(Boolean);
}

/** True when every reason sf gives is a network failure: Salesforce never answered. */
function isNetworkFailure(envelope) {
  const reasons = loginFailureReasons(envelope?.message);
  return reasons.length > 0 && reasons.every((r) => NETWORK_FAILURE.test(r));
}

/** Which sign-in secrets are present: `sfdxUrl`, and the JWT variables found and missing. */
export function detectSecrets(env) {
  const present = JWT_VARS.filter((n) => env[n]);
  return {
    sfdxUrl: Boolean(env.SFDX_AUTH_URL),
    jwtPresent: present,
    jwtMissing: JWT_VARS.filter((n) => !env[n]),
  };
}

/** Auth methods whose secret is complete, narrowed to `auth` when given. */
export function methodsToCheck(env, auth) {
  const s = detectSecrets(env);
  const complete = [];
  if (s.sfdxUrl) complete.push('sfdx-url');
  if (s.jwtMissing.length === 0) complete.push('jwt');
  return auth ? complete.filter((m) => m === auth) : complete;
}

export function checkSecrets(env, auth) {
  const name = 'CI secret';
  const s = detectSecrets(env);
  const wantJwt = !auth || auth === 'jwt';
  const wantUrl = !auth || auth === 'sfdx-url';
  if (wantJwt && s.jwtPresent.length > 0 && s.jwtMissing.length > 0) {
    return result('ci-secret', name, 'warn', `The JWT secret is incomplete: ${s.jwtMissing.join(', ')} not set (found ${s.jwtPresent.join(', ')}).`);
  }
  const found = methodsToCheck(env, auth);
  if (found.length === 0) {
    const expected = [
      wantJwt ? `${JWT_VARS.join(' + ')} (JWT)` : null,
      wantUrl ? 'SFDX_AUTH_URL (auth URL)' : null,
    ].filter(Boolean);
    return result(
      'ci-secret',
      name,
      'warn',
      `No CI sign-in secret in this environment. Looked for ${expected.join(', or ')}. ` +
        'Run `sfdt ci doctor` as a pipeline step, with the same secrets mapped in as the sign-in step.',
    );
  }
  const labels = found.map((m) => (m === 'jwt' ? `JWT (${JWT_VARS.join(', ')})` : 'SFDX_AUTH_URL'));
  return result('ci-secret', name, 'ok', `Found: ${labels.join('; ')}.`);
}

/**
 * Flags an SFDX auth URL secret. It warns and never fails: the Salesforce CLI's
 * default app keeps a stored auth URL working as long as it is used.
 */
export function checkAuthUrlSecret(env) {
  const name = 'SFDX auth URL secret';
  if (!env.SFDX_AUTH_URL) return result('auth-url', name, 'ok', 'No SFDX_AUTH_URL secret in this environment.');
  return result(
    'auth-url',
    name,
    'warn',
    'SFDX_AUTH_URL stores a refresh token. If it came from the Salesforce CLI default app, Salesforce ends it after ' +
      '30 days without use. If it came from an app with Refresh Token Rotation (enforced for new apps that use ' +
      'refresh tokens), it works only once, so it cannot be used for a pipeline. JWT stores no refresh token: `sfdt ci init --auth jwt` generates that pipeline.',
  );
}

/**
 * Sign in with the stored secret, exactly as the generated pipeline does, in a
 * throwaway home directory that is removed afterwards.
 *
 * @param {'sfdx-url'|'jwt'} method
 * @param {Record<string, string|undefined>} env  Where the secrets are read from.
 */
export async function checkLogin(method, env, { execaImpl = execa, timeoutMs = LOGIN_TIMEOUT_MS, tmpRoot = os.tmpdir() } = {}) {
  const id = `login-${method}`;
  const name = method === 'jwt' ? 'Sign-in with the JWT secret' : 'Sign-in with SFDX_AUTH_URL';
  const dir = await fs.mkdtemp(path.join(tmpRoot, 'sfdt-ci-doctor-'));
  try {
    const childEnv = {
      ...env,
      HOME: dir,
      USERPROFILE: dir,
      XDG_CONFIG_HOME: path.join(dir, '.config'),
      XDG_DATA_HOME: path.join(dir, '.local', 'share'),
      XDG_CACHE_HOME: path.join(dir, '.cache'),
      SF_AUTOUPDATE_DISABLE: 'true',
      SF_SKIP_NEW_VERSION_CHECK: 'true',
      // GUARD(test: test/lib/ci-doctor.test.js::G02: the sign-in disables sf telemetry, whose detached process would recreate): a detached telemetry process would recreate the removed home directory
      SF_DISABLE_TELEMETRY: 'true',
    };
    let args;
    let input;
    if (method === 'jwt') {
      const keyFile = path.join(dir, 'server.key');
      const key = String(env.SFDX_JWT_SECRET_KEY);
      await fs.writeFile(keyFile, key.endsWith('\n') ? key : `${key}\n`, { mode: 0o600 });
      args = [
        'org', 'login', 'jwt',
        '--client-id', String(env.SFDX_CONSUMER_KEY),
        '--jwt-key-file', keyFile,
        '--username', String(env.SFDX_USERNAME),
        '--instance-url', env.SFDX_INSTANCE_URL || DEFAULT_LOGIN_URL,
        '--json',
      ];
    } else {
      // GUARD(test: test/lib/ci-doctor.test.js::G02: verifies SFDX_AUTH_URL through stdin, in a throwaway home directory that): argv is visible to every process on the runner
      args = ['org', 'login', 'sfdx-url', '--sfdx-url-stdin', '--json'];
      input = String(env.SFDX_AUTH_URL);
    }

    const r = await execaImpl('sf', args, { env: childEnv, extendEnv: false, reject: false, timeout: timeoutMs, input });
    const envelope = safeParse(r.stdout);

    if (r.exitCode === 0 && envelope?.status === 0) {
      return result(id, name, 'ok', `The stored ${method === 'jwt' ? 'JWT secret' : 'SFDX auth URL'} still signs in.`);
    }
    if (r.timedOut) return result(id, name, 'error', `sf org login ${method} did not finish within ${Math.round(timeoutMs / 1000)}s.`);
    if (!envelope && (r.exitCode === undefined || r.exitCode === null)) {
      // GUARD(test: test/lib/ci-doctor.test.js::G02: when sf cannot be run the detail names the error, not the command line): shortMessage and message hold the command line with username and consumer key
      const cause = r.code ?? r.originalMessage ?? 'unknown error';
      return result(id, name, 'error', redact(`Could not run sf (${cause}). Is the Salesforce CLI installed and on the PATH?`, env));
    }

    if (envelope && isNetworkFailure(envelope)) {
      return result(
        id,
        name,
        'error',
        redact(
          `Could not reach Salesforce, so the stored secret was not tested. ${envelope.name ?? 'Error'}: ${envelope.message ?? ''} ` +
            'Check that the runner can reach the login URL (proxy, firewall, DNS) and run the check again.',
          env,
        ),
      );
    }

    // GUARD(test: test/lib/ci-doctor.test.js::G02: a secret sf echoes across the 500-character cut is redacted, never left as): a cut through a secret leaves a fragment that redaction misses
    const reason = envelope
      ? [`${envelope.name ?? 'Error'}: ${envelope.message ?? ''}`.trim(), ...(Array.isArray(envelope.actions) ? envelope.actions : [])].join(' ')
      : truncate(redact(String(r.stderr || r.stdout || `exit code ${r.exitCode}`), env), RAW_OUTPUT_MAX);
    const fix =
      method === 'jwt'
        ? 'Check the consumer key, that the user is pre-authorised on the app, and that the certificate on the app matches SFDX_JWT_SECRET_KEY.'
        : 'Create a fresh secret with `sf org auth show-sfdx-auth-url`, or move the pipeline to JWT with `sfdt ci init --auth jwt`.';
    return result(id, name, 'fail', redact(`The stored secret does not sign in. ${reason} ${fix}`, env));
  } finally {
    await fs.remove(dir);
  }
}

/** Expiry of the JWT certificate, and whether it matches SFDX_JWT_SECRET_KEY. */
export function checkJwtCertificate({ certPath, env, now = new Date() }) {
  const id = 'jwt-certificate';
  const name = 'JWT certificate';
  if (!certPath) {
    const usesJwt = JWT_VARS.some((n) => env[n]);
    return result(
      id,
      name,
      'skip',
      usesJwt
        ? 'Not checked: pass --cert <file> (the certificate uploaded to the connected app or external client app) to check its expiry.'
        : 'Not checked: no JWT secret in this environment.',
    );
  }
  let cert;
  try {
    cert = new X509Certificate(fs.readFileSync(certPath));
  } catch (err) {
    return result(id, name, 'fail', `Could not read ${certPath} as a certificate: ${err.message}`);
  }

  if (env.SFDX_JWT_SECRET_KEY) {
    let matches;
    try {
      matches = cert.checkPrivateKey(createPrivateKey(String(env.SFDX_JWT_SECRET_KEY)));
    } catch {
      return result(id, name, 'fail', 'SFDX_JWT_SECRET_KEY is not a readable private key (PEM contents, not a file path).');
    }
    if (!matches) {
      return result(id, name, 'fail', `${certPath} does not match SFDX_JWT_SECRET_KEY: Salesforce rejects every JWT sign-in until they match.`);
    }
  }

  const validTo = new Date(cert.validTo);
  const days = Math.floor((validTo.getTime() - now.getTime()) / 86_400_000);
  const when = validTo.toISOString().slice(0, 10);
  const keyNote = env.SFDX_JWT_SECRET_KEY ? ' It matches SFDX_JWT_SECRET_KEY.' : '';
  if (validTo <= now) {
    return result(id, name, 'fail', `The certificate expired on ${when}: JWT sign-in fails until a new one is uploaded to the app.${keyNote}`);
  }
  if (days < CERT_WARN_DAYS) {
    return result(id, name, 'warn', `The certificate expires in ${days} days (${when}). Upload a new one to the app and update SFDX_JWT_SECRET_KEY.${keyNote}`);
  }
  return result(id, name, 'ok', `Valid until ${when} (${days} days).${keyNote}`);
}

/** SF_SCRATCH_SIGNUP_CONNECTED_APP / SF_SCRATCH_SIGNUP_CALLBACK_URL, for an External Client App Dev Hub. */
export function checkScratchSignupVars(env) {
  const id = 'scratch-signup';
  const name = 'External Client App Dev Hub variables';
  const names = Object.keys(ECA_SIGNUP_WORKAROUND);
  const setting = names.map((n) => `${n}=${ECA_SIGNUP_WORKAROUND[n]}`).join(' and ');
  const empty = names.filter((n) => env[n] === '');
  if (empty.length) {
    return result(id, name, 'warn', `${empty.join(' and ')} ${empty.length > 1 ? 'are' : 'is'} set but empty: sf passes an empty value to scratch org signup as-is. Unset it, or set ${setting}.`);
  }
  const set = names.filter((n) => env[n]);
  if (set.length === names.length) {
    return result(id, name, 'ok', `Set (${names.map((n) => `${n}=${env[n]}`).join(', ')}): scratch org signup uses that app.`);
  }
  if (set.length > 0) {
    const missing = names.filter((n) => !env[n]);
    return result(id, name, 'warn', `${set.join(', ')} is set but ${missing.join(', ')} is not. Salesforce's workaround needs both: ${setting}.`);
  }
  return result(
    id,
    name,
    'ok',
    'Not set. Needed only when the Dev Hub is authorised through an External Client App, where scratch org signup ' +
      `fails with error C-1016: then set ${setting}.`,
  );
}

/** The Node this pipeline runs against the Node range the next Salesforce CLI declares. */
export async function checkCliNodeFloor({ nodeVersion = process.versions.node, execaImpl = execa } = {}) {
  const id = 'cli-node';
  const name = 'Salesforce CLI Node floor';
  let sfLine = null;
  try {
    const r = await execaImpl('sf', ['--version'], { reject: false, timeout: 30_000 });
    if (r.exitCode === 0) sfLine = String(r.stdout ?? '').split('\n').find((l) => l.includes('@salesforce/cli/')) ?? null;
  } catch {
    // GUARD(test: test/lib/ci-doctor.test.js::G02: without sf on PATH it checks the Node of the job): without sf the check still applies to the job Node
  }
  const sfNode = sfLine?.match(/node-v(\d+\.\d+\.\d+)/)?.[1] ?? null;
  const sfVersion = sfLine?.match(/@salesforce\/cli\/(\d+\.\d+\.\d+)/)?.[1] ?? null;

  // GUARD(test: test/lib/ci-doctor.test.js::G02: checks the Node the installed sf reports when it differs from this process): an installer-bundled sf runs on its own Node
  const node = sfNode ?? nodeVersion;
  const source = sfNode ? `the Node the installed sf ${sfVersion} runs on` : 'this job\'s Node';
  if (!semver.valid(node)) return result(id, name, 'skip', `Not checked: could not read a Node version (${node}).`);
  if (!semver.satisfies(node, CLI_NODE_FLOOR)) {
    return result(
      id,
      name,
      'warn',
      `Node ${node} (${source}) is outside ${CLI_NODE_FLOOR}, the range Salesforce CLI ${CLI_NODE_FLOOR_SINCE} and later ` +
        'declare. A pipeline that installs the latest CLI gets a release that does not support it: use Node 22.20 or later, or 24.5 or later ' +
        "(a plain '22' in setup-node resolves to the newest 22).",
    );
  }
  return result(id, name, 'ok', `Node ${node} (${source}) satisfies ${CLI_NODE_FLOOR}.${sfVersion ? ` sf ${sfVersion} found.` : ''}`);
}

/** Where sf keeps unsignedPluginAllowList.json (oclif's configDir). */
export function defaultSfConfigDir(env = process.env) {
  if (env.XDG_CONFIG_HOME) return path.join(env.XDG_CONFIG_HOME, 'sf');
  if (process.platform === 'win32' && env.LOCALAPPDATA) return path.join(env.LOCALAPPDATA, 'sf');
  return path.join(os.homedir(), '.config', 'sf');
}

const isSalesforcePlugin = (pkg) => pkg.startsWith('@salesforce/') || SALESFORCE_SHORT_NAMES.has(pkg);

/** Strip a version or tag (`name@1.2.3`, `@scope/name@latest`) from a plugin spec. */
const pluginName = (spec) => spec.replace(/^(@?[^@]+)@.*$/, '$1');

/**
 * Pipelines that `sf plugins install` a plugin sf may not trust. An unsigned
 * plugin that is not allow-listed makes the install ask for confirmation, and a
 * non-interactive job stops there. Whether a given plugin is signed is not
 * known offline, so this warns.
 */
export async function checkPluginTrust({ cwd = process.cwd(), sfConfigDir = defaultSfConfigDir() } = {}) {
  const id = 'plugin-trust';
  const name = 'Plugin trust prompts';
  const files = (await glob(CI_FILE_PATTERNS, { cwd, dot: true, nodir: true })).sort();
  if (files.length === 0) return result(id, name, 'skip', `Not checked: no pipeline files found under ${cwd}.`);

  let localAllow = [];
  try {
    const list = await fs.readJson(path.join(sfConfigDir, 'unsignedPluginAllowList.json'));
    if (Array.isArray(list)) localAllow = list.map(String);
  } catch {
  }

  const flagged = [];
  for (const rel of files) {
    const text = await fs.readFile(path.join(cwd, rel), 'utf-8');
    const allowed = new Set(localAllow);
    for (const m of text.matchAll(/plugins\s+trust\s+allowlist\s+add\b([^\n]*)/g)) {
      for (const n of m[1].matchAll(/(?:--name|-n)[=\s]+["']?([^\s"']+)/g)) allowed.add(pluginName(n[1]));
    }
    for (const line of text.split('\n')) {
      const m = line.match(/^(.*?)\bsf\s+plugins\s+install\s+(.*)$/);
      if (!m) continue;
      // GUARD(test: test/lib/ci-doctor.test.js::G02: an install whose prompt is answered by): piping yes answers the trust prompt, so nothing is wrong
      if (/\b(?:echo\s+["']?y["']?|yes)\s*\|\s*$/.test(m[1])) continue;
      for (const spec of m[2].split(/\s+/)) {
        if (!spec || spec.startsWith('-')) continue;
        if (/^[|;&#]/.test(spec)) break;
        const pkg = pluginName(spec.replace(/["'`]/g, ''));
        if (!pkg || isSalesforcePlugin(pkg) || allowed.has(pkg)) continue;
        flagged.push({ rel, pkg });
      }
    }
  }

  if (flagged.length === 0) {
    return result(id, name, 'ok', `${files.length} pipeline file(s) read: every plugin install is a Salesforce plugin or allow-listed.`);
  }
  const unique = [...new Map(flagged.map((f) => [`${f.rel}\0${f.pkg}`, f])).values()];
  return result(
    id,
    name,
    'warn',
    unique.map((f) => `${f.rel} installs ${f.pkg} without allow-listing it.`).join(' ') +
      ' If a plugin is not signed by its publisher, `sf plugins install` asks to trust it and a non-interactive job stops there. ' +
      `Add ${[...new Set(unique.map((f) => `\`sf plugins trust allowlist add --name ${f.pkg}\``))].join(', ')} before the install ` +
      '(or list it in unsignedPluginAllowList.json in the sf config directory).',
  );
}

/**
 * Run every CI sign-in check.
 *
 * @param {object} [opts]
 * @param {Record<string, string|undefined>} [opts.env=process.env] Where secrets and variables are read from.
 * @param {'sfdx-url'|'jwt'} [opts.auth]  Check only this method's secret.
 * @param {string} [opts.cert]            JWT certificate file (PEM).
 * @param {boolean} [opts.login=true]     Attempt the sign-in.
 * @returns {Promise<{ ok: boolean, results: Array<{id,name,status,detail}> }>}
 */
export async function runCiDoctor({
  env = process.env,
  auth,
  cert,
  login = true,
  cwd = process.cwd(),
  execaImpl = execa,
  nodeVersion = process.versions.node,
  now = new Date(),
  sfConfigDir = defaultSfConfigDir(env),
} = {}) {
  const results = [checkSecrets(env, auth), checkAuthUrlSecret(env)];

  const methods = methodsToCheck(env, auth);
  if (methods.length === 0) {
    results.push(result('login', 'Sign-in', 'skip', 'Not checked: no complete CI secret in this environment.'));
  }
  for (const method of methods) {
    if (!login) {
      results.push(result(`login-${method}`, method === 'jwt' ? 'Sign-in with the JWT secret' : 'Sign-in with SFDX_AUTH_URL', 'skip', 'Not checked: --no-login.'));
    } else {
      results.push(await checkLogin(method, env, { execaImpl }));
    }
  }

  results.push(checkJwtCertificate({ certPath: cert, env, now }));
  results.push(checkScratchSignupVars(env));
  results.push(await checkCliNodeFloor({ nodeVersion, execaImpl }));
  results.push(await checkPluginTrust({ cwd, sfConfigDir }));

  return { ok: maxStatus(results) !== 'fail', results };
}

const SYMBOLS = { ok: chalk.green('✓'), warn: chalk.yellow('•'), skip: chalk.dim('-') };

/** Human-readable report of a runCiDoctor() result. */
export function formatCiDoctorReport({ ok, results }) {
  const lines = [chalk.bold('\nCI sign-in diagnostic\n')];
  for (const r of results) {
    lines.push(`  ${SYMBOLS[r.status] ?? chalk.red('✗')} ${chalk.bold(r.name)}`);
    lines.push(`    ${chalk.dim(r.detail)}`);
  }
  lines.push('');
  if (!ok) lines.push(chalk.red('Some checks failed: fix the items marked ✗ before the next pipeline run.\n'));
  return lines.join('\n');
}
