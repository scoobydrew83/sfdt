import path from 'path';
import fs from 'fs-extra';
import { execa } from './exec.js';
import { listLinksAtRef } from './git-utils.js';

const MAX_HOPS = 40;
const keyOf = (p) => p.normalize('NFC').toLowerCase();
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
 * submodule that is not checked out still counts.
 * @returns {Promise<{ via: string[], end: string|null }>} the links and submodules passed, and where the path ends
 */
async function follow(start, links) {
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

/**
 * The symlinks and submodules in (or above) a package directory that changed
 * since `from`, or lead to a change that is not scanned under its own name.
 * Code Analyzer reports nothing for what is behind them.
 *
 * @param {string} root - Project root
 * @param {string[]} dirs - Package directories, relative to `root`
 * @param {string} from - Commit to compare HEAD with
 * @param {string[]} scanned - Changed files that are scanned, relative to `root`
 * @returns {Promise<string[]>} relative to `root`
 */
export async function changedLinks(root, dirs, from, scanned) {
  const [top, prefix] = (await gitOutput(['rev-parse', '--show-toplevel', '--show-prefix'], root)).split('\n');
  const all = await listLinksAtRef('HEAD', [], top);
  if (!all) throw new Error('git ls-tree could not list the links of HEAD');
  const absolute = (p) => partsOf(path.join(top, p)).map(keyOf).join('/');
  const links = new Map(all.map((l) => [absolute(l.path), { ...l, key: absolute(l.path), file: path.join(top, l.path) }]));
  const packages = dirs.map((d) => absolute(prefix + d));
  const inPackages = [...links.values()].filter(({ key }) => packages.some((p) => key === p || isBelow(key, p) || isBelow(p, key)));
  if (!inPackages.length) return [];

  const diff = await gitOutput(['diff', '--name-only', '-z', '--no-renames', '--ignore-submodules=none', '--diff-filter=AMT', from, 'HEAD'], top);
  const changed = new Set(diff.split('\0').filter(Boolean).map(absolute));
  const own = new Set(scanned.map((f) => absolute(prefix + f)).filter((f) => !links.has(f)));

  const hidesChange = async (link) => {
    const seen = new Set([link.key]);
    for (const name of seen) {
      const { via, end } = await follow(name, links);
      if (via.some((l) => changed.has(l))) return true;
      if (end === null) continue;
      for (const file of changed) {
        if (file === end && (!own.has(file) || suffixOf(file) !== suffixOf(name))) return true;
        if (isBelow(file, end) && !own.has(file)) return true;
      }
      for (const key of links.keys()) if (isBelow(key, end)) seen.add(key);
    }
    return false;
  };
  const found = [];
  for (const link of inPackages) if (await hidesChange(link)) found.push(path.relative(prefix || '.', link.path).split(path.sep).join('/'));
  return found;
}
