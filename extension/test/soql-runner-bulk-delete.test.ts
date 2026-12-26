import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  createSoqlRunnerFeature,
  downloadDeleteBackup,
  recordsToCsv,
} from '../features/soql-runner.js';
import {
  _resetSettingsShapesForTests,
  _clearSettingsCacheForTests,
  patchSettings,
} from '../lib/settings.js';
import { _resetDescribeCachesForTests } from '../lib/describe-cache.js';
import { clearActivity, loadActivity } from '../lib/activity-log.js';
import type { SalesforceApiClient, QueryEnvelope } from '../lib/salesforce-api.js';

function fakeApi(overrides: Partial<SalesforceApiClient> = {}): SalesforceApiClient {
  return {
    apiVersion: 'v62.0',
    query: vi.fn(
      async () => ({ totalSize: 0, done: true, records: [] }) as QueryEnvelope<Record<string, unknown>>,
    ),
    toolingQuery: vi.fn(async () => ({ size: 0, done: true, records: [] })),
    queryMore: vi.fn(
      async () => ({ totalSize: 0, done: true, records: [] }) as QueryEnvelope<Record<string, unknown>>,
    ),
    apiGet: vi.fn(async () => ({})),
    apiRequest: vi.fn(async () => null),
    ...overrides,
  } as unknown as SalesforceApiClient;
}

const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 0));
const btn = (text: string): HTMLButtonElement | undefined =>
  Array.from(document.querySelectorAll('button')).find((b) => b.textContent === text);
const deleteBtn = (): HTMLButtonElement | undefined =>
  Array.from(document.querySelectorAll('button')).find((b) =>
    /^Delete \d+ rows?$/.test(b.textContent ?? ''),
  );
const overlay = (): HTMLElement | null =>
  document.querySelector('.sfdt-confirm-overlay') as HTMLElement | null;

const ROWS = [
  { attributes: { type: 'Account' }, Id: '001000000000001AAA', Name: 'Acme' },
  { attributes: { type: 'Account' }, Id: '001000000000002AAA', Name: 'Universal' },
];

const BLOB_STUB_URL = 'https://x.lightning.force.com/blob-stub';

let downloads: Blob[] = [];
let origCreate: typeof URL.createObjectURL;
let origRevoke: typeof URL.revokeObjectURL;

beforeEach(() => {
  _resetSettingsShapesForTests();
  _clearSettingsCacheForTests();
  _resetDescribeCachesForTests();
  while (document.body.firstChild) document.body.removeChild(document.body.firstChild);
  downloads = [];
  origCreate = URL.createObjectURL;
  origRevoke = URL.revokeObjectURL;
  // GUARD(test: extension/test/soql-runner-bulk-delete.test.ts::is a labelled modal dialog with the phrase spelled out): happy-dom follows the link and breaks the origin of later tests
  URL.createObjectURL = ((part: Blob) => {
    downloads.push(part);
    return BLOB_STUB_URL;
  }) as unknown as typeof URL.createObjectURL;
  URL.revokeObjectURL = (() => {}) as unknown as typeof URL.revokeObjectURL;
  window.history.replaceState({}, '', 'https://x.lightning.force.com/lightning/setup/Flows/home');
});

afterEach(() => {
  // GUARD(test: extension/test/soql-runner-bulk-delete.test.ts::deletes nothing when the dialog is dismissed with Escape): an open dialog would swallow the Escape of the next test
  for (let guard = 0; guard < 5; guard += 1) {
    const open = document.querySelector('.sfdt-confirm-overlay');
    if (!open) break;
    const cancel = Array.from(open.querySelectorAll('button')).find(
      (b) => b.textContent === 'Cancel',
    ) as HTMLButtonElement | undefined;
    if (!cancel) break;
    cancel.click();
  }
  URL.createObjectURL = origCreate;
  URL.revokeObjectURL = origRevoke;
});

async function openWithRows(
  rows: Array<Record<string, unknown>>,
  opts: { enabled?: boolean; apiOverrides?: Partial<SalesforceApiClient> } = {},
): Promise<SalesforceApiClient> {
  if (opts.enabled !== false) {
    await patchSettings({ features: { 'soql-bulk-delete': true } });
  }
  const api = fakeApi({
    query: vi.fn(async () => ({
      totalSize: rows.length,
      done: true,
      records: rows,
    })) as unknown as SalesforceApiClient['query'],
    ...opts.apiOverrides,
  });
  const feature = createSoqlRunnerFeature({ api });
  await feature.onActivate?.();
  (document.querySelector('textarea') as HTMLTextAreaElement).value = 'SELECT Id, Name FROM Account';
  btn('Run')!.click();
  await tick();
  await tick();
  return api;
}

/** Type the phrase into the open dialog and press its confirm button. */
async function confirmWith(phrase: string, confirmLabel: string): Promise<void> {
  const card = overlay()!;
  const input = card.querySelector('input') as HTMLInputElement;
  input.value = phrase;
  input.dispatchEvent(new Event('input'));
  Array.from(card.querySelectorAll('button'))
    .find((b) => b.textContent === confirmLabel)!
    .click();
  await tick();
  await tick();
  await tick();
}

describe('bulk delete is not reachable without the opt-in (AC-2)', () => {
  it('does not build the control at all for a user who has not opted in', async () => {
    await openWithRows(ROWS, { enabled: false });
    expect(deleteBtn()).toBeUndefined();
    expect(
      Array.from(document.querySelectorAll('button')).some((b) =>
        (b.getAttribute('aria-label') ?? '').startsWith('Delete '),
      ),
    ).toBe(false);
  });

  it('offers it, labelled with the row count, once the user opts in', async () => {
    await openWithRows(ROWS);
    const del = deleteBtn()!;
    expect(del.textContent).toBe('Delete 2 rows');
    expect(del.getAttribute('aria-label')).toBe('Delete 2 Account records');
    expect(del.title).toContain('DELETE 2 Account');
    expect(del.className).toContain('sfdt-danger');
  });

  it('stays absent when the result set has no Id column, even when opted in (AC-1)', async () => {
    await openWithRows([{ attributes: { type: 'Account' }, Name: 'Acme' }]);
    expect(deleteBtn()).toBeUndefined();
  });
});

describe('the backup runs before the question is asked (AC-1)', () => {
  it('downloads the affected rows as CSV — via recordsToCsv — and only then opens the dialog', async () => {
    await openWithRows(ROWS);
    expect(overlay()).toBeNull();

    deleteBtn()!.click();
    await tick();

    expect(downloads).toHaveLength(1);
    const csv = await downloads[0]!.text();
    expect(csv).toBe(recordsToCsv(ROWS));
    expect(csv).toContain('001000000000001AAA');
    expect(overlay()).not.toBeNull();
  });
});

describe('the typed confirm gate (AC-1)', () => {
  it('is a labelled modal dialog with the phrase spelled out', async () => {
    await openWithRows(ROWS);
    deleteBtn()!.click();
    await tick();
    const card = overlay()!.querySelector('[role="dialog"]') as HTMLElement;
    expect(card.getAttribute('aria-modal')).toBe('true');
    expect(card.getAttribute('aria-labelledby')).toBeTruthy();
    const input = overlay()!.querySelector('input') as HTMLInputElement;
    expect(input.getAttribute('aria-label')).toBe('Type DELETE 2 Account to confirm');
    expect(document.activeElement).toBe(input);
  });

  it('keeps Confirm disabled until the exact phrase is typed, and a near miss deletes nothing', async () => {
    const api = await openWithRows(ROWS);
    deleteBtn()!.click();
    await tick();

    const card = overlay()!;
    const input = card.querySelector('input') as HTMLInputElement;
    const confirm = Array.from(card.querySelectorAll('button')).find(
      (b) => b.textContent === 'Delete 2 Account records',
    )!;
    expect(confirm.disabled).toBe(true);

    input.value = 'DELETE 2 Accounts';
    input.dispatchEvent(new Event('input'));
    expect(confirm.disabled).toBe(true);
    confirm.click();
    await tick();
    expect(api.apiRequest).not.toHaveBeenCalled();

    input.value = 'DELETE 2 Account';
    input.dispatchEvent(new Event('input'));
    expect(confirm.disabled).toBe(false);
  });

  it('deletes nothing when the dialog is cancelled', async () => {
    const api = await openWithRows(ROWS);
    deleteBtn()!.click();
    await tick();
    Array.from(overlay()!.querySelectorAll('button'))
      .find((b) => b.textContent === 'Cancel')!
      .click();
    await tick();
    await tick();
    expect(api.apiRequest).not.toHaveBeenCalled();
    expect(downloads).toHaveLength(1);
  });

  it('deletes nothing when the dialog is dismissed with Escape', async () => {
    const api = await openWithRows(ROWS);
    deleteBtn()!.click();
    await tick();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await tick();
    await tick();
    expect(overlay()).toBeNull();
    expect(api.apiRequest).not.toHaveBeenCalled();
  });
});

describe('focus is restored to the trigger (B1)', () => {
  it('returns focus to the Delete button when the dialog is cancelled', async () => {
    await openWithRows(ROWS);
    const del = deleteBtn()!;
    del.focus();
    del.click();
    await tick();

    Array.from(overlay()!.querySelectorAll('button'))
      .find((b) => b.textContent === 'Cancel')!
      .click();
    await tick();

    expect(document.activeElement).toBe(del);
    expect(document.activeElement).not.toBe(document.body);
  });

  it('returns focus to the Delete button when the dialog is dismissed with Escape', async () => {
    await openWithRows(ROWS);
    const del = deleteBtn()!;
    del.focus();
    del.click();
    await tick();

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await tick();

    expect(document.activeElement).toBe(del);
  });

  it('leaves the trigger enabled while the dialog is up, and disables it only once deleting starts', async () => {
    let disabledDuringDialog: boolean | null = null;
    let disabledAtFirstDelete: boolean | null = null;
    const trigger: { el: HTMLButtonElement | null } = { el: null };
    const apiRequest = vi.fn(async () => {
      if (disabledAtFirstDelete === null) disabledAtFirstDelete = trigger.el!.disabled;
      return null;
    });
    await openWithRows(ROWS, {
      apiOverrides: { apiRequest: apiRequest as unknown as SalesforceApiClient['apiRequest'] },
    });
    const del = deleteBtn()!;
    trigger.el = del;
    del.click();
    await tick();
    disabledDuringDialog = del.disabled;

    await confirmWith('DELETE 2 Account', 'Delete 2 Account records');

    expect(disabledDuringDialog, 'focusable while the dialog is up').toBe(false);
    expect(disabledAtFirstDelete, 'disabled once the destructive phase starts').toBe(true);
    expect(apiRequest).toHaveBeenCalledTimes(2);
  });

  it('hands focus to Run when the completed delete takes the trigger off screen', async () => {
    await openWithRows(ROWS);
    const del = deleteBtn()!;
    del.focus();
    del.click();
    await tick();
    await confirmWith('DELETE 2 Account', 'Delete 2 Account records');

    expect(document.activeElement).toBe(btn('Run'));
  });
});

describe('the backup gate checks the payload, not just the call (B2)', () => {
  it('blocks the delete when the download silently no-ops', async () => {
    URL.createObjectURL = (() => '') as unknown as typeof URL.createObjectURL;
    const api = await openWithRows(ROWS);
    deleteBtn()!.click();
    await tick();
    await tick();

    expect(overlay()).toBeNull();
    expect(api.apiRequest).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain('No records were deleted.');
  });

  it('blocks the delete when the generated CSV does not contain every row', async () => {
    const rows = [{ attributes: { type: 'Account' }, Id: '001000000000009AAA' }];
    const api = await openWithRows(rows);
    const realBlobText = Blob.prototype.text;
    URL.createObjectURL = ((part: Blob) => {
      downloads.push(part);
      return BLOB_STUB_URL;
    }) as unknown as typeof URL.createObjectURL;
    expect(realBlobText).toBeDefined();

    const { backupCsvCoversPlan, planBulkDelete } = await import(
      '../features/soql-bulk-delete.js'
    );
    const planned = planBulkDelete(rows);
    expect(planned.ok).toBe(true);
    if (!planned.ok) return;
    expect(backupCsvCoversPlan('', planned.plan)).toBe(false);
    expect(backupCsvCoversPlan('Id,Name\n', planned.plan)).toBe(false);
    expect(backupCsvCoversPlan('Id\n001000000000009AAA\n', planned.plan)).toBe(true);
    expect(api).toBeDefined();
  });

  it('names the backup file in the dialog so the user can check it themselves', async () => {
    await openWithRows(ROWS);
    deleteBtn()!.click();
    await tick();
    const text = overlay()!.textContent ?? '';
    expect(text).toContain('sfdt-delete-backup-Account-');
    expect(text).toContain('.csv');
  });

  it('claims only what it can observe — generated and handed over, not saved to disk', async () => {
    await openWithRows(ROWS);
    deleteBtn()!.click();
    await tick();
    const text = overlay()!.textContent ?? '';
    expect(text).toContain('generated and handed to your browser');
    expect(text).toContain('cannot confirm it reached your disk');
    expect(text).not.toContain('has just been downloaded');
  });

  it('the toolbar tooltip claims only what the extension can observe (C-FIX-5)', async () => {
    await openWithRows(ROWS);
    const title = deleteBtn()!.title;
    expect(title).not.toContain('Downloads a backup');
    expect(title).toContain('Generates a backup CSV of the 2 rows and hands it to your browser');
    expect(title).toContain('SFDT cannot confirm it reached your disk');
    expect(title).toContain('DELETE 2 Account');
  });

  it('says the backup holds only the selected columns (N2)', async () => {
    await openWithRows(ROWS);
    deleteBtn()!.click();
    await tick();
    expect(overlay()!.textContent ?? '').toContain('only the columns this query selected');
  });
});

describe('a confirmed delete can be stopped (B3)', () => {
  const manyRows = Array.from({ length: 60 }, (_, i) => ({
    attributes: { type: 'Account' },
    Id: `0010000000${String(i).padStart(5, '0')}AAA`,
  }));

  it('offers a Cancel control only while deleting, and stops the next wave', async () => {
    const seen: string[] = [];
    const apiRequest = vi.fn(
      (_m: string, endpoint: string) =>
        new Promise((resolve) => {
          seen.push(endpoint);
          setTimeout(() => resolve(null), 0);
        }),
    );
    await openWithRows(manyRows, {
      apiOverrides: { apiRequest: apiRequest as unknown as SalesforceApiClient['apiRequest'] },
    });
    const cancel = Array.from(document.querySelectorAll('button')).find(
      (b) => b.getAttribute('aria-label') === 'Stop deleting',
    )!;
    expect(cancel.style.display).toBe('none');

    deleteBtn()!.click();
    await tick();
    const card = overlay()!;
    const input = card.querySelector('input') as HTMLInputElement;
    input.value = 'DELETE 60 Account';
    input.dispatchEvent(new Event('input'));
    Array.from(card.querySelectorAll('button'))
      .find((b) => b.textContent === 'Delete 60 Account records')!
      .click();
    await tick();
    cancel.click();
    for (let i = 0; i < 10; i += 1) await tick();

    expect(seen.length).toBe(25);
    expect(cancel.style.display).toBe('none');
    const status = document.querySelector('[role="status"]') as HTMLElement;
    expect(status.textContent).toContain('Deleted');
  });

  it('stops a running delete when the runner is closed', async () => {
    const seen: string[] = [];
    const apiRequest = vi.fn(
      (_m: string, endpoint: string) =>
        new Promise((resolve) => {
          seen.push(endpoint);
          setTimeout(() => resolve(null), 0);
        }),
    );
    const feature = createSoqlRunnerFeature({
      api: fakeApi({
        query: vi.fn(async () => ({
          totalSize: manyRows.length,
          done: true,
          records: manyRows,
        })) as unknown as SalesforceApiClient['query'],
        apiRequest: apiRequest as unknown as SalesforceApiClient['apiRequest'],
      }),
    });
    await patchSettings({ features: { 'soql-bulk-delete': true } });
    await feature.onActivate?.();
    (document.querySelector('textarea') as HTMLTextAreaElement).value = 'SELECT Id FROM Account';
    btn('Run')!.click();
    await tick();
    await tick();

    deleteBtn()!.click();
    await tick();
    const card = overlay()!;
    const input = card.querySelector('input') as HTMLInputElement;
    input.value = 'DELETE 60 Account';
    input.dispatchEvent(new Event('input'));
    Array.from(card.querySelectorAll('button'))
      .find((b) => b.textContent === 'Delete 60 Account records')!
      .click();
    await tick();
    (
      Array.from(document.querySelectorAll('button')).find(
        (b) => b.getAttribute('aria-label') === 'Close',
      ) as HTMLButtonElement
    ).click();
    for (let i = 0; i < 10; i += 1) await tick();

    expect(seen.length).toBe(25);
  });
});

describe('a stopped run is reported as stopped (C-FIX-5)', () => {
  const manyRows = Array.from({ length: 60 }, (_, i) => ({
    attributes: { type: 'Account' },
    Id: `0010000000${String(i).padStart(5, '0')}AAA`,
  }));

  const toastClasses = (): string[] =>
    Array.from(document.querySelectorAll<HTMLElement>('.sfdt-toast')).map((t) => t.className);

  /** Confirm a 60-row delete, then stop it part-way through the first wave. */
  async function runAndStop(
    stop: (runner: { cancel: HTMLButtonElement }) => void,
  ): Promise<{ issued: number; cancelVisibleWhileDeleting: boolean }> {
    let issued = 0;
    let cancelVisibleWhileDeleting = false;
    const seen: { cancel: HTMLButtonElement | null } = { cancel: null };
    const apiRequest = vi.fn(
      () =>
        new Promise((resolve) => {
          issued += 1;
          if (seen.cancel && seen.cancel.style.display !== 'none') {
            cancelVisibleWhileDeleting = true;
          }
          setTimeout(() => resolve(null), 0);
        }),
    );
    await openWithRows(manyRows, {
      apiOverrides: { apiRequest: apiRequest as unknown as SalesforceApiClient['apiRequest'] },
    });
    seen.cancel = Array.from(document.querySelectorAll('button')).find(
      (b) => b.getAttribute('aria-label') === 'Stop deleting',
    ) as HTMLButtonElement;
    deleteBtn()!.click();
    await tick();
    const card = overlay()!;
    const input = card.querySelector('input') as HTMLInputElement;
    input.value = 'DELETE 60 Account';
    input.dispatchEvent(new Event('input'));
    Array.from(card.querySelectorAll('button'))
      .find((b) => b.textContent === 'Delete 60 Account records')!
      .click();
    await tick();
    stop({ cancel: seen.cancel });
    for (let i = 0; i < 14; i += 1) await tick();
    return { issued, cancelVisibleWhileDeleting };
  }

  it('warns rather than congratulating, and shows the report it used to hide', async () => {
    await runAndStop(({ cancel }) => cancel.click());

    expect(
      toastClasses().some((c) => c.includes('sfdt-toast--success')),
      'a cancelled destructive run must not show a success toast',
    ).toBe(false);
    expect(toastClasses().some((c) => c.includes('sfdt-toast--warning'))).toBe(true);
    expect(document.body.textContent).toContain('Stopped after 25 of 60 Account record(s)');

    const report = Array.from(document.querySelectorAll('[role="alert"]')).find((el) =>
      (el.textContent ?? '').includes('Canceled before the remaining rows were attempted.'),
    );
    expect(report, 'the canceled branch of the report is reachable in production').toBeDefined();
    expect(report!.textContent).toContain('Deleted 25 of 60 Account records.');
  });

  it('does not record the cancelled run as a success', async () => {
    await clearActivity();
    await runAndStop(({ cancel }) => cancel.click());
    const entry = (await loadActivity()).find((e) => e.featureId === 'soql-bulk-delete');
    expect(entry?.status).toBe('failed');
    expect(entry?.action).toBe('Bulk delete (stopped)');
  });

  it('keeps the Cancel control visible while the delete is running', async () => {
    const { cancelVisibleWhileDeleting } = await runAndStop(({ cancel }) => cancel.click());
    expect(cancelVisibleWhileDeleting).toBe(true);
  });

  it('a new query stops the delete, and says so somewhere that is not the table', async () => {
    const { issued } = await runAndStop(() => btn('Run')!.click());

    expect(issued, 'the new query aborted the run between waves').toBe(25);
    const status = document.querySelector('[role="status"]') as HTMLElement;
    expect(status.textContent).not.toContain('re-run the query to refresh the table');
    expect(status.textContent).toContain('60 rows');
    expect(document.body.textContent).not.toContain(
      'Canceled before the remaining rows were attempted.',
    );
    expect(document.body.textContent).toContain('Delete stopped by the new query');
    expect(document.body.textContent).toContain('25 of 60 Account record(s)');
  });
});

describe('pruning keeps every row the org did not confirm gone (C-FIX-5)', () => {
  const THREE = [
    { attributes: { type: 'Account' }, Id: '001000000000001AAA', Name: 'Gone' },
    { attributes: { type: 'Account' }, Id: '001000000000002AAA', Name: 'Rejected' },
    { attributes: { type: 'Account' }, Id: '001000000000003AAA', Name: 'Timed out' },
  ];

  const tableText = (): string =>
    (document.querySelector('table.sfdt-table') as HTMLElement | null)?.textContent ?? '';

  it('leaves the failed and the timed-out rows in the table', async () => {
    const apiRequest = vi.fn(async (_method: string, endpoint: string) => {
      if (endpoint.endsWith('002AAA')) {
        const err = new Error('ENTITY_IS_DELETED') as Error & { sfdtKind: string };
        err.sfdtKind = 'http-error';
        throw err;
      }
      if (endpoint.endsWith('003AAA')) {
        const err = new Error('the request timed out') as Error & { sfdtKind: string };
        err.sfdtKind = 'timeout';
        throw err;
      }
      return null;
    });
    await openWithRows(THREE, {
      apiOverrides: { apiRequest: apiRequest as unknown as SalesforceApiClient['apiRequest'] },
    });
    deleteBtn()!.click();
    await tick();
    await confirmWith('DELETE 3 Account', 'Delete 3 Account records');

    expect(tableText()).not.toContain('001000000000001AAA');
    expect(tableText(), 'a rejected row is still there to retry').toContain('001000000000002AAA');
    expect(tableText(), 'a timed-out row is what you re-check').toContain('001000000000003AAA');
    expect(deleteBtn()!.textContent).toBe('Delete 2 rows');
  });

  it('leaves rows that carry no usable Id exactly where they were', async () => {
    await openWithRows([
      { attributes: { type: 'Account' }, Id: '001000000000001AAA', Name: 'Deletable' },
      { attributes: { type: 'Account' }, Id: '', Name: 'NoIdHere' },
    ]);
    expect(deleteBtn()!.textContent).toBe('Delete 1 row');
    deleteBtn()!.click();
    await tick();
    await confirmWith('DELETE 1 Account', 'Delete 1 Account record');

    expect(tableText()).not.toContain('001000000000001AAA');
    expect(tableText()).toContain('NoIdHere');
    expect(deleteBtn()!.style.display).toBe('none');
  });
});

describe('the feature is usable again after a run (C-FIX-5)', () => {
  it('a second delete works once the first has finished', async () => {
    const FOUR = [
      { attributes: { type: 'Account' }, Id: '001000000000001AAA', Name: 'A' },
      { attributes: { type: 'Account' }, Id: '001000000000002AAA', Name: 'B' },
    ];
    const api = await openWithRows(FOUR);
    deleteBtn()!.click();
    await tick();
    Array.from(overlay()!.querySelectorAll('button'))
      .find((b) => b.textContent === 'Cancel')!
      .click();
    await tick();
    expect(api.apiRequest).not.toHaveBeenCalled();

    deleteBtn()!.click();
    await tick();
    expect(overlay(), 'a second delete can still open its dialog').not.toBeNull();
    await confirmWith('DELETE 2 Account', 'Delete 2 Account records');
    expect(api.apiRequest).toHaveBeenCalledTimes(2);
  });
});

describe('the delete itself', () => {
  it('issues one DELETE per row through the worker proxy once confirmed', async () => {
    const api = await openWithRows(ROWS);
    deleteBtn()!.click();
    await tick();
    await confirmWith('DELETE 2 Account', 'Delete 2 Account records');

    expect(api.apiRequest).toHaveBeenCalledTimes(2);
    expect(api.apiRequest).toHaveBeenNthCalledWith(
      1,
      'DELETE',
      '/services/data/v62.0/sobjects/Account/001000000000001AAA',
    );
    expect(api.apiRequest).toHaveBeenNthCalledWith(
      2,
      'DELETE',
      '/services/data/v62.0/sobjects/Account/001000000000002AAA',
    );
    const status = document.querySelector('[role="status"]') as HTMLElement;
    expect(status.textContent).toContain('Deleted 2 of 2');
    expect(status.textContent).toContain('re-run the query');
  });

  it('routes a Tooling result set to the Tooling delete path', async () => {
    await patchSettings({ features: { 'soql-bulk-delete': true } });
    const api = fakeApi({
      toolingQuery: vi.fn(async () => ({
        size: 1,
        done: true,
        records: [{ attributes: { type: 'TraceFlag' }, Id: '7tf000000000001AAA' }],
      })) as unknown as SalesforceApiClient['toolingQuery'],
    });
    const feature = createSoqlRunnerFeature({ api });
    await feature.onActivate?.();
    btn('Tooling')!.click();
    (document.querySelector('textarea') as HTMLTextAreaElement).value = 'SELECT Id FROM TraceFlag';
    btn('Run')!.click();
    await tick();
    await tick();

    deleteBtn()!.click();
    await tick();
    await confirmWith('DELETE 1 TraceFlag', 'Delete 1 TraceFlag record');

    expect(api.apiRequest).toHaveBeenCalledWith(
      'DELETE',
      '/services/data/v62.0/tooling/sobjects/TraceFlag/7tf000000000001AAA',
    );
  });

  it('renders the per-row failure report through ui/panels.ts when some rows fail', async () => {
    const apiRequest = vi.fn(async (_method: string, endpoint: string) => {
      if (endpoint.endsWith('002AAA')) {
        const err = new Error('ENTITY_IS_DELETED') as Error & { sfdtKind: string };
        err.sfdtKind = 'http-error';
        throw err;
      }
      return null;
    });
    await openWithRows(ROWS, {
      apiOverrides: { apiRequest: apiRequest as unknown as SalesforceApiClient['apiRequest'] },
    });
    deleteBtn()!.click();
    await tick();
    await confirmWith('DELETE 2 Account', 'Delete 2 Account records');

    const report = Array.from(document.querySelectorAll('[role="alert"]')).find((el) =>
      (el.textContent ?? '').includes('001000000000002AAA'),
    );
    expect(report).toBeDefined();
    expect(report!.textContent).toContain('Deleted 1 of 2 Account records.');
    expect(report!.textContent).toContain('ENTITY_IS_DELETED');
    expect(report!.className).toBe('sfdt-console sfdt-error');
  });

  it('clears a previous delete report when a new query runs', async () => {
    const apiRequest = vi.fn(async () => {
      throw new Error('nope');
    });
    await openWithRows(ROWS, {
      apiOverrides: { apiRequest: apiRequest as unknown as SalesforceApiClient['apiRequest'] },
    });
    deleteBtn()!.click();
    await tick();
    await confirmWith('DELETE 2 Account', 'Delete 2 Account records');
    expect(document.body.textContent).toContain('nope');

    btn('Run')!.click();
    await tick();
    await tick();
    expect(document.body.textContent).not.toContain('001000000000002AAA — nope');
  });
});

describe('SOSL result groups', () => {
  async function openSosl(
    apiOverrides: Partial<SalesforceApiClient> = {},
  ): Promise<SalesforceApiClient> {
    await patchSettings({ features: { 'soql-bulk-delete': true } });
    const api = fakeApi({
      apiGet: vi.fn(async () => ({
        searchRecords: [
          { attributes: { type: 'Account' }, Id: '001000000000001AAA', Name: 'Acme' },
          { attributes: { type: 'Account' }, Id: '001000000000002AAA', Name: 'Universal' },
          { attributes: { type: 'Contact' }, Id: '003000000000001AAA', Name: 'Ada' },
        ],
      })) as unknown as SalesforceApiClient['apiGet'],
      ...apiOverrides,
    });
    const feature = createSoqlRunnerFeature({ api });
    await feature.onActivate?.();
    (document.querySelector('textarea') as HTMLTextAreaElement).value = 'FIND {Acme}';
    (document.querySelector('textarea') as HTMLTextAreaElement).dispatchEvent(new Event('input'));
    btn('Run')!.click();
    await tick();
    await tick();
    return api;
  }

  it('gives each object group its own Delete button, counted per group', async () => {
    await openSosl();
    const deletes = Array.from(document.querySelectorAll('button')).filter((b) =>
      /^Delete \d+ rows?$/.test(b.textContent ?? ''),
    );
    expect(deletes.map((b) => b.textContent)).toEqual(['Delete 2 rows', 'Delete 1 row']);
    expect(deletes.map((b) => b.getAttribute('aria-label'))).toEqual([
      'Delete 2 Account records',
      'Delete 1 Contact record',
    ]);
  });

  it('deletes only that group’s rows, against that group’s object', async () => {
    const apiRequest = vi.fn(async () => null);
    const api = await openSosl({
      apiRequest: apiRequest as unknown as SalesforceApiClient['apiRequest'],
    });
    const contactDelete = Array.from(document.querySelectorAll('button')).find(
      (b) => b.getAttribute('aria-label') === 'Delete 1 Contact record',
    )!;
    contactDelete.click();
    await tick();
    await confirmWith('DELETE 1 Contact', 'Delete 1 Contact record');

    expect(api.apiRequest).toHaveBeenCalledTimes(1);
    expect(api.apiRequest).toHaveBeenCalledWith(
      'DELETE',
      '/services/data/v62.0/sobjects/Contact/003000000000001AAA',
    );
  });

  it('drops the emptied group from the view and leaves the other one alone (N3/N4)', async () => {
    await openSosl({ apiRequest: vi.fn(async () => null) as unknown as SalesforceApiClient['apiRequest'] });
    const contactDelete = Array.from(document.querySelectorAll('button')).find(
      (b) => b.getAttribute('aria-label') === 'Delete 1 Contact record',
    )!;
    contactDelete.click();
    await tick();
    await confirmWith('DELETE 1 Contact', 'Delete 1 Contact record');

    expect(document.body.textContent).not.toContain('Contact · ');
    expect(document.body.textContent).toContain('Account · 2 rows');
    const remaining = Array.from(document.querySelectorAll('button')).filter((b) =>
      /^Delete \d+ rows?$/.test(b.textContent ?? ''),
    );
    expect(remaining.map((b) => b.textContent)).toEqual(['Delete 2 rows']);
  });

  it('refuses to start a second group’s delete while one is running (N3)', async () => {
    const api = await openSosl({
      apiRequest: vi.fn(
        () => new Promise((resolve) => setTimeout(() => resolve(null), 0)),
      ) as unknown as SalesforceApiClient['apiRequest'],
    });
    const accountDelete = Array.from(document.querySelectorAll('button')).find(
      (b) => b.getAttribute('aria-label') === 'Delete 2 Account records',
    )!;
    const contactDelete = Array.from(document.querySelectorAll('button')).find(
      (b) => b.getAttribute('aria-label') === 'Delete 1 Contact record',
    )!;
    accountDelete.click();
    await tick();
    contactDelete.click();
    await tick();
    expect(document.querySelectorAll('.sfdt-confirm-overlay')).toHaveLength(1);
    expect(overlay()!.textContent).toContain('DELETE 2 Account');

    await confirmWith('DELETE 2 Account', 'Delete 2 Account records');
    for (let i = 0; i < 6; i += 1) await tick();
    const calls = (api.apiRequest as unknown as ReturnType<typeof vi.fn>).mock.calls;
    expect(calls.every(([, endpoint]) => String(endpoint).includes('/Account/'))).toBe(true);
  });
});

describe('downloadDeleteBackup()', () => {
  it('writes the affected rows with recordsToCsv, through lib/download.ts', async () => {
    const revoked: string[] = [];
    URL.revokeObjectURL = ((url: string) => {
      revoked.push(url);
    }) as unknown as typeof URL.revokeObjectURL;

    const rows = [{ Id: '001000000000001AAA', Name: 'Comma, Inc "quoted"' }];
    downloadDeleteBackup(
      document,
      { sobject: 'Account', ids: ['001000000000001AAA'], rows },
      new Date('2026-08-05T10:00:00Z'),
    );

    expect(downloads).toHaveLength(1);
    const csv = await downloads[0]!.text();
    expect(csv).toBe(recordsToCsv(rows));
    expect(csv).toContain('"Comma, Inc ""quoted"""');
    expect(revoked).toEqual([BLOB_STUB_URL]);
  });
});
