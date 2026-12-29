import { execa } from './exec.js';

/**
 * Thin SOQL helper over the Salesforce CLI (`sf data query --json`).
 *
 * Centralises the execa plumbing, JSON parsing, and Tooling-API toggle used by
 * the monitor and audit runners so individual checks stay declarative. Each
 * caller supplies a SOQL string and receives the plain `records` array back.
 *
 * Mirrors the conventions in org-inventory.js: shells `sf`, parses stdout JSON,
 * and surfaces the org alias safely in error messages.
 */

const OUTPUT_GRACE_MS = 500;

/**
 * Run `sf` with a time limit that holds when sf leaves a child process behind.
 *
 * execa stops sf at the limit and then waits for sf's output to end. sf can be a
 * wrapper script with a child process: a child that lives on keeps that output
 * open, and execa (and after it this process, which cannot exit) waiting for as
 * long as the child lives. Shortly after the limit the output is let go, and
 * execa reports the timeout it has already recorded.
 */
async function runWithTimeLimit(args, timeoutMs) {
  const subprocess = execa('sf', args, { timeout: timeoutMs });
  const letGo = setTimeout(() => {
    subprocess.stdout?.destroy();
    subprocess.stderr?.destroy();
  }, timeoutMs + OUTPUT_GRACE_MS);
  try {
    return await subprocess;
  } finally {
    clearTimeout(letGo);
  }
}

/**
 * Shared execa core for query()/rawQuery(): builds the `sf data query` argv,
 * runs it, and returns the parsed `result` object. On failure, sf emits a JSON
 * error envelope on stdout (malformed SOQL, missing sObject) — surface that
 * structured message instead of the opaque execa error.
 *
 * @param {string} orgAlias
 * @param {string} soql
 * @param {object} [options]
 * @param {boolean} [options.tooling]
 * @param {boolean} [options.all]
 * @param {number} [options.timeoutMs] - Optional execa subprocess timeout; when
 *   unset, execa runs with no timeout (identical to prior behavior).
 * @returns {Promise<object|null>} The parsed sf `result` object (or null).
 */
async function _execQuery(orgAlias, soql, { tooling = false, all = false, timeoutMs } = {}) {
  if (!orgAlias) {
    throw new Error('No org specified — pass --org <alias> or set defaultOrg in .sfdt/config.json');
  }
  const args = ['data', 'query', '--query', soql, '--target-org', orgAlias, '--json'];
  if (tooling) args.push('--use-tooling-api');
  if (all) args.push('--all-rows');

  let result;
  try {
    result = timeoutMs ? await runWithTimeLimit(args, timeoutMs) : await execa('sf', args);
  } catch (err) {
    // GUARD(test: test/lib/org-query.test.js::is read from stderr when the envelope on stdout has no message): an envelope without a message would hide the one on stderr
    const fromOut = safeParse(err.stdout);
    const parsed = fromOut?.message ? fromOut : safeParse(err.stderr);
    if (parsed?.message) {
      const e = new Error(parsed.message);
      e.stderr = err.stderr;
      throw e;
    }
    throw err;
  }
  return safeParse(result.stdout)?.result ?? null;
}

/**
 * Run a SOQL query against an org and return its records.
 *
 * @param {string} orgAlias - Target org alias.
 * @param {string} soql - SOQL query string.
 * @param {object} [options]
 * @param {boolean} [options.tooling] - Use the Tooling API (`--use-tooling-api`).
 * @param {boolean} [options.all] - Include deleted/archived rows (`--all-rows`).
 * @param {boolean} [options.strict] - Throw (code `SFDT_QUERY_UNREADABLE`) when sf
 *   exits 0 but prints no readable result (empty or truncated stdout, no `records`
 *   array) instead of returning `[]`. For callers that report "none found" from an
 *   empty result and must not say so for output they could not read.
 * @returns {Promise<Array<object>>} Query records (empty array when none).
 */
export async function query(orgAlias, soql, options = {}) {
  const result = await _execQuery(orgAlias, soql, options);
  if (options.strict && !Array.isArray(result?.records)) {
    const e = new Error('sf data query printed no readable result');
    e.code = 'SFDT_QUERY_UNREADABLE';
    throw e;
  }
  return result?.records ?? [];
}

/**
 * Run a query and return only the total record count without materialising
 * every row. Uses `COUNT()` semantics when the SOQL is a count query, otherwise
 * falls back to the length of the returned records.
 *
 * @param {string} orgAlias
 * @param {string} soql
 * @param {object} [options]
 * @returns {Promise<number>}
 */
export async function count(orgAlias, soql, options = {}) {
  // GUARD(test: test/lib/org-query.test.js::returns totalSize for an aggregate COUNT): a COUNT() query returns no records, only totalSize
  const { totalSize } = await rawQuery(orgAlias, soql, options);
  return totalSize;
}

/**
 * Run a query and return the full parsed `result` object (records + totalSize +
 * done), for callers that need pagination metadata or COUNT() totals.
 *
 * @param {string} orgAlias
 * @param {string} soql
 * @param {object} [options]
 * @returns {Promise<{records: Array<object>, totalSize: number, done: boolean}>}
 */
export async function rawQuery(orgAlias, soql, options = {}) {
  const result = await _execQuery(orgAlias, soql, options);
  return {
    records: result?.records ?? [],
    totalSize: result?.totalSize ?? 0,
    done: result?.done ?? true,
  };
}

export function safeParse(text) {
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/**
 * Format a date/timestamp as a SOQL datetime literal. Salesforce rejects the
 * milliseconds that `toISOString()` emits (`…:00.000Z`), so strip them for use
 * in WHERE clauses. Accepts anything `new Date()` accepts (ms epoch, ISO string).
 */
export const toSoqlDate = (d) => new Date(d).toISOString().replace(/\.\d{3}Z$/, 'Z');

/**
 * Run a SOSL search and return its `searchRecords`.
 *
 * `sf data search` rather than `sf data query` — a different subcommand with a
 * different result shape (`searchRecords`, not `records`), which is why this is
 * a separate export rather than a flag on `query()`.
 *
 * Tooling objects (ApexClass, ApexTrigger) are only searchable with
 * `--use-tooling-api`, so a Tooling SOSL that comes back empty and one that was
 * rejected are NOT the same thing. Callers must let a rejection surface as a
 * scope note rather than treating it as "nothing found" — an empty result read
 * as proof of no Apex reference is exactly the false-clean this whole module
 * exists to avoid.
 *
 * @param {string} orgAlias
 * @param {string} sosl - `FIND {term} …`
 * @param {object} [options]
 * @param {boolean} [options.tooling] - Search Tooling objects (`--use-tooling-api`).
 * @param {number} [options.timeoutMs]
 * @returns {Promise<Array<object>>} Search records (empty array when none).
 */
export async function search(orgAlias, sosl, { tooling = false, timeoutMs } = {}) {
  if (!orgAlias) {
    throw new Error('No org specified — pass --org <alias> or set defaultOrg in .sfdt/config.json');
  }
  const args = ['data', 'search', '--query', sosl, '--target-org', orgAlias, '--json'];
  if (tooling) args.push('--use-tooling-api');

  let result;
  try {
    result = timeoutMs ? await execa('sf', args, { timeout: timeoutMs }) : await execa('sf', args);
  } catch (err) {
    const fromOut = safeParse(err.stdout);
    const parsed = fromOut?.message ? fromOut : safeParse(err.stderr);
    if (parsed?.message) {
      const e = new Error(parsed.message);
      e.stderr = err.stderr;
      throw e;
    }
    throw err;
  }
  return safeParse(result.stdout)?.result?.searchRecords ?? [];
}
