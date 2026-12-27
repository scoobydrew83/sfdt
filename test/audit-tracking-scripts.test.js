import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const build = path.join(repo, 'docs/analysis/salesforce-currency-audit-2026-12/build');
const { boxes, findBuildIssue, listAll, outsideRepo, parseArgs } = await import(pathToFileURL(path.join(build, 'lib.mjs')).href);

describe('scripts that track the currency audit on GitHub', () => {
  let dir;
  beforeEach(() => { dir = mkdtempSync(path.join(tmpdir(), 'sfdt-audit-')); });
  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(dir, { recursive: true, force: true });
  });

  it('refuses an option it does not know, so a typing error starts no real run', () => {
    const argv = process.argv;
    try {
      process.argv = ['node', 'x', '--aply'];
      expect(() => parseArgs({ '--apply': 'flag' }, 'usage')).toThrow(/Unknown option --aply/);
    } finally {
      process.argv = argv;
    }
  });

  it('writes no file that names the repository into the repository', () => {
    expect(() => outsideRepo(path.join(build, 'out'), '--out')).toThrow(/outside the repository/);
    expect(outsideRepo(dir, '--out')).toBe(dir);
    const data = path.join(dir, 'progress.json');
    writeFileSync(data, '{}');
    const page = spawnSync(process.execPath, [path.join(build, 'progress-page.mjs'), '--data', data, '--out', path.join(build, 'no/such/folder')], { encoding: 'utf8' });
    expect(page.status).not.toBe(0);
    expect(page.stderr).toMatch(/outside any git repository/);
  });

  it('finds an issue by the marker at its start, and not by a quote of the marker', () => {
    const marker = '<!-- currency-build:tracker -->';
    const quote = { title: 'a question', body: `What is ${marker}?`, labels: [] };
    const real = { title: 'renamed', body: `${marker}\ntext`, labels: [] };
    const bare = { title: 'renamed', body: 'Progress page: x', labels: [{ name: 'tracker' }] };
    expect(findBuildIssue([quote, real], 'tracker')).toBe(real);
    expect(findBuildIssue([quote, bare], 'tracker')).toBe(bare);
    expect(findBuildIssue([quote], 'tracker')).toBeNull();
  });

  it('counts a ticked box marked as not planned by itself', () => {
    const found = boxes('- [x] **U1** done\n- [x] **U2** not planned (DEC-16)\n- [ ] **U3** open', 'U\\d+');
    expect([[...found.ticked], [...found.notPlanned], [...found.open]]).toEqual([['U1'], ['U2'], ['U3']]);
  });

  it('reads every page of a list from GitHub', () => {
    const gh = path.join(dir, 'gh');
    writeFileSync(gh, '#!/bin/sh\ncase "$4" in *"&page=1") n=100 ;; *) n=1 ;; esac\nprintf "[0"; i=1; while [ $i -lt $n ]; do printf ",0"; i=$((i+1)); done; printf "]"\n');
    chmodSync(gh, 0o755);
    vi.stubEnv('PATH', `${dir}${path.delimiter}${process.env.PATH}`);
    expect(listAll('repos/a/b/issues?state=all')).toHaveLength(101);
  });

  it('puts no HTML tag and no mention from the audit into an issue', () => {
    const run = spawnSync(process.execPath, [path.join(build, 'seed-tracking.mjs'), '--offline', '--repo', 'a/b', '--dump', dir], { encoding: 'utf8' });
    expect(run.stderr).toBe('');
    expect(run.status).toBe(0);
  });
});
