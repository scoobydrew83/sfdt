import { getContentRoot } from './content-root.js';
import { icon } from '../lib/icons.js';
import { ensureComponentStyles } from '../lib/ui-styles.js';

export interface PresentOpts {
  /** Title shown in the modal header (page) or the tab chip (workspace). */
  title: string;
  /** The feature's content. It owns its own padding/scroll (flex:1 expected). */
  body: HTMLElement;
  /** Optional action bar pinned below the body. */
  footer?: HTMLElement;
  /** Called when the view is closed (modal dismissed or tab closed). */
  onClose?: () => void;
  /**
   * Veto hook for the *dismissal* paths — Escape and the backdrop click.
   *
   * A surface holding unsaved user input must not click-outside-dismiss
   * (CONVENTIONS.md item 2), and only the feature knows whether it is dirty.
   * Return false to keep the view open. It deliberately does NOT gate
   * `handle.close()`: a feature closing itself has already decided, and routing
   * that through a confirm would double-prompt.
   */
  confirmClose?: () => boolean;
  /** Modal card width (page mode only). Default 860px. */
  width?: string;
  /** Document to build in (defaults to the global document). */
  doc?: Document;
  /** Leading glyph name (lib/icons.ts). Omitted → no glyph, as before. */
  iconName?: string;
  /**
   * Context line under the title — what this view is currently showing
   * ("Account › 001aj…"), as opposed to what the tool is. Rendered in BOTH
   * presentations: in the workspace the tab chip carries the title but nothing
   * carries the record, so without this it would simply be lost.
   */
  subtitle?: string | HTMLElement;
  /** Controls that belong to the view's identity, placed before the ×. */
  headerActions?: HTMLElement;
}

/**
 * The header shared by both presentations. In a modal it carries glyph, title,
 * subtitle, actions and ×; in a workspace pane the tab chip already supplies
 * the title and the × , so only the subtitle and actions are rendered — and if
 * there are neither, the caller skips the header entirely.
 *
 * One builder rather than two because the drift it prevents is exactly the kind
 * this design system exists to stop: a feature's header looking like a
 * different product depending on which surface opened it.
 */
export function buildViewHead(
  opts: PresentOpts,
  doc: Document,
  parts: { title: boolean; close?: () => void },
): HTMLElement {
  const head = doc.createElement('div');
  head.className = 'sfdt-panel-head';

  if (parts.title && opts.iconName) {
    const glyph = doc.createElement('span');
    glyph.className = 'sfdt-glyph';
    glyph.appendChild(icon(opts.iconName, 20, doc));
    head.appendChild(glyph);
  }

  const titles = doc.createElement('div');
  titles.className = 'sfdt-panel-titles';
  if (parts.title) {
    // GUARD(test: extension/test/present-view.test.ts::names the dialog for assistive tech): features put their own h2 in the body
    const label = doc.createElement('span');
    label.className = 'sfdt-panel-title';
    label.textContent = opts.title;
    titles.appendChild(label);
  }
  if (opts.subtitle !== undefined) {
    const sub = doc.createElement('div');
    sub.className = 'sfdt-panel-sub';
    if (typeof opts.subtitle === 'string') {
      const t = doc.createElement('span');
      t.textContent = opts.subtitle;
      sub.appendChild(t);
    } else {
      sub.appendChild(opts.subtitle);
    }
    titles.appendChild(sub);
  }
  head.appendChild(titles);

  const actions = doc.createElement('div');
  actions.className = 'sfdt-panel-actions';
  if (opts.headerActions) actions.appendChild(opts.headerActions);
  if (parts.close) {
    const closeBtn = doc.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'sfdt-btn sfdt-ghost';
    closeBtn.setAttribute('aria-label', 'Close');
    closeBtn.appendChild(icon('close', 18, doc));
    closeBtn.addEventListener('click', parts.close);
    actions.appendChild(closeBtn);
  }
  if (actions.firstChild) head.appendChild(actions);

  return head;
}

export interface ViewHandle {
  /** Close the view (remove the modal, or close the workspace tab). */
  close(): void;
  /** The element the body/footer were mounted into (card in page, pane in workspace). */
  root: HTMLElement;
}

export type ViewSink = (opts: PresentOpts) => ViewHandle;

let workspaceSink: ViewSink | null = null;

/** The Workspace registers a sink so features render into tab panes, not modals. */
export function setWorkspaceViewSink(sink: ViewSink | null): void {
  workspaceSink = sink;
}

/** True when running inside the Workspace tab (a sink is registered). */
export function inWorkspace(): boolean {
  return workspaceSink !== null;
}

/** Present a feature view — workspace tab pane if available, else a modal. */
export function presentView(opts: PresentOpts): ViewHandle {
  if (workspaceSink) return workspaceSink(opts);
  return presentAsModal(opts);
}

/** Build the classic centered modal overlay. Exported for the page context and tests. */
export function presentAsModal(opts: PresentOpts): ViewHandle {
  const doc = opts.doc ?? document;
  ensureComponentStyles(doc);

  const card = doc.createElement('div');
  card.className = 'sfdt-card';
  card.setAttribute('role', 'dialog');
  card.setAttribute('aria-modal', 'true');
  card.setAttribute('aria-label', opts.title);
  card.style.cssText = `width: ${opts.width ?? '860px'}; max-width: 95vw; max-height: 90vh; display: flex; flex-direction: column; overflow: hidden;`;

  let overlay: HTMLDivElement | null = doc.createElement('div');
  overlay.className = 'sfdt-view-overlay';
  overlay.style.cssText =
    'position: fixed; inset: 0; background: var(--sfdt-color-scrim); z-index: 100020; display: flex; align-items: center; justify-content: center; font-family: var(--sfdt-font-sans, system-ui, sans-serif);';

  const returnFocusTo = doc.activeElement as HTMLElement | null;
  let onKey: ((e: KeyboardEvent) => void) | null = null;

  const close = (): void => {
    if (!overlay) return;
    overlay.remove();
    overlay = null;
    if (onKey) {
      doc.removeEventListener('keydown', onKey);
      onKey = null;
    }
    if (returnFocusTo && typeof returnFocusTo.focus === 'function') returnFocusTo.focus();
    opts.onClose?.();
  };
  const dismiss = (): void => {
    if (opts.confirmClose && opts.confirmClose() === false) return;
    close();
  };
  overlay.addEventListener('click', (e) => {
    if (e.target === overlay) dismiss();
  });

  // GUARD(test: extension/test/ui-guards.test.ts::closes only the menu when Escape is pressed in a menu above a modal): Escape in an open menu would close the view
  onKey = (e: KeyboardEvent) => {
    if (e.key !== 'Escape' || !overlay) return;
    // GUARD(test: extension/test/present-view.test.ts::Escape closes ONLY the topmost): one Escape would close every stacked view
    const siblings = overlay.parentNode?.querySelectorAll('.sfdt-view-overlay');
    if (siblings?.length && siblings[siblings.length - 1] !== overlay) return;
    dismiss();
  };
  doc.addEventListener('keydown', onKey);

  card.addEventListener(
    'keydown',
    (e) => {
      if (e.key !== 'Tab' || !overlay) return;
      // GUARD(test: extension/test/present-view.test.ts::only the topmost modal traps — a stacked dialog owns the keyboard): the lower view would move the focus
      const siblings = overlay.parentNode?.querySelectorAll('.sfdt-view-overlay');
      if (siblings?.length && siblings[siblings.length - 1] !== overlay) return;
      const focusables = card.querySelectorAll<HTMLElement>(
        'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
      );
      if (focusables.length === 0) return;
      const first = focusables[0]!;
      const last = focusables[focusables.length - 1]!;
      const activeEl = doc.activeElement;
      if (e.shiftKey && activeEl === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && activeEl === last) {
        e.preventDefault();
        first.focus();
      }
    },
    true,
  );

  card.append(buildViewHead(opts, doc, { title: true, close }), opts.body);
  if (opts.footer) card.append(opts.footer);
  overlay.appendChild(card);
  (getContentRoot() ?? doc.body).appendChild(overlay);

  return { close, root: card };
}
