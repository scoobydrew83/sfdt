// GUARD(test: extension/test/clipboard.test.ts::uses the passed window): the Workspace passes its own window

import { showToast } from './toast.js';

export interface CopyOpts {
  /** What was copied, for the success toast: "Copied 12 rows as CSV". */
  label?: string;
  doc?: Document;
  win?: Window;
}

/**
 * Write `text` to the clipboard and tell the user either way.
 *
 * Returns whether it succeeded, for the rare caller that needs to branch —
 * most should ignore it, because the toast is already the feedback.
 */
export async function copyToClipboard(text: string, opts: CopyOpts = {}): Promise<boolean> {
  const doc = opts.doc ?? document;
  const win = opts.win ?? window;
  try {
    await win.navigator.clipboard.writeText(text);
    showToast(opts.label ? `Copied ${opts.label}` : 'Copied to clipboard', {
      doc,
      kind: 'success',
    });
    return true;
  } catch {
    // GUARD(test: extension/test/clipboard.test.ts::does not surface the raw DOMException): the error text of the browser helps no user
    showToast(opts.label ? `Could not copy ${opts.label}` : 'Could not copy to clipboard', {
      doc,
      kind: 'error',
    });
    return false;
  }
}
