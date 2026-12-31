import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

vi.mock('wxt', () => ({ defineConfig: (config: unknown) => config }));

interface Config {
  vite: () => { build: { modulePreload: unknown } };
  manifest: {
    incognito: string;
    permissions: string[];
    host_permissions: string[];
    action: { default_popup: string };
    side_panel?: { default_path: string };
    sidebar_action?: unknown;
  };
}
const config = (await import('../wxt.config')).default as unknown as Config;

describe('extension build configuration', () => {
  it('writes no preload hints for chunks', () => {
    expect(config.vite().build.modulePreload).toBe(false);
  });

  it('keeps the sessions of an incognito window apart', () => {
    expect(config.manifest.incognito).toBe('split');
  });

  it('may call the bridge on this machine', () => {
    expect(config.manifest.host_permissions).toEqual(
      expect.arrayContaining(['http://localhost/*', 'http://127.0.0.1/*']),
    );
  });

  it('U148: opens the popup from the toolbar and docks the panel as a Chrome side panel', () => {
    expect(typeof config.manifest).toBe('object');
    expect(config.manifest.action.default_popup).toBe('popup.html');
    expect(config.manifest.side_panel?.default_path).toBe('sidepanel.html');
    expect(config.manifest.permissions).toContain('sidePanel');
    expect(config.manifest.sidebar_action).toBeUndefined();
  });

  it('U136: asks for the identity permission of the sign-in, and for no permission beyond the listed ones', () => {
    expect(config.manifest.permissions).toEqual([
      'storage',
      'clipboardWrite',
      'cookies',
      'contextMenus',
      'sidePanel',
      'identity',
    ]);
    expect(config.manifest).not.toHaveProperty('oauth2');
    expect(config.manifest).not.toHaveProperty('key');
  });

  it('U136: every permission of the manifest has its reason in the privacy policy and the store listing', () => {
    const read = (file: string): string =>
      readFileSync(fileURLToPath(new URL(file, import.meta.url)), 'utf8');
    const privacy = read('../PRIVACY.md');
    const listing = read('../listing.md');
    for (const permission of config.manifest.permissions) {
      expect(privacy, permission).toContain(`| \`${permission}\` |`);
      expect(listing, permission).toContain(`### ${permission}\n`);
    }
  });

  it('U148: has no build for another browser than Chrome', () => {
    const read = (file: string): string =>
      readFileSync(fileURLToPath(new URL(file, import.meta.url)), 'utf8');
    const scripts = (JSON.parse(read('../package.json')) as { scripts: Record<string, string> })
      .scripts;
    expect(Object.keys(scripts).filter((name) => /firefox/i.test(name))).toEqual([]);
    expect(Object.values(scripts).filter((cmd) => /-b\s+firefox/.test(cmd))).toEqual([]);
    expect(read('../wxt.config.ts')).not.toMatch(/firefox|sidebar_action/i);
  });
});
