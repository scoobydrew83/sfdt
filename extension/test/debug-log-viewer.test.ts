import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
  _debugLogViewerTestApi,
  createDebugLogViewerFeature,
  type ApexLogRow,
} from '../features/debug-log-viewer.js';
import type { SalesforceApiClient } from '../lib/salesforce-api.js';

const { buildApexLogQuery, formatBytes, buildLogDeleteEndpoint, AUTO_REFRESH_INTERVAL_MS } =
  _debugLogViewerTestApi();

function clearBody(): void {
  while (document.body.firstChild) document.body.removeChild(document.body.firstChild);
}

function setSetupUrl(): void {
  window.history.replaceState({}, '', 'https://x.lightning.force.com/lightning/setup/SetupOneHome/home');
}

function setNonSalesforceUrl(): void {
  window.history.replaceState({}, '', 'https://x.lightning.force.com/lightning/page/home');
}

function fakeApi(overrides: Partial<SalesforceApiClient> = {}): SalesforceApiClient {
  return {
    toolingQuery: vi.fn(async () => ({ records: [], size: 0, done: true })),
    apiGetText: vi.fn(async () => 'LOG BODY'),
    apiRequest: vi.fn(async () => null),
    query: vi.fn(async () => ({ records: [], done: true })),
    queryMore: vi.fn(async () => ({ records: [], done: true })),
    ...overrides,
  } as unknown as SalesforceApiClient;
}

function logRow(overrides: Partial<ApexLogRow> = {}): ApexLogRow {
  return {
    Id: '07L000000000001',
    Operation: '/apex/run',
    Application: 'Unknown',
    Status: 'Success',
    LogLength: 2048,
    DurationMilliseconds: 120,
    StartTime: '2026-06-22T12:00:00.000Z',
    LogUser: { Name: 'Ada Lovelace' },
    ...overrides,
  };
}

async function flush(): Promise<void> {
  await new Promise((r) => setTimeout(r, 0));
  await new Promise((r) => setTimeout(r, 0));
}

describe('debug-log-viewer — buildApexLogQuery', () => {
  it('queries ApexLog ordered by StartTime desc with the given limit', () => {
    const q = buildApexLogQuery(25);
    expect(q).toContain('FROM ApexLog');
    expect(q).toContain('ORDER BY StartTime DESC');
    expect(q).toContain('LIMIT 25');
    expect(q).toContain('LogUser.Name');
  });

  it('clamps the limit into a sane range', () => {
    expect(buildApexLogQuery(0)).toContain('LIMIT 1');
    expect(buildApexLogQuery(9999)).toContain('LIMIT 200');
    expect(buildApexLogQuery(10.7)).toContain('LIMIT 10');
  });
});

describe('debug-log-viewer — formatBytes', () => {
  it('formats bytes, KB and MB', () => {
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(2048)).toBe('2.0 KB');
    expect(formatBytes(3 * 1024 * 1024)).toBe('3.0 MB');
  });
});

describe('debug-log-viewer — onActivate context gate', () => {
  beforeEach(() => clearBody());

  it('warns and does not open outside a Salesforce page', async () => {
    setNonSalesforceUrl();
    const api = fakeApi();
    const feature = createDebugLogViewerFeature({ api });
    await feature.onActivate?.();
    await flush();
    expect(document.querySelector('.sfdt-view-overlay')).toBeNull();
    expect(api.toolingQuery).not.toHaveBeenCalled();
    expect(document.querySelector('.sfdt-toast')?.textContent).toContain('debug logs');
  });
});

describe('debug-log-viewer — log table', () => {
  beforeEach(() => {
    clearBody();
    setSetupUrl();
  });

  it('renders one row per ApexLog with formatted fields', async () => {
    const api = fakeApi({
      toolingQuery: vi.fn(async () => ({
        records: [logRow(), logRow({ Id: '07L000000000002', Operation: '/apex/two', LogLength: 1024 })],
        size: 2,
        done: true,
      })) as unknown as SalesforceApiClient['toolingQuery'],
    });
    const feature = createDebugLogViewerFeature({ api });
    await feature.onActivate?.();
    await flush();
    const table = document.querySelector('.sfdt-view-overlay')!;
    const body = table.textContent ?? '';
    expect(body).toContain('2 logs');
    expect(body).toContain('Ada Lovelace');
    expect(body).toContain('/apex/run');
    expect(body).toContain('2.0 KB');
    expect(body).toContain('1.0 KB');
  });

  it('shows the empty state when there are no logs', async () => {
    const api = fakeApi();
    const feature = createDebugLogViewerFeature({ api });
    await feature.onActivate?.();
    await flush();
    expect(document.querySelector('.sfdt-view-overlay')?.textContent).toContain('No debug logs');
    expect(document.querySelector('.sfdt-view-overlay')?.textContent).toContain('0 logs');
  });

  it('renders an error panel when the query throws', async () => {
    const api = fakeApi({
      toolingQuery: vi.fn(async () => {
        throw new Error('INVALID_SESSION');
      }) as unknown as SalesforceApiClient['toolingQuery'],
    });
    const feature = createDebugLogViewerFeature({ api });
    await feature.onActivate?.();
    await flush();
    expect(document.querySelector('.sfdt-view-overlay')?.textContent).toContain('INVALID_SESSION');
  });

  it('clicking a row fetches and shows the log body', async () => {
    const apiGetText = vi.fn(async () => 'EXECUTION_STARTED\nUSER_DEBUG|hi');
    const api = fakeApi({
      toolingQuery: vi.fn(async () => ({ records: [logRow()], size: 1, done: true })) as unknown as SalesforceApiClient['toolingQuery'],
      apiGetText: apiGetText as unknown as SalesforceApiClient['apiGetText'],
    });
    const feature = createDebugLogViewerFeature({ api });
    await feature.onActivate?.();
    await flush();
    const rows = Array.from(
      document.querySelectorAll<HTMLElement>('.sfdt-view-overlay tbody tr'),
    ).filter((tr) => tr.textContent?.includes('/apex/run'));
    expect(rows.length).toBeGreaterThan(0);
    rows[0]!.click();
    await flush();
    expect(apiGetText).toHaveBeenCalledWith(expect.stringContaining('/ApexLog/07L000000000001/Body'));
    const pre = document.querySelector('.sfdt-view-overlay pre')!;
    expect(pre.textContent).toContain('USER_DEBUG|hi');
  });

  it('shows the error text in the log pane when the body fetch fails', async () => {
    const api = fakeApi({
      toolingQuery: vi.fn(async () => ({ records: [logRow()], size: 1, done: true })) as unknown as SalesforceApiClient['toolingQuery'],
      apiGetText: vi.fn(async () => {
        throw new Error('body gone');
      }) as unknown as SalesforceApiClient['apiGetText'],
    });
    const feature = createDebugLogViewerFeature({ api });
    await feature.onActivate?.();
    await flush();
    const row = document.querySelector<HTMLElement>('.sfdt-view-overlay tbody tr')!;
    row.click();
    await flush();
    expect(document.querySelector('.sfdt-view-overlay pre')?.textContent).toBe('body gone');
  });

  it('the refresh button re-runs the query', async () => {
    const toolingQuery = vi.fn(async () => ({ records: [logRow()], size: 1, done: true }));
    const api = fakeApi({ toolingQuery: toolingQuery as unknown as SalesforceApiClient['toolingQuery'] });
    const feature = createDebugLogViewerFeature({ api });
    await feature.onActivate?.();
    await flush();
    expect(toolingQuery).toHaveBeenCalledTimes(1);
    const refresh = document.querySelector<HTMLButtonElement>('button[aria-label="Refresh"]')!;
    refresh.click();
    await flush();
    expect(toolingQuery).toHaveBeenCalledTimes(2);
  });

  it('clicking the overlay backdrop closes the modal', async () => {
    const feature = createDebugLogViewerFeature({ api: fakeApi() });
    await feature.onActivate?.();
    await flush();
    const overlay = document.querySelector<HTMLElement>('.sfdt-view-overlay')!;
    overlay.click();
    expect(document.querySelector('.sfdt-view-overlay')).toBeNull();
  });
});

describe('debug-log-viewer — buildLogDeleteEndpoint', () => {
  it('targets the Tooling ApexLog sobject by id', () => {
    const ep = buildLogDeleteEndpoint('07L000000000001');
    expect(ep).toContain('/tooling/sobjects/ApexLog/07L000000000001');
  });
});

describe('debug-log-viewer — auto-refresh timer lifecycle', () => {
  beforeEach(() => {
    clearBody();
    setSetupUrl();
  });

  function autoToggle(): HTMLInputElement {
    return Array.from(document.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')).find(
      (c) => c.parentElement?.textContent?.includes('Auto-refresh'),
    )!;
  }

  it('is OFF by default (no interval until toggled)', async () => {
    const setSpy = vi.spyOn(globalThis, 'setInterval');
    const feature = createDebugLogViewerFeature({ api: fakeApi() });
    await feature.onActivate?.();
    await flush();
    expect(autoToggle().checked).toBe(false);
    expect(setSpy).not.toHaveBeenCalled();
    await feature.teardown?.();
    setSpy.mockRestore();
  });

  it('toggling on starts an interval that re-runs the query, and teardown clears it', async () => {
    const setSpy = vi.spyOn(globalThis, 'setInterval');
    const clearSpy = vi.spyOn(globalThis, 'clearInterval');
    const toolingQuery = vi.fn(async () => ({ records: [logRow()], size: 1, done: true }));
    const feature = createDebugLogViewerFeature({
      api: fakeApi({ toolingQuery: toolingQuery as unknown as SalesforceApiClient['toolingQuery'] }),
    });
    await feature.onActivate?.();
    await flush();
    expect(toolingQuery).toHaveBeenCalledTimes(1);

    const toggle = autoToggle();
    toggle.checked = true;
    toggle.dispatchEvent(new Event('change'));
    expect(setSpy).toHaveBeenCalledTimes(1);
    expect(setSpy.mock.calls[0]![1]).toBe(AUTO_REFRESH_INTERVAL_MS);
    const handle = setSpy.mock.results[0]!.value;

    const cb = setSpy.mock.calls[0]![0] as () => void;
    cb();
    await flush();
    expect(toolingQuery).toHaveBeenCalledTimes(2);

    await feature.teardown?.();
    expect(clearSpy).toHaveBeenCalledWith(handle);

    setSpy.mockRestore();
    clearSpy.mockRestore();
  });

  it('toggling off clears the interval without tearing down the view', async () => {
    const setSpy = vi.spyOn(globalThis, 'setInterval');
    const clearSpy = vi.spyOn(globalThis, 'clearInterval');
    const feature = createDebugLogViewerFeature({ api: fakeApi() });
    await feature.onActivate?.();
    await flush();
    const toggle = autoToggle();
    toggle.checked = true;
    toggle.dispatchEvent(new Event('change'));
    const handle = setSpy.mock.results[0]!.value;
    toggle.checked = false;
    toggle.dispatchEvent(new Event('change'));
    expect(clearSpy).toHaveBeenCalledWith(handle);
    expect(document.querySelector('.sfdt-view-overlay')).not.toBeNull();
    await feature.teardown?.();
    setSpy.mockRestore();
    clearSpy.mockRestore();
  });
});

describe('debug-log-viewer — bulk delete', () => {
  beforeEach(() => {
    clearBody();
    setSetupUrl();
  });

  function deleteButton(): HTMLButtonElement {
    return Array.from(document.querySelectorAll<HTMLButtonElement>('button')).find((b) =>
      b.textContent?.includes('Delete all logs'),
    )!;
  }

  it('deletes ALL org ApexLogs (paginated) after count-confirm, then refreshes', async () => {
    const query = vi.fn(async () => ({
      records: [{ Id: '07L000000000001' }, { Id: '07L000000000002' }],
      done: false,
      nextRecordsUrl: '/services/data/query/next-1',
    }));
    const queryMore = vi.fn(async () => ({
      records: [{ Id: '07L000000000003' }],
      done: true,
    }));
    const apiRequest = vi.fn(async () => null);
    const toolingQuery = vi.fn(async () => ({ records: [logRow()], size: 1, done: true }));
    const feature = createDebugLogViewerFeature({
      api: fakeApi({
        toolingQuery: toolingQuery as unknown as SalesforceApiClient['toolingQuery'],
        query: query as unknown as SalesforceApiClient['query'],
        queryMore: queryMore as unknown as SalesforceApiClient['queryMore'],
        apiRequest: apiRequest as unknown as SalesforceApiClient['apiRequest'],
      }),
    });
    await feature.onActivate?.();
    await flush();
    expect(toolingQuery).toHaveBeenCalledTimes(1);

    deleteButton().click();
    await flush();

    expect(query).toHaveBeenCalledWith('SELECT Id FROM ApexLog');
    expect(queryMore).toHaveBeenCalledWith('/services/data/query/next-1');

    const dialog = document.querySelector<HTMLElement>('.sfdt-confirm-overlay [role="dialog"]')!;
    expect(dialog).not.toBeNull();
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    expect(dialog.textContent).toContain('Delete 3 logs?');

    const confirm = Array.from(dialog.querySelectorAll('button')).find(
      (b) => b.textContent === 'Delete',
    )!;
    confirm.click();
    await flush();

    expect(apiRequest).toHaveBeenCalledTimes(3);
    for (const id of ['07L000000000001', '07L000000000002', '07L000000000003']) {
      expect(apiRequest).toHaveBeenCalledWith('DELETE', buildLogDeleteEndpoint(id));
    }
    expect(document.querySelector('.sfdt-confirm-overlay')).toBeNull();
    expect(toolingQuery).toHaveBeenCalledTimes(2);
  });

  it('cancelling the confirm dialog issues no deletes', async () => {
    const apiRequest = vi.fn(async () => null);
    const feature = createDebugLogViewerFeature({
      api: fakeApi({
        query: vi.fn(async () => ({
          records: [{ Id: '07L000000000001' }],
          done: true,
        })) as unknown as SalesforceApiClient['query'],
        apiRequest: apiRequest as unknown as SalesforceApiClient['apiRequest'],
      }),
    });
    await feature.onActivate?.();
    await flush();
    deleteButton().click();
    await flush();
    const dialog = document.querySelector<HTMLElement>('.sfdt-confirm-overlay [role="dialog"]')!;
    expect(dialog.textContent).toContain('Delete 1 log?');
    const cancel = Array.from(dialog.querySelectorAll('button')).find(
      (b) => b.textContent === 'Cancel',
    )!;
    cancel.click();
    await flush();
    expect(apiRequest).not.toHaveBeenCalled();
    expect(document.querySelector('.sfdt-confirm-overlay')).toBeNull();
  });

  it('returns focus to the Delete button when the confirm is cancelled (C-FIX-5)', async () => {
    const apiRequest = vi.fn(async () => null);
    const feature = createDebugLogViewerFeature({
      api: fakeApi({
        query: vi.fn(async () => ({
          records: [{ Id: '07L000000000001' }],
          done: true,
        })) as unknown as SalesforceApiClient['query'],
        apiRequest: apiRequest as unknown as SalesforceApiClient['apiRequest'],
      }),
    });
    await feature.onActivate?.();
    await flush();

    const btn = deleteButton();
    btn.focus();
    expect(document.activeElement).toBe(btn);
    btn.click();
    await flush();

    const dialog = document.querySelector<HTMLElement>('.sfdt-confirm-overlay [role="dialog"]')!;
    expect(dialog).not.toBeNull();
    const cancel = Array.from(dialog.querySelectorAll('button')).find(
      (b) => b.textContent === 'Cancel',
    )!;
    cancel.click();
    await flush();

    expect(document.activeElement).toBe(btn);
    expect(btn.disabled).toBe(false);
    expect(apiRequest).not.toHaveBeenCalled();
  });

  it('keeps the trigger busy across the count, and focusable once the dialog is up', async () => {
    let release!: () => void;
    const counted = new Promise<void>((r) => {
      release = r;
    });
    const query = vi.fn(async () => {
      await counted;
      return { records: [{ Id: '07L000000000001' }], done: true };
    });
    const feature = createDebugLogViewerFeature({
      api: fakeApi({ query: query as unknown as SalesforceApiClient['query'] }),
    });
    await feature.onActivate?.();
    await flush();

    const btn = deleteButton();
    btn.focus();
    btn.click();
    await flush();

    expect(btn.disabled, 'disabled while the org is being counted').toBe(true);
    expect(document.querySelector('.sfdt-confirm-overlay')).toBeNull();

    // GUARD(test: extension/test/debug-log-viewer.test.ts::keeps the trigger busy across the count, and focusable once the dialog is up): happy-dom keeps focus on a disabled button; Chrome does not
    document.body.focus();
    expect(document.activeElement).toBe(document.body);

    release();
    await flush();

    expect(document.querySelector('.sfdt-confirm-overlay')).not.toBeNull();
    expect(btn.disabled, 'enabled again by the time the dialog is up').toBe(false);

    const dialog = document.querySelector<HTMLElement>('.sfdt-confirm-overlay [role="dialog"]')!;
    Array.from(dialog.querySelectorAll('button'))
      .find((b) => b.textContent === 'Cancel')!
      .click();
    await flush();
    expect(document.activeElement, 'the count did not cost the trigger its focus').toBe(btn);
  });

  it('does nothing (no dialog, no delete) when the org has no logs', async () => {
    const apiRequest = vi.fn(async () => null);
    const query = vi.fn(async () => ({ records: [], done: true }));
    const feature = createDebugLogViewerFeature({
      api: fakeApi({
        query: query as unknown as SalesforceApiClient['query'],
        apiRequest: apiRequest as unknown as SalesforceApiClient['apiRequest'],
      }),
    });
    await feature.onActivate?.();
    await flush();
    deleteButton().click();
    await flush();
    expect(query).toHaveBeenCalledWith('SELECT Id FROM ApexLog');
    expect(document.querySelector('.sfdt-confirm-overlay')).toBeNull();
    expect(apiRequest).not.toHaveBeenCalled();
  });
});

describe('debug-log-viewer — filter, selection and limits', () => {
  beforeEach(() => {
    clearBody();
    setSetupUrl();
  });

  function rows(): HTMLTableRowElement[] {
    return Array.from(document.querySelectorAll('.sfdt-view-overlay tbody tr'));
  }

  function filterInput(): HTMLInputElement {
    return document.querySelector<HTMLInputElement>('input[aria-label="Filter debug logs"]')!;
  }

  function threeLogs(): SalesforceApiClient {
    return fakeApi({
      toolingQuery: vi.fn(async () => ({
        records: [
          logRow(),
          logRow({ Id: '07L2', Operation: '/apex/two', LogUser: { Name: 'Grace Hopper' } }),
          logRow({ Id: '07L3', Operation: 'BatchApex', Status: 'Skipped' }),
        ],
        size: 3,
        done: true,
      })) as unknown as SalesforceApiClient['toolingQuery'],
    });
  }

  it('filters the loaded page in memory, without re-querying', async () => {
    const api = threeLogs();
    const feature = createDebugLogViewerFeature({ api });
    await feature.onActivate?.();
    await flush();
    expect(rows()).toHaveLength(3);

    filterInput().value = 'grace';
    filterInput().dispatchEvent(new Event('input'));
    expect(rows()).toHaveLength(1);
    expect(rows()[0]?.textContent).toContain('/apex/two');
    expect(api.toolingQuery).toHaveBeenCalledTimes(1);

    expect(document.querySelector('.sfdt-view-overlay')?.textContent).toContain('1 of 3 logs');

    filterInput().value = '';
    filterInput().dispatchEvent(new Event('input'));
    expect(rows()).toHaveLength(3);
  });

  it('says a filter matched nothing, distinctly from having no logs at all', async () => {
    const feature = createDebugLogViewerFeature({ api: threeLogs() });
    await feature.onActivate?.();
    await flush();
    filterInput().value = 'zzzz';
    filterInput().dispatchEvent(new Event('input'));
    const text = document.querySelector('.sfdt-view-overlay')?.textContent ?? '';
    expect(text).toContain('No logs match "zzzz"');
    expect(text).not.toContain('Enable a trace flag');
  });

  it('marks the row whose log is showing, and only that row', async () => {
    const api = fakeApi({
      toolingQuery: vi.fn(async () => ({
        records: [logRow(), logRow({ Id: '07L2', Operation: '/apex/two' })],
        size: 2,
        done: true,
      })) as unknown as SalesforceApiClient['toolingQuery'],
      apiGetText: vi.fn(async () => 'EXECUTION_STARTED') as unknown as SalesforceApiClient['apiGetText'],
    });
    const feature = createDebugLogViewerFeature({ api });
    await feature.onActivate?.();
    await flush();

    rows()[0]!.click();
    await flush();
    expect(rows()[0]!.getAttribute('aria-current')).toBe('true');
    expect(rows()[1]!.getAttribute('aria-current')).toBeNull();

    rows()[1]!.click();
    await flush();
    expect(rows()[0]!.getAttribute('aria-current')).toBeNull();
    expect(rows()[1]!.getAttribute('aria-current')).toBe('true');
  });

  it('tints the log body by event type', async () => {
    const api = fakeApi({
      toolingQuery: vi.fn(async () => ({ records: [logRow()], size: 1, done: true })) as unknown as SalesforceApiClient['toolingQuery'],
      apiGetText: vi.fn(
        async () => '19:55:30.0 (1)|EXECUTION_STARTED\n19:55:30.0 (2)|USER_DEBUG|[1]|DEBUG|hi',
      ) as unknown as SalesforceApiClient['apiGetText'],
    });
    const feature = createDebugLogViewerFeature({ api });
    await feature.onActivate?.();
    await flush();
    rows()[0]!.click();
    await flush();
    const pane = document.querySelector('.sfdt-view-overlay pre')!;
    expect(pane.querySelector('.sfdt-log-debug')?.textContent).toContain('hi');
    expect(pane.querySelector('.sfdt-log-frame')?.textContent).toContain('EXECUTION_STARTED');
  });

  it('shows governor limits for the selected log, from the same fetch', async () => {
    const apiGetText = vi.fn(async () =>
      [
        '64.0 APEX_CODE,FINEST',
        '10:00:00.0 (1)|LIMIT_USAGE_FOR_NS|(default)|',
        '  Number of SOQL queries: 3 out of 100',
        '  Maximum heap size: 3145728 out of 6291456',
        '10:00:00.0 (2)|EXECUTION_FINISHED',
      ].join('\n'),
    );
    const api = fakeApi({
      toolingQuery: vi.fn(async () => ({ records: [logRow()], size: 1, done: true })) as unknown as SalesforceApiClient['toolingQuery'],
      apiGetText: apiGetText as unknown as SalesforceApiClient['apiGetText'],
    });
    const feature = createDebugLogViewerFeature({ api });
    await feature.onActivate?.();
    await flush();
    rows()[0]!.click();
    await flush();

    const tiles = Array.from(document.querySelectorAll('.sfdt-tiles .sfdt-tile'));
    expect(tiles.map((t) => t.querySelector('.sfdt-tile-label')?.textContent)).toEqual([
      'Heap',
      'SOQL',
    ]);
    expect(tiles[0]?.textContent).toContain('3.0 MB');
    expect(apiGetText).toHaveBeenCalledTimes(1);
  });

  it('hides the limit strip for a log that carries no limit block', async () => {
    const api = fakeApi({
      toolingQuery: vi.fn(async () => ({ records: [logRow()], size: 1, done: true })) as unknown as SalesforceApiClient['toolingQuery'],
      apiGetText: vi.fn(async () => '64.0 APEX_CODE,FINEST\n10:00:00.0 (1)|EXECUTION_FINISHED') as unknown as SalesforceApiClient['apiGetText'],
    });
    const feature = createDebugLogViewerFeature({ api });
    await feature.onActivate?.();
    await flush();
    rows()[0]!.click();
    await flush();
    expect(document.querySelectorAll('.sfdt-tiles .sfdt-tile')).toHaveLength(0);
    expect(document.querySelector<HTMLElement>('.sfdt-tiles')?.style.display).toBe('none');
  });
});
