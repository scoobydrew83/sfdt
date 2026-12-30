import { beforeEach, describe, expect, it, vi } from 'vitest';
import path from 'path';

vi.mock('../../src/lib/exec.js', () => ({ execa: vi.fn() }));
vi.mock('../../src/lib/git-utils.js', async (original) => ({ ...(await original()), listLinksAtRef: vi.fn() }));
vi.mock('fs-extra', () => ({ default: { readlink: vi.fn(), readFile: vi.fn(), realpath: { native: vi.fn() } } }));
import fs from 'fs-extra';
import { execa } from '../../src/lib/exec.js';
import { listLinksAtRef } from '../../src/lib/git-utils.js';
import { changedLinks } from '../../src/lib/changed-links.js';

const ROOT = '/repo';
let targets;
let changed;
let ignoreCase;
const run = () => changedLinks(ROOT, ['app'], 'base', []);

beforeEach(() => {
  ignoreCase = 'false';
  execa.mockImplementation(async (_cmd, args) => ({
    exitCode: 0,
    stdout: { 'rev-parse': `${ROOT}\n\n`, config: ignoreCase, diff: changed.map((f) => `${f}\0`).join('') }[args[0]],
  }));
  listLinksAtRef.mockImplementation(async () => Object.keys(targets).map((p) => ({ path: p, commit: null })));
  fs.readlink.mockImplementation(async (file) => targets[path.relative(ROOT, file)]);
  fs.realpath.native.mockRejectedValue(new Error('ENOENT'));
});

describe('changedLinks', () => {
  it('keeps two links apart whose names differ in letter case only', async () => {
    targets = { 'app/B.cls': '../docs/bad.txt', 'app/b.cls': '../docs/good.txt' };
    changed = ['docs/bad.txt'];
    expect(await run()).toEqual(['app/B.cls']);
    targets = { 'app/b.cls': '../docs/good.txt', 'app/B.cls': '../docs/bad.txt' };
    expect(await run()).toEqual(['app/B.cls']);
  });

  it('ignores letter case where the file system does', async () => {
    ignoreCase = 'true';
    targets = { 'app/B.cls': '../DOCS/Bad.txt' };
    changed = ['docs/bad.txt'];
    expect(await run()).toEqual(['app/B.cls']);
  });

  it('ends on links that lead to each other', async () => {
    targets = { 'app/a': 'b', 'app/b': 'a' };
    changed = ['docs/bad.txt'];
    expect(await run()).toEqual([]);
  });
});
