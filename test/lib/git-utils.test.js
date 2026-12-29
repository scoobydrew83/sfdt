import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('execa', () => ({
  execa: vi.fn(),
}));

import { execa } from 'execa';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  isSafeGitRef,
  resolveBaseRef,
  diffNameStatus,
  listFilesAtRef,
  listLinksAtRef,
  showFileAtRef,
  resolveCommitId,
} from '../../src/lib/git-utils.js';

beforeEach(() => {
  vi.resetAllMocks();
});

describe('isSafeGitRef', () => {
  it('accepts branch names, SHAs, and rev syntax', () => {
    expect(isSafeGitRef('main')).toBe(true);
    expect(isSafeGitRef('feature/my-branch')).toBe(true);
    expect(isSafeGitRef('v1.2.3')).toBe(true);
    expect(isSafeGitRef('abc1234')).toBe(true);
    expect(isSafeGitRef('HEAD~2')).toBe(true);
    expect(isSafeGitRef('main@{upstream}')).toBe(true);
  });

  it('rejects refs starting with "-" (git option flags)', () => {
    expect(isSafeGitRef('--output=/tmp/x')).toBe(false);
    expect(isSafeGitRef('-c')).toBe(false);
  });

  it('rejects shell metacharacters, whitespace, and non-strings', () => {
    expect(isSafeGitRef('main; rm -rf /')).toBe(false);
    expect(isSafeGitRef('$(whoami)')).toBe(false);
    expect(isSafeGitRef('main head')).toBe(false);
    expect(isSafeGitRef('')).toBe(false);
    expect(isSafeGitRef(undefined)).toBe(false);
    expect(isSafeGitRef(null)).toBe(false);
  });

  it('rejects refs containing ".." (path-traversal / range syntax)', () => {
    expect(isSafeGitRef('..')).toBe(false);
    expect(isSafeGitRef('../../etc/passwd')).toBe(false);
    expect(isSafeGitRef('main..HEAD')).toBe(false);
    expect(isSafeGitRef('a/../b')).toBe(false);
  });
});

describe('resolveBaseRef', () => {
  it('returns commit SHAs as-is without invoking git', async () => {
    const sha = 'a'.repeat(40);
    expect(await resolveBaseRef(sha, 'HEAD', '/repo')).toBe(sha);
    expect(await resolveBaseRef('abc1234', 'HEAD', '/repo')).toBe('abc1234');
    expect(execa).not.toHaveBeenCalled();
  });

  it('returns the merge-base when git resolves one', async () => {
    execa.mockResolvedValueOnce({ exitCode: 1, stdout: '', stderr: '' }).mockResolvedValueOnce({ exitCode: 1, stdout: '', stderr: '' }).mockResolvedValueOnce({ exitCode: 0, stdout: 'deadbee\n' });
    const result = await resolveBaseRef('main', 'HEAD', '/repo');
    expect(execa).toHaveBeenCalledWith(
      'git',
      ['merge-base', 'main', 'HEAD'],
      { cwd: '/repo', reject: false },
    );
    expect(result).toBe('deadbee');
  });

  it('falls back to the base ref when merge-base fails', async () => {
    execa.mockResolvedValueOnce({ exitCode: 1, stdout: '', stderr: '' }).mockResolvedValueOnce({ exitCode: 1, stdout: '', stderr: '' }).mockResolvedValueOnce({ exitCode: 1, stdout: '' });
    expect(await resolveBaseRef('main', 'HEAD', '/repo')).toBe('main');
  });
});

describe('diffNameStatus', () => {
  it('U009: asks git for NUL-separated paths relative to the project, so no path is ever quoted', async () => {
    execa.mockResolvedValueOnce({ exitCode: 0, stdout: 'M\0force-app/x\0', stderr: '' });
    await diffNameStatus('main', 'HEAD', ['force-app/'], '/repo/apps/crm');
    const [, args, options] = execa.mock.calls[0];
    expect(args.slice(0, 4)).toEqual(['diff', '--name-status', '-z', '--relative']);
    expect(options.cwd).toBe('/repo/apps/crm');
    expect(options.stripFinalNewline).toBe(false);
  });

  it('runs git diff --name-status scoped to the given paths', async () => {
    execa.mockResolvedValueOnce({ exitCode: 0, stdout: 'M\tforce-app/x', stderr: '' });
    const result = await diffNameStatus('main', 'HEAD', ['force-app/'], '/repo');
    expect(execa).toHaveBeenCalledWith(
      'git',
      ['diff', '--name-status', '-z', '--relative', 'main', 'HEAD', '--', 'force-app/'],
      expect.objectContaining({ cwd: '/repo', reject: false, stripFinalNewline: false }),
    );
    expect(result.stdout).toContain('force-app/x');
  });
});

describe('listFilesAtRef', () => {
  it('U009: reads the tree NUL-separated and relative to the project, and returns the names as they are', async () => {
    const names = ['force-app/lwc/card/aperçu.html', 'force-app/lwc/card/a b"c\\d\te.css', 'force-app/classes/A.cls'];
    execa.mockResolvedValueOnce({ exitCode: 0, stdout: names.map((n) => `${n}\0`).join(''), stderr: '' });

    expect(await listFilesAtRef('HEAD', ['force-app/'], '/repo/apps/crm')).toEqual(names);

    const [command, args, options] = execa.mock.calls[0];
    expect(command).toBe('git');
    expect(args).toEqual(['ls-tree', '-r', '--name-only', '-z', 'HEAD', '--', 'force-app/']);
    expect(options.cwd).toBe('/repo/apps/crm');
    expect(options.stripFinalNewline).toBe(false);
  });

  it('returns null when git cannot list the ref, or the ref is not safe to pass on', async () => {
    execa.mockResolvedValueOnce({ exitCode: 128, stdout: '', stderr: 'fatal: Not a valid object name' });
    expect(await listFilesAtRef('nope', ['force-app/'], '/repo')).toBeNull();
    expect(await listFilesAtRef('--output=x', ['force-app/'], '/repo')).toBeNull();
    expect(execa).toHaveBeenCalledTimes(1);
  });
});

it('lists a path that looks like pathspec magic as the path it is', async () => {
  const { execa: real } = await vi.importActual('execa');
  execa.mockImplementation(real);
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sfdt-git-utils-')));
  const git = (...args) => real('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd: root });
  fs.mkdirSync(path.join(root, ':'));
  fs.symlinkSync('../target', path.join(root, ':/x'));
  fs.writeFileSync(path.join(root, 'x'), 'a file');
  await git('init', '-q');
  await git('add', '-A');
  await git('commit', '-q', '-m', 'first');
  const files = await listFilesAtRef('HEAD', [':/x'], root);
  const links = await listLinksAtRef('HEAD', [':/x'], root);
  fs.rmSync(root, { recursive: true, force: true });
  expect(files).toEqual([':/x']);
  expect(links).toEqual([{ path: ':/x', commit: null }]);
});

describe('showFileAtRef', () => {
  it('reads the path from the project directory, not from the repository root', async () => {
    execa.mockResolvedValueOnce({ exitCode: 0, stdout: 'text\n', stderr: '' });
    expect(await showFileAtRef('HEAD', 'force-app/labels/aperçu.labels-meta.xml', '/repo/apps/crm')).toBe('text\n');
    expect(execa.mock.calls[0][1]).toEqual(['show', 'HEAD:./force-app/labels/aperçu.labels-meta.xml']);
    expect(execa.mock.calls[0][2].cwd).toBe('/repo/apps/crm');
  });

  it('returns null when the file is not at the ref', async () => {
    execa.mockResolvedValueOnce({ exitCode: 128, stdout: '', stderr: 'fatal: path does not exist' });
    expect(await showFileAtRef('HEAD', 'nope.txt', '/repo')).toBeNull();
  });
});

describe('resolveCommitId', () => {
  const ID = '0123456789abcdef0123456789abcdef01234567';

  it('V06: asks git for the commit a ref names, the ref as one argument of an argument array', async () => {
    execa.mockResolvedValue({ exitCode: 0, stdout: `${ID}\n` });

    expect(await resolveCommitId('v1.0.0+build.1', '/repo')).toBe(ID);
    expect(execa).toHaveBeenCalledWith(
      'git',
      ['rev-parse', '--verify', '--quiet', 'v1.0.0+build.1^{commit}'],
      expect.objectContaining({ cwd: '/repo', reject: false }),
    );
    expect(execa.mock.calls[0][2].shell).toBeUndefined();
  });

  it('V06: returns null when git names no commit, and never hands git a value it would read as an option', async () => {
    execa.mockResolvedValue({ exitCode: 1, stdout: '' });
    expect(await resolveCommitId('v9.9.9+none', '/repo')).toBeNull();

    execa.mockResolvedValue({ exitCode: 0, stdout: 'not an id\n' });
    expect(await resolveCommitId('odd', '/repo')).toBeNull();

    execa.mockClear();
    execa.mockResolvedValue({ exitCode: 0, stdout: `${ID}\n` });
    for (const ref of ['--output=/tmp/x', '-c', '', undefined, 'line\nbreak', 'nul\0byte']) {
      expect(await resolveCommitId(ref, '/repo'), String(ref)).toBeNull();
    }
    expect(execa).not.toHaveBeenCalled();
  });
});

describe('listLinksAtRef', () => {
  it('returns the symlinks and submodules of a ref', async () => {
    execa.mockResolvedValue({ exitCode: 0, stdout: ['100644 blob a\ta.cls', '120000 blob b\tlink', '160000 commit c\tsub mod', ''].join('\0') });
    expect(await listLinksAtRef('HEAD', ['.'], '/repo')).toEqual([
      { path: 'link', commit: null },
      { path: 'sub mod', commit: 'c' },
    ]);
  });

  it('returns null, not an empty list, when git fails', async () => {
    execa.mockResolvedValue({ exitCode: 128, stdout: '' });
    expect(await listLinksAtRef('HEAD', ['.'], '/repo')).toBeNull();
    expect(await listLinksAtRef('--output=x', ['.'], '/repo')).toBeNull();
  });
});
