import { execa } from './exec.js';
import { safeParse } from './org-query.js';

/**
 * Approximate per-object record counts from `sf org list sobject record-counts`
 * (GA, @salesforce/plugin-limits). The counts are the ones Setup's Storage
 * Usage page shows: calculated asynchronously, so they lag and are approximate.
 * Used for table-size hints (`sfdt soql search|describe`) and the monitor's
 * `record-counts` check.
 */

/**
 * Above this many rows Salesforce treats an object as large for trigger
 * queries: a non-selective query from a trigger fails with "Non-selective
 * query against large object type (more than 200000 rows)".
 */
export const LARGE_OBJECT_ROWS = 200000;

/** One-line hint for an object's size, or null when it is not large. */
export function sizeHint(count) {
  if (typeof count !== 'number' || count <= LARGE_OBJECT_ROWS) return null;
  return (
    `about ${count.toLocaleString('en-US')} records — more than 200,000 records, so queries from triggers ` +
    'must be selective: filter on an indexed field and check the plan with `sfdt soql plan`'
  );
}

/**
 * Read an sf record-counts JSON envelope (or its stdout): `{ counts, reason:
 * null }` with `{ name: count }`, or `{ counts: null, reason }` when the
 * output does not parse or `result` is not a list.
 */
export function readRecordCounts(envelope) {
  const parsed = typeof envelope === 'string' ? safeParse(envelope) : envelope;
  if (parsed == null || typeof parsed !== 'object') {
    return { counts: null, reason: 'sf org list sobject record-counts printed output that is not JSON' };
  }
  if (!Array.isArray(parsed.result)) {
    return { counts: null, reason: 'sf org list sobject record-counts printed JSON without a result list' };
  }
  const counts = {};
  for (const r of parsed.result) {
    if (r && typeof r.name === 'string' && typeof r.count === 'number') counts[r.name] = r.count;
  }
  return { counts, reason: null };
}

/**
 * Fetch record counts. Throws on a CLI failure and on output it cannot read —
 * callers that only want a hint use `tryFetchRecordCounts`.
 *
 * @param {string} orgAlias
 * @param {object} [options]
 * @param {string[]} [options.sobjects] - limit to these objects; empty = every object the org reports.
 */
export async function fetchRecordCounts(orgAlias, { sobjects = [] } = {}) {
  const args = ['org', 'list', 'sobject', 'record-counts'];
  for (const s of sobjects) args.push('--sobject', s);
  args.push('--target-org', orgAlias, '--json');
  const res = await execa('sf', args);
  const { counts, reason } = readRecordCounts(res?.stdout);
  // GUARD(test: test/lib/monitor-runner.test.js::G12: record-counts output that does not parse, or is not a list, is a warning): the monitor check tells unreadable from unavailable by this mark
  if (!counts) throw Object.assign(new Error(reason), { unreadable: true });
  return counts;
}

/**
 * Best-effort variant, never throws: `{ counts, reason: null }`, or
 * `{ counts: null, reason }` when the counts could not be fetched or read, so
 * a caller can say so rather than show no counts as if there were none.
 */
export async function tryFetchRecordCounts(orgAlias, options) {
  try {
    return { counts: await fetchRecordCounts(orgAlias, options), reason: null };
  } catch (err) {
    // GUARD(test: test/lib/soql-runner.test.js::the record count warning gives the message of sf, not the one of execa): the message of sf says what went wrong
    const msg = safeParse(err?.stdout)?.message || err?.message || String(err);
    return { counts: null, reason: String(msg).replace(/\s+/g, ' ').trim() };
  }
}
