const FRAME_EVENTS: ReadonlySet<string> = new Set([
  'EXECUTION_STARTED',
  'EXECUTION_FINISHED',
  'CODE_UNIT_STARTED',
  'CODE_UNIT_FINISHED',
]);

const NOISE_EVENTS: ReadonlySet<string> = new Set([
  'HEAP_ALLOCATE',
  'HEAP_DEALLOCATE',
  'STATEMENT_EXECUTE',
]);

// GUARD(test: extension/test/apex-log-console.test.ts::falls back to plain text past the element-count cap): a very large log would make the page slow
export const MAX_TINTED_LINES = 5000;

/**
 * The `.sfdt-log-*` class for one raw log line, or `''` for no tint.
 *
 * Exported because the mapping is the part worth pinning: which events count as
 * noise is a judgement call, and a test asserting on it directly is clearer
 * than one asserting on rendered spans.
 */
export function classifyLogLine(line: string): string {
  const type = line.split('|')[1] ?? '';
  if (!type) return '';
  if (type === 'USER_DEBUG') return 'sfdt-log-debug';
  if (type === 'FATAL_ERROR' || type === 'EXCEPTION_THROWN') return 'sfdt-log-error';
  if (type.startsWith('LIMIT_USAGE') || type.startsWith('CUMULATIVE_LIMIT')) return 'sfdt-log-limit';
  if (FRAME_EVENTS.has(type)) return 'sfdt-log-frame';
  if (NOISE_EVENTS.has(type) || type.startsWith('VARIABLE_') || type.startsWith('SYSTEM_')) {
    return 'sfdt-log-noise';
  }
  return '';
}

/**
 * Render a raw log body into a `.sfdt-console` element, tinted by event type.
 *
 * DOM discipline (CLAUDE.md rule 1): createElement + textContent throughout. A
 * debug log contains arbitrary org data — record names, exception messages,
 * query text — so this is exactly the input an innerHTML path would be wrong
 * about.
 */
export function renderApexLogBody(
  pre: HTMLElement,
  text: string,
  doc: Document = pre.ownerDocument ?? document,
): void {
  pre.textContent = '';
  const lines = text.split('\n');
  if (lines.length > MAX_TINTED_LINES) {
    pre.textContent = text;
    return;
  }
  lines.forEach((line, i) => {
    // GUARD(test: extension/test/apex-log-console.test.ts::is lossless — textContent still equals the log): copying the log would lose its line breaks
    if (i) pre.appendChild(doc.createTextNode('\n'));
    const cls = classifyLogLine(line);
    if (!cls) {
      pre.appendChild(doc.createTextNode(line));
      return;
    }
    const el = doc.createElement('span');
    el.className = cls;
    el.textContent = line;
    pre.appendChild(el);
  });
}
