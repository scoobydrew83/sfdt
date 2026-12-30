import { isUtf8 } from 'node:buffer';
import path from 'path';
import fs from 'fs-extra';
import { parallelRetrieve } from './parallel-retrieve.js';
import { createThrowawayProject } from './throwaway-project.js';
import { buildProjectInventory, buildSourceInventory } from './source-inventory.js';
import { ACCESS_TYPES } from './access-retrieve.js';
import { hasNoFileOfItsOwn, sharedFileOf } from './shared-metadata-files.js';
import { isChildType } from './metadata-registry.js';
import { isFolderMember } from './org-inventory.js';

const LOCAL = 'local';

const typeOf = (key) => key.slice(0, key.indexOf(':'));

function whyNotComparable(type, member) {
  if (ACCESS_TYPES.includes(type)) return 'a retrieve returns only the part of this file that belongs to the other components of the same request';
  if (hasNoFileOfItsOwn(type)) return `it has no file of its own: its content is part of ${typeOf(sharedFileOf(type, member))}`;
  if (isFolderMember(type, member)) return 'a folder';
  return null;
}

const asDelta = (keys) => {
  const delta = new Map();
  for (const key of keys) {
    const type = typeOf(key);
    if (!delta.has(type)) delta.set(type, new Set());
    delta.get(type).add(key.slice(type.length + 1));
  }
  return delta;
};

async function readLocal(config) {
  const root = config._projectRoot ?? process.cwd();
  const { files, split } = await buildProjectInventory(config);
  return { split, find: (key) => (files.get(key) ?? []).map((file) => path.join(root, file)), errors: [], remove: async () => {} };
}

/**
 * Retrieve `keys` from an org into a throwaway project of its own.
 *
 * A child with files of its own (a field, a list view) normally comes with its
 * parent, so the parents are retrieved first and only the children that did
 * not come are asked for, into a second folder: a retrieve of a child alone
 * also writes an empty file for its parent, which must not replace the parent.
 */
async function readOrg(org, config, keys, signal) {
  const root = config._projectRoot ?? process.cwd();
  const area = await createThrowawayProject(root, path.join(root, 'sfdt-compare'));
  try {
    const errors = [];
    const pass = async (name, wanted) => {
      const found = new Map();
      if (wanted.length === 0) return found;
      const dir = path.join(area.outputDir, name);
      const outcome = await parallelRetrieve(asDelta(wanted), config, { targetOrg: org, cwd: area.cwd, outputDir: dir, ...(signal ? { signal } : {}) });
      errors.push(...outcome.errors.map((problem) => ({ org, ...problem })));
      const { files } = await buildSourceInventory(dir, { projectRoot: dir });
      for (const [key, list] of files) found.set(key, list.map((file) => path.join(dir, file)));
      return found;
    };
    const parents = await pass('parents', keys.filter((key) => !isChildType(typeOf(key))));
    const children = await pass('children', keys.filter((key) => isChildType(typeOf(key)) && !parents.has(key)));
    return { find: (key) => parents.get(key) ?? children.get(key) ?? [], errors, remove: area.remove };
  } catch (err) {
    await area.remove();
    throw err;
  }
}

const byPlaceInTheComponent = (files) => {
  const folders = files.map((file) => path.dirname(file).split(path.sep));
  let shared = folders[0];
  for (const folder of folders) {
    let i = 0;
    while (i < shared.length && shared[i] === folder[i]) i += 1;
    shared = shared.slice(0, i);
  }
  const base = shared.join(path.sep);
  return new Map(files.map((file) => [path.relative(base, file), file]));
};

const holdsText = (bytes) => isUtf8(bytes) && !bytes.includes(0);
const withoutFinalSpace = (bytes) => bytes.toString('latin1').replace(/[ \t\r\n]+$/, '');

async function sameFile(a, b) {
  const [left, right] = await Promise.all([fs.readFile(a), fs.readFile(b)]);
  if (left.equals(right)) return true;
  if (!holdsText(left) || !holdsText(right)) return false;
  // GUARD(test: test/lib/retrieve-diff.test.js::U025: the local source is read where it is, and a line break at the end of a file is no difference): a retrieve leaves out the line break at the end of a class that an editor adds
  return withoutFinalSpace(left) === withoutFinalSpace(right);
}

async function sameFiles(a, b) {
  const [left, right] = [byPlaceInTheComponent(a), byPlaceInTheComponent(b)];
  if (left.size !== right.size || [...left.keys()].some((place) => !right.has(place))) return false;
  for (const [place, file] of left) {
    if (!(await sameFile(file, right.get(place)))) return false;
  }
  return true;
}

/**
 * Compare the content of metadata members between two orgs, or between the
 * local source and an org: each org's members are retrieved in source format
 * into a throwaway project, which is deleted again, and the files of each
 * member are compared. Nothing is written into the project.
 *
 * A member is `same` only when both sides hold the same files with the same
 * bytes, spaces and line breaks at the end of a text file aside. A member that cannot be
 * compared this way is `not-compared` with the reason: a Profile or permission
 * set (see src/lib/access-retrieve.js), a member kept inside the file of its
 * parent, a folder, and a member a retrieve did not return.
 *
 * @param {object} config - loaded sfdt config
 * @param {object} options
 * @param {string} options.left - an org alias, or `local` for the project's source
 * @param {string} options.right - an org alias, or `local`
 * @param {Map<string, Iterable<string>>} options.members - metadata type → member names both sides hold
 * @param {AbortSignal} [options.signal]
 * @returns {Promise<{ results: Map<string, { status: 'same'|'different'|'not-compared', reason?: string }>,
 *   errors: Array<{ org: string, batch: string[], error: string }> }>} `results` by `Type:member`
 */
export async function compareContent(config, { left, right, members, signal }) {
  const results = new Map();
  const keys = [];
  for (const [type, names] of members) {
    for (const name of names) {
      const reason = whyNotComparable(type, name);
      if (reason) results.set(`${type}:${name}`, { status: 'not-compared', reason });
      else keys.push(`${type}:${name}`);
    }
  }
  if (keys.length === 0) return { results, errors: [] };

  const names = [left, right];
  const sides = [];
  try {
    for (const side of names) sides.push(side === LOCAL ? await readLocal(config) : await readOrg(side, config, keys, signal));
    for (const key of keys) {
      const found = sides.map((side) => side.find(key));
      const missing = names.find((_, i) => found[i].length === 0);
      if (sides.some((side) => side.split?.has(key))) {
        results.set(key, { status: 'not-compared', reason: 'its files are in more than one package directory' });
      } else if (missing) {
        results.set(key, { status: 'not-compared', reason: missing === LOCAL ? 'it has no file in the local source' : `it was not retrieved from ${missing}` });
      } else {
        results.set(key, { status: (await sameFiles(found[0], found[1])) ? 'same' : 'different' });
      }
    }
    return { results, errors: sides.flatMap((side) => side.errors) };
  } finally {
    await Promise.all(sides.map((side) => side.remove()));
  }
}
