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
  args.flatMap((arg, i) => (args[i - 1] === flag ? arg.split(/(?<!\\),/).map((v) => v.replaceAll('\\,', ',')) : []));

const FILE = 'force-app/main/util,core/Evil.cls';

it('passes a path with a comma as one path: the gate', async () => {
  await runForGate(root, [FILE, 'force-app/A.cls']);
  expect(splitLikeSf(calls.at(-1), '--target')).toEqual([FILE, 'force-app/A.cls']);
});

it('does not scan a path that sf reads as a pattern', async () => {
  const file = 'force-app/main/{1..3}*/Evil.cls';
  const gate = await runForGate(root, ['force-app/A.cls', file]);
  const review = await runForReview({ projectRoot: root, packageDirs: ['force-app'], files: [{ status: 'A', path: file }] });
  for (const run of [gate, review]) expect(run).toEqual({ status: 'skipped', reason: expect.stringContaining(file) });
  expect(calls).toEqual([]);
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
