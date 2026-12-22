import { describe, it, expect } from 'vitest';
import {
  CONTROL_CHARS,
  showControlChars,
  showControlCharsPerLine,
  showControlCharsInOutput,
  escapeControlCharsInJson,
} from '../../src/lib/control-chars.js';

// Every character the helper must never let through raw: C0, DEL, C1, the line
// and paragraph separators, the bidirectional overrides and isolates.
const CODE_POINTS = [
  ...Array.from({ length: 0xa0 }, (_, i) => i).filter((c) => c < 0x20 || c >= 0x7f),
  0x2028,
  0x2029,
  0x202a,
  0x202b,
  0x202c,
  0x202d,
  0x202e,
  0x2066,
  0x2067,
  0x2068,
  0x2069,
];
const RAW = new RegExp(CONTROL_CHARS.source, 'u');

describe('showControlChars (text from another program, shown on one line)', () => {
  it('U006: every C0, DEL and C1 control character, both separators and every bidirectional override and isolate is made visible', () => {
    expect(CODE_POINTS).toHaveLength(76);
    for (const code of CODE_POINTS) {
      const shown = showControlChars(`a${String.fromCodePoint(code)}b`);
      expect(RAW.test(shown), `U+${code.toString(16)}`).toBe(false);
      expect(shown.length, `U+${code.toString(16)}`).toBeGreaterThan(3);
      expect(shown.startsWith('a\\') && shown.endsWith('b'), `U+${code.toString(16)}`).toBe(true);
    }
    expect(showControlChars('\u001b[2J\u001b[H\u001b]0;owned\u0007')).toBe('\\x1b[2J\\x1b[H\\x1b]0;owned\\x07');
    expect(showControlChars('a\nb\rc\td\u0000e\u0008f\u007fg\u009bh')).toBe('a\\nb\\rc\\td\\x00e\\x08f\\x7fg\\x9bh');
    expect(showControlChars('x\u2028y\u2029z\u202ew\u2066v')).toBe('x\\u2028y\\u2029z\\u202ew\\u2066v');
  });

  it('U006: other text is left as it is', () => {
    for (const plain of ['Account-Account Layout', 'Ünïcödé_组织_🚀', 'Quote"\'\\`$(x)', 'force-app\\main\\default', ' two  spaces ', '']) {
      expect(showControlChars(plain)).toBe(plain);
    }
    expect(showControlChars(null)).toBe('');
    expect(showControlChars(42)).toBe('42');
  });
});

describe('showControlCharsPerLine (a text of several lines)', () => {
  it('U006: the line breaks (LF, CRLF) stay line breaks and each line is cleaned', () => {
    expect(showControlCharsPerLine('one\ntwo\u001b[2J\r\nthree\rfour\n')).toEqual(['one', 'two\\x1b[2J', 'three\\rfour', '']);
  });

  it('U006: with trim, the space around each line and the empty lines go before the cleaning', () => {
    expect(showControlCharsPerLine('Parsing --target-org \n\tNo authorization\n\n  a\tb  \n', { trim: true })).toEqual([
      'Parsing --target-org',
      'No authorization',
      'a\\tb',
    ]);
    expect(showControlCharsPerLine(null, { trim: true })).toEqual([]);
  });
});

describe("showControlCharsInOutput (another program's output, replayed)", () => {
  it('U006: colour codes are dropped, every other control character is shown, the line breaks stay', () => {
    const out = showControlCharsInOutput(' \u001b[33m›\u001b[39m   Warning: update\r\nnext\u001b[2J\u001b]0;t\u0007\u009b line\n');
    expect(out).toBe(' ›   Warning: update\nnext\\x1b[2J\\x1b]0;t\\x07\\x9b line\n');
    expect(showControlCharsInOutput('plain text')).toBe('plain text');
  });
});

describe('escapeControlCharsInJson (a JSON document that may be printed)', () => {
  it('U006: DEL, C1, the separators and the bidirectional characters become JSON escapes; the document reads the same', () => {
    const value = { name: CODE_POINTS.map((c) => String.fromCodePoint(c)).join('x'), plain: 'Ünïcödé 组织 🚀' };
    const json = JSON.stringify(value, null, 2);
    const escaped = escapeControlCharsInJson(json);
    // Only the line breaks of the layout are left of all 76 characters.
    expect(new RegExp(CONTROL_CHARS.source, 'u').test(escaped.replace(/\n/g, ''))).toBe(false);
    expect(JSON.parse(escaped)).toEqual(value);
    expect(escaped).toContain('\\u007fx\\u0080x');
    expect(escaped).toContain('\\u2028x\\u2029x\\u202ax');
    expect(escapeControlCharsInJson(JSON.stringify({ a: 'plain' }, null, 2))).toBe(JSON.stringify({ a: 'plain' }, null, 2));
  });
});
