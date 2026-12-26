import { describe, expect, it, vi } from 'vitest';

vi.mock('wxt', () => ({ defineConfig: (config: unknown) => config }));

interface Config {
  vite: () => { build: { modulePreload: unknown } };
  manifest: (env: { browser: string }) => {
    incognito: string;
    permissions: string[];
    host_permissions: string[];
    action: { default_popup: string };
    side_panel?: { default_path: string };
    sidebar_action?: { default_panel: string };
  };
}
const config = (await import('../wxt.config')).default as unknown as Config;

describe('extension build configuration', () => {
  it('writes no preload hints for chunks', () => {
    expect(config.vite().build.modulePreload).toBe(false);
  });

  it('keeps the sessions of an incognito window apart', () => {
    expect(config.manifest({ browser: 'chrome' }).incognito).toBe('split');
  });

  it('may call the bridge on this machine', () => {
    expect(config.manifest({ browser: 'chrome' }).host_permissions).toEqual(
      expect.arrayContaining(['http://localhost/*', 'http://127.0.0.1/*']),
    );
  });

  it('opens the popup from the toolbar, and gives each browser its own docked panel', () => {
    const chrome = config.manifest({ browser: 'chrome' });
    const firefox = config.manifest({ browser: 'firefox' });
    expect(chrome.action.default_popup).toBe('popup.html');
    expect(chrome.side_panel?.default_path).toBe('sidepanel.html');
    expect(chrome.sidebar_action).toBeUndefined();
    expect(firefox.sidebar_action?.default_panel).toBe('sidepanel.html');
    expect(firefox.side_panel).toBeUndefined();
    expect(firefox.permissions).not.toContain('sidePanel');
  });
});
