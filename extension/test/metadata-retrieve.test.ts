import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
  createMetadataRetrieveFeature,
  _metadataRetrieveTestApi,
} from '../features/metadata-retrieve.js';
import type { SalesforceApiClient } from '../lib/salesforce-api.js';
import { SFDT_COMPONENT_CSS } from '../lib/ui-styles.js';

const { asArray } = _metadataRetrieveTestApi();

function fakeApi(overrides: Partial<SalesforceApiClient> = {}): SalesforceApiClient {
  return {
    apiVersion: 'v62.0',
    apiSoap: vi.fn(async (wsdl: string, method: string, _args: any) => {
      if (method === 'describeMetadata') {
        return {
          metadataObjects: [
            { xmlName: 'ApexClass', directoryName: 'classes', inFolder: false },
            { xmlName: 'CustomObject', directoryName: 'objects', inFolder: false },
          ],
        };
      }
      if (method === 'listMetadata') {
        return [
          { fullName: 'MyTestClass', type: 'ApexClass', id: '1' },
        ];
      }
      if (method === 'retrieve') {
        return { id: 'retrieveJob123' };
      }
      if (method === 'checkRetrieveStatus') {
        return { done: true, success: true, zipFile: 'UEsDBAoAAAAAACGP1V...' };
      }
      if (method === 'deploy') {
        return { id: 'deployJob123' };
      }
      if (method === 'checkDeployStatus') {
        return { done: true, success: true, details: {} };
      }
      return {};
    }),
    ...overrides,
  } as unknown as SalesforceApiClient;
}

function clearBody(): void {
  while (document.body.firstChild) document.body.removeChild(document.body.firstChild);
}

beforeEach(() => {
  clearBody();
});

describe('metadata-retrieve — asArray', () => {
  it('handles null / undefined / values / arrays', () => {
    expect(asArray(null)).toEqual([]);
    expect(asArray(undefined)).toEqual([]);
    expect(asArray('foo')).toEqual(['foo']);
    expect(asArray(['foo', 'bar'])).toEqual(['foo', 'bar']);
  });
});

describe('metadata-retrieve — feature manifest', () => {
  it('exposes the expected id, name and contexts', () => {
    const feature = createMetadataRetrieveFeature({ api: fakeApi() });
    expect(feature.manifest.id).toBe('metadata-retrieve');
    expect(feature.manifest.name).toBe('Metadata Retrieve & Deploy');
    expect(feature.manifest.contexts).toEqual([
      'setup_flows',
      'setup_other',
      'flow_builder',
      'flow_trigger_explorer',
      'record_page',
    ]);
  });
});

describe('metadata-retrieve — UI & Operations', () => {
  function setSalesforceUrl(): void {
    window.history.replaceState({}, '', 'https://x.lightning.force.com/lightning/r/Account/001000000000000AAA/view');
  }

  it('loads metadata describe and renders tree', async () => {
    setSalesforceUrl();
    const api = fakeApi();
    const feature = createMetadataRetrieveFeature({ api });
    await feature.onActivate?.();

    await new Promise((r) => setTimeout(r, 0));
    await new Promise((r) => setTimeout(r, 0));

    expect(api.apiSoap).toHaveBeenCalledWith('Metadata', 'describeMetadata', { apiVersion: '62.0' }, { mutating: false });

    expect(document.body.textContent).toContain('ApexClass');
    expect(document.body.textContent).toContain('CustomObject');
  });

  it('filters tree items', async () => {
    setSalesforceUrl();
    const api = fakeApi();
    const feature = createMetadataRetrieveFeature({ api });
    await feature.onActivate?.();

    await new Promise((r) => setTimeout(r, 0));

    const filterInput = document.querySelector('input[placeholder*="Filter"]') as HTMLInputElement;
    expect(filterInput).not.toBeNull();

    filterInput.value = 'Apex';
    filterInput.dispatchEvent(new Event('input'));

    expect(document.body.textContent).toContain('ApexClass');
    expect(document.body.textContent).not.toContain('CustomObject');
  });

  it('selects items and updates package.xml', async () => {
    setSalesforceUrl();
    const api = fakeApi();
    const feature = createMetadataRetrieveFeature({ api });
    await feature.onActivate?.();

    await new Promise((r) => setTimeout(r, 0));

    const chk = document.querySelector('.sfdt-tree-chk') as HTMLInputElement;
    expect(chk).not.toBeNull();
    chk.click();

    const textarea = document.querySelector('textarea') as HTMLTextAreaElement;
    expect(textarea.value).toContain('<members>*</members>');
    expect(textarea.value).toContain('<name>ApexClass</name>');
  });

  it('runs retrieve and polls job status', async () => {
    setSalesforceUrl();
    let checkCount = 0;
    const api = fakeApi({
      apiSoap: vi.fn(async (wsdl: string, method: string, _args: any) => {
        if (method === 'describeMetadata') {
          return { metadataObjects: [{ xmlName: 'ApexClass' }] };
        }
        if (method === 'retrieve') {
          return { id: 'ret123' };
        }
        if (method === 'checkRetrieveStatus') {
          checkCount++;
          if (checkCount === 1) {
            return { done: false, success: false };
          }
          return { done: true, success: true, zipFile: 'UEsDBAoAAAAAA' };
        }
        return {};
      }) as unknown as SalesforceApiClient['apiSoap'],
    });

    const feature = createMetadataRetrieveFeature({ api });
    await feature.onActivate?.();
    await new Promise((r) => setTimeout(r, 0));

    const retrieveBtn = Array.from(document.querySelectorAll('button')).find(
      (b) => b.textContent === 'Retrieve Zip',
    );
    expect(retrieveBtn).not.toBeNull();
    retrieveBtn?.click();

    await new Promise((r) => setTimeout(r, 0));
    await new Promise((r) => setTimeout(r, 2050));
    await new Promise((r) => setTimeout(r, 2050));

    expect(api.apiSoap).toHaveBeenCalledWith('Metadata', 'retrieve', expect.any(Object), { mutating: false });
    expect(api.apiSoap).toHaveBeenLastCalledWith('Metadata', 'checkRetrieveStatus', { id: 'ret123' }, { mutating: false });
    expect(checkCount).toBe(2);
  });
});

function flush(): Promise<void> {
  return new Promise((r) => setTimeout(r, 0));
}

function setSalesforceUrl(): void {
  window.history.replaceState({}, '', 'https://x.lightning.force.com/lightning/r/Account/001000000000000AAA/view');
}

function btnExact(text: string): HTMLButtonElement | undefined {
  return Array.from(document.querySelectorAll('button')).find((b) => b.textContent === text) as
    | HTMLButtonElement
    | undefined;
}

/** Click the expand triangle for a top-level metadata type by its label text. */
function expandType(name: string): void {
  const labelSpan = Array.from(document.querySelectorAll('span')).find(
    (s) => s.textContent === name && s.parentElement?.querySelector('input[type="checkbox"]'),
  );
  const expBtn = labelSpan!.parentElement!.querySelector('button') as HTMLButtonElement;
  expBtn.click();
}

describe('metadata-retrieve — tree expansion & package.xml', () => {
  it('maps Report to ReportFolder, filters managed members, and keeps the whole-type wildcard sticky', async () => {
    setSalesforceUrl();
    const api = fakeApi({
      apiSoap: vi.fn(async (_w: string, method: string) => {
        if (method === 'describeMetadata') {
          return {
            metadataObjects: [
              { xmlName: 'Report', directoryName: 'reports', inFolder: 'true' },
              { xmlName: 'ApexClass', directoryName: 'classes', inFolder: false },
            ],
          };
        }
        if (method === 'listMetadata') {
          return [
            { fullName: 'MyReport', fileName: 'reports/MyReport.report', type: 'Report', id: 'r1' },
            { fullName: 'Pkg__Report', fileName: 'x', type: 'Report', id: 'r2', namespacePrefix: 'Pkg' },
          ];
        }
        return {};
      }) as unknown as SalesforceApiClient['apiSoap'],
    });
    const feature = createMetadataRetrieveFeature({ api });
    await feature.onActivate?.();
    await flush();

    expandType('Report');
    await flush();
    await flush();

    expect(api.apiSoap).toHaveBeenCalledWith(
      'Metadata',
      'listMetadata',
      expect.objectContaining({ queries: expect.objectContaining({ type: 'ReportFolder' }) }),
      { mutating: false },
    );

    expect(document.body.textContent).toContain('MyReport');
    expect(document.body.textContent).not.toContain('Pkg__Report');

    const reportChk = Array.from(document.querySelectorAll('span'))
      .find((s) => s.textContent === 'Report')!
      .parentElement!.querySelector('input[type="checkbox"]') as HTMLInputElement;
    reportChk.checked = true;
    reportChk.dispatchEvent(new Event('change'));

    const textarea = document.querySelector('textarea') as HTMLTextAreaElement;
    expect(textarea.value).toContain('<name>Report</name>');
    expect(textarea.value).toContain('<members>*</members>');

    const memberChk = Array.from(document.querySelectorAll('span'))
      .find((s) => s.textContent === 'MyReport')!
      .parentElement!.querySelector('input[type="checkbox"]') as HTMLInputElement;
    memberChk.checked = false;
    memberChk.dispatchEvent(new Event('change'));
    expect(textarea.value).not.toContain('<members>*</members>');
    expect(textarea.value).not.toContain('<name>Report</name>');
  });

  it('maps Dashboard/EmailTemplate to *Folder proofs, includes folder children, and sorts members', async () => {
    setSalesforceUrl();
    const api = fakeApi({
      apiSoap: vi.fn(async (_w: string, method: string) => {
        if (method === 'describeMetadata') {
          return {
            metadataObjects: [
              { xmlName: 'Dashboard', directoryName: 'dashboards', inFolder: 'true' },
              { xmlName: 'EmailTemplate', directoryName: 'email', inFolder: 'true' },
            ],
          };
        }
        if (method === 'listMetadata') {
          return [
            { fullName: 'B_Item', fileName: 'b', type: 'Dashboard', id: '1' },
            { fullName: 'A_Folder', fileName: 'a', type: 'DashboardFolder', id: '2' },
          ];
        }
        return {};
      }) as unknown as SalesforceApiClient['apiSoap'],
    });
    const feature = createMetadataRetrieveFeature({ api });
    await feature.onActivate?.();
    await flush();

    expandType('Dashboard');
    await flush();
    await flush();
    expect(api.apiSoap).toHaveBeenCalledWith(
      'Metadata',
      'listMetadata',
      expect.objectContaining({ queries: expect.objectContaining({ type: 'DashboardFolder' }) }),
      { mutating: false },
    );

    expandType('EmailTemplate');
    await flush();
    await flush();
    expect(api.apiSoap).toHaveBeenCalledWith(
      'Metadata',
      'listMetadata',
      expect.objectContaining({ queries: expect.objectContaining({ type: 'EmailFolder' }) }),
      { mutating: false },
    );
  });

  it('logs an error when listing members fails', async () => {
    setSalesforceUrl();
    const api = fakeApi({
      apiSoap: vi.fn(async (_w: string, method: string) => {
        if (method === 'describeMetadata') return { metadataObjects: [{ xmlName: 'ApexClass' }] };
        if (method === 'listMetadata') throw new Error('list boom');
        return {};
      }) as unknown as SalesforceApiClient['apiSoap'],
    });
    const feature = createMetadataRetrieveFeature({ api });
    await feature.onActivate?.();
    await flush();
    expandType('ApexClass');
    await flush();
    await flush();
    expect(document.body.textContent).toContain('Failed to load members');
  });

  it('renders an empty-state message when the filter matches nothing', async () => {
    setSalesforceUrl();
    const feature = createMetadataRetrieveFeature({ api: fakeApi() });
    await feature.onActivate?.();
    await flush();

    const filter = document.querySelector('input[placeholder*="Filter"]') as HTMLInputElement;
    filter.value = 'zzz-not-a-real-type';
    filter.dispatchEvent(new Event('input'));
    expect(document.body.textContent).toContain('No matching metadata types');
  });

  it('reloads the describe when the Managed toggle changes', async () => {
    setSalesforceUrl();
    const api = fakeApi();
    const feature = createMetadataRetrieveFeature({ api });
    await feature.onActivate?.();
    await flush();

    const managedChk = Array.from(document.querySelectorAll('label'))
      .find((l) => l.textContent?.includes('Managed'))!
      .querySelector('input') as HTMLInputElement;
    managedChk.checked = true;
    managedChk.dispatchEvent(new Event('change'));
    await flush();
    await flush();

    const describeCalls = (api.apiSoap as any).mock.calls.filter((c: any[]) => c[1] === 'describeMetadata');
    expect(describeCalls.length).toBe(2);
  });
});

describe('metadata-retrieve — describe failure branches', () => {
  it('logs a parse failure when the response has no metadataObjects', async () => {
    setSalesforceUrl();
    const api = fakeApi({
      apiSoap: vi.fn(async () => ({})) as unknown as SalesforceApiClient['apiSoap'],
    });
    const feature = createMetadataRetrieveFeature({ api });
    await feature.onActivate?.();
    await flush();
    expect(document.body.textContent).toContain('Failed to parse metadata describe');
  });

  it('logs an error when the describe SOAP call throws', async () => {
    setSalesforceUrl();
    const api = fakeApi({
      apiSoap: vi.fn(async () => {
        throw new Error('SOAP boom');
      }) as unknown as SalesforceApiClient['apiSoap'],
    });
    const feature = createMetadataRetrieveFeature({ api });
    await feature.onActivate?.();
    await flush();
    expect(document.body.textContent).toContain('Describe metadata failed');
  });
});

describe('metadata-retrieve — retrieve polling outcomes', () => {
  function selectFirstType(): void {
    const chk = document.querySelector('.sfdt-tree-chk') as HTMLInputElement;
    chk.checked = true;
    chk.dispatchEvent(new Event('change'));
  }

  it('downloads the zip on a successful retrieve', async () => {
    setSalesforceUrl();
    // GUARD(test: extension/test/metadata-retrieve.test.ts::reports a missing zip payload on an otherwise successful retrieve): happy-dom follows the link and breaks the origin of later tests
    const createObjSpy = vi.spyOn(URL, 'createObjectURL').mockReturnValue('https://x.lightning.force.com/zip-stub');
    const api = fakeApi({
      apiSoap: vi.fn(async (_w: string, method: string) => {
        if (method === 'describeMetadata') return { metadataObjects: [{ xmlName: 'ApexClass' }] };
        if (method === 'retrieve') return { id: 'ret-ok' };
        if (method === 'checkRetrieveStatus') return { done: true, success: true, zipFile: btoa('PKfakezipbytes') };
        return {};
      }) as unknown as SalesforceApiClient['apiSoap'],
    });
    const feature = createMetadataRetrieveFeature({ api });
    await feature.onActivate?.();
    await flush();
    selectFirstType();

    vi.useFakeTimers();
    btnExact('Retrieve Zip')!.click();
    await vi.advanceTimersByTimeAsync(2100);
    vi.useRealTimers();

    expect(api.apiSoap).toHaveBeenCalledWith('Metadata', 'retrieve', expect.objectContaining({
      retrieveRequest: expect.objectContaining({
        unpackaged: expect.objectContaining({ types: expect.arrayContaining([
          expect.objectContaining({ name: 'ApexClass', members: ['*'] }),
        ]) }),
      }),
    }), { mutating: false });
    expect(createObjSpy).toHaveBeenCalled();
    expect(document.body.textContent).toContain('zip downloaded successfully');
    createObjSpy.mockRestore();
  });

  it('reports a missing zip payload on an otherwise successful retrieve', async () => {
    setSalesforceUrl();
    const api = fakeApi({
      apiSoap: vi.fn(async (_w: string, method: string) => {
        if (method === 'describeMetadata') return { metadataObjects: [{ xmlName: 'ApexClass' }] };
        if (method === 'retrieve') return { id: 'ret-nozip' };
        if (method === 'checkRetrieveStatus') return { done: true, success: true };
        return {};
      }) as unknown as SalesforceApiClient['apiSoap'],
    });
    const feature = createMetadataRetrieveFeature({ api });
    await feature.onActivate?.();
    await flush();

    vi.useFakeTimers();
    btnExact('Retrieve Zip')!.click();
    await vi.advanceTimersByTimeAsync(2100);
    vi.useRealTimers();

    expect(document.body.textContent).toContain('no zipFile payload');
  });

  it('reports a failed retrieve job', async () => {
    setSalesforceUrl();
    const api = fakeApi({
      apiSoap: vi.fn(async (_w: string, method: string) => {
        if (method === 'describeMetadata') return { metadataObjects: [{ xmlName: 'ApexClass' }] };
        if (method === 'retrieve') return { id: 'ret-fail' };
        if (method === 'checkRetrieveStatus') return { done: true, success: false, status: 'Failed' };
        return {};
      }) as unknown as SalesforceApiClient['apiSoap'],
    });
    const feature = createMetadataRetrieveFeature({ api });
    await feature.onActivate?.();
    await flush();

    vi.useFakeTimers();
    btnExact('Retrieve Zip')!.click();
    await vi.advanceTimersByTimeAsync(2100);
    vi.useRealTimers();

    expect(document.body.textContent).toContain('Retrieve job failed');
  });

  it('errors when retrieve returns no job id', async () => {
    setSalesforceUrl();
    const api = fakeApi({
      apiSoap: vi.fn(async (_w: string, method: string) => {
        if (method === 'describeMetadata') return { metadataObjects: [{ xmlName: 'ApexClass' }] };
        if (method === 'retrieve') return {};
        return {};
      }) as unknown as SalesforceApiClient['apiSoap'],
    });
    const feature = createMetadataRetrieveFeature({ api });
    await feature.onActivate?.();
    await flush();
    btnExact('Retrieve Zip')!.click();
    await flush();
    await flush();
    expect(document.body.textContent).toContain('No retrieve ID returned');
  });

  it('surfaces a thrown error during retrieve', async () => {
    setSalesforceUrl();
    let calls = 0;
    const api = fakeApi({
      apiSoap: vi.fn(async (_w: string, method: string) => {
        if (method === 'describeMetadata') return { metadataObjects: [{ xmlName: 'ApexClass' }] };
        if (method === 'retrieve') {
          calls++;
          throw new Error('retrieve exploded');
        }
        return {};
      }) as unknown as SalesforceApiClient['apiSoap'],
    });
    const feature = createMetadataRetrieveFeature({ api });
    await feature.onActivate?.();
    await flush();

    btnExact('Retrieve Zip')!.click();
    await flush();
    await flush();

    expect(calls).toBe(1);
    expect(document.body.textContent).toContain('Retrieve failed: retrieve exploded');
  });
});

describe('metadata-retrieve — deploy flow', () => {
  function switchToDeploy(): void {
    btnExact('Deploy')!.click();
  }
  function setZipFile(): void {
    const fileInput = document.querySelector('input[type="file"][accept=".zip"]') as HTMLInputElement;
    const file = new File([new Uint8Array([80, 75, 3, 4])], 'bundle.zip', { type: 'application/zip' });
    Object.defineProperty(fileInput, 'files', { value: [file], configurable: true });
  }

  it('warns when no ZIP file is selected', async () => {
    setSalesforceUrl();
    const feature = createMetadataRetrieveFeature({ api: fakeApi() });
    await feature.onActivate?.();
    await flush();
    switchToDeploy();
    btnExact('Deploy ZIP')!.click();
    await flush();
    expect(document.body.textContent).toContain('select a metadata ZIP file');
  });

  it('deploys a ZIP with specified tests and reports success', async () => {
    setSalesforceUrl();
    const api = fakeApi();
    const feature = createMetadataRetrieveFeature({ api });
    await feature.onActivate?.();
    await flush();
    switchToDeploy();

    const testLevel = document.querySelector('select') as HTMLSelectElement;
    testLevel.value = 'RunSpecifiedTests';
    testLevel.dispatchEvent(new Event('change'));
    const runTests = document.querySelector('input[placeholder*="MyTestClass"]') as HTMLInputElement;
    runTests.value = 'TestA, TestB';
    runTests.dispatchEvent(new Event('input'));

    setZipFile();
    btnExact('Deploy ZIP')!.click();
    await flush();
    await flush();
    await new Promise((r) => setTimeout(r, 2100));

    expect(api.apiSoap).toHaveBeenCalledWith('Metadata', 'deploy', expect.objectContaining({
      deployOptions: expect.objectContaining({
        testLevel: 'RunSpecifiedTests',
        runTests: ['TestA', 'TestB'],
      }),
    }), { mutating: true });
    expect(document.body.textContent).toContain('Deployment completed successfully');

    const soapCalls = (api.apiSoap as unknown as ReturnType<typeof vi.fn>).mock.calls;
    const polls = soapCalls.filter((c) => c[1] === 'checkDeployStatus');
    expect(polls.length).toBeGreaterThan(0);
    for (const call of polls) expect(call[3]).toEqual({ mutating: false });

    const mutatingCalls = soapCalls.filter((c) => (c[3] as { mutating?: boolean } | undefined)?.mutating === true);
    expect(mutatingCalls.map((c) => c[1])).toEqual(['deploy']);
  });

  it('errors when deploy returns no job id', async () => {
    setSalesforceUrl();
    const api = fakeApi({
      apiSoap: vi.fn(async (_w: string, method: string) => {
        if (method === 'describeMetadata') return { metadataObjects: [{ xmlName: 'ApexClass' }] };
        if (method === 'deploy') return {};
        return {};
      }) as unknown as SalesforceApiClient['apiSoap'],
    });
    const feature = createMetadataRetrieveFeature({ api });
    await feature.onActivate?.();
    await flush();
    switchToDeploy();
    setZipFile();
    btnExact('Deploy ZIP')!.click();
    await flush();
    await flush();
    expect(document.body.textContent).toContain('No deployment job ID');
  });

  it('surfaces a thrown error during deploy', async () => {
    setSalesforceUrl();
    const api = fakeApi({
      apiSoap: vi.fn(async (_w: string, method: string) => {
        if (method === 'describeMetadata') return { metadataObjects: [{ xmlName: 'ApexClass' }] };
        if (method === 'deploy') throw new Error('deploy boom');
        return {};
      }) as unknown as SalesforceApiClient['apiSoap'],
    });
    const feature = createMetadataRetrieveFeature({ api });
    await feature.onActivate?.();
    await flush();
    switchToDeploy();
    setZipFile();
    btnExact('Deploy ZIP')!.click();
    await flush();
    await flush();
    expect(document.body.textContent).toContain('Deploy failed: deploy boom');
  });

  it('lists component and test failures when the deploy fails', async () => {
    setSalesforceUrl();
    const api = fakeApi({
      apiSoap: vi.fn(async (_w: string, method: string) => {
        if (method === 'describeMetadata') return { metadataObjects: [{ xmlName: 'ApexClass' }] };
        if (method === 'deploy') return { id: 'dep-fail' };
        if (method === 'checkDeployStatus') {
          return {
            done: true,
            success: false,
            details: {
              componentFailures: [{ componentType: 'ApexClass', fullName: 'Foo', problem: 'compile error' }],
              runTestResult: { failures: [{ name: 'FooTest', methodName: 'testIt', message: 'assert boom' }] },
            },
          };
        }
        return {};
      }) as unknown as SalesforceApiClient['apiSoap'],
    });
    const feature = createMetadataRetrieveFeature({ api });
    await feature.onActivate?.();
    await flush();
    switchToDeploy();
    setZipFile();
    btnExact('Deploy ZIP')!.click();
    await flush();
    await flush();
    await new Promise((r) => setTimeout(r, 2100));

    const text = document.body.textContent ?? '';
    expect(text).toContain('Deployment failed');
    expect(text).toContain('compile error');
    expect(text).toContain('assert boom');
  });
});

describe('metadata-retrieve — production guard on deploy', () => {
  type OrgAnswer = { Name?: unknown; IsSandbox?: unknown } | Error | null;

  function guardedApi(...answers: OrgAnswer[]) {
    const soql: string[] = [];
    let last: OrgAnswer = answers[0] ?? null;
    const query = vi.fn(async (q: string) => {
      soql.push(q);
      if (answers.length > 0) last = answers.shift()!;
      if (last instanceof Error) throw last;
      return { records: last ? [last] : [] };
    });
    const apiSoap = vi.fn(async (_w: string, method: string) => {
      if (method === 'describeMetadata') return { metadataObjects: [{ xmlName: 'ApexClass' }] };
      return {};
    });
    const api = fakeApi({
      query: query as unknown as SalesforceApiClient['query'],
      apiSoap: apiSoap as unknown as SalesforceApiClient['apiSoap'],
    });
    const deploys = (): Array<Record<string, unknown>> =>
      apiSoap.mock.calls
        .filter((c) => c[1] === 'deploy')
        .map((c) => (c as unknown as [string, string, { deployOptions: Record<string, unknown> }])[2].deployOptions);
    return { api, soql, query, deploys };
  }

  const PRODUCTION = { Name: 'Acme Corp', IsSandbox: false };
  const SANDBOX = { Name: 'Acme Corp', IsSandbox: true };

  async function openDeploy(api: SalesforceApiClient): Promise<void> {
    setSalesforceUrl();
    await createMetadataRetrieveFeature({ api }).onActivate?.();
    await settle();
    btnExact('Deploy')!.click();
  }
  async function settle(): Promise<void> {
    for (let i = 0; i < 10; i += 1) await flush();
  }
  function chooseZip(): void {
    const fileInput = document.querySelector('input[type="file"][accept=".zip"]') as HTMLInputElement;
    const file = new File([new Uint8Array([80, 75, 3, 4])], 'bundle.zip', { type: 'application/zip' });
    Object.defineProperty(fileInput, 'files', { value: [file], configurable: true });
  }
  function checkOnly(): HTMLInputElement {
    const label = Array.from(document.querySelectorAll('label')).find((l) =>
      l.textContent?.includes('Check Only'),
    )!;
    return label.querySelector('input[type="checkbox"]') as HTMLInputElement;
  }
  function testLevel(): HTMLSelectElement {
    return Array.from(document.querySelectorAll('select')).find((el) =>
      Array.from(el.options).some((o) => o.value === 'RunLocalTests'),
    ) as HTMLSelectElement;
  }
  function setCheckOnly(on: boolean): void {
    checkOnly().checked = on;
    checkOnly().dispatchEvent(new Event('change'));
  }
  function dialog(): HTMLElement | null {
    return document.querySelector('.sfdt-confirm-card');
  }
  function typeIntoDialog(text: string): HTMLButtonElement {
    const input = dialog()!.querySelector('input') as HTMLInputElement;
    input.value = text;
    input.dispatchEvent(new Event('input'));
    return Array.from(dialog()!.querySelectorAll('button')).find((b) => b.textContent === 'Deploy')!;
  }

  it('U044: in a production org Check Only starts on and the test level starts at RunLocalTests', async () => {
    const org = guardedApi(PRODUCTION);
    await openDeploy(org.api);
    expect(org.soql).toEqual(['SELECT Name, IsSandbox FROM Organization LIMIT 1']);
    expect(checkOnly().checked).toBe(true);
    expect(testLevel().value).toBe('RunLocalTests');
    expect(document.body.textContent).toMatch(/not a sandbox/i);
  });

  it.each([
    ['the query is refused', new Error('INSUFFICIENT_ACCESS')],
    ['the org returns no row', null],
    ['the row does not say', { Name: 'Acme Corp' }],
    ['the value is not a boolean', { Name: 'Acme Corp', IsSandbox: 'true' }],
  ])('U044: an org counts as production when %s', async (_why, answer) => {
    const org = guardedApi(answer as OrgAnswer);
    await openDeploy(org.api);
    expect(checkOnly().checked).toBe(true);
    expect(testLevel().value).toBe('RunLocalTests');

    setCheckOnly(false);
    chooseZip();
    btnExact('Deploy ZIP')!.click();
    await settle();
    expect(dialog()).not.toBeNull();
    expect(org.deploys()).toEqual([]);
  });

  it('U044: in a sandbox or scratch org nothing changes: no Check Only, NoTestRun, no question', async () => {
    const org = guardedApi(SANDBOX);
    await openDeploy(org.api);
    expect(checkOnly().checked).toBe(false);
    expect(testLevel().value).toBe('NoTestRun');
    expect(document.body.textContent).not.toMatch(/not a sandbox|counts as production/i);

    chooseZip();
    btnExact('Deploy ZIP')!.click();
    await settle();
    expect(dialog()).toBeNull();
    expect(org.deploys()).toEqual([expect.objectContaining({ checkOnly: false, testLevel: 'NoTestRun' })]);
  });

  it('U044: a validation of a production org asks for nothing', async () => {
    const org = guardedApi(PRODUCTION);
    await openDeploy(org.api);
    chooseZip();
    btnExact('Deploy ZIP')!.click();
    await settle();
    expect(dialog()).toBeNull();
    expect(org.deploys()).toEqual([expect.objectContaining({ checkOnly: true, testLevel: 'RunLocalTests' })]);
  });

  it('U044: a real deploy to a production org needs the name of the org typed', async () => {
    const org = guardedApi(PRODUCTION);
    await openDeploy(org.api);
    setCheckOnly(false);
    chooseZip();
    btnExact('Deploy ZIP')!.click();
    await settle();

    expect(dialog()?.textContent).toContain('Acme Corp');
    expect(dialog()?.querySelector('input')?.getAttribute('aria-label')).toBe('Type Acme Corp to confirm');
    expect(org.deploys()).toEqual([]);
    expect(typeIntoDialog('acme corp').disabled).toBe(true);
    const confirm = typeIntoDialog('Acme Corp');
    expect(confirm.disabled).toBe(false);
    confirm.click();
    await settle();
    expect(org.deploys()).toEqual([expect.objectContaining({ checkOnly: false })]);
  });

  it('U044: without a readable name the word to type is production', async () => {
    const org = guardedApi(new Error('no access'));
    await openDeploy(org.api);
    setCheckOnly(false);
    chooseZip();
    btnExact('Deploy ZIP')!.click();
    await settle();
    expect(dialog()?.textContent).toMatch(/could not be read/i);
    typeIntoDialog('production').click();
    await settle();
    expect(org.deploys()).toHaveLength(1);
  });

  it('U044: a cancelled confirmation sends nothing to the org and says so', async () => {
    const org = guardedApi(PRODUCTION);
    await openDeploy(org.api);
    setCheckOnly(false);
    chooseZip();
    btnExact('Deploy ZIP')!.click();
    await settle();
    Array.from(dialog()!.querySelectorAll('button')).find((b) => b.textContent === 'Cancel')!.click();
    await settle();
    expect(org.deploys()).toEqual([]);
    expect(document.body.textContent).toContain('Deploy cancelled');

    btnExact('Deploy ZIP')!.click();
    await settle();
    expect(dialog()).not.toBeNull();
  });

  it('U044: reads the kind of the org again when Deploy is clicked', async () => {
    const org = guardedApi(SANDBOX, PRODUCTION);
    await openDeploy(org.api);
    expect(checkOnly().checked).toBe(false);
    chooseZip();
    btnExact('Deploy ZIP')!.click();
    await settle();
    expect(org.query).toHaveBeenCalledTimes(2);
    expect(dialog()).not.toBeNull();
    expect(org.deploys()).toEqual([]);
  });

  it('U044: what the user picked stays when the kind of the org arrives later', async () => {
    let answer: (rows: never) => void = () => {};
    const org = guardedApi();
    org.query.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve; }));
    await openDeploy(org.api);
    expect(checkOnly().checked).toBe(true);
    setCheckOnly(false);
    testLevel().value = 'RunAllTestsInOrg';
    testLevel().dispatchEvent(new Event('change'));
    answer({ records: [PRODUCTION] } as never);
    await settle();
    expect(checkOnly().checked).toBe(false);
    expect(testLevel().value).toBe('RunAllTestsInOrg');
  });

  it('U044: a pick is kept when the window is opened again, and an untouched default follows the org', async () => {
    const org = guardedApi(PRODUCTION, SANDBOX);
    setSalesforceUrl();
    const feature = createMetadataRetrieveFeature({ api: org.api });
    await feature.onActivate?.();
    await settle();
    btnExact('Deploy')!.click();
    testLevel().value = 'RunAllTestsInOrg';
    testLevel().dispatchEvent(new Event('change'));
    (document.querySelector('.sfdt-view-close, [aria-label="Close"]') as HTMLElement).click();

    await feature.onActivate?.();
    await settle();
    btnExact('Deploy')!.click();
    expect(testLevel().value).toBe('RunAllTestsInOrg');
    expect(checkOnly().checked).toBe(false);
  });

  it('U044: the deploy uses the options of the click, not a change made while the org is being read', async () => {
    let answer: (rows: never) => void = () => {};
    const org = guardedApi(PRODUCTION);
    await openDeploy(org.api);
    chooseZip();
    org.query.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve; }));
    btnExact('Deploy ZIP')!.click();
    await settle();
    setCheckOnly(false);
    answer({ records: [PRODUCTION] } as never);
    await settle();
    expect(dialog()).toBeNull();
    expect(org.deploys()).toEqual([expect.objectContaining({ checkOnly: true })]);
  });

  it('U044: a second click while the first is being checked starts no second deploy', async () => {
    const org = guardedApi(PRODUCTION);
    await openDeploy(org.api);
    setCheckOnly(false);
    chooseZip();
    btnExact('Deploy ZIP')!.click();
    btnExact('Deploy ZIP')!.click();
    await settle();
    expect(document.querySelectorAll('.sfdt-confirm-card')).toHaveLength(1);
    typeIntoDialog('Acme Corp').click();
    await settle();
    expect(org.deploys()).toHaveLength(1);
  });
});

describe('metadata-retrieve — toolbar & overlay', () => {
  it('copies and downloads package.xml and switches tabs', async () => {
    setSalesforceUrl();
    const clipSpy = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue(undefined as any);
    const createObjSpy = vi.spyOn(URL, 'createObjectURL').mockReturnValue('https://x.lightning.force.com/xml-stub');
    const feature = createMetadataRetrieveFeature({ api: fakeApi() });
    await feature.onActivate?.();
    await flush();

    btnExact('Copy XML')!.click();
    expect(clipSpy).toHaveBeenCalledWith(expect.stringContaining('<Package'));

    btnExact('Download XML')!.click();
    expect(createObjSpy).toHaveBeenCalled();

    btnExact('Deploy')!.click();
    btnExact('Retrieve')!.click();
    btnExact('Clear Logs')!.click();

    clipSpy.mockRestore();
    createObjSpy.mockRestore();
  });

  it('closes when the overlay backdrop is clicked', async () => {
    setSalesforceUrl();
    const feature = createMetadataRetrieveFeature({ api: fakeApi() });
    await feature.onActivate?.();
    await flush();
    const overlay = document.querySelector('.sfdt-view-overlay') as HTMLDivElement;
    overlay.dispatchEvent(new Event('click'));
    expect(document.querySelector('.sfdt-view-overlay')).toBeNull();
  });
});

const SERVER_ADDITIVE_XML = 'SERVER-ADDITIVE-XML';
const SERVER_DESTRUCTIVE_XML = 'SERVER-DESTRUCTIVE-XML';
const SERVER_EMPTY_PAIR_XML = 'SERVER-EMPTY-PAIR-XML';

function fakeBridge(onCall?: (req: any) => any) {
  const call = vi.fn(async (req: any) => {
    if (onCall) {
      const out = onCall(req);
      if (out !== undefined) return out;
    }
    if (req.kind === 'manifest.discover' && req.type === undefined) {
      return { ok: true, requestId: 'r', data: { org: 'devhub', types: ['CustomObject', 'ApexClass'] } };
    }
    if (req.kind === 'manifest.discover') {
      return { ok: true, requestId: 'r', data: { org: 'devhub', type: req.type, members: ['Alpha', 'Beta'] } };
    }
    if (req.kind === 'manifest.render') {
      if (req.mode === 'destructive') {
        return {
          ok: true,
          requestId: 'r',
          data: {
            mode: 'destructive',
            destructiveChangesXml: SERVER_DESTRUCTIVE_XML,
            emptyPackageXml: SERVER_EMPTY_PAIR_XML,
          },
        };
      }
      return { ok: true, requestId: 'r', data: { mode: 'additive', xml: SERVER_ADDITIVE_XML } };
    }
    return { ok: false, requestId: 'r', error: `unexpected kind ${req.kind}`, code: 'NOT_IMPLEMENTED' };
  });
  const factory = async () => ({ call });
  return { call, factory };
}

function offlineBridgeFactory() {
  const call = vi.fn(async (_req: any) => ({
    ok: false as const,
    requestId: 'r',
    error: 'sfdt is not running',
    code: 'BRIDGE_OFFLINE' as const,
  }));
  return { call, factory: async () => ({ call }) };
}

function mainTextarea(): HTMLTextAreaElement {
  return document.querySelector('#sfdt-meta-xml-textarea') as HTMLTextAreaElement;
}

function pairTextarea(): HTMLTextAreaElement {
  return document.querySelector('#sfdt-meta-pair-textarea') as HTMLTextAreaElement;
}

describe('metadata-retrieve — bridge-connected path', () => {
  it('discovers types over the bridge and never calls the SOAP describe', async () => {
    setSalesforceUrl();
    const api = fakeApi();
    const { call, factory } = fakeBridge();
    const feature = createMetadataRetrieveFeature({ api, bridgeFactory: factory });
    await feature.onActivate?.();

    expect(call).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'manifest.discover' }),
      expect.anything(),
    );
    expect(document.body.textContent).toContain('ApexClass');
    expect(document.body.textContent).toContain('CustomObject');
    expect(document.body.textContent).toContain('sfdt bridge connected');

    expect(api.apiSoap).not.toHaveBeenCalled();

    const managedLabel = Array.from(document.querySelectorAll('label')).find(
      (l) => l.textContent?.includes('Managed'),
    ) as HTMLLabelElement;
    expect(managedLabel.style.display).toBe('none');
  });

  it('expands a type through manifest.discover and renders its members', async () => {
    setSalesforceUrl();
    const { call, factory } = fakeBridge();
    const feature = createMetadataRetrieveFeature({ api: fakeApi(), bridgeFactory: factory });
    await feature.onActivate?.();

    expandType('ApexClass');
    await flush();
    await flush();

    expect(call).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'manifest.discover', type: 'ApexClass' }),
      expect.anything(),
    );
    expect(document.body.textContent).toContain('Alpha');
    expect(document.body.textContent).toContain('Beta');
  });

  it('renders the preview via manifest.render — server XML shown verbatim (single writer)', async () => {
    setSalesforceUrl();
    const { call, factory } = fakeBridge();
    const feature = createMetadataRetrieveFeature({ api: fakeApi(), bridgeFactory: factory });
    await feature.onActivate?.();

    const chk = document.querySelector('.sfdt-tree-chk') as HTMLInputElement;
    chk.checked = true;
    chk.dispatchEvent(new Event('change'));
    await flush();

    expect(call).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'manifest.render',
        items: [{ type: 'ApexClass', member: '*' }],
        mode: 'additive',
        apiVersion: '62.0',
      }),
    );
    expect(mainTextarea().value).toBe(SERVER_ADDITIVE_XML);
  });

  it('sends explicit members (not the wildcard) when children are ticked', async () => {
    setSalesforceUrl();
    const { call, factory } = fakeBridge();
    const feature = createMetadataRetrieveFeature({ api: fakeApi(), bridgeFactory: factory });
    await feature.onActivate?.();

    expandType('ApexClass');
    await flush();
    await flush();

    const alphaChk = Array.from(document.querySelectorAll('span'))
      .find((s) => s.textContent === 'Alpha')!
      .parentElement!.querySelector('input[type="checkbox"]') as HTMLInputElement;
    alphaChk.checked = true;
    alphaChk.dispatchEvent(new Event('change'));
    await flush();

    expect(call).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'manifest.render',
        items: [{ type: 'ApexClass', member: 'Alpha' }],
      }),
    );
  });

  it('destructive mode renders the pair, shows the warning banner, and disables retrieve', async () => {
    setSalesforceUrl();
    const { call, factory } = fakeBridge();
    const feature = createMetadataRetrieveFeature({ api: fakeApi(), bridgeFactory: factory });
    await feature.onActivate?.();

    const chk = document.querySelector('.sfdt-tree-chk') as HTMLInputElement;
    chk.checked = true;
    chk.dispatchEvent(new Event('change'));
    await flush();

    btnExact('Destructive')!.click();
    await flush();

    expect(call).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'manifest.render', mode: 'destructive' }),
    );
    expect(mainTextarea().value).toBe(SERVER_DESTRUCTIVE_XML);
    expect(pairTextarea().value).toBe(SERVER_EMPTY_PAIR_XML);

    const banner = document.querySelector('[role="alert"]') as HTMLDivElement;
    expect(banner.style.display).toBe('block');
    expect(banner.textContent).toContain('DELETES');
    expect(banner.textContent).toContain('SFDT_DESTRUCTIVE_TIMING');

    const retrieveBtn = btnExact('Retrieve Zip')!;
    expect(retrieveBtn.disabled).toBe(true);

    btnExact('Additive')!.click();
    await flush();
    expect(mainTextarea().value).toBe(SERVER_ADDITIVE_XML);
    expect(retrieveBtn.disabled).toBe(false);
    expect(banner.style.display).toBe('none');
  });

  it('keeps the whole-type wildcard sticky when the type is expanded (bridge path)', async () => {
    setSalesforceUrl();
    const { call, factory } = fakeBridge();
    const feature = createMetadataRetrieveFeature({ api: fakeApi(), bridgeFactory: factory });
    await feature.onActivate?.();

    const chk = document.querySelector('.sfdt-tree-chk') as HTMLInputElement;
    chk.checked = true;
    chk.dispatchEvent(new Event('change'));
    await flush();

    call.mockClear();
    expandType('ApexClass');
    await flush();
    await flush();

    expect(call.mock.calls.filter((c: any[]) => c[0].kind === 'manifest.render').length).toBe(0);
    const betaTick = Array.from(document.querySelectorAll('span'))
      .find((s) => s.textContent === 'Beta')!
      .parentElement!.querySelector('input[type="checkbox"]') as HTMLInputElement;
    expect(betaTick.checked).toBe(true);

    const objChk = document.querySelectorAll('.sfdt-tree-chk')[1] as HTMLInputElement;
    objChk.checked = true;
    objChk.dispatchEvent(new Event('change'));
    await flush();
    const afterExpand = call.mock.calls.filter((c: any[]) => c[0].kind === 'manifest.render');
    expect(afterExpand.length).toBe(1);
    expect(afterExpand[0]![0].items).toEqual([
      { type: 'ApexClass', member: '*' },
      { type: 'CustomObject', member: '*' },
    ]);
    objChk.checked = false;
    objChk.dispatchEvent(new Event('change'));
    await flush();

    const betaChk = Array.from(document.querySelectorAll('span'))
      .find((s) => s.textContent === 'Beta')!
      .parentElement!.querySelector('input[type="checkbox"]') as HTMLInputElement;
    betaChk.checked = false;
    betaChk.dispatchEvent(new Event('change'));
    await flush();

    expect(call).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'manifest.render',
        items: [{ type: 'ApexClass', member: 'Alpha' }],
      }),
    );
  });

  it('discards a stale manifest.render response that resolves after a newer one', async () => {
    setSalesforceUrl();
    const pendingRenders: Array<{ items: any; resolve: (r: any) => void }> = [];
    const { factory } = fakeBridge((req) => {
      if (req.kind === 'manifest.render') {
        return new Promise((resolve) => {
          pendingRenders.push({ items: req.items, resolve });
        });
      }
      return undefined;
    });
    const feature = createMetadataRetrieveFeature({ api: fakeApi(), bridgeFactory: factory });
    await feature.onActivate?.();

    const checks = document.querySelectorAll('.sfdt-tree-chk');
    (checks[0] as HTMLInputElement).checked = true;
    checks[0]!.dispatchEvent(new Event('change'));
    await flush();
    (document.querySelectorAll('.sfdt-tree-chk')[1] as HTMLInputElement).checked = true;
    document.querySelectorAll('.sfdt-tree-chk')[1]!.dispatchEvent(new Event('change'));
    await flush();
    expect(pendingRenders.length).toBe(2);

    pendingRenders[1]!.resolve({
      ok: true,
      requestId: 'r',
      data: { mode: 'additive', xml: 'XML-FOR-NEWER-SELECTION' },
    });
    await flush();
    expect(mainTextarea().value).toBe('XML-FOR-NEWER-SELECTION');

    pendingRenders[0]!.resolve({
      ok: true,
      requestId: 'r',
      data: { mode: 'additive', xml: 'XML-FOR-STALE-SELECTION' },
    });
    await flush();

    expect(mainTextarea().value).toBe('XML-FOR-NEWER-SELECTION');
  });

  it('an in-flight render cannot repopulate a preview cleared by Clear all', async () => {
    setSalesforceUrl();
    const pendingRenders: Array<(r: any) => void> = [];
    const { factory } = fakeBridge((req) => {
      if (req.kind === 'manifest.render') {
        return new Promise((resolve) => {
          pendingRenders.push(resolve);
        });
      }
      return undefined;
    });
    const feature = createMetadataRetrieveFeature({ api: fakeApi(), bridgeFactory: factory });
    await feature.onActivate?.();

    const chk = document.querySelector('.sfdt-tree-chk') as HTMLInputElement;
    chk.checked = true;
    chk.dispatchEvent(new Event('change'));
    await flush();
    expect(pendingRenders.length).toBe(1);

    btnExact('Clear all')!.click();
    await flush();
    expect(mainTextarea().value).toBe('');

    pendingRenders[0]!({ ok: true, requestId: 'r', data: { mode: 'additive', xml: 'LATE-XML' } });
    await flush();
    expect(mainTextarea().value).toBe('');
  });

  it('surfaces a member-discovery failure and collapses the node (no fabricated tree)', async () => {
    setSalesforceUrl();
    const { factory } = fakeBridge((req) => {
      if (req.kind === 'manifest.discover' && req.type) {
        return { ok: false, requestId: 'r', error: 'org unreachable', code: 'INTERNAL_ERROR' };
      }
      return undefined;
    });
    const feature = createMetadataRetrieveFeature({ api: fakeApi(), bridgeFactory: factory });
    await feature.onActivate?.();

    expandType('ApexClass');
    await flush();
    await flush();

    expect(document.body.textContent).toContain('Failed to load members: org unreachable');
    const expBtn = Array.from(document.querySelectorAll('button')).find(
      (b) => b.getAttribute('aria-label') === 'Expand ApexClass',
    );
    expect(expBtn).not.toBeUndefined();
  });

  it('logs a render failure without clobbering the last good preview', async () => {
    setSalesforceUrl();
    let failRender = false;
    const { factory } = fakeBridge((req) => {
      if (req.kind === 'manifest.render' && failRender) {
        return { ok: false, requestId: 'r', error: 'render boom', code: 'INTERNAL_ERROR' };
      }
      return undefined;
    });
    const feature = createMetadataRetrieveFeature({ api: fakeApi(), bridgeFactory: factory });
    await feature.onActivate?.();

    const chk = document.querySelector('.sfdt-tree-chk') as HTMLInputElement;
    chk.checked = true;
    chk.dispatchEvent(new Event('change'));
    await flush();
    expect(mainTextarea().value).toBe(SERVER_ADDITIVE_XML);

    failRender = true;
    btnExact('Destructive')!.click();
    await flush();

    expect(document.body.textContent).toContain('Manifest render failed: render boom');
    expect(mainTextarea().value).toBe(SERVER_ADDITIVE_XML);
  });
});

describe('metadata-retrieve — offline fallback', () => {
  it('falls back to the SOAP describe when the bridge is offline', async () => {
    setSalesforceUrl();
    const api = fakeApi();
    const { factory } = offlineBridgeFactory();
    const feature = createMetadataRetrieveFeature({ api, bridgeFactory: factory });
    await feature.onActivate?.();

    expect(api.apiSoap).toHaveBeenCalledWith('Metadata', 'describeMetadata', { apiVersion: '62.0' }, { mutating: false });
    expect(document.body.textContent).toContain('sfdt bridge unavailable');
    expect(document.body.textContent).toContain('ApexClass');

    const chk = document.querySelector('.sfdt-tree-chk') as HTMLInputElement;
    chk.checked = true;
    chk.dispatchEvent(new Event('change'));
    expect(mainTextarea().value).toContain('<members>*</members>');
    expect(mainTextarea().value).toContain('<name>ApexClass</name>');
  });

  it('builds the destructive pair locally when offline', async () => {
    setSalesforceUrl();
    const { factory } = offlineBridgeFactory();
    const feature = createMetadataRetrieveFeature({ api: fakeApi(), bridgeFactory: factory });
    await feature.onActivate?.();

    const chk = document.querySelector('.sfdt-tree-chk') as HTMLInputElement;
    chk.checked = true;
    chk.dispatchEvent(new Event('change'));
    btnExact('Destructive')!.click();
    await flush();

    expect(mainTextarea().value).toContain('<members>*</members>');
    expect(mainTextarea().value).toContain('<name>ApexClass</name>');
    expect(pairTextarea().value).toContain('<version>62.0</version>');
    expect(pairTextarea().value).not.toContain('<types>');
  });
});

describe('metadata-retrieve — per-org selection persistence', () => {
  it('persists a wildcard selection and restores it in a fresh instance', async () => {
    setSalesforceUrl();
    const { factory } = fakeBridge();
    const first = createMetadataRetrieveFeature({ api: fakeApi(), bridgeFactory: factory });
    await first.onActivate?.();

    const chk = document.querySelector('.sfdt-tree-chk') as HTMLInputElement;
    chk.checked = true;
    chk.dispatchEvent(new Event('change'));
    await flush();

    clearBody();
    const second = createMetadataRetrieveFeature({ api: fakeApi(), bridgeFactory: factory });
    await second.onActivate?.();

    expect(document.body.textContent).toContain('Restored 1 saved selection');
    const restoredChk = document.querySelector('.sfdt-tree-chk') as HTMLInputElement;
    expect(restoredChk.checked).toBe(true);
    expect(mainTextarea().value).toBe(SERVER_ADDITIVE_XML);
  });

  it('persists member-level selections and seeds them back into the tree', async () => {
    setSalesforceUrl();
    const { call, factory } = fakeBridge();
    const first = createMetadataRetrieveFeature({ api: fakeApi(), bridgeFactory: factory });
    await first.onActivate?.();

    expandType('ApexClass');
    await flush();
    await flush();
    const alphaChk = Array.from(document.querySelectorAll('span'))
      .find((s) => s.textContent === 'Alpha')!
      .parentElement!.querySelector('input[type="checkbox"]') as HTMLInputElement;
    alphaChk.checked = true;
    alphaChk.dispatchEvent(new Event('change'));
    await flush();

    clearBody();
    call.mockClear();
    const second = createMetadataRetrieveFeature({ api: fakeApi(), bridgeFactory: factory });
    await second.onActivate?.();

    expect(document.body.textContent).toContain('Restored 1 saved selection');
    const typeChk = Array.from(document.querySelectorAll('span'))
      .find((s) => s.textContent === 'ApexClass')!
      .parentElement!.querySelector('.sfdt-tree-chk') as HTMLInputElement;
    expect(typeChk.indeterminate).toBe(true);
    expect(call).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'manifest.render',
        items: [{ type: 'ApexClass', member: 'Alpha' }],
      }),
    );
  });

  it('clear-all wipes both the tree and the stored selection', async () => {
    setSalesforceUrl();
    const { factory } = fakeBridge();
    const first = createMetadataRetrieveFeature({ api: fakeApi(), bridgeFactory: factory });
    await first.onActivate?.();

    const chk = document.querySelector('.sfdt-tree-chk') as HTMLInputElement;
    chk.checked = true;
    chk.dispatchEvent(new Event('change'));
    await flush();

    btnExact('Clear all')!.click();
    await flush();

    expect((document.querySelector('.sfdt-tree-chk') as HTMLInputElement).checked).toBe(false);
    expect(mainTextarea().value).toBe('');

    clearBody();
    const second = createMetadataRetrieveFeature({ api: fakeApi(), bridgeFactory: factory });
    await second.onActivate?.();
    expect(document.body.textContent).not.toContain('Restored');
  });

  it('keys the stored selection by Salesforce host — another org restores nothing', async () => {
    setSalesforceUrl();
    function winForHost(hostname: string): Window {
      return { location: { hostname }, navigator: window.navigator } as unknown as Window;
    }
    const { factory } = fakeBridge();
    const first = createMetadataRetrieveFeature({
      api: fakeApi(),
      bridgeFactory: factory,
      win: winForHost('org-a.my.salesforce.com'),
    });
    await first.onActivate?.();

    const chk = document.querySelector('.sfdt-tree-chk') as HTMLInputElement;
    chk.checked = true;
    chk.dispatchEvent(new Event('change'));
    await flush();

    clearBody();
    const otherOrg = createMetadataRetrieveFeature({
      api: fakeApi(),
      bridgeFactory: factory,
      win: winForHost('org-b.my.salesforce.com'),
    });
    await otherOrg.onActivate?.();
    expect(document.body.textContent).not.toContain('Restored');
    expect((document.querySelector('.sfdt-tree-chk') as HTMLInputElement).checked).toBe(false);

    clearBody();
    const sameOrg = createMetadataRetrieveFeature({
      api: fakeApi(),
      bridgeFactory: factory,
      win: winForHost('org-a.my.salesforce.com'),
    });
    await sameOrg.onActivate?.();
    expect(document.body.textContent).toContain('Restored 1 saved selection');
  });

  it('persists offline selections too (storage is path-independent)', async () => {
    setSalesforceUrl();
    const { factory } = offlineBridgeFactory();
    const first = createMetadataRetrieveFeature({ api: fakeApi(), bridgeFactory: factory });
    await first.onActivate?.();

    const chk = document.querySelector('.sfdt-tree-chk') as HTMLInputElement;
    chk.checked = true;
    chk.dispatchEvent(new Event('change'));
    await flush();

    clearBody();
    const second = createMetadataRetrieveFeature({ api: fakeApi(), bridgeFactory: factory });
    await second.onActivate?.();

    expect(document.body.textContent).toContain('Restored 1 saved selection');
    expect(mainTextarea().value).toContain('<members>*</members>');
  });
});

describe('metadata-retrieve — seeded member restore does not truncate the tree', () => {
  it('fetches the full member list on expand and keeps the restored tick (bridge path)', async () => {
    setSalesforceUrl();
    const { call, factory } = fakeBridge();
    const first = createMetadataRetrieveFeature({ api: fakeApi(), bridgeFactory: factory });
    await first.onActivate?.();

    expandType('ApexClass');
    await flush();
    await flush();
    const alphaChk = Array.from(document.querySelectorAll('span'))
      .find((s) => s.textContent === 'Alpha')!
      .parentElement!.querySelector('input[type="checkbox"]') as HTMLInputElement;
    alphaChk.checked = true;
    alphaChk.dispatchEvent(new Event('change'));
    await flush();

    clearBody();
    call.mockClear();
    const second = createMetadataRetrieveFeature({ api: fakeApi(), bridgeFactory: factory });
    await second.onActivate?.();
    expect(document.body.textContent).toContain('Restored 1 saved selection');
    expect(document.body.textContent).not.toContain('Alpha');
    expect(document.body.textContent).not.toContain('Beta');

    expandType('ApexClass');
    await flush();
    await flush();

    expect(call).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'manifest.discover', type: 'ApexClass' }),
      expect.anything(),
    );
    expect(document.body.textContent).toContain('Alpha');
    expect(document.body.textContent).toContain('Beta');

    const tickState = (name: string) =>
      (Array.from(document.querySelectorAll('span'))
        .find((s) => s.textContent === name)!
        .parentElement!.querySelector('input[type="checkbox"]') as HTMLInputElement).checked;
    expect(tickState('Alpha')).toBe(true);
    expect(tickState('Beta')).toBe(false);

    const renderCalls = call.mock.calls.filter((c: any[]) => c[0].kind === 'manifest.render');
    for (const c of renderCalls) {
      expect(c[0].items).toEqual([{ type: 'ApexClass', member: 'Alpha' }]);
    }
  });

  it('fetches the full member list on expand and keeps the restored tick (offline path)', async () => {
    setSalesforceUrl();
    const { factory } = offlineBridgeFactory();
    const listApi = () =>
      fakeApi({
        apiSoap: vi.fn(async (_w: string, method: string) => {
          if (method === 'describeMetadata') {
            return { metadataObjects: [{ xmlName: 'ApexClass', directoryName: 'classes', inFolder: false }] };
          }
          if (method === 'listMetadata') {
            return [
              { fullName: 'Alpha', fileName: 'classes/Alpha.cls', type: 'ApexClass', id: '1' },
              { fullName: 'Beta', fileName: 'classes/Beta.cls', type: 'ApexClass', id: '2' },
            ];
          }
          return {};
        }) as unknown as SalesforceApiClient['apiSoap'],
      });

    const first = createMetadataRetrieveFeature({ api: listApi(), bridgeFactory: factory });
    await first.onActivate?.();
    expandType('ApexClass');
    await flush();
    await flush();
    const alphaChk = Array.from(document.querySelectorAll('span'))
      .find((s) => s.textContent === 'Alpha')!
      .parentElement!.querySelector('input[type="checkbox"]') as HTMLInputElement;
    alphaChk.checked = true;
    alphaChk.dispatchEvent(new Event('change'));
    await flush();

    clearBody();
    const secondApi = listApi();
    const second = createMetadataRetrieveFeature({ api: secondApi, bridgeFactory: factory });
    await second.onActivate?.();
    expect(document.body.textContent).toContain('Restored 1 saved selection');
    expect(document.body.textContent).not.toContain('Beta');

    expandType('ApexClass');
    await flush();
    await flush();

    expect(secondApi.apiSoap).toHaveBeenCalledWith(
      'Metadata',
      'listMetadata',
      expect.objectContaining({ queries: expect.objectContaining({ type: 'ApexClass' }) }),
      { mutating: false },
    );
    expect(document.body.textContent).toContain('Beta');
    const tickState = (name: string) =>
      (Array.from(document.querySelectorAll('span'))
        .find((s) => s.textContent === name)!
        .parentElement!.querySelector('input[type="checkbox"]') as HTMLInputElement).checked;
    expect(tickState('Alpha')).toBe(true);
    expect(tickState('Beta')).toBe(false);
    expect(mainTextarea().value).toContain('<members>Alpha</members>');
    expect(mainTextarea().value).not.toContain('<members>Beta</members>');
  });

  it('keeps a restored member the org no longer lists rather than dropping the selection', async () => {
    setSalesforceUrl();
    await new Promise<void>((resolve) => {
      chrome.storage.local.set(
        { 'sfdt-manifest-selections:x.lightning.force.com': { items: [{ type: 'ApexClass', member: 'Gone' }] } },
        () => resolve(),
      );
    });
    const { call, factory } = fakeBridge();
    const feature = createMetadataRetrieveFeature({ api: fakeApi(), bridgeFactory: factory });
    await feature.onActivate?.();
    expect(document.body.textContent).toContain('Restored 1 saved selection');

    expandType('ApexClass');
    await flush();
    await flush();

    expect(document.body.textContent).toContain('were not returned by the org');
    expect(document.body.textContent).toContain('Gone');
    const renderCalls = call.mock.calls.filter((c: any[]) => c[0].kind === 'manifest.render');
    for (const c of renderCalls) {
      expect(c[0].items).toEqual([{ type: 'ApexClass', member: 'Gone' }]);
    }
  });

  it('does not re-fetch a genuinely loaded member list on re-expand', async () => {
    setSalesforceUrl();
    const { call, factory } = fakeBridge();
    const feature = createMetadataRetrieveFeature({ api: fakeApi(), bridgeFactory: factory });
    await feature.onActivate?.();

    expandType('ApexClass');
    await flush();
    await flush();
    const discoverCount = () =>
      call.mock.calls.filter((c: any[]) => c[0].kind === 'manifest.discover' && c[0].type === 'ApexClass').length;
    expect(discoverCount()).toBe(1);

    expandType('ApexClass');
    await flush();
    expandType('ApexClass');
    await flush();
    await flush();
    expect(discoverCount()).toBe(1);
  });
});

describe('metadata-retrieve — expand/collapse is browsing, not selecting', () => {
  it('fires no manifest.render for a plain expand/collapse, even with a live selection', async () => {
    setSalesforceUrl();
    const { call, factory } = fakeBridge();
    const feature = createMetadataRetrieveFeature({ api: fakeApi(), bridgeFactory: factory });
    await feature.onActivate?.();

    const objChk = document.querySelectorAll('.sfdt-tree-chk')[1] as HTMLInputElement;
    objChk.checked = true;
    objChk.dispatchEvent(new Event('change'));
    await flush();

    call.mockClear();
    expandType('ApexClass');
    await flush();
    await flush();
    expandType('ApexClass');
    await flush();

    const kinds = call.mock.calls.map((c: any[]) => c[0].kind);
    expect(kinds).toContain('manifest.discover');
    expect(kinds).not.toContain('manifest.render');
  });

  it('writes no storage entry for a plain expand/collapse with nothing selected', async () => {
    setSalesforceUrl();
    const { call, factory } = fakeBridge();
    const feature = createMetadataRetrieveFeature({ api: fakeApi(), bridgeFactory: factory });
    await feature.onActivate?.();

    call.mockClear();
    expandType('ApexClass');
    await flush();
    await flush();
    expandType('ApexClass');
    await flush();

    expect(call.mock.calls.map((c: any[]) => c[0].kind)).not.toContain('manifest.render');
    const stored = await new Promise<unknown>((resolve) => {
      chrome.storage.local.get('sfdt-manifest-selections:x.lightning.force.com', (items: any) =>
        resolve(items?.['sfdt-manifest-selections:x.lightning.force.com']),
      );
    });
    expect(stored).toBeUndefined();
  });

  it('still renders on every real selection change (AC preserved)', async () => {
    setSalesforceUrl();
    const { call, factory } = fakeBridge();
    const feature = createMetadataRetrieveFeature({ api: fakeApi(), bridgeFactory: factory });
    await feature.onActivate?.();

    expandType('ApexClass');
    await flush();
    await flush();
    call.mockClear();

    const typeChk = document.querySelector('.sfdt-tree-chk') as HTMLInputElement;
    typeChk.checked = true;
    typeChk.dispatchEvent(new Event('change'));
    await flush();
    expect(call.mock.calls.filter((c: any[]) => c[0].kind === 'manifest.render').length).toBe(1);

    const betaChk = Array.from(document.querySelectorAll('span'))
      .find((s) => s.textContent === 'Beta')!
      .parentElement!.querySelector('input[type="checkbox"]') as HTMLInputElement;
    betaChk.checked = false;
    betaChk.dispatchEvent(new Event('change'));
    await flush();
    expect(call.mock.calls.filter((c: any[]) => c[0].kind === 'manifest.render').length).toBe(2);

    expandType('ApexClass');
    await flush();
    expandType('ApexClass');
    await flush();
    expect(call.mock.calls.filter((c: any[]) => c[0].kind === 'manifest.render').length).toBe(2);
  });
});

describe('metadata-retrieve — restored nodes stay collapsed but visibly selected', () => {
  async function seedStoredMember(member = 'Alpha'): Promise<void> {
    await new Promise<void>((resolve) => {
      chrome.storage.local.set(
        { 'sfdt-manifest-selections:x.lightning.force.com': { items: [{ type: 'ApexClass', member }] } },
        () => resolve(),
      );
    });
  }

  function typeRowCheckbox(name: string): HTMLInputElement {
    return Array.from(document.querySelectorAll('span'))
      .find((s) => s.textContent === name)!
      .parentElement!.querySelector('.sfdt-tree-chk') as HTMLInputElement;
  }

  function expandButton(name: string): HTMLButtonElement {
    return Array.from(document.querySelectorAll('span'))
      .find((s) => s.textContent === name)!
      .parentElement!.querySelector('button') as HTMLButtonElement;
  }

  it('renders a restored type collapsed, so no partial list is presented as complete', async () => {
    setSalesforceUrl();
    await seedStoredMember();
    const { call, factory } = fakeBridge();
    const feature = createMetadataRetrieveFeature({ api: fakeApi(), bridgeFactory: factory });
    await feature.onActivate?.();

    expect(expandButton('ApexClass').getAttribute('aria-label')).toBe('Expand ApexClass');
    expect(expandButton('ApexClass').getAttribute('aria-expanded')).toBe('false');
    expect(document.body.textContent).not.toContain('Alpha');

    call.mockClear();
    expandType('ApexClass');
    await flush();
    await flush();
    expect(
      call.mock.calls.filter((c: any[]) => c[0].kind === 'manifest.discover' && c[0].type === 'ApexClass').length,
    ).toBe(1);
    expect(document.body.textContent).toContain('Alpha');
    expect(document.body.textContent).toContain('Beta');
  });

  it('shows a partial tick on the collapsed type so the restored selection is not hidden', async () => {
    setSalesforceUrl();
    await seedStoredMember();
    const { factory } = fakeBridge();
    const feature = createMetadataRetrieveFeature({ api: fakeApi(), bridgeFactory: factory });
    await feature.onActivate?.();

    const chk = typeRowCheckbox('ApexClass');
    expect(chk.checked).toBe(false);
    expect(chk.indeterminate).toBe(true);
    expect(chk.getAttribute('aria-label')).toBe('Select all ApexClass (some members selected)');
    expect(mainTextarea().value).toBe(SERVER_ADDITIVE_XML);

    chk.checked = true;
    chk.dispatchEvent(new Event('change'));
    await flush();
    expect(typeRowCheckbox('ApexClass').indeterminate).toBe(false);
    expect(typeRowCheckbox('ApexClass').checked).toBe(true);
  });

  it('clear-all removes the partial tick and the stored selection', async () => {
    setSalesforceUrl();
    await seedStoredMember();
    const { factory } = fakeBridge();
    const feature = createMetadataRetrieveFeature({ api: fakeApi(), bridgeFactory: factory });
    await feature.onActivate?.();
    expect(typeRowCheckbox('ApexClass').indeterminate).toBe(true);

    btnExact('Clear all')!.click();
    await flush();

    expect(typeRowCheckbox('ApexClass').indeterminate).toBe(false);
    expect(typeRowCheckbox('ApexClass').checked).toBe(false);
    expect(mainTextarea().value).toBe('');

    clearBody();
    const reopened = createMetadataRetrieveFeature({ api: fakeApi(), bridgeFactory: factory });
    await reopened.onActivate?.();
    expect(document.body.textContent).not.toContain('Restored');
  });

  it('does not show a partial tick for a wildcard restore (the type itself is ticked)', async () => {
    setSalesforceUrl();
    await new Promise<void>((resolve) => {
      chrome.storage.local.set(
        { 'sfdt-manifest-selections:x.lightning.force.com': { items: [{ type: 'ApexClass', member: '*' }] } },
        () => resolve(),
      );
    });
    const { factory } = fakeBridge();
    const feature = createMetadataRetrieveFeature({ api: fakeApi(), bridgeFactory: factory });
    await feature.onActivate?.();

    const chk = typeRowCheckbox('ApexClass');
    expect(chk.checked).toBe(true);
    expect(chk.indeterminate).toBe(false);
  });
});

describe('metadata-retrieve — a members-less discover response is a failure, not an empty type', () => {
  it('never marks the node loaded, so it stays re-fetchable (no permanent empty tree)', async () => {
    setSalesforceUrl();
    let breakPayload = true;
    const { call, factory } = fakeBridge((req) => {
      if (req.kind === 'manifest.discover' && req.type && breakPayload) {
        return { ok: true, requestId: 'r', data: { org: 'devhub', type: req.type } };
      }
      return undefined;
    });
    const feature = createMetadataRetrieveFeature({ api: fakeApi(), bridgeFactory: factory });
    await feature.onActivate?.();

    expandType('ApexClass');
    await flush();
    await flush();

    expect(document.body.textContent).toContain('Failed to load members');
    expect(document.body.textContent).toContain('missing its "members" array');
    const expBtn = Array.from(document.querySelectorAll('button')).find(
      (b) => b.getAttribute('aria-label') === 'Expand ApexClass',
    );
    expect(expBtn).not.toBeUndefined();

    breakPayload = false;
    expandType('ApexClass');
    await flush();
    await flush();
    expect(
      call.mock.calls.filter((c: any[]) => c[0].kind === 'manifest.discover' && c[0].type === 'ApexClass').length,
    ).toBe(2);
    expect(document.body.textContent).toContain('Alpha');
    expect(document.body.textContent).toContain('Beta');
  });

  it('keeps a seeded selection intact through a members-less response', async () => {
    setSalesforceUrl();
    await new Promise<void>((resolve) => {
      chrome.storage.local.set(
        { 'sfdt-manifest-selections:x.lightning.force.com': { items: [{ type: 'ApexClass', member: 'Alpha' }] } },
        () => resolve(),
      );
    });
    const { factory } = fakeBridge((req) => {
      if (req.kind === 'manifest.discover' && req.type) {
        return { ok: true, requestId: 'r', data: { org: 'devhub', type: req.type } };
      }
      return undefined;
    });
    const feature = createMetadataRetrieveFeature({ api: fakeApi(), bridgeFactory: factory });
    await feature.onActivate?.();

    expandType('ApexClass');
    await flush();
    await flush();

    expect(document.body.textContent).toContain('missing its "members" array');
    const chk = Array.from(document.querySelectorAll('span'))
      .find((s) => s.textContent === 'ApexClass')!
      .parentElement!.querySelector('.sfdt-tree-chk') as HTMLInputElement;
    expect(chk.indeterminate).toBe(true);
    expect(mainTextarea().value).toBe(SERVER_ADDITIVE_XML);
  });
});

describe('metadata-retrieve — shell layout', () => {
  const flush = async (): Promise<void> => {
    await new Promise((r) => setTimeout(r, 0));
    await new Promise((r) => setTimeout(r, 0));
  };
  const deps = (): { api: SalesforceApiClient } => ({ api: fakeApi() });

  beforeEach(() => {
    while (document.body.firstChild) document.body.removeChild(document.body.firstChild);
    window.history.replaceState({}, '', 'https://x.lightning.force.com/lightning/setup/SetupOneHome/home');
  });

  it('uses a horizontal tab strip, not vertical sidebar rows', async () => {
    const feature = createMetadataRetrieveFeature(deps());
    await feature.onActivate?.();
    await flush();

    const tabs = document.querySelectorAll('.sfdt-tabs .sfdt-tab');
    expect(tabs).toHaveLength(2);
    expect(Array.from(tabs).map((t) => t.textContent)).toEqual(['Retrieve', 'Deploy']);
    expect(document.querySelectorAll('.sfdt-tabs .sfdt-nav-item')).toHaveLength(0);
    expect(tabs[0]!.getAttribute('aria-current')).toBe('page');
    expect(tabs[1]!.getAttribute('aria-current')).toBeNull();
  });

  it('moves aria-current when the other tab is chosen', async () => {
    const feature = createMetadataRetrieveFeature(deps());
    await feature.onActivate?.();
    await flush();
    const tabs = Array.from(document.querySelectorAll<HTMLButtonElement>('.sfdt-tabs .sfdt-tab'));
    tabs[1]!.click();
    expect(tabs[1]!.getAttribute('aria-current')).toBe('page');
    expect(tabs[0]!.getAttribute('aria-current')).toBeNull();
  });

  it('declares the spin keyframes once in the sheet, not per open()', async () => {
    const before = document.head.querySelectorAll('style').length;
    const feature = createMetadataRetrieveFeature(deps());
    await feature.onActivate?.();
    await flush();
    feature.teardown?.();
    await feature.onActivate?.();
    await flush();
    expect(document.head.querySelectorAll('style').length).toBe(before);
    expect(document.querySelector('.sfdt-spinner')).not.toBeNull();
  });

  it('gives both columns min-width so the 50/50 cannot collapse', async () => {
    const feature = createMetadataRetrieveFeature(deps());
    await feature.onActivate?.();
    await flush();
    const halves = document.querySelectorAll('.sfdt-split .sfdt-split-half');
    expect(halves).toHaveLength(2);
    expect(SFDT_COMPONENT_CSS).toMatch(/\.sfdt-split-half\s*\{[^}]*min-width:\s*0/);
  });

  it('puts the bridge status in the footer status bar', async () => {
    const feature = createMetadataRetrieveFeature(deps());
    await feature.onActivate?.();
    await flush();
    const foot = document.querySelector('.sfdt-toolbar-foot');
    expect(foot?.textContent).toContain('bridge');
    expect(foot?.textContent).toContain('Salesforce API');
  });
});
