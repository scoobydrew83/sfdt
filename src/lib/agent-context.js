/**
 * Agent context generated from sfdt's command catalog (G14).
 *
 * Everything here is derived from `generated/commands.json` (built by
 * tools/generate-catalogs.mjs, never hand-edited), so the AGENTS.md section,
 * llms.txt and the toolset skills follow the CLI as it changes:
 *
 * - one skill per MCP toolset (the MCP tools grouped by docs category), each
 *   driving the same capabilities through `sfdt <command> --json` in the shell,
 *   for agents that have skills but no MCP;
 * - a command table for AGENTS.md;
 * - an llms.txt index of the project's agent context.
 *
 * Pure renderers plus one catalog loader; the export writes the files.
 */
import fs from 'fs-extra';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// Package asset: resolved from this file, never from the working directory.
export const COMMAND_CATALOG = path.resolve(__dirname, '..', '..', 'generated', 'commands.json');

export const TOOLSET_PREFIX = 'sfdt-toolset-';

export const MANAGED_BEGIN = '<!-- sfdt:begin -->';
export const MANAGED_END = '<!-- sfdt:end -->';

/** The file's sfdt markers cannot be paired safely; nothing was written. */
export class ManagedBlockError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ManagedBlockError';
  }
}

const BOM = '\uFEFF';

// A marker on a line of its own: up to three spaces before it, spaces or tabs after.
const MARKER = /^ {0,3}<!-- sfdt:(begin|end) -->[ \t]*$/;

// A carriage return with no line feed after it. CommonMark ends a line
// there; many tools, and this reader's plain reading, do not.
const LONE_CR = /\r(?!\n)/;
// Characters an editor may draw as a line break although Markdown does not
// end a line there: VT, FF, NEL, U+2028, U+2029.
const ODD_BREAK = /[\u000B\u000C\u0085\u2028\u2029]/;
// Characters that draw nothing: controls, soft hyphen, zero-width and
// direction marks, word joiner, variation selectors, interlinear annotation
// marks, tag characters, a byte order mark that is not the first character of
// the file.
const INVISIBLE =
  /[\u0000-\u0008\u000E-\u001F\u007F-\u0084\u0086-\u009F\u00AD\u034F\u061C\u115F\u1160\u17B4\u17B5\u180B-\u180F\u200B-\u200F\u202A-\u202E\u2060-\u206F\u3164\uFE00-\uFE0F\uFEFF\uFFA0\uFFF9-\uFFFB]|\uDB40[\uDC00-\uDDEF]/g;
// Characters that draw as blank space but are not the ASCII space Markdown
// indents with: the Unicode spaces and the braille blank (U+2800).
const WIDE_SPACE = /[\u00A0\u1680\u2000-\u200A\u202F\u205F\u2800\u3000]/g;

// --- Markdown block structure ------------------------------------------------
//
// Which lines of a Markdown file are inside a fenced code block depends on the
// blocks around them: a fence may open after a list marker ("- ```md") or a
// block quote marker, a tab counts up to the next multiple of four columns, a
// fence inside a list item ends where the item ends, and an indented "```" is
// no fence at all. The reader below follows the CommonMark spec (0.31.2) for
// the blocks that decide this: block quotes, list items, fenced and indented
// code, HTML blocks, paragraphs with their lazy continuation lines, headings
// and thematic breaks. It keeps no text and builds no tree; it only says, line
// by line, whether the line belongs to a fenced code block. Tables, footnotes
// and other extensions are not read.

const isSpaceOrTab = (ch) => ch === ' ' || ch === '\t';
const THEMATIC_BREAK = /^(?:(?:\*[ \t]*){3,}|(?:-[ \t]*){3,}|(?:_[ \t]*){3,})$/;
const ATX_HEADING = /^#{1,6}(?:[ \t]|$)/;
const SETEXT_UNDERLINE = /^(?:=+|-+)[ \t]*$/;
// A backtick fence cannot have a backtick in its info string; the `s` flag
// lets the info string hold any character, U+2028 included.
const FENCE_OPEN = /^(?:(`{3,})(?!.*`)|(~{3,}))/s;
const FENCE_CLOSE = /^(`{3,}|~{3,})[ \t]*$/;
const LIST_MARKER = /^(?:[-+*]|(\d{1,9})[.)])/;
// The start conditions of the seven kinds of HTML block, and the end
// conditions of the first five (kinds 6 and 7 end at a blank line).
const BLOCK_TAGS =
  'address|article|aside|base|basefont|blockquote|body|caption|center|col|colgroup|dd|details|dialog|dir|div|dl|dt|' +
  'fieldset|figcaption|figure|footer|form|frame|frameset|h[1-6]|head|header|hr|html|iframe|legend|li|link|main|menu|' +
  'menuitem|nav|noframes|ol|optgroup|option|p|param|search|section|summary|table|tbody|td|tfoot|th|thead|title|tr|track|ul';
const ATTRIBUTE = '[ \\t]+[A-Za-z_:][\\w.:-]*(?:[ \\t]*=[ \\t]*(?:[^ \\t"\'=<>`]+|\'[^\']*\'|"[^"]*"))?';
const HTML_OPEN = [
  /^<(?:pre|script|style|textarea)(?:[ \t>]|$)/i,
  /^<!--/,
  /^<\?/,
  /^<![A-Za-z]/,
  /^<!\[CDATA\[/,
  new RegExp(`^</?(?:${BLOCK_TAGS})(?:[ \\t]|/?>|$)`, 'i'),
  new RegExp(`^(?:<[A-Za-z][A-Za-z0-9-]*(?:${ATTRIBUTE})*[ \\t]*/?>|</[A-Za-z][A-Za-z0-9-]*[ \\t]*>)[ \\t]*$`),
];
const HTML_CLOSE = [/<\/(?:pre|script|style|textarea)>/i, /-->/, /\?>/, />/, /\]\]>/];

/** The kind of HTML block (1 to 7) the text starts, or 0. */
function htmlBlockKind(rest) {
  if (rest[0] !== '<') return 0;
  return HTML_OPEN.findIndex((re) => re.test(rest)) + 1;
}

/**
 * A position in a line, counted in characters (`offset`) and in columns
 * (`column`), where a tab runs to the next multiple of four. A tab may be
 * taken in part: "- " uses one column of the tab in "-\tx".
 */
function lineCursor(line) {
  const cur = { offset: 0, column: 0 };
  /** The white space ahead: its width in columns and where it ends. */
  cur.indent = () => {
    let at = cur.offset;
    let column = cur.column;
    for (; ; at++) {
      if (line[at] === ' ') column++;
      else if (line[at] === '\t') column += 4 - (column % 4);
      else break;
    }
    return { width: column - cur.column, at, column, blank: at >= line.length };
  };
  /** Move to the end of the white space `indent()` measured. */
  cur.skip = (indent) => {
    cur.offset = indent.at;
    cur.column = indent.column;
  };
  /** Move over `count` characters, or over `count` columns of white space. */
  cur.advance = (count, columns = false) => {
    while (count > 0 && cur.offset < line.length) {
      if (line[cur.offset] !== '\t') {
        cur.offset++;
        cur.column++;
        count--;
        continue;
      }
      const toTabStop = 4 - (cur.column % 4);
      if (columns && toTabStop > count) {
        cur.column += count; // part of the tab: stay on it
        return;
      }
      cur.column += toTabStop;
      cur.offset++;
      count -= columns ? toTabStop : 1;
    }
  };
  /** Move over one column of white space, if there is one (after ">" or a list marker). */
  cur.oneSpace = () => {
    if (isSpaceOrTab(line[cur.offset])) cur.advance(1, true);
  };
  return cur;
}

/**
 * Read a Markdown file line by line and say which lines are fenced code.
 *
 * Three points are not certain, because renderers differ or because this
 * reader does not work them out; each can be turned the other way so that a
 * caller can see whether it matters (readMarkers):
 *
 * - `htmlBlocks: false` ends every HTML block on its first line. In
 *   CommonMark the lines after `<div>` are HTML up to a blank line, so a
 *   "```" among them opens no fence; previews that draw one exist.
 * - `setextText: true` reads "===" (or "-", "--") under a paragraph that
 *   starts with "[" as text. It is a heading underline unless the paragraph
 *   is made of link reference definitions only, which this reader does not
 *   parse.
 * - `likeMicromark: true` follows micromark, the parser behind many Markdown
 *   tools, in two places where it departs from the spec and from cmark. A
 *   list item that is empty, or numbered other than 1, may not interrupt a
 *   paragraph; micromark also keeps it from starting right after indented
 *   code, and inside a block quote or list item that itself interrupts one of
 *   the two. And a tag alone on its line (HTML block kind 7) may not
 *   interrupt a paragraph; micromark lets it, on a line that would otherwise
 *   continue the paragraph from outside its block quote or list item, and
 *   keeps the HTML block inside that block quote or list item.
 *
 * `doubts` names the first line where each of these came up.
 */
function blockReader({ htmlBlocks = true, setextText = false, likeMicromark = false } = {}) {
  const containers = []; // open block quotes and list items, outermost first
  // The open leaf block inside them: a paragraph, a fenced code block, an
  // HTML block, or indented code (which runs on over blank lines).
  let leaf = null;
  const doubts = { html: null, setext: null, parser: null };
  // The last line read is inside a <pre>, <script>, <style> or <textarea>
  // block, a comment, a processing instruction, a declaration or CDATA that
  // started on a line above it.
  let raw = false;
  const touch = () => {
    if (containers.length) containers[containers.length - 1].empty = false;
  };

  /** @returns {boolean} the line is part of a fenced code block (its fences included). */
  const read = (line, lineNo) => {
    const cur = lineCursor(line);
    raw = false;

    // 1. The open containers this line continues.
    let matched = 0;
    for (; matched < containers.length; matched++) {
      const c = containers[matched];
      const indent = cur.indent();
      if (c.quote) {
        if (indent.width > 3 || line[indent.at] !== '>') break;
        cur.skip(indent);
        cur.advance(1);
        cur.oneSpace();
      } else if (indent.blank) {
        if (c.empty) break; // a list item can begin with at most one blank line
        cur.skip(indent);
      } else if (indent.width >= c.width) cur.advance(c.width, true);
      else break;
    }
    const allMatched = matched === containers.length;
    let indent = cur.indent();

    // 2. A fenced code block or an HTML block takes the line as it is.
    if (allMatched && leaf?.type === 'fence') {
      const close = indent.width <= 3 ? FENCE_CLOSE.exec(line.slice(indent.at)) : null;
      if (close && close[1][0] === leaf.char && close[1].length >= leaf.length) leaf = null;
      return true;
    }
    if (allMatched && leaf?.type === 'html' && !(indent.blank && leaf.kind >= 6)) {
      raw = leaf.kind <= 5;
      if (leaf.kind <= 5 && HTML_CLOSE[leaf.kind - 1].test(line.slice(cur.offset))) leaf = null;
      doubts.html ??= leaf?.line ?? lineNo;
      return false;
    }
    if (indent.blank) {
      // A blank line ends a paragraph, an HTML block of kind 6 or 7, and the
      // containers it does not continue.
      containers.length = matched;
      if (!(allMatched && leaf?.type === 'code')) leaf = null;
      return false;
    }

    // 3. New blocks. The first one closes what the line did not continue,
    // and the open paragraph in any case (`close`).
    const paragraph = leaf?.type === 'paragraph'; // an open paragraph, continued or not
    // What micromark takes for "interrupting", for the whole line (likeMicromark).
    const interrupting = allMatched && (paragraph || leaf?.type === 'code');
    let closed = false;
    const close = () => {
      if (!closed) {
        containers.length = matched;
        leaf = null;
        closed = true;
      }
      touch(); // every caller adds a block to the innermost container
    };
    for (;;) {
      indent = cur.indent();
      if (indent.blank) return false; // nothing after a container marker
      const lazy = paragraph && !closed; // the line may still continue the paragraph
      if (indent.width >= 4) {
        if (lazy) break; // indented code cannot interrupt a paragraph
        close();
        leaf = { type: 'code' };
        return false; // indented code: not a fence, and no block starts in it
      }
      const rest = line.slice(indent.at);
      if (rest[0] === '>') {
        close();
        cur.skip(indent);
        cur.advance(1);
        cur.oneSpace();
        containers.push({ quote: true });
        continue;
      }
      if (ATX_HEADING.test(rest)) {
        close();
        return false;
      }
      const fence = FENCE_OPEN.exec(rest);
      if (fence) {
        close();
        const run = fence[1] ?? fence[2];
        leaf = { type: 'fence', char: run[0], length: run.length, line: lineNo, top: containers.length === 0 };
        return true;
      }
      const kind = htmlBlockKind(rest);
      // Kind 7 (any other tag alone on its line) cannot interrupt a paragraph.
      if (kind === 7 && lazy && !allMatched) {
        doubts.parser ??= lineNo;
        if (likeMicromark) {
          // micromark starts the HTML block where the paragraph is, inside
          // the containers this line did not continue.
          leaf = htmlBlocks ? { type: 'html', kind, line: lineNo } : null;
          return false;
        }
      }
      if (kind && (kind < 7 || !lazy)) {
        close();
        const ends = kind <= 5 ? HTML_CLOSE[kind - 1].test(rest) : false;
        if (htmlBlocks && !ends) leaf = { type: 'html', kind, line: lineNo, top: containers.length === 0 };
        return false;
      }
      // Only a paragraph this line continues in its own container can be underlined.
      if (lazy && allMatched && SETEXT_UNDERLINE.test(rest)) {
        const doubtful = leaf.bracket && !THEMATIC_BREAK.test(rest);
        if (doubtful) doubts.setext ??= lineNo;
        if (doubtful && setextText) break;
        leaf = null; // a heading (or, for "---", a thematic break all the same)
        return false;
      }
      if (THEMATIC_BREAK.test(rest)) {
        close();
        return false;
      }
      const marker = LIST_MARKER.exec(rest);
      if (marker && (rest.length === marker[0].length || isSpaceOrTab(rest[marker[0].length]))) {
        const blankItem = !/[^ \t]/.test(rest.slice(marker[0].length));
        // To interrupt a paragraph a list item must have text and, if numbered, start at 1.
        const weak = blankItem || (marker[1] !== undefined && Number(marker[1]) !== 1);
        const interrupts = lazy && allMatched;
        if (weak && interrupting && !interrupts) doubts.parser ??= lineNo;
        if (!(weak && (interrupts || (likeMicromark && interrupting)))) {
          close();
          cur.skip(indent);
          cur.advance(marker[0].length);
          const space = cur.indent();
          let padding = space.width;
          if (blankItem || space.width > 4) {
            // Five columns or more after the marker: one belongs to it, the rest is indented code.
            padding = 1;
            cur.oneSpace();
          } else cur.skip(space);
          containers.push({ quote: false, width: indent.width + marker[0].length + padding, empty: true });
          continue;
        }
      }
      break;
    }

    // 4. Text: more of the open paragraph (also from outside its containers,
    // a lazy continuation line), or a new paragraph.
    if (paragraph && !closed) return false;
    close();
    leaf = { type: 'paragraph', bracket: line[indent.at] === '[' };
    return false;
  };

  return {
    read,
    doubts,
    /** Was the line just read inside a <pre>-like block or a comment that started above it? */
    raw: () => raw,
    /** The line of a fenced code block still open, outside every list item and block quote. */
    openFence: () => (leaf?.type === 'fence' && leaf.top ? leaf.line : null),
    /** The same for a <pre>, <script>, <style> or <textarea> block, a comment and the like. */
    openRaw: () => (leaf?.type === 'html' && leaf.kind <= 5 && leaf.top ? leaf.line : null),
  };
}

// Anything that shows a fence in the raw text: white space, block quote and
// list markers in any order, then ``` or ~~~.
const FENCE_LOOK = /^(?:[ \t]|>|(?:[-+*]|\d{1,9}[.)])(?=[ \t]))*(`{3,}|~{3,})(.*)$/s;

/**
 * The same interface as blockReader, reading the file the way it looks: every
 * line that shows a fence opens or closes one, whatever it is nested in and
 * however far it is indented. This is not Markdown; it is what a person, or a
 * loose renderer, may take the file for.
 */
function looseReader() {
  let fence = null;
  return {
    read(line, lineNo) {
      const f = FENCE_LOOK.exec(line);
      if (!fence) {
        if (f) fence = { char: f[1][0], length: f[1].length, line: lineNo };
        return f !== null;
      }
      if (f && f[1][0] === fence.char && f[1].length >= fence.length && /^[ \t]*$/.test(f[2])) fence = null;
      return true;
    },
    doubts: { html: null, setext: null, parser: null },
    raw: () => false,
    openFence: () => fence?.line ?? null,
    openRaw: () => null,
  };
}

/**
 * Find the sfdt markers that stand alone on a line outside code fences.
 * A marker inside a fence (at the top level, in a list item or in a block
 * quote), indented as code, or quoted within a sentence is text, not a
 * marker. A byte order mark at the start of the file is not part of line 1.
 *
 * The plain reading follows Markdown: a line ends at LF or CRLF, and only the
 * ASCII space and the tab indent. `crBreaks` also ends a line at a lone
 * carriage return and `oddBreaks` at the characters of ODD_BREAK; `hidden` drops invisible characters and reads wide
 * spaces as spaces before a line is classified. They show the file as an
 * editor may draw it. `htmlBlocks`, `setextText` and `likeMicromark` turn the
 * uncertain points of blockReader the other way, and `loose` reads fences by their
 * looks alone (see readMarkers).
 *
 * @returns {{ markers: Array<{ kind: 'begin'|'end', start: number, end: number, line: number, raw: boolean }>, openFence: number|null, fenced: number[], doubts: { html: number|null, setext: number|null, parser: number|null } }}
 *   `start`/`end` are offsets of the marker line, without its line ending,
 *   and `raw` says it stands inside a <pre>, <script>, <style> or <textarea>
 *   block or a comment that started on a line above; `openFence` is the line of a fence that never closes (for the Markdown
 *   reading: one outside every list item and block quote, where an appended
 *   block would land in it), `openRaw` the same for a <pre>, <script>,
 *   <style> or <textarea> block or a comment; `fenced` lists the lines inside fences.
 *
 * Exported for the tests that compare the Markdown reading with a CommonMark
 * parser; everything else goes through mergeManagedBlock.
 */
export function findMarkers(
  text,
  { crBreaks = false, oddBreaks = false, hidden = false, htmlBlocks = true, setextText = false, likeMicromark = false, loose = false } = {},
) {
  const markers = [];
  const fenced = [];
  const eol = new RegExp(`\\r?\\n${crBreaks ? '|\\r' : ''}${oddBreaks ? `|${ODD_BREAK.source}` : ''}`, 'g');
  const blocks = loose ? looseReader() : blockReader({ htmlBlocks, setextText, likeMicromark });
  let lineNo = 0;
  let start = text.startsWith(BOM) ? BOM.length : 0;
  for (;;) {
    eol.lastIndex = start;
    const brk = eol.exec(text);
    const end = brk ? brk.index : text.length;
    lineNo++;
    let line = text.slice(start, end);
    if (hidden) line = line.replace(INVISIBLE, '').replace(WIDE_SPACE, ' ');

    if (blocks.read(line, lineNo)) fenced.push(lineNo);
    else {
      const m = line.match(MARKER);
      if (m) markers.push({ kind: m[1], start, end, line: lineNo, raw: blocks.raw() });
    }
    if (!brk) break;
    start = eol.lastIndex;
  }
  return { markers, openFence: blocks.openFence(), openRaw: blocks.openRaw(), fenced, doubts: blocks.doubts };
}

/**
 * The markers of `text`, read as Markdown, after checking that no other way of
 * reading the file shows different ones.
 *
 * A lone CR, U+2028 or a form feed looks like a line break in some editors; a
 * zero-width space, a no-break space or a braille blank in front of a fence or
 * a marker cannot be seen at all. Either can make a fence that shows a marker
 * read as plain text here, so that two markers the person sees as examples
 * pair up around their own text. The same goes for the points where
 * renderers, or this reader, may differ on what a fence is: a fence inside an
 * HTML block, a paragraph that may be a link reference definition, a line
 * that parsers disagree on (see blockReader), and any fence whose reach depends on the list items, block
 * quotes and indentation around it: a "```" that Markdown reads as indented
 * code, or a fence that Markdown ends with its list item, still looks like a
 * fence. Where any of these is present the file is read again each other way,
 * alone and together; if any reading finds other markers than the plain one,
 * or an unclosed fence where a block would be appended, the file is refused.
 * Nothing is guessed, nothing deleted.
 */
function readMarkers(text, file) {
  const plain = findMarkers(text);
  const shown = plain.markers.find((m) => m.raw);
  if (shown) {
    // HTML's own ways of showing text as it is, or of hiding it. Markdown has
    // the marker there as HTML, not as code, so nothing says whether it is an
    // example or was commented out.
    throw new ManagedBlockError(
      `${file}:${shown.line} has an sfdt marker inside a <pre>, <script>, <style> or <textarea> block or an HTML comment that starts on ` +
        'a line above it, where it may be an example or commented out. sfdt cannot tell, so the sfdt block cannot be placed safely. ' +
        `Move the markers (${MANAGED_BEGIN}, ${MANAGED_END}) out of that block, or show them in a code fence, then export again. ` +
        'Nothing was written.',
    );
  }
  const body = text.startsWith(BOM) ? text.slice(BOM.length) : text;
  const loneCr = body.search(LONE_CR);
  const oddBreak = body.search(ODD_BREAK);
  const hiddenAt = body.search(new RegExp(`${INVISIBLE.source}|${WIDE_SPACE.source}`));
  // Each way the file may be read differently, with the options that read it so.
  const turns = [];
  if (loneCr !== -1) turns.push({ crBreaks: true });
  if (oddBreak !== -1) turns.push({ oddBreaks: true });
  if (hiddenAt !== -1) turns.push({ hidden: true });
  if (plain.doubts.html !== null) turns.push({ htmlBlocks: false });
  if (plain.doubts.setext !== null) turns.push({ setextText: true });
  if (plain.doubts.parser !== null) turns.push({ likeMicromark: true });
  if (/`{3}|~{3}/.test(body)) turns.push({ loose: true });
  if (!turns.length) return plain;

  const key = (r) => r.markers.map((m) => `${m.kind}@${m.start}-${m.end}`).join(',');
  // Every combination of the turns, the single ones first.
  const subsets = Array.from({ length: (1 << turns.length) - 1 }, (_, n) => n + 1).sort(
    (a, b) => a.toString(2).replaceAll('0', '').length - b.toString(2).replaceAll('0', '').length,
  );
  for (const subset of subsets) {
    const opts = Object.assign({}, ...turns.filter((_, k) => subset & (1 << k)));
    const other = findMarkers(text, opts);
    const fenceDiffers = plain.markers.length === 0 && (other.openFence === null) !== (plain.openFence === null);
    if (key(other) === key(plain) && !fenceDiffers) continue;
    const blockAt = `sfdt markers (${MANAGED_BEGIN}, ${MANAGED_END}) or code fences, so the sfdt block cannot be placed safely.`;
    if (opts.crBreaks || opts.oddBreaks || opts.hidden) {
      const first = [loneCr, oddBreak, hiddenAt].filter((i) => i !== -1).sort((x, y) => x - y)[0];
      const line = body.slice(0, first).split('\n').length;
      throw new ManagedBlockError(
        `${file} has characters that hide or move line starts (first at line ${line}): a lone carriage return, ` +
          'U+2028, U+2029 or a form feed, or an invisible character, a no-break space or a braille blank. They change ' +
          `which lines read as ${blockAt} Remove those characters or normalise the line endings, then export again. ` +
          'Nothing was written.',
      );
    }
    if (opts.loose) {
      // The first line that is inside a fence one way and outside it the other.
      const mine = new Set(plain.fenced);
      const theirs = new Set(other.fenced);
      const line = [...plain.fenced, ...other.fenced].filter((n) => mine.has(n) !== theirs.has(n)).sort((a, b) => a - b)[0];
      if (line === undefined) {
        // Both ways fence the same lines. They differ only in whether the last fence ever closes:
        // Markdown ends it with its list item or block quote, the fence characters alone do not.
        const open = other.openFence ?? plain.openFence;
        // No open fence either: no line to name (no input is known that gets here).
        const where = open === null ? `${file} has a code fence that may never be closed` : `${file}:${open} opens a code fence that is never closed`;
        throw new ManagedBlockError(
          `${where}. Whether it ends with the list item or block quote it is in, or ` +
            `runs to the end of the file, depends on how the lines around it are read, and that changes which lines read as ${blockAt} ` +
            'Close every code fence at the indentation it was opened with, then export again. Nothing was written.',
        );
      }
      throw new ManagedBlockError(
        `${file}:${line} is inside a code fence or outside it depending on how the list items, block quotes and indentation ` +
          `around the fence are read (Markdown reads it as ${mine.has(line) ? 'inside' : 'outside'} one), and that changes which lines read as ${blockAt} ` +
          'Close every code fence at the indentation it was opened with, and indent a fence in a list item to the text of ' +
          'the item, then export again. Nothing was written.',
      );
    }
    if (opts.htmlBlocks === false) {
      throw new ManagedBlockError(
        `${file}:${plain.doubts.html} starts an HTML block that runs over the lines below it. Markdown renderers do not agree ` +
          `on whether a code fence or a list inside such a block counts, and that changes which lines read as ${blockAt} ` +
          'Put a blank line between the HTML tag and the code fence (and before the closing tag), then export again. ' +
          'Nothing was written.',
      );
    }
    if (opts.likeMicromark) {
      throw new ManagedBlockError(
        `${file}:${plain.doubts.parser} is read differently by different Markdown parsers: it is a list item that is empty or not ` +
          'numbered 1 right after indented code, or an HTML tag on a line that may still belong to the paragraph above. Here that ' +
          `changes which lines read as ${blockAt} Put a blank line above that line, then export again. Nothing was written.`,
      );
    }
    throw new ManagedBlockError(
      `${file}:${plain.doubts.setext} underlines a paragraph that starts with "[". Whether that makes a heading depends on ` +
        `whether the paragraph is a link definition, which sfdt does not work out, and here it changes which lines read as ${blockAt} ` +
        'Put a blank line above the underline or write the heading with "#", then export again. Nothing was written.',
    );
  }
  return plain;
}

/**
 * Put `block` between the sfdt markers in `existing`, leaving everything
 * outside the markers byte-for-byte untouched. Without markers the block is
 * appended. Only markers that stand alone on a line outside code fences
 * count, and a begin pairs with the next end. A byte order mark at the start
 * of the file is kept and is not part of line 1.
 *
 * A begin with no end, an end with no begin, more than one block, or
 * characters that make the markers ambiguous (see readMarkers) is refused
 * with a ManagedBlockError rather than guessed at: guessing is how user text
 * between a stray marker and the real block gets deleted.
 *
 * @param {string|null|undefined} existing - Current file text, if any.
 * @param {string} block - The managed text, without markers.
 * @param {{ file?: string }} [opts] - File name for the error message.
 * @returns {string}
 */
export function mergeManagedBlock(existing, block, { file = 'the file' } = {}) {
  const text = existing ?? '';
  // Match the file's line endings so a CRLF file stays CRLF.
  const eol = /\r\n/.test(text) && !/(^|[^\r])\n/.test(text) ? '\r\n' : '\n';
  const body = block.trim().replace(/\r?\n/g, eol);
  const managed = `${MANAGED_BEGIN}${eol}${body}${eol}${MANAGED_END}`;

  const { markers, openFence, openRaw } = readMarkers(text, file);
  const fix =
    `Fix the markers by hand (keep exactly one ${MANAGED_BEGIN} line followed by one ${MANAGED_END} line, ` +
    'or remove both), then export again. Nothing was written.';
  const at = (m) => `${file}:${m.line}`;

  if (markers.length === 0) {
    // String.prototype.trim also drops a byte order mark; keep it in front.
    if (!text.trim()) return `${text.startsWith(BOM) ? BOM : ''}${managed}${eol}`;
    if (openFence !== null) {
      // An appended block would land inside the code fence and never be found again.
      throw new ManagedBlockError(
        `${file}:${openFence} opens a code fence that is never closed, so an sfdt block cannot be added after it. ` +
          'Close the fence, then export again. Nothing was written.',
      );
    }
    if (openRaw !== null) {
      // The same for HTML's own blocks of text as it is, and for a comment.
      throw new ManagedBlockError(
        `${file}:${openRaw} opens a <pre>, <script>, <style> or <textarea> block or an HTML comment that is never closed, so an ` +
          'sfdt block cannot be added after it. Close it, then export again. Nothing was written.',
      );
    }
    return `${text.replace(/\s*$/, '')}${eol}${eol}${managed}${eol}`;
  }
  const [first, second, ...rest] = markers;
  if (first.kind === 'end') {
    throw new ManagedBlockError(`${at(first)} has ${MANAGED_END} with no ${MANAGED_BEGIN} before it. ${fix}`);
  }
  if (!second) {
    throw new ManagedBlockError(`${at(first)} has ${MANAGED_BEGIN} with no ${MANAGED_END} after it. ${fix}`);
  }
  if (second.kind === 'begin') {
    throw new ManagedBlockError(
      `${at(first)} has ${MANAGED_BEGIN} followed by another ${MANAGED_BEGIN} (${at(second)}) before any ${MANAGED_END}. ${fix}`,
    );
  }
  if (rest.length) {
    throw new ManagedBlockError(
      `${file} has more than one sfdt block (markers at lines ${markers.map((m) => m.line).join(', ')}). ${fix}`,
    );
  }
  return text.slice(0, first.start) + managed + text.slice(second.end);
}

// Display order and titles for the docs categories that carry MCP tools. A
// category the catalog adds later still gets a toolset, titled by its id.
const TOOLSET_TITLES = {
  core: 'Deploy, validate, roll back and release',
  'testing-quality': 'Tests, Apex and code quality',
  metadata: 'Metadata, source and SOQL',
  'org-health': 'Org health, data and administration',
  'config-utils': 'Change ledger',
};

const CHANGES = 'changes the org or project';

export async function loadCommandCatalog(file = COMMAND_CATALOG) {
  return fs.readJson(file);
}

/**
 * Group the catalog's MCP tools into toolsets, one per docs category.
 *
 * @returns {Array<{ id, name, title, commands: object[], tools: Array<{ name, mutating, command }> }>}
 */
export function buildToolsets(catalog) {
  const byCategory = new Map();
  for (const cmd of catalog.commands || []) {
    if (cmd.hidden || !cmd.mcpTools?.length) continue;
    const id = cmd.docsCategory || 'other';
    if (!byCategory.has(id)) byCategory.set(id, { commands: [], tools: [] });
    const group = byCategory.get(id);
    group.commands.push(cmd);
    for (const tool of cmd.mcpTools) {
      group.tools.push({ name: tool.name, mutating: !!tool.mutating, command: cmd.id });
    }
  }
  const order = Object.keys(TOOLSET_TITLES);
  return [...byCategory.entries()]
    .sort(([a], [b]) => {
      const ia = order.indexOf(a) === -1 ? order.length : order.indexOf(a);
      const ib = order.indexOf(b) === -1 ? order.length : order.indexOf(b);
      return ia - ib || a.localeCompare(b);
    })
    .map(([id, group]) => ({
      id,
      name: `${TOOLSET_PREFIX}${id}`,
      title: TOOLSET_TITLES[id] || id,
      ...group,
    }));
}

const jsonOption = (entry) => (entry.options || []).find((o) => o.name === 'json');
const hasJson = (entry) => !!jsonOption(entry);

/**
 * The option a command's `--json` depends on, or null. The catalog has no field
 * for it: the option's own description starts with it ("With --smart: ..."), as
 * `sfdt deploy` does, where `--json` without `--smart` is refused.
 */
function jsonNeeds(entry) {
  return /^With (--[a-z][a-z-]*):/.exec(jsonOption(entry)?.description || '')?.[1] ?? null;
}

function optionList(entry) {
  return (entry.options || [])
    .filter((o) => o.name !== 'json')
    .map((o) => `\`${o.flags}\``)
    .join(', ');
}

function usageLine(entry) {
  const args = (entry.arguments || [])
    .map((a) => (a.required ? `<${a.name}>` : `[${a.name}]`))
    .join(' ');
  const base = `sfdt ${entry.id}${args ? ` ${args}` : ''}`;
  if (!hasJson(entry)) return base;
  const needs = jsonNeeds(entry);
  return needs ? `${base} ${needs} --json` : `${base} --json`;
}

function renderEntry(entry, lines) {
  lines.push('```bash', usageLine(entry), '```');
  const needs = jsonNeeds(entry);
  if (!hasJson(entry)) {
    lines.push('No `--json`: check the exit code (0 means success) and read the text output.');
  } else if (needs) {
    lines.push(
      `\`--json\` works with \`${needs}\` only. Without \`${needs}\`: check the exit code (0 means success) and read the text output.`,
    );
  }
  const opts = optionList(entry);
  if (opts) lines.push(`Options: ${opts}`);
}

function oneLine(text) {
  return String(text || '').replace(/\s+/g, ' ').trim();
}

/** SKILL.md text for one toolset. */
export function renderToolsetSkill(toolset) {
  const toolNames = toolset.tools.map((t) => t.name).join(', ');
  const description = oneLine(
    `${toolset.title} with sfdt from the shell: runs the commands behind the sfdt MCP tools ` +
      `${toolNames} with --json. Use in an sfdt project when the sfdt MCP server is not connected.`,
  ).slice(0, 1024);

  const lines = [
    '---',
    `name: ${toolset.name}`,
    // Quoted: the text holds ": ", which YAML refuses in a plain value.
    `description: ${JSON.stringify(description)}`,
    '---',
    '',
    `# sfdt toolset: ${toolset.title}`,
    '',
    'Generated by `sfdt skills export` from sfdt\'s command catalog. Do not edit; export again after',
    'upgrading sfdt.',
    '',
    'Run these commands from the project root. With `--json` a command prints one JSON envelope on',
    'stdout: `{"status": 0, "result": {...}, "warnings": [...]}` on success; on failure `status` is',
    'non-zero and `message` says why. Read `result`, not the text output.',
    '',
    `Commands and tools marked **${CHANGES}** need the user's go-ahead before you run them.`,
    'Never run one against a production org without the user\'s explicit approval; prefer a',
    'validate-only or `--dry-run` run first where the command offers one.',
    '',
  ];

  for (const cmd of toolset.commands) {
    lines.push(`## sfdt ${cmd.id}`, '', oneLine(cmd.description), '');
    const tools = toolset.tools
      .filter((t) => t.command === cmd.id)
      .map((t) => `\`${t.name}\`${t.mutating ? ` (${CHANGES})` : ''}`)
      .join(', ');
    lines.push(`MCP tools: ${tools}`);
    if (cmd.mutating) lines.push(`This command ${CHANGES}.`);
    if (cmd.requiresOrg) lines.push('Needs a signed-in org: pass its alias with the org option below or rely on the project default.');
    lines.push('');

    const subs = (cmd.subcommands || []).filter((s) => !s.hidden);
    if (subs.length === 0) {
      renderEntry(cmd, lines);
      lines.push('');
      continue;
    }
    for (const sub of subs) {
      lines.push(`### sfdt ${sub.id}`, '', oneLine(sub.description), '');
      renderEntry(sub, lines);
      lines.push('');
    }
  }
  return `${lines.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd()}\n`;
}

/** The sfdt command section of the AGENTS.md managed block. */
export function renderAgentsContext(catalog, { toolsetsRoot = '.agents/skills' } = {}) {
  const visible = (catalog.commands || []).filter((c) => !c.hidden);
  const lines = [
    '## sfdt commands',
    '',
    'This project uses sfdt (`@sfdt/cli`); the table is generated from its command catalog.',
    '',
    '- Run sfdt from the project root. Where a command takes `--json`, use it and read the JSON',
    '  envelope on stdout (`status` 0 is success; read `result`).',
    `- Ask the user before running a command marked "yes" under "Changes things", and never run one`,
    '  against a production org without their explicit approval.',
    '- Pipeline rules for this project (target orgs, coverage and preflight gates, smart deploy,',
    '  release settings, generated pipelines): `sfdt ci describe --json`.',
    `- One skill per sfdt MCP toolset: \`${toolsetsRoot}/${TOOLSET_PREFIX}*/SKILL.md\`.`,
    '',
    '| Command | What it does | `--json` | Changes things |',
    '|---|---|---|---|',
  ];
  for (const c of visible) {
    const desc = oneLine(c.description).replace(/\|/g, '\\|');
    const needs = jsonNeeds(c);
    const json = !c.supportsJson ? 'no' : needs ? `with \`${needs}\`` : 'yes';
    lines.push(`| \`sfdt ${c.id}\` | ${desc} | ${json} | ${c.mutating ? 'yes' : 'no'} |`);
  }
  return lines.join('\n');
}

/**
 * llms.txt for the project: an H1, a one-line summary, then an sfdt managed
 * block of links. An existing file keeps everything outside the block.
 */
export function renderLlmsTxt({ projectName, skills, toolsets, skillsRoot, existing = null }) {
  const block = [
    '## sfdt agent context',
    '',
    '- [AGENTS.md](AGENTS.md): agent rules and the sfdt command table for this project',
    '',
    '## sfdt toolset skills',
    '',
    ...toolsets.map(
      (t) => `- [${t.name}](${skillsRoot}/${t.name}/SKILL.md): ${t.title} (MCP tools as shell commands)`,
    ),
    '',
    '## Skills',
    '',
    ...skills.map(
      (s) => `- [${s.name}](${skillsRoot}/${s.folder}/SKILL.md)${s.description ? `: ${oneLine(s.description)}` : ''}`,
    ),
  ].join('\n');

  if (existing && existing.trim()) return mergeManagedBlock(existing, block, { file: 'llms.txt' });
  const header = `# ${projectName}\n\n> Salesforce DX project. Agent context below is generated by \`sfdt skills export\`.\n\n`;
  // An empty file that holds only a byte order mark keeps it.
  return (existing?.startsWith(BOM) ? BOM : '') + header + mergeManagedBlock('', block);
}
