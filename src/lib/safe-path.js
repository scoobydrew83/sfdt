import path from 'path';
import fs from 'fs-extra';
import { constants as fsConstants, existsSync, lstatSync, realpathSync } from 'node:fs';
import { randomUUID } from 'node:crypto';

/**
 * Path-containment guards shared by every surface that turns caller-supplied
 * text into a filesystem path.
 *
 * The GUI routes have carried these checks since they were written; the MCP
 * handlers never did, which is how the two surfaces drifted apart on the same
 * parameters (sfdt-private#5, #6). Both now import from here so the next
 * surface inherits the guard instead of forgetting it.
 *
 * MCP arguments are chosen by a model, and this CLI's AI surfaces feed that
 * model untrusted org content (Apex compile errors, flow metadata, deploy
 * failure text). A path argument is therefore an untrusted input, not a
 * developer-supplied one, and `confirmExecution` does not change that — it
 * authorises the *operation*, while the model still supplies the argument.
 */

// GUARD(test: test/lib/safe-path.test.js::rejects a traversal used as a data-set name): the name becomes a path segment
export const SET_RE = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;

/**
 * Resolve `input` against `root` and assert the result stays inside it.
 *
 * Rejects non-strings, absolute paths and any `..` segment before resolving,
 * then re-checks the resolved path — `path.resolve` returns an absolute input
 * verbatim and collapses `../` silently, so the pre-checks alone are not a
 * containment proof.
 *
 * Throws rather than returning null: every caller treats a rejected path as a
 * hard error, and a thrown message keeps the reason attached to the value.
 *
 * Lexical containment only: `path.resolve` does not resolve symlinks, so this alone does
 * not prove the path stays inside the project on disk. That is fine for a WRITE target,
 * which may not exist yet — but a read must additionally go through `readFileInProject`
 * below. The `ponytail:` note that used to sit here deferred the symlink upgrade until
 * "untrusted writers gain the ability to plant symlinks in the project tree"; a cloned
 * repository is that writer, so the upgrade came due. (sfdt-private#23)
 */
export function resolveInProject(root, input, label = 'path') {
  if (typeof input !== 'string' || input.length === 0) {
    throw new Error(`Invalid ${label}: expected a non-empty string`);
  }
  if (path.isAbsolute(input)) {
    throw new Error(`Invalid ${label}: absolute paths are not allowed`);
  }
  if (input.split(/[/\\]/).includes('..')) {
    throw new Error(`Invalid ${label}: '..' segments are not allowed`);
  }
  const rootAbs = path.resolve(root);
  const resolved = path.resolve(rootAbs, input);
  if (resolved !== rootAbs && !resolved.startsWith(rootAbs + path.sep)) {
    throw new Error(`Invalid ${label}: resolves outside the project`);
  }
  return resolved;
}

/**
 * Read a file that must genuinely live inside `root` on disk.
 *
 * `resolveInProject` proves containment lexically, which a symlink defeats: `path.resolve`
 * does not follow links and `fs.readFile` does, so an in-project `logs/deploy.log` pointing
 * at `~/.sfdx/<user>.json` or `~/.aws/credentials` passed the check and read the target.
 * This was closed once on the manifest-viewer route and left on the five sibling routes that
 * share the primitive, so it lives here now — the guard belongs where all callers pass
 * through, not at whichever route someone remembers.
 *
 * Two layers, because neither is sufficient alone:
 *  - `O_NOFOLLOW` makes the kernel refuse a symlinked LEAF at open time, so the check and
 *    the read are one operation and a TOCTOU race has nowhere to live.
 *  - realpath containment catches a symlinked PARENT directory, which resolves normally and
 *    O_NOFOLLOW would happily open through.
 *
 * @param {string} root       Directory the file must resolve inside.
 * @param {string} input      Caller-supplied relative path.
 * @param {object} [options]
 * @param {string} [options.encoding='utf8']
 * @param {string} [options.label='path']
 * @returns {Promise<string|Buffer>}
 */
export async function readFileInProject(root, input, options = {}) {
  const { label = 'path' } = options;
  return readFileContained(root, resolveInProject(root, input, label), options);
}

/**
 * Write a file that must genuinely live inside `root` on disk.
 *
 * The counterpart to `readFileContained`, and needed for the same reason. Lexical containment
 * is enough to stop `../` traversal in a write target, which is why it was left at that — but
 * it does nothing about a symlink, and a committed `changelogs/pkg.md -> ~/.zshrc` arrives
 * with the clone. `O_NOFOLLOW` makes the kernel refuse a symlinked leaf at open time; the
 * parent directory is realpath-checked because the leaf may not exist yet, so it cannot be
 * resolved on its own.
 *
 * @param {string} root      Directory the file must stay inside.
 * @param {string} absPath   Already-resolved absolute path.
 * @param {string} data      Contents to write.
 * @param {object} [options] `encoding` (default 'utf8'), `label` (default 'path').
 */
export async function writeFileContained(root, absPath, data, options = {}) {
  const { encoding = 'utf8', label = 'path' } = options;
  const target = await containedWriteTarget(root, absPath, label);
  try {
    await fs.writeFile(target, data, { encoding, flag: WRITE_NOFOLLOW });
  } catch (err) {
    throw refuseSymlink(err, label);
  }
}

/**
 * Open a file for writing (create or truncate) that must genuinely live inside `root` on
 * disk, and return the file descriptor.
 *
 * The guard behind `writeFileContained`, split out for writers that stream rather than hand
 * over one string — `sfdt data load` rewrites a CSV that can be hundreds of MB, and a
 * committed `.sfdt/data/<set>/.mapped -> ../../../.git` turned that copy into an overwrite of
 * `.git/config`. Returning an fd (`fs.createWriteStream(null, { fd })`) keeps the check and
 * the open one operation, so a streaming caller gets the same guarantee instead of a second
 * copy of it.
 *
 * @param {string|string[]} root  Directory (or directories) the file must stay inside.
 * @param {string} absPath        Already-resolved absolute path.
 * @param {object} [options]      `label` (default 'path').
 * @returns {Promise<number>} an fd opened O_WRONLY|O_CREAT|O_TRUNC|O_NOFOLLOW.
 */
export async function openFileContainedForWrite(root, absPath, options = {}) {
  const { label = 'path' } = options;
  const target = await containedWriteTarget(root, absPath, label);
  try {
    return await fs.open(target, WRITE_NOFOLLOW);
  } catch (err) {
    throw refuseSymlink(err, label);
  }
}

const WRITE_NOFOLLOW = fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_TRUNC | fsConstants.O_NOFOLLOW;

/**
 * `writeFileContained`, but all or nothing: the data goes to a temporary file in the same
 * folder, which then replaces the target in one step. A write that is interrupted leaves the
 * old file as it was (and a `.<name>.*.tmp` beside it), and a reader never sees half a file.
 *
 * A rename would replace a symlink rather than follow it, but a symlinked target is refused
 * here as it is by the other writers.
 *
 * @param {object} [options] `mode` of the file (default 0o666 less the umask), `label`.
 */
export async function writeFileAtomicContained(root, absPath, data, { mode = 0o666, label = 'path' } = {}) {
  const target = await containedWriteTarget(root, absPath, label);
  const existing = await fs.lstat(target).catch(() => null);
  if (existing?.isSymbolicLink()) throw new Error(`Invalid ${label}: symlinks are not allowed`);
  const tmp = path.join(path.dirname(target), `.${path.basename(target)}.${process.pid}-${randomUUID()}.tmp`);
  try {
    const fd = await fs.open(tmp, fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL, mode);
    try {
      await fs.writeFile(fd, data, 'utf8');
      await fs.fsync(fd);
    } finally {
      await fs.close(fd);
    }
    await fs.rename(tmp, target);
  } catch (err) {
    await fs.remove(tmp).catch(() => {});
    throw err;
  }
}

/**
 * Create `dir` and its missing parents, only when the place they would really be created in
 * lies inside `root`. `fs.ensureDir` follows a symlink and creates folders at its target
 * before any contained write gets to refuse it.
 *
 * @param {object} [options] `mode` of the folders it creates, `label` (default 'path').
 */
export async function ensureDirContained(root, dir, { mode = 0o777, label = 'path' } = {}) {
  const resolved = path.resolve(dir);
  if (!lexicallyInside(root, resolved)) throw new Error(`Invalid ${label}: resolves outside the project`);
  const own = toRoots(root).find((r) => lexicallyInside(r, resolved));
  // GUARD(test: test/lib/safe-path-symlink.test.js::creates a configured folder outside the project that does not exist yet): a missing root would be judged by the folder above it and refused
  if (!(await fs.lstat(own).catch(() => null))) await fs.mkdir(own, { recursive: true, mode });
  let existing = resolved;
  while (!(await fs.lstat(existing).catch(() => null)) && path.dirname(existing) !== existing) existing = path.dirname(existing);
  const real = await fs.realpath(existing).catch(() => null);
  // GUARD(test: test/lib/safe-path-symlink.test.js::G06: creates nothing through a link out of the project, dangling or not): a link that leads nowhere is refused
  if (!real) throw new Error(`Invalid ${label}: symlinks are not allowed`);
  await assertInsideRoot(root, real, label);
  await fs.mkdir(resolved, { recursive: true, mode });
}

/**
 * The containment half of a contained write, shared by the whole-string and streaming
 * writers so there is one copy of it: lexical pre-check, then the PARENT realpath-checked
 * (the leaf may not exist yet, so it has no realpath of its own). Returns the physical path
 * to open with O_NOFOLLOW, which covers a symlinked leaf.
 */
async function containedWriteTarget(root, absPath, label) {
  const resolved = path.resolve(absPath);
  if (!lexicallyInside(root, resolved)) {
    throw new Error(`Invalid ${label}: resolves outside the project`);
  }
  const realParent = await realpathOrSelf(path.dirname(resolved));
  await assertInsideRoot(root, realParent, label);
  return path.join(realParent, path.basename(resolved));
}

/** ELOOP is O_NOFOLLOW refusing a symlinked leaf — a refusal, reported as one. */
function refuseSymlink(err, label) {
  return err?.code === 'ELOOP' ? new Error(`Invalid ${label}: symlinks are not allowed`) : err;
}

/**
 * Resolve a caller-supplied relative path that will be read by SOMETHING ELSE — an external
 * process, not this one.
 *
 * `readFileInProject` can use `O_NOFOLLOW` because it does the opening. When the path is
 * handed to `sf` (or any child process), that process opens it and follows links, so the only
 * guard available here is to prove physical containment before handing it over. Lexical
 * containment is not enough and never was: a committed `scripts/x.apex -> ~/.sfdx/<user>.json`
 * passes `resolveInProject` intact, and `sf apex run --file` then uploads that file's contents
 * to the org as anonymous Apex — where the compile error echoes them straight back to the
 * model that chose the path.
 *
 * There is an unavoidable TOCTOU gap between this check and the child process's open. It is
 * still worth checking: the attack this closes is a symlink COMMITTED in a repo, which is
 * present before the call and does not need to race it.
 *
 * @returns {Promise<string>} the resolved path, once proven to be physically inside `root`.
 */
export async function resolveForExternalRead(root, input, label = 'path') {
  const resolved = resolveInProject(root, input, label);
  const real = await fs.realpath(resolved).catch(() => null);
  if (!real) {
    throw Object.assign(new Error(`Invalid ${label}: file not found`), { code: 'ENOENT' });
  }
  await assertInsideRoot(root, real, label);
  return resolved;
}

/**
 * `fs.realpath`, falling back to the input when it cannot be resolved (the path does not
 * exist yet, or is a dangling link).
 *
 * Every containment check in this file compares PHYSICAL paths, because the lexical ones lie:
 * `path.resolve` does not follow symlinks, but every filesystem call that comes after it does.
 * The fallback is safe for containment specifically because a path that cannot be realpathed
 * also cannot be opened — the operation the check guards fails on its own.
 */
export async function realpathOrSelf(p) {
  return fs.realpath(p).catch(() => p);
}

/**
 * Assert that an already-resolved PHYSICAL path lies inside `root`, comparing realpath to
 * realpath. Returns the realpathed root so callers can build on it.
 *
 * Factored out rather than written twice. The bug this release exists to fix survived because
 * the same guard was applied at one call site and not extracted to where its siblings route;
 * leaving the physical-containment comparison duplicated between the read and write helpers
 * would be that identical risk one level down — a future edit only has to miss one copy.
 *
 * Resolving only ONE side breaks wherever the root itself sits under a link: macOS puts temp
 * dirs at /var/folders/… which is a symlink to /private/var/folders/…, and legitimate files
 * would be refused.
 */
async function assertInsideRoot(root, physical, label) {
  for (const r of toRoots(root)) {
    const realRoot = await realpathOrSelf(path.resolve(r));
    if (physical === realRoot || physical.startsWith(realRoot + path.sep)) return realRoot;
  }
  throw new Error(`Invalid ${label}: resolves outside the project`);
}

/** `root` may be a single directory or several — a file legitimately reachable under any. */
const toRoots = (root) => (Array.isArray(root) ? root : [root]);

/**
 * The roots for a file in a configured folder: the project, and that folder too when the
 * configuration places it outside. A folder inside the project is no root of its own, or a
 * committed `logs -> ~/.aws` would be its own permission.
 */
export function containmentRoots(projectRoot, dir) {
  return lexicallyInside(projectRoot, path.resolve(dir)) ? [projectRoot] : [projectRoot, dir];
}

const PROJECT_FILES = ['sfdx-project.json', path.join('.sfdt', 'config.json')];

const realpathOrNull = (p) => {
  try {
    return realpathSync(p);
  } catch {
    return null;
  }
};

const linked = (p) => lstatSync(p, { throwIfNoEntry: false });

const isSameOrInside = (p, folder) => p === folder || p.startsWith(folder.endsWith(path.sep) ? folder : folder + path.sep);

/**
 * The project `dir` belongs to: the nearest folder above it with a project file. When a link leads to that
 * folder from another project above it, the one above counts, or the target of the link would vouch for itself.
 */
function projectOf(dir) {
  let project = null;
  for (let at = dir; ; at = path.dirname(at)) {
    if (PROJECT_FILES.some((file) => existsSync(path.join(at, file)))) {
      if (!project || !isSameOrInside(realpathSync(project), realpathSync(at))) project = at;
    }
    if (at === path.dirname(at)) return project;
  }
}

/**
 * Throws when a file sfdt keeps for itself (in the log folder or `.sfdt`) would be written through a link:
 * the file is one, or a folder on the way leads out of the project. A repository can contain such links.
 * For writers that know the file but not the project; the others use the contained writers above.
 */
export function assertOwnFile(file) {
  const target = path.resolve(file);
  if (linked(target)?.isSymbolicLink()) throw new Error(`Invalid path ${target}: symlinks are not allowed`);
  const project = projectOf(path.dirname(target));
  if (project) assertNoLinkOut(project, path.dirname(target), target);
}

/** Throws when `file`, or a folder on the way to it, is a link that leads out of `root`. Links inside `root` are fine. */
export function assertNoLinkOut(root, file, named = file) {
  if (!linked(root)) return;
  let existing = path.resolve(file);
  while (!linked(existing)) existing = path.dirname(existing);
  const real = realpathOrNull(existing);
  if (!real || !isSameOrInside(real, realpathSync(root))) throw new Error(`Invalid path ${named}: resolves outside the project`);
}

/** Lexical containment against any of the roots. Cheap pre-check; never a proof on its own. */
function lexicallyInside(root, resolved) {
  return toRoots(root).some((r) => {
    const abs = path.resolve(r);
    return resolved === abs || resolved.startsWith(abs + path.sep);
  });
}

/**
 * Same guarantee as `readFileInProject`, for callers that already hold a resolved absolute
 * path (a glob hit, or a route that built and prefix-checked it itself).
 *
 * @param {string} root      Directory the file must stay inside.
 * @param {string} absPath   Already-resolved absolute path.
 * @param {object} [options] `encoding` (default 'utf8'), `label` (default 'path').
 * @returns {Promise<string|Buffer>}
 */
export async function readFileContained(root, absPath, options = {}) {
  const { encoding = 'utf8', label = 'path' } = options;
  const resolved = path.resolve(absPath);

  if (!lexicallyInside(root, resolved)) {
    throw new Error(`Invalid ${label}: resolves outside the project`);
  }

  const realPath = await fs.realpath(resolved).catch(() => null);
  if (!realPath) {
    // GUARD(test: test/lib/safe-path-symlink.test.js::reports a missing file as ENOENT, not as a containment failure): callers answer 404 for a missing file and 403 for a refusal
    throw Object.assign(new Error(`Invalid ${label}: file not found`), { code: 'ENOENT' });
  }
  await assertInsideRoot(root, realPath, label);

  try {
    return await fs.readFile(resolved, {
      encoding,
      flag: fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW,
    });
  } catch (err) {
    // GUARD(test: test/lib/safe-path-symlink.test.js::says that links are not allowed, so no caller reads it as a missing file): a refused link must not read as a missing file
    if (err?.code === 'ELOOP') {
      throw new Error(`Invalid ${label}: symlinks are not allowed`);
    }
    throw err;
  }
}

/**
 * Does this error mean a containment guard refused the path, as opposed to the file
 * simply not being there or not being readable?
 *
 * `readFileContained` and friends signal a refusal through the message text, so every
 * caller that wants to map a refusal differently from a real error has to recognise
 * that wording. Two call sites were already doing it with their own copy of the same
 * regex (`gui-server/index.js`, `gui-server/handlers.js`) — which is precisely the
 * drift the containment helpers exist to stop, reintroduced one layer up. Keep the
 * classification next to the code that throws it so a reworded message updates both.
 *
 * @param {unknown} err
 * @returns {boolean}
 */
export function isContainmentRefusal(err) {
  const message = err && typeof err === 'object' ? (err.message ?? '') : '';
  return /resolves outside the project|symlinks are not allowed/.test(message);
}

/**
 * Salesforce API names — objects, fields, platform events. Same threat class as
 * SET_RE above: these are interpolated into REST paths and filesystem paths, and
 * on the MCP surface they are model-supplied.
 *
 * This lived privately in `field-impact-runner.js` while two other callers —
 * `events-runner.js` (a REST path) and `field-usage-offline.js` (a
 * `path.join`) — interpolated the same class of value with no check at all. One
 * exported guard, so a new caller reaches for it instead of re-deriving it.
 */
export const API_NAME_RE = /^[A-Za-z][A-Za-z0-9_]*$/;

/**
 * Assert a Salesforce API name is a bare identifier. Returns it so callers can
 * inline the call at the interpolation site.
 *
 * @param {unknown} value
 * @param {string} what - what is being named, for the error text ('object', 'event', …)
 */
export function assertApiName(value, what = 'API name') {
  const str = String(value ?? '');
  if (!API_NAME_RE.test(str)) {
    throw new Error(`"${str}" is not a valid ${what} API name.`);
  }
  return str;
}

/**
 * Assert a data-set name is a bare identifier safe to use as a path segment.
 * Returns the name so callers can inline it.
 */
export function assertSetName(setName) {
  if (typeof setName !== 'string' || !SET_RE.test(setName)) {
    throw new Error(`Invalid data set name: ${String(setName)}`);
  }
  return setName;
}

/**
 * The config keys whose value is turned into a filesystem path under the
 * project root, in dotted form.
 *
 * This is the *capability class*, not a list of keys someone noticed: a key
 * belongs here because its value reaches `path.join`/`path.resolve` and then a
 * read or a write. `config-trust.js` classifies against this set at load time so
 * a new path-shaped key is a one-line addition here rather than a silently
 * unguarded escape (sfdt-private#14, M1).
 *
 * `defaultSourcePath` is included even though `loadConfig` normally derives it
 * from `sfdx-project.json`: an explicit value in `.sfdt/config.json` wins, and
 * that file is the untrusted one.
 */
export const PROJECT_PATH_CONFIG_KEYS = Object.freeze([
  'logDir',
  'manifestDir',
  'releaseNotesDir',
  'changelogDir',
  'defaultSourcePath',
  'docs.outputDir',
  'monitoring.backupDir',
  'data.dir',
  'scratch.definitionFile',
  'deployment.smart.noOverwriteManifest',
]);

/**
 * True when `value` is a relative path that stays inside `root`.
 *
 * The predicate form of `resolveInProject`: same containment rule, but it
 * returns a boolean because its callers report on a whole config at once rather
 * than failing at the first bad key. Absolute values are refused outright — a
 * project-relative setting has no business naming `/Users/victim` even when the
 * resolve happens to land inside the root.
 *
 * Fails closed on anything that is not a non-empty string: the honest answer
 * for a value that cannot be shown to be inside the root is "no". Callers that
 * want to ignore an absent key check for it before asking.
 *
 * ponytail: string-prefix containment, inherited from `resolveInProject` — a
 * symlink inside the project can still point outside it (sfdt-private#15, L1).
 */
export function isPathWithinRoot(root, value) {
  if (typeof value !== 'string' || value.length === 0) return false;
  if (path.isAbsolute(value)) return false;
  if (value.split(/[/\\]/).includes('..')) return false;
  const rootAbs = path.resolve(root ?? '.');
  const resolved = path.resolve(rootAbs, value);
  return resolved === rootAbs || resolved.startsWith(rootAbs + path.sep);
}
