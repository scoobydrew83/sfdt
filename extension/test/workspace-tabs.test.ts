import { describe, it, expect, beforeEach, vi } from 'vitest';
import { createWorkspaceTabs } from '../ui/workspace-tabs.js';
import { presentView, setWorkspaceViewSink } from '../ui/present-view.js';

function makeHost() {
  const tabbar = document.createElement('div');
  const panes = document.createElement('div');
  const welcome = document.createElement('div');
  document.body.append(tabbar, panes, welcome);

  const dispatch = vi.fn((id: string) => {
    const body = document.createElement('div');
    const input = document.createElement('input');
    input.className = `input-${id}`;
    body.appendChild(input);
    presentView({ title: id, body, doc: document });
  });

  const tabs = createWorkspaceTabs({
    tabbar,
    panes,
    welcome,
    dispatch,
    labelFor: (id) => id.toUpperCase(),
  });
  return { tabs, tabbar, panes, welcome, dispatch };
}

describe('createWorkspaceTabs', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
    setWorkspaceViewSink(null);
  });

  it('opens a tool as a tab, hides the welcome, and never creates a modal', () => {
    const { tabs, tabbar, welcome } = makeHost();
    tabs.openTool('soql');
    expect(tabs.count()).toBe(1);
    expect(tabs.activeId()).toBe('soql');
    expect(tabbar.querySelectorAll('.tab').length).toBe(1);
    expect(welcome.style.display).toBe('none');
    expect(document.querySelector('.sfdt-view-overlay')).toBeNull();
  });

  it('carries the subtitle and header actions into the pane', () => {
    const tabbar = document.createElement('div');
    const panes = document.createElement('div');
    const welcome = document.createElement('div');
    document.body.append(tabbar, panes, welcome);

    const actions = document.createElement('div');
    actions.id = 'acts';
    const dispatch = vi.fn(() => {
      presentView({
        title: 'Inspect Record',
        subtitle: 'Account · 001800000000001AAA',
        headerActions: actions,
        body: document.createElement('div'),
        doc: document,
      });
    });
    const tabs = createWorkspaceTabs({
      tabbar, panes, welcome, dispatch, labelFor: (id) => id.toUpperCase(),
    });

    tabs.openTool('inspect-record');

    const head = panes.querySelector('.sfdt-panel-head') as HTMLElement;
    expect(head).not.toBeNull();
    expect(head.querySelector('.sfdt-panel-sub')?.textContent).toBe('Account · 001800000000001AAA');
    expect(head.querySelector('#acts')).not.toBeNull();
    expect(head.querySelector('.sfdt-panel-title')).toBeNull();
    expect(head.querySelector('button[aria-label="Close"]')).toBeNull();
  });

  it('adds no pane head for a view that supplies neither', () => {
    const { tabs, panes } = makeHost();
    tabs.openTool('soql');
    expect(panes.querySelector('.sfdt-panel-head')).toBeNull();
  });

  it('mounts a tab (not a modal) when the tool presents on a later microtask', async () => {
    const tabbar = document.createElement('div');
    const panes = document.createElement('div');
    const welcome = document.createElement('div');
    document.body.append(tabbar, panes, welcome);

    const dispatch = vi.fn(async (id: string) => {
      await Promise.resolve();
      const body = document.createElement('div');
      presentView({ title: id, body, doc: document });
    });

    const tabs = createWorkspaceTabs({
      tabbar,
      panes,
      welcome,
      dispatch,
      labelFor: (id) => id.toUpperCase(),
    });

    tabs.openTool('soql');
    await Promise.resolve();
    await Promise.resolve();

    expect(tabs.count()).toBe(1);
    expect(tabs.activeId()).toBe('soql');
    expect(tabbar.querySelectorAll('.tab').length).toBe(1);
    expect(document.querySelector('.sfdt-view-overlay')).toBeNull();
  });

  describe('when a second tool is opened before the first shows its view', () => {
    function slowHost() {
      const tabbar = document.createElement('div');
      const panes = document.createElement('div');
      const welcome = document.createElement('div');
      document.body.append(tabbar, panes, welcome);
      const go: Record<string, (show: boolean) => void> = {};
      const dispatch = vi.fn(async (id: string) => {
        const show = await new Promise<boolean>((resolve) => { go[id] = resolve; });
        if (!show) return;
        const body = document.createElement('div');
        body.className = `body-${id}`;
        presentView({ title: id, body, doc: document });
      });
      const tabs = createWorkspaceTabs({ tabbar, panes, welcome, dispatch, labelFor: (id) => id });
      const finish = async (id: string, show = true) => {
        go[id]!(show);
        await new Promise((r) => setTimeout(r));
      };
      const paneOf = (id: string) => document.querySelector(`.body-${id}`)?.closest('.pane') as HTMLElement | null;
      return { tabs, tabbar, dispatch, finish, paneOf };
    }

    it('gives each view the tab of its own tool, and shows the last one', async () => {
      const { tabs, tabbar, finish, paneOf } = slowHost();
      tabs.openTool('soql');
      tabs.openTool('apex');
      await finish('soql');
      expect(tabs.activeId()).toBe('soql');
      await finish('apex');
      expect([...tabbar.querySelectorAll('.tab span')].map((s) => s.textContent)).toEqual(['soql', 'apex']);
      expect(tabs.activeId()).toBe('apex');
      expect(paneOf('apex')!.style.display).toBe('flex');
      expect(paneOf('soql')!.style.display).toBe('none');
      expect(document.querySelector('.sfdt-view-overlay')).toBeNull();
    });

    it('opens the second tool also when the first ends without a view', async () => {
      const { tabs, finish } = slowHost();
      tabs.openTool('soql');
      tabs.openTool('apex');
      await finish('soql', false);
      await finish('apex');
      expect(tabs.count()).toBe(1);
      expect(tabs.activeId()).toBe('apex');
    });

    it('starts a tool once, however often it is clicked meanwhile', async () => {
      const { tabs, dispatch, finish } = slowHost();
      tabs.openTool('soql');
      tabs.openTool('soql');
      tabs.openTool('apex');
      tabs.openTool('apex');
      await finish('soql');
      await finish('apex');
      expect(dispatch.mock.calls.flat()).toEqual(['soql', 'apex']);
      expect(tabs.count()).toBe(2);
    });
  });

  it('re-opening an already-open tool just focuses it (no re-dispatch, no dup tab)', () => {
    const { tabs, dispatch } = makeHost();
    tabs.openTool('soql');
    tabs.openTool('apex');
    tabs.openTool('soql');
    expect(dispatch).toHaveBeenCalledTimes(2);
    expect(tabs.count()).toBe(2);
    expect(tabs.activeId()).toBe('soql');
  });

  it('keeps each tab’s DOM state alive when switching away and back', () => {
    const { tabs } = makeHost();
    tabs.openTool('soql');
    const soqlInput = document.querySelector('.input-soql') as HTMLInputElement;
    soqlInput.value = 'SELECT Id FROM Account';

    tabs.openTool('apex');
    expect((document.querySelector('.input-soql') as HTMLInputElement)).not.toBeNull();
    expect(tabs.activeId()).toBe('apex');

    tabs.openTool('soql');
    expect((document.querySelector('.input-soql') as HTMLInputElement).value).toBe(
      'SELECT Id FROM Account',
    );
  });

  it('only the active tab pane is displayed', () => {
    const { tabs, panes } = makeHost();
    tabs.openTool('soql');
    tabs.openTool('apex');
    const paneEls = [...panes.querySelectorAll('.pane')] as HTMLElement[];
    const shown = paneEls.filter((p) => p.style.display !== 'none');
    expect(shown.length).toBe(1);
  });

  it('closing a tab removes it and falls back to another open tab', () => {
    const { tabs, tabbar, welcome } = makeHost();
    tabs.openTool('soql');
    tabs.openTool('apex');
    const closeBtn = tabbar.querySelector('.tab .x') as HTMLButtonElement;
    closeBtn.click();
    expect(tabs.count()).toBe(1);
    expect(tabs.has('soql')).toBe(false);
    expect(tabs.activeId()).toBe('apex');
    expect(welcome.style.display).toBe('none');
  });

  it('closing the last tab returns to the welcome screen', () => {
    const { tabs, tabbar, welcome } = makeHost();
    tabs.openTool('soql');
    (tabbar.querySelector('.tab .x') as HTMLButtonElement).click();
    expect(tabs.count()).toBe(0);
    expect(tabs.activeId()).toBeNull();
    expect(welcome.style.display).toBe('');
  });
});
