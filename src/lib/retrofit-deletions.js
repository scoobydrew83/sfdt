import path from 'path';
import { execa } from './exec.js';
import { gitIn } from './git-objects.js';
import { buildSourceInventory } from './source-inventory.js';
import { normalizePackageDirs } from './source-dirs.js';
import { listingGap } from './overwrite-guard.js';
import { isFolderMember } from './org-inventory.js';
import { decodedName, hasNoFileOfItsOwn } from './shared-metadata-files.js';

const LISTS_CUSTOM_ONLY = new Set(['CustomField', 'CustomObject']);
const MAX_SHOWN = 20;
const FILES_PER_GIT_CALL = 100;

const sameName = (name) => decodedName(name).toLowerCase();

function whyKept(type, name, files, allFiles) {
  if (hasNoFileOfItsOwn(type) || files.length === 0) return 'it is kept in a file it shares with other components';
  const own = new Set(files);
  const folders = files.map((file) => path.posix.dirname(file)).filter((dir) => path.posix.basename(dir) === name.split(/[./]/).pop());
  const shared = folders.some((dir) => allFiles.some((file) => !own.has(file) && file.startsWith(`${dir}/`)));
  return shared ? 'its folder holds other components' : null;
}

/**
 * The local components of a retrofit's metadata types that the source org does
 * not have, as far as its listing can tell.
 *
 * A local component that was never deployed to the source org looks the same
 * as one that was deleted there, so `notInSource` means "deleted there, or
 * never there". It holds a component only when the listing proves the absence:
 * the type was listed, lists at least one member, and its listing is complete
 * (`listingGap` in src/lib/overwrite-guard.js). A component whose absence the
 * listing cannot prove is in `notJudged`. Nothing is named for
 * - a type that could not be listed, or one with a folder that could not be,
 * - a folder itself,
 * - a standard field or object: the org lists the custom ones only.
 *
 * @param {object} config - loaded sfdt config
 * @param {object} options
 * @param {string[]} options.types - the metadata types of the retrofit
 * @param {Map<string, Set<string>|Map<string, unknown>>} options.inventory - what the source org listed
 * @param {{ types: string[], folders?: Array<{ type: string }> }|null} options.unlisted - from `fetchOrgInventory`
 * @param {string[]} [options.dirs] - the package directories, from the project root
 * @returns {Promise<{ notInSource: Array<{ type: string, name: string, files: string[], kept?: string }>,
 *   notJudged: Array<{ type: string, name: string }> }>} `files` from the project root; `kept`: why
 *   `removeFromSource` leaves the component
 */
export async function findNotInSource(config, { types, inventory, unlisted, dirs = normalizePackageDirs(config) }) {
  const root = config._projectRoot ?? process.cwd();
  const local = new Map();
  const filesOf = new Map();
  for (const dir of dirs) {
    const found = await buildSourceInventory(path.join(root, dir), { projectRoot: root });
    for (const [type, names] of found.inventory) local.set(type, new Set([...(local.get(type) ?? []), ...names]));
    for (const [key, files] of found.files) filesOf.set(key, [...(filesOf.get(key) ?? []), ...files]);
  }
  const allFiles = [...filesOf.values()].flat();
  const skipped = new Set([...(unlisted?.types ?? []), ...(unlisted?.folders ?? []).map((folder) => folder.type)]);

  const notInSource = [];
  const notJudged = [];
  for (const type of types) {
    if (skipped.has(type)) continue;
    const listed = new Set([...(inventory.get(type)?.keys() ?? [])].map(sameName));
    for (const name of [...(local.get(type) ?? [])].sort()) {
      if (isFolderMember(type, name) || listed.has(sameName(name))) continue;
      const gap = listingGap(type, name);
      if (gap && LISTS_CUSTOM_ONLY.has(type)) continue;
      if (gap || listed.size === 0) {
        notJudged.push({ type, name });
        continue;
      }
      const files = [...(filesOf.get(`${type}:${name}`) ?? [])].sort();
      const kept = whyKept(type, name, files, allFiles);
      notInSource.push({ type, name, files, ...(kept ? { kept } : {}) });
    }
  }
  return { notInSource, notJudged };
}

const insideProject = (file) => !path.isAbsolute(file) && !file.split(/[\\/]/).includes('..');

async function gitOnFiles(projectRoot, args, files, env) {
  const out = [];
  for (let i = 0; i < files.length; i += FILES_PER_GIT_CALL) {
    const all = [...args, '--', ...files.slice(i, i + FILES_PER_GIT_CALL)];
    if (env) out.push(await gitIn(projectRoot).must('The removed components could not be taken out', all, { env }));
    else out.push((await execa('git', all, { cwd: projectRoot })).stdout ?? '');
  }
  return out.join('');
}

/**
 * Remove components from the local source with `git rm`, so that only files
 * git tracks are deleted and the deletions are staged. A component that has
 * `kept`, has no file, or has a file that git does not track or that lies
 * outside the project stays; the last two get `kept` set here.
 *
 * @param {string} projectRoot
 * @param {Array<{ type: string, name: string, files: string[], kept?: string }>} components - from `findNotInSource`
 * @param {{ env?: object }} [options] - `env`: the git environment of a checkout that is not the project's own
 * @returns {Promise<object[]>} the components that were removed
 */
export async function removeFromSource(projectRoot, components, { env } = {}) {
  const wanted = components.filter((component) => !component.kept && component.files.length > 0);
  const askable = wanted.flatMap((component) => component.files).filter(insideProject);
  const tracked = new Set((await gitOnFiles(projectRoot, ['ls-files', '-z'], askable, env)).split('\0').filter(Boolean));

  const removable = [];
  for (const component of wanted) {
    if (component.files.every((file) => tracked.has(file))) removable.push(component);
    else component.kept = 'git does not track all its files';
  }
  await gitOnFiles(projectRoot, ['rm', '--quiet'], removable.flatMap((component) => component.files), env);
  return removable;
}

const shown = (rows) => [
  ...rows.slice(0, MAX_SHOWN),
  ...(rows.length > MAX_SHOWN ? [`  … +${rows.length - MAX_SHOWN} more (all of them with --json)`] : []),
];

/**
 * What a retrofit says about the local components the source org does not have.
 *
 * @param {string} source - the source org
 * @param {{ notInSource: object[], notJudged: object[] }} found - from `findNotInSource`
 * @param {{ removed: object[]|null, where?: string }} options - `removed`: what `removeFromSource`
 *   returned, null when it did not run; `where`: what the components are removed from
 * @returns {string[]}
 */
export function notInSourceLines(source, { notInSource, notJudged }, { removed, where = 'from the local source' }) {
  const lines = [];
  if (notInSource.length > 0) {
    const gone = new Set(removed ?? []);
    const note = (component) => {
      if (gone.has(component)) return ` (removed ${where})`;
      return component.kept ? ` (stays: ${component.kept})` : '';
    };
    lines.push(
      `${notInSource.length} local component(s) are not in ${source}. Each was deleted there, or was never there:`,
      ...shown(notInSource.map((component) => `  ${component.type} ${component.name}${note(component)}`)),
    );
    if (!removed) lines.push(`Nothing was removed. --include-deletions removes them ${where}${where.includes('pull request') ? '' : ' in the retrofit commit'}, except those marked "stays".`);
  }
  if (notJudged.length > 0) {
    lines.push(
      `${notJudged.length} ${notInSource.length > 0 ? 'more ' : ''}local component(s) are not in the listing of ${source}, ` +
        'which is not known to be complete for their type or was empty, so they were not judged and are never removed:',
      ...shown(notJudged.map((component) => `  ${component.type} ${component.name}`)),
    );
  }
  return lines;
}
