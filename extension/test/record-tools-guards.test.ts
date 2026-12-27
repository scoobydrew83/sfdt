import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createMetadataRetrieveFeature } from '../features/metadata-retrieve.js';
import { createSchemaBrowserFeature, buildObjectAuditQuery } from '../features/schema-browser.js';
import { createInspectRecordFeature } from '../features/inspect-record.js';
import { createApexAnonymousFeature, _apexAnonymousTestApi } from '../features/apex-anonymous.js';
import { setSessionApiVersion } from '../lib/api-version.js';
import { _resetDescribeCachesForTests } from '../lib/describe-cache.js';
import { clearActivity, loadActivity } from '../lib/activity-log.js';
import {
  _resetSettingsShapesForTests,
  _clearSettingsCacheForTests,
  loadSettings,
  saveSettings,
  type Settings,
} from '../lib/settings.js';
import { SalesforceRestError, type SalesforceApiClient } from '../lib/salesforce-api.js';

const { pushApexSnippet, readApexSnippets, writeSelectedDebugLevelId, DEBUG_LEVEL_DEVELOPER_NAME } =
  _apexAnonymousTestApi();

const flush = async (times = 8): Promise<void> => {
  for (let i = 0; i < times; i += 1) await new Promise((r) => setTimeout(r, 0));
};
const btn = (text: string): HTMLButtonElement =>
  [...document.querySelectorAll('button')].find((b) => b.textContent === text) as HTMLButtonElement;
const leaf = (text: string): HTMLElement =>
  [...document.querySelectorAll<HTMLElement>('span, div')].find(
    (e) => e.children.length === 0 && e.textContent?.includes(text),
  ) as HTMLElement;

const REC = '001800000000001AAA';
let orgCounter = 0;

beforeEach(() => {
  _resetDescribeCachesForTests();
  document.body.replaceChildren();
  window.history.replaceState({}, '', `https://x.lightning.force.com/lightning/r/Account/${REC}/view`);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  setSessionApiVersion(null);
});

describe('metadata-retrieve guards', () => {
  const offline = async () => ({
    call: async () => ({ ok: false, requestId: 'r', error: 'sfdt is not running', code: 'BRIDGE_OFFLINE' }),
  });

  function soapApi(answers: Record<string, unknown> = {}) {
    const apiSoap = vi.fn(async (_w: string, method: string): Promise<unknown> => {
      if (method in answers) {
        const a = answers[method];
        if (a instanceof Error) throw a;
        return a;
      }
      if (method === 'describeMetadata') return { metadataObjects: [{ xmlName: 'ApexClass', inFolder: false }] };
      if (method === 'listMetadata') return [{ fullName: 'Alpha', type: 'ApexClass', id: '1' }];
      return { id: 'job1' };
    });
    return { api: { apiVersion: 'v62.0', apiSoap } as unknown as SalesforceApiClient, apiSoap };
  }

  async function open(answers: Record<string, unknown> = {}) {
    const { api, apiSoap } = soapApi(answers);
    const feature = createMetadataRetrieveFeature({ api, bridgeFactory: offline as never });
    await feature.onActivate?.();
    await flush();
    return apiSoap;
  }

  it('keeps the line breaks of a multi-line org error in the log', async () => {
    await open({ describeMetadata: new Error('org says no\nwhat to do') });
    expect(leaf('org says no').classList.contains('sfdt-msg')).toBe(true);
  });

  it('fetches the full member list again after a package.xml import', async () => {
    const apiSoap = await open();
    const expand = (): void => {
      const label = [...document.querySelectorAll('span')].find(
        (s) => s.textContent === 'ApexClass' && s.parentElement?.querySelector('input[type="checkbox"]'),
      )!;
      label.parentElement!.querySelector('button')!.click();
    };
    const lists = (): number => apiSoap.mock.calls.filter((c) => c[1] === 'listMetadata').length;
    expand();
    await flush();
    expect(lists()).toBe(1);

    const click = vi.spyOn(HTMLInputElement.prototype, 'click').mockImplementation(() => {});
    btn('Import XML').click();
    const input = click.mock.contexts[0] as HTMLInputElement;
    click.mockRestore();
    const xml = '<Package><types><members>Beta</members><name>ApexClass</name></types></Package>';
    Object.defineProperty(input, 'files', { value: [new File([xml], 'package.xml')], configurable: true });
    input.dispatchEvent(new Event('change'));
    await vi.waitFor(() => expect(document.body.textContent).toContain('Beta'));
    expand();
    await flush();
    expand();
    await flush();
    expect(lists()).toBe(2);
  });

  it.each([
    ['Retrieve', 'checkRetrieveStatus'],
    ['Deploy', 'checkDeployStatus'],
  ])('%s stops polling a stalled job after five minutes', async (kind, method) => {
    const apiSoap = await open({ [method]: { done: false } });
    if (kind === 'Deploy') {
      vi.stubGlobal('FileReader', class {
        onload: ((e: unknown) => void) | null = null;
        readAsArrayBuffer(): void { this.onload?.({ target: { result: new ArrayBuffer(4) } }); }
      });
      btn('Deploy').click();
      const zip = document.querySelector('input[type="file"][accept=".zip"]') as HTMLInputElement;
      Object.defineProperty(zip, 'files', { value: [new File(['zip'], 'a.zip')], configurable: true });
    }
    vi.useFakeTimers();
    btn(kind === 'Retrieve' ? 'Retrieve Zip' : 'Deploy ZIP').click();
    await vi.advanceTimersByTimeAsync(6 * 60 * 1000);
    const polls = apiSoap.mock.calls.filter((c) => c[1] === method).length;
    expect(polls).toBe(150);
    expect(document.body.textContent).toContain(`${kind} timed out after 300s`);
  });

  it('downloads both files of the destructive pair', async () => {
    await open();
    const names: string[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      names.push(this.download);
    });
    const mode = [...document.querySelectorAll<HTMLElement>('button, input, option')].find((e) =>
      /destructive/i.test(`${e.textContent} ${(e as HTMLInputElement).value ?? ''}`),
    )!;
    if (mode instanceof HTMLOptionElement) {
      const select = mode.closest('select')!;
      select.value = mode.value;
      select.dispatchEvent(new Event('change'));
    } else if (mode instanceof HTMLInputElement) {
      mode.checked = true;
      mode.dispatchEvent(new Event('change'));
    } else mode.click();
    await flush();
    btn('Download XML').click();
    expect(names).toEqual(['destructiveChanges.xml', 'package.xml']);
  });

  it('shows the API version that the session reports after the view opened', async () => {
    await open();
    setSessionApiVersion(59);
    expect(leaf('Salesforce API').textContent).toBe('Salesforce API v59.0');
  });
});

describe('schema-browser guards', () => {
  const f = (name: string, extra: Record<string, unknown> = {}) => ({
    name, label: name, type: 'string', nillable: true, calculated: false, relationshipName: null,
    referenceTo: [], picklistValues: [], ...extra,
  });

  function schemaApi(over: { global?: () => unknown; children?: number } = {}) {
    const describeOf = (name: string) => ({
      name,
      label: name,
      custom: name.endsWith('__c'),
      fields: [f('Name'), f('Industry'), f('Phone')],
      childRelationships: Array.from({ length: over.children ?? 0 }, (_, i) => ({
        childSObject: `Child${i}__c`, field: 'Parent__c', relationshipName: `Kids${i}__r`,
      })),
    });
    const apiGet = vi.fn(async (url: string): Promise<unknown> => {
      if (url.includes('/limits/recordCount')) return { sObjects: [{ name: 'Account', count: 7 }] };
      const m = /\/sobjects\/([^/]+)\/describe/.exec(url);
      if (m) return describeOf(m[1]!);
      if (over.global) return over.global();
      return { sobjects: ['Account', 'Contact'].map((n) => ({ name: n, label: n, keyPrefix: null })) };
    });
    const toolingQuery = vi.fn(async () => ({ records: [], size: 0, done: true }));
    const api = {
      apiVersion: 'v62.0',
      orgOrigin: `https://guard${orgCounter++}.my.salesforce.com`,
      apiGet, toolingQuery, query: vi.fn(), apiRequest: vi.fn(),
    } as unknown as SalesforceApiClient;
    return { api, apiGet, toolingQuery };
  }

  it('asks for the audit row without the __c suffix', () => {
    expect(buildObjectAuditQuery('Invoice__c')).toContain("DeveloperName = 'Invoice'");
  });

  it('counts the records of an object once, however often it is shown', async () => {
    const { api, apiGet } = schemaApi();
    const feature = createSchemaBrowserFeature({ api });
    for (let visit = 0; visit < 2; visit += 1) {
      await feature.openFor('Account');
      await flush();
      (document.querySelector('button[aria-label="Close"]') as HTMLButtonElement).click();
    }
    const counts = apiGet.mock.calls.filter((c) => String(c[0]).includes('recordCount') && String(c[0]).includes('Account'));
    expect(counts).toHaveLength(1);
  });

  it('shows why the object list failed, on separate lines', async () => {
    const { api } = schemaApi({ global: () => { throw new Error('API_DISABLED\nask an admin'); } });
    await createSchemaBrowserFeature({ api }).onActivate!();
    await flush();
    const line = leaf('Failed to load objects');
    expect(line.textContent).toContain('API_DISABLED');
    expect(line.classList.contains('sfdt-msg')).toBe(true);
  });

  it('shows the API version that the session reports after the view opened', async () => {
    await createSchemaBrowserFeature({ api: schemaApi().api }).onActivate!();
    setSessionApiVersion(59);
    expect(leaf('Salesforce API').textContent).toBe('Salesforce API v59.0');
  });

  it('asks for an audit row for custom objects only', async () => {
    const { api, toolingQuery } = schemaApi();
    const feature = createSchemaBrowserFeature({ api });
    await feature.openFor('Account');
    await flush();
    expect(toolingQuery).not.toHaveBeenCalled();
    await feature.openFor('Invoice__c');
    await flush();
    expect(toolingQuery).toHaveBeenCalledTimes(1);
  });

  it('says how many related objects the graph leaves out', async () => {
    await createSchemaBrowserFeature({ api: schemaApi({ children: 40 }).api }).openFor('Account');
    await flush();
    expect(document.body.textContent).toMatch(/\d+ more related objects not shown/);
  });

  it('generates the query in describe order after a field is ticked again', async () => {
    const runQueryInRunner = vi.fn();
    await createSchemaBrowserFeature({ api: schemaApi().api, runQueryInRunner }).openFor('Account');
    await flush();
    const toggle = (on: boolean): void => {
      const box = [...document.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')].find((b) =>
        b.getAttribute('aria-label')?.includes('Name'),
      )!;
      box.checked = on;
      box.dispatchEvent(new Event('change'));
    };
    toggle(false);
    toggle(true);
    btn('Generate SOQL').click();
    expect(runQueryInRunner.mock.calls[0]![0]).toContain('SELECT Name, Industry, Phone');
  });
});

describe('inspect-record guards', () => {
  const FIELDS = [
    { name: 'Name', label: 'Account Name', type: 'string' },
    { name: 'OwnerId', label: 'Owner', type: 'reference', referenceTo: ['User'], relationshipName: 'Owner', updateable: false },
  ].map((x) => ({
    relationshipName: null, referenceTo: [], picklistValues: [], nillable: true, calculated: false,
    updateable: true, createable: true, ...x,
  }));

  async function open(apiRequest: ReturnType<typeof vi.fn> = vi.fn(async () => null)) {
    _resetSettingsShapesForTests();
    _clearSettingsCacheForTests();
    const apiGet = vi.fn(async (path: string): Promise<unknown> => {
      if (path.includes('/describe')) return { name: 'Account', label: 'Account', fields: FIELDS };
      if (path.includes(`/Account/${REC}`)) return { Id: REC, Name: 'Acme', OwnerId: '005800000000001AAA' };
      return { sobjects: [{ name: 'Account', label: 'Account', keyPrefix: '001' }] };
    });
    const api = { query: vi.fn(), toolingQuery: vi.fn(), queryMore: vi.fn(), apiGet, apiRequest } as unknown as SalesforceApiClient;
    await createInspectRecordFeature({ api }).onActivate?.();
    await flush();
    return { apiGet, apiRequest };
  }
  const nameInput = (): HTMLInputElement =>
    [...document.querySelectorAll('tbody tr')]
      .find((tr) => tr.querySelector('td:nth-child(2)')?.textContent === 'Name')!
      .querySelector('input') as HTMLInputElement;

  it('says why a referenced record could not be opened', async () => {
    const { apiGet } = await open();
    apiGet.mockRejectedValue(new Error('no access to the user object'));
    _resetDescribeCachesForTests();
    [...document.querySelectorAll<HTMLElement>('.sfdt-link')].find((e) => e.textContent === '005800000000001AAA')!.click();
    await flush();
    expect(document.querySelector('.sfdt-toast')?.textContent).toContain('no access to the user object');
  });

  it('Escape in a cell restores the value and leaves the inspector open', async () => {
    await open();
    const input = nameInput();
    input.value = 'Changed';
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    expect(document.querySelector('.sfdt-view-overlay')).not.toBeNull();
    expect(input.value).toBe('Acme');
  });

  it('clears the previous field error when a save is retried', async () => {
    const rejected = new SalesforceRestError('bad', 400, [
      { message: 'Name is too long', errorCode: 'STRING_TOO_LONG', fields: ['Name'] },
    ]);
    let release: (v: unknown) => void = () => {};
    const apiRequest = vi
      .fn()
      .mockRejectedValueOnce(rejected)
      .mockImplementationOnce(() => new Promise((r) => { release = r; }));
    await open(apiRequest);
    const save = (): HTMLButtonElement =>
      [...document.querySelectorAll('button')].find((b) => /Save Changes|Saving/.test(b.textContent ?? '')) as HTMLButtonElement;
    const type = (value: string): void => {
      const input = nameInput();
      input.value = value;
      input.dispatchEvent(new Event('change'));
    };
    type('Too long');
    save().click();
    await flush();
    const banner = [...document.querySelectorAll<HTMLElement>('.sfdt-view-overlay [role="alert"]')].find((e) =>
      e.textContent?.includes('No changes were saved'),
    )!;
    expect(banner.style.display).toBe('block');
    save().click();
    await flush();
    expect(apiRequest).toHaveBeenCalledTimes(2);
    expect(banner.style.display).toBe('none');
    release(null);
    await flush();
  });
});

describe('apex-anonymous guards', () => {
  const ok = {
    compiled: true, compileProblem: null, success: true, line: -1, column: -1,
    exceptionMessage: null, exceptionStackTrace: null,
  };
  const LEVELS = [
    { Id: '7dl000000000001', DeveloperName: 'Team', MasterLabel: 'Team' },
    { Id: '7dl000000000002', DeveloperName: DEBUG_LEVEL_DEVELOPER_NAME, MasterLabel: DEBUG_LEVEL_DEVELOPER_NAME },
  ];

  interface Over {
    apiGet?: (url: string) => unknown;
    tooling?: (soql: string) => unknown;
    apiGetText?: ReturnType<typeof vi.fn>;
    settings?: Record<string, unknown>;
  }

  async function open(over: Over = {}) {
    const base = await loadSettings();
    await saveSettings({
      ...base,
      featureSettings: { 'apex-anonymous': over.settings ?? { captureLogs: true, historyEnabled: false } },
    } as Settings);
    let logs = 0;
    const api = {
      apiVersion: 'v62.0',
      apiGet: vi.fn(async (url: string) => {
        const custom = over.apiGet?.(url);
        if (custom !== undefined) return custom;
        return url.includes('userinfo') ? { user_id: '005000000000001' } : ok;
      }),
      toolingQuery: vi.fn(async (soql: string) => {
        const custom = over.tooling?.(soql);
        if (custom !== undefined) return { records: await custom, size: 1, done: true };
        if (soql.includes('FROM ApexLog')) {
          logs += 1;
          return { records: [{ Id: logs === 1 ? '07Lold' : '07Lnew' }], size: 1, done: true };
        }
        if (soql.includes('FROM DebugLevel')) return { records: LEVELS, size: 2, done: true };
        return { records: [], size: 0, done: true };
      }),
      apiGetText: over.apiGetText ?? vi.fn(async () => 'EXECUTION_STARTED'),
      apiRequest: vi.fn(async () => ({ id: '7tf000000000001' })),
      query: vi.fn(async () => ({ records: [], done: true })),
    };
    const win = {
      location: { href: 'https://x.lightning.force.com/lightning/setup/SetupOneHome/home' },
      setTimeout: (fn: () => void) => { fn(); return 0; },
    } as unknown as Window;
    await createApexAnonymousFeature({ api: api as unknown as SalesforceApiClient, win }).onActivate?.();
    return api;
  }
  const execute = async (): Promise<void> => {
    btn('Execute').click();
    await flush(16);
  };
  const text = (): string => document.querySelector('.sfdt-view-overlay')?.textContent ?? '';
  const picker = (): HTMLSelectElement => document.querySelector('.sfdt-view-overlay select') as HTMLSelectElement;

  afterEach(async () => {
    await writeSelectedDebugLevelId('');
  });

  it('never drops an older snippet when another one is saved', async () => {
    for (let i = 0; i < 30; i += 1) await pushApexSnippet({ name: `s${i}`, code: `${i}` } as never);
    expect(await readApexSnippets()).toHaveLength(30);
  });

  it('identifies the user through Chatter when userinfo fails', async () => {
    const api = await open({
      apiGet: (url) => {
        if (url.includes('userinfo')) throw new Error('blocked');
        return url.includes('/chatter/users/me') ? { id: '005000000000009' } : undefined;
      },
    });
    await flush();
    await execute();
    expect(api.apiRequest).toHaveBeenCalledWith('POST', expect.stringContaining('/TraceFlag'), expect.objectContaining({ TracedEntityId: '005000000000009' }));
  });

  it('leaves an active trace flag alone when the user picked no level', async () => {
    const api = await open({
      tooling: (soql) =>
        soql.includes('FROM TraceFlag')
          ? [{ Id: '7tf000000000001', ExpirationDate: '2999-01-01T00:00:00.000Z', DebugLevelId: '7dl000000000003' }]
          : undefined,
    });
    await flush();
    await execute();
    expect(api.apiRequest).not.toHaveBeenCalled();
  });

  it('captures the log by default for settings saved before that option existed', async () => {
    await open({ settings: { historyEnabled: false } });
    await flush();
    expect(picker()).not.toBeNull();
  });

  it('lists our own debug level once, as the default option', async () => {
    await open();
    await flush();
    expect([...picker().options].map((o) => o.textContent)).toEqual(['SFDT Finest (auto)', 'Team']);
  });

  it('runs and captures the log when the debug levels cannot be listed', async () => {
    const api = await open({
      tooling: (soql) => {
        if (soql.includes('FROM DebugLevel') && !soql.includes('WHERE')) throw new Error('no access');
        return undefined;
      },
    });
    await flush();
    await execute();
    expect(text()).toContain('log ready');
    expect(api.apiRequest).toHaveBeenCalled();
  });

  it('waits for the saved debug level before it reads the picker', async () => {
    await writeSelectedDebugLevelId('7dl000000000001');
    let release: (v: unknown) => void = () => {};
    const api = await open({
      tooling: (soql) =>
        soql.includes('FROM DebugLevel') && !soql.includes('WHERE') ? new Promise((r) => { release = r; }) : undefined,
    });
    await flush();
    btn('Execute').click();
    await flush();
    expect(api.apiGet).not.toHaveBeenCalled();
    release(LEVELS);
    await flush(16);
    expect(text()).toContain('log ready');
  });

  it('a successful run after a failed one is not announced as an error', async () => {
    let fail = true;
    await open({
      apiGet: (url) => {
        if (!url.includes('executeAnonymous') || !fail) return undefined;
        fail = false;
        throw new Error('session gone');
      },
    });
    await flush();
    await execute();
    expect(document.querySelector('.sfdt-view-overlay .sfdt-console[role="alert"]')).not.toBeNull();
    await execute();
    expect(text()).toContain('Compiled and executed successfully');
    expect(document.querySelector('.sfdt-view-overlay .sfdt-console[role="alert"]')).toBeNull();
  });

  it('runs the Apex when the trace flag cannot be set', async () => {
    await open({
      tooling: (soql) => {
        if (soql.includes('FROM TraceFlag')) throw new Error('no trace access');
        return undefined;
      },
    });
    await flush();
    await execute();
    expect(text()).toContain('Compiled and executed successfully');
    expect(text()).toContain('log capture unavailable: no trace access');
  });

  it('records a compile error as a failed action', async () => {
    await clearActivity();
    await open({
      settings: { captureLogs: false, historyEnabled: false },
      apiGet: () => ({ ...ok, compiled: false, success: false, compileProblem: 'Unexpected token' }),
    });
    await execute();
    const entries = await loadActivity();
    expect(entries[0]).toMatchObject({ featureId: 'apex-anonymous', status: 'failed' });
  });

  it('shows a failed log download as an error and clears it when the retry works', async () => {
    const apiGetText = vi
      .fn()
      .mockRejectedValueOnce(new Error('gone'))
      .mockRejectedValueOnce(new Error('still gone'))
      .mockResolvedValue('EXECUTION_STARTED');
    await open({ apiGetText });
    await flush();
    await execute();
    const alert = (): Element | null =>
      [...document.querySelectorAll('.sfdt-view-overlay [role="alert"]')].find((e) => e.textContent?.includes('still gone')) ?? null;
    btn('Open log').click();
    await flush();
    const pane = alert() as HTMLElement;
    expect(pane).not.toBeNull();
    btn('Open log').click();
    await flush();
    expect(pane.textContent).toContain('EXECUTION_STARTED');
    expect(pane.getAttribute('role')).not.toBe('alert');
  });
});
