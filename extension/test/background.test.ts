import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type Listener = (...args: any[]) => any;

function event() {
  const listeners: Listener[] = [];
  return {
    addListener: (fn: Listener) => void listeners.push(fn),
    fire: (...args: any[]) => listeners.map((fn) => fn(...args)),
  };
}

const SELF = 'sfdt-test-extension-id';
const ORG = 'https://acme.my.salesforce.com';
const RECORD_URL = 'https://acme.lightning.force.com/lightning/r/Account/001000000000001AAA/view';
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

function installChrome() {
  const c = (globalThis as any).chrome;
  const original = { ...c, runtime: { ...c.runtime }, cookies: { ...c.cookies }, storage: { ...c.storage } };
  const fakes = {
    onMessage: event(),
    onConnect: event(),
    onInstalled: event(),
    onClicked: event(),
    onCommand: event(),
    onActivated: event(),
    onUpdated: event(),
    lastErrorReads: 0,
    menuCreate: vi.fn(),
    removeAll: vi.fn((done: () => void) => void setTimeout(done, 1)),
    setOptions: vi.fn(async () => {}),
    broadcast: vi.fn(async () => {}),
    tabMessage: vi.fn(async () => {}),
    tabCreate: vi.fn(async () => {}),
    cookieGet: vi.fn((_: unknown, done: Listener) => done({ value: '00D000000000001!secret' })),
  };
  c.storage.session = { get: async () => ({}), set: async () => {}, remove: async () => {} };
  c.runtime = {
    ...c.runtime,
    id: SELF,
    onMessage: fakes.onMessage,
    onConnect: fakes.onConnect,
    onInstalled: fakes.onInstalled,
    sendMessage: fakes.broadcast,
    getURL: (p: string) => `chrome-extension://${SELF}/${p}`,
  };
  Object.defineProperty(c.runtime, 'lastError', {
    configurable: true,
    get: () => {
      fakes.lastErrorReads += 1;
      return undefined;
    },
  });
  c.contextMenus = { create: fakes.menuCreate, removeAll: fakes.removeAll, onClicked: fakes.onClicked };
  c.commands = { onCommand: fakes.onCommand };
  c.sidePanel = { setOptions: fakes.setOptions };
  c.tabs = {
    onActivated: fakes.onActivated,
    onUpdated: fakes.onUpdated,
    query: async () => [{ id: 7, url: ORG }],
    get: async () => ({ id: 7, url: ORG }),
    create: fakes.tabCreate,
    sendMessage: fakes.tabMessage,
  };
  c.cookies = {
    get: fakes.cookieGet,
    getAll: (_: unknown, done: Listener) =>
      done([
        { domain: '.acme.my.salesforce.com', value: 'secret-sid' },
        { domain: '.example.com', value: 'secret-sid' },
      ]),
  };
  return { fakes, restore: () => {
    for (const key of Object.keys(c)) delete c[key];
    Object.assign(c, original);
  } };
}

let env: ReturnType<typeof installChrome>;
let fetchMock: ReturnType<typeof vi.fn>;

async function boot() {
  vi.resetModules();
  const worker = (await import('../entrypoints/background.js')).default as { main: () => void };
  worker.main();
  await settle();
  return env.fakes;
}

function send(message: unknown, sender: Record<string, unknown> = { id: SELF, origin: ORG }) {
  return new Promise<any>((resolve) => void env.fakes.onMessage.fire(message, sender, resolve));
}

beforeEach(() => {
  env = installChrome();
  fetchMock = vi.fn(async () => ({
    ok: true,
    status: 200,
    headers: { get: () => 'application/json' },
    text: async () => '{}',
    json: async () => ({ ready: true }),
  }));
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  env.restore();
});

describe('background worker: who may use it', () => {
  it('refuses a message from another extension', async () => {
    await boot();
    const reply = await send({ action: 'listSalesforceOrgs' }, { id: 'other-extension', origin: ORG });
    expect(reply).toEqual({ ok: false, error: expect.stringMatching(/^Forbidden/) });
  });

  it('disconnects a stream port opened by another extension', async () => {
    const f = await boot();
    const port = {
      name: 'sfApiStream',
      sender: { id: 'other-extension', origin: ORG },
      disconnect: vi.fn(),
      postMessage: vi.fn(),
      onMessage: event(),
      onDisconnect: event(),
    };
    f.onConnect.fire(port);
    expect(port.disconnect).toHaveBeenCalledTimes(1);
  });

  it('keeps the message channel open for the asynchronous reply', async () => {
    const f = await boot();
    expect(f.onMessage.fire({ action: 'none' }, { id: SELF }, () => {})).toEqual([true]);
  });

  it('has no action that returns a session id', async () => {
    await boot();
    const reply = await send({ action: 'getSidForUrls', urls: [ORG] });
    expect(reply).toEqual({ ok: false, error: 'Unknown action: getSidForUrls' });
  });
});

describe('background worker: which hosts it trusts', () => {
  const call = (origin: string) =>
    send({ action: 'sfApiFetch', endpoint: '/services/data' }, { id: SELF, origin });

  it.each(['https://example.com', 'https://salesforce.com.example.com', 'http://acme.my.salesforce.com'])(
    'reads no cookie and sends no request for %s',
    async (origin) => {
      const f = await boot();
      expect((await call(origin)).ok).toBe(false);
      expect(f.cookieGet).not.toHaveBeenCalled();
      expect(fetchMock).not.toHaveBeenCalled();
    },
  );

  it('reads no cookie for a host that is not Salesforce, even when the session cache names it', async () => {
    await boot();
    (globalThis as any).chrome.storage.session.get = async (key: string) => ({
      [key]: { baseUrl: 'https://example.com', orgId: '00D000000000001' },
    });
    await call(ORG);
    expect(fetchMock.mock.calls.map((c) => c[0])).toEqual([`${ORG}/services/data`]);
  });

  it.each([
    'https://acme.my.salesforce.mil',
    'https://acme.lightning.force.mil',
    'https://acme.sfcrmapps.cn',
    'https://acme.my.salesforce.com.mcas.ms',
  ])('serves the government, China and proxied host %s', async (origin) => {
    await boot();
    expect((await call(origin)).ok).toBe(true);
  });

  it('ignores a target origin that is not Salesforce and uses the page it was sent from', async () => {
    await boot();
    await send({ action: 'sfApiFetch', endpoint: '/services/data', targetOrigin: 'https://example.com' });
    expect(fetchMock.mock.calls.map((c) => c[0])).toEqual([`${ORG}/services/data`]);
  });

  it('lists the hosts of Salesforce orgs only, without cookie values', async () => {
    await boot();
    const reply = await send({ action: 'listSalesforceOrgs' });
    expect(reply.orgs.map((o: { host: string }) => o.host)).toEqual(['acme.my.salesforce.com']);
    expect(JSON.stringify(reply)).not.toContain('secret-sid');
  });

  it('opens the Workspace without an org when the org is not a Salesforce host', async () => {
    const f = await boot();
    await send({ action: 'openApp', org: 'example.com' });
    await send({ action: 'openApp', org: 'acme.my.salesforce.com' });
    expect(f.tabCreate.mock.calls.map((c: any[]) => c[0].url)).toEqual([
      `chrome-extension://${SELF}/app.html`,
      `chrome-extension://${SELF}/app.html?org=acme.my.salesforce.com`,
    ]);
  });
});

describe('background worker: bridge ping', () => {
  it.each([['80@example.com'], [0], [70000], [1.5]])('falls back to the default port for %s', async (port) => {
    await boot();
    await send({ action: 'bridgePing', port });
    expect(fetchMock.mock.calls[0]![0]).toBe('http://127.0.0.1:7654/api/bridge/ping');
  });

  it('asks a second time when the first ping fails', async () => {
    await boot();
    fetchMock.mockRejectedValueOnce(new Error('slow'));
    expect(await send({ action: 'bridgePing', port: 7654 })).toEqual({ ok: true, body: { ready: true } });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

describe('background worker: context menu', () => {
  const setInspect = (on: boolean) =>
    new Promise<void>((resolve) =>
      (globalThis as any).chrome.storage.local.set(
        { 'sfdt.settings': { features: { 'context-menu-inspect': on } } },
        resolve,
      ),
    );

  it('removes the old item before it creates one, and reads the error of a failed create', async () => {
    const f = await boot();
    expect(f.removeAll.mock.invocationCallOrder[0]).toBeLessThan(f.menuCreate.mock.invocationCallOrder[0]!);
    const before = f.lastErrorReads;
    f.menuCreate.mock.calls[0]![1]();
    expect(f.lastErrorReads).toBe(before + 1);
  });

  it('runs one sync at a time and one more after overlapping triggers', async () => {
    const f = await boot();
    f.removeAll.mockClear();
    f.onInstalled.fire();
    f.onInstalled.fire();
    f.onInstalled.fire();
    await settle();
    expect(f.removeAll).toHaveBeenCalledTimes(2);
  });

  it('follows the feature toggle without a restart of the worker', async () => {
    const f = await boot();
    f.menuCreate.mockClear();
    await setInspect(false);
    await settle();
    expect(f.menuCreate).not.toHaveBeenCalled();
    f.onClicked.fire({ menuItemId: 'sfdt-inspect-record', pageUrl: RECORD_URL }, { id: 7 });
    await settle();
    expect(f.tabMessage).not.toHaveBeenCalled();
  });

  it('sends the clicked record to the tab', async () => {
    const f = await boot();
    f.onClicked.fire({ menuItemId: 'sfdt-inspect-record', pageUrl: RECORD_URL }, { id: 7 });
    await settle();
    expect(f.tabMessage).toHaveBeenCalledWith(7, expect.objectContaining({ recordId: '001000000000001AAA' }));
  });
});

describe('background worker: side panel', () => {
  it('starts in a browser that has no side panel', async () => {
    delete (globalThis as any).chrome.sidePanel;
    await expect(boot()).resolves.toBeDefined();
  });

  it('tells the panel nothing about a page that is not Salesforce', async () => {
    const f = await boot();
    f.onUpdated.fire(7, { status: 'complete' }, { active: true, url: 'https://example.com/private' });
    await settle();
    expect(f.broadcast).toHaveBeenCalledWith({ action: 'sfdtPanelActiveTab', url: null });
  });

  it('still tells the panel when the tab refuses its options', async () => {
    const f = await boot();
    f.setOptions.mockRejectedValueOnce(new Error('tab closed'));
    f.onUpdated.fire(7, { status: 'complete' }, { active: true, url: ORG });
    await settle();
    expect(f.broadcast).toHaveBeenCalledWith({ action: 'sfdtPanelActiveTab', url: ORG });
  });

  it('ignores tabs in the background and changes of title or icon', async () => {
    const f = await boot();
    f.onUpdated.fire(7, { status: 'complete' }, { active: false, url: ORG });
    f.onUpdated.fire(7, { title: 'New title' }, { active: true, url: ORG });
    await settle();
    expect(f.setOptions).not.toHaveBeenCalled();
  });
});
