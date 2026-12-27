import { z } from 'zod';
import { detectContext, CONTEXTS } from '../lib/context-detector.js';
import type { Feature } from '../lib/feature-registry.js';
import {
  getSalesforceApi,
  type QueryEnvelope,
  type SalesforceApiClient,
} from '../lib/salesforce-api.js';
import {
  getDescribeCache,
  DescribeCache,
  type ApiMode,
  type FieldDescribe,
  type SObjectDescribe,
} from '../lib/describe-cache.js';
import { isFeatureEnabled, loadSettings, registerSettingsShape } from '../lib/settings.js';
import { recordActivity } from '../lib/activity-log.js';
import { showToast } from '../ui/toast.js';
import { presentView, type ViewHandle } from '../ui/present-view.js';
import { openMenu, type MenuAction } from '../ui/menu.js';
import { clearSfError, renderSfError, setSfError } from '../ui/panels.js';
import { button, setLabel, toolbar } from '../lib/ui-controls.js';
import { createHistory } from '../lib/history.js';
import { copyToClipboard } from '../ui/clipboard.js';
import { createCodeEditor, SOQL_KEYWORDS } from '../lib/code-editor.js';
import { isRecordId } from '../lib/salesforce-id.js';
import { triggerDownload, triggerDownloadBlob } from '../lib/download.js';
import { confirmDialog } from '../ui/confirm-dialog.js';
import { createBridgeClient, LONG_RUNNING_TIMEOUT_MS, getBridgeData } from '../lib/sfdt-bridge.js';
import type { SfdtRequest, SfdtResponse } from '@sfdt/flow-core/bridge-contract';
import {
  SOQL_NL_GENERATE_ID,
  PROMPT_DISCLOSURE,
  UNAVAILABLE_GUIDANCE,
  generateSoql,
  parseObjectList,
  recordValueLeak,
  type AskAiResult,
} from './soql-nl-generate.js';
import {
  SOQL_BULK_DELETE_ID,
  REJECTION_MESSAGES,
  backupCsvCoversPlan,
  backupFilename,
  buildDeleteEndpoint,
  confirmPhrase,
  describePlan,
  formatBulkDeleteReport,
  planBulkDelete,
  rowRecordId,
  runBulkDelete,
  type BulkDeleteOutcome,
  type BulkDeletePlan,
} from './soql-bulk-delete.js';

const SOQL_RUNNER_SETTINGS_SCHEMA = z.object({
  defaultApi: z.enum(['rest', 'tooling']).default('rest'),
  historyEnabled: z.boolean().default(true),
});

registerSettingsShape('soql-runner', SOQL_RUNNER_SETTINGS_SCHEMA);

const HISTORY_STORAGE_KEY = 'soqlRunner.history';
const HISTORY_CAP = 20;
const PAGE_CAP = 10;

/**
 * Which query language the editor is in. SOQL is `SELECT … FROM …` against one
 * object; SOSL is `FIND {term} …`, a text search that returns rows from many
 * objects at once (hence the per-object result grouping).
 */
export type QueryLang = 'soql' | 'sosl';

/**
 * Is this query text SOSL? A query whose first keyword is FIND is SOSL —
 * the same rule the CLI uses (`validateLocal()` in `src/lib/soql-runner.js`
 * sets `kind: 'sosl'` on `/^find\b/i`) and the same rule the GUI console uses
 * to route a query to the SOSL endpoint (`isSosl` in
 * `gui/src/pages/SoqlConsole.jsx`). Semantics stay identical across the three
 * surfaces; only the transport differs (the extension goes through the
 * worker-proxied REST Search resource, never the CLI).
 */
export function isSoslQuery(text: string | null | undefined): boolean {
  return /^\s*find\b/i.test(text ?? '');
}

/** The language a query text is written in — the auto-detect half of the toggle. */
export function detectQueryLang(text: string | null | undefined): QueryLang {
  return isSoslQuery(text) ? 'sosl' : 'soql';
}

/** One returned sObject's slice of a SOSL result set. */
export interface SoslGroup {
  sobject: string;
  records: Array<Record<string, unknown>>;
}

/** Bucket for search rows whose `attributes.type` is missing or unusable. */
const UNKNOWN_SOBJECT = 'Unknown';

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * The rows of a REST Search reply. The documented shape is
 * `{ searchRecords: [...] }`; a bare array is accepted too so a caller holding
 * an already-unwrapped list can reuse the grouping. Anything else — an error
 * body, `null`, a reply with no `searchRecords` — yields zero rows rather than
 * a throw, so a malformed response renders as "no matches" and never as a
 * fabricated row.
 */
export function searchRecordsFrom(raw: unknown): Array<Record<string, unknown>> {
  if (Array.isArray(raw)) return raw.filter(isPlainRecord);
  if (isPlainRecord(raw) && Array.isArray(raw.searchRecords)) {
    return raw.searchRecords.filter(isPlainRecord);
  }
  return [];
}

/**
 * Map a REST Search reply to one group per returned sObject, in the order the
 * objects first appear in the response (Salesforce returns the RETURNING
 * clause's objects in order). Each row keeps its fields but drops the
 * Salesforce `attributes` envelope, so a group's records are exactly the shape
 * the shared CSV/TSV/JSON serialisers already take for SOQL rows.
 *
 * An empty (or unusable) response yields NO groups — never a group with an
 * empty record list, so the UI can't present a fabricated object heading.
 */
export function groupSearchRecords(raw: unknown): SoslGroup[] {
  const groups: SoslGroup[] = [];
  const byName = new Map<string, SoslGroup>();
  for (const record of searchRecordsFrom(raw)) {
    const attributes = record.attributes;
    const type =
      isPlainRecord(attributes) && typeof attributes.type === 'string' && attributes.type.length > 0
        ? attributes.type
        : UNKNOWN_SOBJECT;
    let group = byName.get(type);
    if (!group) {
      group = { sobject: type, records: [] };
      byName.set(type, group);
      groups.push(group);
    }
    const { attributes: _attributes, ...fields } = record;
    group.records.push(fields);
  }
  return groups;
}

/** Total rows across every group — the number the status line reports. */
export function soslRowCount(groups: ReadonlyArray<SoslGroup>): number {
  return groups.reduce((sum, g) => sum + g.records.length, 0);
}

interface HistoryEntry {
  q: string;
  api: ApiMode;
  /** Query language. Absent on entries written before P4-3 — see {@link entryLang}. */
  lang?: QueryLang;
  ts: number;
}

/**
 * The language a stored history/saved/pending entry was recorded in. Entries
 * written before the SOSL toggle shipped carry no `lang`, so fall back to
 * detecting it from the query text — an old `FIND {…}` bookmark still restores
 * into SOSL mode.
 */
export function entryLang(entry: { q: string; lang?: QueryLang } | null | undefined): QueryLang {
  return entry?.lang ?? detectQueryLang(entry?.q);
}

const soqlHistory = createHistory<HistoryEntry>(HISTORY_STORAGE_KEY, {
  cap: HISTORY_CAP,
  sameAs: (a, b) => a.q === b.q && a.api === b.api && entryLang(a) === entryLang(b),
});

export const readSoqlHistory = (): Promise<HistoryEntry[]> => soqlHistory.read();
export const writeSoqlHistory = (entries: HistoryEntry[]): Promise<void> => soqlHistory.write(entries);
export const pushSoqlHistory = (entry: HistoryEntry): Promise<void> => soqlHistory.push(entry);
export const clearSoqlHistory = (): Promise<void> => soqlHistory.clear();

const SAVED_QUERIES_STORAGE_KEY = 'soqlRunner.savedQueries';

export interface SavedQuery {
  name: string;
  q: string;
  api: ApiMode;
  /** Query language. Absent on bookmarks saved before P4-3 — see {@link entryLang}. */
  lang?: QueryLang;
}

export async function readSavedQueries(): Promise<SavedQuery[]> {
  return new Promise((resolve) => {
    chrome.storage.local.get(SAVED_QUERIES_STORAGE_KEY, (result) => {
      const raw = result?.[SAVED_QUERIES_STORAGE_KEY] as { entries?: SavedQuery[] } | undefined;
      resolve(Array.isArray(raw?.entries) ? raw.entries : []);
    });
  });
}

export async function writeSavedQueries(entries: SavedQuery[]): Promise<void> {
  return new Promise((resolve) => {
    chrome.storage.local.set({ [SAVED_QUERIES_STORAGE_KEY]: { entries } }, () => resolve());
  });
}

export async function pushSavedQuery(entry: SavedQuery): Promise<void> {
  const existing = await readSavedQueries();
  const filtered = existing.filter((e) => e.name !== entry.name);
  await writeSavedQueries([entry, ...filtered]);
}

export async function deleteSavedQuery(name: string): Promise<void> {
  const existing = await readSavedQueries();
  const filtered = existing.filter((e) => e.name !== name);
  await writeSavedQueries(filtered);
}

const PENDING_QUERY_STORAGE_KEY = 'soqlRunner.pendingQuery';

export interface PendingQuery {
  q: string;
  api: ApiMode;
  /** Query language, so a staged SOSL query opens the runner in SOSL mode. */
  lang?: QueryLang;
}

export async function writePendingQuery(entry: PendingQuery): Promise<void> {
  return new Promise((resolve) => {
    chrome.storage.local.set({ [PENDING_QUERY_STORAGE_KEY]: entry }, () => resolve());
  });
}

export async function takePendingQuery(): Promise<PendingQuery | null> {
  return new Promise((resolve) => {
    chrome.storage.local.get(PENDING_QUERY_STORAGE_KEY, (result) => {
      const raw = result?.[PENDING_QUERY_STORAGE_KEY] as PendingQuery | undefined;
      if (raw && typeof raw.q === 'string') {
        chrome.storage.local.remove(PENDING_QUERY_STORAGE_KEY, () => resolve(raw));
      } else {
        resolve(null);
      }
    });
  });
}

interface AutocompleteSuggestion {
  value: string;
  title: string;
  suffix: string;
  autocompleteType: string;
  rank?: number;
  dataType?: string;
}

export function columnsFromRecords(records: ReadonlyArray<Record<string, unknown>>): string[] {
  const seen = new Set<string>();
  const cols: string[] = [];
  for (const r of records) {
    for (const k of Object.keys(r)) {
      if (k === 'attributes' || seen.has(k)) continue;
      seen.add(k);
      cols.push(k);
    }
  }
  return cols;
}

export function formatCell(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function csvEscape(s: string): string {
  if (s.includes('"') || s.includes(',') || s.includes('\n') || s.includes('\r')) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

function csvRows(cols: string[], records: ReadonlyArray<Record<string, unknown>>): string {
  return records.map((r) => cols.map((c) => csvEscape(formatCell(r[c]))).join(',')).join('\n');
}

export function recordsToCsv(records: ReadonlyArray<Record<string, unknown>>): string {
  const cols = columnsFromRecords(records);
  if (cols.length === 0) return '';
  const header = cols.map(csvEscape).join(',');
  const rows = csvRows(cols, records);
  return rows ? `${header}\n${rows}` : header;
}

export interface ExportAllProgress {
  pages: number;
  rows: number;
}

export interface ExportAllResult {
  parts: string[];
  rows: number;
  pages: number;
  canceled: boolean;
}

export async function exportAllToCsv(
  api: SalesforceApiClient,
  first: QueryEnvelope<Record<string, unknown>>,
  opts: { signal?: AbortSignal; onProgress?: (p: ExportAllProgress) => void } = {},
): Promise<ExportAllResult> {
  const { signal, onProgress } = opts;
  const cols = columnsFromRecords(first.records);
  const parts: string[] = [];
  let rows = 0;
  let pages = 0;

  const pushPage = (records: ReadonlyArray<Record<string, unknown>>): void => {
    if (records.length === 0) return;
    parts.push(`${csvRows(cols, records)}\n`);
    rows += records.length;
  };

  if (cols.length > 0) parts.push(`${cols.map(csvEscape).join(',')}\n`);
  pushPage(first.records);
  pages = 1;
  onProgress?.({ pages, rows });
  // GUARD(test: extension/test/soql-runner.test.ts::export instead of returning success): a cancelled export would still download
  if (signal?.aborted) return { parts, rows, pages, canceled: true };

  let envelope = first;
  while (!envelope.done && envelope.nextRecordsUrl) {
    if (signal?.aborted) return { parts, rows, pages, canceled: true };
    envelope = await api.queryMore<Record<string, unknown>>(envelope.nextRecordsUrl);
    // GUARD(test: extension/test/soql-runner.test.ts::stops without emitting a page when aborted mid-fetch): a cancelled export would overwrite the progress of a newer run
    if (signal?.aborted) return { parts, rows, pages, canceled: true };
    pushPage(envelope.records);
    pages += 1;
    onProgress?.({ pages, rows });
  }
  return { parts, rows, pages, canceled: false };
}

export function recordsToJson(records: ReadonlyArray<Record<string, unknown>>): string {
  const stripped = records.map(({ attributes: _attributes, ...rest }) => rest);
  return JSON.stringify(stripped, null, 2);
}

// GUARD(test: extension/test/soql-runner.test.ts::quotes/escapes values containing tabs, newlines, and quotes so columns do not): a tab or line break in a value would shift the columns
export function recordsToTsv(records: ReadonlyArray<Record<string, unknown>>): string {
  const cols = columnsFromRecords(records);
  if (cols.length === 0) return '';
  const escape = (s: string): string => {
    if (s.includes('"') || s.includes('\t') || s.includes('\n') || s.includes('\r')) {
      return `"${s.replace(/"/g, '""')}"`;
    }
    return s;
  };
  const header = cols.map(escape).join('\t');
  const rows = records.map((r) => cols.map((c) => escape(formatCell(r[c]))).join('\t'));
  return [header, ...rows].join('\n');
}

export function generateLangGraphNode(soql: string, records: ReadonlyArray<Record<string, unknown>>): string {
  const cols = columnsFromRecords(records);
  const typeMap: Record<string, string> = {};
  // GUARD(test: extension/test/soql-runner-guards.test.ts::escapes backslashes before quotes in the generated Python node): a quote in the query would end the Python string
  const safeSoql = soql.replace(/\\/g, '\\\\').replace(/"/g, '\\"');

  if (records.length > 0) {
    const firstRow = records[0] as Record<string, unknown>;
    for (const col of cols) {
       const val = firstRow[col];
       if (typeof val === 'number') typeMap[col] = 'float';
       else if (typeof val === 'boolean') typeMap[col] = 'bool';
       else typeMap[col] = 'str';
    }
  }

  const fieldsDef = cols.map(c => `    ${c}: ${typeMap[c] || 'str'}`).join('\n');

  return `from typing import Any, Dict
from langchain_core.runnables import RunnableConfig
from pydantic import BaseModel

class SoqlResult(BaseModel):
${fieldsDef || '    pass'}

def execute_soql_node(state: Dict[str, Any], config: RunnableConfig) -> Dict[str, Any]:
    """
    Executes a SOQL query against Salesforce.
    """
    query = """
${safeSoql}
    """

    # Example implementation using simple_salesforce or similar
    # sf = get_salesforce_client(config)
    # results = sf.query(query)

    # return {"soql_results": results['records']}
    pass
`;
}

/**
 * Why an in-flight bulk delete was stopped.
 *
 * `signal.aborted` says THAT the run stopped and never why, and the three
 * reasons want different reporting: `canceled` belongs against the table it
 * was deleting from, `superseded` belongs nowhere near it (that table is
 * already gone), and `closed` has no surface left at all.
 */
type DeleteStop = 'canceled' | 'superseded' | 'closed';

/**
 * The pre-delete backup CSV (C-P4-2, AC-1). Returns the filename it handed to
 * the browser, which the confirm dialog then shows the user.
 *
 * The rows go through the SAME `recordsToCsv` the Export CSV button uses (comma
 * and quote handling included — P1-3), and the file goes out through the SAME
 * `lib/download.ts` every other export uses. A backup written by a second,
 * bespoke serialiser would be a backup that quotes differently from the export
 * the user already trusts, which is the worst possible moment to find that out.
 *
 * WHAT THIS CAN AND CANNOT PROVE. It throws — and so fails `runBulkDelete`'s
 * backup gate, deleting nothing — on the three things it can actually observe:
 *
 *   1. the serialised CSV does not contain every Id in the plan (an empty or
 *      wrong payload; a "download" that succeeded and backed up nothing);
 *   2. the browser refused to mint a blob URL for it;
 *   3. the download helper did not complete the handoff at all.
 *
 * It CANNOT prove the file reached the user's disk. Nothing in the extension
 * can: that needs the `downloads` permission, which is deliberately not in the
 * manifest. So the dialog names the file and asks the user — the only party who
 * can actually check — rather than asserting a guarantee that is not ours to
 * make. Read the dialog copy alongside this function; the two have to agree.
 */
export function downloadDeleteBackup(
  doc: Document,
  plan: BulkDeletePlan,
  now = new Date(),
): string {
  const csv = recordsToCsv(plan.rows);
  // GUARD(test: extension/test/soql-runner-guards.test.ts::refuses a backup file that misses a row of the delete plan): an incomplete backup would pass and rows would be deleted
  if (!backupCsvCoversPlan(csv, plan)) {
    throw new Error(
      `The backup CSV did not contain all ${plan.ids.length} row${
        plan.ids.length === 1 ? '' : 's'
      } about to be deleted.`,
    );
  }
  const filename = backupFilename(plan, now);
  const url = triggerDownload(doc, filename, csv, 'text/csv');
  if (typeof url !== 'string' || url.length === 0) {
    throw new Error('The browser did not accept the backup CSV for download.');
  }
  return filename;
}

/**
 * Execute a SOSL search through the worker-proxied REST Search resource and
 * map the reply to one group per returned sObject.
 *
 * Transport note: the CLI runs SOSL via `sf data search` (`runSearch` in
 * `src/lib/soql-runner.js`) and returns the flat `searchRecords` list; the
 * extension calls the same underlying REST resource through `sfApiFetch` and
 * groups the rows here. Same result rows, same detection rule — only the
 * presentation differs, because the extension has a table to draw and the CLI
 * has an envelope to print.
 *
 * There is no Tooling variant of the Search resource, so SOSL is REST-only.
 */
async function runSearch(api: SalesforceApiClient, sosl: string): Promise<SoslGroup[]> {
  const raw = await api.apiGet<unknown>(`/services/data/${api.apiVersion}/search`, { q: sosl });
  return groupSearchRecords(raw);
}

async function runQuery(
  api: SalesforceApiClient,
  soql: string,
  mode: ApiMode,
): Promise<QueryEnvelope<Record<string, unknown>>> {
  const trimmed = soql.trim();
  const apiVersion = api.apiVersion;

  if (isSoslQuery(trimmed)) {
    const groups = await runSearch(api, soql);
    return {
      records: groups.flatMap((g) => g.records),
      done: true,
    };
  }

  if (trimmed.startsWith('{') || trimmed.toLowerCase().startsWith('query')) {
    const response = await api.apiRequest<{ data: unknown; errors?: Array<{ message?: string }> }>(
      'POST',
      `/services/data/${apiVersion}/graphql`,
      { query: soql }
    );
    // GUARD(test: extension/test/soql-runner.test.ts::should throw GraphQL errors even when the endpoint returns HTTP 200): GraphQL answers 200 for errors, so they would stay hidden
    if (Array.isArray(response?.errors) && response.errors.length > 0) {
      const messages = response.errors
        .map((e) => e?.message)
        .filter((m): m is string => typeof m === 'string' && m.length > 0);
      throw new Error(messages.length > 0 ? messages.join('\n') : 'GraphQL query failed.');
    }
    const isRecord = (v: unknown): v is Record<string, unknown> =>
      typeof v === 'object' && v !== null && !Array.isArray(v);
    const records: Record<string, unknown>[] = [];
    if (response?.data) {
      const findNodes = (obj: unknown): void => {
        if (Array.isArray(obj)) {
          for (const item of obj) {
            if (isRecord(item) && isRecord(item.node)) {
              records.push(item.node);
            } else {
              findNodes(item);
            }
          }
        } else if (isRecord(obj)) {
          for (const key of Object.keys(obj)) {
            const value = obj[key];
            if (key === 'edges' && Array.isArray(value)) {
              for (const edge of value) {
                if (isRecord(edge) && isRecord(edge.node)) records.push(edge.node);
              }
            } else {
              findNodes(value);
            }
          }
        }
      };
      findNodes(response.data);
    }
    return {
      records: records.length > 0 ? records : [(response ?? {}) as Record<string, unknown>],
      done: true,
    };
  }

  if (mode === 'tooling') {
    const result = await api.toolingQuery<Record<string, unknown>>(soql);
    return result;
  }
  return api.query<Record<string, unknown>>(soql);
}

export interface QueryPlanNote {
  description?: string;
  tableEnumOrId?: string;
  fields?: string[];
}

export interface QueryPlan {
  cardinality?: number;
  sobjectCardinality?: number;
  leadingOperationType?: string;
  relativeCost?: number;
  sobjectType?: string;
  notes?: QueryPlanNote[];
}

async function explainQuery(
  api: SalesforceApiClient,
  soql: string,
  mode: ApiMode,
): Promise<QueryPlan[]> {
  const apiVersion = api.apiVersion;
  const endpoint = mode === 'tooling'
    ? `/services/data/${apiVersion}/tooling/query`
    : `/services/data/${apiVersion}/query`;
  const resp = await api.apiGet<{ plans?: QueryPlan[] }>(endpoint, { explain: soql });
  return Array.isArray(resp?.plans) ? resp.plans : [];
}

const EXPLAIN_TITLE =
  'Show the query plan (cost, cardinality, leading operation) without running the query';

const NL_GENERATE_TITLE = 'Describe a query in plain English and drop the generated SOQL into the editor';

type BridgeReq = Omit<SfdtRequest, 'requestId'>;

interface BridgeLike {
  call<R extends BridgeReq>(request: R, options?: { timeoutMs?: number }): Promise<SfdtResponse>;
}

function defaultBridgeFactory(): () => Promise<BridgeLike> {
  return async () => {
    const settings = await loadSettings();
    return createBridgeClient({
      token: settings.bridge.token,
      preferredTransport: settings.bridge.preferredTransport,
      localhostPort: settings.bridge.localhostPort,
      connectNativeImpl: chrome.runtime?.connectNative?.bind(chrome.runtime),
    });
  };
}

/**
 * Which bridge failures get AC-3's "here is how to turn it on" copy rather than
 * a bare error. `BRIDGE_OFFLINE` is "sfdt ui isn't running", `BRIDGE_UNAUTHORIZED`
 * / `BRIDGE_FORBIDDEN` are "you haven't paired", and `REQUEST_INVALID` is what
 * the CLI's own `ai` route answers when the project has `"features.ai": false`
 * or no provider configured (`src/lib/bridge/routes.js`) — the three shapes of
 * "not set up yet", all of which are fixed by following the same steps.
 */
const SETUP_CODES: ReadonlySet<string> = new Set([
  'BRIDGE_OFFLINE',
  'BRIDGE_UNAUTHORIZED',
  'BRIDGE_FORBIDDEN',
  'REQUEST_INVALID',
]);

/** Ask the bridge to run a prompt. The only egress this feature has. */
export async function askAiViaBridge(
  bridgeFactory: () => Promise<BridgeLike>,
  prompt: string,
): Promise<AskAiResult> {
  let response: SfdtResponse;
  try {
    const bridge = await bridgeFactory();
    response = await bridge.call({ kind: 'ai', prompt }, { timeoutMs: LONG_RUNNING_TIMEOUT_MS });
  } catch (err) {
    // GUARD(test: extension/test/soql-runner-nl-generate.test.ts::survives a transport that threw rather than answered): the error panel would lose the parts of the message
    return {
      ok: false,
      message: err instanceof Error ? err.message : String(err),
      unavailable: true,
      error: err,
    };
  }
  if (response.ok) {
    const data = getBridgeData<{ response?: string; provider?: string }>(response);
    return { ok: true, response: data.response ?? '', provider: data.provider };
  }
  const code = (response as { code?: string }).code ?? '';
  return {
    ok: false,
    message: response.error,
    unavailable: SETUP_CODES.has(code),
    error: response.error,
  };
}

export interface SoqlRunnerOptions {
  doc?: Document;
  win?: Window;
  api?: SalesforceApiClient;
  /**
   * Bridge client factory for the NL→SOQL generator. Injected the same way
   * features/ai-assistant.ts injects it, so a test drives the AI path without a
   * running CLI; absent, the real localhost/native client is built lazily on
   * the first Generate click.
   */
  bridgeFactory?: () => Promise<BridgeLike>;
  /**
   * Open the Inspect Record tool for a record Id — backs the row menu's "View
   * all fields". Injected rather than imported so this feature keeps no hard
   * dependency on another feature (same pattern as the Schema Browser's
   * `analyzeFieldImpact`); when absent the row is simply not offered.
   */
  inspectRecord?: (recordId: string) => void | Promise<void>;
}

/** The SOQL Runner feature, plus an imperative hook so other tools (Schema
 * Browser) can drop a field into the live draft — or stash it for the next open. */
export type SoqlRunnerFeature = Feature & {
  insertFieldIntoDraft: (fieldApiName: string) => void;
};

export function insertFieldIntoQuery(query: string, field: string): string {
  if (!query.trim()) return field;
  const sep = (before: string): string =>
    /(,|\bselect)\s*$/i.test(before) ? ' ' : ', ';
  const from = /\bfrom\b/i.exec(query);
  if (from) {
    const before = query.slice(0, from.index).replace(/\s+$/, '');
    return `${before}${sep(before)}${field} ${query.slice(from.index)}`;
  }
  const trimmed = query.replace(/\s+$/, '');
  return `${trimmed}${sep(trimmed)}${field} `;
}

/** What the runner looked like when a generation was dispatched. */
export interface NlDispatchSnapshot {
  /** The view that asked. */
  view: unknown;
  /** The editor language it asked in. */
  lang: QueryLang;
}

/** What the runner looks like now, when the answer has come back. */
export interface NlCurrentState {
  /** The feature's live view, or null once it was closed. */
  view: unknown;
  /** The generator panel element, or null when it was never built. */
  panel: unknown;
  /** Whether that panel is open. */
  panelOpen: boolean;
  /** The editor language now. */
  lang: QueryLang;
}

/**
 * Has the runner moved on since a generation was dispatched?
 *
 * A generation is a multi-second round trip and the UI stays live for all of it,
 * so by the time an answer comes back the user may have switched the editor to
 * SOSL and typed a FIND query, dismissed the generator, or closed the runner
 * outright. Landing a stale `SELECT …` in the editor then is not a late success
 * — it destroys work the user did after they stopped waiting for us, and
 * silently flips the language back under them.
 *
 * Each clause means "the state this answer was for is gone":
 *
 *   - `view` differs — the runner was closed (presentView's onClose nulls it) or
 *     closed and reopened, so the editor we would write into is not the one the
 *     user asked from;
 *   - `!panel` — the panel was never built (feature off), which the caller also
 *     guards, kept here so the predicate is complete on its own;
 *   - `!panelOpen` — the user pressed Close, or SOSL closed it for them;
 *   - `lang` differs — the editor is in a different language now.
 *
 * Only the third clause is reachable through the UI today, because every route
 * to the other three closes the panel on the way past: `setLang()` calls
 * `closeNlPanel()` before it flips, and `presentView`'s `close()` always runs
 * `onClose`, which does the same. The other three are therefore belt-and-braces
 * — and they are a pure function here, separately, precisely so that each one is
 * pinned by its own test rather than by a structural accident that a later
 * refactor could remove without reddening anything.
 *
 * Abandoning is silent on purpose. The user is mid-sentence in a query they
 * chose instead; a toast about the thing they walked away from is noise.
 */
export function nlGenerationIsStale(at: NlDispatchSnapshot, now: NlCurrentState): boolean {
  return at.view !== now.view || !now.panel || !now.panelOpen || now.lang !== at.lang;
}

export function createSoqlRunnerFeature(options: SoqlRunnerOptions = {}): SoqlRunnerFeature {
  const doc = options.doc ?? document;
  const win = options.win ?? window;
  const api = options.api ?? getSalesforceApi();
  const bridgeFactory = options.bridgeFactory ?? defaultBridgeFactory();

  let view: ViewHandle | null = null;
  let activeTextarea: HTMLTextAreaElement | null = null;
  let pendingFieldFragment: string | null = null;

  function insertFieldIntoDraft(fieldApiName: string): void {
    if (activeTextarea) {
      activeTextarea.value = insertFieldIntoQuery(activeTextarea.value, fieldApiName);
      // GUARD(test: extension/test/soql-runner.test.ts::repaints after a field is inserted into the draft): inserting a field would leave suggestions and language stale
      activeTextarea.dispatchEvent(new Event('input'));
      activeTextarea.focus();
      return;
    }
    pendingFieldFragment = insertFieldIntoQuery(pendingFieldFragment ?? '', fieldApiName);
  }

  function close(): void {
    view?.close();
    view = null;
    activeTextarea = null;
  }

  async function open(): Promise<void> {
    close();

    const settings = await loadSettings();
    const config = (settings.featureSettings?.['soql-runner'] ?? {
      defaultApi: 'rest',
      historyEnabled: true,
    }) as z.infer<typeof SOQL_RUNNER_SETTINGS_SCHEMA>;
    let mode: ApiMode = config.defaultApi;
    let lang: QueryLang = 'soql';
    const historyEnabled = config.historyEnabled;
    // GUARD(test: extension/test/soql-runner-bulk-delete.test.ts::does not build the control at all for a user who has not opted in): a delete button would exist without the opt-in
    const bulkDeleteEnabled = isFeatureEnabled(settings, SOQL_BULK_DELETE_ID);
    // GUARD(test: extension/test/soql-runner-bulk-delete.test.ts::offers it, labelled with the row count, once the user opts in): the AI control would exist without the opt-in
    const nlGenerateEnabled = isFeatureEnabled(settings, SOQL_NL_GENERATE_ID);
    let nlGenerateBtn: HTMLButtonElement | null = null;
    let nlPanel: HTMLElement | null = null;
    let nlRequestInput: HTMLTextAreaElement | null = null;
    let nlObjectsInput: HTMLInputElement | null = null;
    let nlRunBtn: HTMLButtonElement | null = null;
    let nlStatus: HTMLElement | null = null;
    let nlErrorPanel: HTMLElement | null = null;
    let nlPanelOpen = false;
    let nlBusy = false;
    let nlEscHandler: ((e: KeyboardEvent) => void) | null = null;

    const body = doc.createElement('div');
    body.className = 'sfdt-view-body';
    const bar = toolbar(doc);
    bar.classList.add('sfdt-wrap');
    // GUARD(test: extension/test/soql-runner.test.ts::exposes the language toggle as a labelled radiogroup, SOQL selected by default): screen readers would not see a choice between two languages
    const langGroup = doc.createElement('div');
    langGroup.setAttribute('role', 'radiogroup');
    langGroup.setAttribute('aria-label', 'Query language');
    langGroup.className = 'sfdt-segment';
    const soqlLangBtn = doc.createElement('button');
    const soslLangBtn = doc.createElement('button');
    const langButtons: Array<[QueryLang, HTMLButtonElement]> = [
      ['soql', soqlLangBtn],
      ['sosl', soslLangBtn],
    ];
    const LANG_TITLES: Record<QueryLang, string> = {
      soql: 'SOQL — SELECT … FROM one object',
      sosl: 'SOSL — FIND {term} … text search across many objects',
    };
    for (const [value, btn] of langButtons) {
      btn.type = 'button';
      btn.setAttribute('role', 'radio');
      btn.textContent = value.toUpperCase();
      btn.title = LANG_TITLES[value];
      btn.addEventListener('click', () => setLang(value, { explicit: true }));
      // GUARD(test: extension/test/soql-runner.test.ts::moves the selection from the current radio, whichever one has focus): arrow keys would move from the wrong button
      btn.addEventListener('keydown', (e) => {
        if (['ArrowRight', 'ArrowLeft', 'ArrowUp', 'ArrowDown'].includes(e.key)) {
          e.preventDefault();
          setLang(lang === 'soql' ? 'sosl' : 'soql', { focus: true, explicit: true });
        }
      });
      langGroup.appendChild(btn);
    }
    bar.appendChild(langGroup);

    const restBtn = doc.createElement('button');
    const toolingBtn = doc.createElement('button');
    const TRANSPORT_SOSL_TITLE =
      'Not available in SOSL mode — the Search resource is REST-only. Your SOQL choice is restored when you switch back.';

    // GUARD(test: extension/test/soql-runner.test.ts::preserves and restores the Tooling transport across a SOSL round trip): a SOSL round trip would lose the Tooling choice
    function effectiveMode(): ApiMode {
      return lang === 'sosl' ? 'rest' : mode;
    }

    function paintModeToggle(): void {
      const isRest = effectiveMode() === 'rest';
      restBtn.setAttribute('aria-pressed', String(isRest));
      toolingBtn.setAttribute('aria-pressed', String(!isRest));
      const sosl = lang === 'sosl';
      restBtn.disabled = sosl;
      toolingBtn.disabled = sosl;
      restBtn.title = sosl ? TRANSPORT_SOSL_TITLE : '';
      toolingBtn.title = sosl ? TRANSPORT_SOSL_TITLE : '';
    }

    const setMode = (next: ApiMode): void => {
      // GUARD(test: extension/test/soql-runner-guards.test.ts::ignores a stray transport click in SOSL mode): a hidden transport change would take effect later
      if (lang === 'sosl') return;
      mode = next;
      paintModeToggle();
      void runAutocomplete();
    };
    restBtn.type = 'button';
    toolingBtn.type = 'button';
    restBtn.textContent = 'REST';
    toolingBtn.textContent = 'Tooling';
    restBtn.addEventListener('click', () => setMode('rest'));
    toolingBtn.addEventListener('click', () => setMode('tooling'));
    const modeGroup = doc.createElement('div');
    modeGroup.className = 'sfdt-segment';
    modeGroup.setAttribute('role', 'group');
    modeGroup.setAttribute('aria-label', 'API transport');
    modeGroup.append(restBtn, toolingBtn);
    bar.appendChild(modeGroup);

    if (nlGenerateEnabled) {
      nlGenerateBtn = button({
        label: 'Generate query',
        iconName: 'sparkle',
        title: NL_GENERATE_TITLE,
        small: true,
        doc,
        onClick: () => toggleNlPanel(),
      });
      // GUARD(test: extension/test/soql-runner-nl-generate.test.ts::does not promise a menu it cannot deliver): the button would promise a menu and open a form
      nlGenerateBtn.setAttribute('aria-expanded', 'false');
      bar.appendChild(nlGenerateBtn);
    }

    let langExplicit = false;
    let langChoiceBaseline: QueryLang | null = null;

    function setLang(next: QueryLang, opts: { focus?: boolean; explicit?: boolean } = {}): void {
      lang = next;
      langExplicit = opts.explicit === true;
      langChoiceBaseline = langExplicit ? detectedLang(textarea.value) : null;
      const sosl = next === 'sosl';
      for (const [value, btn] of langButtons) {
        const on = value === next;
        btn.setAttribute('aria-checked', String(on));
        btn.tabIndex = on ? 0 : -1;
        if (opts.focus && on) btn.focus();
      }
      textarea.placeholder = sosl
        ? 'FIND {Acme} IN ALL FIELDS RETURNING Account(Id, Name), Contact(Id, Name)'
        : 'SELECT Id, Name FROM Account LIMIT 10';
      // GUARD(test: extension/test/soql-runner-guards.test.ts::names the editor after the current language): the editor would have no name once text is typed
      textarea.setAttribute('aria-label', sosl ? 'SOSL search' : 'SOQL query');
      paintModeToggle();
      explainBtn.disabled = sosl;
      explainBtn.title = sosl ? 'Query plans are SOQL-only' : EXPLAIN_TITLE;
      // GUARD(test: extension/test/soql-runner-nl-generate.test.ts::closes the panel and disables the trigger in SOSL mode, with focus left): the generator would write SOQL in SOSL mode
      if (nlGenerateBtn) {
        if (sosl) closeNlPanel({ restoreFocus: false });
        nlGenerateBtn.disabled = sosl;
        nlGenerateBtn.title = sosl
          ? 'Query generation is SOQL-only — switch to SOQL to use it.'
          : NL_GENERATE_TITLE;
      }
      autocompleteBox.style.display = sosl ? 'none' : 'flex';
      void runAutocomplete();
    }

    // GUARD(test: extension/test/soql-runner-guards.test.ts::keeps the language when the editor text does not name one): an empty editor would change the language
    function detectedLang(text: string): QueryLang | null {
      if (isSoslQuery(text)) return 'sosl';
      if (/^\s*select\b/i.test(text)) return 'soql';
      return null;
    }

    // GUARD(test: extension/test/soql-runner.test.ts::an explicit toggle click survives further edits of the same query): typing would undo the language the user chose
    function syncLangFromText(): void {
      const detected = detectedLang(textarea.value);
      if (detected === null) return;
      if (langExplicit && detected === langChoiceBaseline) return;
      if (detected !== lang) setLang(detected);
      else {
        // GUARD(test: extension/test/soql-runner.test.ts::hands control back to detection once the query itself changes language): the language would stay fixed after the query changed
        langExplicit = false;
        langChoiceBaseline = null;
      }
    }

    let historyMenu: HTMLDivElement | null = null;
    if (historyEnabled) {
      const historyBtn = button({ label: 'History', iconName: 'history', small: true, doc });
      historyBtn.setAttribute('aria-haspopup', 'true');
      historyBtn.setAttribute('aria-expanded', 'false');
      const histWrap = doc.createElement('div');
      histWrap.style.cssText = 'position: relative;';
      histWrap.appendChild(historyBtn);
      historyMenu = doc.createElement('div');
      historyMenu.style.cssText =
        'display: none; position: absolute; top: 100%; left: 0; background: var(--sfdt-color-surface); border: 1px solid var(--sfdt-color-border); border-radius: 4px; min-width: 360px; max-width: 600px; max-height: 280px; overflow-y: auto; z-index: 100021; box-shadow: var(--sfdt-shadow-2);';
      histWrap.appendChild(historyMenu);
      historyBtn.addEventListener('click', async (e) => {
        e.stopPropagation();
        if (!historyMenu) return;
        if (historyMenu.style.display === 'block') {
          historyMenu.style.display = 'none';
          historyBtn.setAttribute('aria-expanded', 'false');
          return;
        }
        await renderHistoryMenu();
        historyMenu.style.display = 'block';
        historyBtn.setAttribute('aria-expanded', 'true');
      });
      doc.addEventListener('click', (e) => {
        if (historyMenu && !histWrap.contains(e.target as Node)) {
          historyMenu.style.display = 'none';
          historyBtn.setAttribute('aria-expanded', 'false');
        }
      });
      bar.appendChild(histWrap);
    }

    const savedQueriesBtn = button({ label: 'Bookmarks', iconName: 'star', small: true, doc });
    savedQueriesBtn.setAttribute('aria-haspopup', 'true');
    savedQueriesBtn.setAttribute('aria-expanded', 'false');
    const savedWrap = doc.createElement('div');
    savedWrap.style.cssText = 'position: relative;';
    savedWrap.appendChild(savedQueriesBtn);
    const savedQueriesMenu = doc.createElement('div');
    savedQueriesMenu.style.cssText =
      'display: none; position: absolute; top: 100%; left: 0; background: var(--sfdt-color-surface); border: 1px solid var(--sfdt-color-border); border-radius: 4px; min-width: 360px; max-width: 600px; max-height: 280px; overflow-y: auto; z-index: 100021; box-shadow: var(--sfdt-shadow-2);';
    savedWrap.appendChild(savedQueriesMenu);
    savedQueriesBtn.addEventListener('click', async (e) => {
      e.stopPropagation();
      if (savedQueriesMenu.style.display === 'block') {
        savedQueriesMenu.style.display = 'none';
        savedQueriesBtn.setAttribute('aria-expanded', 'false');
        return;
      }
      await renderSavedQueriesMenu();
      savedQueriesMenu.style.display = 'block';
      savedQueriesBtn.setAttribute('aria-expanded', 'true');
    });
    doc.addEventListener('click', (e) => {
      if (savedQueriesMenu && !savedWrap.contains(e.target as Node)) {
        savedQueriesMenu.style.display = 'none';
        savedQueriesBtn.setAttribute('aria-expanded', 'false');
      }
    });
    bar.appendChild(savedWrap);

    body.appendChild(bar);

    const main = doc.createElement('div');
    main.className = 'sfdt-view-main';
    body.appendChild(main);

    const editor = createCodeEditor({
      ariaLabel: 'SOQL query',
      placeholder: 'SELECT Id, Name FROM Account LIMIT 10',
      keywords: SOQL_KEYWORDS,
      doc,
    });
    const textarea = editor.input;
    main.appendChild(editor.root);

    let expandAutocomplete = false;
    const describeCache = getDescribeCache(api);
    const unsubscribeDescribe = describeCache.subscribe(() => {
      autocompleteState = '';
      void runAutocomplete();
    });

    const autocompleteBox = doc.createElement('div');
    autocompleteBox.className = 'sfdt-soql-autocomplete-box';
    autocompleteBox.style.cssText =
      'border: 1px solid var(--sfdt-color-border); border-top: none; border-radius: 0 0 4px 4px; background: var(--sfdt-color-surface-alt); padding: 10px 12px; display: flex; flex-direction: column; gap: 8px; font-family: system-ui, sans-serif;';

    const autocompleteHeader = doc.createElement('div');
    autocompleteHeader.style.cssText = 'display: flex; justify-content: space-between; align-items: center; color: var(--sfdt-color-text-weak); font-size: 12px; font-weight: 600;';
    
    const autocompleteTitle = doc.createElement('span');
    autocompleteTitle.textContent = 'Enter query to see suggestions...';
    autocompleteHeader.appendChild(autocompleteTitle);

    const toggleWrapBtn = button({ label: 'Expand', iconName: 'chevron', small: true, variant: 'ghost', doc });
    toggleWrapBtn.setAttribute('aria-expanded', 'false');
    toggleWrapBtn.addEventListener('click', () => {
      expandAutocomplete = !expandAutocomplete;
      updateResultsWrap();
    });
    autocompleteHeader.appendChild(toggleWrapBtn);
    autocompleteBox.appendChild(autocompleteHeader);

    const autocompleteResults = doc.createElement('div');
    autocompleteResults.className = 'sfdt-chiprow';
    autocompleteBox.appendChild(autocompleteResults);

    main.appendChild(autocompleteBox);

    // GUARD(test: extension/test/soql-runner-nl-generate.test.ts::puts the query in the editor and makes ZERO org calls doing it): a generated query would run without review
    if (nlGenerateEnabled) {
      const panelId = `sfdt-nl-panel-${Math.random().toString(36).slice(2)}`;
      const requestId = `${panelId}-request`;
      const objectsId = `${panelId}-objects`;

      const panel = doc.createElement('div');
      panel.id = panelId;
      panel.className = 'sfdt-frame sfdt-stack sfdt-snug';
      panel.style.cssText = 'display: none; padding: 12px; margin-bottom: 8px;';
      panel.setAttribute('role', 'group');
      panel.setAttribute('aria-label', 'Generate SOQL from a description');
      nlGenerateBtn?.setAttribute('aria-controls', panelId);

      const requestLabel = doc.createElement('label');
      requestLabel.className = 'sfdt-label';
      requestLabel.htmlFor = requestId;
      requestLabel.textContent = 'Describe the query you want';

      const requestBox = doc.createElement('textarea');
      requestBox.id = requestId;
      requestBox.className = 'sfdt-field sfdt-tall';
      requestBox.placeholder =
        'Open opportunities over £50k closing this quarter, with the account name';
      requestBox.setAttribute('aria-label', 'Describe the query you want');
      requestBox.setAttribute('aria-describedby', `${panelId}-disclosure`);

      const objectsRow = doc.createElement('div');
      objectsRow.classList.add('sfdt-row', 'sfdt-snug');
      const objectsLabel = doc.createElement('label');
      objectsLabel.className = 'sfdt-label';
      objectsLabel.htmlFor = objectsId;
      objectsLabel.textContent = 'Objects';
      const objectsBox = doc.createElement('input');
      objectsBox.id = objectsId;
      objectsBox.type = 'text';
      objectsBox.className = 'sfdt-field sfdt-grow';
      objectsBox.placeholder = 'Account, Contact — leave blank to infer from the description';
      objectsBox.setAttribute(
        'aria-label',
        'Salesforce objects whose schema to send (optional — inferred from the description when blank)',
      );
      objectsRow.append(objectsLabel, objectsBox);

      const actionsRow = doc.createElement('div');
      actionsRow.classList.add('sfdt-row', 'sfdt-snug');
      const generateRunBtn = button({
        label: 'Generate',
        ariaLabel: 'Generate SOQL from this description',
        iconName: 'sparkle',
        variant: 'primary',
        small: true,
        doc,
        onClick: () => void runNlGenerate(),
      });
      const closeBtn = button({
        label: 'Close',
        ariaLabel: 'Close the query generator',
        iconName: 'close',
        small: true,
        doc,
        onClick: () => closeNlPanel({ restoreFocus: true }),
      });
      const generateStatus = doc.createElement('span');
      generateStatus.className = 'sfdt-muted';
      generateStatus.setAttribute('role', 'status');
      generateStatus.setAttribute('aria-live', 'polite');
      actionsRow.append(generateRunBtn, closeBtn, generateStatus);

      const generateError = renderSfError(null, { doc });
      generateError.style.display = 'none';

      const disclosure = doc.createElement('div');
      disclosure.id = `${panelId}-disclosure`;
      disclosure.classList.add('sfdt-note', 'sfdt-msg');
      disclosure.textContent = PROMPT_DISCLOSURE;

      panel.append(requestLabel, requestBox, objectsRow, actionsRow, generateError, disclosure);
      main.insertBefore(panel, editor.root);

      nlPanel = panel;
      nlRequestInput = requestBox;
      nlObjectsInput = objectsBox;
      nlRunBtn = generateRunBtn;
      nlStatus = generateStatus;
      nlErrorPanel = generateError;

      objectsBox.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          void runNlGenerate();
        }
      });
      requestBox.addEventListener('keydown', (e) => {
        if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
          e.preventDefault();
          void runNlGenerate();
        }
      });
    }

    /** Clear the generator's own error block. */
    function clearNlError(): void {
      if (!nlErrorPanel) return;
      clearSfError(nlErrorPanel);
      nlErrorPanel.style.display = 'none';
    }

    /**
     * Show a failure in the generator panel. Takes `unknown` and hands it
     * straight to the shared funnel, which is what keeps a structured
     * Salesforce/bridge error's guidance lines intact — flattening it to
     * `err.message` here would discard exactly the part AC-3 needs.
     */
    function showNlError(error: unknown, guidance?: string): void {
      if (!nlErrorPanel) return;
      setSfError(nlErrorPanel, error, { doc, guidance });
      nlErrorPanel.style.display = 'block';
    }

    function closeNlPanel(opts: { restoreFocus?: boolean } = {}): void {
      if (!nlPanel || !nlPanelOpen) return;
      nlPanelOpen = false;
      nlPanel.style.display = 'none';
      nlGenerateBtn?.setAttribute('aria-expanded', 'false');
      if (nlEscHandler) {
        doc.removeEventListener('keydown', nlEscHandler, true);
        nlEscHandler = null;
      }
      if (opts.restoreFocus && nlGenerateBtn && !nlGenerateBtn.disabled) nlGenerateBtn.focus();
    }

    function openNlPanel(): void {
      if (!nlPanel || !nlGenerateBtn || nlGenerateBtn.disabled || nlPanelOpen) return;
      nlPanelOpen = true;
      nlPanel.style.display = 'flex';
      nlGenerateBtn.setAttribute('aria-expanded', 'true');
      nlEscHandler = (e: KeyboardEvent): void => {
        if (e.key !== 'Escape' || !nlPanelOpen || !nlPanel) return;
        // GUARD(test: extension/test/soql-runner-nl-generate.test.ts::moves focus into the panel on open and back to the trigger on Escape): Escape in the editor would close the panel, not the runner
        const path = typeof e.composedPath === 'function' ? e.composedPath() : [];
        const inside =
          path.includes(nlPanel) ||
          (doc.activeElement !== null && nlPanel.contains(doc.activeElement));
        if (!inside) return;
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        closeNlPanel({ restoreFocus: true });
      };
      // GUARD(test: extension/test/soql-runner-nl-generate.test.ts::moves focus into the panel on open and back to the trigger on Escape): the Escape listener would outlive the panel
      doc.addEventListener('keydown', nlEscHandler, true);
      nlRequestInput?.focus();
    }

    function toggleNlPanel(): void {
      if (nlPanelOpen) closeNlPanel({ restoreFocus: true });
      else openNlPanel();
    }

    /**
     * The runner's half of {@link nlGenerationIsStale}: read the live state out
     * of this closure and hand it, with the dispatch snapshot, to the pure
     * predicate. The rules themselves live up there so each clause has a test.
     */
    function nlGenerationStale(langAtDispatch: QueryLang, viewAtDispatch: ViewHandle | null): boolean {
      return nlGenerationIsStale(
        { view: viewAtDispatch, lang: langAtDispatch },
        { view, panel: nlPanel, panelOpen: nlPanelOpen, lang },
      );
    }

    /** Every row currently on screen — SOQL rows or every SOSL group's rows. */
    function onScreenRows(): Array<Record<string, unknown>> {
      return records.length > 0 ? records : groups.flatMap((g) => g.records);
    }

    /**
     * Turn the shared describe cache's synchronous, status-returning read into
     * something awaitable.
     *
     * The cache is the right source — the autocomplete has usually warmed it
     * already, so a Generate on an object you have been querying costs no round
     * trip — but its API answers "loading" now and notifies later, which a
     * one-shot assembly cannot use directly. `read` is called once up front (to
     * kick the fetch off and to return immediately on a warm cache) and again
     * on every notification until it settles.
     */
    function awaitDescribe<T>(read: () => T | undefined): Promise<T | null> {
      const first = read();
      if (first !== undefined) return Promise.resolve(first);
      return new Promise((resolve) => {
        let settled = false;
        const finish = (value: T | null): void => {
          if (settled) return;
          settled = true;
          unsubscribe();
          clearTimeout(timer);
          resolve(value);
        };
        const unsubscribe = describeCache.subscribe(() => {
          const next = read();
          if (next !== undefined) finish(next);
        });
        // GUARD(test: extension/test/soql-runner-guards.test.ts::gives up on a describe that never answers): Generate would wait forever for a describe
        const timer = setTimeout(() => finish(null), 20000);
      });
    }

    async function describeForPrompt(name: string): Promise<SObjectDescribe | null> {
      return awaitDescribe<SObjectDescribe | null>(() => {
        const entry = describeCache.getSObject(effectiveMode(), name) as {
          status: 'loading' | 'ready' | 'error';
          data?: SObjectDescribe;
        };
        if (entry.status === 'loading') return undefined;
        return entry.status === 'ready' ? (entry.data ?? null) : null;
      });
    }

    /** The org's sObject API names, for object inference. */
    async function knownObjectNames(): Promise<readonly string[]> {
      const names = await awaitDescribe<string[]>(() => {
        const global = describeCache.getGlobal(effectiveMode()) as {
          status: 'loading' | 'ready' | 'error';
          data?: { sobjects?: Array<{ name?: string }> };
        };
        if (global.status === 'loading') return undefined;
        if (global.status !== 'ready') return [];
        return (global.data?.sobjects ?? [])
          .map((s) => s?.name)
          .filter((n): n is string => typeof n === 'string' && n.length > 0);
      });
      return names ?? [];
    }

    /**
     * The Generate click. Everything it can do on success is in the last five
     * lines of the try block: put the text in the editor, resync the language
     * toggle and the autocomplete, and tell the user to look at it. It does not
     * call execute(), and nothing it calls can.
     */
    async function runNlGenerate(): Promise<void> {
      if (!nlRunBtn || !nlRequestInput || nlBusy) return;
      if (nlGenerateBtn?.disabled) return;
      nlBusy = true;
      nlRunBtn.disabled = true;
      setLabel(nlRunBtn, 'Generating…');
      clearNlError();
      if (nlStatus) nlStatus.textContent = 'Reading schema…';
      const request = nlRequestInput.value;
      // GUARD(test: extension/test/soql-runner-guards.test.ts::drops a reply that arrives after the user switched to SOSL): a late reply would overwrite the editor in another mode
      const langAtDispatch = lang;
      const viewAtDispatch = view;
      try {
        const outcome = await generateSoql(
          { request, objects: parseObjectList(nlObjectsInput?.value) },
          {
            describeObject: describeForPrompt,
            knownObjects: knownObjectNames,
            // GUARD(test: extension/test/soql-runner-guards.test.ts::sends nothing when a value on screen also appears in the prompt): record values could reach the AI provider
            inspectPrompt: (prompt, requestText, context) => {
              const leak = recordValueLeak(prompt, requestText, onScreenRows(), {
                ignore: [...context.objects, ...context.fieldNames],
                requestRange: context.requestRange,
              });
              if (leak === null) return null;
              return (
                'Nothing was sent. A value from the results table appeared in the assembled ' +
                'prompt, and the prompt is only allowed to carry schema. Please report this.'
              );
            },
            askAi: (prompt) => askAiViaBridge(bridgeFactory, prompt),
          },
        );

        if (nlStatus) nlStatus.textContent = '';

        if (nlGenerationStale(langAtDispatch, viewAtDispatch)) return;

        switch (outcome.status) {
          case 'no-request':
            showNlError('Describe the query you want first.');
            nlRequestInput.focus();
            return;
          case 'no-objects':
            showNlError(
              'Could not tell which object you mean.',
              'Type the object API names into the Objects box — for example "Opportunity, Account".',
            );
            nlObjectsInput?.focus();
            return;
          case 'no-schema':
            showNlError(
              `Could not describe ${outcome.objects.join(', ')}.`,
              'Check the API names and that your user can see those objects.',
            );
            return;
          case 'blocked':
            showNlError(outcome.message);
            return;
          case 'unavailable':
            showNlError(outcome.error ?? outcome.message, UNAVAILABLE_GUIDANCE);
            return;
          case 'failed':
            showNlError(outcome.error ?? outcome.message);
            return;
          case 'not-soql':
            showNlError(
              'The assistant did not return a SOQL query.',
              'Try naming the object and the fields you want in the description.',
            );
            return;
          case 'invalid':
            // GUARD(test: extension/test/soql-runner-nl-generate.test.ts::reports an unusable answer instead of pasting it over the draft): an unusable answer would replace the draft
            showNlError(
              `The generated query did not pass the local SOQL checks:\n${outcome.errors.join('\n')}`,
              'Rephrase the description, or copy the query out of the description box and fix it by hand.',
            );
            return;
          case 'generated':
            break;
        }

        editor.setValue(outcome.soql);
        syncLangFromText();
        void runAutocomplete();
        closeNlPanel();
        // GUARD(test: extension/test/soql-runner-nl-generate.test.ts::hands focus to the EDITOR after a successful generation, never to a disabled): focus would not move to the new query
        textarea.focus();
        textarea.setSelectionRange(outcome.soql.length, outcome.soql.length);
        status.textContent = outcome.provider
          ? `Generated by ${outcome.provider} — review it, then Run.`
          : 'Generated — review it, then Run.';
        showToast('Query generated — review it, then Run', { doc, kind: 'success' });
        void recordActivity({
          featureId: SOQL_NL_GENERATE_ID,
          action: 'Generate SOQL',
          // GUARD(test: extension/test/soql-runner-guards.test.ts::records the objects and never the description in the activity log): personal text would be stored in the activity log
          resource: outcome.objects.join(', '),
          status: 'success',
        });
      } catch (err) {
        if (nlStatus) nlStatus.textContent = '';
        if (nlGenerationStale(langAtDispatch, viewAtDispatch)) return;
        showNlError(err);
      } finally {
        nlBusy = false;
        if (nlRunBtn) {
          nlRunBtn.disabled = false;
          setLabel(nlRunBtn, 'Generate');
        }
      }
    }

    const runRow = doc.createElement('div');
    runRow.classList.add('sfdt-row', 'sfdt-snug');
    const runBtn = button({ label: 'Run', iconName: 'play', variant: 'primary', doc });
    const explainBtn = button({ label: 'Explain', iconName: 'chart', title: EXPLAIN_TITLE, doc });
    const bookmarkBtn = button({ label: 'Save', iconName: 'star', doc });
    bookmarkBtn.addEventListener('click', async () => {
      const q = textarea.value.trim();
      if (!q) {
        showToast('Enter a query to bookmark first', { doc, kind: 'warning' });
        return;
      }
      const name = win.prompt('Enter a name for this bookmark:', 'My Saved Query');
      if (name) {
        await pushSavedQuery({ name, q, api: effectiveMode(), lang });
        showToast('Query bookmarked successfully', { doc, kind: 'success' });
      }
    });
    const status = doc.createElement('span');
    status.setAttribute('role', 'status');
    status.setAttribute('aria-live', 'polite');
    status.className = 'sfdt-muted';
    runRow.appendChild(runBtn);
    runRow.appendChild(explainBtn);
    runRow.appendChild(bookmarkBtn);
    runRow.appendChild(status);
    main.appendChild(runRow);

    const errorPanel = renderSfError(null, { doc });
    errorPanel.style.display = 'none';
    main.appendChild(errorPanel);

    const deleteReport = doc.createElement('div');
    deleteReport.style.display = 'none';
    main.appendChild(deleteReport);

    const explainPanel = doc.createElement('div');
    explainPanel.classList.add('sfdt-frame');
    explainPanel.style.display = 'none';
    main.appendChild(explainPanel);

    const resultsWrap = doc.createElement('div');
    resultsWrap.classList.add('sfdt-frame');
    resultsWrap.style.display = 'none';
    main.appendChild(resultsWrap);

    let records: Array<Record<string, unknown>> = [];
    let groups: SoslGroup[] = [];
    let lastEnvelope: QueryEnvelope<Record<string, unknown>> | null = null;
    let pagesLoaded = 0;
    let exportController: AbortController | null = null;

    // GUARD(test: extension/test/soql-runner-bulk-delete.test.ts::refuses to start a second group’s delete while one is running): two deletes could run at once
    let deleteInFlight = false;
    let deleteController: AbortController | null = null;
    /**
     * Why the current run was stopped, if it was.
     *
     * Recorded before the abort, because the three reasons need different
     * reporting and `signal.aborted` cannot tell them apart. The one that
     * matters is `superseded`: by the time that outcome comes back the table
     * the delete belongs to has already been replaced, so the status line and
     * the report panel would describe rows that are no longer on screen.
     */
    let deleteStop: DeleteStop | null = null;

    const cancelDeleteBtn = button({
      label: 'Cancel',
      ariaLabel: 'Stop deleting',
      iconName: 'close',
      variant: 'danger',
      small: true,
      doc,
      onClick: () => stopBulkDelete('canceled'),
    });
    cancelDeleteBtn.style.display = 'none';

    /**
     * Stop an in-flight delete between waves.
     *
     * A confirmed delete used to have no brake at all: the signal existed and
     * was tested, but nothing ever passed one. Rows already sent are gone —
     * this stops the NEXT wave, which on a few thousand rows is most of them.
     */
    function stopBulkDelete(reason: DeleteStop): void {
      if (!deleteController) return;
      deleteStop = reason;
      deleteController.abort();
    }

    function clearDeleteReport(): void {
      while (deleteReport.firstChild) deleteReport.removeChild(deleteReport.firstChild);
      deleteReport.style.display = 'none';
    }

    function showDeleteReport(text: string): void {
      clearDeleteReport();
      deleteReport.appendChild(renderSfError(text, { doc }));
      deleteReport.style.display = 'block';
    }

    /**
     * Show/label a delete button from the CURRENT rows, and answer whether it
     * should be offered at all.
     *
     * The label is the AC-1 preview: `Delete 12 rows` on the button itself, so
     * the count is on screen before anything is clicked, and again inside the
     * typed phrase. Hidden entirely when the rows do not qualify (no Id column
     * is the common case) rather than shown-and-disabled — a greyed Delete on a
     * result set that can never be deleted is just noise.
     */
    function paintDeleteButton(
      btn: HTMLButtonElement | null,
      rows: ReadonlyArray<Record<string, unknown>>,
      sobject?: string,
    ): void {
      if (!btn) return;
      const planned = planBulkDelete(rows, { sobject });
      if (!planned.ok) {
        btn.style.display = 'none';
        return;
      }
      const n = planned.plan.ids.length;
      setLabel(btn, `Delete ${n} row${n === 1 ? '' : 's'}`);
      btn.setAttribute('aria-label', `Delete ${describePlan(planned.plan)}`);
      // GUARD(test: extension/test/soql-runner-bulk-delete.test.ts::the toolbar tooltip claims only what the extension can observe): the message would claim that the backup reached the disk
      btn.title =
        `Generates a backup CSV of the ${n} row${n === 1 ? '' : 's'} and hands it to your ` +
        `browser — SFDT cannot confirm it reached your disk — then asks you to type ` +
        `"${confirmPhrase(planned.plan)}" before deleting.`;
      btn.style.display = 'inline-block';
    }

    function reportDeleteOutcome(
      outcome: BulkDeleteOutcome,
      prevStatus: string | null,
      stop: DeleteStop | null,
    ): void {
      if (outcome.status === 'ineligible') {
        showToast(REJECTION_MESSAGES[outcome.reason], { doc, kind: 'warning' });
        status.textContent = prevStatus;
        return;
      }
      if (outcome.status === 'backup-failed') {
        // GUARD(test: extension/test/soql-runner-bulk-delete.test.ts::blocks the delete when the download silently no-ops): the user would not learn that nothing was deleted
        showDeleteReport(`${outcome.message}\nNo records were deleted.`);
        showToast('Backup failed — nothing was deleted.', { doc, kind: 'error' });
        status.textContent = prevStatus;
        return;
      }
      if (outcome.status === 'not-confirmed') {
        status.textContent = prevStatus;
        return;
      }
      const failed = outcome.failures.length;
      if (stop === 'superseded') {
        // GUARD(test: extension/test/soql-runner-bulk-delete.test.ts::a new query stops the delete, and says so somewhere that is not the table): an old delete report would describe rows no longer shown
        showToast(
          `Delete stopped by the new query — ${outcome.deleted} of ${outcome.total} ` +
            `${outcome.sobject} record(s) had already been deleted` +
            (failed > 0 ? `, ${failed} failed` : ''),
          { doc, kind: 'warning' },
        );
      } else {
        const report = formatBulkDeleteReport(outcome);
        status.textContent =
          `Deleted ${outcome.deleted} of ${outcome.total} · re-run the query to refresh the table`;
        if (outcome.canceled) {
          // GUARD(test: extension/test/soql-runner-bulk-delete.test.ts::warns rather than congratulating, and shows the report it used to hide): a stopped delete would look like a success
          showDeleteReport(report);
          showToast(
            `Stopped after ${outcome.deleted} of ${outcome.total} ${outcome.sobject} record(s)` +
              (failed > 0 ? ` · ${failed} failed` : ''),
            { doc, kind: 'warning' },
          );
        } else if (failed > 0) {
          showDeleteReport(report);
          showToast(`${failed} row(s) failed to delete`, { doc, kind: 'error' });
        } else {
          showToast(`Deleted ${outcome.deleted} ${outcome.sobject} record(s)`, {
            doc,
            kind: 'success',
          });
        }
      }
      void recordActivity({
        featureId: SOQL_BULK_DELETE_ID,
        action: outcome.canceled ? 'Bulk delete (stopped)' : 'Bulk delete',
        resource: `${outcome.sobject} × ${outcome.total}`,
        // GUARD(test: extension/test/soql-runner-bulk-delete.test.ts::does not record the cancelled run as a success): a stopped delete would be logged as done
        status: failed > 0 || outcome.canceled ? 'failed' : 'success',
      });
    }

    async function startBulkDelete(
      btn: HTMLButtonElement,
      getRecords: () => ReadonlyArray<Record<string, unknown>>,
      /** Drop the confirmed-deleted rows from the backing set and re-render. */
      pruneDeleted: (ids: ReadonlySet<string>) => void,
      sobject?: string,
    ): Promise<void> {
      if (deleteInFlight) return;
      const rows = getRecords();
      const preview = planBulkDelete(rows, { sobject });
      if (!preview.ok) {
        showToast(REJECTION_MESSAGES[preview.reason], { doc, kind: 'warning' });
        return;
      }
      deleteInFlight = true;
      deleteStop = null;
      clearDeleteReport();
      clearError();
      const prevStatus = status.textContent;
      // GUARD(test: extension/test/soql-runner-guards.test.ts::deletes through the transport that was active when Delete was clicked): a delete could go to another API than the rows
      const transport = effectiveMode();
      const controller = new AbortController();
      deleteController = controller;
      let backupName = '';
      try {
        const outcome = await runBulkDelete(rows, {
          sobject,
          signal: controller.signal,
          backup: (plan) => {
            backupName = downloadDeleteBackup(doc, plan);
            return true;
          },
          // GUARD(test: extension/test/soql-runner-bulk-delete.test.ts::is a labelled modal dialog with the phrase spelled out): one click would delete without the typed phrase
          // GUARD(test: extension/test/soql-runner-bulk-delete.test.ts::claims only what it can observe — generated and handed over, not saved to disk): the user would not learn what the backup holds
          confirm: (plan, phrase) =>
            confirmDialog({
              doc,
              title: `Delete ${describePlan(plan)}?`,
              message:
                `This permanently deletes ${describePlan(plan)} from your org and cannot be ` +
                `undone.\n\nA backup CSV was generated and handed to your browser as ` +
                `"${backupName}". SFDT cannot confirm it reached your disk — check your ` +
                `downloads before continuing. It holds only the columns this query selected, ` +
                `so restoring from it restores those columns and no others.\n\n` +
                `Type ${phrase} to confirm.`,
              details: previewIds(plan),
              confirmLabel: `Delete ${describePlan(plan)}`,
              requireTyped: phrase,
            }),
          // GUARD(test: extension/test/soql-runner-bulk-delete.test.ts::returns focus to the Delete button when the dialog is cancelled): focus would go to the page body after the dialog
          onConfirmed: () => {
            btn.disabled = true;
            cancelDeleteBtn.style.display = 'inline-block';
          },
          deleteRecord: (id, plan) =>
            api.apiRequest(
              'DELETE',
              buildDeleteEndpoint(api.apiVersion, plan.sobject, id, transport),
            ),
          onProgress: ({ deleted, failed, total }) => {
            // GUARD(test: extension/test/soql-runner-bulk-delete.test.ts::a new query stops the delete, and says so somewhere that is not the table): late delete progress would overwrite a new result
            if (deleteStop !== null) return;
            status.textContent = `Deleting… ${deleted + failed} of ${total}${
              failed > 0 ? ` · ${failed} failed` : ''
            }`;
          },
        });
        const stop = deleteStop;
        reportDeleteOutcome(outcome, prevStatus, stop);
        if (outcome.status === 'done' && outcome.deletedIds.length > 0 && stop !== 'superseded') {
          // GUARD(test: extension/test/soql-runner-bulk-delete.test.ts::hands focus to Run when the completed delete takes the trigger off screen): the next delete would count rows that are already gone
          pruneDeleted(new Set(outcome.deletedIds));
          // GUARD(test: extension/test/soql-runner-bulk-delete.test.ts::hands focus to Run when the completed delete takes the trigger off screen): focus would be lost when the button disappears
          if (!btn.isConnected || btn.style.display === 'none') runBtn.focus();
        }
      } finally {
        btn.disabled = false;
        cancelDeleteBtn.style.display = 'none';
        if (deleteController === controller) deleteController = null;
        deleteInFlight = false;
      }
    }

    /** First few Ids for the dialog's detail list — enough to recognise, not a dump. */
    function previewIds(plan: BulkDeletePlan): string[] {
      const CAP = 5;
      const shown = plan.ids.slice(0, CAP).map(String);
      const rest = plan.ids.length - shown.length;
      return rest > 0 ? [...shown, `…and ${rest} more`] : shown;
    }

    /**
     * The shared result toolbar: Copy CSV / Export CSV / Copy JSON / Copy for
     * Excel over a record set — plus, when C-P4-2 is switched on and the rows
     * qualify, Delete rows. ONE definition, used twice — once for the flat
     * SOQL result set in the footer, and once per SOSL object group, so
     * copy/export apply per group without a second toolbar or a second
     * serialiser (the P1-3 `recordsToCsv`/`recordsToJson`/`recordsToTsv` are
     * the only serialisers in either path).
     *
     * `scope` names the record set for accessible labels and toasts ("Copy
     * Account rows as CSV") — the visible button text stays identical in both
     * places so the toolbar reads the same wherever it appears. `sobject` names
     * the object for row sets that don't carry `attributes` (the SOSL groups
     * strip it), and is what the delete plan uses instead of guessing.
     */
    function createResultActions(opts: {
      getRecords: () => Array<Record<string, unknown>>;
      filePrefix: string;
      scope?: string;
      sobject?: string;
      /**
       * Remove the rows a completed delete confirmed gone, then re-render.
       * Only needed by a toolbar that offers Delete; omitted elsewhere.
       */
      pruneDeleted?: (ids: ReadonlySet<string>) => void;
    }): {
      copyCsv: HTMLButtonElement;
      exportCsv: HTMLButtonElement;
      copyJson: HTMLButtonElement;
      copyExcel: HTMLButtonElement;
      /** null whenever the feature is switched off — the control is never built. */
      deleteRows: HTMLButtonElement | null;
      all: HTMLButtonElement[];
    } {
      const { getRecords, filePrefix, scope } = opts;
      const of = scope ? `${scope} ` : '';
      const mk = (
        label: string,
        ariaLabel: string,
        iconName: string,
        onClick: () => void | Promise<void>,
      ): HTMLButtonElement =>
        button({ label, ariaLabel, iconName, small: true, doc, onClick: () => void onClick() });
      const copyText = async (text: string, what: string): Promise<void> => {
        const n = getRecords().length;
        await copyToClipboard(text, { doc, win: win, label: `${n} ${of}row${n === 1 ? '' : 's'} ${what}` });
      };
      const copyCsv = mk('Copy CSV', `Copy ${of}rows as CSV`, 'clipboard', () =>
        copyText(recordsToCsv(getRecords()), 'as CSV'));
      const exportCsv = mk('Export CSV', `Download ${of}rows as a CSV file`, 'export', () => {
        const stamp = new Date().toISOString().replace(/[:.]/g, '-');
        triggerDownload(doc, `${filePrefix}-${stamp}.csv`, recordsToCsv(getRecords()), 'text/csv');
      });
      const copyJson = mk('Copy JSON', `Copy ${of}rows as JSON`, 'code', () =>
        copyText(recordsToJson(getRecords()), 'as JSON'));
      const copyExcel = mk('Copy for Excel', `Copy ${of}rows for Excel`, 'table', () =>
        copyText(recordsToTsv(getRecords()), 'for Excel'));

      // GUARD(test: extension/test/soql-runner-bulk-delete.test.ts::does not build the control at all for a user who has not opted in): a hidden delete button could still be clicked
      let deleteRows: HTMLButtonElement | null = null;
      if (bulkDeleteEnabled) {
        const btn: HTMLButtonElement = button({
          label: 'Delete rows',
          ariaLabel: `Delete ${of}rows`,
          iconName: 'trash',
          variant: 'danger',
          small: true,
          doc,
          onClick: () =>
            void startBulkDelete(
              btn,
              getRecords,
              opts.pruneDeleted ?? (() => {}),
              opts.sobject,
            ),
        });
        deleteRows = btn;
      }

      const all = [copyCsv, exportCsv, copyJson, copyExcel];
      if (deleteRows) all.push(deleteRows);
      return { copyCsv, exportCsv, copyJson, copyExcel, deleteRows, all };
    }

    const mainActions = createResultActions({
      getRecords: () => records,
      filePrefix: 'soql',
      pruneDeleted: (ids) => {
        records = records.filter((row) => {
          const id = rowRecordId(row);
          return id === null || !ids.has(id);
        });
        renderResults();
      },
    });
    const {
      copyCsv: copyCsvBtn,
      exportCsv: exportCsvBtn,
      copyJson: copyJsonBtn,
      copyExcel: copyExcelBtn,
      deleteRows: deleteRowsBtn,
    } = mainActions;
    for (const btn of mainActions.all) btn.style.display = 'none';

    const footer = toolbar(doc, true);
    const loadMoreBtn = button({ label: 'Load more', iconName: 'chevron', small: true, doc });
    loadMoreBtn.style.display = 'none';
    const exportAllBtn = button({
      label: 'Export all as CSV',
      iconName: 'export',
      title: 'Follow pagination to the end and download every row',
      small: true,
      doc,
    });
    exportAllBtn.style.display = 'none';
    const cancelExportBtn = button({
      label: 'Cancel',
      ariaLabel: 'Cancel export',
      iconName: 'close',
      variant: 'danger',
      small: true,
      doc,
    });
    cancelExportBtn.style.display = 'none';
    const langGraphBtn = button({ label: 'LangGraph Node', iconName: 'graph', small: true, doc });
    langGraphBtn.style.display = 'none';
    footer.appendChild(loadMoreBtn);
    footer.appendChild(copyCsvBtn);
    footer.appendChild(exportCsvBtn);
    footer.appendChild(exportAllBtn);
    footer.appendChild(cancelExportBtn);
    footer.appendChild(copyJsonBtn);
    footer.appendChild(copyExcelBtn);
    footer.appendChild(langGraphBtn);
    if (deleteRowsBtn) {
      footer.appendChild(deleteRowsBtn);
      footer.appendChild(cancelDeleteBtn);
    }

    if (historyEnabled) {
      const clearHistBtn = button({
        label: 'Clear history',
        iconName: 'trash',
        variant: 'danger',
        small: true,
        doc,
        onClick: () => {
          void (async () => {
            await clearSoqlHistory();
            showToast('Query history cleared', { doc, kind: 'success' });
          })();
        },
      });
      clearHistBtn.classList.add('sfdt-toolbar-end');
      footer.appendChild(clearHistBtn);
    }
    body.appendChild(footer);

    view = presentView({
      title: 'SOQL Query Runner',
      iconName: 'database',
      body,
      doc,
      width: '860px',
      onClose: () => {
        view = null;
        activeTextarea = null;
        unsubscribeDescribe();
        // GUARD(test: extension/test/soql-runner-bulk-delete.test.ts::stops a running delete when the runner is closed): rows would be deleted with nowhere to report it
        stopBulkDelete('closed');
        // GUARD(test: extension/test/soql-runner-guards.test.ts::releases the Escape listener when the runner closes): the next view would not receive Escape
        closeNlPanel();
      },
    });

    function abortExport(): void {
      if (!exportController) return;
      exportController.abort();
      exportController = null;
      exportAllBtn.disabled = false;
      cancelExportBtn.style.display = 'none';
    }

    // GUARD(test: extension/test/soql-runner-guards.test.ts::ignores Ctrl+Enter while a query is running): Ctrl+Enter would start a second run
    let busy = false;
    function setBusy(next: boolean): void {
      busy = next;
      runBtn.disabled = next;
      // GUARD(test: extension/test/soql-runner-guards.test.ts::keeps Explain disabled after a SOSL run): Explain would be offered for a search
      explainBtn.disabled = next || lang === 'sosl';
    }

    function hideResultActions(): void {
      for (const btn of [
        loadMoreBtn,
        copyCsvBtn,
        exportCsvBtn,
        exportAllBtn,
        cancelExportBtn,
        copyJsonBtn,
        copyExcelBtn,
        langGraphBtn,
        ...(deleteRowsBtn ? [deleteRowsBtn] : []),
      ]) {
        btn.style.display = 'none';
      }
    }

    // GUARD(test: extension/test/soql-runner-guards.test.ts::shows the org text and our advice as separate lines when a query fails): the org text and our advice would become one line
    function showError(message: unknown): void {
      abortExport();
      setSfError(errorPanel, message, { doc });
      errorPanel.style.display = 'block';
      resultsWrap.style.display = 'none';
      explainPanel.style.display = 'none';
      hideResultActions();
    }

    function clearError(): void {
      clearSfError(errorPanel);
      errorPanel.style.display = 'none';
    }

    function showCellMenu(element: HTMLElement, id: string) {
      const items: MenuAction[] = [
        {
          label: 'Copy Id',
          iconName: 'clipboard',
          onSelect: async () => {
            await copyToClipboard(id, { doc, win, label: 'Id' });
            showToast('Id copied to clipboard', { doc, kind: 'success' });
          },
        },
        {
          label: 'Query this record',
          iconName: 'database',
          onSelect: () => {
            const fromMatch = /from\s+([a-z0-9_]+)/i.exec(textarea.value);
            const sobj = fromMatch ? fromMatch[1] : 'SObject';
            editor.setValue(`SELECT Id FROM ${sobj} WHERE Id = '${id}'`);
            textarea.focus();
            void runAutocomplete();
          },
        },
      ];

      // GUARD(test: extension/test/soql-runner.test.ts::decorates cell text matching ID and shows options menu): the menu would offer a row that does nothing
      if (options.inspectRecord) {
        items.push({
          label: 'View all fields',
          iconName: 'record',
          onSelect: () => void options.inspectRecord?.(id),
        });
      }

      items.push({
        label: 'Open in Salesforce',
        iconName: 'external',
        separatorBefore: true,
        onSelect: () => {
          win.open(`https://${win.location.host}/${id}`, '_blank', 'noopener');
        },
      });

      openMenu({ anchor: element, items, label: `Actions for ${id}`, doc, win });
    }

    function emptyNote(text: string): HTMLDivElement {
      const empty = doc.createElement('div');
      empty.classList.add('sfdt-prose', 'sfdt-muted');
      empty.textContent = text;
      return empty;
    }

    function buildRecordsTable(rows: ReadonlyArray<Record<string, unknown>>): HTMLTableElement {
      const cols = columnsFromRecords(rows);
      const table = doc.createElement('table');
      table.className = 'sfdt-table';
      const thead = doc.createElement('thead');
      const headRow = doc.createElement('tr');
      for (const c of cols) {
        const th = doc.createElement('th');
        th.textContent = c;
        th.style.cssText = 'position: sticky; top: 0; z-index: 1;';
        headRow.appendChild(th);
      }
      thead.appendChild(headRow);
      table.appendChild(thead);
      const tbody = doc.createElement('tbody');
      for (const r of rows) {
        const tr = doc.createElement('tr');
        for (const c of cols) {
          const td = doc.createElement('td');
          const raw = formatCell(r[c]);
          if (isRecordId(raw)) {
            const link = doc.createElement('button');
            link.type = 'button';
            link.textContent = raw.length > 200 ? raw.slice(0, 200) + '…' : raw;
            link.setAttribute('aria-haspopup', 'menu');
            link.setAttribute('aria-label', `Actions for ${raw}`);
            link.style.cssText =
              'border: 0; background: none; padding: 0; font: var(--sfdt-type-code-sm); color: var(--sfdt-color-brand-text); text-decoration: underline; cursor: pointer;';
            link.addEventListener('click', () => showCellMenu(link, raw));
            td.appendChild(link);
          } else {
            td.textContent = raw.length > 200 ? raw.slice(0, 200) + '…' : raw;
          }
          td.title = raw;
          td.classList.add('sfdt-align-top');
          tr.appendChild(td);
        }
        tbody.appendChild(tr);
      }
      table.appendChild(tbody);
      return table;
    }

    function renderResults(): void {
      explainPanel.style.display = 'none';
      while (resultsWrap.firstChild) resultsWrap.removeChild(resultsWrap.firstChild);
      if (records.length === 0) {
        hideResultActions();
        resultsWrap.appendChild(emptyNote('No rows.'));
        resultsWrap.style.display = 'block';
        return;
      }
      resultsWrap.appendChild(buildRecordsTable(records));
      resultsWrap.style.display = 'block';
      copyCsvBtn.style.display = 'inline-block';
      exportCsvBtn.style.display = 'inline-block';
      exportAllBtn.style.display = 'inline-block';
      copyJsonBtn.style.display = 'inline-block';
      copyExcelBtn.style.display = 'inline-block';
      langGraphBtn.style.display = 'inline-block';
      // GUARD(test: extension/test/soql-runner-bulk-delete.test.ts::offers it, labelled with the row count, once the user opts in): Delete would be offered for rows without Ids
      paintDeleteButton(deleteRowsBtn, records);
      const canPaginate =
        !!lastEnvelope && lastEnvelope.done === false && !!lastEnvelope.nextRecordsUrl;
      loadMoreBtn.style.display = canPaginate && pagesLoaded < PAGE_CAP ? 'inline-block' : 'none';
    }

    // GUARD(test: extension/test/soql-runner-guards.test.ts::hides the SOQL footer actions when search groups render): the footer would act on an empty result set
    function renderGroupedResults(): void {
      explainPanel.style.display = 'none';
      hideResultActions();
      while (resultsWrap.firstChild) resultsWrap.removeChild(resultsWrap.firstChild);
      if (groups.length === 0) {
        resultsWrap.appendChild(emptyNote('No matches.'));
        resultsWrap.style.display = 'block';
        return;
      }
      for (const group of groups) {
        const section = doc.createElement('section');
        section.setAttribute('aria-label', `${group.sobject} results`);
        section.classList.add('sfdt-divider');
        const head = doc.createElement('div');
        head.style.cssText =
          'display: flex; gap: 8px; align-items: center; flex-wrap: wrap; padding: 8px 10px; background: var(--sfdt-color-surface-alt); border-bottom: 1px solid var(--sfdt-color-border);';
        const heading = doc.createElement('h3');
        const n = group.records.length;
        heading.textContent = `${group.sobject} · ${n} row${n === 1 ? '' : 's'}`;
        heading.classList.add('sfdt-subhead');
        head.appendChild(heading);
        const spacer = doc.createElement('span');
        spacer.style.cssText = 'flex: 1;';
        head.appendChild(spacer);
        const groupActions = createResultActions({
          // GUARD(test: extension/test/soql-runner-guards.test.ts::cleans the object name before it becomes a search export filename): a bad object name would reach a file name
          filePrefix: `sosl-${group.sobject.replace(/[^A-Za-z0-9_]+/g, '_')}`,
          getRecords: () => group.records,
          scope: group.sobject,
          // GUARD(test: extension/test/soql-runner-bulk-delete.test.ts::deletes only that group’s rows, against that group’s object): the delete plan would refuse every search row
          sobject: group.sobject,
          pruneDeleted: (ids) => {
            group.records = group.records.filter((row) => {
              const id = rowRecordId(row);
              return id === null || !ids.has(id);
            });
            // GUARD(test: extension/test/soql-runner-bulk-delete.test.ts::drops the emptied group from the view and leaves the other one alone): an empty group would stay after a delete
            groups = groups.filter((g) => g.records.length > 0);
            renderGroupedResults();
          },
        });
        for (const btn of groupActions.all) head.appendChild(btn);
        paintDeleteButton(groupActions.deleteRows, group.records, group.sobject);
        section.appendChild(head);
        section.appendChild(buildRecordsTable(group.records));
        resultsWrap.appendChild(section);
      }
      resultsWrap.style.display = 'block';
    }

    async function renderHistoryMenu(): Promise<void> {
      if (!historyMenu) return;
      while (historyMenu.firstChild) historyMenu.removeChild(historyMenu.firstChild);
      const entries = await readSoqlHistory();
      if (entries.length === 0) {
        const empty = doc.createElement('div');
        empty.classList.add('sfdt-prose', 'sfdt-muted');
        empty.textContent = 'No queries yet.';
        historyMenu.appendChild(empty);
        return;
      }
      for (const entry of entries) {
        const item = doc.createElement('div');
        item.style.cssText =
          'padding: 8px 10px; cursor: pointer; border-bottom: 1px solid var(--sfdt-color-bg); font-family: ui-monospace, monospace; font-size: 11px;';
        const entryMode = entryLang(entry);
        const langBadge = doc.createElement('span');
        langBadge.textContent = entryMode === 'sosl' ? 'SOSL ' : 'SOQL ';
        langBadge.style.cssText =
          'color: var(--sfdt-color-text-weak); font-weight: 600; margin-right: 6px;';
        const badge = doc.createElement('span');
        badge.textContent = entry.api === 'tooling' ? 'TOOL ' : 'REST ';
        badge.style.cssText =
          entry.api === 'tooling'
            ? 'color: var(--sfdt-color-warning-text); font-weight: 600; margin-right: 6px;'
            : 'color: var(--sfdt-color-brand-text); font-weight: 600; margin-right: 6px;';
        const text = doc.createElement('span');
        const trimmed = entry.q.length > 200 ? entry.q.slice(0, 200) + '…' : entry.q;
        text.textContent = trimmed;
        item.appendChild(langBadge);
        item.appendChild(badge);
        item.appendChild(text);
        item.addEventListener('click', () => {
          editor.setValue(entry.q);
          // GUARD(test: extension/test/soql-runner.test.ts::restores a Tooling SOQL entry from SOSL mode, and a SOSL entry leaves the): a stored query would open in the wrong mode
          setLang(entryMode, { explicit: true });
          if (entryMode === 'soql') setMode(entry.api);
          if (historyMenu) historyMenu.style.display = 'none';
          textarea.focus();
        });
        historyMenu.appendChild(item);
      }
    }

    async function renderSavedQueriesMenu(): Promise<void> {
      while (savedQueriesMenu.firstChild) savedQueriesMenu.removeChild(savedQueriesMenu.firstChild);
      const entries = await readSavedQueries();
      if (entries.length === 0) {
        const empty = doc.createElement('div');
        empty.classList.add('sfdt-prose', 'sfdt-muted');
        empty.textContent = 'No bookmarked queries yet.';
        savedQueriesMenu.appendChild(empty);
        return;
      }
      for (const entry of entries) {
        const item = doc.createElement('div');
        item.style.cssText =
          'padding: 8px 10px; cursor: pointer; border-bottom: 1px solid var(--sfdt-color-bg); font-family: ui-monospace, monospace; font-size: 11px; display: flex; justify-content: space-between; align-items: center;';
        
        const contentWrap = doc.createElement('div');
        contentWrap.style.cssText = 'display: flex; align-items: center; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;';
        
        const entryMode = entryLang(entry);
        const langBadge = doc.createElement('span');
        langBadge.textContent = entryMode === 'sosl' ? 'SOSL ' : 'SOQL ';
        langBadge.style.cssText =
          'color: var(--sfdt-color-text-weak); font-weight: 600; margin-right: 6px; flex-shrink: 0;';

        const badge = doc.createElement('span');
        badge.textContent = entry.api === 'tooling' ? 'TOOL ' : 'REST ';
        badge.style.cssText =
          entry.api === 'tooling'
            ? 'color: var(--sfdt-color-warning-text); font-weight: 600; margin-right: 6px; flex-shrink: 0;'
            : 'color: var(--sfdt-color-brand-text); font-weight: 600; margin-right: 6px; flex-shrink: 0;';

        const titleText = doc.createElement('strong');
        titleText.textContent = `${entry.name}: `;
        titleText.style.cssText = 'margin-right: 4px; flex-shrink: 0;';

        const qText = doc.createElement('span');
        qText.textContent = entry.q.length > 100 ? entry.q.slice(0, 100) + '…' : entry.q;
        
        contentWrap.appendChild(langBadge);
        contentWrap.appendChild(badge);
        contentWrap.appendChild(titleText);
        contentWrap.appendChild(qText);
        
        item.appendChild(contentWrap);

        const deleteBtn = button({
          iconName: 'trash',
          ariaLabel: `Delete bookmark ${entry.name}`,
          variant: 'danger',
          small: true,
          doc,
        });
        deleteBtn.addEventListener('click', async (e) => {
          e.stopPropagation();
          if (win.confirm(`Are you sure you want to delete bookmark "${entry.name}"?`)) {
            await deleteSavedQuery(entry.name);
            await renderSavedQueriesMenu();
            showToast('Bookmark deleted', { doc, kind: 'success' });
          }
        });
        item.appendChild(deleteBtn);

        item.addEventListener('click', () => {
          editor.setValue(entry.q);
          setLang(entryMode, { explicit: true });
          if (entryMode === 'soql') setMode(entry.api);
          savedQueriesMenu.style.display = 'none';
          textarea.focus();
        });
        savedQueriesMenu.appendChild(item);
      }
    }

    async function execute(): Promise<void> {
      if (busy) return;
      const soql = textarea.value.trim();
      if (!soql) {
        showError('Enter a SOQL query to run.');
        return;
      }
      // GUARD(test: extension/test/soql-runner-guards.test.ts::a new run stops an export that is still fetching): an old export would finish over a new run
      abortExport();
      // GUARD(test: extension/test/soql-runner-bulk-delete.test.ts::a new query stops the delete, and says so somewhere that is not the table): a delete would continue for rows no longer shown
      stopBulkDelete('superseded');
      clearError();
      // GUARD(test: extension/test/soql-runner-bulk-delete.test.ts::clears a previous delete report when a new query runs): an old delete report would sit beside new rows
      clearDeleteReport();
      setBusy(true);
      status.textContent = 'Running…';
      const t0 = Date.now();
      try {
        if (lang === 'sosl') {
          const found = await runSearch(api, soql);
          const elapsed = Date.now() - t0;
          groups = found;
          records = [];
          lastEnvelope = null;
          pagesLoaded = 0;
          const rows = soslRowCount(found);
          status.textContent = `⏱ ${elapsed} ms · ${rows} row${rows === 1 ? '' : 's'} across ${
            found.length
          } object${found.length === 1 ? '' : 's'}`;
          renderGroupedResults();
        } else {
          const envelope = await runQuery(api, soql, effectiveMode());
          const elapsed = Date.now() - t0;
          const total = envelope.totalSize ?? envelope.size ?? envelope.records.length;
          groups = [];
          records = [...envelope.records];
          lastEnvelope = envelope;
          pagesLoaded = 1;
          status.textContent = `⏱ ${elapsed} ms · ${records.length}${
            envelope.done ? '' : ` of ${total}+`
          } row${records.length === 1 ? '' : 's'}`;
          renderResults();
        }
        if (historyEnabled) {
          await pushSoqlHistory({ q: soql, api: effectiveMode(), lang, ts: Date.now() });
        }
        void recordActivity({
          featureId: 'soql-runner',
          action: lang === 'sosl' ? 'SOSL Search' : 'SOQL Query',
          resource: soql,
          status: 'success',
        });
      } catch (err) {
        void recordActivity({
          featureId: 'soql-runner',
          action: lang === 'sosl' ? 'SOSL Search' : 'SOQL Query',
          resource: soql,
          status: 'failed',
        });
        showError(err);
        status.textContent = '';
      } finally {
        setBusy(false);
      }
    }

    function renderPlan(plans: QueryPlan[]): void {
      while (explainPanel.firstChild) explainPanel.removeChild(explainPanel.firstChild);
      // GUARD(test: extension/test/soql-runner-guards.test.ts::a query plan hides the old table and its Delete button): the footer would switch back to the old table
      resultsWrap.style.display = 'none';
      loadMoreBtn.style.display = 'none';
      copyCsvBtn.style.display = 'none';
      exportCsvBtn.style.display = 'none';
      exportAllBtn.style.display = 'none';
      cancelExportBtn.style.display = 'none';
      copyJsonBtn.style.display = 'none';
      copyExcelBtn.style.display = 'none';
      langGraphBtn.style.display = 'none';
      // GUARD(test: extension/test/soql-runner-guards.test.ts::a query plan hides the old table and its Delete button): Delete would act on rows no longer shown
      if (deleteRowsBtn) deleteRowsBtn.style.display = 'none';
      if (plans.length === 0) {
        const empty = doc.createElement('div');
        empty.classList.add('sfdt-prose', 'sfdt-muted');
        empty.textContent = 'No query plan returned.';
        explainPanel.appendChild(empty);
        explainPanel.style.display = 'block';
        return;
      }

      const fmtNotes = (notes: QueryPlanNote[] | undefined): string => {
        if (!Array.isArray(notes) || notes.length === 0) return '—';
        return notes
          .map((n) => n.description)
          .filter((d): d is string => typeof d === 'string' && d.length > 0)
          .join('\n') || '—';
      };
      const fmt = (v: unknown): string =>
        v === null || v === undefined ? '—' : String(v);

      plans.forEach((plan, i) => {
        const heading = doc.createElement('div');
        heading.style.cssText =
          'padding: 8px 10px; font-weight: 600; font-size: 12px; color: var(--sfdt-color-text-strong); background: var(--sfdt-color-surface-alt); border-bottom: 1px solid var(--sfdt-color-border);';
        heading.textContent = plan.sobjectType
          ? `Plan ${i + 1} · ${plan.sobjectType}${i === 0 ? ' (chosen)' : ''}`
          : `Plan ${i + 1}${i === 0 ? ' (chosen)' : ''}`;
        explainPanel.appendChild(heading);

        const table = doc.createElement('table');
        table.classList.add('sfdt-table');
        const rows: Array<[string, string]> = [
          ['Cardinality', fmt(plan.cardinality)],
          ['SObject cardinality', fmt(plan.sobjectCardinality)],
          ['Leading operation', fmt(plan.leadingOperationType)],
          ['Relative cost', fmt(plan.relativeCost)],
          ['Notes', fmtNotes(plan.notes)],
        ];
        const tbody = doc.createElement('tbody');
        for (const [label, value] of rows) {
          const tr = doc.createElement('tr');
          const th = doc.createElement('th');
          th.scope = 'row';
          th.textContent = label;
          th.style.cssText =
            'text-align: left; padding: 6px 10px; border-bottom: 1px solid var(--sfdt-color-bg); color: var(--sfdt-color-text-weak); font-weight: 600; white-space: nowrap; vertical-align: top; width: 160px;';
          const td = doc.createElement('td');
          td.textContent = value;
          td.style.cssText =
            'padding: 6px 10px; border-bottom: 1px solid var(--sfdt-color-bg); color: var(--sfdt-color-text-strong); white-space: pre-wrap; vertical-align: top;';
          tr.appendChild(th);
          tr.appendChild(td);
          tbody.appendChild(tr);
        }
        table.appendChild(tbody);
        explainPanel.appendChild(table);
      });
      explainPanel.style.display = 'block';
    }

    async function explain(): Promise<void> {
      if (busy) return;
      const soql = textarea.value.trim();
      if (!soql) {
        showError('Enter a SOQL query to explain.');
        return;
      }
      // GUARD(test: extension/test/soql-runner.test.ts::Explain aborts an in-flight export, hides Cancel, and the late export result): an old export would write over the query plan
      abortExport();
      clearError();
      setBusy(true);
      status.textContent = 'Explaining…';
      const t0 = Date.now();
      try {
        const plans = await explainQuery(api, soql, effectiveMode());
        renderPlan(plans);
        status.textContent = `⏱ ${Date.now() - t0} ms · query plan`;
      } catch (err) {
        showError(err);
        status.textContent = '';
      } finally {
        setBusy(false);
      }
    }

    async function loadMore(): Promise<void> {
      if (!lastEnvelope?.nextRecordsUrl || lastEnvelope.done) return;
      // GUARD(test: extension/test/soql-runner-guards.test.ts::loading another page stops an export that is still fetching): an old export would write over the new page
      abortExport();
      if (pagesLoaded >= PAGE_CAP) {
        showToast(`Stopped at ${PAGE_CAP} pages — narrow your query for more.`, {
          doc,
          kind: 'warning',
        });
        loadMoreBtn.style.display = 'none';
        return;
      }
      loadMoreBtn.disabled = true;
      const t0 = Date.now();
      try {
        const next = await api.queryMore<Record<string, unknown>>(lastEnvelope.nextRecordsUrl);
        records = records.concat(next.records);
        lastEnvelope = next;
        pagesLoaded += 1;
        const elapsed = Date.now() - t0;
        const total = next.totalSize ?? next.size ?? records.length;
        status.textContent = `⏱ +${elapsed} ms · ${records.length}${
          next.done ? '' : ` of ${total}+`
        } rows`;
        renderResults();
      } catch (err) {
        showError(err);
      } finally {
        loadMoreBtn.disabled = false;
      }
    }

    let autocompleteState = '';
    async function runAutocomplete(ctrlSpace = false) {
      if (lang === 'sosl') {
        autocompleteState = '';
        return;
      }
      let selStart = textarea.selectionStart;
      const selEnd = textarea.selectionEnd;
      const query = textarea.value;

      const newAutocompleteState = [mode, query, selStart, selEnd].join('$');
      if (newAutocompleteState === autocompleteState && !ctrlSpace) {
        return;
      }
      autocompleteState = newAutocompleteState;

      const searchTerm = selStart !== selEnd
        ? query.substring(selStart, selEnd)
        : query.substring(0, selStart).match(/[a-zA-Z0-9_]*$/)?.[0] ?? '';
      const replaceStart = selEnd - searchTerm.length;

      function sortRank(value: string, title: string) {
        let i = 0;
        if (value.toLowerCase() === searchTerm.toLowerCase()) return i;
        i++;
        if (title.toLowerCase() === searchTerm.toLowerCase()) return i;
        i++;
        if (value.toLowerCase().startsWith(searchTerm.toLowerCase())) return i;
        i++;
        if (title.toLowerCase().startsWith(searchTerm.toLowerCase())) return i;
        i++;
        if (value.toLowerCase().includes('__' + searchTerm.toLowerCase())) return i;
        i++;
        if (value.toLowerCase().includes('_' + searchTerm.toLowerCase())) return i;
        i++;
        if (title.toLowerCase().includes(' ' + searchTerm.toLowerCase())) return i;
        i++;
        return i;
      }
      
      function resultsSort(a: AutocompleteSuggestion, b: AutocompleteSuggestion) {
        return sortRank(a.value, a.title) - sortRank(b.value, b.title) || (a.rank ?? 0) - (b.rank ?? 0) || a.value.localeCompare(b.value);
      }

      const textBefore = query.substring(0, replaceStart);
      if (textBefore.match(/(^|\s)from\s*$/i)) {
        const globalDesc = describeCache.getGlobal(mode);
        if (globalDesc.status === 'loading') {
          renderAutocompleteUI({ sobjectName: '', title: 'Loading SObjects...', results: [] });
          return;
        }
        if (globalDesc.status === 'error') {
          renderAutocompleteUI({
            sobjectName: '',
            title: globalDesc.error
              ? `Loading SObjects failed: ${globalDesc.error}`
              : 'Loading SObjects failed. Click to retry.',
            results: [{ value: 'Retry', title: 'Retry', autocompleteType: 'retry', suffix: '' }]
          });
          return;
        }
        if (globalDesc.data) {
          const results = globalDesc.data.sobjects
            .filter(sobjectDescribe => 
              sobjectDescribe.name.toLowerCase().includes(searchTerm.toLowerCase()) || 
              sobjectDescribe.label.toLowerCase().includes(searchTerm.toLowerCase())
            )
            .map(sobjectDescribe => ({
              value: sobjectDescribe.name,
              title: sobjectDescribe.label,
              suffix: ' ',
              rank: 1,
              autocompleteType: 'object',
              dataType: ''
            }))
            .sort(resultsSort);

          renderAutocompleteUI({
            sobjectName: '',
            title: 'Objects suggestions:',
            results
          });
          return;
        }
      }

      let sobjectName = '';
      let isAfterFrom = false;
      let fromKeywordMatch = /(^|\s)from\s+([a-z0-9_]*)/i.exec(query);
      const findKeywordMatch = /(^|\s)find\s+([a-z0-9_]*)/i.exec(query);
      const graphKeywordMatch = /(^|\s)uiapi\s+([a-z0-9_]*)/i.exec(query);
      if (fromKeywordMatch) {
        sobjectName = fromKeywordMatch[2] ?? '';
        isAfterFrom = replaceStart > fromKeywordMatch.index + 1;
      } else {
        fromKeywordMatch = /^from\s+([a-z0-9_]*)/i.exec(query.substring(selEnd));
        if (fromKeywordMatch) {
          sobjectName = fromKeywordMatch[1] ?? '';
          isAfterFrom = false;
        } else {
          const title = (findKeywordMatch || graphKeywordMatch) ? '' : '"from" keyword not found';
          renderAutocompleteUI({
            sobjectName: '',
            title,
            results: []
          });
          return;
        }
      }

      fromKeywordMatch = /\(\s*select.*\sfrom\s+([a-z0-9_]*)/i.exec(query);
      if (fromKeywordMatch && fromKeywordMatch.index < replaceStart) {
        const subQuery = query.substring(fromKeywordMatch.index, replaceStart);
        if (subQuery.split(')').length < subQuery.split('(').length) {
          sobjectName = fromKeywordMatch[1] ?? '';
          isAfterFrom = replaceStart > fromKeywordMatch.index + fromKeywordMatch[0].length;
        }
      }

      if (!sobjectName) {
        renderAutocompleteUI({ sobjectName: '', title: 'Enter SObject name after FROM', results: [] });
        return;
      }

      const sobjectDesc = describeCache.getSObject(mode, sobjectName);
      if (sobjectDesc.status === 'loading') {
        renderAutocompleteUI({
          sobjectName,
          title: `Loading ${sobjectName} metadata...`,
          results: []
        });
        return;
      }
      if (sobjectDesc.status === 'error') {
        renderAutocompleteUI({
          sobjectName,
          title: sobjectDesc.error
            ? `Loading ${sobjectName} metadata failed: ${sobjectDesc.error}`
            : `Loading ${sobjectName} metadata failed. Click to retry.`,
          results: [{ value: 'Retry', title: 'Retry', autocompleteType: 'retry', suffix: '' }]
        });
        return;
      }

      let contextEnd = replaceStart;
      let isFieldValue = query.substring(0, replaceStart).match(/\s*[<>=!]+\s*('?[^'\s]*)$/);
      const isInWithValues = query.substring(0, replaceStart).match(/\s*in\s*\(\s*(?:(?:'[^']*'\s*,\s*)+|')('?[^'\s]*)$/i);
      let inValuesUtilized = '';
      if (isInWithValues) {
        if (isInWithValues[0] && isInWithValues[0].match(/\s*in\s*\(\s*(?:')$/i)) {
          selStart -= 1;
          isInWithValues[0] = isInWithValues[0].substring(0, isInWithValues[0].length - 1);
        }
        isFieldValue = isInWithValues;
        inValuesUtilized = isInWithValues[0].toLowerCase();
      }

      let fieldName: string | null = null;
      if (isFieldValue) {
        const fieldEnd = replaceStart - isFieldValue[0].length;
        fieldName = query.substring(0, fieldEnd).match(/[a-zA-Z0-9_]*$/)?.[0] ?? '';
        contextEnd = fieldEnd - fieldName.length;
        selStart -= isFieldValue[1]?.length ?? 0;
      }

      let contextSobjectDescribes = [sobjectDesc.data!];
      const contextPath = query.substring(0, contextEnd).match(/[a-zA-Z0-9_.]*$/)?.[0] ?? '';
      const sobjectStatuses = new Map<string, string>();
      let describeError = '';

      if (contextPath) {
        const contextFields = contextPath.split('.');
        contextFields.pop();
        for (const referenceFieldName of contextFields) {
          const newContextSobjectDescribes: SObjectDescribe[] = [];
          for (const currDesc of contextSobjectDescribes) {
            const matchingFields = currDesc.fields.filter(
              f => f.relationshipName && f.relationshipName.toLowerCase() === referenceFieldName.toLowerCase()
            );
            for (const field of matchingFields) {
              for (const referencedSobjectName of field.referenceTo) {
                const res = describeCache.getSObject(mode, referencedSobjectName);
                if (res.data) {
                  newContextSobjectDescribes.push(res.data);
                } else {
                  sobjectStatuses.set(res.status, referencedSobjectName);
                  if (res.status === 'error' && res.error) describeError = res.error;
                }
              }
            }
          }
          contextSobjectDescribes = newContextSobjectDescribes;
        }
      }

      if (contextSobjectDescribes.length === 0) {
        if (sobjectStatuses.has('loading')) {
          renderAutocompleteUI({ sobjectName, title: `Loading ${sobjectStatuses.get('loading')} metadata...`, results: [] });
          return;
        }
        if (sobjectStatuses.has('error')) {
          renderAutocompleteUI({
            sobjectName,
            title: describeError
              ? `Loading ${sobjectStatuses.get('error')} metadata failed: ${describeError}`
              : `Loading ${sobjectStatuses.get('error')} metadata failed. Click to retry.`,
            results: [{ value: 'Retry', title: 'Retry', autocompleteType: 'retry', suffix: '' }]
          });
          return;
        }
        renderAutocompleteUI({ sobjectName, title: `Unknown field: ${sobjectName}.${contextPath}`, results: [] });
        return;
      }

      if (isFieldValue && fieldName) {
        const contextValueFields: { sobjectDescribe: SObjectDescribe; field: FieldDescribe }[] = [];
        for (const currDesc of contextSobjectDescribes) {
          const field = currDesc.fields.find(f => f.name.toLowerCase() === fieldName!.toLowerCase());
          if (field) {
            contextValueFields.push({ sobjectDescribe: currDesc, field });
          }
        }

        if (contextValueFields.length === 0) {
          renderAutocompleteUI({
            sobjectName,
            title: `Unknown field: ${sobjectDesc.data!.name}.${contextPath}${fieldName}`,
            results: []
          });
          return;
        }

        const fieldNamesStr = contextValueFields.map(cv => `${cv.sobjectDescribe.name}.${cv.field.name}`).join(', ');

        if (ctrlSpace) {
          if (contextValueFields.length > 1) {
            renderAutocompleteUI({ sobjectName, title: `Multiple possible fields: ${fieldNamesStr}`, results: [] });
            return;
          }
          const cv = contextValueFields[0]!;
          const escapedSearch = searchTerm.replace(/([\\'])/g, '\\$1');
          let whereClause = `${cv.field.name} LIKE '%${escapedSearch}%'`;
          if (cv.sobjectDescribe.name.toLowerCase() === 'recordtype') {
            let sobject = contextPath.split('.')[0] ?? '';
            sobject = sobject.toLowerCase() === 'recordtype' ? sobjectName : sobject;
            whereClause += sobject ? ` AND SobjectType = '${sobject}'` : '';
          }
          const acQuery = `SELECT ${cv.field.name} FROM ${cv.sobjectDescribe.name} WHERE ${whereClause} GROUP BY ${cv.field.name} LIMIT 100`;

          renderAutocompleteUI({
            sobjectName,
            title: `Loading ${fieldNamesStr} values...`,
            results: []
          });

          const queryPromise = mode === 'tooling'
            ? api.toolingQuery<{ [key: string]: unknown }>(acQuery)
            : api.query<{ [key: string]: unknown }>(acQuery);

          queryPromise
            .then(data => {
              const results = data.records
                .map(record => record[cv.field.name])
                .filter((v): v is string => typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean')
                .map(v => ({
                  value: `'${v}'`,
                  title: String(v),
                  suffix: ' ',
                  rank: 1,
                  autocompleteType: 'fieldValue',
                  dataType: ''
                }))
                .sort(resultsSort);

              renderAutocompleteUI({
                sobjectName,
                title: `${fieldNamesStr} values suggestions:`,
                results
              });
            })
            .catch(err => {
              console.error('Failed to query values', err);
              renderAutocompleteUI({
                sobjectName,
                title: `Error: ${err.message}`,
                results: []
              });
            });

          return;
        }

        const suggestions: AutocompleteSuggestion[] = [];
        for (const { field } of contextValueFields) {
          for (const pv of field.picklistValues) {
            if (!inValuesUtilized.includes(pv.value.toLowerCase())) {
              suggestions.push({
                value: `'${pv.value}'`,
                title: pv.label,
                suffix: ' ',
                rank: 1,
                autocompleteType: 'picklistValue',
                dataType: ''
              });
            }
          }
          if (field.type === 'boolean') {
            suggestions.push({ value: 'true', title: 'true', suffix: ' ', rank: 1, autocompleteType: 'boolean', dataType: '' });
            suggestions.push({ value: 'false', title: 'false', suffix: ' ', rank: 1, autocompleteType: 'boolean', dataType: '' });
          }
          if (field.type === 'date' || field.type === 'datetime') {
            const pad = (n: number, d: number) => ('000' + n).slice(-d);
            const d = new Date();
            if (field.type === 'date') {
              suggestions.push({
                value: `${pad(d.getFullYear(), 4)}-${pad(d.getMonth() + 1, 2)}-${pad(d.getDate(), 2)}`,
                title: 'Today',
                suffix: ' ',
                rank: 1,
                autocompleteType: 'date',
                dataType: ''
              });
            }
            if (field.type === 'datetime') {
              const tzSign = d.getTimezoneOffset() <= 0 ? '+' : '-';
              const tzHours = pad(Math.floor(Math.abs(d.getTimezoneOffset()) / 60), 2);
              const tzMins = pad(Math.abs(d.getTimezoneOffset()) % 60, 2);
              suggestions.push({
                value: `${pad(d.getFullYear(), 4)}-${pad(d.getMonth() + 1, 2)}-${pad(d.getDate(), 2)}T${pad(d.getHours(), 2)}:${pad(d.getMinutes(), 2)}:${pad(d.getSeconds(), 2)}.${pad(d.getMilliseconds(), 3)}${tzSign}${tzHours}:${tzMins}`,
                title: 'Now',
                suffix: ' ',
                rank: 1,
                autocompleteType: 'datetime',
                dataType: ''
              });
            }
            const dateConstants = [
              { value: 'YESTERDAY', title: 'Yesterday' },
              { value: 'TODAY', title: 'Today' },
              { value: 'TOMORROW', title: 'Tomorrow' },
              { value: 'LAST_WEEK', title: 'Last week' },
              { value: 'THIS_WEEK', title: 'This week' },
              { value: 'NEXT_WEEK', title: 'Next week' },
              { value: 'LAST_MONTH', title: 'Last month' },
              { value: 'THIS_MONTH', title: 'This month' },
              { value: 'NEXT_MONTH', title: 'Next month' },
              { value: 'LAST_90_DAYS', title: 'Last 90 days' },
              { value: 'NEXT_90_DAYS', title: 'Next 90 days' },
              { value: 'LAST_N_DAYS:n', title: 'Last N days' },
              { value: 'NEXT_N_DAYS:n', title: 'Next N days' },
              { value: 'NEXT_N_WEEKS:n', title: 'Next N weeks' },
              { value: 'N_DAYS_AGO:n', title: 'N days ago' },
              { value: 'LAST_N_WEEKS:n', title: 'Last N weeks' },
              { value: 'N_WEEKS_AGO:n', title: 'N weeks ago' },
              { value: 'NEXT_N_MONTHS:n', title: 'Next N months' },
              { value: 'LAST_N_MONTHS:n', title: 'Last N months' },
              { value: 'N_MONTHS_AGO:n', title: 'N months ago' },
              { value: 'THIS_QUARTER', title: 'This quarter' },
              { value: 'LAST_QUARTER', title: 'Last quarter' },
              { value: 'NEXT_QUARTER', title: 'Next quarter' },
              { value: 'NEXT_N_QUARTERS:n', title: 'Next N quarters' },
              { value: 'LAST_N_QUARTERS:n', title: 'Last N quarters' },
              { value: 'N_QUARTERS_AGO:n', title: 'N quarters ago' },
              { value: 'THIS_YEAR', title: 'This year' },
              { value: 'LAST_YEAR', title: 'Last year' },
              { value: 'NEXT_YEAR', title: 'Next year' },
              { value: 'NEXT_N_YEARS:n', title: 'Next N years' },
              { value: 'LAST_N_YEARS:n', title: 'Last N years' },
              { value: 'N_YEARS_AGO:n', title: 'N years ago' }
            ];
            for (const dc of dateConstants) {
              suggestions.push({
                value: dc.value,
                title: dc.title,
                suffix: ' ',
                rank: 1,
                autocompleteType: 'variable',
                dataType: ''
              });
            }
          }
          if (field.nillable) {
            suggestions.push({ value: 'null', title: 'null', suffix: ' ', rank: 1, autocompleteType: 'null', dataType: '' });
          }
        }

        const filteredSuggestions = suggestions
          .filter(s => s.value.toLowerCase().includes(searchTerm.toLowerCase()) || s.title.toLowerCase().includes(searchTerm.toLowerCase()))
          .sort(resultsSort);

        renderAutocompleteUI({
          sobjectName,
          title: fieldNamesStr + (filteredSuggestions.length === 0 ? ' values (Press Ctrl+Space to load suggestions):' : ' values:'),
          results: filteredSuggestions
        });
        return;
      }

      if (ctrlSpace) {
        const allMatching = contextSobjectDescribes
          .flatMap(desc => desc.fields)
          .filter(field => field.name.toLowerCase().includes(searchTerm.toLowerCase()) || field.label.toLowerCase().includes(searchTerm.toLowerCase()))
          .map(field => contextPath + field.name);
        
        if (allMatching.length > 0) {
          textarea.focus();
          textarea.setRangeText(allMatching.join(', ') + (isAfterFrom ? ' ' : ''), replaceStart - contextPath.length, selEnd, 'end');
          // GUARD(test: extension/test/soql-runner-guards.test.ts::repaints the highlight after Ctrl+Space inserts every field): the highlight would show the old query
          editor.refresh();
        }
        void runAutocomplete();
        return;
      }

      const fieldSuggestions: AutocompleteSuggestion[] = [];
      for (const desc of contextSobjectDescribes) {
        const fields = desc.fields.filter(
          field => field.name.toLowerCase().includes(searchTerm.toLowerCase()) || field.label.toLowerCase().includes(searchTerm.toLowerCase())
        );
        for (const field of fields) {
          fieldSuggestions.push({
            value: field.name,
            title: field.label,
            suffix: isAfterFrom ? ' ' : ', ',
            rank: 1,
            autocompleteType: 'fieldName',
            dataType: field.type
          });
          if (field.relationshipName) {
            fieldSuggestions.push({
              value: field.relationshipName + '.',
              title: field.label,
              suffix: '',
              rank: 1,
              autocompleteType: 'relationshipName',
              dataType: ''
            });
          }
        }
      }

      const soqlFunctions = [
        'FIELDS(ALL)', 'FIELDS(STANDARD)', 'FIELDS(CUSTOM)',
        'AVG', 'COUNT', 'COUNT_DISTINCT', 'MIN', 'MAX', 'SUM',
        'CALENDAR_MONTH', 'CALENDAR_QUARTER', 'CALENDAR_YEAR',
        'DAY_IN_MONTH', 'DAY_IN_WEEK', 'DAY_IN_YEAR', 'DAY_ONLY',
        'FISCAL_MONTH', 'FISCAL_QUARTER', 'FISCAL_YEAR', 'HOUR_IN_DAY',
        'WEEK_IN_MONTH', 'WEEK_IN_YEAR', 'toLabel', 'convertTimezone',
        'convertCurrency', 'FORMAT', 'GROUPING'
      ];
      for (const fn of soqlFunctions) {
        if (fn.toLowerCase().startsWith(searchTerm.toLowerCase())) {
          if (fn.includes(')')) {
            fieldSuggestions.push({ value: fn, title: fn, suffix: '', rank: 2, autocompleteType: 'variable', dataType: '' });
          } else {
            fieldSuggestions.push({ value: fn, title: fn + '()', suffix: '(', rank: 2, autocompleteType: 'variable', dataType: '' });
          }
        }
      }

      fieldSuggestions.sort(resultsSort);

      const objectNames = contextSobjectDescribes.map(desc => desc.name).join(', ');
      renderAutocompleteUI({
        sobjectName,
        title: `${objectNames} fields suggestions:`,
        results: fieldSuggestions
      });
    }

    function getIconForSuggestion(type: string, dataType: string | undefined): string {
      if (type === 'object') return 'metadata';
      if (type === 'relationshipName') return 'link';
      if (type === 'variable') return 'settings';
      if (type === 'picklistValue') return 'logs';
      if (type === 'boolean') return 'check';
      if (type === 'null') return 'close';
      if (type === 'fieldValue') return 'tag';

      if (type === 'fieldName') {
        switch (dataType?.toLowerCase()) {
          case 'id': return 'record';
          case 'reference': return 'link';
          case 'string':
          case 'textarea': return 'tag';
          case 'int':
          case 'double':
          case 'long':
          case 'currency':
          case 'percent': return 'chart';
          case 'boolean': return 'check';
          case 'date':
          case 'datetime': return 'clock';
          case 'picklist':
          case 'multipicklist': return 'logs';
          case 'phone': return 'user';
          case 'url': return 'external';
          case 'email': return 'export';
          default: return 'code';
        }
      }
      return 'code';
    }

    function renderAutocompleteUI(data: { sobjectName: string; title: string; results: AutocompleteSuggestion[] }) {
      autocompleteTitle.textContent = data.title || '\u00A0';
      
      while (autocompleteResults.firstChild) {
        autocompleteResults.removeChild(autocompleteResults.firstChild);
      }

      if (data.results.length === 0) {
        const none = doc.createElement('span');
        none.style.cssText = 'color: var(--sfdt-color-text-icon); font-size: 12px; font-style: italic;';
        none.textContent = 'No suggestions available';
        autocompleteResults.appendChild(none);
        return;
      }

      for (const item of data.results) {
        const btn = button({
          label: item.value,
          iconName: getIconForSuggestion(item.autocompleteType, item.dataType),
          title: item.title,
          small: true,
          doc,
        });
        btn.classList.add('sfdt-round');
        btn.classList.add('sfdt-nowrap');
        
        btn.addEventListener('click', (e) => {
          e.preventDefault();
          onAutocompleteClick(item);
        });

        autocompleteResults.appendChild(btn);
      }
    }

    function onAutocompleteClick(item: AutocompleteSuggestion) {
      if (item.value === 'Retry') {
        describeCache.clear();
        void runAutocomplete();
        return;
      }

      const selStart = textarea.selectionStart;
      const selEnd = textarea.selectionEnd;
      const query = textarea.value;

      const searchTerm = selStart !== selEnd
        ? query.substring(selStart, selEnd)
        : query.substring(0, selStart).match(/[a-zA-Z0-9_]*$/)?.[0] ?? '';
      const replaceStart = selEnd - searchTerm.length;

      textarea.focus();
      let suffix = item.suffix ?? '';

      const indexFrom = query.toLowerCase().indexOf('from');
      const textAfterSelection = query.substring(selEnd).trim();
      if (suffix.trim() === ',' && (
        query.substring(selEnd, indexFrom).trim().length === 0 ||
        textAfterSelection.startsWith(',') ||
        textAfterSelection.toLowerCase().startsWith('from')
      )) {
        suffix = '';
      }

      textarea.setRangeText(item.value + suffix, replaceStart, selEnd, 'end');
      
      if (item.value.startsWith('FIELDS') && !textarea.value.toLowerCase().includes('limit')) {
        textarea.value += ' LIMIT 200';
      }
      // GUARD(test: extension/test/soql-runner-guards.test.ts::repaints the highlight after a suggestion is picked): the highlight would show the old query
      editor.refresh();

      void runAutocomplete();
    }

    function updateResultsWrap() {
      autocompleteResults.classList.toggle('sfdt-chiprow-wrap', expandAutocomplete);
      if (expandAutocomplete) {
        setLabel(toggleWrapBtn, 'Collapse');
        toggleWrapBtn.setAttribute('aria-expanded', 'true');
      } else {
        setLabel(toggleWrapBtn, 'Expand');
        toggleWrapBtn.setAttribute('aria-expanded', 'false');
      }
    }

    runBtn.addEventListener('click', () => void execute());
    explainBtn.addEventListener('click', () => void explain());
    loadMoreBtn.addEventListener('click', () => void loadMore());
    
    textarea.addEventListener('input', () => {
      syncLangFromText();
      void runAutocomplete();
    });
    textarea.addEventListener('keyup', (e) => {
      if (e.key !== 'Control' && e.key !== 'Meta' && e.key !== 'Shift' && e.key !== 'Alt') {
        syncLangFromText();
        void runAutocomplete();
      }
    });
    textarea.addEventListener('click', () => void runAutocomplete());
    textarea.addEventListener('focus', () => void runAutocomplete());

    textarea.addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
        e.preventDefault();
        void execute();
      }
      if (e.ctrlKey && e.key === ' ') {
        e.preventDefault();
        void runAutocomplete(true);
      }
    });

    cancelExportBtn.addEventListener('click', () => exportController?.abort());
    exportAllBtn.addEventListener('click', async () => {
      const soql = textarea.value.trim();
      if (!soql) return;
      abortExport();
      const controller = new AbortController();
      exportController = controller;
      // GUARD(test: extension/test/soql-runner.test.ts::Explain aborts an in-flight export, hides Cancel, and the late export result): an old export would write over a newer run
      const owns = (): boolean => exportController === controller;
      exportAllBtn.disabled = true;
      cancelExportBtn.style.display = 'inline-block';
      const prevStatus = status.textContent;
      status.textContent = 'Exporting all… fetching page 1';
      try {
        const first = await runQuery(api, soql, effectiveMode());
        // GUARD(test: extension/test/soql-runner-guards.test.ts::a superseded export stays silent when its first page arrives late): an old export would report over a newer run
        if (!owns()) return;
        if (controller.signal.aborted) {
          showToast('Export canceled', { doc, kind: 'warning' });
          status.textContent = prevStatus;
          return;
        }
        const result = await exportAllToCsv(api, first, {
          signal: controller.signal,
          onProgress: ({ pages, rows }) => {
            if (owns()) {
              status.textContent = `Exporting all… ${rows} row${rows === 1 ? '' : 's'} across ${pages} page${pages === 1 ? '' : 's'}`;
            }
          },
        });
        // GUARD(test: extension/test/soql-runner.test.ts::Explain aborts an in-flight export, hides Cancel, and the late export result): an old export would report over a newer run
        if (!owns()) return;
        if (result.canceled) {
          showToast('Export canceled', { doc, kind: 'warning' });
          status.textContent = prevStatus;
          return;
        }
        const stamp = new Date().toISOString().replace(/[:.]/g, '-');
        triggerDownloadBlob(
          doc,
          `soql-all-${stamp}.csv`,
          new Blob(result.parts, { type: 'text/csv' }),
          'text/csv',
        );
        status.textContent = `Exported ${result.rows} row${result.rows === 1 ? '' : 's'} across ${result.pages} page${result.pages === 1 ? '' : 's'}`;
        showToast(`Exported ${result.rows} rows as CSV`, { doc, kind: 'success' });
      } catch (err) {
        if (owns()) {
          showToast(err instanceof Error ? err.message : String(err), { doc, kind: 'error' });
          status.textContent = prevStatus;
        }
      } finally {
        if (owns()) {
          exportAllBtn.disabled = false;
          cancelExportBtn.style.display = 'none';
          exportController = null;
        }
      }
    });
    langGraphBtn.addEventListener('click', async () => {
      const currentSoql = textarea.value.trim();
      const code = generateLangGraphNode(currentSoql, records);
      await copyToClipboard(code, { doc, win: win, label: 'LangGraph node copied to clipboard' });
    });

    const pending = await takePendingQuery();
    if (pending) {
      editor.setValue(pending.q);
      mode = pending.api;
      lang = entryLang(pending);
    }

    activeTextarea = textarea;
    if (pendingFieldFragment) {
      editor.setValue(insertFieldIntoQuery(textarea.value, pendingFieldFragment));
      pendingFieldFragment = null;
    }

    textarea.focus();
    setLang(lang);
  }

  return {
    insertFieldIntoDraft,
    manifest: {
      id: 'soql-runner',
      name: 'SOQL Query Runner',
      contexts: [
        CONTEXTS.SETUP_FLOWS,
        CONTEXTS.SETUP_OTHER,
        CONTEXTS.FLOW_BUILDER,
        CONTEXTS.FLOW_TRIGGER_EXPLORER,
      ],
      settingsSchema: SOQL_RUNNER_SETTINGS_SCHEMA,
    },

    async onActivate() {
      const ctx = detectContext({ location: { href: win.location.href } }, doc);
      if (ctx === CONTEXTS.NONE) {
        showToast('Open a Salesforce page to run SOQL.', { doc, kind: 'warning' });
        return;
      }
      await open();
    },
  };
}

export function _soqlRunnerTestApi() {
  return {
    columnsFromRecords,
    formatCell,
    recordsToCsv,
    exportAllToCsv,
    recordsToJson,
    recordsToTsv,
    generateLangGraphNode,
    downloadDeleteBackup,
    readSoqlHistory,
    writeSoqlHistory,
    pushSoqlHistory,
    clearSoqlHistory,
    readSavedQueries,
    writeSavedQueries,
    pushSavedQuery,
    deleteSavedQuery,
    DescribeCache,
    runQuery,
    runSearch,
    explainQuery,
    insertFieldIntoQuery,
    isSoslQuery,
    detectQueryLang,
    entryLang,
    searchRecordsFrom,
    groupSearchRecords,
    soslRowCount,
    HISTORY_CAP,
    PAGE_CAP,
  };
}
