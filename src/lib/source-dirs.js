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

/**
 * The package directories as project-relative POSIX paths, the form git
 * prints (`git diff --relative`) and Code Analyzer's locations are turned
 * into: `./force-app`, `force-app/` and `.\force-app` become `force-app`;
 * `.` or `./` is the whole project and stays `.`. A directory outside the
 * project root is refused: skipping it would let its changes pass unscanned.
 */
export function normalizePackageDirs(config, packages = config.packageDirectories) {
  const root = projectRootOf(config);
  const raw = packages?.length
    ? packages.map((d) => d.path)
    : [config.defaultSourcePath ?? 'force-app'];
  const out = [];
  for (const d of raw) {
    const { rel, outside } = relativeToRoot(root, d);
    if (outside) {
      throw new Error(`package directory "${d}" is outside the project root (${root})`);
    }
    const dir = rel === '' ? '.' : toPosix(rel);
    if (!out.includes(dir)) out.push(dir);
  }
  return out;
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
    return dir === '.' || filePath.startsWith(`${dir}/`);
  });
}

const MAX_FILES_ON_DISK = 500_000;

/**
 * Every file on disk under the folders, through symlinks too, as paths relative
 * to `cwd`. Dotfiles and `node_modules` are left out, as no deploy reads them.
 *
 * @param {string[]} folders - Relative to `cwd`; a missing one holds nothing
 * @returns {Promise<{ files: Set<string>, unreadable: string[] }>}
 */
export async function listFilesOnDisk(folders, cwd) {
  const files = new Set();
  const unreadable = [];
  const visit = async (rel, parents) => {
    const abs = path.join(cwd, rel);
    let real;
    let entries;
    try {
      real = await fs.realpath(abs);
      if (parents.includes(real)) return;
      entries = await fs.readdir(real, { withFileTypes: true });
    } catch (err) {
      if (err.code !== 'ENOENT') unreadable.push(rel);
      return;
    }
    for (const entry of entries) {
      if (entry.name.startsWith('.') || entry.name === 'node_modules') continue;
      const child = rel === '.' ? entry.name : `${rel}/${entry.name}`;
      const isDirectory = entry.isSymbolicLink()
        ? await fs.stat(path.join(cwd, child)).then((stat) => stat.isDirectory(), () => null)
        : entry.isDirectory();
      if (isDirectory) await visit(child, [...parents, real]);
      else if (isDirectory === false) files.add(child);
      if (files.size > MAX_FILES_ON_DISK) throw new Error(`More than ${MAX_FILES_ON_DISK} files under ${folders.join(', ')}`);
    }
  };
  for (const folder of new Set(folders.map((dir) => dir.replace(/\/+$/, '')))) await visit(folder, []);
  return { files, unreadable };
}
