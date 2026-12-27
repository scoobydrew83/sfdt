import { ensureComponentStyles } from './ui-styles.js';

/**
 * Apex reserved words, lowercase and matched case-sensitively.
 *
 * Apex itself is case-insensitive, so `PUBLIC` is legal — but matching
 * case-insensitively would colour `Set<Id>`, `Date` and `Integer` as keywords
 * rather than types, and those are far more common in real code than shouted
 * keywords. Case-sensitive matching lets the uppercase-initial rule below claim
 * them instead, which is what a reader expects to see.
 */
export const APEX_KEYWORDS: ReadonlySet<string> = new Set([
  'abstract', 'after', 'and', 'as', 'asc', 'before', 'break', 'catch', 'class',
  'continue', 'delete', 'desc', 'do', 'else', 'enum', 'extends', 'final',
  'finally', 'for', 'from', 'get', 'global', 'if', 'implements', 'insert',
  'instanceof', 'interface', 'like', 'limit', 'merge', 'new', 'not', 'null',
  'on', 'or', 'override', 'private', 'protected', 'public', 'return', 'select',
  'set', 'sharing', 'static', 'super', 'switch', 'testmethod', 'this', 'throw',
  'transient', 'trigger', 'try', 'undelete', 'update', 'upsert', 'virtual',
  'void', 'when', 'where', 'while', 'with', 'without', 'true', 'false',
]);

/** SOQL/SOSL reserved words, for a query editor. Same matching rules. */
export const SOQL_KEYWORDS: ReadonlySet<string> = new Set([
  'and', 'asc', 'by', 'desc', 'find', 'from', 'group', 'having', 'in',
  'including', 'like', 'limit', 'not', 'null', 'nulls', 'offset', 'or',
  'order', 'returning', 'rollup', 'select', 'using', 'where', 'with',
]);

export type TokenClass = '' | 'k' | 't' | 's' | 'c' | 'n' | 'a';

export interface CodeToken {
  text: string;
  cls: TokenClass;
}

// GUARD(test: extension/test/code-editor.test.ts::keeps an unterminated string on its own line): an open quote would colour the rest of the file
const TOKEN_RE =
  /(\/\/[^\n]*|\/\*[\s\S]*?(?:\*\/|$))|('(?:[^'\\\n]|\\[\s\S])*'?)|(@[A-Za-z_]\w*)|(\b\d[\d._]*\b)|([A-Za-z_]\w*)/g;

// GUARD(test: extension/test/lib-guards.test.ts::shows a very large text without colours): typing in a large text would become slow
const MAX_HIGHLIGHT_CHARS = 40_000;

/**
 * Split source into coloured spans. Exported for tests: the classification
 * rules are the part worth pinning, and asserting on them directly beats
 * asserting on rendered DOM.
 */
export function tokenizeCode(
  src: string,
  keywords: ReadonlySet<string> = APEX_KEYWORDS,
): CodeToken[] {
  const out: CodeToken[] = [];
  let last = 0;
  TOKEN_RE.lastIndex = 0;
  for (let m = TOKEN_RE.exec(src); m; m = TOKEN_RE.exec(src)) {
    const text = m[0];
    if (!text) {
      TOKEN_RE.lastIndex++;
      continue;
    }
    if (m.index > last) out.push({ text: src.slice(last, m.index), cls: '' });

    let cls: TokenClass = '';
    if (m[1]) cls = 'c';
    else if (m[2]) cls = 's';
    else if (m[3]) cls = 'a';
    else if (m[4]) cls = 'n';
    else if (m[5]) {
      // GUARD(test: extension/test/code-editor.test.ts::treats CAPITALIZED words as types, not keywords): types and objects would be coloured as keywords
      const lower = text.toLowerCase();
      const uniformCase = text === lower || text === text.toUpperCase();
      cls = uniformCase && keywords.has(lower) ? 'k' : /^[A-Z]/.test(text) ? 't' : '';
    }

    out.push({ text, cls });
    last = m.index + text.length;
  }
  if (last < src.length) out.push({ text: src.slice(last), cls: '' });
  return out;
}

export interface CodeEditorOpts {
  /** Accessible name. The textarea has no visible label of its own. */
  ariaLabel: string;
  value?: string;
  placeholder?: string;
  keywords?: ReadonlySet<string>;
  doc?: Document;
}

export interface CodeEditor {
  /** Mount this. */
  root: HTMLElement;
  /** The real textarea — focus it, listen on it, read `.value` in a pinch. */
  input: HTMLTextAreaElement;
  getValue(): string;
  setValue(value: string): void;
  /** Re-render gutter + highlight. Call after mutating `input.value` directly. */
  refresh(): void;
}

export function createCodeEditor(opts: CodeEditorOpts): CodeEditor {
  const doc = opts.doc ?? document;
  const keywords = opts.keywords ?? APEX_KEYWORDS;
  ensureComponentStyles(doc);

  const root = doc.createElement('div');
  root.className = 'sfdt-editor';

  // GUARD(test: extension/test/code-editor.test.ts::gives the textarea an accessible name and hides the decorative layers): a screen reader would read the line numbers
  const gutter = doc.createElement('div');
  gutter.className = 'sfdt-editor-gutter';
  gutter.setAttribute('aria-hidden', 'true');

  const bodyEl = doc.createElement('div');
  bodyEl.className = 'sfdt-editor-body';

  const highlight = doc.createElement('pre');
  highlight.className = 'sfdt-editor-hl';
  highlight.setAttribute('aria-hidden', 'true');

  const input = doc.createElement('textarea');
  input.className = 'sfdt-editor-input';
  input.spellcheck = false;
  // GUARD(test: extension/test/code-editor.test.ts::does not soft-wrap — wrapping would desync the gutter): the gutter would not match wrapped lines
  input.setAttribute('wrap', 'off');
  input.setAttribute('autocapitalize', 'off');
  input.setAttribute('autocorrect', 'off');
  input.setAttribute('aria-label', opts.ariaLabel);
  if (opts.placeholder) input.placeholder = opts.placeholder;
  input.value = opts.value ?? '';

  bodyEl.appendChild(highlight);
  bodyEl.appendChild(input);
  root.appendChild(gutter);
  root.appendChild(bodyEl);

  function paint(): void {
    const src = input.value;

    const lineCount = src.split('\n').length;
    const nums: string[] = [];
    for (let i = 1; i <= lineCount; i++) nums.push(String(i));
    gutter.textContent = nums.join('\n');

    highlight.textContent = '';
    if (src.length > MAX_HIGHLIGHT_CHARS) {
      highlight.textContent = src;
    } else {
      for (const tok of tokenizeCode(src, keywords)) {
        if (!tok.cls) {
          highlight.appendChild(doc.createTextNode(tok.text));
          continue;
        }
        const span = doc.createElement('span');
        span.className = `sfdt-tok-${tok.cls}`;
        span.textContent = tok.text;
        highlight.appendChild(span);
      }
    }
    // GUARD(test: extension/test/code-editor.test.ts::renders the highlight layer with the same text as the textarea): a pre element drops the last line break
    highlight.appendChild(doc.createTextNode('\n'));
  }

  function sync(): void {
    highlight.scrollTop = input.scrollTop;
    highlight.scrollLeft = input.scrollLeft;
    gutter.scrollTop = input.scrollTop;
  }

  input.addEventListener('input', () => {
    paint();
    sync();
  });
  input.addEventListener('scroll', sync);

  paint();

  return {
    root,
    input,
    getValue: () => input.value,
    setValue(value: string) {
      input.value = value;
      paint();
      sync();
    },
    refresh() {
      paint();
      sync();
    },
  };
}
