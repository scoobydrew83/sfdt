import path from 'path';
import { defaultApiVersion } from './api-version-default.js';
import {
  createSourceResolver,
  createForceIgnore,
  isInFileContainer,
  isUnitTestPath,
  resolveSourcePath,
} from './metadata-registry.js';
import { createNameKeys, decideDeletions } from './deletion-safeguard.js';
import { isUnderFolders } from './source-dirs.js';
import { xmlText } from './package-xml.js';

/**
 * The manifest engine: source file → metadata type and member, a git diff →
 * additive and destructive maps, a map → package.xml.
 *
 * Types and members come from the Salesforce metadata registry
 * (src/lib/metadata-registry.js). Nothing here keeps a list of suffixes.
 */

/**
 * Map a file path to a Salesforce metadata type name.
 *
 * Judged from the path alone, so a file whose type depends on its neighbours
 * can come back 'UNKNOWN'. Code that knows the file list of a git ref should
 * use parseDiffToMetadata or createSourceResolver.
 *
 * @param {string} filePath - Path to a metadata source file (relative is fine)
 * @returns {string} One of: metadata type name, 'SKIP', 'UNKNOWN'
 */
export function getMetadataType(filePath) {
  if (!filePath || typeof filePath !== 'string') return 'UNKNOWN';

  // GUARD(test: test/metadata-mapper.test.js::returns SKIP for __tests__ files): test files of a component are never deployed
  if (isUnitTestPath(filePath)) return 'SKIP';

  return resolveSourcePath(filePath)?.type ?? 'UNKNOWN';
}

/**
 * The Metadata API member name of a source file, as package.xml spells it:
 * `Account.Custom__c` for a field, the folder name for a bundle,
 * `Folder/Name` for a member kept in a folder.
 *
 * @param {string} filePath
 * @param {string} [metadataType] - The type the caller expects. When the
 *   registry disagrees or cannot place the file, the file name without its
 *   metadata suffix is returned.
 */
export function getMemberName(filePath, metadataType) {
  const resolved = resolveSourcePath(filePath);
  if (resolved && (!metadataType || resolved.type === metadataType) && !resolved.member.includes('/..')) {
    return resolved.member;
  }
  return path.basename(filePath).replace(/-meta\.xml$/, '').replace(/\.[^.]+$/, '');
}

const C_ESCAPES = { a: 7, b: 8, f: 12, n: 10, r: 13, t: 9, v: 11, '"': 34, '\\': 92 };

/** Undo git's quoting of one path. A path that is not quoted comes back as it is. */
function unquoteGitPath(text) {
  if (text.length < 2 || !text.startsWith('"') || !text.endsWith('"')) return text;
  const chunks = [];
  for (const [token, escaped] of text.slice(1, -1).matchAll(/\\([0-7]{1,3}|[\s\S])|[^\\]+|\\$/g)) {
    if (escaped === undefined) chunks.push(Buffer.from(token));
    else if (/^[0-7]/.test(escaped)) chunks.push(Buffer.from([parseInt(escaped, 8) & 0xff]));
    else if (escaped in C_ESCAPES) chunks.push(Buffer.from([C_ESCAPES[escaped]]));
    else chunks.push(Buffer.from(token));
  }
  return Buffer.concat(chunks).toString('utf8');
}

/**
 * Split `git diff --name-status` output into entries. A rename or copy
 * carries two paths.
 *
 * Reads both forms git prints:
 * - NUL-separated fields from `-z` (`M\0path\0`, `R100\0old\0new\0`), the form
 *   diffNameStatus asks for: paths are exact whatever characters they hold;
 * - lines (`M<TAB>path`, `R100<TAB>old<TAB>new`), where git quotes and
 *   escapes a path with non-ASCII or special characters. The quoting is undone.
 *
 * @param {string} diffOutput
 * @returns {Array<{ status: string, path: string, oldPath: string|null }>}
 */
export function parseNameStatus(diffOutput) {
  const entries = [];
  if (!diffOutput) return entries;

  if (diffOutput.includes('\0')) {
    const fields = diffOutput.split('\0');
    for (let i = 0; i < fields.length; ) {
      const code = fields[i++];
      if (code === '') continue;
      // GUARD(test: test/metadata-mapper.test.js::NUL-separated output): output that is out of step would turn a status into a path
      if (!/^[A-Z]\d*$/.test(code)) throw new Error(`Unexpected git diff output near "${code.slice(0, 80)}"`);
      const status = code.charAt(0);
      if (status === 'R' || status === 'C') {
        const oldPath = fields[i++];
        const newPath = fields[i++];
        if (!oldPath || !newPath) throw new Error(`Unexpected git diff output: ${code} without two paths`);
        entries.push({ status, path: newPath, oldPath });
      } else {
        const filePath = fields[i++];
        if (!filePath) throw new Error(`Unexpected git diff output: ${code} without a path`);
        entries.push({ status, path: filePath, oldPath: null });
      }
    }
    return entries;
  }

  for (const line of diffOutput.split('\n')) {
    if (!line) continue;
    const parts = line.split('\t');
    if (parts.length < 2) continue;
    const status = parts[0].charAt(0);
    if ((status === 'R' || status === 'C') && parts.length >= 3) {
      entries.push({ status, path: unquoteGitPath(parts[2]), oldPath: unquoteGitPath(parts[1]) });
    } else {
      entries.push({ status, path: unquoteGitPath(parts[parts.length - 1]), oldPath: null });
    }
  }
  return entries;
}

const listFiles = (files, render = (f) => f) => {
  const shown = files.slice(0, 20).map((f) => `  - ${render(f)}`).join('\n');
  return `${shown}${files.length > 20 ? `\n  ... and ${files.length - 20} more` : ''}`;
};

/**
 * The error for changed files that cannot be part of a manifest. A manifest
 * built without them would deploy a release that silently leaves them out, so
 * every surface that writes or deploys a manifest fails on it.
 *
 * Two kinds of file, each with its own text:
 * - `files`: no metadata type in the registry;
 * - `unlistable`: a type the registry knows but keeps out of every manifest
 *   (the Data Cloud types of a `d360` folder). The Salesforce CLI deploys
 *   those from source only, so leaving them out would drop something the user
 *   can deploy: it is an error too, never a warning.
 *
 * @param {string[]} files
 * @param {Array<{ file: string, type: string }>} [unlistable]
 * @returns {Error|null} null when both lists are empty
 */
export function unmappedFilesError(files, unlistable = []) {
  const unmapped = files ?? [];
  const hidden = unlistable ?? [];
  if (unmapped.length === 0 && hidden.length === 0) return null;

  const parts = [];
  if (unmapped.length > 0) {
    parts.push(
      `${unmapped.length} changed file(s) map to no metadata type in the Salesforce metadata registry:\n` +
        `${listFiles(unmapped)}\n` +
        'Nothing was written. If a file is not metadata, add it to .forceignore. ' +
        'If it is a metadata type newer than this sfdt release, update sfdt.',
    );
  }
  if (hidden.length > 0) {
    const types = [...new Set(hidden.map((u) => u.type))].sort().join(', ');
    parts.push(
      `${hidden.length} changed file(s) belong to a metadata type that a manifest cannot list (${types}):\n` +
        `${listFiles(hidden, (u) => `${u.file} (${u.type})`)}\n` +
        'Nothing was written. A package.xml cannot name these components: the Salesforce CLI sends them ' +
        'only in a deploy from source (sf project deploy start --source-dir), so a deploy from a manifest ' +
        'would leave them out.',
    );
  }
  const err = new Error(parts.join('\n\n'));
  err.code = 'UNMAPPED_FILES';
  err.files = [...unmapped];
  err.unlistable = hidden.map((u) => ({ ...u }));
  return err;
}

/**
 * A file that lies in a bundle's folder and is never deployed: a Jest test in
 * the bundle, or a file .forceignore names. Left behind, it is no proof that
 * the bundle still exists. Only the path below the folder is searched for
 * `__tests__`: a bundle or a class that itself sits below such a folder is
 * still source.
 */
function isBundleLeftover(filePath, { bundleFolder }, forceIgnore) {
  if (!bundleFolder || !filePath.startsWith(`${bundleFolder}/`)) return false;
  return isUnitTestPath(filePath.slice(bundleFolder.length)) || forceIgnore.denies(filePath);
}

/** A changed path the file list of its own ref does not hold. */
function assertListedAtRef(paths, files, ref) {
  const listed = new Set(files);
  const missing = paths.filter((p) => !listed.has(p));
  if (missing.length === 0) return;
  const err = new Error(
    `git reports ${missing.length} changed file(s) that the file list of the ${ref} ref does not hold:\n` +
      `${listFiles(missing)}\n` +
      'Nothing was written. A member is deleted only when the head ref no longer holds it, ' +
      'and that cannot be judged when the two lists disagree.',
  );
  err.code = 'DIFF_PATH_NOT_AT_REF';
  err.files = missing;
  throw err;
}

/**
 * Convert `git diff --name-status` output into additive and destructive
 * metadata maps.
 *
 * A member is destructive only when the head ref no longer holds a component
 * of that name, whatever its case: deleting or renaming one file of a bundle
 * that still exists redeploys the bundle (Jest tests and ignored files left in
 * its folder do not count as the bundle), a file moved to another package
 * directory keeps its member, whether or not .forceignore names that
 * directory, and a rename that changes only the case of a name deletes nothing.
 * The decision is taken in one place, decideDeletions
 * (src/lib/deletion-safeguard.js), and every member it keeps out of
 * `destructive` is in `notDeleted` with the reason.
 *
 * @param {string} diffOutput - stdout from `git diff --name-status <from> <to>`,
 *   with or without `-z` (see parseNameStatus)
 * @param {object} [options]
 * @param {string[]} [options.scope] - Folders, relative to the project root as
 *   the paths of the diff are: only files under one of them count. A folder is
 *   matched whole and from the start of the path, and `.` is every file.
 *   Without it every file counts.
 * @param {string} [options.projectRoot] - Project root, to honour its .forceignore
 * @param {string[]} [options.headFiles] - Every source file at the head ref.
 *   Resolution needs a file's neighbours, and "is this member gone?" needs the
 *   head tree; without the list both are judged from the changed paths alone.
 *   With the list, an added or changed path that is not in it is an error.
 * @param {string[]} [options.diskFiles] - Source files on disk that the head ref does not
 *   list. They only hold deletions back.
 * @param {string[]} [options.baseFiles] - Every source file at the base ref.
 *   A removed path that is not in it is an error.
 * @param {Map<string, {childType: string, changed: string[], removed: string[]}>} [options.inFileChanges] -
 *   For a file that keeps many members inside it (CustomLabels): which members
 *   changed and which were removed. With it the file contributes those members
 *   instead of the whole file.
 * @param {Array<{ type: string, member: string, file?: string }>} [options.headMembers] -
 *   Members the head ref holds inside files (the labels of every CustomLabels
 *   file): never deleted, wherever they were removed from.
 * @param {string} [options.namespace] - The namespace of the project
 *   (`namespace` in sfdx-project.json): `ns__Name` and `Name` are then one
 *   component.
 * @returns {{
 *   additive: Record<string, string[]>,
 *   destructive: Record<string, string[]>,
 *   unknown: string[],
 *   unlistable: Array<{ file: string, type: string }>,
 *   ignored: string[],
 *   outOfScope: string[],
 *   notDeleted: Array<{ type: string, member: string, code: string, reason: string, path: string|null }>,
 * }}
 *   `outOfScope`: changed files under no folder of `scope`; they are in no
 *   other list. `unknown`: changed files with no metadata type. `unlistable`: changed
 *   files of a type no manifest can list (see unmappedFilesError).
 *   `notDeleted`: members whose files were removed and that are not in
 *   `destructive`, each with the reason: the head ref may still hold them, or
 *   the member is a whole file of members (CustomLabels) and which of them
 *   were removed is not known (`members-unknown`; such a member is never in
 *   `destructive`). Without `headFiles` there is no head ref to ask, and
 *   nothing is held back on its account.
 */
export function parseDiffToMetadata(
  diffOutput,
  { scope, projectRoot, headFiles, diskFiles = [], baseFiles, inFileChanges, headMembers, namespace, unlisted } = {},
) {
  const additive = {};
  const destructive = {};
  const unknown = [];
  const unlistable = [];
  const ignored = [];
  let notDeleted = [];
  const keys = createNameKeys(namespace);
  const { memberKey } = keys;

  const outOfScope = [];
  const inScope = (filePath) => {
    if (!scope || isUnderFolders(scope, filePath)) return true;
    if (!outOfScope.includes(filePath)) outOfScope.push(filePath);
    return false;
  };

  const added = [];
  const removed = [];
  for (const entry of parseNameStatus(diffOutput)) {
    if (entry.status === 'D') {
      if (inScope(entry.path)) removed.push(entry.path);
    } else {
      if (inScope(entry.path)) added.push(entry.path);
      // GUARD(test: test/lib/metadata-delta.test.js::a copy of a labels file adds): a copy keeps its old path, so nothing is deleted
      if (entry.status === 'R' && entry.oldPath && inScope(entry.oldPath)) removed.push(entry.oldPath);
    }
  }

  if (added.length === 0 && removed.length === 0) {
    return { additive, destructive, unknown, unlistable, ignored, outOfScope, notDeleted };
  }

  // GUARD(test: test/metadata-mapper.test.js::a changed path the file list of its ref does not hold): a path missing from the list means the deletion check is unreliable
  const headKnown = Array.isArray(headFiles);
  const baseKnown = Array.isArray(baseFiles);
  if (headKnown) assertListedAtRef(added, headFiles, 'head');
  if (baseKnown) assertListedAtRef(removed, baseFiles, 'base');

  const forceIgnore = createForceIgnore(projectRoot);
  const head = createSourceResolver(headKnown ? headFiles : withImpliedNeighbours(added));
  const base = removed.length
    ? createSourceResolver(baseKnown ? baseFiles : withImpliedNeighbours(removed))
    : null;

  const additiveKeys = new Map();
  const put = (bucket, type, member) => {
    if (!bucket[type]) bucket[type] = new Set();
    bucket[type].add(member);
    if (bucket === additive) additiveKeys.set(memberKey(type, member), member);
  };
  // GUARD(test: test/metadata-mapper.test.js::without file lists, a case-only rename): the org ignores case in names, so a case-only rename would delete the component
  const renamed = new Map();
  const deployedByThisChange = (type, member) => {
    const deployedAs = additiveKeys.get(memberKey(type, member));
    if (deployedAs === undefined) return false;
    if (deployedAs !== member && !additive[type].has(member)) {
      renamed.set(`${type}\n${member}`, {
        type,
        member,
        code: 'deployed-as',
        reason: `deployed by this change as ${type}:${deployedAs}`,
        path: null,
      });
    }
    return true;
  };
  const seen = new Set();
  const note = (list, filePath) => {
    const key = `${list === unknown ? 'u' : 'i'}:${filePath}`;
    if (seen.has(key)) return;
    seen.add(key);
    list.push(filePath);
  };
  const noteUnresolved = (resolver, filePath) => {
    const hidden = resolver.unlistable(filePath);
    if (!hidden) {
      note(unknown, filePath);
    } else if (!seen.has(`h:${filePath}`)) {
      seen.add(`h:${filePath}`);
      unlistable.push({ file: filePath, type: hidden.type });
    }
  };

  for (const filePath of added) {
    if (isUnitTestPath(filePath)) continue;
    if (forceIgnore.denies(filePath)) {
      note(ignored, filePath);
      continue;
    }
    const resolved = head.resolve(filePath);
    if (!resolved) {
      noteUnresolved(head, filePath);
      continue;
    }
    const inFile = inFileChanges?.get(filePath);
    if (inFile) {
      for (const member of inFile.changed) put(additive, inFile.childType, member);
    } else {
      put(additive, resolved.type, resolved.member);
    }
  }

  const removedSet = new Set(removed);
  const candidates = [];
  for (const filePath of removed) {
    if (isUnitTestPath(filePath)) continue;
    if (forceIgnore.denies(filePath)) {
      note(ignored, filePath);
      continue;
    }
    const resolved = base.resolve(filePath);
    if (!resolved) {
      noteUnresolved(base, filePath);
      continue;
    }
    // GUARD(test: test/lib/metadata-delta.test.js::a labels file renamed to a name that is no labels file deletes): deleting CustomLabels as a whole would delete every label in the org
    if (inFileChanges?.has(filePath)) continue;
    if (deployedByThisChange(resolved.type, resolved.member)) continue;

    if (stillPresent(resolved, { head, headKnown, removedSet, forceIgnore })) {
      put(additive, resolved.type, resolved.member);
    } else {
      const { type, member, folder, bundleFolder, tail, nameInDoubt, parent } = resolved;
      candidates.push({ type, member, folder, bundleFolder, tail, nameInDoubt, parent, file: filePath });
    }
  }

  if (inFileChanges) {
    for (const filePath of [...added, ...removed]) {
      const inFile = inFileChanges.get(filePath);
      if (!inFile || forceIgnore.denies(filePath)) continue;
      for (const member of inFile.removed) candidates.push({ type: inFile.childType, member });
    }
  }

  // GUARD(test: test/metadata-mapper.test.js::a removed labels file whose labels are not known): deleting CustomLabels as a whole would delete every label in the org
  const wholeFiles = [];
  const listDeleted = ({ type, member }) => {
    if (!isInFileContainer(type)) {
      put(destructive, type, member);
      return;
    }
    if (wholeFiles.some((held) => held.type === type && held.member === member)) return;
    wholeFiles.push({
      type,
      member,
      code: 'members-unknown',
      reason:
        'its file holds many members, and deleting it would delete every one of them in the org: ' +
        'which of them this change removed is not known',
      path: candidates.find((c) => c.type === type && c.member === member)?.file ?? null,
    });
  };

  const gone = candidates.filter((c) => !deployedByThisChange(c.type, c.member));
  if (gone.length > 0 && headKnown) {
    const holding = [...new Set([...headFiles, ...diskFiles])];
    const decision = decideDeletions(gone, {
      head: diskFiles.length ? createSourceResolver(holding) : head,
      headFiles: holding,
      headMembers,
      forceIgnore,
      keys,
      unlisted,
    });
    decision.deleted.forEach(listDeleted);
    const committed = (at) => headFiles.some((file) => file === at || file.startsWith(`${at}/`));
    notDeleted = decision.notDeleted.map((kept) =>
      kept.path && !committed(kept.path) ? { ...kept, reason: `${kept.reason} (on disk, not in git at the head ref)` } : kept,
    );
  } else {
    gone.forEach(listDeleted);
  }
  notDeleted = [...renamed.values(), ...wholeFiles, ...notDeleted].sort((a, b) => {
    const [x, y] = [`${a.type}\n${a.member}`, `${b.type}\n${b.member}`];
    return x < y ? -1 : x > y ? 1 : 0;
  });

  return {
    additive: sortBuckets(additive),
    destructive: sortBuckets(destructive),
    unknown,
    unlistable,
    ignored,
    outOfScope,
    notDeleted,
  };
}

/**
 * Is the component of a removed file still in the source at the head ref?
 * With the head file list: yes when its metadata file, its content file or
 * anything under its content folder is still there; in a bundle's folder only
 * the files that are deployed count. Without the list: yes
 * unless the component's own metadata file or content file is among the
 * removed paths.
 */
function stillPresent(resolved, { head, headKnown, removedSet, forceIgnore }) {
  if (!headKnown) {
    // GUARD(test: test/metadata-mapper.test.js::handles rename status lines): without its metadata file or its one content file the component is gone
    const xmlRemoved = Boolean(resolved.xml && removedSet.has(resolved.xml));
    const contentRemoved = Boolean(resolved.content && removedSet.has(resolved.content));
    return !(xmlRemoved || contentRemoved);
  }
  const leftover = (filePath) => isBundleLeftover(filePath, resolved, forceIgnore);
  if (resolved.xml && head.has(resolved.xml) && !leftover(resolved.xml)) return true;
  if (resolved.content && (head.has(resolved.content) || head.hasUnder(resolved.content, leftover))) return true;
  return false;
}

/**
 * Without the file list of a ref, give each metadata file the content file its
 * name implies, so `Foo.cls-meta.xml` alone still resolves to an ApexClass.
 */
function withImpliedNeighbours(paths) {
  const out = new Set(paths);
  for (const p of paths) {
    if (p.endsWith('-meta.xml')) out.add(p.slice(0, -'-meta.xml'.length));
  }
  return [...out];
}

function sortBuckets(map) {
  const out = {};
  for (const [type, members] of Object.entries(map)) {
    out[type] = [...members].sort();
  }
  return out;
}

/**
 * Render a metadata map into package.xml format.
 *
 * @param {Record<string, string[]>} metadata - Map of type → members[]
 * @param {string} [apiVersion] - e.g. "68.0"; defaults to the api-version
 *   registry value (src/lib/api-version-default.js)
 * @returns {string} package.xml content
 */
export function renderPackageXml(metadata, apiVersion = defaultApiVersion()) {
  const types = Object.keys(metadata).sort();
  const body = types
    .map((type) => {
      const members = [...metadata[type]].sort();
      const memberLines = members.map((m) => `        <members>${xmlText(m)}</members>`).join('\n');
      return `    <types>\n${memberLines}\n        <name>${xmlText(type)}</name>\n    </types>`;
    })
    .join('\n');

  return `<?xml version="1.0" encoding="UTF-8"?>
<Package xmlns="http://soap.sforce.com/2006/04/metadata">
${body}
    <version>${apiVersion}</version>
</Package>
`;
}

/**
 * Count total members across all types in a metadata map.
 */
export function countMembers(metadata) {
  return Object.values(metadata).reduce((sum, members) => sum + members.length, 0);
}
