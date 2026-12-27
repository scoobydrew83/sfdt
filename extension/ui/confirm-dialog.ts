import { button } from '../lib/ui-controls.js';
import { ensureComponentStyles } from '../lib/ui-styles.js';
import { getContentRoot } from './content-root.js';

export interface ConfirmOpts {
  title: string;
  message: string;
  confirmLabel: string;
  /** Extra context under the message — the specific rows about to be destroyed. */
  details?: readonly string[];
  /**
   * Require the user to type this exact string before Confirm enables.
   * For an action that cannot be undone AND cannot be scoped down, a click is
   * too cheap. Omit for an ordinary confirm.
   */
  requireTyped?: string;
  /**
   * Glyph on the confirm button. Defaults to the bin, which is right for the
   * deletes this dialog was built for and wrong for a confirm that removes
   * nothing (deactivating a flow).
   */
  confirmIcon?: string;
  doc?: Document;
}

/**
 * CALLER CONTRACT — do not disable the control that opens this dialog.
 *
 * On close, focus is restored to whatever was focused when the dialog opened,
 * which is normally the button that opened it. A **disabled** element cannot
 * receive focus, so a caller that does
 *
 *     btn.disabled = true;
 *     await confirmDialog({ … });   // restore lands on <body>
 *
 * silently strands the keyboard user on `document.body`, and nothing in here
 * can fix it: `.focus()` on a disabled element is a no-op by specification, so
 * there is no version of this function that can restore focus to one. The fix
 * belongs at the call site — disable the trigger AFTER the dialog resolves, or
 * guard re-entrancy with a flag instead of `disabled`, which is what
 * features/soql-runner.ts's bulk delete does via its `onConfirmed` hook.
 *
 * Guarding re-entrancy with `disabled` during the dialog is redundant anyway:
 * this dialog is modal, mounts a full-viewport scrim over the trigger, and
 * traps Tab inside itself, so the trigger cannot be reached by mouse or
 * keyboard while it is open.
 *
 * `test/confirm-dialog.test.ts` pins both halves of this, so the next caller
 * learns it from a red test rather than from a code review.
 */
export function confirmDialog(opts: ConfirmOpts): Promise<boolean> {
  const doc = opts.doc ?? document;
  ensureComponentStyles(doc);

  return new Promise((resolve) => {
    const previouslyFocused = doc.activeElement as HTMLElement | null;

    const overlay = doc.createElement('div');
    overlay.className = 'sfdt-confirm-overlay';
    // GUARD(test: extension/test/ui-guards.test.ts::puts a confirm dialog and a toast above an open modal): the dialog can open above a modal
    overlay.style.cssText =
      'position: fixed; inset: 0; background: var(--sfdt-color-scrim); z-index: 100025; display: flex; align-items: center; justify-content: center;';

    const card = doc.createElement('div');
    card.className = 'sfdt-card sfdt-stack sfdt-confirm-card';
    card.setAttribute('role', 'dialog');
    card.setAttribute('aria-modal', 'true');
    const titleId = `sfdt-confirm-title-${Math.random().toString(36).slice(2)}`;
    card.setAttribute('aria-labelledby', titleId);

    const title = doc.createElement('h2');
    title.id = titleId;
    title.textContent = opts.title;

    const msg = doc.createElement('p');
    // GUARD(test: extension/test/error-render-newlines.test.ts::every element assigned an error message declares a white-space rule): the message can have several lines
    msg.className = 'sfdt-muted sfdt-msg';
    msg.textContent = opts.message;

    card.append(title, msg);

    if (opts.details?.length) {
      const list = doc.createElement('ul');
      list.className = 'sfdt-muted';
      for (const line of opts.details) {
        const li = doc.createElement('li');
        li.textContent = line;
        list.appendChild(li);
      }
      card.appendChild(list);
    }

    const confirmBtn = button({
      label: opts.confirmLabel,
      iconName: opts.confirmIcon ?? 'trash',
      variant: 'danger',
      doc,
    });

    let typedInput: HTMLInputElement | null = null;
    if (opts.requireTyped) {
      const word = opts.requireTyped;
      typedInput = doc.createElement('input');
      typedInput.className = 'sfdt-field';
      typedInput.type = 'text';
      typedInput.placeholder = word;
      typedInput.autocomplete = 'off';
      typedInput.setAttribute('aria-label', `Type ${word} to confirm`);
      confirmBtn.disabled = true;
      typedInput.addEventListener('input', () => {
        confirmBtn.disabled = typedInput!.value.trim() !== word;
      });
      typedInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && !confirmBtn.disabled) cleanup(true);
      });
      card.appendChild(typedInput);
    }

    const cancelBtn = button({ label: 'Cancel', doc });
    const footer = doc.createElement('div');
    footer.className = 'sfdt-row';
    footer.append(cancelBtn, confirmBtn);
    card.appendChild(footer);

    const onKeydown = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return;
      // GUARD(test: extension/test/confirm-dialog.test.ts::answers only the TOPMOST dialog): one Escape would answer two dialogs
      const peers = overlay.parentNode?.querySelectorAll('.sfdt-confirm-overlay');
      if (peers?.length && peers[peers.length - 1] !== overlay) return;
      e.preventDefault();
      // GUARD(test: extension/test/confirm-dialog.test.ts::consumes the Escape it handles, so the modal underneath does not also close): the modal below would close too
      e.stopPropagation();
      e.stopImmediatePropagation();
      // GUARD(test: extension/test/confirm-dialog.test.ts::cancels, and can never confirm): Escape must never delete
      cleanup(false);
    };
    // GUARD(test: extension/test/confirm-dialog.test.ts::consumes the Escape it handles, so the modal underneath does not also close): a page widget can stop the key
    doc.addEventListener('keydown', onKeydown, true);

    // GUARD(test: extension/test/confirm-dialog.test.ts::cycles Tab back into the card rather than out to the page behind it): Tab would reach the page behind the dialog
    card.addEventListener('keydown', (e) => {
      if (e.key !== 'Tab') return;
      const focusables = Array.from(
        card.querySelectorAll<HTMLElement>('button:not([disabled]), input:not([disabled])'),
      );
      if (focusables.length === 0) return;
      const first = focusables[0]!;
      const last = focusables[focusables.length - 1]!;
      if (e.shiftKey && doc.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && doc.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    });

    function cleanup(result: boolean): void {
      doc.removeEventListener('keydown', onKeydown, true);
      overlay.remove();
      previouslyFocused?.focus?.();
      resolve(result);
    }

    cancelBtn.addEventListener('click', () => cleanup(false));
    confirmBtn.addEventListener('click', () => {
      if (!confirmBtn.disabled) cleanup(true);
    });
    overlay.addEventListener('click', (e) => {
      if (e.target === overlay) cleanup(false);
    });

    overlay.appendChild(card);
    (getContentRoot() ?? doc.body).appendChild(overlay);
    // GUARD(test: extension/test/confirm-dialog.test.ts::opens with focus on the SAFE control): a stray Enter would delete
    (typedInput ?? cancelBtn).focus();
  });
}
