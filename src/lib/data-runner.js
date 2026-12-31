import path from 'path';
import os from 'os';
import { mkdtemp, rm } from 'fs/promises';
import fs from 'fs-extra';
import { glob } from 'glob';
import { execa } from './exec.js';
import { safeParse } from './org-query.js';
import { assertOwnFile, assertSetName, ensureDirContained, openFileContainedForWrite, resolveForExternalRead } from './safe-path.js';

/**
 * Data set import/export runner.
 *
 * Clean-room reimplementation of sandbox/scratch data seeding using the native
 * Salesforce CLI data commands. A "data set" is a directory under
 * `config.data.dir` (default `.sfdt/data`), and comes in two shapes:
 *
 *  - TREE (`queries.json`, a list of SOQL statements) — `sf data export tree`
 *    produces a plan + record files, `sf data import tree` replays them, and
 *    delete bulk-removes the records. Good for a few hundred related records
 *    with relationships preserved; it is what `export`/`import`/`delete` use.
 *  - BULK (`bulk.json`, a list of CSV load operations) — `sf data import bulk`
 *    and `sf data upsert bulk` over Bulk API v2, which is the only path that
 *    scales past a few thousand rows and the only one that can upsert by
 *    external id. Used by `load`. An operation with a `query` can also be
 *    exported: `export` writes its CSV with `sf data export bulk`.
 *
 * The two are deliberately separate verbs rather than one polymorphic `import`:
 * a tree import needs a plan file produced by a prior export, a bulk load reads
 * a CSV that lives in the repo, and collapsing them makes every error message
 * ambiguous about which lifecycle the user is in.
 *
 * Arg-building, spec parsing and CSV header mapping are pure so they can be
 * unit-tested without a live org.
 */

/**
 * Resolve the directory holding a named data set.
 *
 * The name is validated here rather than at each call site: it reaches this
 * function from the CLI, the GUI routes and four MCP handlers, and guarding
 * the sink covers all of them at once (sfdt-private#6).
 */
export function dataSetDir(config, setName) {
  assertSetName(setName);
  const root = config._projectRoot ?? process.cwd();
  const base = config.data?.dir ?? '.sfdt/data';
  const baseAbs = path.isAbsolute(base) ? base : path.join(root, base);
  return path.join(baseAbs, setName);
}

/** Read the SOQL queries for a data set from its queries.json. */
export async function readQueries(config, setName) {
  const file = path.join(dataSetDir(config, setName), 'queries.json');
  const data = await fs.readJson(file).catch(() => {
    throw new Error(`Data set "${setName}" not found — expected ${file} with a { "queries": [...] } array.`);
  });
  const queries = Array.isArray(data) ? data : data.queries;
  if (!Array.isArray(queries) || queries.length === 0) {
    throw new Error(`Data set "${setName}" has no queries in queries.json.`);
  }
  return queries;
}

/** Extract the target sObject name from a SOQL FROM clause. */
export function extractSObject(soql) {
  const m = String(soql).match(/\bfrom\s+([A-Za-z0-9_]+)/i);
  return m ? m[1] : null;
}

/** Build argv for `sf data export tree` from a set of queries. */
export function buildExportArgs(queries, orgAlias, outputDir) {
  const args = ['data', 'export', 'tree', '--target-org', orgAlias, '--output-dir', outputDir, '--plan', '--json'];
  for (const q of queries) args.push('--query', q);
  return args;
}

/**
 * List available data set names under the data dir, tree and bulk alike.
 *
 * Both spec files are globbed because a bulk set is still a data set: listing
 * only `queries.json` would make `data list` report a set as absent right up
 * until `data load` runs it.
 */
export async function listDataSets(config) {
  const root = config._projectRoot ?? process.cwd();
  const base = config.data?.dir ?? '.sfdt/data';
  const baseAbs = path.isAbsolute(base) ? base : path.join(root, base);
  const files = await glob('*/{queries,bulk}.json', { cwd: baseAbs, absolute: false });
  return [...new Set(files.map((f) => path.dirname(f)))].sort();
}

/**
 * Export a data set's records from an org into its data directory: a bulk set
 * (`bulk.json` and no `queries.json`) as CSV through `sf data export bulk`, any
 * other set as a tree export.
 */
export async function exportDataSet(config, setName, orgAlias, options = {}) {
  const setDir = dataSetDir(config, setName);
  const [hasBulk, hasTree] = await Promise.all(['bulk.json', 'queries.json'].map((file) => fs.pathExists(path.join(setDir, file))));
  if (hasBulk && !hasTree) return bulkExportDataSet(config, setName, orgAlias, options);
  const queries = await readQueries(config, setName);
  const outDir = path.join(dataSetDir(config, setName), 'data');
  assertOwnFile(path.join(outDir, 'entry'));
  await fs.ensureDir(outDir);
  for (const name of await fs.readdir(outDir)) assertOwnFile(path.join(outDir, name));
  const args = buildExportArgs(queries, orgAlias, outDir);
  let result;
  try {
    result = await execa('sf', args);
  } catch (err) {
    throw sfError(err);
  }
  const parsed = safeParse(result.stdout);
  const planFile = await resolvePlanFile(outDir);
  return {
    set: setName,
    org: orgAlias,
    outputDir: outDir,
    planFile,
    records: parsed?.result?.length ?? null,
  };
}

/** Locate the *-plan.json produced by `sf data export tree --plan`. */
export async function resolvePlanFile(outDir) {
  const plans = await glob('*-plan.json', { cwd: outDir, absolute: true });
  return plans[0] ?? null;
}

/** Import a previously-exported data set into an org. */
export async function importDataSet(config, setName, orgAlias) {
  const outDir = path.join(dataSetDir(config, setName), 'data');
  const planFile = await resolvePlanFile(outDir);
  if (!planFile) {
    throw new Error(`No plan file found for data set "${setName}" — run \`sfdt data export ${setName}\` first.`);
  }
  let result;
  try {
    result = await execa('sf', [
      'data', 'import', 'tree', '--target-org', orgAlias, '--plan', planFile, '--json',
    ]);
  } catch (err) {
    throw sfError(err);
  }
  const parsed = safeParse(result.stdout);
  return {
    set: setName,
    org: orgAlias,
    planFile,
    imported: parsed?.result?.length ?? null,
  };
}

/**
 * Rethrow an sf/execa failure with the CLI's structured JSON error message
 * (from stdout or stderr) instead of the opaque "Command failed…" string.
 */
function sfError(err) {
  const msg = safeParse(err?.stdout)?.message ?? safeParse(err?.stderr)?.message;
  if (msg) {
    const e = new Error(msg);
    e.stderr = err?.stderr;
    return e;
  }
  return err;
}

// GUARD(test: test/lib/data-delete.test.js::U125: a select-list function not known to keep one row per record is refused): a misread query would delete other records than it selects

/** Select-list functions that turn a query into counts or groups. */
const AGGREGATE_FUNCTIONS = new Set(['count', 'count_distinct', 'sum', 'avg', 'min', 'max', 'grouping']);

/** Select-list functions that return one value per record, so the query still selects records. */
const ROW_FUNCTIONS = new Map([
  ['tolabel', 'toLabel'],
  ['format', 'FORMAT'],
  ['convertcurrency', 'convertCurrency'],
  ['converttimezone', 'convertTimezone'],
  ['fields', 'FIELDS'],
  ['distance', 'DISTANCE'],
  ['geolocation', 'GEOLOCATION'],
]);
const ROW_FUNCTION_NAMES = [...ROW_FUNCTIONS.values()].join(', ');

/** The words that may follow `FROM <object> [alias]` in a SOQL SELECT. */
const FROM_CLAUSE_KEYWORDS = new Set(['using', 'where', 'with', 'group', 'having', 'order', 'limit', 'offset', 'for', 'update', 'all']);

const SOQL_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const SOQL_FIELD_PATH = /^[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*)*$/;
const SOQL_WORD_CHAR = /[A-Za-z0-9_.]/;
const SOQL_OPERATOR_CHAR = /[=!<>+\-:]/;
// GUARD(test: test/lib/data-delete.test.js::U125: a top-level GROUP BY is refused, also without an aggregate in the select): tab, line feed and carriage return are valid SOQL whitespace
const CONTROL_CHAR = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;

const SKIP_NOT_TEXT = 'not a text query';
const SKIP_NOT_SELECT = 'not a SELECT with a top-level FROM <object>';
const SKIP_CONTROL = 'a control character in the query';
const SKIP_COMMENT = 'a comment marker (/*, */, // or --) outside a string literal: comments are not read here, so the object or filter could differ from what the org runs';
const SKIP_UNCLOSED = 'a string literal that is never closed';
const SKIP_PARENS = 'unbalanced parentheses';
const SKIP_GROUPED = 'a top-level GROUP BY or HAVING: a grouped query returns groups rather than records, so it is not rewritten to delete the records behind them';
const SKIP_SELECT_LIST = `a select list that is empty or has something other than field names, child subqueries, TYPEOF and the functions ${ROW_FUNCTION_NAMES}: only such a list can be replaced by Id without changing which records match`;
const SKIP_FROM_LIST = 'a FROM clause that names more than one object';
const SKIP_SECOND_FROM = 'a second top-level FROM';

const isWord = (token, word) => token?.kind === 'word' && token.text.toLowerCase() === word;

/**
 * Split SOQL into tokens (words, string literals, parentheses, commas, operator characters),
 * each with its offset and parenthesis depth. Returns `{ problem }` instead for text whose
 * structure cannot be trusted: a comment marker, a character SOQL does not use, an unclosed
 * string literal or unbalanced parentheses.
 */
function lexSoql(s) {
  const tokens = [];
  let depth = 0;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    const start = i;
    if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r') continue;
    if (ch === "'") {
      for (i++; i < s.length && s[i] !== "'"; i++) if (s[i] === '\\') i++;
      if (i >= s.length) return { problem: SKIP_UNCLOSED };
      tokens.push({ kind: 'string', text: s.slice(start, i + 1), start, depth });
      continue;
    }
    const pair = s.slice(i, i + 2);
    if (pair === '/*' || pair === '*/' || pair === '//' || pair === '--') return { problem: SKIP_COMMENT };
    if (SOQL_WORD_CHAR.test(ch)) {
      while (i + 1 < s.length && SOQL_WORD_CHAR.test(s[i + 1])) i++;
      tokens.push({ kind: 'word', text: s.slice(start, i + 1), start, depth });
    } else if (ch === '(') {
      tokens.push({ kind: '(', text: ch, start, depth });
      depth++;
    } else if (ch === ')') {
      depth--;
      if (depth < 0) return { problem: SKIP_PARENS };
      tokens.push({ kind: ')', text: ch, start, depth });
    } else if (ch === ',') {
      tokens.push({ kind: ',', text: ch, start, depth });
    } else if (SOQL_OPERATOR_CHAR.test(ch)) {
      tokens.push({ kind: 'operator', text: ch, start, depth });
    } else {
      return { problem: `a character SOQL does not use outside a string literal (${JSON.stringify(ch)})` };
    }
  }
  return depth === 0 ? { tokens } : { problem: SKIP_PARENS };
}

/**
 * Index just past the call that starts at `list[i]` (a function name followed by `(`), or the
 * reason it is refused. Arguments may be fields, literals and further row functions.
 */
function rowFunctionCallEnd(list, i) {
  if (!ROW_FUNCTIONS.has(list[i].text.toLowerCase())) {
    return `a select-list function not known to return one row per record: ${list[i].text}() (known: ${ROW_FUNCTION_NAMES})`;
  }
  for (let j = i + 2; j < list.length; j++) {
    const t = list[j];
    if (t.kind === ')') return j + 1;
    // GUARD(test: test/lib/data-delete.test.js::U125: a select list that is empty or not made of fields is refused, not): bare parentheses or operators mean this is not a field list
    if (t.kind === '(' || (t.kind === 'operator' && t.text !== '-' && t.text !== '+')) return SKIP_SELECT_LIST;
    if (t.kind === 'word' && list[j + 1]?.kind === '(') {
      const end = rowFunctionCallEnd(list, j);
      if (typeof end === 'string') return end;
      j = end - 1;
    }
  }
  return SKIP_SELECT_LIST;
}

/** Index just past the select-list item that starts at `list[i]`, or the reason it is refused. */
function selectItemEnd(list, i) {
  const t = list[i];
  if (!t) return SKIP_SELECT_LIST;
  if (t.kind === '(') {
    // GUARD(test: test/lib/data-delete.test.js::U164: a select list with a child subquery still deletes the parent object): a child subquery does not change which parent records match
    if (!isWord(list[i + 1], 'select')) return SKIP_SELECT_LIST;
    return list.findIndex((c, j) => j > i && c.kind === ')' && c.depth === t.depth) + 1;
  }
  if (t.kind !== 'word') return SKIP_SELECT_LIST;
  if (isWord(t, 'typeof')) {
    let j = i + 1;
    while (j < list.length && !isWord(list[j], 'end')) {
      if (list[j].kind !== 'word' && list[j].kind !== ',') return SKIP_SELECT_LIST;
      j++;
    }
    return j < list.length ? j + 1 : SKIP_SELECT_LIST;
  }
  if (list[i + 1]?.kind === '(') {
    const end = rowFunctionCallEnd(list, i);
    if (typeof end === 'string') return end;
    // GUARD(test: test/lib/data-delete.test.js::U125: select lists of fields, child subqueries, TYPEOF and row functions are): a function result may carry an alias
    return list[end]?.kind === 'word' && SOQL_NAME.test(list[end].text) ? end + 1 : end;
  }
  return SOQL_FIELD_PATH.test(t.text) ? i + 1 : SKIP_SELECT_LIST;
}

/**
 * Why a select list cannot be replaced by `Id`, or null when it can: it must be a
 * comma-separated list of field names, child subqueries, TYPEOF expressions and row functions.
 * An aggregate function is refused wherever it is called, also inside another function
 * (`FORMAT(SUM(Amount))`) or a child subquery.
 */
function selectListProblem(list) {
  for (let i = 0; i + 1 < list.length; i++) {
    if (list[i].kind === 'word' && list[i + 1].kind === '(' && AGGREGATE_FUNCTIONS.has(list[i].text.toLowerCase())) {
      return `an aggregate query: its select list calls ${list[i].text.toUpperCase()}(), which counts or groups records rather than selecting them, so it is not rewritten to delete every record its filter matches`;
    }
  }
  for (let i = 0; ;) {
    const end = selectItemEnd(list, i);
    if (typeof end === 'string') return end;
    if (end === list.length) return null;
    if (list[end].kind !== ',') return SKIP_SELECT_LIST;
    i = end + 1;
  }
}

/**
 * Why the tokens after `FROM <object>` are refused, or null: an optional alias, then nothing or
 * a clause keyword, and no GROUP BY, HAVING or second FROM outside parentheses.
 */
function fromClauseProblem(rest, object) {
  let i = 0;
  const as = isWord(rest[i], 'as');
  if (as) i++;
  const alias = rest[i]?.kind === 'word' && SOQL_NAME.test(rest[i].text) && !FROM_CLAUSE_KEYWORDS.has(rest[i].text.toLowerCase());
  if (alias) i++;
  const next = rest[i];
  if (next?.kind === ',') return SKIP_FROM_LIST;
  if ((as && !alias) || (next && !(next.kind === 'word' && FROM_CLAUSE_KEYWORDS.has(next.text.toLowerCase())))) {
    return `text after FROM ${object} that is not an alias or a clause (WHERE, ORDER BY, LIMIT, …)`;
  }
  for (let j = i; j < rest.length; j++) {
    if (rest[j].depth !== 0) continue;
    if (isWord(rest[j], 'having') || (isWord(rest[j], 'group') && isWord(rest[j + 1], 'by'))) return SKIP_GROUPED;
    if (isWord(rest[j], 'from')) return SKIP_SECOND_FROM;
  }
  return null;
}

/**
 * Plan the delete for one query: `{ idQuery, sobject }`, or `{ skip }` with the reason.
 *
 * `idQuery` is `SELECT Id` followed by the query's own text from its top-level FROM onward, so
 * filters, ORDER BY, LIMIT and OFFSET run exactly as written.
 */
function planDeleteQuery(query) {
  if (typeof query !== 'string') return { skip: SKIP_NOT_TEXT };
  if (CONTROL_CHAR.test(query)) return { skip: SKIP_CONTROL };
  const { tokens, problem } = lexSoql(query);
  if (problem) return { skip: problem };
  const from = tokens.findIndex((t) => t.depth === 0 && isWord(t, 'from'));
  const object = tokens[from + 1];
  if (!isWord(tokens[0], 'select') || from < 1 || object?.kind !== 'word' || !SOQL_NAME.test(object.text)) {
    return { skip: SKIP_NOT_SELECT };
  }
  const skip = selectListProblem(tokens.slice(1, from)) ?? fromClauseProblem(tokens.slice(from + 2), object.text);
  if (skip) return { skip };
  return { idQuery: `SELECT Id ${query.slice(tokens[from].start).trim()}`, sobject: object.text };
}

/**
 * Rewrite a data set query so it selects only `Id`, keeping everything from the
 * top-level FROM onward (filters, ORDER BY, LIMIT, OFFSET) as written.
 *
 * The select list is dropped because the Id file is all a delete needs, and
 * because Bulk API queries refuse child subqueries there. Returns null for a
 * query planDataSetDelete skips.
 */
export function buildIdQuery(soql) {
  return planDeleteQuery(soql).idQuery ?? null;
}

/**
 * Work out what a delete does with each of a data set's queries: the Id query it exports and
 * the object it deletes from, or the reason the query is skipped.
 *
 * The confirmation prompt and deleteDataSet both read this, so the object the prompt names is
 * the object that is deleted. (The first `FROM` of a tree-export query such as
 * `SELECT Id, (SELECT Id FROM Contacts) FROM Account` belongs to the child subquery.)
 *
 * A query is skipped unless it is a SELECT of records from one object: no aggregate function
 * anywhere in the select list, no select-list function outside ROW_FUNCTIONS, no top-level
 * GROUP BY or HAVING, no comment marker, and nothing this code cannot read the way the org would.
 */
export function planDataSetDelete(queries) {
  return queries.map((query) => {
    const { idQuery, sobject, skip } = planDeleteQuery(query);
    return skip ? { query, sobject: null, skip } : { query, idQuery, sobject };
  });
}

/** Build argv for `sf data export bulk`: the matching record Ids, as CSV, into `outputFile`. */
export function buildIdExportArgs(idQuery, orgAlias, outputFile, waitMinutes) {
  return [
    'data', 'export', 'bulk',
    '--query', idQuery,
    '--output-file', outputFile,
    '--result-format', 'csv',
    '--wait', String(waitMinutes),
    '--target-org', orgAlias,
    '--json',
  ];
}

/** Build argv for `sf data delete bulk`, which deletes the records whose Ids are in `file`. */
export function buildDeleteBulkArgs(sobject, orgAlias, file, waitMinutes) {
  return [
    'data', 'delete', 'bulk',
    '--sobject', sobject,
    '--file', file,
    '--wait', String(waitMinutes),
    '--target-org', orgAlias,
    '--json',
  ];
}

/** Read a count from an sf result field: a number, or null when sf did not report one. */
function count(v) {
  return Number.isInteger(v) && v >= 0 ? v : null;
}

/**
 * Bulk-delete the records targeted by a data set's queries.
 *
 * `sf data delete bulk` takes a CSV of record Ids (`--file`) and has no
 * `--query` flag, so each query runs in two steps: `sf data export bulk`
 * writes the Ids it matches to a temporary CSV, then `sf data delete bulk`
 * deletes those Ids. Both wait for their job, so the result is a finished
 * delete, not a queued one.
 *
 * Only what sf printed on stdout and parsed is trusted. An export without a
 * record count deletes nothing and is an error; a delete without record counts,
 * with rejected records, or that processed fewer records than the export matched,
 * is an error; a query that matched no records is ok with 0 deleted, because sf
 * said so. Queries planDataSetDelete cannot turn into an exact Id query
 * (aggregates, grouped queries, comments, non-SELECT text, …) are skipped.
 */
export async function deleteDataSet(config, setName, orgAlias) {
  const queries = await readQueries(config, setName);
  // GUARD(test: test/lib/data-delete.test.js::U125: still waits for both jobs when data.bulk.waitMinutes is): without a wait the delete result is unknown
  const waitMinutes = Math.max(1, Number(config.data?.bulk?.waitMinutes) || BULK_DEFAULT_WAIT_MINUTES);
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'sfdt-delete-'));
  const results = [];
  try {
    // GUARD(test: test/lib/data-runner.test.js::runs every query, including multiple for the same sObject): deduplicating by object leaves records of later queries behind
    for (const [n, step] of planDataSetDelete(queries).entries()) {
      if (step.skip) {
        // GUARD(test: test/lib/data-delete.test.js::U125: a skipped query is reported with its reason, and runs no sf command): the user confirmed the delete and must see what was not run
        results.push({ sobject: null, status: 'skipped', query: oneLine(step.query), reason: step.skip });
        continue;
      }
      results.push(await deleteMatching(step.sobject, step.idQuery, orgAlias, path.join(tmpDir, `ids-${n + 1}.csv`), waitMinutes));
    }
  } finally {
    await rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
  return { set: setName, org: orgAlias, sobjects: results };
}

async function deleteMatching(sobject, idQuery, orgAlias, idFile, waitMinutes) {
  const entry = { sobject };
  let deleting = false;
  try {
    const exported = await execa('sf', buildIdExportArgs(idQuery, orgAlias, idFile, waitMinutes));
    const matched = count(safeParse(exported.stdout)?.result?.totalSize);
    if (matched === null) {
      return { ...entry, status: 'error', error: 'sf data export bulk did not report how many records match; nothing was deleted.' };
    }
    entry.matched = matched;
    if (matched === 0) return { ...entry, status: 'ok', deleted: 0 };

    deleting = true;
    const removed = await execa('sf', buildDeleteBulkArgs(sobject, orgAlias, idFile, waitMinutes));
    const job = safeParse(removed.stdout)?.result?.jobInfo;
    const processed = count(job?.numberRecordsProcessed);
    const failed = count(job?.numberRecordsFailed);
    entry.jobId = job?.id ?? null;
    if (processed === null || failed === null) {
      return {
        ...entry,
        status: 'error',
        error: `sf data delete bulk did not report what it deleted${entry.jobId ? ` (job ${entry.jobId})` : ''}; check the job in Setup > Bulk Data Load Jobs.`,
      };
    }
    entry.deleted = processed - failed;
    entry.failed = failed;
    if (processed < matched) {
      return {
        ...entry,
        status: 'error',
        error: `sf data delete bulk processed ${processed} of the ${matched} records the export matched; check job ${entry.jobId ?? '<id>'} with \`sf data bulk results --job-id ${entry.jobId ?? '<id>'}\`.`,
      };
    }
    if (failed > 0) {
      return {
        ...entry,
        status: 'error',
        error: `${failed} record(s) were not deleted — see \`sf data bulk results --job-id ${entry.jobId ?? '<id>'}\`.`,
      };
    }
    return { ...entry, status: 'ok' };
  } catch (err) {
    // GUARD(test: test/lib/data-delete.test.js::is an error with sf's own message, and nothing is deleted): the execa message hides the reason that sf gives
    const sfErr = safeParse(err?.stdout) ?? safeParse(err?.stderr);
    const result = { ...entry, status: 'error', error: oneLine(sfErr?.message ?? err.message) };
    // GUARD(test: test/lib/data-delete.test.js::make the object an error that keeps the job id): rejected records make sf exit 1 with only a job id
    const jobId = deleting && typeof sfErr?.data?.jobId === 'string' ? sfErr.data.jobId : null;
    if (jobId) {
      result.jobId = jobId;
      result.error = `${result.error} See \`sf data bulk results --job-id ${jobId}\` for the records.`;
    }
    return result;
  }
}

function oneLine(s) {
  return String(s ?? '').replace(/[\r\n]+/g, ' ').slice(0, 300);
}

/** Load operations we support. `delete` stays on `data delete`, which owns the confirmation gate. */
export const BULK_OPERATIONS = ['insert', 'upsert'];

/** Default minutes to wait for a bulk job before reporting it as still running. */
export const BULK_DEFAULT_WAIT_MINUTES = 10;

/**
 * Split a CSV header line into column names (RFC 4180: comma-separated, optional
 * double quotes, `""` escapes a quote). Header row only — record rows are never
 * parsed, because nothing here needs to look at the data.
 */
export function parseCsvHeader(line) {
  const cols = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuotes) {
      if (ch !== '"') { cur += ch; continue; }
      if (line[i + 1] === '"') { cur += '"'; i++; continue; }
      inQuotes = false;
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      cols.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  cols.push(cur.trim());
  return cols;
}

/** Re-emit column names as a CSV header line, quoting only where required. */
export function formatCsvHeader(cols) {
  return cols
    .map((c) => (/[",\r\n]/.test(c) ? `"${String(c).replace(/"/g, '""')}"` : c))
    .join(',');
}

/**
 * Rewrite a CSV header line through a field map.
 *
 * Reports `unmatched` — map keys that matched no column — because a typo'd
 * mapping key is otherwise invisible: the load succeeds, the column keeps its
 * original name, and the field silently doesn't populate. That is exactly the
 * class of quiet data-loading failure this project refuses to ship.
 */
export function mapCsvHeader(line, fieldMap = {}) {
  const cols = parseCsvHeader(line);
  const seen = new Set();
  const mapped = cols.map((c) => {
    if (Object.hasOwn(fieldMap, c)) { seen.add(c); return fieldMap[c]; }
    return c;
  });
  const unmatched = Object.keys(fieldMap).filter((k) => !seen.has(k));
  return { line: formatCsvHeader(mapped), columns: mapped, renamed: seen.size, unmatched };
}

/**
 * Copy a CSV, rewriting only its header row through `fieldMap`.
 *
 * Streamed rather than read whole: Bulk API v2 exists precisely for files too
 * big to want in memory, and `fs.readFile` on a multi-hundred-MB CSV would
 * either balloon RSS or hit V8's max string length. Only the first line is ever
 * buffered.
 *
 * The destination is opened through `openFileContainedForWrite`, so it must physically sit
 * inside `root` (default: its own directory) and may not be a symlink. A data set arrives
 * with a clone, and a committed `.mapped -> ../../../.git` made this copy an overwrite of
 * `.git/config`.
 *
 * @param {object} [options]
 * @param {string} [options.root] Directory the destination must stay inside.
 */
export async function writeMappedCsv(srcPath, destPath, fieldMap, { root = path.dirname(destPath) } = {}) {
  const fd = await openFileContainedForWrite(root, destPath, { label: 'mapped CSV' });
  return new Promise((resolve, reject) => {
    const src = fs.createReadStream(srcPath, { encoding: 'utf8' });
    const out = fs.createWriteStream(null, { fd });
    let pending = '';
    let header = null;
    let settled = false;

    const fail = (err) => {
      if (settled) return;
      settled = true;
      src.destroy();
      out.destroy();
      reject(err);
    };

    src.on('data', (chunk) => {
      if (header) {
        if (!out.write(chunk)) src.pause();
        return;
      }
      pending += chunk;
      const nl = pending.indexOf('\n');
      if (nl === -1) {
        // A CSV header this long is not a header. Bail rather than buffer a
        // whole headerless file into memory.
        if (pending.length > 1_000_000) {
          fail(new Error(`${srcPath}: no header row found in the first 1 MB — is this a CSV?`));
        }
        return;
      }
      let line = pending.slice(0, nl);
      const rest = pending.slice(nl); // keeps the newline
      const carriage = line.endsWith('\r');
      if (carriage) line = line.slice(0, -1);
      header = mapCsvHeader(line, fieldMap);
      pending = '';
      if (!out.write(header.line + (carriage ? '\r' : '') + rest)) src.pause();
    });

    out.on('drain', () => src.resume());
    src.on('error', fail);
    out.on('error', fail);

    src.on('end', () => {
      // A file with no trailing newline at all is a header-only CSV: still valid
      // input (zero records), and the header must still be mapped.
      if (!header && pending.length > 0) {
        header = mapCsvHeader(pending, fieldMap);
        out.write(header.line);
      }
      out.end();
    });

    out.on('close', () => {
      if (settled) return;
      settled = true;
      resolve(header ?? { line: '', columns: [], renamed: 0, unmatched: Object.keys(fieldMap ?? {}) });
    });
  });
}

/**
 * Validate one bulk operation and resolve its CSV path inside the data set.
 *
 * The path check is a containment check, not a substring one: `file` comes from
 * a repo-committed JSON file, but a data set is exactly the kind of thing that
 * gets copied between projects, so `../../.ssh/id_rsa` must not resolve.
 */
export function resolveBulkOperation(op, setDir, setName, index) {
  const where = `bulk.json operation ${index} of data set "${setName}"`;
  const sobject = op?.sobject;
  if (typeof sobject !== 'string' || !/^[A-Za-z0-9_]+$/.test(sobject)) {
    throw new Error(`${where}: "sobject" must be an object API name.`);
  }
  const operation = op?.operation ?? 'insert';
  if (!BULK_OPERATIONS.includes(operation)) {
    throw new Error(
      `${where}: "operation" must be one of ${BULK_OPERATIONS.join(', ')} (got "${operation}"). ` +
      'Deletes go through `sfdt data delete`, which owns the confirmation gate.',
    );
  }
  if (operation === 'upsert' && (typeof op?.externalId !== 'string' || !op.externalId)) {
    throw new Error(`${where}: an upsert needs "externalId" — the field Salesforce matches on.`);
  }
  if (typeof op?.file !== 'string' || !op.file) {
    throw new Error(`${where}: "file" must name a CSV relative to the data set directory.`);
  }
  const filePath = path.resolve(setDir, op.file);
  const rel = path.relative(setDir, filePath);
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error(`${where}: "file" must stay inside the data set directory (got "${op.file}").`);
  }
  if (rel === '') {
    throw new Error(`${where}: "file" must name a CSV, not the data set directory itself (got "${op.file}").`);
  }
  const fieldMap = op?.fieldMap ?? {};
  if (typeof fieldMap !== 'object' || Array.isArray(fieldMap)) {
    throw new Error(`${where}: "fieldMap" must be an object of { csvColumn: FieldApiName }.`);
  }
  const hasQuery = op?.query !== undefined && op?.query !== null;
  if (hasQuery && (typeof op.query !== 'string' || !/^\s*select\s/i.test(op.query) || CONTROL_CHAR.test(op.query))) {
    throw new Error(`${where}: "query" must be a SOQL SELECT, the one \`sfdt data export\` writes to "file".`);
  }
  const query = hasQuery ? op.query.trim() : null;
  return { sobject, operation, externalId: op?.externalId ?? null, file: op.file, filePath, fieldMap, query };
}

/**
 * Read a data set's spec, discriminating tree-style from bulk-style.
 *
 * A set carrying both files is an error rather than a precedence rule: silently
 * picking one would make `sfdt data load` and `sfdt data import` operate on
 * different definitions of the same set name.
 */
export async function readDataSetSpec(config, setName) {
  const setDir = dataSetDir(config, setName);
  const bulkFile = path.join(setDir, 'bulk.json');
  const treeFile = path.join(setDir, 'queries.json');
  const [hasBulk, hasTree] = await Promise.all([fs.pathExists(bulkFile), fs.pathExists(treeFile)]);

  if (hasBulk && hasTree) {
    throw new Error(
      `Data set "${setName}" has both bulk.json and queries.json — keep one per set so ` +
      '`data load` and `data import` cannot disagree about what the set contains.',
    );
  }
  if (hasBulk) {
    const data = await fs.readJson(bulkFile).catch((err) => {
      throw new Error(`Data set "${setName}": ${bulkFile} is not valid JSON — ${err.message}`);
    });
    const ops = Array.isArray(data) ? data : data?.operations;
    if (!Array.isArray(ops) || ops.length === 0) {
      throw new Error(`Data set "${setName}" has no operations in bulk.json.`);
    }
    return { kind: 'bulk', setDir, operations: ops.map((op, i) => resolveBulkOperation(op, setDir, setName, i)) };
  }
  if (hasTree) {
    return { kind: 'tree', setDir, queries: await readQueries(config, setName) };
  }
  throw new Error(
    `Data set "${setName}" not found — expected ${treeFile} (tree) or ${bulkFile} (bulk).`,
  );
}

/** Build argv for `sf data export bulk`: the records of `query`, as CSV, into `outputFile`. */
export function buildBulkExportArgs(query, orgAlias, outputFile, waitMinutes) {
  return [
    'data', 'export', 'bulk',
    '--query', query,
    '--output-file', outputFile,
    '--result-format', 'csv',
    '--wait', String(waitMinutes),
    '--target-org', orgAlias,
    '--json',
  ];
}

/**
 * Run one export with the place it goes to: the operation's file, and the
 * `.partial` beside it that sf writes. sf opens the path itself and follows
 * links, so both are shown to be plain files in a real folder of the set before
 * sf gets the path. Whatever `run` leaves of the `.partial` is removed.
 */
async function withBulkExportTargets(setDir, op, run) {
  const label = `"file" of the ${op.sobject} operation (${op.file})`;
  assertOwnFile(op.filePath);
  await ensureDirContained(setDir, path.dirname(op.filePath), { label });
  const dest = path.join(await fs.realpath(path.dirname(op.filePath)), path.basename(op.filePath));
  const partial = `${dest}.partial`;
  for (const file of [dest, partial]) {
    const stat = await fs.lstat(file).catch(() => null);
    if (stat?.isSymbolicLink()) throw new Error(`Invalid ${label}: symlinks are not allowed`);
    if (stat && !stat.isFile()) throw new Error(`Invalid ${label}: ${file} is not a file`);
  }
  await fs.remove(partial);
  try {
    return await run({ dest, partial });
  } finally {
    await fs.remove(partial).catch(() => {});
  }
}

const WAIT_ENDED = /Polling timed out after \d+ms\. Job Id = ([A-Za-z0-9]{15,18})\b/;

async function bulkExportOperation(op, setDir, orgAlias, waitMinutes) {
  const entry = { sobject: op.sobject, file: op.file };
  const unfinished = (jobId, advice) => ({
    ...entry,
    status: 'error',
    jobId,
    error: `The export did not finish within ${waitMinutes} minute(s): job ${jobId} was still running, and ${op.file} was not written. ${advice}`,
  });
  try {
    return await withBulkExportTargets(setDir, op, async ({ dest, partial }) => {
      const out = await execa('sf', buildBulkExportArgs(op.query, orgAlias, partial, waitMinutes));
      const result = safeParse(out.stdout)?.result;
      const records = count(result?.totalSize);
      if (records === null && typeof result?.jobId === 'string' && result.jobId) {
        // GUARD(test: test/lib/data-export-bulk.test.js::U127: an export that sf queued instead of waiting for is an error that names the job, and the earlier file stays as it was): sf exits 0 with only a job id when it does not wait
        return unfinished(
          result.jobId,
          `Run the export again with a longer --wait, or get the records of this job with \`sf data export resume --job-id ${result.jobId}\`, which writes them to ${op.file}.partial.`,
        );
      }
      if (records === null) {
        return { ...entry, status: 'error', error: `sf data export bulk did not report how many records it wrote; ${op.file} was not written.` };
      }
      const written = await fs.lstat(partial).catch(() => null);
      if (!written?.isFile()) {
        return { ...entry, status: 'error', error: `sf data export bulk reported ${records} record(s) and wrote no file; ${op.file} was not written.` };
      }
      await fs.rename(partial, dest);
      return { ...entry, status: 'ok', records, outputFile: op.filePath };
    });
  } catch (err) {
    const sfErr = safeParse(err?.stdout) ?? safeParse(err?.stderr);
    const waitEnded = WAIT_ENDED.exec(sfErr?.message ?? '');
    // GUARD(test: test/lib/data-export-bulk.test.js::U127: an export whose wait ends before the job does is an error that names the job, and the earlier file stays as it was): sf keeps no record of a job it waited for, so resume cannot fetch it
    if (waitEnded) return unfinished(waitEnded[1], 'Run the export again with a longer --wait.');
    return { ...entry, status: 'error', error: oneLine(sfErr?.message ?? err.message) };
  }
}

/**
 * Export every operation of a bulk data set that has a `query` into its CSV.
 *
 * sf writes to `<file>.partial`, which takes the place of the file only after
 * sf reported how many records it wrote. An export that failed, or that sf
 * stopped waiting for, leaves the file of an earlier export as it was and no
 * `.partial`. As in `bulkLoadDataSet`, a failing operation is recorded and the
 * rest still run; the caller decides what a partial export means.
 */
async function bulkExportDataSet(config, setName, orgAlias, options = {}) {
  const spec = await readDataSetSpec(config, setName);
  if (!spec.operations.some((op) => op.query)) {
    throw new Error(
      `Data set "${setName}" has no "query" in bulk.json, so there is nothing to export. ` +
      'Add the SOQL to an operation, for example { "sobject": "Account", "file": "accounts.csv", "query": "SELECT Name FROM Account" }.',
    );
  }
  if (String(orgAlias).startsWith('-')) throw new Error(`The org alias must not start with "-" (got "${orgAlias}").`);
  // GUARD(test: test/lib/data-export-bulk.test.js::U127: waits data.bulk.waitMinutes, an explicit wait wins, and a wait of 0 becomes the default): without a wait sf returns a job id and writes no file
  const minutes = (value) => (Number.isInteger(value) && value > 0 ? value : null);
  const waitMinutes = minutes(options.waitMinutes) ?? minutes(config.data?.bulk?.waitMinutes) ?? BULK_DEFAULT_WAIT_MINUTES;
  const operations = [];
  for (const op of spec.operations) {
    operations.push(
      op.query
        ? await bulkExportOperation(op, spec.setDir, orgAlias, waitMinutes)
        : { sobject: op.sobject, file: op.file, status: 'skipped', reason: 'no "query" in bulk.json for this operation' },
    );
  }
  return { set: setName, org: orgAlias, kind: 'bulk', waitMinutes, operations, errorCount: operations.filter((o) => o.status === 'error').length };
}

/** Build argv for `sf data import bulk` (insert). */
export function buildImportBulkArgs(op, orgAlias, filePath, options = {}) {
  const args = [
    'data', 'import', 'bulk',
    '--file', filePath,
    '--sobject', op.sobject,
    '--target-org', orgAlias,
    '--json',
  ];
  // GUARD(test: test/lib/data-load-async.test.js::U126: the argv builders omit --wait instead of passing --async): sf has no --async flag (plugin-data 5.1.32), leaving out --wait is how it queues a job
  if (!options.async) args.push('--wait', String(options.waitMinutes ?? BULK_DEFAULT_WAIT_MINUTES));
  if (options.lineEnding) args.push('--line-ending', options.lineEnding);
  return args;
}

/** Build argv for `sf data upsert bulk` (match on an external id). */
export function buildUpsertBulkArgs(op, orgAlias, filePath, options = {}) {
  const args = [
    'data', 'upsert', 'bulk',
    '--file', filePath,
    '--sobject', op.sobject,
    '--external-id', op.externalId,
    '--target-org', orgAlias,
    '--json',
  ];
  // GUARD(test: test/lib/data-load-async.test.js::U126: the argv builders omit --wait instead of passing --async): sf has no --async flag (plugin-data 5.1.32), leaving out --wait is how it queues a job
  if (!options.async) args.push('--wait', String(options.waitMinutes ?? BULK_DEFAULT_WAIT_MINUTES));
  if (options.lineEnding) args.push('--line-ending', options.lineEnding);
  return args;
}

/**
 * Pull the job id and row counts out of an `sf data import|upsert bulk --json` envelope.
 *
 * The two commands reply in different shapes (plugin-data 5.1.32): `import bulk` returns
 * `{ jobId, … }`, while `upsert bulk` returns `{ jobInfo, records }`, so its job id is
 * `result.jobInfo.id`.
 */
export function summariseBulkResult(parsed) {
  const r = parsed?.result ?? {};
  const num = (v) => (typeof v === 'number' ? v : Number.isFinite(Number(v)) ? Number(v) : null);
  return {
    jobId: r.jobId ?? r.jobInfo?.id ?? r.id ?? null,
    processed: num(r.numberRecordsProcessed ?? r.recordsProcessed),
    failed: num(r.numberRecordsFailed ?? r.recordsFailed),
  };
}

/**
 * Run every operation in a bulk data set.
 *
 * Operations run in declaration order and NOT concurrently: a bulk spec's order
 * is usually a dependency order (parents before children), and Bulk API v2 jobs
 * are already parallel server-side, so racing them here would buy nothing and
 * break the one ordering guarantee the format offers.
 *
 * A failing operation is recorded and the run continues, matching deleteDataSet
 * — the caller decides what a partial load means. `failed > 0` on a job that
 * otherwise succeeded is reported as 'error' too: Salesforce exits 0 for a job
 * that processed rows and rejected some of them, and calling that "ok" is how a
 * half-loaded data set gets mistaken for a clean one.
 */
export async function bulkLoadDataSet(config, setName, orgAlias, options = {}) {
  const spec = await readDataSetSpec(config, setName);
  if (spec.kind !== 'bulk') {
    throw new Error(
      `Data set "${setName}" is a tree data set (queries.json) — use \`sfdt data import ${setName}\`. ` +
      '`data load` reads bulk.json.',
    );
  }

  const waitMinutes = options.waitMinutes ?? config.data?.bulk?.waitMinutes ?? BULK_DEFAULT_WAIT_MINUTES;
  const lineEnding = options.lineEnding ?? config.data?.bulk?.lineEnding ?? null;
  const runOpts = { waitMinutes, lineEnding, async: !!options.async };

  const operations = [];
  for (const op of spec.operations) {
    const entry = { sobject: op.sobject, operation: op.operation, file: op.file, status: 'ok' };
    try {
      // GUARD(test: test/lib/data-runner-bulk.test.js::refuses a source CSV that links out of the data set instead of uploading it): sf follows links, so a committed link could upload a private file
      await resolveForExternalRead(spec.setDir, path.relative(spec.setDir, op.filePath), 'file').catch((err) => {
        throw err.code === 'ENOENT' ? new Error(`CSV not found: ${op.filePath}`) : err;
      });

      let loadPath = op.filePath;
      if (Object.keys(op.fieldMap).length > 0) {
        const mappedDir = path.join(spec.setDir, '.mapped');
        await fs.ensureDir(mappedDir);
        loadPath = path.join(mappedDir, path.basename(op.file));
        const header = await writeMappedCsv(op.filePath, loadPath, op.fieldMap, { root: spec.setDir });
        entry.mappedFile = loadPath;
        entry.renamedColumns = header.renamed;
        if (header.unmatched.length > 0) {
          // GUARD(test: test/lib/data-runner-bulk.test.js::surfaces fieldMap keys that matched no column): a mistyped fieldMap key would go unnoticed
          entry.unmatchedFieldMapKeys = header.unmatched;
        }
      }

      const args = op.operation === 'upsert'
        ? buildUpsertBulkArgs(op, orgAlias, loadPath, runOpts)
        : buildImportBulkArgs(op, orgAlias, loadPath, runOpts);

      const result = await execa('sf', args);
      const summary = summariseBulkResult(safeParse(result.stdout));
      Object.assign(entry, summary);
      if (runOpts.async) {
        // GUARD(test: test/lib/data-load-async.test.js::U126: a queued job whose id sf did not print is an error, not queued): the job id is the only way to follow a queued job
        if (!summary.jobId) {
          entry.status = 'error';
          entry.error = 'sf did not print a job id for the queued job; check Setup > Bulk Data Load Jobs.';
        } else {
          entry.status = 'queued';
          entry.resume = `sf data ${op.operation === 'upsert' ? 'upsert' : 'import'} resume --job-id ${summary.jobId}`;
        }
      } else if (summary.failed > 0) {
        entry.status = 'error';
        entry.error = `${summary.failed} record(s) rejected by Salesforce — retrieve the job's failed-results file with \`sf data bulk results --job-id ${summary.jobId ?? '<id>'}\`.`;
      }
    } catch (err) {
      const sfMsg = safeParse(err?.stdout)?.message ?? safeParse(err?.stderr)?.message;
      entry.status = 'error';
      entry.error = oneLine(sfMsg ?? err.message);
    }
    operations.push(entry);
  }

  return { set: setName, org: orgAlias, kind: 'bulk', waitMinutes, operations };
}
