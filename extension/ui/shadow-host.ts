import { SFDT_COMPONENT_CSS } from '../lib/ui-styles.js';

const HOST_ID = 'sfdt-shadow-host';
const CONTENT_CLASS = 'sfdt-shadow-content';

// GUARD(test: extension/test/shadow-host.test.ts::forces <button> to inherit the themed colour): buttons would be dark on dark
const BASE_CSS = `.${CONTENT_CLASS} {
  all: initial;
  display: block;
  color: var(--sfdt-color-text);
  font-family: system-ui, -apple-system, sans-serif;
  font-size: 13px;
}
.${CONTENT_CLASS} button {
  color: inherit;
}`;

export interface ShadowHost {
  /** The closed shadow root. */
  root: ShadowRoot;
  /** The `.sfdt-shadow-content` wrapper injected UI should mount into. */
  mount: HTMLElement;
  /** Remove the host element (and its shadow tree) from the page. */
  destroy(): void;
}

let singleton: ShadowHost | null = null;

/**
 * Get (creating once) the shared closed shadow host for injected UI. Idempotent:
 * repeated calls return the same root+mount unless it was destroyed or its host
 * element was detached from the page.
 */
export function getShadowHost(doc: Document = document): ShadowHost {
  if (singleton && singleton.root.host.isConnected) return singleton;

  const host = doc.createElement('div');
  host.id = HOST_ID;
  host.style.cssText = 'all: initial;';

  const root = host.attachShadow({ mode: 'closed' });
  const base = new CSSStyleSheet();
  base.replaceSync(BASE_CSS);
  // GUARD(test: extension/test/shadow-host.test.ts::creates ONE closed shadow root): styles do not cross the shadow boundary
  const components = new CSSStyleSheet();
  components.replaceSync(SFDT_COMPONENT_CSS);
  root.adoptedStyleSheets = [base, components];

  const mount = doc.createElement('div');
  mount.className = CONTENT_CLASS;
  root.appendChild(mount);

  (doc.body ?? doc.documentElement).appendChild(host);

  singleton = {
    root,
    mount,
    destroy() {
      host.remove();
      if (singleton && singleton.root === root) singleton = null;
    },
  };
  return singleton;
}

/** Tear down the shared shadow host (used by tests; harmless if none exists). */
export function resetShadowHost(): void {
  singleton?.destroy();
  singleton = null;
}
