import path from 'path';
import fs from 'node:fs/promises';

/**
 * Build repeated `--source-dir <path>` argument pairs for `sf project
 * retrieve` commands from configured packageDirectories, falling back to
 * the default source path.
 *
 * @param {object} config - Loaded sfdt config
 * @returns {string[]} e.g. ['--source-dir', 'force-app/main/default']
 */
export function buildSourceDirArgs(config) {
  const dirs = config.packageDirectories?.length
    ? config.packageDirectories.map((d) => d.path)
    : [config.defaultSourcePath ?? 'force-app/main/default'];
  return dirs.flatMap((d) => ['--source-dir', d]);
}

const toPosix = (p) => p.split(path.sep).join('/');

const projectRootOf = (config) => path.resolve(config._projectRoot ?? process.cwd());

function relativeToRoot(root, dir) {
  // GUARD(test: test/lib/quality-gate-package-dirs.test.js::G17: package directories become project-relative POSIX paths, "." is the whole): sfdx-project.json may be written on Windows
  const given = String(dir ?? '').replace(/\\/g, '/');
  const rel = path.relative(root, path.resolve(root, given.split('/').join(path.sep)));
  const outside = rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel);
  return { rel, outside };
}

const readPackageDirs = (config, packages) => {
  const root = projectRootOf(config);
  const raw = packages?.length ? packages.map((d) => d.path) : [config.defaultSourcePath ?? 'force-app'];
  return raw.map((given) => {
    const { rel, outside } = relativeToRoot(root, given);
    return { given, outside, dir: rel === '' ? '.' : toPosix(rel) };
  });
};

export const packageDirsOf = (config) => [...new Set(readPackageDirs(config, config.packageDirectories).map(({ dir }) => dir))];

/**
 * The package directories as project-relative POSIX paths, the form git
 * prints (`git diff --relative`) and Code Analyzer's locations are turned
 * into: `./force-app`, `force-app/` and `.\force-app` become `force-app`;
 * `.` or `./` is the whole project and stays `.`. A directory outside the
 * project root is refused: skipping it would let its changes pass unscanned.
 */
export function normalizePackageDirs(config, packages = config.packageDirectories) {
  const read = readPackageDirs(config, packages);
  const refused = read.find(({ outside }) => outside);
  if (refused) throw new Error(`package directory "${refused.given}" is outside the project root (${projectRootOf(config)})`);
  return [...new Set(read.map(({ dir }) => dir))];
}

export function packageDiffPaths(config, packages = config.packageDirectories) {
  const dirs = packages?.length
    ? normalizePackageDirs(config, packages)
    : normalizePackageDirs(config, []).map((dir) => dir.split('/')[0]);
  return dirs.map((dir) => (dir === '.' ? dir : `${dir}/`));
}

function outsidePackageDirs(config) {
  const root = projectRootOf(config);
  const out = [];
  for (const d of config.packageDirectories ?? []) {
    const { rel, outside } = relativeToRoot(root, d.path);
    if (outside && !out.includes(`${toPosix(rel)}/`)) out.push(`${toPosix(rel)}/`);
  }
  return out;
}

export function packageDiffScope(config, packages = config.packageDirectories) {
  const root = projectRootOf(config);
  const listed = packages ?? [];
  const leftOut = outsidePackageDirs(config);
  const outside = listed.filter((d) => relativeToRoot(root, d.path).outside);
  if (outside.length === 0) return { paths: packageDiffPaths(config, listed), warnings: [], leftOut };

  const names = outside.map((d) => `"${d.path}"`).join(', ');
  const one = outside.length === 1;
  if (outside.length === listed.length) {
    throw new Error(
      `No package directory to compare is inside the project folder (${root}): ${names} ${one ? 'is' : 'are'} outside it.`,
    );
  }
  return {
    paths: packageDiffPaths(config, listed.filter((d) => !outside.includes(d))),
    warnings: [
      one
        ? `The package directory ${names} is outside the project folder: changes there are not compared, and components it holds are not deleted.`
        : `The package directories ${names} are outside the project folder: changes there are not compared, and components they hold are not deleted.`,
    ],
    leftOut,
  };
}

export function isUnderFolders(folders, filePath) {
  return folders.some((folder) => {
    const dir = folder.replace(/\/+$/, '');
    return dir === '.' ? !/^\.\.(\/|$)/.test(filePath) : filePath.startsWith(`${dir}/`);
  });
}

const MAX_FILES_ON_DISK = 500_000;
const MAX_REPEAT_VISITS = 200_000;

/** Names no deploy reads: dotfiles and `node_modules`. */
export const isNeverSource = (name) => name.startsWith('.') || name === 'node_modules';

/** The symlink that leads nowhere on the way to a missing folder, if one is why it is missing. */
async function danglingLinkOn(folder, cwd) {
  const parts = folder.split('/');
  for (let count = 1; count <= parts.length; count++) {
    const at = parts.slice(0, count).join('/');
    const found = await fs.lstat(path.join(cwd, at)).catch(() => null);
    if (!found) return null;
    if (found.isSymbolicLink() && !(await fs.stat(path.join(cwd, at)).catch(() => null))) return at;
  }
  return null;
}

/**
 * Every file on disk under the folders, through symlinks too, as paths relative
 * to `cwd`, without the names of isNeverSource.
 *
 * `problems` has one sentence part for each folder that could not be read in
 * full. Reading folders again through other links is limited in total, or
 * folders that link to each other would take forever. `dangling` are the
 * symlinks that lead nowhere, `visited` the real paths of the folders read.
 *
 * @param {string[]} folders - Relative to `cwd`; a missing one holds nothing
 * @returns {Promise<{ files: Set<string>, problems: string[], dangling: string[], visited: Set<string> }>}
 */
export async function listFilesOnDisk(folders, cwd) {
  const files = new Set();
  const problems = new Set();
  const dangling = [];
  const listings = new Map();
  let repeatVisits = 0;

  const list = async (real) => {
    const entries = await fs.readdir(real, { withFileTypes: true });
    const listing = [];
    for (const entry of entries) {
      if (isNeverSource(entry.name)) continue;
      const at = path.join(real, entry.name);
      if (!entry.isSymbolicLink()) {
        listing.push({ name: entry.name, folder: entry.isDirectory() ? at : null });
        continue;
      }
      const target = await fs.realpath(at).catch(() => null);
      const stat = target && (await fs.stat(target).catch(() => null));
      listing.push({ name: entry.name, folder: stat?.isDirectory() ? target : null, dangling: !stat });
    }
    return listing;
  };

  const visit = async (rel, real, parents) => {
    if (files.size > MAX_FILES_ON_DISK) {
      problems.add(`there are more than ${MAX_FILES_ON_DISK} files on disk under ${folders.join(', ')}`);
      return;
    }
    if (listings.has(real)) repeatVisits += 1;
    if (repeatVisits > MAX_REPEAT_VISITS) {
      problems.add(`the links under ${folders.join(', ')} lead to the same folders too many times`);
      return;
    }
    const isFirst = !listings.has(real);
    if (isFirst) listings.set(real, await list(real).catch(() => null));
    const listing = listings.get(real);
    if (listing === null) {
      problems.add(`the folder "${rel}" cannot be read`);
      return;
    }
    const chain = [...parents, real];
    for (const entry of listing) {
      if (chain.includes(entry.folder)) continue;
      if (repeatVisits > MAX_REPEAT_VISITS) return;
      const child = rel === '.' ? entry.name : `${rel}/${entry.name}`;
      if (entry.folder) await visit(child, entry.folder, chain);
      else if (entry.dangling) {
        if (isFirst) dangling.push(child);
      }
      else files.add(child);
    }
  };

  for (const folder of new Set(folders.map((dir) => dir.replace(/\/+$/, '')))) {
    try {
      await visit(folder, await fs.realpath(path.join(cwd, folder)), []);
    } catch (err) {
      if (err.code !== 'ENOENT') problems.add(`the folder "${folder}" cannot be read`);
      const link = await danglingLinkOn(folder, cwd);
      if (link) dangling.push(link);
    }
  }
  return { files, problems: [...problems], dangling, visited: new Set(listings.keys()) };
}
