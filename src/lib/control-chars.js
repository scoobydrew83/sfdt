/**
 * Show text that another program supplied (the Salesforce CLI's JSON, its
 * stderr) without letting a control character in it reach the terminal raw.
 *
 * A control character is printed in a visible form, never removed and never
 * passed on: `\n`, `\r` and `\t` for line feed, carriage return and tab, `\xNN`
 * for the other C0 characters, DEL and the C1 characters, `\uNNNN` for the line
 * and paragraph separators and the bidirectional overrides and isolates. So an
 * escape sequence cannot clear the screen or set the window title, a carriage
 * return cannot overwrite a line, a line break cannot start a line of its own,
 * and a bidirectional override cannot reorder what is shown.
 *
 * A backslash in the text is left alone (Windows paths keep theirs), so the
 * visible form is for a reader, not for parsing back.
 */

/**
 * C0 (U+0000-U+001F), DEL and C1 (U+007F-U+009F), the line and paragraph
 * separators (U+2028, U+2029), and the bidirectional embeddings, overrides and
 * isolates (U+202A-U+202E, U+2066-U+2069).
 */
export const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g;

const NAMED = { '\n': '\\n', '\r': '\\r', '\t': '\\t' };

function visible(char) {
  if (NAMED[char]) return NAMED[char];
  const code = char.charCodeAt(0);
  return code < 0x100 ? `\\x${code.toString(16).padStart(2, '0')}` : `\\u${code.toString(16).padStart(4, '0')}`;
}

/**
 * A value as one line: every control character in it, line breaks and tabs
 * included, in its visible form. For a field that holds one value (a name, a
 * path, a type, a status) and for a line that is already split off.
 */
export function showControlChars(value) {
  return String(value ?? '').replace(CONTROL_CHARS, visible);
}

/**
 * A text of several lines (a message, a stack trace) as its lines: split at its
 * line breaks (LF or CRLF; a lone carriage return is not one), each line then
 * shown by `showControlChars`. With `trim`, the space around each line and the
 * empty lines are dropped first, so a tab that only indents is not shown as `\t`.
 *
 * @param {unknown} value
 * @param {{ trim?: boolean }} [options]
 * @returns {string[]}
 */
export function showControlCharsPerLine(value, { trim = false } = {}) {
  let lines = String(value ?? '').split(/\r?\n/);
  if (trim) lines = lines.map((line) => line.trim()).filter(Boolean);
  return lines.map(showControlChars);
}

/** The colour and style sequences (SGR) a program writes when colour is forced on. */
const COLOUR_CODES = /\u001b\[[0-9;]*m/g;

/**
 * Another program's output as it is replayed: its line breaks kept, its colour
 * codes dropped (they style, and say nothing), every other control character
 * shown by `showControlChars`.
 */
export function showControlCharsInOutput(value) {
  return showControlCharsPerLine(String(value ?? '').replace(COLOUR_CODES, '')).join('\n');
}

/** An AI answer as it is printed: like other output, with its tabs kept. */
export const showControlCharsInAnswer = (text) => text.split('\t').map(showControlCharsInOutput).join('\t');

/** The control characters JSON.stringify writes as they are: all of CONTROL_CHARS but C0. */
const NOT_ESCAPED_BY_JSON = /[\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g;

/**
 * A JSON document (the text JSON.stringify returned) with no raw control
 * character in a string of it (the line breaks of an indented document stay).
 * JSON.stringify escapes the C0 characters itself; this writes the others as
 * `\uNNNN` too. They can only stand inside a string, where that escape means the
 * same character, so a parser reads every value unchanged.
 */
export function escapeControlCharsInJson(json) {
  return String(json).replace(NOT_ESCAPED_BY_JSON, (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`);
}
