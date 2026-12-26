import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type Listener = (...args: any[]) => any;

const chromeFake = () => (globalThis as any).chrome;
const settle = (ms = 20) => new Promise((resolve) => setTimeout(resolve, ms));
const LIGHTNING = 'https://acme.lightning.force.com/lightning/page/home';
const OTHER_ORG = 'https://globex.lightning.force.com/lightning/page/home';

let savedRuntime: Record<string, unknown>;
let messageListeners: Listener[];
let activeUrl: string | undefined;

const receive = (message: unknown) => messageListeners.forEach((fn) => fn(message));

const store = (items: Record<string, unknown>) =>
  new Promise<void>((resolve) => chromeFake().storage.local.set(items, resolve));

beforeEach(() => {
  vi.resetModules();
  const c = chromeFake();
  savedRuntime = c.runtime;
  messageListeners = [];
  activeUrl = LIGHTNING;
  c.runtime = {
    ...c.runtime,
    getManifest: () => ({ version: '1.2.3' }),
    getURL: (p: string) => `chrome-extension://self/${p}`,
    onMessage: { addListener: (fn: Listener) => void messageListeners.push(fn), removeListener: () => {} },
    sendMessage: vi.fn((_: unknown, done?: Listener) => void done?.({ ok: false, error: 'offline' })),
  };
  c.tabs = { query: async () => [{ id: 7, url: activeUrl }] };
  vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('offline'); }));
  document.head.replaceChildren();
  document.body.replaceChildren();
});

afterEach(() => {
  chromeFake().runtime = savedRuntime;
  delete chromeFake().tabs;
  delete chromeFake().sidePanel;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('content script', () => {
  async function start() {
    const script = (await import('../entrypoints/content.js')).default as { main: () => Promise<void> };
    await script.main();
    const { getContentRoot } = await import('../ui/content-root.js');
    return getContentRoot() as HTMLElement | null;
  }
  const menuIds = (root: HTMLElement) =>
    [...root.querySelectorAll<HTMLElement>('.sfdt-menu-item')].map((n) => n.dataset.feature);

  it('stays out of an iframe', async () => {
    vi.spyOn(window, 'top', 'get').mockReturnValue({} as unknown as typeof window.top);
    expect(await start()).toBeNull();
    expect(document.getElementById('sfdt-shadow-host')).toBeNull();
  });

  it('mounts its interface where the page cannot reach it', async () => {
    const root = await start();
    expect(root!.querySelector('#sfdt-side-button')).not.toBeNull();
    expect(document.querySelector('#sfdt-side-button')).toBeNull();
    expect(document.getElementById('sfdt-shadow-host')!.shadowRoot).toBeNull();
  });

  it('keeps the last known kill switch when the bridge does not answer', async () => {
    await store({ 'sfdt.killswitch.cache': { disabled: ['command-palette'], ts: Date.now() } });
    const root = await start();
    receive({ action: 'openPalette' });
    expect(menuIds(root!)).toContain('__open-workspace__');
    expect(menuIds(root!)).not.toContain('__open-palette__');
  });

  it('opens the menu for the shortcut when the palette is switched off', async () => {
    await store({ 'sfdt.settings': { features: { 'command-palette': false } } });
    const root = await start();
    receive({ action: 'openPalette' });
    expect(root!.querySelector('#sfdt-menu')!.className).toContain('sfdt-menu-visible');
  });
});

describe('side panel', () => {
  const bootHost = vi.fn();
  async function start() {
    bootHost.mockClear();
    vi.doMock('../ui/workspace-host.js', async (load) => ({ ...(await load<object>()), bootHost }));
    const root = document.createElement('div');
    root.id = 'sfdt-app-root';
    document.body.appendChild(root);
    await import('../entrypoints/sidepanel/main.js');
    await settle();
  }
  const boundTo = () => bootHost.mock.calls.map((c) => c[1]);
  afterEach(() => vi.doUnmock('../ui/workspace-host.js'));

  it('binds to the active tab and follows it to another org only', async () => {
    await start();
    receive({ action: 'sfdtPanelActiveTab', url: LIGHTNING });
    receive({ action: 'sfdtPanelActiveTab', url: null });
    expect(boundTo()).toEqual(['acme.lightning.force.com']);
    receive({ action: 'sfdtPanelActiveTab', url: OTHER_ORG });
    expect(boundTo()).toEqual(['acme.lightning.force.com', 'globex.lightning.force.com']);
  });

  it('binds to the first Salesforce tab while the org picker is open', async () => {
    activeUrl = 'https://example.com/';
    await start();
    expect(boundTo()).toEqual([]);
    receive({ action: 'sfdtPanelActiveTab', url: OTHER_ORG });
    expect(boundTo()).toEqual(['globex.lightning.force.com']);
  });

  it('ignores other messages', async () => {
    await start();
    receive({ action: 'openPalette', url: OTHER_ORG });
    expect(boundTo()).toEqual(['acme.lightning.force.com']);
  });
});

describe('popup', () => {
  async function start() {
    const root = document.createElement('div');
    root.id = 'sfdt-popup-root';
    document.body.appendChild(root);
    await import('../entrypoints/popup/main.js');
    await settle();
    return root;
  }

  it('opens the side panel within the click, while Chrome still sees the gesture', async () => {
    const open = vi.fn(async () => {});
    vi.spyOn(window, 'close').mockImplementation(() => {});
    chromeFake().sidePanel = { open };
    const root = await start();
    const button = [...root.querySelectorAll('button')].find((b) => /side panel/i.test(b.textContent!))!;
    button.click();
    expect(open).toHaveBeenCalledWith({ tabId: 7 });
  });

  it('shows its buttons before the status checks answer', async () => {
    chromeFake().runtime.sendMessage = vi.fn();
    const root = await start();
    expect(root.querySelectorAll('button').length).toBeGreaterThan(0);
  });
});

describe('options page', () => {
  async function start() {
    const root = document.createElement('div');
    root.id = 'sfdt-options-root';
    document.body.appendChild(root);
    await import('../entrypoints/options/main.js');
    await settle(60);
    return root;
  }

  it('previews a theme without saving it, and keeps it when the system theme changes', async () => {
    const listeners = new Set<() => void>();
    let dark = false;
    vi.spyOn(window, 'matchMedia').mockImplementation(((query: string) => ({
      get matches() { return query.includes('dark') && dark; },
      media: query,
      addEventListener: (_: string, fn: () => void) => listeners.add(fn),
      removeEventListener: (_: string, fn: () => void) => listeners.delete(fn),
    })) as unknown as typeof window.matchMedia);
    const root = await start();
    const select = [...root.querySelectorAll('select')].find((s) => [...s.options].some((o) => o.value === 'dark'))!;
    select.value = 'light';
    select.dispatchEvent(new Event('change'));
    dark = true;
    listeners.forEach((fn) => fn());
    expect(document.documentElement.getAttribute('data-sfdt-theme')).toBe('light');
    const saved = await new Promise<any>((resolve) => chromeFake().storage.local.get('sfdt.settings', resolve));
    expect(saved['sfdt.settings']?.theme).toBeUndefined();
  });
});
