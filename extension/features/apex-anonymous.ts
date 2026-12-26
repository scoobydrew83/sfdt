import { z } from 'zod';
import { detectContext, CONTEXTS } from '../lib/context-detector.js';
import { escapeSoql } from '../lib/escape.js';
import {
  traceFlagWindow,
  traceFlagCreatePayload,
  traceFlagIsActive,
} from '../lib/trace-flag.js';

export { traceFlagWindow, traceFlagCreatePayload, traceFlagIsActive };
import type { Feature } from '../lib/feature-registry.js';
import { getSalesforceApi, type SalesforceApiClient } from '../lib/salesforce-api.js';
import { currentApiVersion } from '../lib/api-version.js';
import { loadSettings, registerSettingsShape } from '../lib/settings.js';
import { showToast } from '../ui/toast.js';
import { recordActivity } from '../lib/activity-log.js';
import { presentView, type ViewHandle } from '../ui/present-view.js';
import { clearSfError, setSfError } from '../ui/panels.js';
import { parseApexLog } from '../lib/apex-log/index.js';
import type { ParsedLog } from '../lib/apex-log/types.js';
import { presentApexLogAnalyzer } from '../ui/apex-log-analyzer.js';
import { button, setLabel, toolbar } from '../lib/ui-controls.js';
import { createCodeEditor } from '../lib/code-editor.js';
import { createLimitTiles, pickLimitSnapshot } from '../ui/apex-limit-tiles.js';
import { renderApexLogBody } from '../ui/apex-log-console.js';
import { createHistory } from '../lib/history.js';

const APEX_ANONYMOUS_SETTINGS_SCHEMA = z.object({
  historyEnabled: z.boolean().default(true),
  captureLogs: z.boolean().default(true),
});

registerSettingsShape('apex-anonymous', APEX_ANONYMOUS_SETTINGS_SCHEMA);

const HISTORY_STORAGE_KEY = 'apexAnonymous.history';
const SNIPPETS_STORAGE_KEY = 'apexAnonymous.snippets';
const DEBUG_LEVEL_STORAGE_KEY = 'apexAnonymous.debugLevelId';
const HISTORY_CAP = 20;

const DEBUG_LEVEL_DEVELOPER_NAME = 'SFDT_Finest';
const LOG_POLL_ATTEMPTS = 6;
const LOG_POLL_DELAY_MS = 700;

interface HistoryEntry {
  code: string;
  ts: number;
}

export interface ApexSnippet {
  name: string;
  code: string;
}

export interface ExecuteAnonymousResult {
  compiled: boolean;
  compileProblem: string | null;
  success: boolean;
  line: number;
  column: number;
  exceptionMessage: string | null;
  exceptionStackTrace: string | null;
}

interface DebugLevelRow {
  Id: string;
  DeveloperName?: string;
  MasterLabel?: string;
}
interface TraceFlagRow {
  Id: string;
  ExpirationDate: string;
  DebugLevelId: string;
}
interface ApexLogIdRow {
  Id: string;
}

export function buildDebugLevelLookup(): string {
  return `SELECT Id FROM DebugLevel WHERE DeveloperName = '${DEBUG_LEVEL_DEVELOPER_NAME}' LIMIT 1`;
}

export function buildDebugLevelListQuery(): string {
  return 'SELECT Id, DeveloperName, MasterLabel FROM DebugLevel ORDER BY DeveloperName LIMIT 200';
}

export function buildTraceFlagLookup(userId: string): string {
  return (
    'SELECT Id, ExpirationDate, DebugLevelId FROM TraceFlag ' +
    `WHERE TracedEntityId = '${escapeSoql(userId)}' AND LogType = 'DEVELOPER_LOG' ` +
    'ORDER BY ExpirationDate DESC LIMIT 1'
  );
}

export function buildLatestApexLogLookup(userId: string): string {
  return (
    `SELECT Id FROM ApexLog WHERE LogUserId = '${escapeSoql(userId)}' ` +
    'ORDER BY StartTime DESC, Id DESC LIMIT 1'
  );
}

export function debugLevelCreatePayload(): Record<string, string> {
  return {
    DeveloperName: DEBUG_LEVEL_DEVELOPER_NAME,
    MasterLabel: DEBUG_LEVEL_DEVELOPER_NAME,
    ApexCode: 'FINEST',
    ApexProfiling: 'INFO',
    Callout: 'INFO',
    Database: 'INFO',
    System: 'FINE',
    Validation: 'INFO',
    Visualforce: 'INFO',
    Workflow: 'INFO',
  };
}

export function pickNewLogId(latestId: string | null, baselineId: string | null): string | null {
  if (!latestId) return null;
  return latestId === baselineId ? null : latestId;
}

// GUARD(test: extension/test/record-tools-guards.test.ts::never drops an older snippet when another one is saved): saving a snippet would delete an older one
const apexHistory = createHistory<HistoryEntry>(HISTORY_STORAGE_KEY, {
  cap: HISTORY_CAP,
  sameAs: (a, b) => a.code === b.code,
});
const apexSnippets = createHistory<ApexSnippet>(SNIPPETS_STORAGE_KEY, {
  cap: Number.POSITIVE_INFINITY,
  sameAs: (a, b) => a.name === b.name,
});

export const readApexHistory = (): Promise<HistoryEntry[]> => apexHistory.read();
export const pushApexHistory = (entry: HistoryEntry): Promise<void> => apexHistory.push(entry);
export const readApexSnippets = (): Promise<ApexSnippet[]> => apexSnippets.read();
export const pushApexSnippet = (entry: ApexSnippet): Promise<void> => apexSnippets.push(entry);

export async function readSelectedDebugLevelId(): Promise<string> {
  return new Promise((resolve) => {
    chrome.storage.local.get(DEBUG_LEVEL_STORAGE_KEY, (result) => {
      const raw = result?.[DEBUG_LEVEL_STORAGE_KEY];
      resolve(typeof raw === 'string' ? raw : '');
    });
  });
}

export async function writeSelectedDebugLevelId(id: string): Promise<void> {
  return new Promise((resolve) => {
    chrome.storage.local.set({ [DEBUG_LEVEL_STORAGE_KEY]: id }, () => resolve());
  });
}

export function summariseResult(result: ExecuteAnonymousResult): {
  ok: boolean;
  message: string;
} {
  if (!result.compiled) {
    return {
      ok: false,
      message: `Compile error (line ${result.line}, col ${result.column}): ${
        result.compileProblem ?? 'unknown'
      }`,
    };
  }
  if (!result.success) {
    return {
      ok: false,
      message: result.exceptionMessage
        ? `Runtime exception: ${result.exceptionMessage}`
        : 'Execution failed',
    };
  }
  return { ok: true, message: 'Compiled and executed successfully.' };
}

export interface ApexAnonymousOptions {
  doc?: Document;
  win?: Window;
  api?: SalesforceApiClient;
}

export function createApexAnonymousFeature(options: ApexAnonymousOptions = {}): Feature {
  const doc = options.doc ?? document;
  const win = options.win ?? window;
  const api = options.api ?? getSalesforceApi();

  let view: ViewHandle | null = null;

  function close(): void {
    view?.close();
    view = null;
  }

  async function run(code: string): Promise<ExecuteAnonymousResult> {
    return api.apiGet<ExecuteAnonymousResult>(
      `/services/data/${currentApiVersion()}/tooling/executeAnonymous/`,
      { anonymousBody: code },
    );
  }

  function delay(ms: number): Promise<void> {
    return new Promise((resolve) => win.setTimeout(resolve, ms));
  }

  async function getCurrentUserId(): Promise<string | null> {
    try {
      const info = await api.apiGet<{ user_id?: string }>('/services/oauth2/userinfo');
      if (info?.user_id) return info.user_id;
    } catch {
      // GUARD(test: extension/test/record-tools-guards.test.ts::identifies the user through Chatter when userinfo fails): no log would be captured when userinfo fails
    }
    try {
      const me = await api.apiGet<{ id?: string }>(
        `/services/data/${currentApiVersion()}/chatter/users/me`,
      );
      if (me?.id) return me.id;
    } catch {
    }
    return null;
  }

  async function ensureDebugLevelId(): Promise<string> {
    const existing = await api.toolingQuery<DebugLevelRow>(buildDebugLevelLookup());
    if (existing.records[0]?.Id) return existing.records[0].Id;
    const created = await api.apiRequest<{ id?: string }>(
      'POST',
      `/services/data/${currentApiVersion()}/tooling/sobjects/DebugLevel`,
      debugLevelCreatePayload(),
    );
    if (!created?.id) throw new Error('Could not create a DebugLevel for log capture.');
    return created.id;
  }

  // GUARD(test: extension/test/record-tools-guards.test.ts::leaves an active trace flag alone when the user picked no level): an active trace flag would be replaced
  async function ensureTraceFlag(userId: string, selectedDebugLevelId: string | null = null): Promise<void> {
    const now = Date.now();
    const existing = await api.toolingQuery<TraceFlagRow>(buildTraceFlagLookup(userId));
    const current = existing.records[0];
    const active = traceFlagIsActive(current, now);
    if (active && !selectedDebugLevelId) return;
    const debugLevelId = selectedDebugLevelId ?? (await ensureDebugLevelId());
    // GUARD(test: extension/test/apex-anonymous.test.ts::leaves an active flag untouched when its DebugLevel already matches the pick): an unchanged choice would write to the org
    if (active && current?.DebugLevelId === debugLevelId) return;
    if (current?.Id) {
      await api.apiRequest(
        'PATCH',
        `/services/data/${currentApiVersion()}/tooling/sobjects/TraceFlag/${current.Id}`,
        { DebugLevelId: debugLevelId, ...traceFlagWindow(now) },
      );
      return;
    }
    await api.apiRequest(
      'POST',
      `/services/data/${currentApiVersion()}/tooling/sobjects/TraceFlag`,
      traceFlagCreatePayload(userId, debugLevelId, now),
    );
  }

  async function latestLogId(userId: string): Promise<string | null> {
    try {
      const res = await api.toolingQuery<ApexLogIdRow>(buildLatestApexLogLookup(userId));
      return res.records[0]?.Id ?? null;
    } catch {
      return null;
    }
  }

  async function pollForNewLog(userId: string, baselineId: string | null): Promise<string | null> {
    for (let attempt = 0; attempt < LOG_POLL_ATTEMPTS; attempt++) {
      const found = pickNewLogId(await latestLogId(userId), baselineId);
      if (found) return found;
      if (attempt < LOG_POLL_ATTEMPTS - 1) await delay(LOG_POLL_DELAY_MS);
    }
    return null;
  }

  async function fetchLogBody(id: string): Promise<string> {
    return api.apiGetText(
      `/services/data/${currentApiVersion()}/tooling/sobjects/ApexLog/${id}/Body`,
    );
  }

  async function open(): Promise<void> {
    close();

    const settings = await loadSettings();
    // GUARD(test: extension/test/record-tools-guards.test.ts::identifies the user through Chatter when userinfo fails): older settings would switch log capture off
    const config = APEX_ANONYMOUS_SETTINGS_SCHEMA.parse(
      settings.featureSettings?.['apex-anonymous'] ?? {},
    );

    const body = doc.createElement('div');
    body.className = 'sfdt-view-body';

    const bar = toolbar(doc);
    const runBtn = button({
      label: 'Execute',
      iconName: 'play',
      variant: 'primary',
      title: 'Run this Apex (Ctrl/Cmd+Enter)',
      doc,
    });
    const analyzeBtn = button({
      label: 'Run & analyze',
      iconName: 'chart',
      title: 'Run, then open the produced debug log in the profiler',
      doc,
    });
    const saveBtn = button({ label: 'Save snippet', iconName: 'save', doc });
    const openLogBtn = button({ label: 'Open log', iconName: 'logs', doc });
    openLogBtn.style.display = 'none';
    const debugSelect = doc.createElement('select');
    debugSelect.className = 'sfdt-field sfdt-auto';
    const debugDefaultOpt = doc.createElement('option');
    debugDefaultOpt.value = '';
    debugDefaultOpt.textContent = 'SFDT Finest (auto)';
    debugSelect.appendChild(debugDefaultOpt);
    const debugLabel = doc.createElement('label');
    debugLabel.className = 'sfdt-check';
    const debugLabelText = doc.createElement('span');
    debugLabelText.textContent = 'Log level';
    debugLabel.appendChild(debugLabelText);
    debugLabel.appendChild(debugSelect);
    debugSelect.addEventListener('change', () => void writeSelectedDebugLevelId(debugSelect.value));

    // GUARD(test: extension/test/record-tools-guards.test.ts::runs and captures the log when the debug levels cannot be listed): the view would fail when levels cannot be read
    async function populateDebugLevels(): Promise<void> {
      try {
        const stored = await readSelectedDebugLevelId();
        const res = await api.toolingQuery<DebugLevelRow>(buildDebugLevelListQuery());
        for (const row of res.records) {
          if (!row.Id) continue;
          // GUARD(test: extension/test/record-tools-guards.test.ts::lists our own debug level once, as the default option): the managed level would be listed twice
          if (row.DeveloperName === DEBUG_LEVEL_DEVELOPER_NAME) continue;
          const opt = doc.createElement('option');
          opt.value = row.Id;
          opt.textContent = row.MasterLabel || row.DeveloperName || row.Id;
          debugSelect.appendChild(opt);
        }
        if (stored && Array.from(debugSelect.options).some((o) => o.value === stored)) {
          debugSelect.value = stored;
        }
      } catch {
      }
    }

    const hint = doc.createElement('span');
    hint.textContent = 'Ctrl/Cmd+Enter to run';
    hint.className = 'sfdt-muted sfdt-toolbar-end';
    bar.appendChild(runBtn);
    bar.appendChild(analyzeBtn);
    bar.appendChild(saveBtn);
    bar.appendChild(openLogBtn);
    // GUARD(test: extension/test/record-tools-guards.test.ts::waits for the saved debug level before it reads the picker): a fast run would ignore the saved level
    let debugReady: Promise<void> | null = null;
    if (config.captureLogs) {
      bar.appendChild(debugLabel);
      debugReady = populateDebugLevels();
    }
    bar.appendChild(hint);
    body.appendChild(bar);

    const main = doc.createElement('div');
    main.className = 'sfdt-view-main';
    body.appendChild(main);

    const editor = createCodeEditor({
      ariaLabel: 'Anonymous Apex',
      placeholder: "System.debug('Hello');",
      value: "System.debug('Hello from SFDT');",
      doc,
    });
    editor.root.classList.add('sfdt-fill');
    main.appendChild(editor.root);

    const limits = createLimitTiles(doc);
    main.appendChild(limits.el);

    const resultPane = doc.createElement('pre');
    resultPane.className = 'sfdt-console';
    resultPane.style.display = 'none';
    main.appendChild(resultPane);

    const logPane = doc.createElement('pre');
    logPane.className = 'sfdt-console';
    logPane.style.display = 'none';
    main.appendChild(logPane);

    const statusBar = toolbar(doc, true);
    const statusPill = doc.createElement('span');
    const statusText = doc.createElement('span');
    statusText.className = 'sfdt-muted';
    statusBar.appendChild(statusPill);
    statusBar.appendChild(statusText);
    body.appendChild(statusBar);

    function setStatus(
      kind: '' | 'success' | 'warning' | 'error',
      label: string,
      detail = '',
    ): void {
      statusPill.className = kind ? `sfdt-pill sfdt-${kind}` : 'sfdt-pill';
      statusPill.textContent = label;
      statusText.textContent = detail;
    }
    setStatus('', 'Ready');

    let capturedLogId: string | null = null;
    let capturedLogBody: string | null = null;
    let capturedParsed: ParsedLog | null = null;

    view = presentView({
      title: 'Execute Anonymous Apex',
      iconName: 'apex-anonymous',
      body,
      doc,
      width: '860px',
      onClose: () => {
        view = null;
      },
    });

    async function execute(analyze = false): Promise<void> {
      const code = editor.getValue();
      if (!code.trim()) {
        showToast('Enter some Apex to execute.', { doc, kind: 'warning' });
        return;
      }
      const wantCapture = config.captureLogs || analyze;
      runBtn.disabled = true;
      analyzeBtn.disabled = true;
      setLabel(runBtn, 'Running…');
      openLogBtn.style.display = 'none';
      logPane.style.display = 'none';
      capturedLogId = null;
      capturedLogBody = null;
      capturedParsed = null;
      limits.render(null);
      resultPane.style.display = 'none';
      resultPane.className = 'sfdt-console';
      // GUARD(test: extension/test/record-tools-guards.test.ts::a successful run after a failed one is not announced as an error): a good run would be announced as an error
      clearSfError(resultPane);
      setStatus('', 'Running');

      // GUARD(test: extension/test/record-tools-guards.test.ts::runs the Apex when the trace flag cannot be set): the Apex would not run when tracing fails
      let userId: string | null = null;
      let baselineLogId: string | null = null;
      let captureNote = '';
      if (wantCapture) {
        setStatus('', 'Running', 'Preparing debug log…');
        try {
          if (debugReady) await debugReady;
          userId = await getCurrentUserId();
          if (userId) {
            // GUARD(test: extension/test/apex-anonymous.test.ts::honors the persisted DebugLevel pick even with the capture setting off): the chosen level would fall back to the default
            const debugLevelId = debugSelect.value || (await readSelectedDebugLevelId()) || null;
            await ensureTraceFlag(userId, debugLevelId);
            baselineLogId = await latestLogId(userId);
          } else {
            captureNote = 'log not captured (could not identify user)';
          }
        } catch (err) {
          userId = null;
          captureNote = `log capture unavailable: ${
            err instanceof Error ? err.message : String(err)
          }`;
        }
      }

      try {
        setStatus('', 'Running', 'Executing…');
        const result = await run(code);
        const summary = summariseResult(result);
        // GUARD(test: extension/test/record-tools-guards.test.ts::records a compile error as a failed action): a compile error would be logged as success
        void recordActivity({
          featureId: 'apex-anonymous',
          action: 'Execute Anonymous',
          resource: code,
          status: summary.ok ? 'success' : 'failed',
        });
        const kind = summary.ok ? 'success' : 'error';
        const head = summary.ok ? 'Success' : 'Failed';
        setStatus(kind, head);
        const lines = [summary.message];
        if (result.exceptionStackTrace) lines.push('', result.exceptionStackTrace);
        resultPane.textContent = lines.join('\n');
        resultPane.style.display = 'block';
        if (config.historyEnabled) await pushApexHistory({ code, ts: Date.now() });

        if (wantCapture && userId) {
          setStatus(kind, head, 'capturing log…');
          capturedLogId = await pollForNewLog(userId, baselineLogId);
          if (capturedLogId) {
            openLogBtn.style.display = '';
            setStatus(kind, head, 'log ready');
            // GUARD(test: extension/test/apex-anonymous.test.ts::renders tiles from the run’s own log, fetched once): the log would be fetched three times
            let logNote = 'log ready';
            try {
              capturedLogBody = await fetchLogBody(capturedLogId);
              capturedParsed = parseApexLog(capturedLogBody);
              limits.render(pickLimitSnapshot(capturedParsed.limits));
            } catch {
              // GUARD(test: extension/test/apex-anonymous.test.ts::reports the run normally when the log body cannot be read): a log that cannot be read would hide the result
              logNote = 'log captured (body unavailable)';
            }
            setStatus(kind, head, logNote);
            if (analyze) {
              // GUARD(test: extension/test/apex-anonymous.test.ts::restores focus to the Run & analyze button after the analyzer closes): focus would go to the page body on close
              analyzeBtn.disabled = false;
              analyzeBtn.focus();
              if (capturedParsed && capturedLogBody !== null) {
                presentApexLogAnalyzer({
                  parsed: capturedParsed,
                  rawText: capturedLogBody,
                  title: 'Execute Anonymous',
                  doc,
                });
              } else {
                showToast('Could not read the debug log — showing the result instead.', {
                  doc,
                  kind: 'warning',
                });
              }
            }
          } else {
            setStatus(kind, head, 'no log captured');
            if (analyze) {
              showToast('No debug log was produced — showing the result instead.', {
                doc,
                kind: 'warning',
              });
            }
          }
        } else if (captureNote) {
          setStatus(kind, head, captureNote);
          if (analyze) {
            showToast(`Could not analyze — ${captureNote}. Showing the result instead.`, {
              doc,
              kind: 'warning',
            });
          }
        }
      } catch (err) {
        setStatus('error', 'Failed');
        setSfError(resultPane, err, { doc });
        resultPane.style.display = 'block';
      } finally {
        runBtn.disabled = false;
        analyzeBtn.disabled = false;
        setLabel(runBtn, 'Execute');
      }
    }

    runBtn.addEventListener('click', () => void execute());
    analyzeBtn.addEventListener('click', () => void execute(true));
    editor.input.addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
        e.preventDefault();
        void execute();
      }
    });
    saveBtn.addEventListener('click', async () => {
      const name = win.prompt('Snippet name?');
      if (!name) return;
      await pushApexSnippet({ name, code: editor.getValue() });
      showToast(`Saved snippet "${name}"`, { doc, kind: 'success' });
    });
    openLogBtn.addEventListener('click', async () => {
      if (!capturedLogId) return;
      logPane.style.display = 'block';
      // GUARD(test: extension/test/record-tools-guards.test.ts::shows a failed log download as an error and clears it when the retry works): a good retry would be announced as an error
      clearSfError(logPane);
      if (capturedLogBody !== null) {
        renderApexLogBody(logPane, capturedLogBody, doc);
        return;
      }
      logPane.textContent = 'Loading log…';
      try {
        capturedLogBody = await fetchLogBody(capturedLogId);
        renderApexLogBody(logPane, capturedLogBody, doc);
      } catch (err) {
        // GUARD(test: extension/test/record-tools-guards.test.ts::shows a failed log download as an error and clears it when the retry works): a failed download would look like a log
        setSfError(logPane, err, { doc });
      }
    });

    editor.input.focus();
  }

  return {
    manifest: {
      id: 'apex-anonymous',
      name: 'Execute Anonymous Apex',
      contexts: [CONTEXTS.WORKSPACE, CONTEXTS.SETUP_OTHER, CONTEXTS.SETUP_FLOWS],
      settingsSchema: APEX_ANONYMOUS_SETTINGS_SCHEMA,
    },

    async onActivate() {
      const ctx = detectContext({ location: { href: win.location.href } }, doc);
      if (ctx === CONTEXTS.NONE) {
        showToast('Open a Salesforce page or the Workspace to run Apex.', {
          doc,
          kind: 'warning',
        });
        return;
      }
      await open();
    },
  };
}

export function _apexAnonymousTestApi() {
  return {
    summariseResult,
    readApexHistory,
    pushApexHistory,
    readApexSnippets,
    pushApexSnippet,
    HISTORY_CAP,
    DEBUG_LEVEL_DEVELOPER_NAME,
    buildDebugLevelLookup,
    buildDebugLevelListQuery,
    readSelectedDebugLevelId,
    writeSelectedDebugLevelId,
    buildTraceFlagLookup,
    buildLatestApexLogLookup,
    debugLevelCreatePayload,
    traceFlagWindow,
    traceFlagCreatePayload,
    traceFlagIsActive,
    pickNewLogId,
  };
}
