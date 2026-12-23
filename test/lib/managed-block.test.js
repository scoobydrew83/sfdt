import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { spawnSync } from 'node:child_process';
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  rmSync,
  existsSync,
  symlinkSync,
  lstatSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { exportAgentsLayout } from '../../src/lib/skills-export.js';
import { findMarkers, mergeManagedBlock, ManagedBlockError } from '../../src/lib/agent-context.js';

// Real files on disk, each export run twice: the sfdt block in AGENTS.md and
// llms.txt must never eat the user's own text (U168 for AGENTS.md, G14 for llms.txt).
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const BIN = path.join(ROOT, 'bin', 'sfdt.js');

const BEGIN = '<!-- sfdt:begin -->';
const END = '<!-- sfdt:end -->';
const KEEP = 'IMPORTANT USER TEXT AFTER FENCE';
const BOM = '\uFEFF';
const F = '```';

let tmp;
let cwd;
let skillsDir;
const parsedSkills = [{ file: path.join('demo-skill', 'SKILL.md'), name: 'demo-skill', description: 'A demo skill' }];

beforeEach(() => {
  tmp = mkdtempSync(path.join(os.tmpdir(), 'sfdt-managed-'));
  cwd = path.join(tmp, 'project');
  skillsDir = path.join(tmp, 'skills');
  mkdirSync(cwd);
  mkdirSync(path.join(skillsDir, 'demo-skill'), { recursive: true });
  writeFileSync(path.join(skillsDir, 'demo-skill', 'SKILL.md'), '---\nname: demo-skill\ndescription: A demo skill\n---\nbody\n');
});
afterEach(() => rmSync(tmp, { recursive: true, force: true }));

const exportOnce = () => exportAgentsLayout(parsedSkills, { skillsDir, cwd });
const read = (name) => readFileSync(path.join(cwd, name), 'utf-8');
const count = (text, needle) => text.split(needle).length - 1;

const FENCED =
  '# Mine\n\nDocs show the marker:\n\n```\n' + BEGIN + '\n```\n\n' + KEEP + '\n';
const ORPHAN_BEGIN = '# Mine\n\n' + BEGIN + '\nold block whose end marker was deleted\n\n' + KEEP + '\n';
const TWO_BLOCKS =
  '# Mine\n\n' + BEGIN + '\none\n' + END + '\n\n' + KEEP + '\n\n' + BEGIN + '\ntwo\n' + END + '\n';
const ORPHAN_END = '# Mine\n\n' + KEEP + '\n' + END + '\n';

/** Run the export twice on `name` holding `initial`; both runs must keep the user's text. */
async function runTwiceKeeping(name, initial) {
  writeFileSync(path.join(cwd, name), initial);
  await exportOnce();
  const first = read(name);
  await exportOnce();
  const second = read(name);
  return { first, second };
}

/** Both runs must refuse and leave every file exactly as it was. */
async function expectRefusedTwice(name, initial) {
  writeFileSync(path.join(cwd, name), initial);
  for (let run = 1; run <= 2; run++) {
    await expect(exportOnce(), `run ${run}`).rejects.toThrow(new RegExp(`${name.replace('.', '\\.')}.*sfdt`, 's'));
    expect(read(name), `run ${run}: ${name} unchanged`).toBe(initial);
  }
  // Nothing else was written either: the refusal comes before any write.
  const other = name === 'AGENTS.md' ? 'llms.txt' : 'AGENTS.md';
  expect(existsSync(path.join(cwd, other))).toBe(false);
  expect(existsSync(path.join(cwd, '.agents'))).toBe(false);
}

describe.each([
  ['AGENTS.md', 'U168'],
  ['llms.txt', 'G14'],
])('the sfdt block in %s', (name, id) => {
  it(`${id}: a marker shown inside a code fence is not a block; the text after the fence survives two runs`, async () => {
    const { first, second } = await runTwiceKeeping(name, FENCED);
    for (const out of [first, second]) {
      expect(out.startsWith(FENCED.trimEnd())).toBe(true);
      expect(out).toContain(KEEP);
      expect(count(out, BEGIN)).toBe(2); // the fenced one and the real block
      expect(count(out, END)).toBe(1);
    }
    expect(second).toBe(first);
  });

  it(`${id}: a fenced marker next to a real block leaves the fence alone and replaces only the block`, async () => {
    const initial = FENCED + '\n' + BEGIN + '\nold sfdt text\n' + END + '\n\nTrailing notes.\n';
    const { first, second } = await runTwiceKeeping(name, initial);
    for (const out of [first, second]) {
      expect(out.startsWith(FENCED)).toBe(true);
      expect(out).not.toContain('old sfdt text');
      expect(out.endsWith(`${END}\n\nTrailing notes.\n`)).toBe(true);
    }
    expect(second).toBe(first);
  });

  it(`${id}: a begin marker with no end marker is refused on both runs and the file stays byte-identical`, async () => {
    await expectRefusedTwice(name, ORPHAN_BEGIN);
  });

  it(`${id}: two sfdt blocks are refused on both runs and the file stays byte-identical`, async () => {
    await expectRefusedTwice(name, TWO_BLOCKS);
  });

  it(`${id}: an end marker with no begin marker is refused on both runs and the file stays byte-identical`, async () => {
    await expectRefusedTwice(name, ORPHAN_END);
  });

  it(`${id}: a CRLF file keeps its text and line endings over two runs`, async () => {
    const initial = `# Mine\r\n\r\nHouse rules.\r\n\r\n${BEGIN}\r\nold\r\n${END}\r\n\r\n${KEEP}\r\n`;
    const { first, second } = await runTwiceKeeping(name, initial);
    expect(first.startsWith('# Mine\r\n\r\nHouse rules.\r\n\r\n')).toBe(true);
    expect(first.endsWith(`${END}\r\n\r\n${KEEP}\r\n`)).toBe(true);
    expect(first).not.toContain('\nold\r');
    expect(/[^\r]\n/.test(first)).toBe(false); // no bare LF slipped in
    expect(second).toBe(first);
  });

  it(`${id}: a file without a trailing newline keeps its text over two runs`, async () => {
    const initial = `# Mine\n\n${KEEP}`;
    const { first, second } = await runTwiceKeeping(name, initial);
    expect(first.startsWith(`# Mine\n\n${KEEP}\n\n${BEGIN}\n`)).toBe(true);
    expect(second).toBe(first);

    const blockLast = `# Mine\n\n${BEGIN}\nold\n${END}`;
    const again = await runTwiceKeeping(name, blockLast);
    expect(again.first.startsWith(`# Mine\n\n${BEGIN}\n`)).toBe(true);
    expect(again.first.endsWith(END)).toBe(true);
    expect(again.second).toBe(again.first);
  });

  // A byte order mark, invisible characters and unusual line separators must
  // never change which lines read as markers or fences (verify round 2).
  it(`${id}: a byte order mark before a block on line 1: the block is updated in place on both runs and the mark stays`, async () => {
    const blockOnly = `${BOM}${BEGIN}\nold sfdt text\n${END}\n`;
    const { first, second } = await runTwiceKeeping(name, blockOnly);
    expect(first.startsWith(`${BOM}${BEGIN}\n`)).toBe(true);
    expect(first.endsWith(`${END}\n`)).toBe(true);
    expect(first).not.toContain('old sfdt text');
    expect(count(first, BEGIN)).toBe(1);
    expect(count(first, END)).toBe(1);
    expect(count(first, BOM)).toBe(1);
    expect(second).toBe(first);

    const withText = await runTwiceKeeping(name, `${BOM}${BEGIN}\nold sfdt text\n${END}\n\n${KEEP}\n`);
    expect(withText.first.startsWith(`${BOM}${BEGIN}\n`)).toBe(true);
    expect(withText.first.endsWith(`${END}\n\n${KEEP}\n`)).toBe(true);
    expect(withText.first).not.toContain('old sfdt text');
    expect(withText.second).toBe(withText.first);
  });

  it(`${id}: a byte order mark before a fence on line 1 showing the begin marker, and a later fence showing the end marker: the text between survives two runs`, async () => {
    const initial = `${BOM}${F}\n${BEGIN}\n${F}\n\n${KEEP}\n\n${F}\n${END}\n${F}\n`;
    const { first, second } = await runTwiceKeeping(name, initial);
    for (const out of [first, second]) {
      expect(out.startsWith(initial.trimEnd())).toBe(true);
      expect(out).toContain(KEEP);
      expect(count(out, BEGIN)).toBe(2); // the fenced one and the appended block
      expect(count(out, END)).toBe(2);
    }
    expect(second).toBe(first);
  });

  it(`${id}: a file that is only a byte order mark gets the block after the mark`, async () => {
    const { first, second } = await runTwiceKeeping(name, BOM);
    expect(first.startsWith(BOM)).toBe(true);
    expect(count(first, BOM)).toBe(1);
    expect(count(first, BEGIN)).toBe(1);
    expect(second).toBe(first);
  });

  it.each([
    ['U+2028', '\u2028'],
    ['U+2029', '\u2029'],
  ])(`${id}: fence lines that end in %s are refused and the text between two fenced markers stays`, async (_what, sep) => {
    // Without the separator these are four fence lines; with it, only an
    // editor that breaks the line there still shows them as fences.
    await expectRefusedTwice(name, `# Mine\n\n${F}${sep}\n${BEGIN}\n${F}${sep}\n\n${KEEP}\n\n${F}${sep}\n${END}\n${F}${sep}\n`);
  });

  it.each([
    ['a zero-width space', '\u200B'],
    ['a byte order mark in the middle of the file', BOM],
    ['a word joiner', '\u2060'],
    ['a no-break space', '\u00A0'],
  ])(`${id}: fences hidden by %s, showing a begin and an end marker, are refused and the text between stays`, async (_what, ch) => {
    // The fences look like fences in an editor but are not fences to a Markdown
    // parser, so the markers between them would pair up around the user's text.
    await expectRefusedTwice(name, `# Mine\n\n${ch}${F}\n${BEGIN}\n${ch}${F}\n\n${KEEP}\n\n${ch}${F}\n${END}\n${ch}${F}\n`);
  });

  it.each([
    ['a lone carriage return', '\r'],
    ['U+2028', '\u2028'],
    ['U+2029', '\u2029'],
    ['a form feed', '\f'],
    ['U+0085', '\u0085'],
  ])(`${id}: a fence that starts after %s instead of a line feed is refused and the text between two shown markers stays`, async (_what, sep) => {
    await expectRefusedTwice(name, `# Mine${sep}${F}\n${BEGIN}\n${F}\n\n${KEEP}\n\n${F}\n${END}\n${F}\n`);
  });

  it(`${id}: a file whose only line endings are lone carriage returns is refused when it has markers, and keeps its text when it has none`, async () => {
    await expectRefusedTwice(name, `# Mine\r${BEGIN}\rold\r${END}\r${KEEP}\r`);
    const { first, second } = await runTwiceKeeping(name, `# Mine\r\r${KEEP}\rmore\r`);
    expect(first.startsWith(`# Mine\r\r${KEEP}\rmore`)).toBe(true);
    expect(count(first, BEGIN)).toBe(1);
    expect(second).toBe(first);
  });

  it(`${id}: a marker line with an invisible character on it is refused, not guessed at`, async () => {
    await expectRefusedTwice(name, `# Mine\n\n\u200B${BEGIN}\nold\n${END}\n\n${KEEP}\n`);
    rmSync(path.join(cwd, name));
    await expectRefusedTwice(name, `# Mine\n\n${BEGIN}\nold\n${END}\u2028\n\n${KEEP}\n\n${END}\n`);
  });

  it(`${id}: invisible characters and odd separators that touch no marker or fence line change nothing`, async () => {
    const initial = `# Mine\u00A0title\n\nzero\u200Bwidth, line\u2028separator, soft\u00ADhyphen.\n\n${BEGIN}\nold sfdt text\n${END}\n\n${KEEP}\n`;
    const { first, second } = await runTwiceKeeping(name, initial);
    expect(first.startsWith(`# Mine\u00A0title\n\nzero\u200Bwidth, line\u2028separator, soft\u00ADhyphen.\n\n${BEGIN}\n`)).toBe(true);
    expect(first.endsWith(`${END}\n\n${KEEP}\n`)).toBe(true);
    expect(first).not.toContain('old sfdt text');
    expect(second).toBe(first);
  });

  // Fences inside list items and block quotes (verify round 3). CommonMark
  // reads each of these as a code block, so the markers shown in it are text.
  it.each([
    ['on the line of a bullet (- ```md)', `- ${F}md\n  ${BEGIN}\n  ${KEEP}\n  ${END}\n  ${F}\n`],
    ['on the line of a * bullet', `* ${F}\n  ${BEGIN}\n  ${KEEP}\n  ${END}\n  ${F}\n`],
    ['on the line of a + bullet', `+ ${F}\n  ${BEGIN}\n  ${KEEP}\n  ${END}\n  ${F}\n`],
    ['on the line of a number (1. ```md)', `1. ${F}md\n   ${BEGIN}\n   ${KEEP}\n   ${END}\n   ${F}\n`],
    ['on the line of a number with a parenthesis (1) ```)', `1) ${F}\n   ${BEGIN}\n   ${KEEP}\n   ${END}\n   ${F}\n`],
    ['with tildes on the line of a bullet (- ~~~)', `- ~~~\n  ${BEGIN}\n  ${KEEP}\n  ${END}\n  ~~~\n`],
    ['after a tab inside a list item', `- Example:\n\n\t${F}md\n  ${BEGIN}\n  ${KEEP}\n  ${END}\n\t${F}\n`],
    ['after two spaces and a tab inside a numbered item', `1. Example:\n\n  \t${F}\n   ${BEGIN}\n   ${KEEP}\n   ${END}\n   ${F}\n`],
    ['in a list item inside a block quote, and again in a list item', `> - ${F}\n>   ${BEGIN}\n>   ${F}\n\n- ${F}\n  ${BEGIN}\n  ${KEEP}\n  ${END}\n  ${F}\n`],
    ['in a list item under a nested list', `- a\n  - b\n- ${F}\n  ${BEGIN}\n  ${KEEP}\n  ${END}\n  ${F}\n`],
  ])(`${id}: a fence opened %s shows both markers; they are not a block and the text between them survives two runs`, async (_what, shown) => {
    const initial = `# Mine\n\nHow the block looks:\n\n${shown}\nAfter.\n`;
    const { first, second } = await runTwiceKeeping(name, initial);
    for (const out of [first, second]) {
      expect(out.startsWith(initial.trimEnd())).toBe(true); // nothing of the user's changed
      expect(out).toContain(KEEP);
      expect(count(out, BEGIN)).toBe(count(initial, BEGIN) + 1); // the shown ones and the real block, appended
    }
    expect(second).toBe(first);
  });

  it(`${id}: two list-item fences, one showing each marker, are no block and no error; the text between them survives two runs`, async () => {
    const initial = `# Mine\n\n- ${F}\n  ${BEGIN}\n  ${F}\n\n${KEEP}\n\n- ${F}\n  ${END}\n  ${F}\n`;
    const { first, second } = await runTwiceKeeping(name, initial);
    for (const out of [first, second]) {
      expect(out.startsWith(initial.trimEnd())).toBe(true);
      expect(count(out, BEGIN)).toBe(2);
      expect(count(out, END)).toBe(2);
    }
    expect(second).toBe(first);
  });

  it(`${id}: fences in a list item and in a block quote end there; the real block after them is updated in place`, async () => {
    const shown = `- ${F}md\n  ${BEGIN}\n  ${F}\n\n${KEEP}\n\n> ${F}\n> quoted example\n> ${F}\n\n`;
    const initial = `# Mine\n\n${shown}${BEGIN}\nold sfdt text\n${END}\n\nTrailing notes.\n`;
    const { first, second } = await runTwiceKeeping(name, initial);
    for (const out of [first, second]) {
      expect(out.startsWith(`# Mine\n\n${shown}${BEGIN}\n`)).toBe(true);
      expect(out).not.toContain('old sfdt text');
      expect(out.endsWith(`${END}\n\nTrailing notes.\n`)).toBe(true);
      expect(count(out, BEGIN)).toBe(2);
    }
    expect(second).toBe(first);
  });

  it.each([
    // Markdown ends the fence with the list item; in the raw text it still looks open.
    ['a list item that never closes it', `- ${F}md\n  ${BEGIN}\n  ${KEEP}\n  ${END}\n\nAfter the list.\n`, 6],
    ['a list item that never closes it, with a block after the item', `- ${F}md\n  example\n\n${BEGIN}\nold\n${END}\n\n${KEEP}\n`, 4],
    // After "-<tab>" the item's text starts at column 4, so the lines below, two spaces in, are outside it.
    ['a bullet and a tab, with the lines below indented less than the item', `-\t${F}\n  ${BEGIN}\n  ${KEEP}\n  ${END}\n  ${F}\n`, 2],
    // Four spaces in: indented code to Markdown, a fence to the eye.
    ['four spaces of indentation', `para\n\n    ${F}\n${BEGIN}\n${KEEP}\n${END}\n    ${F}\n`, 3],
    ['a tab of indentation', `\t${F}\n${BEGIN}\n${KEEP}\n${END}\n\t${F}\n`, 1],
    ['a block quote that the closing fence is outside of', `> ${F}\n> example\n${F}\n\n${BEGIN}\n${KEEP}\n${END}\n`, 4],
  ])(`${id}: a fence that only looks like one, or looks longer than it is (%s), is refused with the line named and the file stays`, async (_what, initial, line) => {
    await expectRefusedTwice(name, initial);
    await expect(exportOnce()).rejects.toThrow(new RegExp(`${name.replace('.', '\\.')}:${line}\\b`));
  });

  // Verify round 4: both readings fence the same lines and differ only in whether the fence ever
  // closes, so there was no "first line read differently" to name and the refusal said "undefined".
  it.each([
    ['a list item', `# Notes\n\n- Run the tests:\n\n  ${F}bash\n  npm test\n`, 5],
    ['a list item on the marker line', `- ${F}bash\n  npm test\n`, 1],
  ])(`${id}: a fence opened in %s and never closed is refused with the line where the fence opens, not "undefined"`, async (_what, initial, line) => {
    await expectRefusedTwice(name, initial);
    const error = await exportOnce().catch((e) => e);
    expect(error).toBeInstanceOf(ManagedBlockError);
    expect(error.message).not.toMatch(/undefined/);
    expect(error.message.startsWith(`${name}:${line} opens a code fence that is never closed`)).toBe(true);
    expect(error.message).toMatch(/Nothing was written\.$/);
  });

  it(`${id}: a real block inside a list item, with no fence, is still updated in place`, async () => {
    const initial = `# Mine\n\n- item\n  ${BEGIN}\n  old sfdt text\n  ${END}\n\n${KEEP}\n`;
    const { first, second } = await runTwiceKeeping(name, initial);
    expect(first).not.toContain('old sfdt text');
    expect(first).toContain(KEEP);
    expect(count(first, BEGIN)).toBe(1);
    expect(second).toBe(first);
  });

  it(`${id}: a fence inside an HTML block, which renderers read differently, is refused with its line named and the text between two shown markers stays`, async () => {
    // CommonMark reads the lines after <div> as HTML up to a blank line, so the
    // fence is no fence; an editor's preview may still draw one.
    const initial = `# Mine\n\n<div>\n${F}\n${BEGIN}\n${KEEP}\n${END}\n${F}\n</div>\n`;
    await expectRefusedTwice(name, initial);
    await expect(exportOnce()).rejects.toThrow(new RegExp(`${name.replace('.', '\\.')}:3\\b.*HTML`, 's'));
  });

  it.each([
    ['<pre>', '</pre>'],
    ['<textarea>', '</textarea>'],
    ['<script>', '</script>'],
    ['<style>', '</style>'],
    ['<!--', '-->'],
    ['<![CDATA[', ']]>'],
  ])(`${id}: markers inside a %s block opened on a line above, which may show them as an example or hide them, are refused with the line named and the text between stays`, async (open, close) => {
    await expectRefusedTwice(name, `# Mine\n\n${open}\n${BEGIN}\n${KEEP}\n${END}\n${close}\n`);
    await expect(exportOnce()).rejects.toThrow(new RegExp(`${name.replace('.', '\\.')}:4\\b.*<pre>`, 's'));
  });

  it.each(['<pre>', '<!--'])(`${id}: a file that ends inside an unclosed %s is refused with its line named, since a block added there would be inside it`, async (open) => {
    await expectRefusedTwice(name, `# Mine\n\n${open}\n${KEEP}\n`);
    await expect(exportOnce()).rejects.toThrow(new RegExp(`${name.replace('.', '\\.')}:3\\b.*never closed`, 's'));
  });

  it(`${id}: a block after a closed HTML comment and inside a <details> element is updated in place`, async () => {
    const head = '# Mine\n\n<!--\na note\n-->\n\n<details>\n\n';
    const { first, second } = await runTwiceKeeping(name, `${head}${BEGIN}\nold sfdt text\n${END}\n\n</details>\n${KEEP}\n`);
    expect(first).not.toContain('old sfdt text');
    expect(first.startsWith(head + BEGIN)).toBe(true);
    expect(first.endsWith(`${END}\n\n</details>\n${KEEP}\n`)).toBe(true);
    expect(second).toBe(first);
  });

  it(`${id}: a fence after an HTML tag and a blank line is a fence to every reader and is not refused`, async () => {
    const initial = `# Mine\n\n<details>\n<summary>Example</summary>\n\n${F}md\n${BEGIN}\n${END}\n${F}\n\n</details>\n\n${KEEP}\n`;
    const { first, second } = await runTwiceKeeping(name, initial);
    expect(first.startsWith(initial.trimEnd())).toBe(true);
    expect(count(first, BEGIN)).toBe(2);
    expect(second).toBe(first);
  });

  it(`${id}: a list-item fence that is one only if the lines above are a heading is refused with the line named`, async () => {
    // "[notes]: ./notes.md" may be a link definition or a paragraph; only for
    // the first is "===" plain text, and only then is "2. ```" not a list item.
    const initial = `[notes]: ./notes.md\n===\n2. ${F}\n   ${BEGIN}\n   ${KEEP}\n   ${END}\n   ${F}\n`;
    await expectRefusedTwice(name, initial);
    await expect(exportOnce()).rejects.toThrow(new RegExp(`${name.replace('.', '\\.')}:2\\b`, 's'));
  });

  it(`${id}: fences hidden by a braille blank (U+2800), which draws as a space, are refused and the text between stays`, async () => {
    await expectRefusedTwice(name, `# Mine\n\n\u2800${F}\n${BEGIN}\n${KEEP}\n${END}\n\u2800${F}\n`);
    await expect(exportOnce()).rejects.toThrow(/line 3\b/);
  });
});

describe('the sfdt block, other shapes', () => {
  it('U168: a symlinked AGENTS.md is written through the link, keeping the user text', async () => {
    const target = path.join(tmp, 'shared-agents.md');
    writeFileSync(target, `# Shared\n\n${KEEP}\n`);
    symlinkSync(target, path.join(cwd, 'AGENTS.md'));
    await exportOnce();
    await exportOnce();
    expect(lstatSync(path.join(cwd, 'AGENTS.md')).isSymbolicLink()).toBe(true);
    const out = readFileSync(target, 'utf-8');
    expect(out.startsWith(`# Shared\n\n${KEEP}\n\n${BEGIN}\n`)).toBe(true);
    expect(count(out, BEGIN)).toBe(1);
  });

  it('U168: a marker inside a ~~~ fence or quoted inline in a sentence is not a block', async () => {
    const initial = `# Mine\n\n~~~md\n${BEGIN}\n~~~\n\nWrite \`${BEGIN}\` to start a block.\n\n${KEEP}\n`;
    const { first, second } = await runTwiceKeeping('AGENTS.md', initial);
    expect(first.startsWith(initial.trimEnd())).toBe(true);
    expect(second).toBe(first);
  });

  it('U168: on generated files with list items, block quotes, tabs and HTML, every line read as a marker is outside the code blocks of a CommonMark parser', async () => {
    // The same generator as the verify round 3 probe, with list and quote
    // markers in front of every kind of line; micromark is the judge.
    let fromMarkdown;
    try {
      ({ fromMarkdown } = await import('mdast-util-from-markdown'));
    } catch {
      return; // the parser comes with the GUI's dependencies; without them there is nothing to compare with
    }
    let seed = 20261222;
    const rnd = () => {
      // mulberry32: the same files on every run
      seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const pick = (list) => list[Math.floor(rnd() * list.length)];
    const prefixes = ['', '', '', '', ' ', '  ', '   ', '    ', '\t', '- ', '* ', '+ ', '1. ', '2. ', '1) ', '10. ', '> ', '>', '  - ', '   - ', '-   ', '-     ', '- - ', '> - ', '- > ', '> > ', ' \t', '  \t', '-\t', '>\t', '1.\t', '  > ', '   1. '];
    const contents = [F, F, `${F}md`, '~~~', '````', `${F} x\`y`, BEGIN, BEGIN, END, END, 'USER', 'USER', '', '', 'text', '<div>', '</div>', '<!--', '-->', '<pre>', '</pre>', '# h', '---', '===', '-', '<details>', `${BEGIN}  `, `${END}\t`, '    code', '<script>', '</script>', 'text\\', '[a]: <b>', '<span>', '<?php', '?>', '* * *', '1.', '-'];
    const codeLines = (text) => {
      const lines = new Set();
      const walk = (node) => {
        if (node.type === 'code') for (let l = node.position.start.line; l <= node.position.end.line; l++) lines.add(l);
        (node.children || []).forEach(walk);
      };
      walk(fromMarkdown(text));
      return lines;
    };
    const MARKER_LINE = /^ {0,3}<!-- sfdt:(begin|end) -->[ \t]*$/;
    let candidates = 0;
    let disagree = 0;
    let merged = 0;
    let replaced = 0;
    const acted = [];
    for (let n = 0; n < 6000; n++) {
      const lines = Array.from({ length: 3 + Math.floor(rnd() * 9) }, () => pick(prefixes) + pick(contents));
      if (rnd() < 0.5) {
        // One begin and one end, as most real files have them, at a random place and depth.
        for (let k = 0; k < lines.length; k++) if (/sfdt:(begin|end)/.test(lines[k])) lines[k] = pick(prefixes) + pick(['text', F, '~~~', 'USER']);
        const i = Math.floor(rnd() * (lines.length - 1));
        const j = i + 1 + Math.floor(rnd() * (lines.length - 1 - i));
        const indent = pick(['', '', '', ' ', '  ', '   ']);
        lines[i] = indent + BEGIN;
        lines[j] = indent + END;
      }
      const text = lines.join('\n') + (rnd() < 0.8 ? '\n' : '');
      // The Markdown reading on its own: a marker line is a marker exactly
      // when the parser has it outside code.
      const { markers } = findMarkers(text);
      const code = codeLines(text);
      const real = new Set(markers.map((m) => m.line));
      const wrong = lines.map((line, k) => k + 1).filter((no) => MARKER_LINE.test(lines[no - 1]) && real.has(no) === code.has(no));
      candidates += lines.filter((line) => MARKER_LINE.test(line)).length;
      disagree += wrong.length;
      // The merge refuses, or goes by a reading the parser shares and
      // changes nothing outside those markers.
      let out;
      try {
        out = mergeManagedBlock(text, 'GENERATED', { file: 'AGENTS.md' });
      } catch (err) {
        expect(err, text).toBeInstanceOf(ManagedBlockError);
        continue;
      }
      merged++;
      if (wrong.length) acted.push(text);
      const written = `${BEGIN}\nGENERATED\n${END}`;
      if (markers.length) {
        replaced++;
        expect(out, text).toBe(text.slice(0, markers[0].start) + written + text.slice(markers[1].end));
      } else expect(out, text).toBe(`${text.replace(/\s*$/, '')}\n\n${written}\n`);
      expect(mergeManagedBlock(out, 'GENERATED', { file: 'AGENTS.md' }), text).toBe(out);
    }
    expect(acted).toEqual([]);
    // The parser departs from the spec in a few places (see blockReader); the
    // reading follows the spec there and the merge refuses.
    expect(disagree / candidates).toBeLessThan(0.002);
    expect(candidates).toBeGreaterThan(5000);
    expect(merged).toBeGreaterThan(2000);
    expect(replaced).toBeGreaterThan(1000);
  }, 120000); // 6,000 files through two parsers: seconds alone, more when the whole suite runs

  it('U168: a file ending inside an unclosed fence is refused instead of hiding a new block in the fence', async () => {
    await expectRefusedTwice('AGENTS.md', `# Mine\n\n\`\`\`bash\nsfdt deploy\n${KEEP}\n`);
  });

  it.each([
    ['U168', 'AGENTS.md'],
    ['G14', 'llms.txt'],
  ])('%s: for %s the command names the line of a fence left open in a list item, in plain output and under --json', (_id, name) => {
    const initial = '# Notes\n\n- Run the tests:\n\n  ```bash\n  npm test\n';
    writeFileSync(path.join(cwd, name), initial);
    const run = (...flags) => spawnSync(process.execPath, [BIN, 'skills', 'export', '--target', 'agents', ...flags], { cwd, encoding: 'utf-8', timeout: 60000 });
    const plain = run();
    expect(plain.status).not.toBe(0);
    expect(plain.stdout + plain.stderr).toContain(`${name}:5 opens a code fence that is never closed`);
    expect(plain.stdout + plain.stderr).not.toMatch(/:undefined/);
    const json = run('--json');
    expect(json.status).not.toBe(0);
    const envelope = JSON.parse(json.stdout);
    expect(envelope.name).toBe('ManagedBlockError');
    expect(envelope.message.startsWith(`${name}:5 opens a code fence that is never closed`)).toBe(true);
    expect(envelope.message).not.toMatch(/undefined/);
    expect(read(name)).toBe(initial);
    expect(existsSync(path.join(cwd, '.agents'))).toBe(false);
  }, 60000); // two runs of the CLI: about a second alone, more when the whole suite runs

  it('U168: under --json a refused export prints one clean error envelope, exits non-zero and changes nothing', () => {
    writeFileSync(path.join(cwd, 'AGENTS.md'), ORPHAN_BEGIN);
    const r = spawnSync(process.execPath, [BIN, 'skills', 'export', '--target', 'agents', '--json'], {
      cwd,
      encoding: 'utf-8',
      timeout: 60000,
    });
    expect(r.status).not.toBe(0);
    const envelope = JSON.parse(r.stdout);
    expect(envelope.status).not.toBe(0);
    expect(envelope.message).toMatch(/AGENTS\.md/);
    expect(envelope.message).toMatch(/sfdt:begin/);
    expect(read('AGENTS.md')).toBe(ORPHAN_BEGIN);
    expect(existsSync(path.join(cwd, 'llms.txt'))).toBe(false);
    expect(existsSync(path.join(cwd, '.agents'))).toBe(false);
  });
});
