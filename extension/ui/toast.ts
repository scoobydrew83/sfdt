import { getContentRoot } from './content-root.js';

const TOAST_CONTAINER_ID = 'sfdt-toast-container';
const TOAST_BASE_CLASS = 'sfdt-toast';

export type ToastKind = 'info' | 'success' | 'warning' | 'error';

export interface ToastOptions {
  kind?: ToastKind;
  durationMs?: number;
  doc?: Document;
}

function ensureContainer(doc: Document): HTMLElement {
  const mount = getContentRoot() ?? doc.body;
  const existing = mount.querySelector<HTMLElement>(`#${TOAST_CONTAINER_ID}`);
  if (existing) return existing;
  const container = doc.createElement('div');
  container.id = TOAST_CONTAINER_ID;
  // GUARD(test: extension/test/ui-guards.test.ts::puts a confirm dialog and a toast above an open modal): a toast would be hidden behind a modal
  container.style.cssText = [
    'position: fixed',
    'top: 20px',
    'right: 20px',
    'z-index: 100030',
    'display: flex',
    'flex-direction: column',
    'gap: 8px',
    'pointer-events: none',
  ].join('; ');
  mount.appendChild(container);
  return container;
}

const KIND_BACKGROUND: Record<ToastKind, string> = {
  info: 'var(--sfdt-color-brand)',
  success: 'var(--sfdt-color-success)',
  warning: 'var(--sfdt-color-warning)',
  error: 'var(--sfdt-color-error)',
};

export function showToast(message: string, options: ToastOptions = {}): () => void {
  const doc = options.doc ?? document;
  const kind = options.kind ?? 'info';
  const durationMs = options.durationMs ?? 3500;

  const container = ensureContainer(doc);
  const toast = doc.createElement('div');
  toast.className = `${TOAST_BASE_CLASS} ${TOAST_BASE_CLASS}--${kind}`;
  toast.setAttribute('role', 'status');
  toast.style.cssText = [
    'background: ' + KIND_BACKGROUND[kind],
    'color: var(--sfdt-color-on-accent)',
    'padding: 10px 14px',
    'border-radius: 4px',
    'box-shadow: var(--sfdt-shadow-2)',
    'font-family: system-ui, -apple-system, sans-serif',
    'font-size: 13px',
    'pointer-events: auto',
    'max-width: 360px',
    'word-break: break-word',
    // GUARD(test: extension/test/error-render-newlines.test.ts::every element assigned): the advice under an org error would run into it
    'white-space: pre-line',
  ].join('; ');
  toast.textContent = message;
  container.appendChild(toast);

  let dismissed = false;
  const dismiss = (): void => {
    if (dismissed) return;
    dismissed = true;
    if (toast.parentNode) toast.parentNode.removeChild(toast);
  };
  const timer = setTimeout(dismiss, durationMs);

  return () => {
    clearTimeout(timer);
    dismiss();
  };
}
