import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseApexLog } from '../lib/apex-log/index.js';
import { getSalesforceApi } from '../lib/salesforce-api.js';
import { presentApexLogAnalyzer } from '../ui/apex-log-analyzer.js';
import { openCommandPalette } from '../ui/command-palette.js';
import { confirmDialog } from '../ui/confirm-dialog.js';
import { setContentRoot } from '../ui/content-root.js';
import { openMenu } from '../ui/menu.js';
import { buildNodeGraphSvg } from '../ui/node-graph.js';
import { presentAsModal, presentView, setWorkspaceViewSink } from '../ui/present-view.js';
import { getShadowHost, resetShadowHost } from '../ui/shadow-host.js';
import { mountSideButton } from '../ui/side-button.js';
import { showToast } from '../ui/toast.js';
import { bootHost } from '../ui/workspace-host.js';
import { createWorkspaceTabs } from '../ui/workspace-tabs.js';

const tick = () => new Promise((resolve) => setTimeout(resolve, 5));
const add = <K extends keyof HTMLElementTagNameMap>(tag: K) =>
  document.body.appendChild(document.createElement(tag));
const zIndex = (el: Element) => Number((el as HTMLElement).style.zIndex);
const escape = () => new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });

beforeEach(() => {
  document.body.replaceChildren();
});

afterEach(() => {
  setWorkspaceViewSink(null);
  resetShadowHost();
  setContentRoot(null);
});

describe('stacking order', () => {
  it('puts a confirm dialog and a toast above an open modal', async () => {
    presentAsModal({ title: 'Below', body: document.createElement('div') });
    const answer = confirmDialog({ title: 'Delete?', message: 'Sure?', confirmLabel: 'Delete' });
    showToast('Saved');
    const modal = zIndex(document.querySelector('.sfdt-view-overlay')!);
    expect(zIndex(document.querySelector('.sfdt-confirm-overlay')!)).toBeGreaterThan(modal);
    expect(zIndex(document.getElementById('sfdt-toast-container')!)).toBeGreaterThan(modal);
    document.dispatchEvent(escape());
    expect(await answer).toBe(false);
  });
});

describe('Escape and clicks on a page that stops events', () => {
  const inputs = {
    gate: { available: [], isRegistered: () => true, disabledRemote: new Set<string>(), isEnabled: () => true },
    featureIcons: {},
    setupLinks: [],
    hostname: 'x.lightning.force.com',
  };
  const executors = { activateFeature: vi.fn(), navigate: vi.fn(), inspectRecord: vi.fn(), openObject: vi.fn() };

  it('closes the palette when a page widget stops the key', () => {
    const widget = add('input');
    widget.addEventListener('keydown', (e) => e.stopPropagation());
    const palette = openCommandPalette({ sourceInputs: inputs, executors });
    widget.dispatchEvent(escape());
    expect(palette.isOpen()).toBe(false);
  });

  it('keeps the palette open when the objects cannot be read', async () => {
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    const palette = openCommandPalette({
      sourceInputs: inputs,
      executors,
      loadObjects: async () => { throw new Error('describe failed'); },
    });
    await tick();
    process.off('unhandledRejection', unhandled);
    expect(unhandled).not.toHaveBeenCalled();
    expect(palette.isOpen()).toBe(true);
    palette.close();
  });

  it('closes a menu when a page widget stops the click', () => {
    const widget = add('div');
    widget.addEventListener('click', (e) => e.stopPropagation());
    const menu = openMenu({ anchor: add('button'), items: [{ label: 'Copy', iconName: 'clipboard', onSelect: () => {} }] });
    widget.click();
    expect(menu.element.isConnected).toBe(false);
  });

  it('closes only the menu when Escape is pressed in a menu above a modal', () => {
    const body = document.createElement('div');
    const anchor = body.appendChild(document.createElement('button'));
    presentAsModal({ title: 'Below', body });
    const menu = openMenu({ anchor, items: [{ label: 'Copy', iconName: 'clipboard', onSelect: () => {} }] });
    document.body.dispatchEvent(escape());
    expect(menu.element.isConnected).toBe(false);
    expect(document.querySelector('.sfdt-view-overlay')).not.toBeNull();
  });
});

describe('menu position', () => {
  it('measures the document it is drawn in, not the window the caller passed', () => {
    const win = new Proxy({}, { get: () => { throw new TypeError('Illegal invocation'); } }) as Window;
    const items = [{ label: 'Copy', iconName: 'clipboard', onSelect: () => {} }];
    expect(() => openMenu({ anchor: add('button'), items, win })).not.toThrow();
  });
});

describe('Apex log analyzer', () => {
  const rawText = '68.0 APEX_CODE,FINEST\n\n12:00:00.0 (1)|EXECUTION_STARTED';

  it('returns the focus when the Workspace closes it as a tab', () => {
    let closeTab = () => {};
    setWorkspaceViewSink((view) => {
      document.body.appendChild(view.body);
      closeTab = () => view.onClose?.();
      return { root: view.body, close: closeTab } as never;
    });
    const opener = add('button');
    opener.focus();
    presentApexLogAnalyzer({ parsed: parseApexLog(rawText), rawText });
    add('input').focus();
    closeTab();
    expect(document.activeElement).toBe(opener);
  });

  it('gives an empty line of the raw log a height', () => {
    presentApexLogAnalyzer({ parsed: parseApexLog(rawText), rawText });
    const lines = [...document.querySelector('[aria-label="Raw log body"]')!.children];
    expect(lines).toHaveLength(3);
    expect(lines[1]!.textContent).not.toBe('');
  });
});

describe('node graph colours', () => {
  const link = (id: string) => ({ id, label: id });
  const svg = () =>
    buildNodeGraphSvg(document, {
      nodes: [
        { id: 'a', label: 'a', outgoing: [link('b')], incoming: [] },
        { id: 'b', label: 'b', outgoing: [], incoming: [link('a')] },
      ],
      cycles: [],
      maxDepth: new Map([['a', 0], ['b', 1]]),
    } as never);

  it('never puts a token in an SVG attribute, where it does not resolve', () => {
    for (const el of svg().querySelectorAll('*')) {
      expect(el.getAttribute('fill') ?? '').not.toContain('var(');
      expect(el.getAttribute('stroke') ?? '').not.toContain('var(');
    }
  });

  it('writes labels in a text colour, which stays readable in the dark theme', () => {
    const labels = [...svg().querySelectorAll('text')];
    expect(labels.length).toBeGreaterThan(0);
    for (const label of labels) expect(label.style.fill).toMatch(/-text/);
  });
});

describe('side button', () => {
  const mount = () =>
    mountSideButton({
      menuItemsProvider: () => [{ featureId: 'x', iconName: 'grid', label: 'X' }],
      handlers: { onActivate: () => {}, onOpenSettings: () => {} },
    });

  it('replaces an earlier button instead of adding a second one', () => {
    mount();
    mount();
    expect(document.querySelectorAll('#sfdt-side-button')).toHaveLength(1);
    expect(document.querySelectorAll('#sfdt-menu')).toHaveLength(1);
  });

  it('stays open for a click inside the menu in the closed shadow root', () => {
    const root = getShadowHost(document).mount;
    setContentRoot(root);
    mount().open();
    const menu = root.querySelector<HTMLElement>('#sfdt-menu')!;
    const click = new MouseEvent('click', { bubbles: true, composed: true });
    const targetSeenByThePage = document.getElementById('sfdt-shadow-host');
    Object.defineProperty(click, 'target', { get: () => targetSeenByThePage });
    menu.querySelector<HTMLElement>('.sfdt-menu-title')!.dispatchEvent(click);
    expect(menu.className).toContain('sfdt-menu-visible');
  });
});

describe('shadow host', () => {
  it('cuts off styles that the page would pass on by inheritance', () => {
    const [base] = getShadowHost(document).root.adoptedStyleSheets;
    expect([...base!.cssRules].map((r) => r.cssText).join('\n')).toMatch(/\.sfdt-shadow-content\s*\{[^}]*all:\s*initial/);
  });
});

describe('Workspace', () => {
  it('binds the shared API client to the chosen org', () => {
    bootHost(add('div'), 'acme.my.salesforce.com', { title: 'SFDT', onSwitchOrg: () => {} });
    expect(getSalesforceApi().orgOrigin).toBe('https://acme.lightning.force.com');
  });

  function tabsWith(dispatch: (id: string) => void) {
    const panes = add('div');
    const tabs = createWorkspaceTabs({
      tabbar: add('div'), panes, welcome: panes.appendChild(document.createElement('div')), dispatch, labelFor: (id) => id,
    });
    return { tabs, panes };
  }

  it('opens the second view of a tool as a modal', () => {
    const present = (title: string) => presentView({ title, body: document.createElement('div') });
    const { tabs } = tabsWith(() => {
      present('first');
      present('second');
    });
    tabs.openTool('tool');
    expect(tabs.count()).toBe(1);
    expect(document.querySelectorAll('.sfdt-view-overlay')).toHaveLength(1);
  });

  it('removes the empty pane of a tool that showed nothing', () => {
    const { tabs, panes } = tabsWith(() => {});
    tabs.openTool('one');
    tabs.openTool('two');
    expect(panes.querySelectorAll('.pane')).toHaveLength(1);
  });
});
