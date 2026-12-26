import { z } from 'zod';
import { detectContext, CONTEXTS } from '../lib/context-detector.js';
import type { Feature } from '../lib/feature-registry.js';
import { getSalesforceApi, type SalesforceApiClient } from '../lib/salesforce-api.js';
import { currentApiVersion } from '../lib/api-version.js';
import { loadSettings, registerSettingsShape } from '../lib/settings.js';
import { showToast } from '../ui/toast.js';
import { presentView, type ViewHandle } from '../ui/present-view.js';
import { parseApexLog } from '../lib/apex-log/index.js';
import { presentApexLogAnalyzer } from '../ui/apex-log-analyzer.js';
import { button, field, glyph, toolbar } from '../lib/ui-controls.js';
import { createLimitTiles, pickLimitSnapshot } from '../ui/apex-limit-tiles.js';
import { renderApexLogBody } from '../ui/apex-log-console.js';
import { confirmDialog } from '../ui/confirm-dialog.js';
import { clearSfError, renderSfError, setSfError } from '../ui/panels.js';

const DEBUG_LOG_SETTINGS_SCHEMA = z.object({
  pageSize: z.number().int().min(1).max(200).default(50),
});

registerSettingsShape('debug-log-viewer', DEBUG_LOG_SETTINGS_SCHEMA);

export const AUTO_REFRESH_INTERVAL_MS = 15_000;

export function buildLogDeleteEndpoint(id: string): string {
  return `/services/data/${currentApiVersion()}/tooling/sobjects/ApexLog/${id}`;
}

export interface ApexLogRow {
  Id: string;
  Operation: string;
  Application: string;
  Status: string;
  LogLength: number;
  DurationMilliseconds: number;
  StartTime: string;
  LogUser?: { Name?: string };
}

export function buildApexLogQuery(limit: number): string {
  const safeLimit = Math.max(1, Math.min(200, Math.floor(limit)));
  return (
    'SELECT Id, LogUser.Name, Operation, Application, Status, LogLength, ' +
    'DurationMilliseconds, StartTime FROM ApexLog ORDER BY StartTime DESC ' +
    `LIMIT ${safeLimit}`
  );
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

export const MAX_IMPORT_BYTES = 30 * 1024 * 1024;

// GUARD(test: extension/test/debug-log-import.test.ts::rejects a non-log file with a friendly note and never opens the analyzer): an empty analyzer would open over a wrong file
export function importApexLogText(
  text: string,
  fileName: string,
  doc: Document,
): ViewHandle | null {
  if (!text.trim()) {
    showToast(`"${fileName}" is empty — nothing to analyze.`, { doc, kind: 'warning' });
    return null;
  }
  const parsed = parseApexLog(text);
  if (parsed.apiVersion === null && parsed.events.length === 0) {
    showToast(`"${fileName}" doesn't look like an Apex debug log.`, { doc, kind: 'warning' });
    return null;
  }
  return presentApexLogAnalyzer({ parsed, rawText: text, title: fileName, doc });
}

export interface DebugLogViewerOptions {
  doc?: Document;
  win?: Window;
  api?: SalesforceApiClient;
  onManageTraceFlags?: () => void;
}

export function createDebugLogViewerFeature(options: DebugLogViewerOptions = {}): Feature {
  const doc = options.doc ?? document;
  const win = options.win ?? window;
  const api = options.api ?? getSalesforceApi();
  const onManageTraceFlags = options.onManageTraceFlags;

  let view: ViewHandle | null = null;
  let autoTimer: ReturnType<typeof setInterval> | null = null;

  function stopAutoRefresh(): void {
    if (autoTimer !== null) {
      clearInterval(autoTimer);
      autoTimer = null;
    }
  }

  function close(): void {
    stopAutoRefresh();
    view?.close();
    view = null;
  }

  async function fetchBody(id: string): Promise<string> {
    return api.apiGetText(`/services/data/${currentApiVersion()}/tooling/sobjects/ApexLog/${id}/Body`);
  }

  async function open(): Promise<void> {
    close();

    const settings = await loadSettings();
    const config = (settings.featureSettings?.['debug-log-viewer'] ?? {
      pageSize: 50,
    }) as z.infer<typeof DEBUG_LOG_SETTINGS_SCHEMA>;

    const body = doc.createElement('div');
    body.className = 'sfdt-view-body';

    const bar = toolbar(doc);

    const filterField = field({
      placeholder: 'Filter logs…',
      ariaLabel: 'Filter debug logs',
      doc,
    });
    filterField.classList.add('sfdt-toolbar-grow');

    const autoLabel = doc.createElement('label');
    autoLabel.className = 'sfdt-check';
    const autoToggle = doc.createElement('input');
    autoToggle.type = 'checkbox';
    const autoText = doc.createElement('span');
    autoText.textContent = 'Auto-refresh (15s)';
    autoLabel.append(autoToggle, autoText);

    const deleteBtn = button({
      label: 'Delete all logs',
      iconName: 'trash',
      variant: 'danger',
      ariaLabel: 'Delete all debug logs',
      small: true,
      doc,
    });
    const refreshBtn = button({
      iconName: 'refresh',
      title: 'Refresh',
      ariaLabel: 'Refresh',
      small: true,
      doc,
    });

    bar.appendChild(filterField);
    bar.appendChild(autoLabel);
    if (onManageTraceFlags) {
      bar.appendChild(
        button({
          label: 'Trace flags',
          iconName: 'flag',
          ariaLabel: 'Manage trace flags',
          small: true,
          onClick: () => onManageTraceFlags(),
          doc,
        }),
      );
    }
    bar.appendChild(deleteBtn);
    bar.appendChild(refreshBtn);
    body.appendChild(bar);

    const main = doc.createElement('div');
    main.className = 'sfdt-view-main';
    body.appendChild(main);

    const importZone = doc.createElement('div');
    importZone.className = 'sfdt-drop';
    const importLabel = doc.createElement('label');
    importLabel.className = 'sfdt-check';
    importLabel.appendChild(glyph('upload', 16, doc));
    const importText = doc.createElement('span');
    importText.textContent = 'Import log';
    const importInput = doc.createElement('input');
    importInput.type = 'file';
    importInput.accept = '.log,.txt';
    importInput.setAttribute('aria-label', 'Import a debug log file from disk');
    importLabel.append(importText, importInput);
    const importHint = doc.createElement('span');
    importHint.textContent = 'or drop a .log/.txt file here — analyzed locally, no org needed';
    importZone.append(importLabel, importHint);
    main.appendChild(importZone);

    const tableWrap = doc.createElement('div');
    tableWrap.className = 'sfdt-scrollbox';
    tableWrap.style.maxHeight = '320px';
    const table = doc.createElement('table');
    table.className = 'sfdt-table';
    const thead = doc.createElement('thead');
    const headRow = doc.createElement('tr');
    for (const label of ['Time', 'User', 'Operation', 'Status', 'Size', 'Actions']) {
      const th = doc.createElement('th');
      th.scope = 'col';
      th.textContent = label;
      headRow.appendChild(th);
    }
    thead.appendChild(headRow);
    const tbody = doc.createElement('tbody');
    table.append(thead, tbody);
    tableWrap.appendChild(table);
    main.appendChild(tableWrap);

    const errPanel = renderSfError(null, { doc });
    errPanel.style.display = 'none';
    main.appendChild(errPanel);

    const limits = createLimitTiles(doc);
    main.appendChild(limits.el);

    const logPane = doc.createElement('pre');
    logPane.className = 'sfdt-console';
    logPane.style.display = 'none';
    main.appendChild(logPane);

    const statusBar = toolbar(doc, true);
    const status = doc.createElement('span');
    status.className = 'sfdt-muted';
    statusBar.appendChild(status);
    body.appendChild(statusBar);

    // GUARD(test: extension/test/debug-log-import.test.ts::rejects an oversized file with a visible message and does not open the analyzer): a huge file would freeze the tab
    async function handleImportFile(file: File | null | undefined): Promise<void> {
      if (!file) return;
      if (file.size > MAX_IMPORT_BYTES) {
        showToast(
          `"${file.name}" is ${formatBytes(file.size)} — too large to import (max ${formatBytes(MAX_IMPORT_BYTES)}).`,
          { doc, kind: 'error' },
        );
        return;
      }
      let text: string;
      try {
        text = await file.text();
      } catch (err) {
        showToast(err instanceof Error ? err.message : String(err), { doc, kind: 'error' });
        return;
      }
      importApexLogText(text, file.name, doc);
    }

    importInput.addEventListener('change', () => {
      void handleImportFile(importInput.files?.[0]);
      // GUARD(test: extension/test/log-and-data-guards.test.ts::clears the file input so the same file can be picked again): the same file could not be picked twice
      importInput.value = '';
    });
    importZone.addEventListener('dragover', (e) => {
      e.preventDefault();
      importZone.classList.add('sfdt-drop-over');
    });
    importZone.addEventListener('dragleave', () => importZone.classList.remove('sfdt-drop-over'));
    importZone.addEventListener('drop', (e) => {
      e.preventDefault();
      importZone.classList.remove('sfdt-drop-over');
      void handleImportFile(e.dataTransfer?.files?.[0]);
    });

    view = presentView({
      title: 'Debug Logs',
      iconName: 'debug-log-viewer',
      body,
      doc,
      width: '960px',
      onClose: () => { view = null; },
    });

    let loaded: ApexLogRow[] = [];
    let selectedRow: HTMLTableRowElement | null = null;

    async function showLog(row: ApexLogRow, tr: HTMLTableRowElement): Promise<void> {
      selectedRow?.removeAttribute('aria-current');
      selectedRow = tr;
      tr.setAttribute('aria-current', 'true');
      logPane.style.display = 'block';
      logPane.className = 'sfdt-console';
      // GUARD(test: extension/test/log-and-data-guards.test.ts::stops announcing an error when the next log body loads): the next log would be announced as an error
      clearSfError(logPane);
      logPane.textContent = 'Loading log…';
      limits.render(null);
      try {
        const raw = await fetchBody(row.Id);
        renderApexLogBody(logPane, raw, doc);
        limits.render(pickLimitSnapshot(parseApexLog(raw).limits));
      } catch (err) {
        setSfError(logPane, err, { doc });
      }
    }

    async function analyze(row: ApexLogRow): Promise<void> {
      try {
        const raw = await fetchBody(row.Id);
        const parsed = parseApexLog(raw);
        presentApexLogAnalyzer({ parsed, rawText: raw, title: row.Operation, doc });
      } catch (err) {
        showToast(err instanceof Error ? err.message : String(err), { doc, kind: 'error' });
      }
    }

    function matchesFilter(row: ApexLogRow, needle: string): boolean {
      if (!needle) return true;
      // GUARD(test: extension/test/log-and-data-guards.test.ts::filters by the start time as it is shown in the table): a time copied from the table would match nothing
      return [
        new Date(row.StartTime).toLocaleString(),
        row.LogUser?.Name ?? '',
        row.Operation,
        row.Status,
      ]
        .join(' ')
        .toLowerCase()
        .includes(needle);
    }

    function emptyRow(text: string): HTMLTableRowElement {
      const tr = doc.createElement('tr');
      const td = doc.createElement('td');
      td.colSpan = 6;
      td.className = 'sfdt-muted';
      td.textContent = text;
      tr.appendChild(td);
      return tr;
    }

    function renderRows(): void {
      const typed = filterField.value.trim();
      const rows = loaded.filter((r) => matchesFilter(r, typed.toLowerCase()));
      while (tbody.firstChild) tbody.removeChild(tbody.firstChild);
      selectedRow = null;

      const noun = `log${loaded.length === 1 ? '' : 's'}`;
      status.textContent =
        rows.length === loaded.length
          ? `${loaded.length} ${noun}`
          : `${rows.length} of ${loaded.length} ${noun}`;

      if (rows.length === 0) {
        tbody.appendChild(
          emptyRow(
            loaded.length
              ? `No logs match "${typed}".`
              : 'No debug logs. Enable a trace flag in Setup to capture some.',
          ),
        );
        return;
      }

      for (const row of rows) {
        const tr = doc.createElement('tr');
        tr.classList.add('sfdt-clickable');
        const time = doc.createElement('td');
        time.className = 'sfdt-cell-code';
        time.textContent = new Date(row.StartTime).toLocaleString();

        const user = doc.createElement('td');
        user.textContent = row.LogUser?.Name ?? '—';

        const op = doc.createElement('td');
        op.className = 'sfdt-cell-code';
        op.textContent = row.Operation;

        const statusCell = doc.createElement('td');
        const pill = doc.createElement('span');
        pill.className =
          row.Status === 'Success' ? 'sfdt-pill sfdt-success' : 'sfdt-pill sfdt-error';
        pill.textContent = row.Status;
        statusCell.appendChild(pill);

        const size = doc.createElement('td');
        size.className = 'sfdt-cell-code';
        size.textContent = formatBytes(row.LogLength);

        const actions = doc.createElement('td');
        actions.appendChild(
          button({
            label: 'Analyze',
            iconName: 'chart',
            small: true,
            ariaLabel: `Analyze log: ${row.Operation}`,
            // GUARD(test: extension/test/log-and-data-guards.test.ts::Analyze does not also open the log in the pane): Analyze would also open the log below
            onClick: (e) => {
              e.stopPropagation();
              void analyze(row);
            },
            doc,
          }),
        );

        tr.append(time, user, op, statusCell, size, actions);
        tr.addEventListener('click', () => void showLog(row, tr));
        tbody.appendChild(tr);
      }
    }

    async function load(): Promise<void> {
      status.textContent = 'Loading logs…';
      try {
        const result = await api.toolingQuery<ApexLogRow>(buildApexLogQuery(config.pageSize));
        loaded = result.records;
        clearSfError(errPanel);
        errPanel.style.display = 'none';
        renderRows();
      } catch (err) {
        loaded = [];
        while (tbody.firstChild) tbody.removeChild(tbody.firstChild);
        selectedRow = null;
        status.textContent = '';
        setSfError(errPanel, err, { doc });
        errPanel.style.display = 'block';
      }
    }

    filterField.addEventListener('input', renderRows);

    // GUARD(test: extension/test/debug-log-viewer.test.ts::after count-confirm, then refreshes): only the first page of logs would be deleted
    async function fetchAllLogIds(): Promise<string[]> {
      const ids: string[] = [];
      let page = await api.query<{ Id: string }>('SELECT Id FROM ApexLog');
      ids.push(...page.records.map((r) => r.Id));
      while (!page.done && page.nextRecordsUrl) {
        page = await api.queryMore<{ Id: string }>(page.nextRecordsUrl);
        ids.push(...page.records.map((r) => r.Id));
      }
      return ids;
    }

    const logNoun = (n: number): string => `log${n === 1 ? '' : 's'}`;

    /**
     * Count every ApexLog in the org, with a busy affordance on the trigger.
     *
     * Split out of `deleteAll()`, and the split IS the fix rather than tidying.
     * This phase is a genuinely slow paginated fetch that needs the button
     * disabled; the confirm dialog that follows restores focus to whatever
     * opened it, and `.focus()` on a disabled element is a specified no-op. One
     * `disabled` held across both phases therefore cancels the focus restore —
     * #326's B1, which was fixed in the SOQL runner and left live here, with
     * the whole suite green. Moving a single line was not available: it would
     * have taken the busy affordance off the fetch. Separating the two gives
     * each phase its own, and `test/confirm-dialog-trigger-contract.test.ts`
     * now fails if they are ever put back in one body.
     *
     * Returns null when the count failed; the user has already been told.
     */
    async function countAllLogIds(): Promise<string[] | null> {
      // GUARD(test: extension/test/debug-log-viewer.test.ts::keeps the trigger busy across the count, and focusable once the dialog is up): focus would be lost while the logs are counted
      const hadFocus = doc.activeElement === deleteBtn;
      deleteBtn.disabled = true;
      try {
        status.textContent = 'Counting logs…';
        return await fetchAllLogIds();
      } catch (err) {
        showToast(err instanceof Error ? err.message : String(err), { doc, kind: 'error' });
        return null;
      } finally {
        // GUARD(test: extension/test/debug-log-viewer.test.ts::returns focus to the Delete button when the confirm is cancelled): focus cannot return to a disabled button
        deleteBtn.disabled = false;
        // GUARD(test: extension/test/log-and-data-guards.test.ts::leaves the focus where the user moved it while the logs were counted): focus would jump back from where the user went
        if (hadFocus && (doc.activeElement === null || doc.activeElement === doc.body)) {
          deleteBtn.focus();
        }
      }
    }

    /** The destructive phase. The trigger goes disabled HERE, past the confirm. */
    async function deleteLogs(ids: readonly string[]): Promise<void> {
      deleteBtn.disabled = true;
      status.textContent = `Deleting ${ids.length} ${logNoun(ids.length)}…`;
      try {
        // GUARD(test: extension/test/log-and-data-guards.test.ts::deletes at most ten logs at a time): thousands of requests would start at once
        const CHUNK = 10;
        for (let i = 0; i < ids.length; i += CHUNK) {
          await Promise.all(
            ids.slice(i, i + CHUNK).map((id) => api.apiRequest('DELETE', buildLogDeleteEndpoint(id))),
          );
        }
        showToast(`Deleted ${ids.length} ${logNoun(ids.length)}.`, { doc, kind: 'success' });
      } catch (err) {
        showToast(err instanceof Error ? err.message : String(err), { doc, kind: 'error' });
      } finally {
        deleteBtn.disabled = false;
        await load();
      }
    }

    // GUARD(test: extension/test/log-and-data-guards.test.ts::opens one delete dialog however often Delete all logs is clicked): a second click would open a second dialog
    let deleteInFlight = false;

    async function deleteAll(): Promise<void> {
      if (deleteInFlight) return;
      deleteInFlight = true;
      try {
        const ids = await countAllLogIds();
        if (ids === null) {
          await load();
          return;
        }
        if (ids.length === 0) {
          showToast('No debug logs to delete.', { doc, kind: 'info' });
          await load();
          return;
        }
        const ok = await confirmDialog({
          doc,
          title: 'Delete debug logs',
          message: `Delete ${ids.length} ${logNoun(ids.length)}?`,
          confirmLabel: 'Delete',
        });
        if (!ok) return;
        await deleteLogs(ids);
      } finally {
        deleteInFlight = false;
      }
    }

    autoToggle.addEventListener('change', () => {
      stopAutoRefresh();
      if (autoToggle.checked) {
        autoTimer = setInterval(() => void load(), AUTO_REFRESH_INTERVAL_MS);
      }
    });
    deleteBtn.addEventListener('click', () => void deleteAll());
    refreshBtn.addEventListener('click', () => void load());
    filterField.focus();
    await load();
  }

  return {
    manifest: {
      id: 'debug-log-viewer',
      name: 'Debug Logs',
      contexts: [CONTEXTS.WORKSPACE, CONTEXTS.SETUP_OTHER, CONTEXTS.SETUP_FLOWS],
      settingsSchema: DEBUG_LOG_SETTINGS_SCHEMA,
    },

    async onActivate() {
      const ctx = detectContext({ location: { href: win.location.href } }, doc);
      if (ctx === CONTEXTS.NONE) {
        showToast('Open a Salesforce page or the Workspace to view debug logs.', {
          doc,
          kind: 'warning',
        });
        return;
      }
      await open();
    },

    // GUARD(test: extension/test/debug-log-viewer.test.ts::toggling on starts an interval that re-runs the query, and teardown clears it): the refresh timer would run on after a shutdown
    teardown() {
      close();
    },
  };
}

export function _debugLogViewerTestApi() {
  return {
    buildApexLogQuery,
    formatBytes,
    buildLogDeleteEndpoint,
    AUTO_REFRESH_INTERVAL_MS,
    importApexLogText,
    MAX_IMPORT_BYTES,
  };
}
