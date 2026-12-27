import { describe, it, expect, afterEach, vi } from 'vitest';
import { getShadowHost, resetShadowHost } from '../ui/shadow-host.js';
import { setContentRoot } from '../ui/content-root.js';
import { mountSideButton } from '../ui/side-button.js';
import { presentAsModal } from '../ui/present-view.js';
import { showToast } from '../ui/toast.js';
import { ensureTokens } from '../lib/tokens.js';
import { applyTheme } from '../lib/theme.js';

function noopHandlers() {
  return { onActivate: vi.fn(), onOpenSettings: vi.fn() };
}

describe('ui/shadow-host', () => {
  afterEach(() => {
    resetShadowHost();
    setContentRoot(null);
    document.head.replaceChildren();
    document.body.replaceChildren();
    document.documentElement.removeAttribute('data-sfdt-theme');
  });

  it('creates ONE closed shadow root with an adopted reset stylesheet', () => {
    const h = getShadowHost(document);
    expect(h.root.host.shadowRoot).toBeNull();
    expect(h.root.mode).toBe('closed');
    expect(h.mount.className).toBe('sfdt-shadow-content');
    expect(h.mount.getRootNode()).toBe(h.root);
    expect(h.root.adoptedStyleSheets).toHaveLength(2);
    expect(h.root.querySelectorAll('style')).toHaveLength(0);
  });

  it('adopts the component rules but NOT the token definitions', () => {
    const h = getShadowHost(document);
    const css = h.root.adoptedStyleSheets
      .flatMap((s) => [...s.cssRules].map((r) => r.cssText))
      .join('\n');
    expect(css).toContain('.sfdt-nav-item');
    expect(css).not.toMatch(/:root\s*\{[^}]*--sfdt-color-/);
    expect(css).not.toContain('data-sfdt-theme');
  });

  it('forces <button> to inherit the themed colour (no dark-on-dark buttons)', () => {
    const h = getShadowHost(document);
    const sheet = h.root.adoptedStyleSheets[0]!;
    const css = [...sheet.cssRules].map((r) => r.cssText).join('\n');
    expect(css).toMatch(/\.sfdt-shadow-content button\s*\{[^}]*color:\s*inherit/);
  });

  it('is idempotent — repeated calls return the same root+mount', () => {
    const a = getShadowHost(document);
    const b = getShadowHost(document);
    expect(b.root).toBe(a.root);
    expect(b.mount).toBe(a.mount);
    expect(document.querySelectorAll('#sfdt-shadow-host')).toHaveLength(1);
  });

  it('destroy()/reset removes the host element from the page', () => {
    const h = getShadowHost(document);
    expect(document.getElementById('sfdt-shadow-host')).not.toBeNull();
    h.destroy();
    expect(document.getElementById('sfdt-shadow-host')).toBeNull();
    const h2 = getShadowHost(document);
    expect(h2.root).not.toBe(h.root);
  });

  it('injected UI mounts inside the shadow root, not the light DOM', () => {
    setContentRoot(getShadowHost(document).mount);
    const handle = mountSideButton({ menuItemsProvider: () => [], handlers: noopHandlers() });
    expect(document.getElementById('sfdt-side-button')).toBeNull();
    const root = getShadowHost(document);
    expect(root.mount.querySelector('#sfdt-side-button')).not.toBeNull();
    expect(handle.isMounted()).toBe(true);
    handle.destroy();
    expect(handle.isMounted()).toBe(false);
  });

  it('HOSTILE host stylesheet cannot reach our shadow UI (isolation)', () => {
    ensureTokens(document);
    setContentRoot(getShadowHost(document).mount);
    mountSideButton({ menuItemsProvider: () => [], handlers: noopHandlers() });

    const hostile = document.createElement('style');
    hostile.id = 'hostile';
    hostile.textContent = '* { color: red !important; font-size: 40px !important; }';
    document.head.appendChild(hostile);

    const root = getShadowHost(document);
    const button = root.mount.querySelector<HTMLElement>('#sfdt-side-button')!;
    expect(button.getRootNode()).toBe(root.root);
    expect(document.getElementById('sfdt-side-button')).toBeNull();
    expect(button.style.background).toBe('var(--sfdt-color-brand)');
    expect(button.style.color).toBe('var(--sfdt-color-on-accent)');
    expect(root.root.querySelector('#hostile')).toBeNull();
    expect(root.root.querySelectorAll('style')).toHaveLength(0);
  });

  it('shadow UI uses var(--sfdt-*) (inherits host tokens) — dark mode survives the boundary', () => {
    ensureTokens(document);
    setContentRoot(getShadowHost(document).mount);
    mountSideButton({
      menuItemsProvider: () => [{ featureId: 'x', iconName: 'bolt', label: 'X' }],
      handlers: noopHandlers(),
    });
    const root = getShadowHost(document);
    const button = root.mount.querySelector<HTMLElement>('#sfdt-side-button')!;

    expect(document.getElementById('sfdt-design-tokens')).not.toBeNull();
    expect(root.root.querySelector('#sfdt-design-tokens')).toBeNull();

    expect(button.style.background).toContain('var(--sfdt-color-');

    applyTheme('dark', document);
    expect(document.documentElement.getAttribute('data-sfdt-theme')).toBe('dark');
    expect(button.style.background).toBe('var(--sfdt-color-brand)');
  });

  it('click-outside dismiss works across the shadow boundary (composedPath)', () => {
    setContentRoot(getShadowHost(document).mount);
    mountSideButton({ menuItemsProvider: () => [], handlers: noopHandlers() });
    const root = getShadowHost(document);
    const button = root.mount.querySelector<HTMLElement>('#sfdt-side-button')!;
    const menu = root.mount.querySelector<HTMLElement>('#sfdt-menu')!;

    button.click();
    expect(menu.style.display).toBe('block');

    menu.dispatchEvent(new MouseEvent('click', { bubbles: true, composed: true }));
    expect(menu.style.display).toBe('block');

    document.body.dispatchEvent(new MouseEvent('click', { bubbles: true, composed: true }));
    expect(menu.style.display).toBe('none');
  });

  it('present-view modals and toasts also mount into the shared shadow root', () => {
    setContentRoot(getShadowHost(document).mount);
    const root = getShadowHost(document);

    presentAsModal({ title: 'T', body: document.createElement('div') });
    showToast('hello');

    expect(document.querySelector('.sfdt-view-overlay')).toBeNull();
    expect(document.getElementById('sfdt-toast-container')).toBeNull();
    expect(root.mount.querySelector('.sfdt-view-overlay')).not.toBeNull();
    expect(root.mount.querySelector('#sfdt-toast-container')).not.toBeNull();
  });
});
