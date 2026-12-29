import path from 'path';
import fs from 'fs-extra';
import { execa } from './exec.js';
import { listLinksAtRef } from './git-utils.js';

const MAX_HOPS = 40;
const fold = (p) => p.normalize('NFC').toLowerCase();
const partsOf = (p) => p.split(path.sep).join('/').split('/').filter((part) => part && part !== '.');
const isBelow = (p, folder) => p.startsWith(`${folder}/`);
const suffixOf = (p) => /\..*$/.exec(p.slice(p.lastIndexOf('/') + 1))?.[0] ?? '';

async function gitOutput(args, cwd) {
  const res = await execa('git', args, { cwd, reject: false, stripFinalNewline: false });
  if (res.exitCode !== 0) throw new Error(`git ${args[0]} failed: ${String(res.stderr || '').trim()}`);
  return res.stdout;
}

/** The text of a link; git writes it as a plain file when core.symlinks is off. */
const readTarget = (file) => fs.readlink(file).catch(() => fs.readFile(file, 'utf8')).catch(() => null);

/**
 * Follows a path through the links of the repository, by name only, so a
 * submodule that is not checked out still counts. A link that leaves the
 * repository and comes back is only found on disk (see onDisk).
 * @returns {Promise<{ via: string[], end: string|null }>} the links and submodules passed, and where the path ends
 */
async function follow(start, links, keyOf) {
  const via = [];
  let at = [];
  let rest = partsOf(start);
  while (rest.length) {
    const part = rest.shift();
    if (part === '..') {
      at.pop();
      continue;
    }
    at.push(part);
    const link = links.get(at.map(keyOf).join('/'));
    if (!link) continue;
    via.push(link.key);
    if (link.commit) return { via, end: link.key };
    const target = via.length > MAX_HOPS ? null : await readTarget(link.file);
    if (target === null) return { via, end: null };
    at = path.isAbsolute(target) ? [] : at.slice(0, -1);
    rest = [...partsOf(target), ...rest];
  }
  return { via, end: at.map(keyOf).join('/') };
}

/** The links and submodules of HEAD, and the paths changed since `from`, by absolute path. */
async function repositoryAt(root, from) {
  const [top, prefix] = (await gitOutput(['rev-parse', '--show-toplevel', '--show-prefix'], root)).split('\n');
  // GUARD(test: test/lib/changed-links.test.js::keeps two links apart whose names differ in letter case only): on Linux both exist, and one must not hide the other
  const ignoreCase = (await execa('git', ['config', '--type=bool', 'core.ignorecase'], { cwd: root, reject: false })).stdout?.trim() === 'true';
  const keyOf = ignoreCase ? fold : (p) => p;
  const all = await listLinksAtRef('HEAD', [], top);
  if (!all) throw new Error('git ls-tree could not list the links of HEAD');
  const absolute = (p) => partsOf(path.join(top, p)).map(keyOf).join('/');
  const links = new Map(all.map((l) => [absolute(l.path), { ...l, key: absolute(l.path), file: path.join(top, l.path) }]));
  const realName = (name) => fs.realpath.native(`${top.startsWith('/') ? '/' : ''}${name}`).then((p) => partsOf(p).map(keyOf).join('/')).catch(() => null);
  const listChanged = async () => {
    const diff = await gitOutput(['diff', '--name-only', '-z', '--no-renames', '--ignore-submodules=none', '--diff-filter=AMT', from, 'HEAD'], top);
    return diff.split('\0').filter(Boolean).map(absolute);
  };
  return { top, prefix, keyOf, absolute, links, listChanged, realName };
}

/** An absolute path that enters the repository through a link outside it, as git writes the way there. */
async function fromTop(file, top) {
  const above = [];
  for (let dir = path.dirname(file); dir !== path.dirname(dir); dir = path.dirname(dir)) above.unshift(dir);
  for (const dir of above) {
    const real = await fs.realpath.native(dir).catch(() => null);
    if (real && (real === path.resolve(top) || isBelow(real, path.resolve(top)))) return `${real}/${file.slice(dir.length)}`;
  }
  return file;
}

/**
 * Those of `files` (absolute, or relative to `root`) whose content changed since
 * `from`: the file itself, or a link or submodule on the way to it.
 */
export async function changedFilesThroughLinks(root, from, files) {
  if (!files.length) return [];
  const { top, prefix, keyOf, links, listChanged, realName } = await repositoryAt(root, from);
  const changed = new Set(await listChanged());
  const found = [];
  for (const file of files) {
    const name = path.isAbsolute(file) ? await fromTop(file, top) : path.join(top, prefix, file);
    const { via, end } = await follow(name, links, keyOf);
    if ([...via, end, await realName(partsOf(name).join('/'))].some((p) => changed.has(p))) found.push(file);
  }
  return found;
}

/**
 * The symlinks and submodules in (or above) a package directory that changed
 * since `from`, or lead to a change that is not scanned under its own name.
 * Code Analyzer reports nothing for what is behind them.
 *
 * @param {string} root - Project root
 * @param {string[]} dirs - Package directories, relative to `root`
 * @param {string} from - Commit to compare HEAD with
 * @param {string[]} scanned - Changed files that are scanned, relative to `root`
 * @param {string[]} newlyPackaged - Files, links included, to count as changed, relative to `root`
 * @returns {Promise<string[]>} relative to `root`
 */
export async function changedLinks(root, dirs, from, scanned, newlyPackaged = []) {
  const { prefix, keyOf, absolute, links, listChanged, realName } = await repositoryAt(root, from);
  const packages = dirs.map((d) => absolute(prefix + d));
  const inPackages = [...links.values()].filter(({ key }) => packages.some((p) => fold(key) === fold(p) || isBelow(fold(key), fold(p)) || isBelow(fold(p), fold(key))));
  if (!inPackages.length) return [];

  const changed = new Set([...(await listChanged()), ...newlyPackaged.map((f) => absolute(prefix + f))]);
  const own = new Set(scanned.map((f) => absolute(prefix + f)).filter((f) => !links.has(f)));

  const cached = (find) => {
    const known = new Map();
    return (name) => {
      if (!known.has(name)) known.set(name, find(name));
      return known.get(name);
    };
  };
  const byName = cached((name) => follow(name, links, keyOf));
  const onDisk = cached(realName);
  const hidesChange = async (link) => {
    const seen = new Set([link.key]);
    for (const name of seen) {
      const { via, end } = await byName(name);
      if (via.some((l) => changed.has(l))) return true;
      for (const place of new Set([end, await onDisk(name)])) {
        if (place === null) continue;
        for (const file of changed) {
          if (file === place && (!own.has(file) || suffixOf(file) !== suffixOf(name))) return true;
          if (isBelow(file, place) && !own.has(file)) return true;
        }
        for (const key of links.keys()) if (isBelow(key, place)) seen.add(key);
      }
    }
    return false;
  };
  const found = [];
  for (const link of inPackages) if (await hidesChange(link)) found.push(path.relative(prefix || '.', link.path).split(path.sep).join('/'));
  return found;
}
