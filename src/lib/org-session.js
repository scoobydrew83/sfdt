import { execa } from 'execa';
import { query, safeParse } from './org-query.js';
import { defaultApiVersion } from './api-version-default.js';

/**
 * The ONE place anything is read out of `sf org display --json`, and the one
 * place an access token is read (`sf org auth show-access-token --json`).
 *
 * Everywhere else in this CLI, auth is ambient — we shell to `sf` and it joins
 * the session itself, so no token ever enters this process. Two callers genuinely need more than that:
 *
 *   - `getOrgInstanceUrl` needs the host to build Setup deep links. It parses
 *     the result, takes the URL, and lets the rest go out of scope untouched.
 *     No token is returned, so no caller can leak one it never received.
 *   - `getOrgSession` needs the access token, because a CometD long-poll is a
 *     direct HTTP connection this process holds open — `sf` cannot proxy it.
 *
 * Consolidating both here means the security review is one file, not a grep.
 *
 * RULES for anything the second function returns:
 *   - In memory only. Never written to disk, never logged, never placed in the
 *     JSON envelope, a snapshot, or a notification payload.
 *   - `accessToken` / `sessionId` / `sid` are in `SENSITIVE_KEYS`
 *     (`audit-logger.js`), so anything that does reach a log is redacted — that
 *     is the backstop, not the plan.
 *   - Never accept a token as a CLI flag or an env var here. It comes from the
 *     `sf` keychain or it does not come at all, which is what keeps "stored
 *     tokens: 0" true.
 */

/**
 * Run `sf org display --json` and return its parsed `result`.
 *
 * Private on purpose: everything this returns is sensitive, so callers get one
 * of the narrow accessors below instead of the whole object.
 *
 * @param {string} orgAlias
 * @returns {Promise<object>}
 */
async function displayOrg(orgAlias) {
  if (!orgAlias) {
    throw new Error('No org specified — pass --org <alias> or set defaultOrg in .sfdt/config.json');
  }
  let out;
  try {
    out = await execa('sf', ['org', 'display', '--target-org', orgAlias, '--json']);
  } catch (err) {
    // sf writes its structured error envelope to stdout (sometimes stderr).
    // Surface that message rather than execa's opaque one — the common case is
    // "no authorization found for <alias>", which is directly actionable.
    const fromOut = safeParse(err.stdout);
    const parsed = fromOut?.message ? fromOut : safeParse(err.stderr);
    if (parsed?.message) throw new Error(parsed.message);
    throw err;
  }
  const result = safeParse(out.stdout)?.result;
  if (!result) throw new Error(`Could not read org details for "${orgAlias}".`);
  return result;
}

/**
 * Run `sf org auth show-access-token --json --no-prompt` and return the token,
 * or null when the reply holds none (unparsed output, an empty value, or a
 * redaction text).
 *
 * Private on purpose, like `displayOrg`. `--json` alone already skips the
 * command's confirmation prompt; `--no-prompt` says so explicitly. The command
 * also writes a security warning to stderr, which is never read here.
 *
 * @param {string} orgAlias
 * @returns {Promise<string|null>}
 */
async function showAccessToken(orgAlias) {
  let out;
  try {
    out = await execa('sf', ['org', 'auth', 'show-access-token', '--target-org', orgAlias, '--json', '--no-prompt']);
  } catch (err) {
    // Only sf's own error message is passed on: never execa's message or the
    // raw output, which could hold the token.
    const fromOut = safeParse(err.stdout);
    const parsed = fromOut?.message ? fromOut : safeParse(err.stderr);
    if (parsed?.message) throw new Error(parsed.message);
    throw new Error(`\`sf org auth show-access-token\` failed for "${orgAlias}".`);
  }
  const token = safeParse(out.stdout)?.result?.accessToken;
  if (typeof token !== 'string' || !token.trim() || /^\[REDACTED\]/.test(token)) return null;
  return token;
}

/**
 * The org's instance URL, e.g. `https://acme.my.salesforce.com`.
 *
 * Deliberately returns a string and not the surrounding object: the access
 * token in that object is dropped here rather than handed to a caller that only
 * wanted a hostname for a link.
 *
 * @param {string} orgAlias
 * @returns {Promise<string|null>} Trailing slash stripped, or null when absent.
 */
export async function getOrgInstanceUrl(orgAlias) {
  const result = await displayOrg(orgAlias);
  const url = result.instanceUrl ?? null;
  return url ? String(url).replace(/\/+$/, '') : null;
}

// Sandbox or production: the one question, asked of the org itself.
//
// `Organization.IsSandbox` is the org's own answer, whatever way it was signed in
// to: `true` for a sandbox and for a scratch org, `false` for production (a
// Developer Edition org and a Dev Hub included). `sf org display --json` has no
// such field, and `sf org list --json` reads the local sign-in files, where a
// scratch org is listed with `isSandbox: false`. scripts/lib/org-kind.sh holds
// the same rule for the shell scripts.
const SANDBOX_SOQL = 'SELECT IsSandbox FROM Organization LIMIT 1';
// How long the org may take to answer. No answer in that time is "production".
const SANDBOX_TIMEOUT_MS = 30_000;
// How long one answer is kept, at most: one command asks an org once, in a
// process of its own. An alias can be pointed at another org at any moment, and a
// kept "sandbox" would then drop the production guard for the wrong org. So the
// MCP server, which keeps running, asks with `fresh` before every write.
const SANDBOX_KEEP_MS = 60_000;
/** @type {Map<string, { at: number, answer: Promise<{isSandbox: boolean, known: boolean, reason: string|null}> }>} */
const sandboxAnswers = new Map();

async function askSandboxStatus(orgAlias, timeoutMs) {
  const unknown = (reason) => ({ isSandbox: false, known: false, reason });
  if (!orgAlias) return unknown('no org was named');
  let records;
  try {
    records = await query(orgAlias, SANDBOX_SOQL, { timeoutMs, strict: true });
  } catch (err) {
    if (err?.timedOut) return unknown(`no answer within ${Math.round(timeoutMs / 1000)} seconds`);
    // sf's own message, or execa's short one: never its long one, which repeats
    // everything the command printed.
    const why = String(err?.shortMessage || err?.message || '').replace(/\s+/g, ' ').trim();
    return unknown(why.slice(0, 300) || 'the lookup failed');
  }
  const row = records.length === 1 ? records[0] : null;
  if (!row || typeof row !== 'object') return unknown('the org did not answer with one Organization row');
  if (row.IsSandbox === true) return { isSandbox: true, known: true, reason: null };
  if (row.IsSandbox === false) return { isSandbox: false, known: true, reason: null };
  return unknown('the answer has no IsSandbox value of true or false');
}

/**
 * Is this org a sandbox, and could the org be asked?
 *
 * Never throws. `isSandbox` is true only when the org answered with a literal
 * `true`. `known` is false when it could not be asked or gave no usable answer
 * (a failed lookup, an empty or odd result, no answer in time, no org named);
 * `isSandbox` is then false, so every caller treats the org as production, and
 * `reason` says in one line what went wrong.
 *
 * One answer per org alias is kept for at most a minute (see SANDBOX_KEEP_MS),
 * a failed one too, so a command asks each org once. `fresh` asks again.
 *
 * @param {string} orgAlias
 * @param {{ timeoutMs?: number, fresh?: boolean }} [options]
 * @returns {Promise<{ isSandbox: boolean, known: boolean, reason: string|null }>}
 */
export function readSandboxStatus(orgAlias, { timeoutMs = SANDBOX_TIMEOUT_MS, fresh = false } = {}) {
  const key = orgAlias || '';
  const now = Date.now();
  const kept = sandboxAnswers.get(key);
  if (!fresh && kept && now - kept.at >= 0 && now - kept.at < SANDBOX_KEEP_MS) return kept.answer;
  for (const [k, v] of sandboxAnswers) {
    if (now - v.at >= SANDBOX_KEEP_MS || now < v.at) sandboxAnswers.delete(k);
  }
  const answer = askSandboxStatus(orgAlias, timeoutMs);
  sandboxAnswers.set(key, { at: now, answer });
  return answer;
}

/** Drop every kept answer, so the next call asks the org again. */
export function forgetSandboxStatus() {
  sandboxAnswers.clear();
}

/**
 * Is this org a sandbox (or a scratch org)? True only when the org itself says
 * so; everything else, a lookup that failed included, is false, which callers
 * read as production. Never throws. See `readSandboxStatus`.
 *
 * @param {string} orgAlias
 * @returns {Promise<boolean>}
 */
export async function isSandboxOrg(orgAlias) {
  return (await readSandboxStatus(orgAlias)).isSandbox;
}

/**
 * The org's ID (18 chars), or null when it can't be read. Never throws: it
 * labels snapshots so surfaces can refuse to merge two orgs' results, and a
 * failed lookup must not fail the audit/monitor run that asked for it.
 *
 * @param {string} orgAlias
 * @returns {Promise<string|null>}
 */
export async function getOrgId(orgAlias) {
  try {
    const result = await displayOrg(orgAlias);
    return typeof result.id === 'string' && result.id ? result.id : null;
  } catch {
    return null;
  }
}

/**
 * The org's ID and the username the alias is signed in as, from ONE
 * `sf org display`, or null when they cannot be read. Never throws.
 *
 * For a caller that checks which org an alias stands for and then acts on it:
 * an alias can be re-pointed at any moment (`sf alias set` in another
 * terminal), so acting through the alias again would be acting on whatever it
 * names by then. The username names the org that was checked. Neither value is
 * a secret; the access token in the same result is not returned.
 *
 * @param {string} orgAlias
 * @returns {Promise<{ id: string|null, username: string|null } | null>}
 */
export async function getOrgIdentity(orgAlias) {
  try {
    const result = await displayOrg(orgAlias);
    const text = (v) => (typeof v === 'string' && v ? v : null);
    return { id: text(result.id), username: text(result.username) };
  } catch {
    return null;
  }
}

/**
 * The username the alias is authenticated as.
 *
 * @param {string} orgAlias
 * @returns {Promise<string|null>}
 */
export async function getOrgUsername(orgAlias) {
  const result = await displayOrg(orgAlias);
  return result.username ?? null;
}

/**
 * The org's access token, instance URL and API version — for the one caller
 * that genuinely needs a token in this process.
 *
 * Everything else in this CLI shells to `sf` and lets it join the session
 * itself, which is why "stored tokens: 0" is true. A CometD long-poll cannot
 * work that way: it is a single HTTP connection held open for minutes, and `sf`
 * has no subcommand that proxies one. So `sfdt events tail` holds a bearer
 * token in memory for the life of the command.
 *
 * What that does and does not change:
 *
 *   - It is read from the `sf` keychain at the moment of use. Nothing is
 *     written, cached to disk, or persisted between runs, so no new secret is
 *     STORED anywhere.
 *   - It is never logged, never placed in the JSON envelope, never put in a
 *     snapshot or a notification payload, and never accepted from a flag or an
 *     env var — it comes from the keychain or it does not come at all.
 *   - `accessToken` / `sessionid` / `sid` are in `SENSITIVE_KEYS`
 *     (`audit-logger.js`) so anything that does reach a log is redacted. That
 *     is the backstop, not the plan.
 *
 * @param {string} orgAlias
 * @returns {Promise<{accessToken: string, instanceUrl: string, apiVersion: string}>}
 */
export async function getOrgSession(orgAlias) {
  const result = await displayOrg(orgAlias);
  const instanceUrl = result.instanceUrl ?? null;
  if (!instanceUrl) {
    throw new Error(
      `No usable session for "${orgAlias}" — \`sf org display\` returned no instance URL. Re-authenticate with \`sf org login web --alias ${orgAlias}\`.`,
    );
  }
  // `sf org display` never returns the token: its `accessToken` is a fixed
  // "[REDACTED] Use 'sf org auth show-access-token' to view" text (plugin-org
  // 7.0.20), which is truthy and would be sent as the bearer token.
  const accessToken = await showAccessToken(orgAlias);
  if (!accessToken) {
    // Say what is missing without echoing any part of what WAS returned.
    throw new Error(
      `No usable session for "${orgAlias}" — \`sf org auth show-access-token\` returned no access token. Re-authenticate with \`sf org login web --alias ${orgAlias}\`.`,
    );
  }
  return {
    accessToken,
    instanceUrl: String(instanceUrl).replace(/\/+$/, ''),
    // `sf` reports the org's version as e.g. "68.0" (plugin-org copies it from
    // the auth file's instanceApiVersion, which is unset until the CLI has
    // asked the org). The CometD endpoint wants the same number, and the Bayeux
    // client strips a leading `v` if one is present. Without one, use the
    // api-version registry value (src/lib/api-version-default.js).
    apiVersion: String(result.apiVersion ?? '').trim() || defaultApiVersion(),
  };
}
