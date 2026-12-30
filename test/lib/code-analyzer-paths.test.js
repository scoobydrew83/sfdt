import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import fs from 'fs-extra';
import os from 'node:os';
import path from 'node:path';

const calls = vi.hoisted(() => []);
vi.mock('../../src/lib/exec.js', () => ({
  execa: vi.fn(async (command, args) => {
    calls.push(args);
    return { exitCode: 0, stdout: '', stderr: '' };
  }),
}));

import { runCodeAnalyzer as runForGate } from '../../src/lib/quality-gate.js';
import { runCodeAnalyzer as runForReview } from '../../src/lib/review-runner.js';

let root;
beforeEach(async () => {
  calls.length = 0;
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'sfdt-analyzer-paths-'));
});
afterEach(() => fs.remove(root));

const splitLikeSf = (args, flag) =>
  args.flatMap((arg, i) => (args[i - 1] === flag ? arg.split(/(?<!\\),/).map((v) => path.posix.normalize(v.trim().replaceAll('\\,', ','))) : []));

const FILE = 'force-app/main/util,core/Evil.cls';

it('passes a path with a comma as one path: the gate', async () => {
  await runForGate(root, [FILE, ' force-app/A.cls']);
  expect(splitLikeSf(calls.at(-1), '--target')).toEqual([FILE, ' force-app/A.cls']);
});

it.each(['force-app/main/{1..3}*/Evil.cls', 'force-app/main/x\\y/Evil.cls'])('does not scan a path that Code Analyzer reads as another one: %s', async (file) => {
  const gate = await runForGate(root, ['force-app/A.cls', file]);
  const review = await runForReview({ projectRoot: root, packageDirs: ['force-app'], files: [{ status: 'A', path: file }] });
  for (const run of [gate, review]) expect(run).toEqual({ status: 'skipped', reason: expect.stringContaining(file) });
  expect(calls).toEqual([]);
});

it.each([
  ['two files', ['force-app/foo.cls', 'force-app/Foo.cls'], []],
  ['a file and a folder', ['force-app/x', 'force-app/X/Evil.cls'], ['force-app/x']],
])('does not scan paths that differ only in letter case: %s', async (_name, clash, stillScanned) => {
  const gate = await runForGate(root, ['force-app/A.cls', ...clash]);
  expect(gate).toEqual({ status: 'skipped', reason: expect.stringContaining('ignores letter case') });
  expect(calls).toEqual([]);

  const execaFn = async (command, args) => {
    calls.push(args);
    if (args.includes('--output-file')) await fs.writeJson(args[args.indexOf('--output-file') + 1], { runDir: root, violations: [] });
    return { exitCode: 0, stdout: JSON.stringify([{ name: '@salesforce/plugin-code-analyzer', version: '5.17.0' }]), stderr: '' };
  };
  const files = ['force-app/A.cls', ...clash].map((name) => ({ status: 'A', path: name }));
  const review = await runForReview({ projectRoot: root, packageDirs: ['force-app'], files, execaFn });
  expect(splitLikeSf(calls.at(-1), '--target')).toEqual(['force-app/A.cls', ...stillScanned]);
  expect(review).toMatchObject({ status: 'incomplete', problems: [expect.stringContaining('ignores letter case')] });
});

it('scans a folder together with a folder inside it', async () => {
  await runForGate(root, ['force-app', 'force-app/main', '.']);
  expect(splitLikeSf(calls.at(-1), '--target')).toEqual(['force-app', 'force-app/main', '.']);
});

it('a review names the path it cannot scan, without control characters, and scans the rest', async () => {
  const file = 'force-app/main/x*\u001b[2J\u202e/Evil.cls';
  const execaFn = async (command, args) => {
    calls.push(args);
    const out = args[args.indexOf('--output-file') + 1];
    if (args.includes('--output-file')) await fs.writeJson(out, { runDir: root, violations: [] });
    return { exitCode: 0, stdout: JSON.stringify([{ name: '@salesforce/plugin-code-analyzer', version: '5.17.0' }]), stderr: '' };
  };
  const files = [FILE, file].map((name) => ({ status: 'A', path: name }));
  const run = await runForReview({ projectRoot: root, packageDirs: ['force-app'], files, execaFn });
  expect(splitLikeSf(calls.at(-1), '--target')).toEqual([FILE]);
  expect(run.status).toBe('incomplete');
  expect(run.problems).toEqual([expect.stringContaining('force-app/main/x*')]);
  expect(run.problems[0]).not.toMatch(/[\u001b\u202e]/);
});

it('passes a path with a comma as one path: the review', async () => {
  const execaFn = async (command, args) => {
    calls.push(args);
    return { exitCode: 0, stdout: JSON.stringify([{ name: '@salesforce/plugin-code-analyzer', version: '5.17.0' }]), stderr: '' };
  };
  await runForReview({ projectRoot: root, packageDirs: ['force,app'], files: [{ status: 'A', path: FILE }], execaFn });
  expect(splitLikeSf(calls.at(-1), '--target')).toEqual([FILE]);
  expect(splitLikeSf(calls.at(-1), '--workspace')).toEqual(['force,app']);
});
