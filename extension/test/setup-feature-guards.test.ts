import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { z } from 'zod';

const palette = vi.hoisted(() => ({ opts: null as null | { loadObjects: () => Promise<unknown[]> } }));
vi.mock('../ui/command-palette.js', () => ({
  openCommandPalette: (opts: never) => {
    palette.opts = opts;
    return { close: () => {}, isOpen: () => true };
  },
}));

import { createAiAssistantFeature } from '../features/ai-assistant.js';
import { createApexTestRunnerFeature } from '../features/apex-test-runner.js';
import { createApiVersionAuditFeature } from '../features/api-version-audit.js';
import { createDriftFeature } from '../features/bridge-tools.js';
import { createCodeCoverageFeature } from '../features/code-coverage.js';
import { createPaletteOpener } from '../features/command-palette.js';
import { INSPECT_MENU_URL_PATTERNS } from '../features/context-menu-inspect.js';
import { createDeployStatusFeature } from '../features/deploy-status.js';
import { createFieldCreatorFeature } from '../features/field-creator.js';
import { _flowListSearchTestApi } from '../features/flow-list-search.js';
import { createFlowVersionManagerFeature } from '../features/flow-version-manager.js';
import { createOrgHealthFeature } from '../features/org-health.js';
import { createOrgReleaseBadgeFeature } from '../features/org-release-badge.js';
import { createQualityResultsFeature } from '../features/quality-results.js';
import { createSetupTabsFeature } from '../features/setup-tabs.js';
import { createShowApiNamesFeature } from '../features/show-api-names.js';
import { _subflowGraphTestApi } from '../features/subflow-graph.js';
import { _resetDescribeCachesForTests } from '../lib/describe-cache.js';
import { SalesforceRestError, getSalesforceApi, type SalesforceApiClient } from '../lib/salesforce-api.js';
import {
  _clearSettingsCacheForTests,
  patchSettings,
  registerSettingsShape,
  saveSettings,
  SettingsSchema,
} from '../lib/settings.js';
import { setWorkspaceViewSink } from '../ui/present-view.js';

const flush = async (times = 8): Promise<void> => {
  for (let i = 0; i < times; i += 1) await new Promise((r) => setTimeout(r, 0));
};
const btn = (text: string): HTMLButtonElement =>
  [...document.querySelectorAll('button')].find((b) => b.textContent?.includes(text)) as HTMLButtonElement;
const asApi = (o: Record<string, unknown>): SalesforceApiClient => o as unknown as SalesforceApiClient;
const none = async () => ({ records: [], size: 0, done: true });
const goTo = (path: string): void => window.history.replaceState({}, '', `https://x.lightning.force.com${path}`);

beforeEach(() => {
  document.body.replaceChildren();
  setWorkspaceViewSink(null);
  _clearSettingsCacheForTests();
  _resetDescribeCachesForTests();
  goTo('/lightning/setup/SetupOneHome/home');
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('views that read the org', () => {
  it('AI assistant shows the error even after the loading line is gone', async () => {
    goTo('/builder_platform_interaction/flowBuilder.app?flowId=301xx0000000001');
    const library = { load: async () => {}, getEnabled: () => { throw new Error('library is broken'); } };
    createAiAssistantFeature({
      api: asApi({ getFlowMetadata: async () => ({ Metadata: { label: 'Demo', start: {} } }) }),
      library: library as never,
    }).onActivate?.();
    await flush();
    expect(document.querySelector('.sfdt-ai-panel-body [role="alert"]')?.textContent).toContain('library is broken');
  });

  it('Apex test runner refuses a run id that is not a Salesforce id', async () => {
    const toolingQuery = vi.fn(none);
    await createApexTestRunnerFeature({
      api: asApi({ apiVersion: 'v62.0', apiRequest: async () => "x' OR Id != '", toolingQuery }),
      pollIntervalMs: 0,
      maxPolls: 1,
    }).onActivate?.();
    btn('Run').click();
    await flush();
    expect(document.body.textContent).toContain('Unexpected test run id');
    expect(toolingQuery).not.toHaveBeenCalled();
  });

  it('API version audit reads the org once per session', async () => {
    const toolingQuery = vi.fn(async () => ({ records: [{ Name: 'A', ApiVersion: 62 }], size: 1, done: true }));
    const feature = createApiVersionAuditFeature({
      api: asApi({ apiGet: async () => [{ version: '67.0', label: "Summer '26" }], toolingQuery }),
    });
    await feature.onActivate?.();
    const reads = toolingQuery.mock.calls.length;
    await feature.onActivate?.();
    expect(reads).toBeGreaterThan(0);
    expect(toolingQuery).toHaveBeenCalledTimes(reads);
  });

  it('bridge tools keep the org text apart from our advice', async () => {
    const error = new SalesforceRestError('org text\nour advice', 400, [], { orgText: 'org text', notes: ['our advice'] });
    await createDriftFeature({ bridgeFactory: async () => { throw error; } }).onActivate?.();
    const component = [...document.querySelectorAll<HTMLInputElement>('input[type="text"]')].find((i) =>
      i.placeholder.includes('Component'))!;
    component.value = 'Account.X__c';
    btn('Check drift').click();
    await flush();
    expect(document.querySelector('.sfdt-sf-error-text')?.textContent).toBe('org text');
  });

  it('code coverage paints high coverage as healthy', async () => {
    const toolingQuery = async (soql: string) =>
      soql.includes('OrgWide') ? { records: [{ PercentCovered: 95 }] }
        : { records: [{ ApexClassOrTrigger: { Name: 'Svc' }, NumLinesCovered: 95, NumLinesUncovered: 5 }] };
    await createCodeCoverageFeature({ api: asApi({ toolingQuery }) }).onActivate?.();
    await flush();
    expect(document.querySelectorAll('.sfdt-view-overlay .sfdt-ok').length).toBeGreaterThan(0);
    expect(document.querySelector('.sfdt-view-overlay .sfdt-bad')).toBeNull();
  });

  it('org health says No data when no snapshot has been taken', async () => {
    const response = { ok: true, requestId: 'r', data: { audit: null, monitor: null } };
    await createOrgHealthFeature({
      bridgeFactory: async () => ({ call: async () => response }) as never,
      api: asApi({ toolingQuery: none, query: none, apiGet: async () => ({}), limits: async () => ({}) }),
    }).onActivate?.();
    await vi.waitFor(() => expect(document.body.textContent).toContain('No data'));
    expect(document.body.textContent).not.toContain('0 issue(s)');
  });

  it('deployment status starts no refresh timer when its answer arrives after closing', async () => {
    let answer: (v: unknown) => void = () => {};
    const timer = vi.spyOn(globalThis, 'setInterval');
    void createDeployStatusFeature({
      api: asApi({ toolingQuery: () => new Promise((r) => { answer = r; }), apiSoap: vi.fn() }),
    }).onActivate?.();
    await flush();
    document.querySelector<HTMLElement>('.sfdt-view-overlay')!.click();
    answer({ records: [{ Id: '0Af1', Status: 'InProgress', StartDate: null, CompletedDate: null }], size: 1, done: true });
    await flush();
    expect(timer).not.toHaveBeenCalled();
  });

  it('subflow graph leaves out a flow it cannot read and keeps the others', async () => {
    const toolingQuery = async (soql: string) => {
      if (soql.includes('FlowDefinition')) {
        return { records: ['A', 'B'].map((n) => ({ Id: n, DeveloperName: n, ActiveVersionId: `v${n}` })) };
      }
      if (soql.includes("'vA'")) throw new Error('no access');
      return { records: [{ MasterLabel: 'B', Metadata: {} }] };
    };
    const flows = await _subflowGraphTestApi().fetchAllFlowMetadata(asApi({ toolingQuery }));
    expect(flows.map((f) => f.id)).toEqual(['B']);
  });
});

describe('command palette and context menu', () => {
  it('leaves the objects out when the org describe fails', async () => {
    vi.spyOn(getSalesforceApi(), 'apiGet').mockRejectedValue(new Error('API disabled'));
    await createPaletteOpener({
      getGate: () => ({
        available: [], isRegistered: () => true, disabledRemote: new Set<string>(), isEnabled: () => true,
      }),
      getHostname: () => 'x.lightning.force.com',
      activateFeature: vi.fn(),
      inspectRecord: vi.fn(),
    } as never).open();
    await expect(palette.opts!.loadObjects()).resolves.toEqual([]);
  });

  it('offers Inspect Record on exactly the pages the content script runs on', () => {
    const source = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '../entrypoints/content.ts'), 'utf8');
    const matches = /matches: \[([^\]]*)\]/.exec(source)![1]!;
    expect([...matches.matchAll(/'([^']+)'/g)].map((m) => m[1])).toEqual([...INSPECT_MENU_URL_PATTERNS]);
  });
});

describe('field creator', () => {
  it('grants access to the deployed name when the user typed the suffix', async () => {
    const apiRequest = vi.fn(async (_m: string, _u: string, _b: unknown) => ({ id: '01I1', success: true }));
    await createFieldCreatorFeature({
      api: asApi({
        apiVersion: 'v62.0',
        apiGet: async () => ({ sobjects: [{ name: 'Contact', label: 'Contact', queryable: true, createable: true, updateable: true }] }),
        query: async () => ({ records: [{ Id: '0PS1', Name: 'Admin', Profile: { Name: 'Admin' } }] }),
        apiRequest,
      }),
    }).onActivate?.();
    await flush();
    const set = (el: HTMLInputElement | HTMLSelectElement, value: string, event: string): void => {
      el.value = value;
      el.dispatchEvent(new Event(event));
    };
    set(document.querySelector('select')!, 'Contact', 'change');
    await flush();
    set(document.querySelector('input[placeholder="Field Label..."]')!, 'Rating', 'input');
    set(document.querySelector('input[placeholder="Developer_Name"]')!, 'Rating__c', 'input');
    await flush();
    btn('FLS').click();
    await flush();
    const readAll = document.querySelector('input[type="checkbox"]') as HTMLInputElement;
    readAll.checked = true;
    readAll.dispatchEvent(new Event('change'));
    btn('Save Permissions').click();
    await flush();
    btn('Deploy Fields').click();
    await flush();
    expect(apiRequest).toHaveBeenCalledWith(
      'POST', expect.stringContaining('/FieldPermissions/'), expect.objectContaining({ Field: 'Contact.Rating__c' }));
  });
});

describe('flow lists', () => {
  it('knows the misspelt capability trigger type that Salesforce returns', () => {
    expect(_flowListSearchTestApi().typeDisplay('AutoLaunchedFlow', 'Capabilitiy')).toBe('Capability-Triggered Flow');
  });

  it('gives the page its own confirm back when no delete link asked for one', async () => {
    document.body.innerHTML = `
      <table class="list" id="view:lists:versions">
        <thead><tr class="headerRow">${'<th class="headerRow"></th>'.repeat(8)}</tr></thead>
        <tbody id="view:lists:versions:tb"><tr class="dataRow">
          <td class="dataCell"></td><td class="dataCell">Flow</td><td class="dataCell">2</td>
          ${'<td class="dataCell"></td>'.repeat(4)}<td class="dataCell">Inactive</td></tr></tbody>
      </table>
      <table><tr><td id="view:form:thePageBlock:pageBlockButtons"></td></tr></table>`;
    const link = document.createElement('a');
    link.id = 'thePage:block:repeat:0:deleteLink';
    link.setAttribute('onclick', 'if(confirmDelete()){currVersionId,301AB0000001aaaAAA};return false;');
    document.querySelector('.dataRow')!.appendChild(link);
    link.addEventListener('click', (e) => e.preventDefault());

    const confirm = (): boolean => false;
    const win = { confirm } as unknown as Window;
    const feature = createFlowVersionManagerFeature({ win });
    await feature.init?.();
    const box = document.querySelector('.sfdt-version-select-checkbox') as HTMLInputElement;
    box.checked = true;
    box.dispatchEvent(new Event('change'));
    (document.querySelector('.sfdt-version-manager-delete-btn') as HTMLInputElement).click();
    const word = document.querySelector('.sfdt-confirm-overlay input') as HTMLInputElement;
    word.value = 'DELETE';
    word.dispatchEvent(new Event('input'));
    vi.useFakeTimers();
    btn('Delete Selected Versions').click();
    await vi.advanceTimersByTimeAsync(500);
    expect(win.confirm).not.toBe(confirm);
    await vi.advanceTimersByTimeAsync(1000);
    expect(win.confirm).toBe(confirm);
    vi.useRealTimers();
    await feature.teardown?.();
  });
});

describe('Setup tab strip', () => {
  const addTabBar = (html = ''): void => {
    const bar = document.createElement('ul');
    bar.className = 'tabBarItems';
    bar.innerHTML = html;
    document.body.appendChild(bar);
  };
  const badge = (): Element | null => document.querySelector('.sfdt-org-release-badge');
  const versions = async () => [{ version: '67.0', label: "Summer '26" }];
  const org = async () => ({ records: [{ InstanceName: 'NA1', IsSandbox: false, OrganizationType: 'Enterprise Edition' }] });
  const fails = async () => { throw new Error('no access'); };

  it.each([
    ['release', versions, fails],
    ['organisation', fails, org],
  ])('release badge still shows when only the %s could be read', async (_what, apiGet, query) => {
    addTabBar();
    await createOrgReleaseBadgeFeature({ api: asApi({ apiGet, query }), waitTimeoutMs: 0 }).init?.();
    expect(badge()).not.toBeNull();
  });

  it('release badge reads the org once and survives a rebuilt tab bar', async () => {
    addTabBar();
    const query = vi.fn(org);
    const feature = createOrgReleaseBadgeFeature({ api: asApi({ apiGet: versions, query }), waitTimeoutMs: 0 });
    await feature.init?.();
    badge()!.remove();
    await feature.init?.();
    expect(badge()).not.toBeNull();
    expect(query).toHaveBeenCalledTimes(1);
  });

  it('release badge is not added beside one that appeared while it waited', async () => {
    const started = createOrgReleaseBadgeFeature({ api: asApi({ apiGet: versions, query: org }) }).init?.();
    await flush();
    addTabBar('<li class="sfdt-org-release-badge"></li>');
    await started;
    expect(document.querySelectorAll('.sfdt-org-release-badge')).toHaveLength(1);
  });

  it('setup tabs are not added beside ones that appeared while they waited', async () => {
    await saveSettings(SettingsSchema.parse({ features: { setupTabs: true } }));
    const started = createSetupTabsFeature().init?.();
    await flush();
    addTabBar('<li class="sfdt-custom-tab"></li>');
    await started;
    expect(document.querySelectorAll('.sfdt-custom-tab')).toHaveLength(1);
  });
});

describe('quality results', () => {
  const RUN = {
    available: true, timestamp: '2026-08-28T10:00:00.000Z', status: 'FAIL',
    summary: { critical: 1, high: 0, medium: 0, low: 1 }, unavailableMessage: null,
    violations: [
      { file: 'classes/A.cls', line: 1, rule: 'R', engine: 'pmd', severity: 1, message: 'm' },
      { file: 'lwc/b/b.js', line: 1, rule: 'S', engine: 'eslint', severity: 4, message: 'n' },
    ],
  };
  async function open(over: Record<string, unknown> = {}) {
    const call = vi.fn(async (..._args: unknown[]) => ({ ok: true, requestId: 'r', data: RUN }));
    await createQualityResultsFeature({ bridgeFactory: async () => ({ call }) as never, ...over } as never).onActivate?.();
    await flush();
    return call;
  }

  it('opens the Setup list when the class lookup fails', async () => {
    const opened: string[] = [];
    await open({
      api: asApi({ toolingQuery: async () => { throw new Error('no access'); } }),
      win: { location: { href: window.location.href, hostname: 'x.lightning.force.com' }, open: (u: string) => opened.push(u) },
    });
    btn('Open in Setup').click();
    await flush();
    expect(opened).toHaveLength(1);
  });

  it('keeps the chosen engine when the results are refreshed', async () => {
    await open();
    const engine = document.querySelectorAll('select')[1]!;
    engine.value = 'eslint';
    engine.dispatchEvent(new Event('change'));
    btn('Refresh').click();
    await flush();
    expect(engine.value).toBe('eslint');
  });

  it('waits no longer than the default bridge timeout for a file read', async () => {
    const call = await open();
    expect(call.mock.calls[0]![1]).toBeUndefined();
  });
});

describe('show API names', () => {
  it('replaces the names of the previous record after navigation', async () => {
    registerSettingsShape('show-api-names', z.object({ showApiNames: z.boolean().default(false) }));
    await patchSettings({ featureSettings: { 'show-api-names': { showApiNames: true } } } as never);
    const label = document.createElement('span');
    label.className = 'test-id__field-label-container slds-form-element__label';
    label.textContent = 'Status';
    document.body.appendChild(label);
    const nameFor = (url: string): string => (url.includes('Case') ? 'Case_Status__c' : 'Account_Status__c');
    const apiGet = vi.fn(async (url: string) =>
      url.includes('/describe/layouts/') ? { layouts: [] }
        : url.endsWith('/describe') ? { fields: [{ name: nameFor(url), label: 'Status', type: 'string', createable: true }] }
          : { attributes: {}, RecordTypeId: '012000000000001AAA' });
    const feature = createShowApiNamesFeature({ api: asApi({ apiGet }) });
    goTo('/lightning/r/Account/001A0000004aaaa/view');
    await feature.init?.();
    expect(label.textContent).toContain('Account_Status__c');
    goTo('/lightning/r/Case/500A0000004aaaa/view');
    await feature.init?.();
    expect(label.textContent).toBe('Status(Case_Status__c)');
    await feature.teardown?.();
  });
});
