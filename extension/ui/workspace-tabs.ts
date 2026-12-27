import {
  setWorkspaceViewSink,
  presentAsModal,
  buildViewHead,
  type PresentOpts,
  type ViewHandle,
} from './present-view.js';

export interface WorkspaceTabsOptions {
  /** Container for the tab chips. */
  tabbar: HTMLElement;
  /** Container the tool panes mount into. */
  panes: HTMLElement;
  /** Shown when no tab is active; hidden while a tool is open. */
  welcome: HTMLElement;
  /**
   * Activate a tool (the registry's `dispatch(id, 'activate')`). While the returned
   * promise is open and no view was shown, the next tool waits, so a view always
   * lands in the tab of the tool that showed it.
   */
  dispatch: (id: string) => void | Promise<void>;
  /** Display label for a tool's tab chip. */
  labelFor: (id: string) => string;
  /** Document to build in (defaults to the global document). */
  doc?: Document;
}

export interface WorkspaceTabs {
  /** Open a tool — focus its tab if already open, else create and focus it. */
  openTool(id: string): void;
  /** Is a tab open for this tool? */
  has(id: string): boolean;
  /** The currently active tool id, or null (welcome). */
  activeId(): string | null;
  /** Number of open tabs. */
  count(): number;
}

interface Tab {
  pane: HTMLElement;
  chip: HTMLElement;
  onClose?: () => void;
}

export function createWorkspaceTabs(opts: WorkspaceTabsOptions): WorkspaceTabs {
  const doc = opts.doc ?? document;
  const tabs = new Map<string, Tab>();
  let active: string | null = null;
  let pending: { id: string; pane: HTMLElement; settled: boolean } | null = null;
  const waiting: string[] = [];

  function activate(id: string | null): void {
    active = id;
    opts.welcome.style.display = id === null ? '' : 'none';
    for (const [tid, t] of tabs) {
      t.pane.style.display = tid === id ? 'flex' : 'none';
      t.chip.classList.toggle('active', tid === id);
    }
  }

  function closeTab(id: string): void {
    const t = tabs.get(id);
    if (!t) return;
    tabs.delete(id);
    t.pane.remove();
    t.chip.remove();
    t.onClose?.();
    if (active === id) activate([...tabs.keys()].pop() ?? null);
  }

  function makeChip(label: string, id: string): HTMLElement {
    const chip = doc.createElement('div');
    chip.className = 'tab';
    const text = doc.createElement('span');
    text.textContent = label;
    const x = doc.createElement('button');
    x.className = 'x';
    x.setAttribute('aria-label', 'Close tab');
    x.textContent = '×';
    x.addEventListener('click', (e) => {
      e.stopPropagation();
      closeTab(id);
    });
    chip.append(text, x);
    chip.addEventListener('click', () => activate(id));
    return chip;
  }

  setWorkspaceViewSink((view: PresentOpts): ViewHandle => {
    if (!pending) {
      return presentAsModal(view);
    }
    const { pane, id: toolId } = pending;
    // GUARD(test: extension/test/workspace-tabs.test.ts::when the tool presents on a later microtask): some tools show their view only after an await
    pending = null;
    queueMicrotask(openNext);
    // GUARD(test: extension/test/workspace-tabs.test.ts::adds no pane head for a view that supplies neither): the tab already shows title and close button
    if (view.subtitle !== undefined || view.headerActions) {
      pane.appendChild(buildViewHead(view, view.doc ?? doc, { title: false }));
    }
    if (!view.body.style.flex) view.body.style.flex = '1';
    pane.appendChild(view.body);
    if (view.footer) pane.appendChild(view.footer);
    const chip = makeChip(opts.labelFor(toolId), toolId);
    opts.tabbar.appendChild(chip);
    tabs.set(toolId, { pane, chip, onClose: view.onClose });
    activate(toolId);
    return { close: () => closeTab(toolId), root: pane };
  });

  function openNext(): void {
    while (waiting.length > 0 && (!pending || pending.settled)) openTool(waiting.shift()!);
  }

  function openTool(id: string): void {
    if (pending && !pending.settled && !tabs.has(id)) {
      if (pending.id !== id && !waiting.includes(id)) waiting.push(id);
      return;
    }
    if (tabs.has(id)) {
      activate(id);
      return;
    }
    // GUARD(test: extension/test/ui-guards.test.ts::removes the empty pane of a tool that showed nothing): an empty pane would stay behind
    if (pending && !pending.pane.firstChild) pending.pane.remove();
    const pane = doc.createElement('div');
    pane.className = 'pane';
    pane.style.display = 'none';
    opts.panes.appendChild(pane);
    const slot = { id, pane, settled: false };
    pending = slot;
    const settle = () => {
      slot.settled = true;
      openNext();
    };
    const opening = opts.dispatch(id);
    if (opening) void opening.then(settle, settle);
    else slot.settled = true;
  }

  return {
    openTool,
    has: (id) => tabs.has(id),
    activeId: () => active,
    count: () => tabs.size,
  };
}
