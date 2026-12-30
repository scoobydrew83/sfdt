import { expect, it } from 'vitest';
import { foldPath } from '../../src/lib/git-utils.js';

it('folds names as a Mac disk does', () => {
  for (const [a, b] of [['logs', 'log\u017f'], ['stra\u00dfe', 'STRASSE'], ['\u1e9e', 'ss'], ['\u00d6', 'o\u0308'], ['\u03c3', '\u03c2'], ['K', '\u212a']]) {
    expect(foldPath(a), `${a} ${b}`).toBe(foldPath(b));
  }
  expect(foldPath('i')).not.toBe(foldPath('\u0131'));
  expect(foldPath('a/b.cls')).not.toBe(foldPath('a/c.cls'));
});
