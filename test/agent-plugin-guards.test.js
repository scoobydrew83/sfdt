import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { spawn } from 'node:child_process';
import fs, { lstatSync, opendirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { decide } from '../agent-plugin/hooks/sfdt-confirm.mjs';

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, lstatSync: vi.fn(actual.lstatSync), opendirSync: vi.fn(actual.opendirSync) };
});

const HOOK = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'agent-plugin', 'hooks', 'sfdt-confirm.mjs');

let dir;
beforeEach(() => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'hook-guards-')));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const file = (name, content, encoding = 'utf8') => {
  fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
  fs.writeFileSync(path.join(dir, name), content, encoding);
};
const asks = (command, cwd = dir) => Boolean(decide({ tool_name: 'Bash', tool_input: { command }, cwd })?.confirm);

describe('sfdt confirmation hook: what the files behind a command lead to', () => {
  it('follows a script that is saved as UTF-16', () => {
    file('run', '#!/bin/sh\nbash ./inner\n', 'utf16le');
    file('inner', 'sfdt deploy\n');
    expect(asks('./run')).toBe(true);
  });

  it('never looks at a path under /proc, /sys or /dev', () => {
    lstatSync.mockClear();
    opendirSync.mockClear();
    asks('bash /proc/self/mem /sys/kernel/notes /dev/zero && for f in /dev/*; do cat "$f"; done && cat ./plain');
    const seen = [...lstatSync.mock.calls, ...opendirSync.mock.calls].map(([p]) => String(p));
    expect(seen).toContain(path.join(dir, 'plain'));
    expect(seen.filter((p) => /^\/(?:proc|sys|dev)(?:\/|$)/.test(p))).toEqual([]);
  });

  it('reads the files nearby when the program is a word too long to look at', () => {
    file('ship', '#!/bin/sh\nsfdt deploy\n');
    expect(asks(`bash ./${'x'.repeat(100)}`)).toBe(false);
    expect(asks(`bash ./${'x'.repeat(5000)}`)).toBe(true);
  });

  it('looks up a bare pattern again once a script turns out to call an interpreter', () => {
    file('a', '#!/bin/sh\nbash ./b\n');
    file('b', 'echo done\n');
    file('ship1', 'sfdt deploy\n');
    expect(asks('echo ship* && ./a')).toBe(true);
  });

  it('lets a harmless call through the launcher that a package manager writes for sfdt', () => {
    file('node_modules/.bin/sfdt', '#!/bin/sh\nexec node "$basedir/../@sfdt/cli/bin/sfdt.js" "$@"\n');
    expect(asks('./node_modules/.bin/sfdt doctor')).toBe(false);
  });

  it('goes one folder up for "cd ..", not all the way to the root', () => {
    file('x.sh', 'sfdt deploy\n');
    file('a/b/keep', '');
    expect(asks('cd .. && ls x.sh', path.join(dir, 'a', 'b'))).toBe(false);
    expect(asks('cd .. && ls x.sh', path.join(dir, 'a'))).toBe(true);
  });

  it('asks when something in the hook throws outside of a call', async () => {
    file('throws.mjs', "setTimeout(() => { throw new Error('unexpected'); }, 100);\n");
    const child = spawn(process.execPath, ['--import', pathToFileURL(path.join(dir, 'throws.mjs')).href, HOOK, '--agent', 'claude']);
    let out = '';
    child.stdout.on('data', (chunk) => (out += chunk));
    await new Promise((resolve) => child.on('close', resolve));
    expect(JSON.parse(out).hookSpecificOutput).toMatchObject({ permissionDecision: 'ask', permissionDecisionReason: expect.stringContaining('unexpected') });
  });
});
