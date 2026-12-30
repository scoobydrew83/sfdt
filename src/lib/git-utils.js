import fs from 'node:fs/promises';
import { realpath } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { execa } from './exec.js';
import { showControlChars } from './control-chars.js';

// GUARD(test: test/lib/git-utils.test.js::rejects refs containing ".."): a leading dash is a git option, and .. a range
const GIT_LIST_BUFFER = 512 * 1024 * 1024;

export const SAFE_GIT_REF_PATTERN = /^(?!.*\.\.)[A-Za-z0-9._/~^@:{}][A-Za-z0-9._/~^@:{}-]*$/;

export function isSafeGitRef(ref) {
  return typeof ref === 'string' && SAFE_GIT_REF_PATTERN.test(ref);
}

/**
 * The commit that `base` names, found by exact ref names: a remote branch
 * first, then a local branch or a tag, also with a suffix such as `~1`. A
 * name that is no branch or tag (a commit id, HEAD) is returned as it is.
 * Throws when it cannot tell which of two commits is meant.
 */
export async function branchRef(base, cwd) {
  const [, name, suffix] = /^(.+?)((?:[~^]|@\{).*)?$/s.exec(base) ?? [null, base];
  if (/^([0-9a-f]{40}|[0-9a-f]{64}|@|([A-Z]+_)?HEAD)$/.test(name)) return base;
  const [remote, remoteHead, branch, tag] = [`refs/remotes/${name}`, `refs/remotes/${name}/HEAD`, `refs/heads/${name}`, `refs/tags/${name}`];
  const places = name.startsWith('refs/') ? [name] : [`refs/${name}`, remote, remoteHead, branch, tag];
  // GUARD(test: test/lib/base-ref.test.js::a tag with the name of the base branch does not replace it): git takes a tag before a branch of the same name, and also one named refs/remotes/main
  const listed = await execa('git', ['for-each-ref', '--format=%(refname)', ...places], { cwd, reject: false });
  const names = listed.exitCode === 0 ? (listed.stdout || '').split('\n') : [];
  const found = places.filter((place) => names.includes(place));
  if (!found.length) {
    if (name.startsWith('refs/')) throw new Error(`git has no ref named exactly "${name}"`);
    return base;
  }
  // GUARD(test: test/lib/base-ref.test.js::does not guess between two commits): the author of a branch chooses its name, and a name like a commit id or a release tag would hide the changes
  if (/^[0-9a-f]{4,}$/i.test(name) && (await commitWithPrefix(name, cwd))) {
    throw new Error(`"${name}" is both a commit id and the name of ${found[0]}: write the full commit id or ${found[0]}`);
  }
  const commits = await Promise.all(found.map((ref) => resolveCommitId(`${ref}${suffix ?? ''}`, cwd)));
  if (found[0] === branch && found.includes(tag) && commits[0] !== commits[1]) {
    throw new Error(`"${name}" is both a branch and a tag: write ${branch} or ${tag}`);
  }
  return commits[0] ?? base;
}

async function commitWithPrefix(prefix, cwd) {
  const listed = await execa('git', ['rev-parse', `--disambiguate=${prefix}`], { cwd, reject: false });
  if (listed.exitCode !== 0 || !listed.stdout?.trim()) return false;
  const types = await execa('git', ['cat-file', '--batch-check=%(objecttype)'], { cwd, reject: false, input: `${listed.stdout.trim()}\n` });
  return types.exitCode !== 0 || (types.stdout || '').split('\n').includes('commit');
}

/**
 * Resolve a diff base ref. If the caller passed a branch name, prefer the
 * merge-base with head so the diff excludes changes already on the base
 * branch. Commit SHAs are trusted as-is.
 *
 * @param {string} base - Base ref (branch name or SHA)
 * @param {string} head - Head ref
 * @param {string} cwd - Repository root
 * @returns {Promise<string>} merge-base SHA, or the ref when there is none
 */
export async function resolveBaseRef(base, head, cwd) {
  const ref = await branchRef(base, cwd);
  if (/^[0-9a-f]{7,40}$/i.test(base)) return ref;
  const mergeBase = await execa('git', ['merge-base', ref, head], { cwd, reject: false });
  if (mergeBase.exitCode === 0 && mergeBase.stdout.trim()) {
    return mergeBase.stdout.trim();
  }
  return ref;
}

/**
 * Run `git diff --name-status -z --relative <base> <head> -- <paths...>`.
 * Does not throw on non-zero exit; callers inspect exitCode/stderr.
 *
 * `-z` matters: without it git wraps every path that holds a non-ASCII
 * character, a double quote, a backslash or a control character in quotes and
 * escapes it, and such a string is not the path any more. The output is
 * NUL-separated fields (`M\0path\0`, `R100\0old\0new\0`); read it with
 * parseNameStatus (src/lib/metadata-mapper.js), never by splitting lines.
 *
 * `--relative` makes the paths relative to `cwd`, like the ones
 * listFilesAtRef returns, also when the project sits in a subdirectory of the
 * repository.
 *
 * @param {string} base
 * @param {string} head
 * @param {string[]} paths - Path prefixes to scope the diff, relative to `cwd`
 * @param {string} cwd - Project root (inside the repository)
 * @returns {Promise<import('execa').Result>}
 */
export async function diffNameStatus(base, head, paths, cwd) {
  return execa(
    'git',
    ['diff', '--name-status', '-z', '--relative', base, head, '--', ...paths],
    { cwd, reject: false, stripFinalNewline: false, maxBuffer: GIT_LIST_BUFFER },
  );
}

/**
 * The newest release tag (`v*`), by version order rather than by date.
 * @returns {Promise<string>} The tag, or '' when there is none
 */
export async function getLatestReleaseTag(cwd) {
  const result = await execa('git', ['tag', '--list', 'v*', '--sort=-version:refname'], {
    cwd,
    reject: false,
  });
  if (result.exitCode !== 0) return '';
  return (result.stdout || '').split('\n').map((l) => l.trim()).filter(Boolean)[0] ?? '';
}

/** True when a tag with exactly this name exists. */
export async function tagExists(tag, cwd) {
  const result = await execa('git', ['tag', '--list'], { cwd, reject: false });
  if (result.exitCode !== 0) return false;
  return (result.stdout || '').split('\n').some((l) => l.trim() === tag);
}

/** True when tracked files have no staged or unstaged change against HEAD. */
export async function isGitClean(cwd) {
  const result = await execa('git', ['diff-index', '--quiet', 'HEAD', '--'], { cwd, reject: false });
  return result.exitCode === 0;
}

/** True when `cwd` is inside a git repository. */
export async function isGitRepo(cwd) {
  const result = await execa('git', ['rev-parse', '--git-dir'], { cwd, reject: false });
  return result.exitCode === 0;
}

/**
 * The commit where the current branch left `baseBranch`.
 * @returns {Promise<string>} The SHA, or '' when git cannot name one
 */
export async function getBranchDivergencePoint(baseBranch = 'main', cwd) {
  if (!isSafeGitRef(baseBranch)) return '';
  const result = await execa('git', ['merge-base', await branchRef(baseBranch, cwd), 'HEAD'], { cwd, reject: false });
  return result.exitCode === 0 ? (result.stdout || '').trim() : '';
}

/** The current branch name (`HEAD` when detached). */
export async function getCurrentBranch(cwd) {
  const result = await execa('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd, reject: false });
  return result.exitCode === 0 ? (result.stdout || '').trim() : '';
}

/**
 * The commit id a ref names, as git itself resolves it
 * (`git rev-parse --verify <ref>^{commit}`). An annotated tag is followed to
 * its commit; a blob, a tree or a range names no commit.
 *
 * For a ref whose name isSafeGitRef does not accept, such as the tag
 * `v1.0.0+build.1`: the id is safe to pass on where the name is not. The name
 * reaches git as one argument of an argument array, never through a shell,
 * and a value git would read as an option is not handed over at all.
 *
 * @param {string} ref
 * @param {string} cwd - Inside the repository
 * @returns {Promise<string|null>} null when git names no commit for it
 */
export async function resolveCommitId(ref, cwd) {
  if (typeof ref !== 'string' || ref === '' || ref.startsWith('-') || /[\x00-\x1f\x7f]/.test(ref)) return null;
  const result = await execa('git', ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], {
    cwd,
    reject: false,
  });
  const id = result.exitCode === 0 ? (result.stdout || '').trim() : '';
  return /^[0-9a-f]{40,64}$/.test(id) ? id : null;
}

// GUARD(test: test/lib/git-utils.test.js::lists a path that looks like pathspec magic as the path it is): git would read `:/x` as x in the repository root
const LITERAL_PATHS = { GIT_LITERAL_PATHSPECS: '1' };

/**
 * Every file under `paths` at a ref, relative to `cwd`. Read NUL-separated
 * (`-z`), so a name is never quoted or escaped whatever characters it holds.
 *
 * @param {string} ref
 * @param {string[]} paths - Directory prefixes, relative to `cwd`
 * @param {string} cwd - Project root (inside the repository)
 * @returns {Promise<string[]|null>} null when git cannot list the ref
 */
export async function listFilesAtRef(ref, paths, cwd) {
  if (!isSafeGitRef(ref)) return null;
  const result = await execa(
    'git',
    ['ls-tree', '-r', '--name-only', '-z', ref, '--', ...paths],
    { cwd, env: LITERAL_PATHS, reject: false, stripFinalNewline: false, maxBuffer: GIT_LIST_BUFFER },
  );
  if (result.exitCode !== 0) return null;
  return [...new Set((result.stdout || '').split('\0').filter(Boolean))];
}

/**
 * The symlinks and submodules at a ref. Git lists each as one entry and never
 * the files behind it. `commit` is the one a submodule is at, null for a symlink.
 * @returns {Promise<Array<{ path: string, commit: string|null }>|null>} null when git cannot list them
 */
export async function listLinksAtRef(ref, paths, cwd, env = {}) {
  if (!isSafeGitRef(ref)) return null;
  const result = await execa(
    'git',
    ['ls-tree', '-r', '-z', ref, '--', ...paths],
    { cwd, env: { ...env, ...LITERAL_PATHS }, reject: false, stripFinalNewline: false, maxBuffer: GIT_LIST_BUFFER },
  );
  if (result.exitCode !== 0) return null;
  return (result.stdout || '')
    .split('\0')
    .filter((entry) => /^(120000|160000) /.test(entry))
    .map((entry) => ({
      path: entry.slice(entry.indexOf('\t') + 1),
      commit: entry.startsWith('160000') ? entry.slice(0, entry.indexOf('\t')).split(' ')[2] : null,
    }));
}

const realpathNative = promisify(realpath.native);
const NO_PLANTED_REPOSITORY = ['-c', 'safe.bareRepository=explicit', '-c', 'core.fsmonitor=false'];

/** Whether git, asked from the project directory, ignores the file at an absolute path. */
export async function isIgnoredByGit(file, cwd) {
  // GUARD(test: test/lib/metadata-delta.test.js::starts git only in the project): started in a committed folder, git may take it for a repository and run a command its config names
  const result = await execa('git', [...NO_PLANTED_REPOSITORY, 'check-ignore', '-q', '--', file], { cwd, env: NO_OUTER_REPOSITORY, reject: false });
  return result.exitCode === 0;
}

export function foldPath(name) {
  // GUARD(test: test/lib/fold-path.test.js::folds names as a Mac disk does): git and toLowerCase keep names apart that a Mac opens as one file
  return name.normalize('NFD').toLowerCase().replace(/[^\u0131]+/g, (part) => part.toUpperCase().toLowerCase()).normalize('NFC');
}

export async function isTrackedByGit(target, cwd) {
  const real = (file) => realpathNative(file).catch(() => file);
  const root = await real(cwd);
  const named = path.resolve(root, path.relative(cwd, path.resolve(cwd, target)));
  const git = (...args) => execa('git', [...NO_PLANTED_REPOSITORY, ...args], { cwd: root, env: { ...NO_OUTER_REPOSITORY, LC_ALL: 'C' }, reject: false, maxBuffer: GIT_LIST_BUFFER });
  const top = await git('rev-parse', '--show-toplevel');
  if (/not a git repository/i.test(top.stderr ?? '') || top.code === 'ENOENT') return false;
  // GUARD(test: test/commands/pr-committed-result.test.js::does not post a result that comes from git in a folder that is a submodule or a link): git lists nothing below a link or submodule, so the whole index is listed
  const index = await git('ls-files', '-z', '--full-name', '--', ':/');
  if (top.exitCode !== 0 || index.exitCode !== 0) {
    throw new Error(`git could not say whether ${target} is committed: ${String(top.stderr || index.stderr || '').trim()}`);
  }
  const keyOf = (file) => foldPath(file.split(path.sep).join('/'));
  // GUARD(test: test/commands/pr-committed-result.test.js::does not post a result that comes from git through a link that git does not have): the name alone does not say where the link leads
  const wanted = [named, await real(named)].map((file) => `${keyOf(file)}/`);
  const entries = index.stdout.split('\0').filter(Boolean).map((entry) => keyOf(`${top.stdout}/${entry}`));
  // GUARD(test: test/commands/pr-committed-result.test.js::posts a test result when git has only a placeholder in the folder): only a .json file below the folder is a result
  return entries.some((entry) => wanted.some((at) => at.startsWith(`${entry}/`) || (entry.startsWith(at) && entry.endsWith('.json'))));
}

export async function inCommit(ref, cwd) {
  const root = await realpathNative(cwd);
  const { stdout: top, exitCode } = await execa('git', ['rev-parse', '--show-toplevel'], { cwd: root, reject: false });
  const files = exitCode === 0 ? await listFilesAtRef(ref, [], top) : null;
  if (!files) throw new Error(`git ls-tree could not list the files of ${ref}`);
  const keyOf = (file) => foldPath(path.resolve(file).split(path.sep).join('/'));
  const names = new Set(files.map((file) => keyOf(path.join(top, file))));
  return (file) => names.has(keyOf(path.resolve(root, file)));
}

export async function assertOneNameInGit(root, { folders = ['.'], ref = 'HEAD' } = {}) {
  const { stdout, exitCode } = await execa('git', ['rev-parse', '--show-toplevel', '--show-prefix'], { cwd: root, reject: false });
  if (exitCode !== 0) return;
  const [top, prefix = ''] = (stdout ?? '').split('\n');
  const wanted = folders.map((folder) => path.posix.join(prefix || '.', folder).replace(/\/$/, '')).filter((folder) => folder !== '.');
  if (!wanted.length) return;
  const files = await listFilesAtRef(ref, [], top);
  if (!files) throw new Error(`git ls-tree could not list the files of ${ref}`);
  const split = files.map((file) => file.split('/'));
  for (const own of new Set(wanted)) {
    const here = await fs.stat(path.join(top, own)).catch(() => null);
    if (!here) continue;
    const depth = own.split('/').length;
    const names = new Set(split.filter((parts) => parts.length > depth).map((parts) => parts.slice(0, depth).join('/')));
    for (const name of names) {
      if (name === own || foldPath(name) !== foldPath(own)) continue;
      const there = await fs.stat(path.join(top, name)).catch(() => null);
      if (there?.ino === here.ino && there.dev === here.dev) {
        throw new Error(`git has the folder ${showControlChars(own)} under another name, ${showControlChars(name)}, so its changes cannot be listed: use one name in git, on disk and in sfdx-project.json`);
      }
    }
  }
}

/** What git sets for a hook, and what would point a command in a submodule at the repository around it. */
const NO_OUTER_REPOSITORY = {
  GIT_DIR: undefined,
  GIT_WORK_TREE: undefined,
  GIT_COMMON_DIR: undefined,
  GIT_INDEX_FILE: undefined,
  GIT_PREFIX: undefined,
  GIT_OBJECT_DIRECTORY: undefined,
  GIT_ALTERNATE_OBJECT_DIRECTORIES: undefined,
};

/**
 * The symlinks and submodules of the whole repository at a ref, also those
 * beside or above `cwd`, and those inside a submodule. `current` says that a
 * submodule is checked out at the commit the ref has, so its files are the ones
 * that belong to it.
 * @returns {Promise<Array<{ path: string, submodule: boolean, current: boolean }>|null>}
 *   absolute paths; null when git cannot list them
 */
export async function listRepositoryLinks(ref, cwd) {
  const top = await execa('git', ['rev-parse', '--show-toplevel'], { cwd, reject: false });
  if (top.exitCode !== 0) return null;
  const root = (top.stdout || '').trim();
  const links = await listLinksAtRef(ref, ['.'], root);
  return links && describeLinks(root, links);
}

async function describeLinks(root, links) {
  const described = [];
  for (const { path: link, commit } of links) {
    const at = path.join(root, link);
    const inside = commit && (await isCheckedOutAt(at, commit)) ? await listLinksAtRef('HEAD', ['.'], at, NO_OUTER_REPOSITORY) : null;
    described.push({ path: at, submodule: commit !== null, current: inside !== null });
    if (inside) for (const nested of await describeLinks(at, inside)) described.push(nested);
  }
  return described;
}

async function isCheckedOutAt(folder, commit) {
  // GUARD(test: test/lib/metadata-delta.test.js::starts git only in the project): no commit can hold a .git, so a folder with one is no folder a commit planted
  if (!(await fs.lstat(path.join(folder, '.git')).catch(() => null))) return false;
  // GUARD(test: test/lib/metadata-delta.test.js::holds back every deletion, and does not hang, when a submodule has an empty .git folder): there git answers for the repository around the folder, with a prefix
  const result = await execa('git', [...NO_PLANTED_REPOSITORY, 'rev-parse', '--show-prefix', 'HEAD'], { cwd: folder, env: NO_OUTER_REPOSITORY, reject: false });
  const [prefix, head] = (result.stdout || '').split('\n');
  return result.exitCode === 0 && prefix === '' && head === commit;
}

/**
 * The text of one file at a ref.
 * @param {string} filePath - Relative to `cwd`, as diffNameStatus and
 *   listFilesAtRef print it
 * @returns {Promise<string|null>} null when the file does not exist at the ref
 */
export async function showFileAtRef(ref, filePath, cwd) {
  if (!isSafeGitRef(ref)) return null;
  // GUARD(test: test/lib/git-utils.test.js::reads the path from the project directory, not from the repository root): git reads a plain path from the repository root, not the project folder
  const result = await execa('git', ['show', `${ref}:./${filePath}`], {
    cwd,
    reject: false,
    stripFinalNewline: false,
  });
  return result.exitCode === 0 ? result.stdout : null;
}
