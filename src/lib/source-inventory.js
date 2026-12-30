import path from 'path';
import fs from 'fs-extra';
import { glob } from 'glob';
import { createSourceResolver, createForceIgnore, holdsInFileMembers, isUnitTestPath } from './metadata-registry.js';
import { isUnderFolders, normalizePackageDirs } from './source-dirs.js';

/**
 * Which metadata members does a source directory hold? Resolved through the
 * Salesforce metadata registry, so the answer covers every type the
 * Salesforce CLI deploys and names members the way package.xml and
 * `sf org list metadata` do.
 *
 * Members kept inside one file are listed too: a CustomLabels file yields
 * `CustomLabels` and each `CustomLabel` in it.
 *
 * @param {string} absDir - Absolute path of the directory to scan
 * @param {object} [options]
 * @param {string} [options.projectRoot] - Project root: paths are reported
 *   relative to it and its .forceignore is honoured. Defaults to `absDir`.
 * @returns {Promise<{ inventory: Map<string, Set<string>>, unmapped: string[], unlistable: Array<{ file: string, type: string }>, files: Map<string, string[]> }>}
 *   `unmapped` lists files that are not ignored and have no metadata type.
 *   `files` holds, for each `Type:member` with files of its own, their paths
 *   relative to the project root; a member kept inside the file of its parent
 *   has no entry.
 *   `unlistable` lists files of a type the registry keeps out of every
 *   manifest (the Data Cloud types of a `d360` folder): they are not part of
 *   the inventory, and they are not unmapped either.
 */
export async function buildSourceInventory(absDir, { projectRoot } = {}) {
  const root = projectRoot ?? absDir;
  const inventory = new Map();
  const unmapped = [];
  const unlistable = [];
  const filesOf = new Map();

  if (!(await fs.pathExists(absDir))) return { inventory, unmapped, unlistable, files: filesOf };

  const found = await glob('**/*', { cwd: absDir, nodir: true, dot: true, absolute: false });
  const prefix = path.relative(root, absDir).split(path.sep).join('/');
  const files = found
    .map((f) => f.split(path.sep).join('/'))
    .map((f) => (prefix ? `${prefix}/${f}` : f))
    .sort();
  if (files.length === 0) return { inventory, unmapped, unlistable, files: filesOf };

  const forceIgnore = createForceIgnore(root);
  const kept = files.filter((f) => !isUnitTestPath(f) && !forceIgnore.denies(f));

  const contents = {};
  for (const file of kept) {
    if (!holdsInFileMembers(file)) continue;
    try {
      contents[file] = await fs.readFile(path.join(root, file), 'utf-8');
    } catch {
    }
  }

  const resolver = createSourceResolver(kept, { contents });
  const add = (type, member) => {
    if (!inventory.has(type)) inventory.set(type, new Set());
    inventory.get(type).add(member);
  };

  for (const file of kept) {
    const resolved = resolver.resolve(file);
    if (!resolved) {
      const hidden = resolver.unlistable(file);
      if (hidden) unlistable.push({ file, type: hidden.type });
      else unmapped.push(file);
      continue;
    }
    add(resolved.type, resolved.member);
    const key = `${resolved.type}:${resolved.member}`;
    if (!filesOf.has(key)) filesOf.set(key, []);
    filesOf.get(key).push(file);
    if (resolved.childType) {
      for (const child of resolved.children) add(resolved.childType, child);
    }
  }

  return { inventory, unmapped, unlistable, files: filesOf };
}

/**
 * What the whole project holds: `buildSourceInventory` over every package
 * directory.
 *
 * @param {object} config - loaded sfdt config
 * @returns {Promise<{ inventory: Map<string, Set<string>>, files: Map<string, string[]>, split: Set<string> }>}
 *   `split` names each `Type:member` that has files in more than one package directory
 */
export async function buildProjectInventory(config) {
  const root = config._projectRoot ?? process.cwd();
  const all = normalizePackageDirs(config);
  const dirs = all.filter((dir) => !all.some((other) => other !== dir && isUnderFolders([other], dir)));
  const inventory = new Map();
  const files = new Map();
  const split = new Set();
  for (const dir of dirs) {
    const found = await buildSourceInventory(path.join(root, dir), { projectRoot: root });
    for (const [type, names] of found.inventory) inventory.set(type, new Set([...(inventory.get(type) ?? []), ...names]));
    for (const [key, own] of found.files) {
      if (files.has(key)) split.add(key);
      files.set(key, [...(files.get(key) ?? []), ...own]);
    }
  }
  return { inventory, files, split };
}
