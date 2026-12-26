import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  createSoqlRunnerFeature,
  downloadDeleteBackup,
  _soqlRunnerTestApi,
} from '../features/soql-runner.js';
import {
  _resetSettingsShapesForTests,
  _clearSettingsCacheForTests,
  patchSettings,
} from '../lib/settings.js';
import { _resetDescribeCachesForTests } from '../lib/describe-cache.js';
import { clearActivity, loadActivity } from '../lib/activity-log.js';
import type { SalesforceApiClient } from '../lib/salesforce-api.js';

const { generateLangGraphNode } = _soqlRunnerTestApi();

const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 0));
const settle = async (times = 8): Promise<void> => {
  for (let i = 0; i < times; i += 1) await tick();
};
const btn = (text: string): HTMLButtonElement =>
  [...document.querySelectorAll('button')].find((b) => b.textContent === text) as HTMLButtonElement;
const editor = (): HTMLTextAreaElement =>
  document.querySelector('textarea.sfdt-editor-input') as HTMLTextAreaElement;
const highlight = (): string => document.querySelector('.sfdt-editor-hl')?.textContent ?? '';
const status = (): HTMLElement => document.querySelector('[role="status"]') as HTMLElement;
const lang = (name: string): HTMLElement =>
  [...document.querySelectorAll('[role="radio"]')].find((b) => b.textContent === name) as HTMLElement;

const ACCOUNT = {
  name: 'Account',
  label: 'Account',
  fields: [
    { name: 'Id', label: 'Account ID', type: 'id', nillable: false, inlineHelpText: null },
    { name: 'Name', label: 'Account Name', type: 'string', nillable: false, inlineHelpText: 'Zenith Prosthetics Consortium' },
  ],
};
const GLOBAL = { sobjects: [{ name: 'Account', label: 'Account', keyPrefix: '001' }] };
const ROWS = [
  { attributes: { type: 'Account' }, Id: '001000000000001AAA', Name: 'Zenith Prosthetics Consortium' },
  { attributes: { type: 'Account' }, Id: '001000000000002AAA', Name: 'Universal' },
];
const FOUND = {
  searchRecords: [{ attributes: { type: 'Account' }, Id: '001000000000001AAA', Name: 'Acme' }],
};

function fakeApi(overrides: Record<string, unknown> = {}): SalesforceApiClient {
  return {
    apiVersion: 'v62.0',
    orgOrigin: 'https://x.lightning.force.com',
    query: vi.fn(async () => ({ totalSize: 2, done: true, records: ROWS })),
    toolingQuery: vi.fn(async () => ({ size: 0, done: true, records: [] })),
    queryMore: vi.fn(async () => ({ totalSize: 0, done: true, records: [] })),
    apiGet: vi.fn(async (url: string) => {
      if (url.endsWith('/search')) return FOUND;
      if (url.endsWith('/describe')) return ACCOUNT;
      if (url.endsWith('/sobjects/')) return GLOBAL;
      return { plans: [{ relativeCost: 0.5 }] };
    }),
    apiRequest: vi.fn(async () => null),
    ...overrides,
  } as unknown as SalesforceApiClient;
}

let created: string[] = [];
let names: string[] = [];
let origCreate: typeof URL.createObjectURL;
let origRevoke: typeof URL.revokeObjectURL;

beforeEach(() => {
  _resetSettingsShapesForTests();
  _clearSettingsCacheForTests();
  _resetDescribeCachesForTests();
  document.body.replaceChildren();
  window.history.replaceState({}, '', 'https://x.lightning.force.com/lightning/setup/Flows/home');
  created = [];
  names = [];
  origCreate = URL.createObjectURL;
  origRevoke = URL.revokeObjectURL;
  URL.createObjectURL = (() => {
    created.push('file');
    return 'https://x.lightning.force.com/blob-stub';
  }) as unknown as typeof URL.createObjectURL;
  URL.revokeObjectURL = (() => {}) as unknown as typeof URL.revokeObjectURL;
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
    names.push(this.download);
  });
});

afterEach(() => {
  vi.useRealTimers();
  for (const b of [...document.querySelectorAll<HTMLButtonElement>('.sfdt-confirm-overlay button')]) {
    if (b.textContent === 'Cancel') b.click();
  }
  URL.createObjectURL = origCreate;
  URL.revokeObjectURL = origRevoke;
  vi.restoreAllMocks();
});

async function open(api = fakeApi(), reply?: () => Promise<unknown>) {
  const call = vi.fn(
    reply ??
      (async () => ({
        ok: true,
        requestId: 'r1',
        data: { response: '```soql\nSELECT Id FROM Account\n```', provider: 'claude' },
      })),
  );
  const feature = createSoqlRunnerFeature({ api, bridgeFactory: async () => ({ call }) as never });
  await feature.onActivate?.();
  await settle();
  return { api, feature, call };
}

async function run(text: string): Promise<void> {
  editor().value = text;
  editor().dispatchEvent(new Event('input'));
  btn('Run').click();
  await settle();
}

const panel = (): HTMLElement =>
  document.querySelector('[aria-label="Generate SOQL from a description"]') as HTMLElement;

function startGenerate(description: string): void {
  btn('Generate query').click();
  (panel().querySelector('textarea') as HTMLTextAreaElement).value = description;
  (panel().querySelector('input') as HTMLInputElement).value = 'Account';
  btn('Generate').click();
}

describe('soql-runner guards: text helpers', () => {
  it('escapes backslashes before quotes in the generated Python node', () => {
    const code = generateLangGraphNode(String.raw`WHERE Name = 'a\b"c'`, []);
    expect(code).toContain(String.raw`WHERE Name = 'a\\b\"c'`);
  });

  it('refuses a backup file that misses a row of the delete plan', () => {
    const plan = {
      sobject: 'Account',
      ids: ['001000000000001AAA', '001000000000002AAA'],
      rows: [{ Id: '001000000000001AAA' }],
    };
    expect(() => downloadDeleteBackup(document, plan as never)).toThrow(/did not contain all 2 rows/);
    expect(created).toEqual([]);
  });
});

describe('soql-runner guards: language and transport', () => {
  it('ignores a stray transport click in SOSL mode', async () => {
    await open();
    lang('SOSL').click();
    btn('Tooling').disabled = false;
    btn('Tooling').click();
    lang('SOQL').click();
    expect(btn('Tooling').getAttribute('aria-pressed')).toBe('false');
  });

  it('names the editor after the current language', async () => {
    await open();
    expect(editor().getAttribute('aria-label')).toBe('SOQL query');
    lang('SOSL').click();
    expect(editor().getAttribute('aria-label')).toBe('SOSL search');
  });

  it('keeps the language when the editor text does not name one', async () => {
    await open();
    editor().value = 'FIND {Acme}';
    editor().dispatchEvent(new Event('input'));
    expect(lang('SOSL').getAttribute('aria-checked')).toBe('true');
    editor().value = '';
    editor().dispatchEvent(new Event('input'));
    expect(lang('SOSL').getAttribute('aria-checked')).toBe('true');
  });

  it('keeps Explain disabled after a SOSL run', async () => {
    await open();
    await run('FIND {Acme}');
    expect(btn('Run').disabled).toBe(false);
    expect(btn('Explain').disabled).toBe(true);
  });

  it('hides the SOQL footer actions when search groups render', async () => {
    await open();
    await run('SELECT Id, Name FROM Account');
    const footerCopy = btn('LangGraph Node');
    expect(footerCopy.style.display).not.toBe('none');
    await run('FIND {Acme}');
    expect(footerCopy.style.display).toBe('none');
  });

  it('cleans the object name before it becomes a search export filename', async () => {
    const odd = { searchRecords: [{ attributes: { type: 'Acc/../x' }, Id: '001000000000001AAA' }] };
    await open(fakeApi({ apiGet: vi.fn(async (url: string) => (url.endsWith('/search') ? odd : GLOBAL)) }));
    await run('FIND {Acme}');
    const section = document.querySelector('section[aria-label="Acc/../x results"]') as HTMLElement;
    [...section.querySelectorAll('button')].find((b) => b.textContent?.includes('Export'))!.click();
    expect(names).toHaveLength(1);
    expect(names[0]).toMatch(/^sosl-Acc_x/);
  });
});

describe('soql-runner guards: one request at a time', () => {
  it('ignores Ctrl+Enter while a query is running', async () => {
    let release: (v: unknown) => void = () => {};
    const query = vi.fn(() => new Promise((r) => { release = r; }));
    await open(fakeApi({ query }));
    editor().value = 'SELECT Id FROM Account';
    const press = (): boolean =>
      editor().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, cancelable: true }));
    press();
    press();
    expect(query).toHaveBeenCalledTimes(1);
    release({ totalSize: 0, done: true, records: [] });
    await settle();
  });

  async function stalledExport(query?: ReturnType<typeof vi.fn>) {
    let release: (v: unknown) => void = () => {};
    const page = { totalSize: 3, done: false, nextRecordsUrl: '/next/1', records: [{ Id: '1' }] };
    const api = fakeApi({
      query: query ?? vi.fn(async () => page),
      queryMore: vi.fn(() => new Promise((r) => { release = r; })),
    });
    await open(api);
    await run('SELECT Id FROM Account');
    btn('Export all as CSV').click();
    await settle();
    expect(btn('Cancel').style.display).not.toBe('none');
    return { release: (v: unknown) => release(v), page };
  }

  it('a new run stops an export that is still fetching', async () => {
    const { release } = await stalledExport();
    const cancel = btn('Cancel');
    btn('Run').click();
    await settle();
    expect(cancel.style.display).toBe('none');
    release({ done: true, records: [{ Id: '2' }] });
    await settle();
    expect(created).toEqual([]);
  });

  it('loading another page stops an export that is still fetching', async () => {
    await stalledExport();
    const cancel = btn('Cancel');
    btn('Load more').click();
    expect(cancel.style.display).toBe('none');
  });

  it('a superseded export stays silent when its first page arrives late', async () => {
    const page = { totalSize: 3, done: false, nextRecordsUrl: '/next/1', records: [{ Id: '1' }] };
    let release: (v: unknown) => void = () => {};
    const query = vi
      .fn()
      .mockResolvedValueOnce(page)
      .mockImplementationOnce(() => new Promise((r) => { release = r; }))
      .mockResolvedValue(page);
    await open(fakeApi({ query }));
    await run('SELECT Id FROM Account');
    btn('Export all as CSV').click();
    btn('Run').click();
    await settle();
    const shown = status().textContent;
    release(page);
    await settle();
    expect(status().textContent).toBe(shown);
    expect([...document.querySelectorAll('.sfdt-toast')].map((t) => t.textContent).join()).not.toContain('Export canceled');
  });

  it('a query plan hides the old table and its Delete button', async () => {
    await patchSettings({ features: { 'soql-bulk-delete': true } });
    await open();
    await run('SELECT Id, Name FROM Account');
    const del = btn('Delete 2 rows');
    const table = document.querySelector('table')!;
    expect(del.style.display).not.toBe('none');
    btn('Explain').click();
    await settle();
    expect(del.style.display).toBe('none');
    expect((table.closest('[style*="display: none"]'))).not.toBeNull();
  });

  it('shows the org text and our advice as separate lines when a query fails', async () => {
    const err = Object.assign(new Error('org says no\nadvice'), {
      userFacing: { orgText: 'org says no', notes: ['advice'] },
    });
    await open(fakeApi({ query: vi.fn(async () => { throw err; }) }));
    await run('SELECT Id FROM Account');
    expect(document.querySelector('.sfdt-sf-error-text')?.textContent).toBe('org says no');
    expect(document.querySelector('.sfdt-sf-error-note')?.textContent).toBe('advice');
  });
});

describe('soql-runner guards: autocomplete edits', () => {
  it('repaints the highlight after a suggestion is picked', async () => {
    await open();
    editor().value = 'SELECT Id FROM ';
    editor().setSelectionRange(15, 15);
    editor().dispatchEvent(new Event('input'));
    await settle();
    [...document.querySelectorAll<HTMLButtonElement>('.sfdt-soql-autocomplete-box button')]
      .find((b) => b.textContent?.includes('Account'))!
      .click();
    expect(editor().value).toContain('FROM Account');
    expect(highlight()).toContain('FROM Account');
  });

  it('repaints the highlight after Ctrl+Space inserts every field', async () => {
    await open();
    editor().value = 'SELECT Na FROM Account';
    editor().setSelectionRange(9, 9);
    editor().dispatchEvent(new Event('input'));
    await settle();
    editor().dispatchEvent(new KeyboardEvent('keydown', { key: ' ', ctrlKey: true, cancelable: true }));
    await settle();
    expect(editor().value).toContain('SELECT Name');
    expect(highlight()).toContain('SELECT Name');
  });
});

describe('soql-runner guards: bulk delete', () => {
  it('deletes through the transport that was active when Delete was clicked', async () => {
    await patchSettings({ features: { 'soql-bulk-delete': true } });
    const { api } = await open();
    await run('SELECT Id, Name FROM Account');
    btn('Delete 2 rows').click();
    await settle();
    btn('Tooling').click();
    const card = document.querySelector('.sfdt-confirm-overlay') as HTMLElement;
    const input = card.querySelector('input') as HTMLInputElement;
    input.value = 'DELETE 2 Account';
    input.dispatchEvent(new Event('input'));
    [...card.querySelectorAll('button')].find((b) => b.textContent === 'Delete 2 Account records')!.click();
    await settle();
    const urls = (api.apiRequest as unknown as ReturnType<typeof vi.fn>).mock.calls.map((c) => String(c[1]));
    expect(urls).toHaveLength(2);
    expect(urls.join()).not.toContain('/tooling/');
  });
});

describe('soql-runner guards: generate from a description', () => {
  beforeEach(async () => {
    await patchSettings({ features: { 'soql-nl-generate': true } });
  });

  it('sends nothing when a value on screen also appears in the prompt', async () => {
    const { call } = await open();
    await run('SELECT Id, Name FROM Account');
    startGenerate('all accounts');
    await settle(12);
    expect(call).not.toHaveBeenCalled();
    expect(panel().textContent).toContain('Nothing was sent');
  });

  it('gives up on a describe that never answers', async () => {
    const apiGet = vi.fn((url: string) =>
      url.endsWith('/describe') ? new Promise(() => {}) : Promise.resolve(GLOBAL),
    );
    await open(fakeApi({ apiGet }));
    vi.useFakeTimers();
    startGenerate('all accounts');
    await vi.advanceTimersByTimeAsync(20_001);
    expect(btn('Generate').disabled).toBe(false);
  });

  it('drops a reply that arrives after the user switched to SOSL', async () => {
    let release: (v: unknown) => void = () => {};
    await open(fakeApi(), () => new Promise((r) => { release = r; }));
    startGenerate('all accounts');
    await settle(12);
    lang('SOSL').click();
    editor().value = 'FIND {Acme}';
    release({ ok: true, requestId: 'r1', data: { response: '```soql\nSELECT Id FROM Account\n```', provider: 'claude' } });
    await settle();
    expect(editor().value).toBe('FIND {Acme}');
  });

  it('records the objects and never the description in the activity log', async () => {
    await clearActivity();
    await open();
    startGenerate('accounts of my sick neighbour');
    await settle(12);
    const entries = await loadActivity();
    const entry = entries.find((e) => e.resource === 'Account');
    expect(entry).toBeDefined();
    expect(JSON.stringify(entries)).not.toContain('neighbour');
  });

  it('releases the Escape listener when the runner closes', async () => {
    const add = vi.spyOn(document, 'addEventListener');
    const remove = vi.spyOn(document, 'removeEventListener');
    await open();
    add.mockClear();
    btn('Generate query').click();
    const handler = add.mock.calls.find((c) => c[0] === 'keydown')![1];
    document.querySelector<HTMLButtonElement>('button[aria-label="Close"]')!.click();
    expect(remove.mock.calls.some((c) => c[0] === 'keydown' && c[1] === handler)).toBe(true);
  });
});
