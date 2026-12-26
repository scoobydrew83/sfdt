import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createDebugLogViewerFeature, type ApexLogRow } from '../features/debug-log-viewer.js';
import { recordValueLeak, schemaFieldsForPrompt } from '../features/soql-nl-generate.js';
import {
  createTriggerConflictsFeature,
  _triggerConflictsTestApi,
  type TriggeredFlowRow,
} from '../features/trigger-conflicts.js';
import { createDataImportFeature } from '../features/data-import.js';
import { createTraceFlagsFeature, writeCustomPreset, MANAGED_LEVEL_NAMES } from '../features/trace-flags.js';
import { createEventMonitorFeature } from '../features/event-monitor.js';
import { setWorkspaceViewSink } from '../ui/present-view.js';
import type { SalesforceApiClient } from '../lib/salesforce-api.js';

const flush = async (times = 8): Promise<void> => {
  for (let i = 0; i < times; i += 1) await new Promise((r) => setTimeout(r, 0));
};
const btn = (text: string): HTMLButtonElement =>
  [...document.querySelectorAll('button')].find((b) => b.textContent === text) as HTMLButtonElement;
const deferred = <T>() => {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => { resolve = r; });
  return { promise, resolve };
};
const asApi = (o: Record<string, unknown>): SalesforceApiClient => o as unknown as SalesforceApiClient;

beforeEach(() => {
  document.body.replaceChildren();
  setWorkspaceViewSink(null);
  window.history.replaceState({}, '', 'https://x.lightning.force.com/lightning/setup/SetupOneHome/home');
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('debug-log-viewer guards', () => {
  const START = '2026-06-22T12:00:00.000Z';
  const row = (over: Partial<ApexLogRow> = {}): ApexLogRow => ({
    Id: '07L000000000001', Operation: '/apex/run', Application: 'Unknown', Status: 'Success',
    LogLength: 2048, DurationMilliseconds: 120, StartTime: START, LogUser: { Name: 'Ada' }, ...over,
  });

  async function open(over: Record<string, unknown> = {}) {
    const api = {
      toolingQuery: vi.fn(async () => ({ records: [row()], size: 1, done: true })),
      apiGetText: vi.fn(async () => 'LOG BODY'),
      apiRequest: vi.fn(async () => null),
      query: vi.fn(async () => ({ records: [{ Id: '07L000000000001' }], done: true })),
      queryMore: vi.fn(),
      ...over,
    };
    await createDebugLogViewerFeature({ api: asApi(api) }).onActivate?.();
    await flush();
    return api;
  }
  const logRow = (): HTMLElement =>
    [...document.querySelectorAll<HTMLElement>('tbody tr')].find((r) => r.textContent?.includes('/apex/run'))!;
  const deleteAll = (): HTMLButtonElement =>
    [...document.querySelectorAll('button')].find((b) => b.textContent?.includes('Delete all logs'))!;
  const confirmDelete = (): HTMLButtonElement =>
    [...document.querySelectorAll<HTMLButtonElement>('.sfdt-confirm-overlay button')].find((b) => b.textContent === 'Delete')!;

  it('clears the file input so the same file can be picked again', async () => {
    await open();
    const input = document.querySelector('input[type="file"]') as HTMLInputElement;
    const reset = vi.fn();
    Object.defineProperty(input, 'files', { value: [], configurable: true });
    Object.defineProperty(input, 'value', { set: reset, get: () => 'a.log', configurable: true });
    input.dispatchEvent(new Event('change'));
    expect(reset).toHaveBeenCalledWith('');
  });

  it('stops announcing an error when the next log body loads', async () => {
    await open({ apiGetText: vi.fn().mockRejectedValueOnce(new Error('no body')).mockResolvedValue('fine') });
    logRow().click();
    await flush();
    const pane = [...document.querySelectorAll<HTMLElement>('.sfdt-console')].find((e) => e.textContent?.includes('no body'))!;
    expect(pane.getAttribute('role')).toBe('alert');
    logRow().click();
    await flush();
    expect(pane.textContent).toContain('fine');
    expect(pane.hasAttribute('role')).toBe(false);
  });

  it('filters by the start time as it is shown in the table', async () => {
    await open();
    const filter = [...document.querySelectorAll<HTMLInputElement>('input')].find((i) => i.type === 'text' || i.type === 'search')!;
    filter.value = new Date(START).toLocaleString();
    filter.dispatchEvent(new Event('input'));
    await flush();
    expect(logRow()).toBeDefined();
  });

  it('Analyze does not also open the log in the pane', async () => {
    const api = await open();
    [...logRow().querySelectorAll('button')].find((b) => /Analyze/.test(b.textContent ?? ''))!.click();
    await flush();
    expect(api.apiGetText).toHaveBeenCalledTimes(1);
  });

  it('leaves the focus where the user moved it while the logs were counted', async () => {
    const count = deferred<unknown>();
    await open({ query: vi.fn(() => count.promise) });
    deleteAll().focus();
    deleteAll().click();
    await flush();
    const other = document.querySelector('input') as HTMLInputElement;
    other.focus();
    count.resolve({ records: [], done: true });
    await flush();
    expect(document.activeElement).toBe(other);
  });

  it('deletes at most ten logs at a time', async () => {
    let running = 0;
    let most = 0;
    const ids = Array.from({ length: 25 }, (_, i) => ({ Id: `07L${i}` }));
    const api = await open({
      query: vi.fn(async () => ({ records: ids, done: true })),
      apiRequest: vi.fn(async () => {
        running += 1;
        most = Math.max(most, running);
        await new Promise((r) => setTimeout(r, 0));
        running -= 1;
        return null;
      }),
    });
    deleteAll().click();
    await flush();
    confirmDelete().click();
    await flush(20);
    expect(api.apiRequest).toHaveBeenCalledTimes(25);
    expect(most).toBe(10);
  });

  it('opens one delete dialog however often Delete all logs is clicked', async () => {
    const api = await open();
    deleteAll().click();
    await flush();
    deleteAll().click();
    await flush();
    expect(api.query).toHaveBeenCalledTimes(1);
    expect(document.querySelectorAll('.sfdt-confirm-overlay')).toHaveLength(1);
  });
});

describe('soql-nl-generate guards', () => {
  it('does not call a field required when the describe omits nillable', () => {
    expect(schemaFieldsForPrompt({ fields: [{ name: 'Name' }] } as never)[0]!.nillable).toBe(true);
  });

  it('does not mistake the object name in the row envelope for a leaked value', () => {
    const records = [{ attributes: { type: 'Opportunity' }, StageName: 'Won' }];
    expect(recordValueLeak('## Opportunity fields', '', records)).toBeNull();
  });
});

describe('trigger-conflicts guards', () => {
  const flowRow = (name: string, TriggerType: string): TriggeredFlowRow => ({
    ApiName: name, Label: name, TriggerType, RecordTriggerType: 'Update', TriggerObjectOrEventLabel: 'Account',
    TriggerObjectOrEvent: { QualifiedApiName: 'Account' }, ActiveVersionId: null, TriggerOrder: null,
  } as TriggeredFlowRow);
  const api = (query: unknown): SalesforceApiClient =>
    asApi({ query, toolingQuery: vi.fn(async () => ({ records: [], size: 0, done: true })) });

  it('lists after-save flows before before-delete flows', async () => {
    const rows = [flowRow('Z_Delete', 'RecordBeforeDelete'), flowRow('A_After', 'RecordAfterSave')];
    await createTriggerConflictsFeature({ api: api(async () => ({ records: rows, done: true, totalSize: 2 })) }).onActivate?.();
    await flush();
    const text = document.body.textContent!;
    expect(text.indexOf('A_After')).toBeGreaterThan(-1);
    expect(text.indexOf('A_After')).toBeLessThan(text.indexOf('Z_Delete'));
  });

  it('draws the view the user picked last when the rows arrive late', async () => {
    const rows = deferred<unknown>();
    void createTriggerConflictsFeature({ api: api(() => rows.promise) }).onActivate?.();
    await flush();
    btn('Conflicts').click();
    btn('All triggered flows').click();
    rows.resolve({ records: [flowRow('Only_Flow', 'RecordAfterSave')], done: true, totalSize: 1 });
    await flush();
    const drawn = [...document.querySelectorAll('.sfdt-view-main *')].filter(
      (e) => e.children.length === 0 && e.textContent === 'Only_Flow',
    );
    expect(drawn).toHaveLength(1);
  });
});

describe('trigger-conflicts row buttons', () => {
  function rowWith(onDeactivate = vi.fn(async () => ({ ok: true }))) {
    const results = document.createElement('div');
    document.body.appendChild(results);
    const flow = { flowId: 'A', label: 'A', entryCriteriaRead: true, triggerOrder: 1 };
    _triggerConflictsTestApi().renderConflicts(
      document, results,
      {
        groups: [{ objectApiName: 'Account', triggerTiming: 'AfterSave', triggerEvent: 'Update', flagged: false, flows: [flow] }],
        extras: { A: { developerName: 'A', latestVersionNumber: 4, active: true } },
        unplaced: [],
      } as never,
      { onDeactivate, onActivate: vi.fn(async () => ({ ok: true })) },
    );
  }

  it('Activate keeps its icon beside the version number', () => {
    rowWith();
    expect(btn('Activate v4').querySelector('svg')).not.toBeNull();
  });

  it('opens one confirmation however often Deactivate is clicked', async () => {
    rowWith();
    btn('Deactivate').click();
    btn('Deactivate').click();
    await flush();
    expect(document.querySelectorAll('.sfdt-confirm-overlay')).toHaveLength(1);
  });
});

describe('data-import guards', () => {
  const FIELDS = [
    { name: 'Id', label: 'Record ID', type: 'id', idLookup: true, externalId: false },
    { name: 'Name', label: 'Name', type: 'string', idLookup: false, externalId: false },
    { name: 'Ext__c', label: 'Ext', type: 'string', idLookup: true, externalId: true },
  ];

  async function open(object: string, csv: string, apiSoap: ReturnType<typeof vi.fn>) {
    const api = asApi({
      apiGet: vi.fn(async (url: string) =>
        url.includes('/describe') ? { name: object, label: object, fields: FIELDS }
          : { sobjects: [{ name: object, label: object, queryable: true, createable: true, updateable: true, keyPrefix: '001' }] }),
      apiSoap,
    });
    const feature = createDataImportFeature({ api });
    await feature.onActivate?.();
    await flush();
    const paste = document.querySelector('textarea') as HTMLTextAreaElement;
    paste.value = csv;
    paste.dispatchEvent(new Event('input'));
    await flush();
    const target = document.querySelector('select') as HTMLSelectElement;
    target.value = object;
    target.dispatchEvent(new Event('change'));
    await flush();
  }
  const operation = (): HTMLSelectElement =>
    [...document.querySelectorAll('select')].find((s) => [...s.options].some((o) => o.value === 'delete'))!;
  const choose = (value: string): void => {
    operation().value = value;
    operation().dispatchEvent(new Event('change'));
  };

  it('stops sending batches once the import view is closed', async () => {
    const first = deferred<unknown>();
    const apiSoap = vi.fn(() => first.promise);
    await open('Account', `Name\n${Array.from({ length: 500 }, (_, i) => `r${i}`).join('\n')}`, apiSoap);
    btn('Start Import').click();
    await flush();
    const sent = apiSoap.mock.calls.length;
    (document.querySelector('button[aria-label="Close"]') as HTMLButtonElement).click();
    first.resolve([]);
    await flush();
    expect(apiSoap).toHaveBeenCalledTimes(sent);
  });

  it('allows only upsert for a custom metadata type', async () => {
    await open('Setting__mdt', 'Name\nA', vi.fn(async () => []));
    expect(operation().value).toBe('upsert');
    expect(operation().disabled).toBe(true);
  });

  it('shows at most a thousand result rows and says how many more there are', async () => {
    const apiSoap = vi.fn(async (_w: string, _m: string, args: { sObjects: unknown[] }) =>
      args.sObjects.map(() => ({ success: 'true', id: '001' })));
    await open('Account', `Name\n${Array.from({ length: 1005 }, (_, i) => `r${i}`).join('\n')}`, apiSoap);
    btn('Start Import').click();
    await vi.waitFor(() => expect(document.body.textContent).toContain('Succeeded: 1005'));
    const table = [...document.querySelectorAll('tbody')].find((b) => b.textContent?.includes('more rows'))!;
    expect(table.children).toHaveLength(1001);
  });

  it('never clears the Id or the external id of an upserted row', async () => {
    const apiSoap = vi.fn(async (_w: string, _m: string, _args: unknown) => [{ success: 'true', id: '001' }]);
    await open('Account', 'Id,Ext,Name\n,,\n,,A', apiSoap);
    choose('upsert');
    await flush();
    btn('Start Import').click();
    await flush();
    const sent = (apiSoap.mock.calls[0]![2] as { sObjects: Array<{ fieldsToNull: string[] }> }).sObjects;
    expect(sent[0]!.fieldsToNull).toEqual(['Name']);
  });
});

describe('trace-flags guards', () => {
  const FLAG = {
    Id: '7tf1', TracedEntityId: '005user', DebugLevelId: '7dllevel', LogType: 'DEVELOPER_LOG',
    StartDate: '2999-01-01T00:00:00.000Z', ExpirationDate: '2999-01-01T12:00:00.000Z',
  };

  async function open(over: Record<string, unknown> = {}) {
    const api = {
      apiGet: vi.fn(async (): Promise<unknown> => ({ user_id: '005me' })),
      apiRequest: vi.fn(async () => ({ id: 'new' })),
      toolingQuery: vi.fn(async (_soql: string): Promise<unknown> => ({ records: [], size: 0, done: true })),
      query: vi.fn(async (): Promise<unknown> => ({ records: [], done: true, totalSize: 0 })),
      ...over,
    };
    const feature = createTraceFlagsFeature({ api: asApi(api) });
    await feature.onActivate?.();
    await flush();
    return { api, feature };
  }

  it('asks Chatter who the user is when userinfo fails', async () => {
    const { api } = await open({
      apiGet: vi.fn(async (url: string) => {
        if (url.includes('userinfo')) throw new Error('blocked');
        return { id: '005chatter' };
      }),
    });
    btn('Me').click();
    await flush();
    expect(api.apiRequest).toHaveBeenCalledWith(
      'POST', expect.stringContaining('/TraceFlag'), expect.objectContaining({ TracedEntityId: '005chatter' }));
  });

  it('writes an edited custom preset to the level that already exists', async () => {
    await writeCustomPreset({ ApexCode: 'FINEST' } as never);
    const { api } = await open({
      toolingQuery: vi.fn(async (soql: string) =>
        soql.includes(MANAGED_LEVEL_NAMES.custom) ? { records: [{ Id: '7dlcustom' }] } : { records: [] }),
    });
    const preset = [...document.querySelectorAll('select')].find((s) => [...s.options].some((o) => o.value === 'custom'))!;
    preset.value = 'custom';
    preset.dispatchEvent(new Event('change'));
    btn('Me').click();
    await flush();
    expect(api.apiRequest).toHaveBeenCalledWith(
      'PATCH', expect.stringContaining('7dlcustom'), expect.objectContaining({ ApexCode: 'FINEST' }));
  });

  it('extends the existing trace flag instead of adding a second one', async () => {
    const { api } = await open({
      toolingQuery: vi.fn(async (soql: string) =>
        soql.includes('FROM TraceFlag') ? { records: [FLAG] } : { records: [{ Id: '7dlbasic' }] }),
    });
    btn('Me').click();
    await flush();
    const methods = (api.apiRequest.mock.calls as unknown[][]).map((c) => c[0]);
    expect(methods).toEqual(['PATCH']);
  });

  it('shows ids when the user names cannot be read', async () => {
    await open({
      toolingQuery: vi.fn(async (soql: string) => ({ records: soql.includes('FROM TraceFlag') ? [FLAG] : [] })),
      query: vi.fn(async () => { throw new Error('no access'); }),
    });
    expect(document.body.textContent).toContain('005user');
  });

  it('searches users once after the typing stops', async () => {
    const { api } = await open();
    const search = document.querySelector('input[aria-label="Find a user by name or username"]') as HTMLInputElement;
    vi.useFakeTimers();
    for (const term of ['ad', 'ada', 'ada l']) {
      search.value = term;
      search.dispatchEvent(new Event('input'));
    }
    await vi.advanceTimersByTimeAsync(400);
    expect(api.query).toHaveBeenCalledTimes(1);
  });

  it('stops the countdown when the feature is torn down', async () => {
    const set = vi.spyOn(globalThis, 'setInterval');
    const clear = vi.spyOn(globalThis, 'clearInterval');
    const { feature } = await open({
      toolingQuery: vi.fn(async (soql: string) => ({ records: soql.includes('FROM TraceFlag') ? [FLAG] : [] })),
    });
    const timer = set.mock.results.at(-1)!.value;
    await feature.teardown?.();
    expect(clear).toHaveBeenCalledWith(timer);
  });
});

describe('event-monitor guards', () => {
  async function subscribe(postMessage: (m: { cmd: string }) => void) {
    const port = {
      postMessage: vi.fn(postMessage), disconnect: vi.fn(),
      onMessage: { addListener: vi.fn() }, onDisconnect: { addListener: vi.fn() },
    };
    const api = asApi({
      apiVersion: 'v62.0', orgOrigin: 'https://acme.lightning.force.com',
      apiGet: vi.fn(async () => ({ records: [{ QualifiedApiName: 'My_Event__e', Label: 'My Event' }] })),
      toolingQuery: vi.fn(async () => ({ records: [] })), limits: vi.fn(async () => ({})),
    });
    await createEventMonitorFeature({ api, connect: () => port as never }).onActivate?.();
    await flush();
    btn('Subscribe').click();
    await flush();
    return port;
  }
  const close = (): void => (document.querySelector('button[aria-label="Close"]') as HTMLButtonElement).click();

  it('disconnects the stream when the view closes', async () => {
    const port = await subscribe(() => {});
    close();
    expect(port.disconnect).toHaveBeenCalled();
  });

  it('closes cleanly when the worker has already dropped the stream', async () => {
    const port = await subscribe((m) => {
      if (m.cmd === 'unsubscribe') throw new Error('Attempting to use a disconnected port object');
    });
    close();
    expect(port.disconnect).toHaveBeenCalled();
  });
});
