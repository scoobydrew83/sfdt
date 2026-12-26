import fs from 'node:fs';
import { isIPv6 } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { downloadEventLogFile, normalizeVersion, readCsvRows } from './api-usage-log.js';
import { loadRetirementRegistry, retirementDateText } from './retirement-registry.js';
import { OAUTH_FLOW_LOGIN_SUBTYPES } from './audit-runner.js';
import { redactSensitiveData } from './audit-logger.js';

export { normalizeVersion };

/**
 * Who calls the org's APIs, and which announced retirements affect them: the
 * rule table, the reduction of an event log to callers, and the counting that
 * `sfdt audit callermap` and `sfdt audit archive` share.
 *
 * An event log row holds a user id, an IP address, a request URI and often a
 * session key. Only what the inventory needs leaves this module: client name
 * (scrubbed), connected app id, user id, API family, API version, whether the
 * call was SOAP login(), and a count.
 */

/** Named callers kept in memory per tally: this many affected ones and this many others. Calls of callers past it are still counted. */
export const MAX_CALLERS = 5000;
/** The largest log that is downloaded (to a temporary file, never into memory). */
const MAX_LOG_BYTES = 4 * 1024 * 1024 * 1024;

const SALESFORCE_ID = /^[a-zA-Z0-9]{15}(?:[a-zA-Z0-9]{3})?$/;
const CLIENT_NAME_CHARS = 80;
/** Text that is searched for something to mask: far more than is shown, and short enough that no text takes long. */
const MAX_MASKED_CHARS = 2000;

/** The retirement table with its dates filled in from the registry. */
export function callerRules() {
  const { checked, rules } = loadRetirementRegistry().callerRules;
  return { checked, rules: rules.map((r) => ({ ...r, when: r.when ?? retirementDateText(r.entry) })) };
}

/**
 * Which rules a caller falls under.
 *
 * `possible` holds the rules that may apply but cannot be told: a SOAP login()
 * with no version, or a call in the affected range whose log does not say
 * whether it was login() (`soapLogin: null`). An unknown version on anything
 * else is reported as unknown by the caller of this function, never guessed.
 *
 * @param {{ version: string|null, soapLogin?: boolean|null, loginSubType?: string|null }} caller
 * @returns {{ affected: string[], possible: string[] }}
 */
export function matchCallerRules({ version, soapLogin = false, loginSubType = null }) {
  const v = version == null ? null : Number.parseFloat(version);
  const affected = [];
  const possible = [];
  for (const rule of loadRetirementRegistry().callerRules.rules) {
    if (rule.oauthFlow) {
      if (OAUTH_FLOW_LOGIN_SUBTYPES[rule.oauthFlow].includes(loginSubType)) affected.push(rule.id);
      continue;
    }
    if (rule.soapLogin && soapLogin === false) continue;
    const inRange = v === null ? null : v >= rule.versions.min && v <= rule.versions.max;
    if (inRange === false) continue;
    if (rule.soapLogin) (inRange && soapLogin ? affected : possible).push(rule.id);
    else if (inRange) affected.push(rule.id);
  }
  return { affected, possible };
}

/** The start of a long text, without the word at the cut: it could be half an address, which no pattern finds. */
function capText(text) {
  return text.length > MAX_MASKED_CHARS ? `${text.slice(0, MAX_MASKED_CHARS).replace(/[^\s<>",;]*$/, '')}…` : text;
}

/** A module name of hex letters only (`Ada::Beef`). Addresses are not written with a capital and small letters. */
const HEX_MODULE_NAME = /^[A-Z][a-z]+::[A-Z][a-z]+$/;

/** An IPv6 address in any spelling (`fe80::1%eth0`, `::ffff:192.0.2.1`). `SOAP::Lite` is not one. */
function maskIpv6(text) {
  return text.replace(/(?<!\w)[0-9a-f:][0-9a-f:.]+(?:%[\w-]+)?(?!\w)/gi, (match) => {
    const bare = match.replace(/%.*$/, '');
    const address = [bare, bare.replace(/[:.]$/, '')].find((a) => /[^:]/.test(a) && isIPv6(a));
    if (match === bare && HEX_MODULE_NAME.test(address)) return match;
    return address ? `<ip>${bare.slice(address.length)}` : match;
  });
}

/** A name before the slash that announces an address (`host/192.0.2.1`), not a version. */
const HOST_WORD = /addr|host|server|proxy|gateway|(?:ip|ipv4|peer|remote|source|src|from|via)\d*$/i;

/**
 * Whether four numbers are a client's version (`DataLoader/4.5.2.1`) and not an IPv4 address: a
 * product name and a slash in front, nothing attached behind, and numbers like those of a version
 * (`143.0.0.0`, or none of three digits and at most two of two). Whatever is in doubt is an address.
 */
function isClientVersion(numbers, offset, text) {
  if (!/^(?:$|[\s,;)…])/.test(text.slice(offset + numbers.length))) return false;
  const product = /(?:^|[\s,;(])([a-z][\w+-]*)\/$/i.exec(text.slice(0, offset))?.[1];
  if (!product || HOST_WORD.test(product)) return false;
  // GUARD(test: test/lib/api-callers.test.js::U112: keeps the version of a client, so that two versions stay two clients): version numbers must not be masked as IP addresses
  if (numbers.endsWith('.0.0.0')) return true;
  const parts = numbers.split('.');
  return parts[0] !== '10' && parts.every((n) => n.length < 3) && parts.filter((n) => n.length === 2).length <= 2;
}

/**
 * E-mail addresses (a Salesforce username is one) and IP addresses, masked. With `keepVersions`,
 * for the names clients give themselves, a version of four numbers stays.
 */
function maskAddresses(text, { keepVersions = false } = {}) {
  return maskIpv6(text.replace(/(?<![^\s@<>"',;])(?:[^\s@<>"',;]|(?<=\w)'(?=\w))+(?:@|%40)[^\s@<>"',;]+\.[^\s@<>"',;]+?(?=[.:!?)\]]*(?:[\s@<>"',;]|$))/gi, '<email>'))
    .replace(/(?<![a-z0-9.])\d{1,3}(?:\.\d{1,3}){3}(?![a-z0-9]|\.\d)/gi, (numbers, offset, whole) => (keepVersions && isClientVersion(numbers, offset, whole) ? numbers : '<ip>'))
    .replace(/\b(?:[0-9a-f]{1,4}:){3,}[0-9a-f:]*/gi, '<ip>');
}

/**
 * The text of an error as it may be printed, sent and stored: the Salesforce CLI
 * names the username it could not sign in with. Masks addresses, user ids and
 * session ids. An org id stays: the archive folder is named after it. A long text is cut first.
 */
export function maskErrorText(text) {
  return maskAddresses(capText(String(text ?? '')))
    // GUARD(test: test/lib/api-callers.test.js::G06: one helper masks usernames, addresses, user ids and session ids, and keeps): a cut-off email address must still be masked
    .replace(/(?<![^\s@<>"',;])[^\s@<>"',;]+@[^\s@<>"',;]*…?$/, '<email>')
    .replace(/\b00D[a-zA-Z0-9]{12,15}![^\s"'<>]+/g, '<session>')
    .replace(/\b005[a-zA-Z0-9]{12}(?:[a-zA-Z0-9]{3})?\b/g, '<user id>');
}

/**
 * A client name as it may be shown and stored: a client chooses its own name, so
 * it can hold an address, a session id or a token. Null when there is no name.
 */
export function cleanClientName(raw) {
  if (raw == null) return null;
  let s = capText(String(raw)).replace(/[\u0000-\u001f\u007f-\u009f]/g, '').trim();
  if (!s || s === 'N/A' || s === '…') return null;
  s = maskAddresses(String(redactSensitiveData(s)).replace(/\beyJ[\w-]+\.[\w-]+(?:\.[\w-]*)?/g, '<token>'), { keepVersions: true })
    .replace(/(?=[\w!+=-]*\d)(?=[\w!+=-]*[a-z])[\w!+=-]{32,}/gi, '<token>');
  return s.length > CLIENT_NAME_CHARS ? `${s.slice(0, CLIENT_NAME_CHARS - 1)}…` : s;
}

const IDENTITY = ['client', 'clientFrom', 'appId', 'userId', 'family', 'version', 'soapLogin', 'loginType', 'loginSubType'];

/**
 * Counts per caller. Holds at most `maxCallers` affected (or possibly affected)
 * and as many other callers: past that, new callers go to `unlistedCalls`, while
 * the totals per rule, the total and the unknown-version count stay exact.
 */
export class CallerTally {
  #map = new Map();
  #held = { flagged: 0, other: 0 };
  #totals = new Map();
  constructor({ maxCallers = MAX_CALLERS } = {}) {
    this.maxCallers = maxCallers;
    this.total = 0;
    this.unknownVersion = 0;
    this.unlistedCalls = 0;
    this.byRule = {};
    this.possibleByRule = {};
    /** Calls a rule names, and calls one may name but none does for certain: each call once, listed or not. */
    this.affectedCalls = 0;
    this.possibleCalls = 0;
  }

  /** `seen` holds optional `firstSeen`/`lastSeen` (ISO texts) and `failed` (a count). */
  add(caller, count, seen) {
    this.#count(caller, count);
    this.#list(caller, count, seen);
  }

  /**
   * A log as `readCallerLog` reduced it, live or read back from the archive. Its
   * list of callers is capped, so the counts come from its `totals`, which hold
   * every call, and the callers are only listed.
   */
  addLog({ totals, callers, unlistedCalls }, seen) {
    for (const { calls, ...group } of totals) this.#count(group, calls);
    for (const { calls, ...caller } of callers) this.#list(caller, calls, seen);
    this.unlistedCalls += unlistedCalls;
  }

  #count(caller, count) {
    const version = caller.version ?? null;
    const { affected, possible } = matchCallerRules({ ...caller, version });
    this.total += count;
    const { family = null } = caller;
    const soapLogin = caller.soapLogin ?? null;
    const totalKey = JSON.stringify([family, version, soapLogin]);
    const total = this.#totals.get(totalKey) ?? { family, version, soapLogin, calls: 0 };
    total.calls += count;
    this.#totals.set(totalKey, total);
    if (version === null) this.unknownVersion += count;
    for (const id of affected) this.byRule[id] = (this.byRule[id] ?? 0) + count;
    for (const id of possible) this.possibleByRule[id] = (this.possibleByRule[id] ?? 0) + count;
    if (affected.length) this.affectedCalls += count;
    else if (possible.length) this.possibleCalls += count;
  }

  #list(caller, count, { firstSeen = null, lastSeen = firstSeen, failed = 0 } = {}) {
    const version = caller.version ?? null;
    const identity = Object.fromEntries(IDENTITY.filter((k) => caller[k] !== undefined).map((k) => [k, caller[k]]));
    identity.version = version;
    const key = JSON.stringify(IDENTITY.map((k) => identity[k] ?? null));
    let entry = this.#map.get(key);
    if (!entry) {
      const { affected, possible } = matchCallerRules({ ...caller, version });
      const kind = affected.length || possible.length ? 'flagged' : 'other';
      if (this.#held[kind] >= this.maxCallers) {
        this.unlistedCalls += count;
        return;
      }
      this.#held[kind]++;
      entry = { ...identity, calls: 0, failed: 0, firstSeen, lastSeen, affected, possible };
      this.#map.set(key, entry);
    }
    entry.calls += count;
    entry.failed += failed;
    if (firstSeen && (!entry.firstSeen || firstSeen < entry.firstSeen)) entry.firstSeen = firstSeen;
    if (lastSeen && (!entry.lastSeen || lastSeen > entry.lastSeen)) entry.lastSeen = lastSeen;
  }

  /** Calls per API family, version and login(), without callers. Exact, whatever the limit. */
  totals() {
    return [...this.#totals.values()];
  }

  /** Affected callers first, then the ones that may be, then by number of calls. */
  callers() {
    const rank = (c) => (c.affected.length ? 0 : c.possible.length ? 1 : 2);
    return [...this.#map.values()].sort((a, b) => rank(a) - rank(b) || b.calls - a.calls);
  }
}

/** Columns read from each event type; `need` are the ones without which the log cannot be used. */
const EVENT_COLUMNS = {
  ApiTotalUsage: { need: ['API_VERSION'], want: ['API_FAMILY', 'API_RESOURCE', 'CLIENT_NAME', 'CONNECTED_APP_ID'] },
  CompositeApi: { need: ['API_VERSION|URI'], want: [] },
};
export const CALLER_EVENT_TYPES = Object.keys(EVENT_COLUMNS);

/**
 * Download one event log and reduce it to callers. The log goes to a private
 * temporary folder that is removed before this returns, and is read as a stream.
 * Never throws.
 *
 * @returns {Promise<{ rows: number, malformedRows: number, columnsMissing: string[], callers: object[], totals: object[],
 *   unlistedCalls: number, error: string|null, incomplete: string|null }>}
 *   `error`: nothing usable was read. `incomplete`: the counts are a lower bound.
 */
export async function readCallerLog(orgAlias, log, { eventType, maxCallers, maxBytes = MAX_LOG_BYTES } = {}) {
  const out = { rows: 0, malformedRows: 0, columnsMissing: [], callers: [], totals: [], unlistedCalls: 0, error: null, incomplete: null };
  const size = Number(log.LogFileLength);
  const declared = log.LogFileLength != null && Number.isFinite(size) ? size : null;
  if (declared !== null && declared > maxBytes) {
    return { ...out, error: `the log is ${(declared / 1048576).toFixed(0)} MB, over the ${(maxBytes / 1048576).toFixed(0)} MB that is downloaded` };
  }
  let dir;
  try {
    // GUARD(test: test/lib/api-callers.test.js::downloads into a folder only the user can open): event logs hold personal data; the folder must be 0700
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sfdt-eventlog-'));
    const got = await downloadEventLogFile(orgAlias, log.Id, { toFile: path.join(dir, 'log.csv') });
    if (got.error) return { ...out, error: got.error };
    return await reduceLog(got.file, out, { eventType, declared, maxCallers });
  } catch (err) {
    return { ...out, error: String(err?.message ?? err) };
  } finally {
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }
}

async function reduceLog(file, out, { eventType, declared, maxCallers }) {
  const { need, want } = EVENT_COLUMNS[eventType];
  const tally = new CallerTally({ maxCallers });
  let cols = null;
  let width = 0;
  let missing = null;
  const { unterminated } = await readCsvRows(file, (row) => {
    if (!cols) {
      cols = new Map(row.map((h, i) => [h.trim().toUpperCase(), i]));
      width = row.length;
      missing = need.find((n) => !n.split('|').some((c) => cols.has(c))) ?? null;
      return;
    }
    if (missing || (row.length === 1 && row[0] === '')) return;
    out.rows++;
    if (row.length !== width) {
      out.malformedRows++;
      return;
    }
    const value = (name) => (cols.has(name) ? row[cols.get(name)] : undefined);
    tally.add(callerOf(value, eventType), 1);
  });
  if (missing) return { ...out, error: `no ${missing.split('|').join(' or ')} column in the log` };
  out.columnsMissing = want.filter((c) => !cols.has(c));
  out.callers = tally.callers().map(({ firstSeen: _f, lastSeen: _l, failed: _x, affected: _a, possible: _p, ...c }) => c);
  out.totals = tally.totals();
  out.unlistedCalls = tally.unlistedCalls;

  const bytes = fs.statSync(file).size;
  const why = [];
  if (unterminated) why.push('the file ends inside a quoted field');
  if (declared !== null && bytes < declared) why.push(`only ${bytes} of ${declared} bytes came back`);
  if (out.malformedRows) why.push(`${out.malformedRows} row(s) have another number of columns than the header and were not used`);
  out.incomplete = why.length ? why.join('; ') : null;
  return out;
}

function callerOf(value, eventType) {
  const userId = [value('USER_ID_DERIVED'), value('USER_ID')].find((id) => SALESFORCE_ID.test(id ?? '')) ?? null;
  if (eventType === 'CompositeApi') {
    const uri = /\/v(\d{1,3}(?:\.\d)?)(?:\/|$|\?)/.exec(value('URI') ?? '')?.[1];
    return { client: null, clientFrom: null, appId: null, userId, family: 'REST', version: normalizeVersion(value('API_VERSION')) ?? normalizeVersion(uri), soapLogin: false };
  }
  const family = value('API_FAMILY')?.trim().toUpperCase() || null;
  const resource = value('API_RESOURCE');
  let soapLogin = null;
  if (family && family !== 'SOAP') soapLogin = false;
  else if (family && resource !== undefined) soapLogin = /^login$/i.test(resource.trim());
  const app = cleanClientName(value('CONNECTED_APP_NAME'));
  const client = app ?? cleanClientName(value('CLIENT_NAME'));
  return {
    client,
    clientFrom: app ? 'connected app' : client ? 'client name' : null,
    appId: SALESFORCE_ID.test(value('CONNECTED_APP_ID') ?? '') ? value('CONNECTED_APP_ID') : null,
    userId,
    family,
    version: normalizeVersion(value('API_VERSION')),
    soapLogin,
  };
}
