import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const script = fileURLToPath(new URL('../tools/comment_ratchet.py', import.meta.url));

describe('comment ratchet: every GUARD leads to a test or an ADR', () => {
  let dir;
  const write = (file, text) => {
    mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    writeFileSync(path.join(dir, file), text);
  };
  const run = (command) => spawnSync('python3', [script, command, '.'], { cwd: dir, encoding: 'utf8' });
  const checkGuard = (reference, tests) => {
    write('src/a.js', `// GUARD(${reference}): it breaks\nexport const a = 1;\n`);
    if (tests) write('test/a.test.js', tests);
    return run('check');
  };

  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'sfdt-ratchet-'));
    execFileSync('git', ['init', '-q'], { cwd: dir });
    write('docs/adr/0007-a-choice.md', '# 0007\n');
    expect(run('baseline').status).toBe(0);
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it.each([
    ['a whole title', 'keeps the order', "it('keeps the order', () => {});"],
    ['a title that was cut short', 'keeps the order of all', 'test("keeps the order of all items (and more)", () => {});'],
    ['a title with a quote', "keeps the item's order", "it('keeps the item\\'s order', () => {});"],
    ['a describe block', 'order of items', "describe('order of items', () => {});"],
    ['a table title', 'keeps %s in order', "it.each([\n  ['x'],\n])('keeps %s in order', () => {});"],
    ['a conditional test', 'keeps the order', "it.skipIf(process.env.X)('keeps the order', () => {});"],
    ['a suite that is skipped only without a tool', 'keeps the order', "const suite = hasJq ? describe : describe.skip;\nsuite('s', () => { it('keeps the order', () => {}); });"],
    ['a test after a skipped suite', 'keeps the order', "describe.skip('old :)', () => { it('a', () => { f(')'); }); });\nit('keeps the order', () => {});"],
  ])('accepts %s', (_label, name, tests) => {
    const { status, stdout } = checkGuard(`test: test/a.test.js::${name}`, tests);
    expect(stdout).toContain('comment ratchet ok');
    expect(status).toBe(0);
  });

  it.each([
    ['renamed', "it('sorts the items', () => {});"],
    ['skipped', "it.skip('keeps the order', () => {});"],
    ['in a skipped suite', "describe.skip('s', () => {\n  describe('t', () => {\n    it('keeps the order', () => { f(')'); });\n  });\n});"],
    ['in a skipped suite of a table', "describe.skip.each([['x']])('%s', () => { it('keeps the order', () => {}); });"],
    ['a skipped table', "it.skip.each([['x']])('keeps the order', () => {});"],
    ['commented out', "// it('keeps the order', () => {});"],
    ['in a block comment', "/**\nit('keeps the order', () => {});\n*/"],
    ['only mentioned in the body of another test', "it('sorts', () => { expect(a).toBe('keeps the order'); });"],
  ])('fails when the test is %s, and names the place', (_label, tests) => {
    const { status, stdout } = checkGuard('test: test/a.test.js::keeps the order', tests);
    expect(status).toBe(1);
    expect(stdout).toContain('src/a.js:1: no running test in test/a.test.js is named "keeps the order"');
  });

  it('fails when the test file is gone', () => {
    const { status, stdout } = checkGuard('test: test/gone.test.js::keeps the order');
    expect(status).toBe(1);
    expect(stdout).toContain('there is no test file test/gone.test.js');
  });

  it('fails for a part of a title that is too short to identify the test', () => {
    expect(checkGuard('test: test/a.test.js::order', "it('keeps the order', () => {});").status).toBe(1);
  });

  it('accepts an ADR that exists and fails for one that does not', () => {
    expect(checkGuard('adr: 0007').status).toBe(0);
    expect(checkGuard('adr: 0008').stdout).toContain('there is no ADR 0008');
  });

  it.each(['src/a.js', 'build/a.js', 'bin/a.js'])('also checks a GUARD in %s that speaks of a license', (file) => {
    write(file, '// GUARD(test: test/gone.test.js::keeps the order): the license row is lost\n');
    expect(run('check').stdout).toContain(`${file}:1: there is no test file`);
  });

  it.each([
    ['a regular expression with a quote', "const a = /['\"]/;"],
    ['a regular expression with a backquote', 'const a = /`{3}/;'],
    ['a regular expression with a slash in a set', "const a = /[/']/;"],
    ['a regular expression after an arrow', "const a = (b) => /'/.test(b);"],
    ['a regular expression after return', "const a = (b) => { return /'/.test(b); };"],
    ['a template inside a template', "const a = `x ${b ? `it's ${c}` : ''} y`;"],
    ['an object inside a template', "const a = `x ${f({ g: '}' })} it's`;"],
    ['a division', 'const a = b / c; const d = e / f;'],
    ['a regular expression after a block', "if (b) {\n}\n/'/.test(b);"],
    ['a closing tag with an apostrophe in the text', "const a = <p>It's a test</p>;"],
  ])('counts a comment after %s, at its own line', (_label, code) => {
    write('src/a.jsx', `${code}\n\n// a note\nexport {};\n`);
    const { comments } = JSON.parse(run('inventory').stdout);
    expect(comments).toEqual([expect.objectContaining({ file: 'src/a.jsx', line: code.split('\n').length + 2, class: 'comment', text: 'a note' })]);
  });

  it.each([
    ['a postfix increment', 'index++ / total;'],
    ['a non-null assertion', 'size! / total;'],
    ['an object', 'const a = {} / total;'],
    ['a property named like a keyword', 'box.in / total;'],
  ])('counts a comment behind a division after %s', (_label, code) => {
    write('src/a.ts', `${code} // a note\n`);
    const { comments } = JSON.parse(run('inventory').stdout);
    expect(comments).toEqual([expect.objectContaining({ line: 1, class: 'comment', text: 'a note' })]);
  });

  it.each([
    ['a regular expression with two slashes', 'const a = /https?:\\/\\//i;'],
    ['a regular expression for block comments', "const a = b.replace(/\\/\\*[\\s\\S]*?\\*\\//g, '');"],
    ['an address in a template', 'const a = `https://${b}//c`;'],
  ])('takes no part of %s for a comment', (_label, code) => {
    write('src/a.js', `${code}\n`);
    expect(JSON.parse(run('inventory').stdout).comments).toEqual([]);
  });
});
