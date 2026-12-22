import { execa } from 'execa';
import { safeParse } from './org-query.js';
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
 */

export const RETIRED_MAX = 30;
export const DEPRECATED_MAX = 40;

/**
 * Parse RFC 4180 CSV (quoted fields, `""` escapes, newlines inside quotes, CRLF
 * or LF). Returns an array of rows; a trailing newline adds no empty row.
 */
export function parseCsv(text) {
  const rows = [];
  let row = [];
  let cur = '';
  let inQuotes = false;
  const src = String(text ?? '');
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (inQuotes) {
      if (ch !== '"') { cur += ch; continue; }
      if (src[i + 1] === '"') { cur += '"'; i++; continue; }
      inQuotes = false;
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(cur);
      cur = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i++;
      row.push(cur);
      rows.push(row);
      row = [];
      cur = '';
    } else {
      cur += ch;
    }
  }
  if (cur !== '' || row.length) {
    row.push(cur);
    rows.push(row);
  }
  return rows;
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
function normalizeVersion(raw) {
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
 * Download one EventLogFile's CSV through `sf api request rest --json` (a core
 * command; it reuses the org session sf already holds). The JSON envelope is
 * `{ status, result: { statusCode, headers, body } }`; a CSV body arrives as the
 * raw string. Never throws: a failure comes back as `{ error }`.
 *
 * @returns {Promise<{ csv: string } | { error: string }>}
 */
export async function downloadEventLogFile(orgAlias, logId, { apiVersion = defaultRestApiVersion(), timeoutMs = 120_000 } = {}) {
  const url = `/services/data/${apiVersion}/sobjects/EventLogFile/${logId}/LogFile`;
  let run;
  try {
    run = await execa('sf', ['api', 'request', 'rest', url, '--target-org', orgAlias, '--json'], {
      reject: false,
      timeout: timeoutMs,
      env: { ...process.env, NO_COLOR: '1', FORCE_COLOR: '0' },
    });
  } catch (err) {
    return { error: err?.shortMessage || err?.message || 'sf api request rest failed' };
  }
  const env = safeParse(run?.stdout) ?? safeParse(run?.stderr);
  const res = env?.result;
  if (res && typeof res.statusCode === 'number') {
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
