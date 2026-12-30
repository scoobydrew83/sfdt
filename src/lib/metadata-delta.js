import path from 'path';
import fs from 'node:fs/promises';
import { assertOneNameInGit, diffNameStatus, listFilesAtRef, isIgnoredByGit, listRepositoryLinks, showFileAtRef, isSafeGitRef, resolveCommitId } from './git-utils.js';
import { parseDiffToMetadata, parseNameStatus, countMembers } from './metadata-mapper.js';
import { createForceIgnore, holdsInFileMembers, readInFileMembers } from './metadata-registry.js';
import { isNeverSource, isUnderFolders, listFilesOnDisk } from './source-dirs.js';

/**
 * The metadata delta between two git refs: one function for every surface that
 * turns a git diff into a manifest (manifest, smart deploy, release, review,
 * PR description, the dashboard).
 *
 * It adds to the plain diff what only git can tell:
 * - the file list of each ref, so a file resolves next to its neighbours and a
 *   member is deleted only when it is gone at the head ref;
 * - the content of files that keep many members inside them (CustomLabels), so
 *   the delta names the labels that changed, not the whole file;
 * - every file the head ref holds in the package directories and in the top
 *   folder of each compared path, and its namespace, so the last step before a deletion
 *   (deletion-safeguard.js) can ask the Salesforce library whether a component
 *   of that name is still in the source. A member it keeps out of
 *   `destructive` comes back in `notDeleted` with the reason;
 * - every file the head ref holds in a package directory outside the project
 *   (`../shared`), whether `protect` names it or `sfdx-project.json` at the
 *   head ref does. Such a directory is not compared, and a component it holds
 *   is not deleted. When git cannot list one, or lists no file in it, no
 *   deletion is decided: every removed member comes back in `notDeleted`.
 * - the files on disk in those directories that git does not list at the head
 *   ref: ignored, not committed, or behind a symlink or submodule. A component
 *   they hold is not deleted (findFilesGitDoesNotList).
 *
 * Every path is relative to `cwd`, the project root, which may be a
 * subdirectory of the repository.
 *
 * @param {object} args
 * @param {string} args.baseRef - Ref to diff from (already a merge-base when the caller wants one)
 * @param {string} [args.head] - Ref to diff to
 * @param {string[]} args.paths - Path prefixes that scope the diff: the package
 *   directories, from packageDiffPaths (src/lib/source-dirs.js)
 * @param {string} args.cwd - Project root
 * @param {string[]} [args.protect] - Package directories outside the project
 *   that are not compared, relative to `cwd` (`leftOut` of packageDiffScope)
 * @returns {Promise<{
 *   additive: Record<string, string[]>,
 *   destructive: Record<string, string[]>,
 *   unknown: string[],
 *   unlistable: Array<{ file: string, type: string }>,
 *   ignored: string[],
 *   notDeleted: Array<{ type: string, member: string, code: string, reason: string, path: string|null }>,
 *   addCount: number,
 *   delCount: number,
 *   changedFiles: number,
 * }>}
 */
export async function computeMetadataDelta({ baseRef, head = 'HEAD', paths, cwd, protect }) {
  const diffResult = await diffNameStatus(baseRef, head, paths, cwd);
  if (diffResult.exitCode !== 0) {
    throw new Error(`git diff failed: ${diffResult.stderr || 'unknown error'}`);
  }
  // GUARD(test: test/lib/metadata-delta.test.js::stops when git has a package directory under another name too): git compares one spelling only, so a change would be left out of the deploy
  await assertOneNameInGit(cwd, { folders: ['.', ...paths], ref: await readableRef(head, cwd) });
  return metadataDeltaFromDiff(diffResult.stdout, { baseRef, head, paths, cwd, protect });
}

/**
 * The same, for `git diff --name-status` output the caller already has. The
 * diff must have been taken with `--relative` from `cwd`, and should have been
 * taken with `-z` (diffNameStatus does both).
 */
export async function metadataDeltaFromDiff(
  diffOutput,
  { baseRef: baseName, head: headName = 'HEAD', paths, cwd, protect = [] },
) {
  const entries = parseNameStatus(diffOutput || '');
  if (entries.length === 0) {
    return {
      additive: {},
      destructive: {},
      unknown: [],
      unlistable: [],
      ignored: [],
      outOfScope: [],
      notDeleted: [],
      addCount: 0,
      delCount: 0,
      changedFiles: 0,
    };
  }

  // GUARD(test: test/lib/metadata-delta.test.js::V06: a tag with a plus sign is read by the commit git resolves it to: file): a tag such as v1.0.0+build.1 is not safe to pass on by name
  const [baseRef, head] = await Promise.all([readableRef(baseName, cwd), readableRef(headName, cwd)]);

  // GUARD(test: test/lib/metadata-delta.test.js::a class deleted from one package directory and still in another, outside): a component moved to another package directory is still in the source
  const removes = entries.some((e) => e.status === 'D' || e.status === 'R');
  const project = await readProjectAtRef({ head, cwd });
  const holding = [...paths, ...project.packageDirectories];
  const headPaths = [...new Set([...holding, ...holding.map(topFolder)])];
  const outside = [...new Set([...protect, ...project.outside])];
  const [listed, baseFiles, ...outsideFiles] = await Promise.all([
    listFilesAtRef(head, headPaths, cwd),
    removes ? listFilesAtRef(baseRef, paths, cwd) : Promise.resolve(null),
    ...outside.map((dir) => listFilesAtRef(head, [dir], cwd)),
  ]);
  // GUARD(test: test/lib/metadata-delta.test.js::V06: a ref git resolves to no commit still fails, and a blob or a range is no): without the lists a deletion is judged from the changed paths alone
  if (listed === null) throw unlistedRefError(headName);
  if (removes && baseFiles === null) throw unlistedRefError(baseName);

  // GUARD(test: test/lib/metadata-delta.test.js::U011: a package directory outside the git repository is not read, and holds back every deletion): a directory git cannot list may still hold a removed component
  const unlisted = [];
  const compared = new Set(paths.map((dir) => path.posix.normalize(dir)));
  for (const [i, dir] of outside.entries()) {
    const isEmpty = outsideFiles[i]?.length === 0;
    if (isEmpty && compared.has(path.posix.normalize(dir)) && (await isEmptiedBetween(baseRef, head, dir, cwd))) continue;
    const name = `the package directory "${dir.replace(/\/+$/, '')}" at ${headName}`;
    if (outsideFiles[i] === null) unlisted.push(`git cannot list ${name}`);
    else if (isEmpty) unlisted.push(`git lists no file in ${name}`);
  }
  const headFiles = [...new Set([...listed, ...outsideFiles.flatMap((files) => files ?? [])])];

  const inFileChanges = await collectInFileChanges(entries, { baseRef, head, cwd });
  let diskFiles = [];
  let trackedOnDisk = [];
  if (removes || [...inFileChanges.values()].some((change) => change.removed.length > 0)) {
    const reachable = outside.filter((_, i) => outsideFiles[i]?.length > 0);
    const found = await findFilesGitDoesNotList([...holding, ...reachable], { headFiles, head, headName, reachable, cwd });
    diskFiles = found.files;
    trackedOnDisk = found.tracked;
    unlisted.push(...found.unlisted);
  }
  const headMembers = [
    ...(await collectHeadInFileMembers(inFileChanges, {
      files: headFiles,
      read: (file) => showFileAtRef(head, file, cwd),
      where: `at ${head}`,
    })),
    ...(await collectHeadInFileMembers(inFileChanges, {
      files: diskFiles,
      read: (file) => fs.readFile(path.join(cwd, file), 'utf8').catch(() => null),
      where: 'on disk',
    })),
    ...(await collectUncommittedMembers(inFileChanges, trackedOnDisk, cwd)),
  ];

  const result = parseDiffToMetadata(diffOutput, {
    projectRoot: cwd,
    headFiles,
    diskFiles,
    baseFiles: baseFiles ?? undefined,
    inFileChanges,
    headMembers,
    namespace: project.namespace,
    unlisted,
  });
  return {
    ...result,
    addCount: countMembers(result.additive),
    delCount: countMembers(result.destructive),
    changedFiles: entries.length,
  };
}

/** Whether a directory without files at the head ref had some at the base, and was not renamed to another letter case. */
async function isEmptiedBetween(baseRef, head, dir, cwd) {
  const before = await listFilesAtRef(baseRef, [dir], cwd);
  if (!before?.length) return false;
  const folder = path.posix.normalize(dir).replace(/\/$/, '');
  const above = folder.match(/^(\.\.\/)*/)[0] || '.';
  const beside = await listFilesAtRef(head, [above], cwd);
  return beside !== null && !beside.some((file) => isUnderFolders([folder.toLowerCase()], file.toLowerCase()));
}

/**
 * The files on disk that may hold a removed component while git does not list
 * them at the head ref. A file the checked-out commit tracks and the head ref
 * does not is left out: the change deletes it.
 *
 * `tracked` are the files on disk that the checked-out commit has too.
 * `unlisted` names what the disk cannot answer for: a symlink that leads
 * nowhere, a submodule that is not checked out at its commit, a list git failed
 * to give, and a package directory that git has only under another letter case
 * and that is not on disk.
 */
async function findFilesGitDoesNotList(dirs, { headFiles, head, headName, reachable, cwd }) {
  const everywhere = ['.', ...reachable];
  const [onDisk, atHead, checkedOut, links] = await Promise.all([
    listFilesOnDisk(dirs, cwd),
    listFilesAtRef(head, everywhere, cwd),
    listFilesAtRef('HEAD', everywhere, cwd),
    listRepositoryLinks(head, cwd),
  ]);
  const tracked = new Set([...headFiles, ...(checkedOut ?? [])]);
  const diskFiles = [...onDisk.files];
  const files = diskFiles.filter((file) => !tracked.has(file));

  const unlisted = [...onDisk.problems];
  if (links === null || atHead === null) unlisted.push(`git cannot list the links and submodules at ${headName}`);
  const realCwd = await fs.realpath(cwd).catch(() => cwd);
  const nameOf = (at) => path.relative(realCwd, at).split(path.sep).join('/');
  const packageDirs = dirs.map((dir) => path.resolve(realCwd, dir));
  const mayHoldSource = (link) =>
    packageDirs.some((dir) => isIn(link, dir) || (isIn(dir, link) && !path.relative(dir, link).split(path.sep).some(isNeverSource)));
  const unanswered = new Set();
  for (const link of onDisk.dangling) {
    const folder = await fs.realpath(path.join(cwd, path.dirname(link))).catch(() => null);
    if (!folder || !(await isIgnoredByGit(path.join(folder, path.basename(link)), realCwd))) unanswered.add(link);
  }
  const symlinks = (links ?? []).filter(({ submodule }) => !submodule).map((link) => link.path);
  const textLinks = new Set();
  for (const link of symlinks) {
    const found = await fs.lstat(link, { bigint: true }).catch(() => null);
    if (found?.isFile()) textLinks.add(identityOf(found));
  }
  for (const link of symlinks) {
    const isRead = async () => !isNeverSource(path.basename(link)) && onDisk.visited.has(await fs.realpath(path.dirname(link)).catch(() => null));
    if ((mayHoldSource(link) || (await isRead())) && !(await leadsSomewhere(link, textLinks))) unanswered.add(nameOf(link));
  }
  for (const link of unanswered) unlisted.push(`the link "${link}" cannot be followed`);
  for (const { path: submodule, submodule: isSubmodule, current } of links ?? []) {
    if (!isSubmodule || current || !(await isReached(submodule, packageDirs, onDisk.visited))) continue;
    unlisted.push(`the submodule "${nameOf(submodule)}" is not checked out at the commit ${headName} has, or git cannot read it`);
  }
  for (const dir of new Set(dirs)) {
    if ([...headFiles, ...diskFiles].some((file) => isUnderFolders([dir], file))) continue;
    if ((atHead ?? []).some((file) => isUnderFolders([dir.toLowerCase()], file.toLowerCase()))) {
      unlisted.push(`git lists the package directory "${dir.replace(/\/+$/, '')}" at ${headName} only under another letter case`);
    }
  }
  const inCheckout = new Set(checkedOut ?? []);
  return { files, tracked: diskFiles.filter((file) => inCheckout.has(file)), unlisted };
}

const isIn = (folder, at) => at === folder || at.startsWith(folder.endsWith(path.sep) ? folder : folder + path.sep);

const identityOf = (stat) => `${stat.dev}:${stat.ino}`;

/**
 * Whether what a committed symlink leads to was read. Without symlink support
 * (`core.symlinks=false`, usual on Windows) git writes a text file that holds the
 * target: that answers for a link to a file, not for a link to a folder. A file
 * that cannot hold a target is one that replaced the link.
 *
 * `textLinks` are the identities of the committed links that are files on disk:
 * one file can be reached by many spellings of its path.
 */
async function leadsSomewhere(link, textLinks, followed = []) {
  const found = await fs.stat(link, { bigint: true }).catch(() => null);
  if (found === null) return false;
  if (found.isDirectory()) return followed.length === 0;
  const identity = identityOf(found);
  if (!textLinks.has(identity) || found.size === 0n || found.size > 4096n) return true;
  if (followed.includes(identity)) return false;
  const real = await fs.realpath(link).catch(() => null);
  const text = real && (await fs.readFile(real, 'utf8').catch(() => null));
  if (!text) return false;
  if (/[\0\r\n]/.test(text)) return true;
  // GUARD(test: test/lib/metadata-delta.test.js::does not look there, when a link written as text names): on Windows, a look at a network path sends the user's credentials to that host
  if (path.win32.isAbsolute(text)) return false;
  return leadsSomewhere(path.resolve(path.dirname(real), text), textLinks, [...followed, identity]);
}

/**
 * Whether the package directories lead to a submodule or into it. A folder that
 * is missing on disk is reached when the folder it belongs in was read.
 */
async function isReached(submodule, packageDirs, visited) {
  if (packageDirs.some((dir) => isIn(submodule, dir))) return true;
  const missing = [];
  let at = submodule;
  for (;;) {
    const real = await fs.realpath(at).catch(() => null);
    if (real && missing.length === 0) return [...visited].some((folder) => isIn(real, folder));
    if (real) return visited.has(real) && !missing.some(isNeverSource);
    if (path.dirname(at) === at) return false;
    missing.push(path.basename(at));
    at = path.dirname(at);
  }
}

/**
 * When a member was removed from a file: the members that uncommitted edits add
 * to the files the checked-out commit has.
 */
async function collectUncommittedMembers(inFileChanges, files, cwd) {
  const committed = new Map();
  const edited = new Map();
  if (![...inFileChanges.values()].some((change) => change.removed.length > 0)) return [];
  for (const file of files.filter(holdsInFileMembers)) {
    const [before, now] = await Promise.all([
      showFileAtRef('HEAD', file, cwd),
      fs.readFile(path.join(cwd, file), 'utf8').catch(() => null),
    ]);
    if (now === before) continue;
    edited.set(file, now);
    committed.set(file, (before === null ? null : readInFileMembers(file, before))?.members ?? new Map());
  }
  const held = await collectHeadInFileMembers(inFileChanges, {
    files: [...edited.keys()],
    read: (file) => edited.get(file),
    where: 'on disk',
  });
  return held.filter(({ file, member }) => !committed.get(file).has(member));
}

function topFolder(prefix) {
  const first = prefix.split('/')[0];
  return ['', '.', '..'].includes(first) ? prefix : `${first}/`;
}

/** `ref` itself when its name is safe to pass on, else the commit id git resolves it to. */
async function readableRef(ref, cwd) {
  if (isSafeGitRef(ref)) return ref;
  return (await resolveCommitId(ref, cwd)) ?? ref;
}

function unlistedRefError(ref) {
  const why = isSafeGitRef(ref) ? '' : ' (git resolves that name to no commit)';
  return new Error(`git could not list the files of ${ref}${why}. Nothing was written.`);
}

/**
 * What `sfdx-project.json` says at the head ref: the package directories, as
 * path prefixes, and the namespace. A project file that is missing or
 * unreadable names neither. A package directory outside the project is in
 * `outside`, relative to `cwd` like the others.
 */
async function readProjectAtRef({ head, cwd }) {
  const out = { packageDirectories: [], outside: [], namespace: undefined };
  const text = await showFileAtRef(head, 'sfdx-project.json', cwd);
  if (text === null) return out;
  let project;
  try {
    project = JSON.parse(text);
  } catch {
    return out;
  }
  if (typeof project?.namespace === 'string' && project.namespace) out.namespace = project.namespace;
  for (const dir of Array.isArray(project?.packageDirectories) ? project.packageDirectories : []) {
    if (typeof dir?.path !== 'string') continue;
    const clean = path.posix.normalize(dir.path.split('\\').join('/')).replace(/\/+$/, '');
    const rel = path.posix.isAbsolute(clean) ? path.relative(cwd, clean).split(path.sep).join('/') : clean;
    if (rel === '..' || rel.startsWith('../') || path.isAbsolute(rel)) {
      out.outside.push(`${rel}/`);
      continue;
    }
    out.packageDirectories.push(['', '.'].includes(rel) ? '.' : `${rel}/`);
  }
  return out;
}

/**
 * For each changed file that keeps its members inside it, compare the members
 * at the two refs. A member is removed only when no member of that name,
 * whatever its case, is left in the file.
 *
 * A rename has two paths and each is asked on its own: is it such a file, and
 * does .forceignore name it? A path .forceignore names is not deployed, so it
 * is not read and holds nothing here. A file that left a path which counts for
 * one that does not (renamed to a name that is no such file, or moved to where
 * it is ignored) is a deleted file: every member it held is removed. The other
 * way round it is an added file.
 *
 * A changed file that cannot be read or parsed at a ref it should exist at is
 * left out, and the mapper then names the whole file. A deleted one fails:
 * naming the whole file there would delete every member the org holds.
 */
async function collectInFileChanges(entries, { baseRef, head, cwd }) {
  const out = new Map();
  const forceIgnore = createForceIgnore(cwd);
  const counts = (filePath) => holdsInFileMembers(filePath) && !forceIgnore.denies(filePath);
  for (const entry of entries) {
    const renamed = entry.status === 'R';
    const beforePath = renamed ? entry.oldPath : entry.path;
    const hasBefore = entry.status !== 'A' && entry.status !== 'C' && counts(beforePath);
    const hasAfter = entry.status !== 'D' && counts(entry.path);
    if (!hasBefore && !hasAfter) continue;

    const beforeText = hasBefore ? await showFileAtRef(baseRef, beforePath, cwd) : null;
    const afterText = hasAfter ? await showFileAtRef(head, entry.path, cwd) : null;
    const before = beforeText === null ? null : readInFileMembers(beforePath, beforeText);
    const after = afterText === null ? null : readInFileMembers(entry.path, afterText);
    if ((hasBefore && !before) || (hasAfter && !after)) {
      if (!hasAfter) {
        const how = renamed ? `renamed to ${entry.path}, from where its members are not deployed` : 'deleted';
        throw new Error(
          `${beforePath} was ${how}, and the members it held at ${baseRef} cannot be read. ` +
            'Nothing was written: which members to delete is not known.',
        );
      }
      continue;
    }

    const childType = (after ?? before).childType;
    const beforeMembers = before?.members ?? new Map();
    const afterMembers = after?.members ?? new Map();
    const afterNames = new Set([...afterMembers.keys()].map((name) => name.toLowerCase()));
    const changed = [...afterMembers].filter(([name, text]) => beforeMembers.get(name) !== text).map(([name]) => name);
    const removed = [...beforeMembers.keys()].filter((name) => !afterNames.has(name.toLowerCase()));

    // GUARD(test: test/lib/metadata-delta.test.js::U011: a labels file renamed to .bak, which the Salesforce library still deploys): the old path needs an entry, or its labels are deleted twice
    if (!hasAfter) {
      out.set(beforePath, { childType, changed, removed });
    } else {
      out.set(entry.path, { childType, changed, removed });
      if (renamed && hasBefore) out.set(entry.oldPath, { childType, changed: [], removed: [] });
    }
  }
  return out;
}

/**
 * When a member was removed from a file: the members every such file holds at
 * the head ref, or on disk. A label taken out of one CustomLabels file and still in
 * another is not deleted. A file that cannot be read fails: its members are
 * not known, so nothing may be deleted on the strength of it.
 */
async function collectHeadInFileMembers(inFileChanges, { files, read, where }) {
  const members = [];
  if (![...inFileChanges.values()].some((change) => change.removed.length > 0)) return members;
  for (const filePath of files) {
    if (!holdsInFileMembers(filePath)) continue;
    const text = await read(filePath);
    const held = text === null ? null : readInFileMembers(filePath, text);
    if (!held) {
      throw new Error(
        `The members ${filePath} holds ${where} cannot be read. ` +
          'Nothing was written: a member removed elsewhere may still be in this file.',
      );
    }
    for (const name of held.members.keys()) members.push({ type: held.childType, member: name, file: filePath });
  }
  return members;
}
