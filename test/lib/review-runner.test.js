import { describe, it, expect, vi } from 'vitest';
import {
  parseNameStatus,
  selectReviewFiles,
  collectReviewDiff,
  formatDiffScopeSection,
} from '../../src/lib/review-runner.js';

const NAME_STATUS = [
  'M\tforce-app/main/default/classes/AccountService.cls',
  'A\tforce-app/main/default/classes/AccountServiceTest.cls',
  'M\tforce-app/main/default/staticresources/vendor.resource',
  'A\tforce-app/main/default/staticresources/vendor.resource-meta.xml',
  'M\tpackage-lock.json',
  'M\t.github/workflows/ci.yml',
  'R100\told-app/classes/Legacy.cls\tunpackaged-app/classes/Legacy.cls',
  'D\tforce-app/main/default/classes/Gone.cls',
].join('\n');

function chunk(file, lines) {
  return [`diff --git a/${file} b/${file}`, `--- a/${file}`, `+++ b/${file}`, '@@ -1 +1 @@', ...lines].join('\n');
}

describe('review diff scope (U062)', () => {
  it('U062: only files under package directories are reviewed; lockfiles, CI files and static resources are not', () => {
    const entries = parseNameStatus(NAME_STATUS);
    const { reviewed, excluded } = selectReviewFiles(entries, ['force-app', 'unpackaged-app']);
    expect(reviewed.map((e) => e.path)).toEqual([
      'force-app/main/default/classes/AccountService.cls',
      'force-app/main/default/classes/AccountServiceTest.cls',
      'unpackaged-app/classes/Legacy.cls',
      'force-app/main/default/classes/Gone.cls',
    ]);
    const why = Object.fromEntries(excluded.map((e) => [e.path, e.reason]));
    expect(why['package-lock.json']).toBe('outside package directories');
    expect(why['.github/workflows/ci.yml']).toBe('outside package directories');
    expect(why['force-app/main/default/staticresources/vendor.resource']).toBe('static resource');
    expect(why['force-app/main/default/staticresources/vendor.resource-meta.xml']).toBe('static resource');
  });

  it('U062: a package directory given as ./force-app/ matches, and a sibling force-app-old does not', () => {
    const entries = parseNameStatus('M\tforce-app-old/classes/A.cls\nM\tforce-app/classes/B.cls');
    const { reviewed } = selectReviewFiles(entries, ['./force-app/']);
    expect(reviewed.map((e) => e.path)).toEqual(['force-app/classes/B.cls']);
  });

  it('U062: the diff is asked for the reviewed paths only and capped by size, naming what was left out', async () => {
    const big = chunk('force-app/classes/B.cls', Array.from({ length: 400 }, (_, i) => `+line ${i} ${'x'.repeat(40)}`));
    const small = chunk('force-app/classes/A.cls', ['+small change']);
    const execaFn = vi.fn().mockResolvedValue({ stdout: `${small}\n${big}`, exitCode: 0 });
    const files = [{ path: 'force-app/classes/A.cls' }, { path: 'force-app/classes/B.cls' }];

    const out = await collectReviewDiff({ projectRoot: '/p', base: 'main', files, maxBytes: 4096, execaFn });

    expect(execaFn).toHaveBeenCalledWith(
      'git',
      ['diff', 'main...HEAD', '--', 'force-app/classes/A.cls', 'force-app/classes/B.cls'],
      expect.objectContaining({ cwd: '/p' }),
    );
    expect(out.diff).toContain('+small change');
    expect(out.diff).not.toContain('line 399');
    expect(out.omitted).toEqual(['force-app/classes/B.cls']);
    expect(Buffer.byteLength(out.diff)).toBeLessThanOrEqual(4096);
  });

  it('U062: a single file larger than the cap is cut, not dropped', async () => {
    const big = chunk('force-app/classes/B.cls', Array.from({ length: 400 }, (_, i) => `+line ${i} ${'x'.repeat(40)}`));
    const execaFn = vi.fn().mockResolvedValue({ stdout: big, exitCode: 0 });
    const out = await collectReviewDiff({
      projectRoot: '/p',
      base: 'main',
      files: [{ path: 'force-app/classes/B.cls' }],
      maxBytes: 2048,
      execaFn,
    });
    expect(out.truncated).toEqual(['force-app/classes/B.cls']);
    expect(out.diff).toContain('+line 0');
    expect(out.diff).toContain('[sfdt: diff of this file cut at the size cap]');
    expect(Buffer.byteLength(out.diff)).toBeLessThanOrEqual(2048 + 100);
  });

  it('U062: the scope section tells the model what it did not get', () => {
    const text = formatDiffScopeSection({
      packageDirs: ['force-app'],
      reviewed: [{ path: 'a' }, { path: 'b' }],
      excluded: [
        { path: 'package-lock.json', reason: 'outside package directories' },
        { path: 'force-app/main/default/staticresources/x.resource', reason: 'static resource' },
      ],
      omitted: ['force-app/classes/B.cls'],
      truncated: [],
      maxBytes: 256 * 1024,
    });
    expect(text).toContain('## DIFF SCOPE');
    expect(text).toContain('2 changed files under force-app');
    expect(text).toContain('1 outside package directories');
    expect(text).toContain('1 static resource');
    expect(text).toContain('force-app/classes/B.cls');
    expect(text).toContain('256 KB');
  });
});
