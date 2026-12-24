import fs from 'node:fs';
import { execa } from 'execa';
import { query, safeParse, toSoqlDate } from './org-query.js';
import { defaultRestApiVersion } from './api-version-default.js';

/**
 * API Total Usage event log files (EventLogFile, EventType 'ApiTotalUsage'):
 * download one, read its API_VERSION column, and band the versions Salesforce
 * has retired or deprecated.
 *
 * Salesforce facts this relies on (checked 2026-12):
 * - The log lists one row per SOAP, REST and Bulk API call; Salesforce's own
 *   advice for finding calls on retired versions is to read "API Total Usage
 *   events with API_VERSION of 30 and below" (Help article 000389618).
 * - API 7.0-20.0 retired in Summer '22 and 21.0-30.0 in Summer '25: calls fail
 *   (REST 410, SOAP 500, Bulk 400).
 * - API 31.0-40.0 is deprecated in Summer '27 and its calls fail from Summer '28
 *   (Salesforce Developers blog, Winter '27 developer guide).
 * - Without the Event Monitoring add-on an org keeps one day of these logs, and
 *   none until "Generate Event Log Files" is turned on in Setup, Event Monitoring
 *   Settings (Help article 000396295). With the add-on the default is 30 days.
 * - Reading EventLogFile takes the View Event Log Files and API Enabled user
 *   permissions (EventLogFile, Object Reference).
 */

export const RETIRED_MAX = 30;
export const DEPRECATED_MAX = 40;

const MAX_ROW_CHARS = 8 * 1024 * 1024;

/**
 * RFC 4180 CSV, fed in chunks of any size (quoted fields, `""` escapes, newlines
 * inside quotes, CRLF or LF). Holds one row at a time: `onRow` gets each row as
 * an array, and a trailing newline adds no empty row. A row that grows past
 * `maxRowChars` (an unclosed quote) throws instead of filling memory.
 */
class CsvReader {
  constructor(onRow, { maxRowChars = MAX_ROW_CHARS } = {}) {
    this.onRow = onRow;
    this.maxRowChars = maxRowChars;
    this.row = [];
    this.cur = '';
    this.size = 0;
    this.inQuotes = false;
    this.afterQuote = false; // the last character closed a quote, unless another quote follows
    this.afterCr = false; // the last character was a CR that ended a row
  }

  #endField() {
    this.row.push(this.cur);
    this.cur = '';
  }

  #endRow() {
    this.#endField();
    const row = this.row;
    this.row = [];
    this.size = 0;
    this.onRow(row);
  }

  push(text) {
    let i = 0;
    while (i < text.length) {
      if (this.inQuotes) {
        const end = text.indexOf('"', i);
        const part = text.slice(i, end < 0 ? text.length : end);
        this.cur += part;
        this.size += part.length;
        if (this.size > this.maxRowChars) throw new Error(`a row longer than ${this.maxRowChars} characters (an unclosed quote?)`);
        if (end < 0) return;
        this.inQuotes = false;
        this.afterQuote = true;
        i = end + 1;
        continue;
      }
      const ch = text[i++];
      if (this.afterCr) {
        this.afterCr = false;
        if (ch === '\n') continue;
      }
      if (ch === '"') {
        if (this.afterQuote) this.cur += '"';
        this.inQuotes = true;
        this.afterQuote = false;
        continue;
      }
      this.afterQuote = false;
      if (ch === ',') this.#endField();
      else if (ch === '\n' || ch === '\r') {
        this.afterCr = ch === '\r';
        this.#endRow();
      } else {
        this.cur += ch;
        if (++this.size > this.maxRowChars) throw new Error(`a row longer than ${this.maxRowChars} characters`);
      }
    }
  }

  /** @returns {{ unterminated: boolean }} true when the text ended inside a quoted field. */
  end() {
    const unterminated = this.inQuotes;
    if (this.cur !== '' || this.row.length) this.#endRow();
    return { unterminated };
  }
}

/** Parse a CSV text held in memory. Returns an array of rows. */
export function parseCsv(text) {
  const rows = [];
  const reader = new CsvReader((r) => rows.push(r), { maxRowChars: Infinity });
  reader.push(String(text ?? ''));
  reader.end();
  return rows;
}

/**
 * Read a CSV file row by row, one chunk in memory at a time.
 *
 * @param {string} file
 * @param {(row: string[]) => void} onRow
 * @returns {Promise<{ unterminated: boolean }>}
 */
export async function readCsvRows(file, onRow, { highWaterMark = 256 * 1024, maxRowChars } = {}) {
  const reader = new CsvReader(onRow, { maxRowChars });
  let first = true;
  for await (const chunk of fs.createReadStream(file, { encoding: 'utf8', highWaterMark })) {
    reader.push(first ? chunk.replace(/^\uFEFF/, '') : chunk);
    if (chunk) first = false;
  }
  return reader.end();
}

/** The UTC day (`YYYY-MM-DD`) of a time. */
export const utcDay = (d) => new Date(d).toISOString().slice(0, 10);

/** The UTC day of an EventLogFile LogDate ("2026-12-17T00:00:00.000+0000"), or null when it cannot be read. */
export function logDateDay(logDate) {
  if (typeof logDate !== 'string' || !logDate.trim()) return null;
  const ms = Date.parse(logDate.trim().replace(/([+-]\d{2})(\d{2})$/, '$1:$2'));
  return Number.isFinite(ms) ? utcDay(ms) : null;
}

/** The `days` whole UTC days before the day of `now`, oldest first. */
export function wholeDaysBefore(days, now = Date.now()) {
  const today = Date.parse(`${utcDay(now)}T00:00:00Z`);
  return Array.from({ length: days }, (_, i) => utcDay(today - (days - i) * 86_400_000));
}

/**
 * How much event-log history was there, next to what was asked for.
 *
 * @param {string[]} windowDays - The days asked for, oldest first.
 * @param {object} seen
 * @param {Set<string>|null} seen.loggedDays - Days a log exists for; null when the logs could not be listed.
 * @param {Set<string>} [seen.readDays] - Days with a log that was read.
 * @param {boolean} [seen.listComplete] - False when the list of logs was cut or a
 *   log has no readable date: then a day without a log may well have one.
 * @param {boolean} [seen.allRead] - False when a log that exists was not read.
 * @returns {{ requested: object, available: object|null, daysRead: number, daysWithoutLog: string[]|null, complete: boolean }}
 */
export function logHistory(windowDays, { loggedDays, readDays = new Set(), listComplete = true, allRead = true }) {
  const logged = loggedDays ? windowDays.filter((d) => loggedDays.has(d)) : null;
  const daysRead = windowDays.filter((d) => readDays.has(d)).length;
  return {
    requested: { days: windowDays.length, from: windowDays[0], to: windowDays.at(-1) },
    available: logged && {
      daysWithLog: logged.length,
      oldestLogDate: logged[0] ?? null,
      newestLogDate: logged.at(-1) ?? null,
    },
    daysRead,
    daysWithoutLog: logged && listComplete ? windowDays.filter((d) => !loggedDays.has(d)) : null,
    complete: Boolean(logged) && listComplete && allRead && daysRead === windowDays.length,
  };
}

/** One sentence part for a summary: what history was there, of what was asked for. */
export function logHistoryText({ requested, available }) {
  let there = 'unknown';
  if (available) {
    there = available.daysWithLog
      ? `${available.oldestLogDate} to ${available.newestLogDate} (${available.daysWithLog} day(s))`
      : 'none';
  }
  return `log history available: ${there}, of the ${requested.days} days asked for (${requested.from} to ${requested.to})`;
}

/** 'retired' for 30.0 and below, 'deprecated' for 31.0-40.0, otherwise null. */
export function apiVersionBand(version) {
  const n = Number.parseFloat(version);
  if (!Number.isFinite(n) || n <= 0) return null;
  if (n <= RETIRED_MAX) return 'retired';
  if (n <= DEPRECATED_MAX) return 'deprecated';
  return null;
}

/** "29" and "29.0" are the same version; keep one spelling. */
export function normalizeVersion(raw) {
  const n = Number.parseFloat(raw);
  return Number.isFinite(n) ? n.toFixed(1) : null;
}

/**
 * Count the calls in one API Total Usage CSV by API_VERSION.
 *
 * @returns {{ hasVersionColumn: boolean, total: number, byVersion: Map<string, number> }}
 *   `byVersion` keys are normalised versions ("29.0"); rows with a blank or
 *   unreadable version are counted in `total` only.
 */
export function countCallsByApiVersion(csv) {
  const [header, ...rows] = parseCsv(csv);
  const col = (header ?? []).findIndex((h) => h.replace(/^\uFEFF/, '').trim().toUpperCase() === 'API_VERSION');
  const byVersion = new Map();
  let total = 0;
  if (col < 0) return { hasVersionColumn: false, total: 0, byVersion };
  for (const r of rows) {
    if (r.length === 1 && r[0] === '') continue;
    total++;
    const v = normalizeVersion(r[col]);
    if (v) byVersion.set(v, (byVersion.get(v) ?? 0) + 1);
  }
  return { hasVersionColumn: true, total, byVersion };
}

function isHtml(res) {
  const headers = res.headers && typeof res.headers === 'object' ? res.headers : {};
  const type = Object.entries(headers).find(([k]) => k.toLowerCase() === 'content-type')?.[1];
  if (typeof type === 'string' && /text\/html/i.test(type)) return true;
  return /^\s*<(!doctype|html|head|body)\b/i.test(res.body);
}

/**
 * List the event log files of one type for the whole UTC days given, newest
 * first. Daily logs only; an org with none (hourly logging, or no Interval)
 * falls back to the logs of any interval. A log dated before the window is never
 * returned: an org can hold sample logs that are years old (seen: 2021-11-15).
 * Throws when the query fails (code `SFDT_QUERY_UNREADABLE` when its output could
 * not be read).
 *
 * @returns {Promise<{ logs: object[], limitReached: boolean, loggedDays: Set<string>, undated: string[] }>}
 *   Each log is the row plus `day` (its UTC day, or null when LogDate cannot be read).
 */
export async function listEventLogs(orgAlias, eventType, windowDays, { limit, queryFn = query } = {}) {
  const base =
    `SELECT Id, LogDate, Interval, LogFileLength FROM EventLogFile ` +
    `WHERE EventType = '${eventType}' AND LogDate >= ${toSoqlDate(`${windowDays[0]}T00:00:00Z`)}`;
  const order = ` ORDER BY LogDate DESC LIMIT ${limit}`;
  const list = async (soql) => (await queryFn(orgAlias, soql, { strict: true }))
    .map((r) => ({ ...r, day: logDateDay(r.LogDate) }))
    .filter((r) => !r.day || r.day >= windowDays[0]);
  let rows = await list(`${base} AND Interval = 'Daily'${order}`);
  const daily = rows.length > 0;
  if (!daily) rows = await list(`${base}${order}`);
  const logs = daily ? rows.filter((r) => !r.Interval || r.Interval === 'Daily') : rows;
  return {
    logs,
    limitReached: rows.length >= limit,
    loggedDays: new Set(logs.map((l) => l.day).filter(Boolean)),
    undated: logs.filter((l) => !l.day).map((l) => l.Id),
  };
}

/**
 * What `sf api request rest --stream-to-file` saved, when it is not a log. The
 * command exits 0 and saves the body whatever the HTTP status was (read in the
 * installed CLI, 2.161.16), so an error body or a login page can sit in the file.
 */
function savedBodyProblem(file) {
  const fd = fs.openSync(file, 'r');
  let head;
  try {
    const buf = Buffer.alloc(64 * 1024);
    head = buf.toString('utf8', 0, fs.readSync(fd, buf, 0, buf.length, 0)).replace(/^\uFEFF/, '').trimStart();
  } finally {
    fs.closeSync(fd);
  }
  if (!head) return 'an empty file came back instead of the log';
  if (head.startsWith('<')) return 'an HTML page came back instead of the log';
  if (head.startsWith('[') || head.startsWith('{')) {
    const body = safeParse(head);
    const message = (Array.isArray(body) ? body[0] : body)?.message;
    return `Salesforce answered with an error instead of the log${message ? `: ${String(message).split('\n')[0]}` : ''}`;
  }
  return null;
}

/**
 * Download one EventLogFile's CSV through `sf api request rest --json` (a core
 * command; it reuses the org session sf already holds). The JSON envelope is
 * `{ status, result: { statusCode, headers, body } }`; a CSV body arrives as the
 * raw string. Never throws: a failure comes back as `{ error }`.
 *
 * With `toFile` the body goes to that file instead (`--stream-to-file`), so a
 * large log is never held in memory; the caller deletes the file.
 *
 * @returns {Promise<{ csv: string } | { file: string } | { error: string }>}
 */
export async function downloadEventLogFile(orgAlias, logId, { apiVersion = defaultRestApiVersion(), toFile, timeoutMs = toFile ? 1_800_000 : 120_000 } = {}) {
  const url = `/services/data/${apiVersion}/sobjects/EventLogFile/${logId}/LogFile`;
  let run;
  try {
    const stream = toFile ? ['--stream-to-file', toFile] : [];
    run = await execa('sf', ['api', 'request', 'rest', url, '--target-org', orgAlias, ...stream, '--json'], {
      reject: false,
      timeout: timeoutMs,
      env: { ...process.env, NO_COLOR: '1', FORCE_COLOR: '0' },
    });
  } catch (err) {
    return { error: err?.shortMessage || err?.message || 'sf api request rest failed' };
  }
  const env = safeParse(run?.stdout) ?? safeParse(run?.stderr);
  const res = env?.result;
  if (toFile && run?.exitCode === 0) {
    if (!fs.existsSync(toFile)) return { error: 'sf api request rest saved no file' };
    const problem = savedBodyProblem(toFile);
    return problem ? { error: problem } : { file: toFile };
  }
  if (!toFile && res && typeof res.statusCode === 'number') {
    if (res.statusCode >= 400) {
      const detail = Array.isArray(res.body) ? res.body[0]?.message : typeof res.body === 'string' ? res.body : res.body?.message;
      return { error: `HTTP ${res.statusCode}${detail ? `: ${String(detail).split('\n')[0]}` : ''}` };
    }
    // A redirect (to a login page, for example) is not the log; neither is an
    // HTML page with status 200. Say so; never read either as a CSV.
    if (res.statusCode >= 300) {
      return { error: `HTTP ${res.statusCode} redirect instead of the log` };
    }
    if (typeof res.body === 'string') {
      if (isHtml(res)) return { error: 'an HTML page came back instead of the log' };
      return { csv: res.body };
    }
    return { error: `unexpected response body (${typeof res.body})` };
  }
  const message = env?.message ?? run?.shortMessage ?? `sf exited ${run?.exitCode}`;
  return { error: String(message).replace(/\s+/g, ' ').trim() };
}
