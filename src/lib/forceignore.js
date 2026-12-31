import path from 'path';
import { existsSync, readFileSync } from 'node:fs';
import ignore from 'ignore';

/**
 * Which directories the Salesforce CLI normally writes nothing into because of
 * `.forceignore`.
 *
 * `sf project retrieve start --output-dir <dir>` does not write a file that
 * `.forceignore` excludes, and it does not say so: it exits 0 with
 * `success: true` and `files: []`. A retrieve into an excluded directory leaves
 * an empty directory behind. This module answers "would that happen here?"
 * before anything is retrieved.
 *
 * How the Salesforce CLI decides, read from the `ForceIgnore` class and the file
 * writer of @salesforce/source-deploy-retrieve 13.14.5 (bundled with Salesforce
 * CLI 2.161.16) and compared with that class on the same directory trees:
 *
 * - It looks for the nearest `.forceignore` at or above the output directory.
 *   Without one nothing is excluded, hidden or not.
 * - With one, paths are read relative to the folder that holds it, with the
 *   rules of the file (gitignore syntax, the `ignore` package) after a few
 *   built-in ones.
 * - Built in: any path part that starts with a dot, any part that ends in
 *   `.dup`, and the two package2 file names. The Salesforce CLI does write below
 *   such a part where a `!` rule of the file re-includes it, and into some
 *   folders of its own store under `.sf/orgs`. This module is stricter: it
 *   treats every such part as excluded.
 */

const FILE_NAME = '.forceignore';
const RESERVED_NAMES = ['package2-descriptor.json', 'package2-manifest.json'];

/**
 * The nearest `.forceignore` at or above `startDir`, which need not exist.
 *
 * @param {string} startDir - absolute directory
 * @returns {string|null} absolute path of the file
 */
export function findForceIgnore(startDir) {
  for (let dir = path.resolve(startDir); ; dir = path.dirname(dir)) {
    const candidate = path.join(dir, FILE_NAME);
    if (existsSync(candidate)) return candidate;
    if (path.dirname(dir) === dir) return null;
  }
}

/**
 * Why the Salesforce CLI would normally write nothing into `absDir`, or null
 * when it would write there.
 *
 * - `hidden`: the path part `part` starts with a dot.
 * - `reserved`: the path part `part` is a name the Salesforce CLI normally skips.
 * - `rule`: the rules of the `.forceignore` file exclude the directory.
 *
 * `file` is the `.forceignore` that applies and `relative` the directory as
 * that file sees it (forward slashes).
 *
 * @param {string} absDir - absolute directory, which need not exist
 * @returns {{ reason: 'hidden'|'reserved'|'rule', part?: string, file: string, relative: string }|null}
 */
export function forceIgnoredDirectory(absDir) {
  const dir = path.resolve(absDir);
  const file = findForceIgnore(dir);
  if (!file) return null;

  const parts = path.relative(path.dirname(file), dir).split(path.sep).filter(Boolean);
  if (parts.length === 0) return null;
  const relative = parts.join('/');

  let contents;
  try {
    contents = readFileSync(file, 'utf8');
  } catch {
    // GUARD(test: test/lib/forceignore.test.js::U115: a .forceignore that cannot be read excludes nothing, not even a hidden): without a readable file nothing is excluded, as in the Salesforce library
    return null;
  }

  const hidden = parts.find((part) => part.startsWith('.'));
  if (hidden) return { reason: 'hidden', part: hidden, file, relative };
  const reserved = parts.find((part) => part.endsWith('.dup') || RESERVED_NAMES.includes(part));
  if (reserved) return { reason: 'reserved', part: reserved, file, relative };
  // GUARD(test: test/lib/forceignore.test.js::U115: a rule that matches only directories applies to the directory itself): a rule that ends in a slash matches only with the trailing slash
  return ignore().add(contents).ignores(`${relative}/`) ? { reason: 'rule', file, relative } : null;
}

/**
 * A function that says whether the rules of the nearest `.forceignore` at or
 * above `absDir` exclude a file, given its path relative to `absDir` with
 * forward slashes. Without a readable file it excludes nothing. The Salesforce
 * CLI also asks whether a file it has not written yet is excluded as a
 * directory, so a rule that ends in a slash excludes a file of that name.
 *
 * @param {string} absDir - absolute directory, which need not exist
 * @returns {(relativeFile: string) => boolean}
 */
export function forceIgnoredFiles(absDir) {
  const forceignore = findForceIgnore(absDir);
  if (!forceignore) return () => false;
  let rules;
  try {
    rules = ignore().add(readFileSync(forceignore, 'utf8'));
  } catch {
    return () => false;
  }
  const place = path.relative(path.dirname(forceignore), path.resolve(absDir)).split(path.sep).filter(Boolean);
  return (relativeFile) => {
    const file = [...place, relativeFile].join('/');
    return rules.ignores(file) || rules.ignores(`${file}/`);
  };
}
