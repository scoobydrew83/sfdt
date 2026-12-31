import path from 'path';
import fs from 'fs-extra';
import { execa } from './exec.js';
import { safeParse } from './org-query.js';
import { assertOwnFile } from './safe-path.js';

/**
 * Scratch org and pool management.
 *
 * Clean-room wrapper over `sf org create/delete/list scratch` plus a lightweight
 * pool tracked in `.sfdt/scratch-pool.json`. Arg-building and pool-state helpers
 * are pure for unit testing; the create/delete/list functions shell out to sf.
 */

export function poolFile(config) {
  const root = config._projectRoot ?? process.cwd();
  return path.join(root, '.sfdt', 'scratch-pool.json');
}

const DEFAULT_DEFINITION_FILE = 'config/project-scratch-def.json';

/** What a scratch org is made from besides the definition file. `sf org create scratch` takes at most one. */
const SHAPE_SOURCES = [
  ['edition', '--edition'],
  ['snapshot', '--snapshot'],
  ['sourceOrg', '--source-org'],
];
const SHAPE_FLAGS = '--edition, --snapshot and --source-org';

const isSet = (value) => value !== undefined && value !== null && value !== '';

function flagValue(value, what) {
  const text = String(value);
  if (text.startsWith('-')) throw new Error(`${what} must not start with "-" (got "${text}").`);
  return text;
}

/** Build argv for `sf org create scratch`. */
export function buildCreateArgs({ definitionFile, alias, durationDays, targetDevHub, edition, snapshot, sourceOrg, release }) {
  const args = ['org', 'create', 'scratch'];
  if (isSet(definitionFile)) args.push('--definition-file', flagValue(definitionFile, 'The scratch definition file'));
  args.push('--json');
  if (alias) args.push('--alias', flagValue(alias, 'The alias'));
  if (durationDays) args.push('--duration-days', String(durationDays));
  if (isSet(targetDevHub)) args.push('--target-dev-hub', flagValue(targetDevHub, 'The Dev Hub'));
  for (const [key, flag] of SHAPE_SOURCES) {
    const value = { edition, snapshot, sourceOrg }[key];
    if (isSet(value)) args.push(flag, flagValue(value, `The value of ${flag}`));
  }
  if (isSet(release)) args.push('--release', flagValue(release, 'The release'));
  return args;
}

/**
 * The Dev Hub, release and shape source of a new scratch org: a flag, else the
 * value of `config.scratch`. Edition, snapshot and source org exclude each
 * other in sf, so a flag for one of them leaves the config values of all three
 * out.
 */
export function resolveCreateOptions(config, flags = {}) {
  const fromConfig = config.scratch ?? {};
  const flagged = SHAPE_SOURCES.filter(([key]) => isSet(flags[key]));
  if (flagged.length > 1) {
    throw new Error(`Use only one of ${SHAPE_FLAGS} (got ${flagged.map(([, flag]) => flag).join(' and ')}).`);
  }
  const configured = SHAPE_SOURCES.filter(([key]) => isSet(fromConfig[key]));
  if (flagged.length === 0 && configured.length > 1) {
    throw new Error(
      `.sfdt/config.json sets ${configured.map(([key]) => `scratch.${key}`).join(' and ')}, and a scratch org is made from one of them: ` +
        `keep one, or choose with one of ${SHAPE_FLAGS}.`,
    );
  }
  const [source] = flagged.length > 0 ? flagged : configured;
  const pick = (key) => (isSet(flags[key]) ? flags[key] : isSet(fromConfig[key]) ? fromConfig[key] : undefined);
  return {
    targetDevHub: pick('targetDevHub'),
    release: pick('release'),
    ...(source ? { [source[0]]: flagged.length > 0 ? flags[source[0]] : fromConfig[source[0]] } : {}),
  };
}

/**
 * Salesforce's workaround for scratch org signup error C-1016 on a Dev Hub
 * authorised through an External Client App: signup cannot copy that app into
 * the new org, so sign up through the built-in PlatformCLI app instead. Values
 * as the Salesforce CLI's own C-1016 message gives them (@salesforce/core,
 * scratchOrgErrorCodes `action.C-1016`).
 */
export const ECA_SIGNUP_WORKAROUND = Object.freeze({
  SF_SCRATCH_SIGNUP_CONNECTED_APP: 'PlatformCLI',
  SF_SCRATCH_SIGNUP_CALLBACK_URL: 'http://localhost:1717/OauthRedirect',
});

const ECA_SIGNUP_ERROR = 'C-1016';

/**
 * If `err` is a failed `sf org create scratch --json` whose envelope reports
 * signup error C-1016, return an Error that keeps sf's explanation and adds the
 * External Client App workaround (or, when both variables are already set,
 * says so). Returns null for every other failure, so callers rethrow as-is.
 * The CLI's own hint only exists in newer releases; this covers older ones too.
 */
export function explainCreateFailure(err, env = process.env) {
  const envelope = safeParse(err?.stdout);
  if (!envelope || typeof envelope !== 'object') return null;
  const actions = Array.isArray(envelope.actions) ? envelope.actions.map(String) : [];
  const text = [envelope.message, ...actions].map((t) => String(t ?? '')).join('\n');
  if (!new RegExp(`\\b${ECA_SIGNUP_ERROR}\\b`).test(text)) return null;

  const names = Object.keys(ECA_SIGNUP_WORKAROUND);
  const alreadySet = names.every((name) => env[name]);
  const lines = [`Scratch org signup failed with error ${ECA_SIGNUP_ERROR}: ${envelope.message ?? 'no message from sf'}`];
  if (alreadySet) {
    lines.push(
      `${names.join(' and ')} are already set (${names.map((n) => `${n}=${env[n]}`).join(', ')}), so this is not the ` +
        'External Client App case they work around. Check the Dev Hub\'s connected app configuration with your Salesforce admin.',
    );
  } else {
    lines.push(
      'If your Dev Hub is authorised through an External Client App, scratch org signup cannot copy that app into ' +
        "the new org. Salesforce's workaround is to sign up through its built-in PlatformCLI app: set these " +
        'environment variables and run the command again:',
      '',
      ...names.map((name) => `  ${name}=${ECA_SIGNUP_WORKAROUND[name]}`),
    );
  }
  const explained = new Error(lines.join('\n'), { cause: err });
  explained.signupErrorCode = ECA_SIGNUP_ERROR;
  if (Number.isInteger(err?.exitCode)) explained.exitCode = err.exitCode;
  return explained;
}

/**
 * Create a scratch org from the configured definition file, and from the Dev
 * Hub, edition, snapshot, source org or release of the flags or `config.scratch`.
 */
export async function createScratch(config, { alias, durationDays, ...flags } = {}) {
  const how = resolveCreateOptions(config, flags);
  const configured = config.scratch?.definitionFile ?? DEFAULT_DEFINITION_FILE;
  const hasShapeSource = SHAPE_SOURCES.some(([key]) => isSet(how[key]));
  // GUARD(test: test/lib/scratch-pool.test.js::U128: without one of the three the definition file is sent as before, there or not): only an edition, a snapshot or a source org can make an org without the file
  const definitionFile = hasShapeSource && !(await fs.pathExists(path.resolve(configured))) ? null : configured;
  const duration = durationDays ?? config.scratch?.durationDays ?? 7;
  const args = buildCreateArgs({ definitionFile, alias, durationDays: duration, ...how });
  let result;
  try {
    result = await execa('sf', args);
  } catch (err) {
    throw explainCreateFailure(err) ?? err;
  }
  const parsed = safeParse(result.stdout);
  if (!parsed) {
    // GUARD(test: test/lib/scratch-pool.test.js::says that the org may exist and where to look): the org may exist although the answer could not be read
    throw new Error(`Unparseable output from 'sf org create scratch' (the org may exist — check 'sf org list'): ${String(result.stdout).slice(0, 200)}`);
  }
  const r = parsed.result ?? {};
  return {
    alias: alias ?? null,
    username: r.username ?? null,
    orgId: r.orgId ?? r.id ?? null,
    expirationDate: r.expirationDate ?? null,
  };
}

/** Delete a scratch org by alias or username. */
export async function deleteScratch(target) {
  await execa('sf', ['org', 'delete', 'scratch', '--target-org', target, '--no-prompt', '--json']);
  return { deleted: target };
}

/** List the org's scratch orgs (alias, username, expiration). */
export async function listScratch() {
  const result = await execa('sf', ['org', 'list', '--json']);
  const parsed = safeParse(result.stdout);
  const scratch = parsed?.result?.scratchOrgs ?? [];
  return scratch.map((o) => ({
    alias: o.alias ?? null,
    username: o.username,
    orgId: o.orgId,
    expirationDate: o.expirationDate ?? null,
    status: o.status ?? null,
  }));
}

export async function readPool(config) {
  return fs.readJson(poolFile(config)).catch(() => ({ size: config.scratch?.poolSize ?? 0, members: [] }));
}

export async function writePool(config, pool) {
  const file = poolFile(config);
  assertOwnFile(file);
  await fs.ensureDir(path.dirname(file));
  await fs.writeJson(file, pool, { spaces: 2 });
}

/** How many orgs must be created to reach the desired pool size. */
export function poolDeficit(pool, desiredSize) {
  const have = Array.isArray(pool.members) ? pool.members.length : 0;
  return Math.max(0, desiredSize - have);
}

/**
 * Ensure the pool has `desiredSize` scratch orgs, creating any that are missing.
 * Each is created as `createScratch` creates one, with the same flags.
 * @returns {Promise<{created: number, size: number, members: Array}>}
 */
export async function ensurePool(config, { desiredSize, ...flags } = {}) {
  resolveCreateOptions(config, flags);
  const size = desiredSize ?? config.scratch?.poolSize ?? 0;
  const pool = await readPool(config);
  pool.size = size;
  pool.members = Array.isArray(pool.members) ? pool.members : [];
  const deficit = poolDeficit(pool, size);
  let created = 0;
  for (let i = 0; i < deficit; i++) {
    const alias = `sfdt-pool-${Date.now()}-${i}`;
    const org = await createScratch(config, { ...flags, alias });
    pool.members.push({ ...org, alias, createdAt: new Date().toISOString() });
    created++;
  }
  await writePool(config, pool);
  return { created, size, members: pool.members };
}
