import os from 'os';
import path from 'path';
import fs from 'fs-extra';
import { execa } from './exec.js';
import { buildManifest } from './package-xml.js';
import {
  canBeFoundInSharedFile,
  componentsInSharedFile,
  decodedName as decoded,
  hasNoFileOfItsOwn,
  sharedFileOf,
  wholeFileOf,
} from './shared-metadata-files.js';
import { createThrowawayProject, moveFile } from './throwaway-project.js';

const splitMember = (member) => {
  const [type, ...name] = member.split(':');
  return [type, name.join(':')];
};

/**
 * Cut `members` into batches of at most `size`, in their order, except that all
 * members the Salesforce CLI writes into one file (src/lib/shared-metadata-files.js)
 * are in the batch of the first of them. When they are more than `size`, they are
 * a batch of their own.
 */
function cutBatches(members, size) {
  const groups = new Map();
  for (const member of members) {
    const file = sharedFileOf(...splitMember(member));
    const key = file ?? member;
    if (groups.has(key)) groups.get(key).push(member);
    else groups.set(key, [member]);
  }
  const batches = [];
  let current = [];
  for (const group of groups.values()) {
    if (current.length > 0 && current.length + group.length > size) {
      batches.push(current);
      current = [];
    }
    current.push(...group);
  }
  if (current.length > 0) batches.push(current);
  return batches;
}

/** A package.xml with the members of `batch`. No version: the retrieve uses the one it uses without a manifest. */
function manifestOf(batch) {
  const types = new Map();
  for (const member of batch) {
    const [type, name] = splitMember(member);
    if (types.has(type)) types.get(type).push(name);
    else types.set(type, [name]);
  }
  return buildManifest(types);
}

async function mayTrackSource(targetOrg, options) {
  const args = ['sobject', 'describe', '--sobject', 'SourceMember', '--use-tooling-api', '--target-org', targetOrg, '--json'];
  const described = await execa('sf', args, { ...options, reject: false });
  return !(described?.exitCode > 0 && String(described.stdout).includes('The requested resource does not exist'));
}

const DAMAGED_TRACKING_STORE = /Invalid checksum in GitIndex buffer|Index file is empty/;

export const failedBatches = ({ errors, unknownTypes = [] }) =>
  errors.filter(({ batch }) => !batch?.length || !batch.every((member) => unknownTypes.includes(typeOf(member))));

function withoutCommand(err) {
  return [err.escapedCommand, err.command].filter(Boolean).reduce((text, command) => text.replaceAll(command, 'sf project retrieve start'), err.message);
}

const isNamedOrg = (value) => typeof value === 'string' && value.trim() !== '' && !value.startsWith('-');

/**
 * Move every file under `src` into `dest`, merging with what is already there.
 * Only folders and ordinary files are moved: the Salesforce CLI writes nothing
 * else, and a link would put a path into the output that leads somewhere else.
 *
 * @param {string[]} overwritten - takes the path of every file in `dest` that was
 *   replaced by one with different content
 * @returns {Promise<number>} how many files `dest` gained. A file that replaced
 *   one already there (two batches can write the same path) is not counted twice.
 */
async function mergeInto(src, dest, overwritten) {
  await fs.ensureDir(dest);
  let gained = 0;
  for (const entry of await fs.readdir(src, { withFileTypes: true })) {
    const from = path.join(src, entry.name);
    const to = path.join(dest, entry.name);
    if (entry.isDirectory()) {
      gained += await mergeInto(from, to, overwritten);
    } else if (entry.isFile()) {
      const replaced = await fs.pathExists(to);
      if (replaced && !(await fs.readFile(from)).equals(await fs.readFile(to))) overwritten.push(to);
      await moveFile(from, to);
      if (!replaced) gained += 1;
    }
  }
  return gained;
}

/**
 * The directory that batch number `n` (from 1) retrieves into: its place below
 * `outputDir`, in the batch's throwaway project.
 */
// GUARD(test: test/lib/parallel-retrieve.test.js::U116: gives each batch its own --output-dir, then moves the files into one tree): sf writes nothing into a hidden folder and still reports success
export const stagingDirName = (n) => `sfdt-batch-${String(n).padStart(4, '0')}`;

/**
 * Absolute paths of every ordinary file below `dir`; none when `dir` is not
 * there. A symbolic link is not a file here and is not followed: where it leads
 * was not written by the retrieve.
 */
async function listFiles(dir) {
  let entries;
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const nested = await Promise.all(
    entries.map((entry) => {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) return listFiles(full);
      return entry.isFile() ? [full] : [];
    }),
  );
  return nested.flat();
}

/**
 * Where a file that a retrieve reports really is, when the retrieve itself can
 * have written it into `staging`: the reported path is an ordinary file, not a
 * symbolic link, and it lies in `staging` once every link on the way is
 * resolved. The Salesforce CLI writes folders and ordinary files only, so
 * anything else was put there by something else and confirms nothing.
 *
 * The report may spell `staging` differently from the caller (a project reached
 * through a linked folder), so the comparison is by where the paths lead.
 *
 * @param {string} staging - the directory the retrieve was given as --output-dir
 * @param {string} reported - a `filePath` of the report
 * @returns {Promise<{ real: string, relative: string }|null>} the resolved path
 *   and its place below `staging`; null when the file does not count.
 */
export async function writtenFile(staging, reported) {
  const candidate = path.resolve(staging, reported);
  try {
    if (!(await fs.lstat(candidate)).isFile()) return null;
    const [real, realStaging] = await Promise.all([fs.realpath(candidate), fs.realpath(staging)]);
    const relative = path.relative(realStaging, real);
    if (relative === '' || relative.startsWith('..') || path.isAbsolute(relative)) return null;
    return { real, relative };
  } catch {
    return null;
  }
}

const parseJson = (text) => {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};

/**
 * The `result` of `sf project retrieve start --json`, with its list of files.
 *
 * @returns {{ report: object|null, unreadable: string|null, failure?: string }} `report`
 *   is the result when stdout holds one (it may lack the list). `unreadable` says
 *   why the list of files cannot be read, and is null when it can. `failure` is
 *   the message of an error the Salesforce CLI printed instead of a result: the
 *   batch then failed as a whole, whatever the exit code was.
 */
export function readReport(stdout) {
  if (typeof stdout !== 'string' || stdout.trim() === '') return { report: null, unreadable: 'it printed nothing' };
  const envelope = parseJson(stdout);
  if (envelope === null || typeof envelope !== 'object') return { report: null, unreadable: 'what it printed is not JSON' };
  const result = envelope.result;
  if (!result || typeof result !== 'object') {
    const failed = Number(envelope.status) > 0 || Number(envelope.exitCode) > 0;
    if (failed && typeof envelope.message === 'string' && envelope.message.trim()) {
      return { report: null, unreadable: 'it printed an error', failure: envelope.message };
    }
    return { report: null, unreadable: 'its JSON has no result' };
  }
  return { report: result, unreadable: Array.isArray(result.files) ? null : 'its result has no list of files' };
}

/** Why a batch failed: the message of the error `sf --json` prints, else what execa says. */
export function failureText(err) {
  const envelope = parseJson(err?.stdout);
  return typeof envelope?.message === 'string' && envelope.message.trim() ? envelope.message : withoutCommand(err);
}

/**
 * Whether the Salesforce CLI itself ended the batch, with an exit code that is
 * not 0. A batch that timed out, was cancelled or could not be started did not:
 * running it again would only wait again, or fail the same way.
 */
const exitedWithError = (err) =>
  Number.isInteger(err?.exitCode) && err.exitCode !== 0 && !err.timedOut && !err.isCanceled && !err.isTerminated;

// GUARD(test: test/lib/parallel-retrieve.test.js::U015: a batch that fails on a metadata type the Salesforce CLI does not know is): sf fails the whole batch on one type it does not know
const UNKNOWN_TYPE_ERROR = /Missing metadata type definition in registry for id '([^']+)'\.?/;

const MAX_UNKNOWN_TYPES_PER_BATCH = 3;

const MAX_UNNAMED_REASONS = 5;

const typeOf = (member) => member.split(':')[0];

/**
 * The members of `batch` whose metadata type a registry error of the Salesforce
 * CLI names, with that type and the CLI's sentence.
 *
 * @returns {{ type: string, reason: string, members: string[] }|null} null when
 *   `error` is no such error, or names a type the batch does not hold.
 */
function unknownTypeIn(batch, error) {
  const unknown = unknownTypeNamed(error);
  if (!unknown) return null;
  const named = unknown.type.toLowerCase();
  const members = batch.filter((member) => [member, wholeFileOf(member)].some((m) => typeOf(m).toLowerCase() === named));
  return members.length > 0 ? { types: [...new Set(members.map(typeOf))], reason: unknown.reason, members } : null;
}

/**
 * The metadata type a registry error of the Salesforce CLI names, and the CLI's
 * sentence; null when `error` is no such error.
 *
 * @returns {{ type: string, reason: string }|null}
 */
export function unknownTypeNamed(error) {
  const match = UNKNOWN_TYPE_ERROR.exec(String(error ?? ''));
  return match ? { type: match[1].trim(), reason: match[0] } : null;
}

const NOTHING_WRITTEN_HINT =
  'With a .forceignore at or above the output directory that can be read, it writes no file that the rules of the ' +
  '.forceignore exclude, and normally none that has a path part starting with a dot below the folder that holds the .forceignore.';

/**
 * Which members of one batch are really in its staging directory.
 *
 * A zero exit code is not evidence: the Salesforce CLI exits 0, with
 * `success: true`, when `.forceignore` kept every file from being written. A
 * member counts only when the CLI's report names a file for it and that path is
 * an ordinary file in the staging directory (`writtenFile`). A member without a
 * file of its own (a label, a workflow alert) is not in the report, which names
 * the parent: it counts only when the parent's file holds it. Files on disk alone confirm no
 * member: with a report that cannot be read (`unreadable`) nobody can say which
 * components they belong to, so the files are kept, no member counts, and the
 * batch says so.
 *
 * @returns {Promise<{ members: string[], fileCount: number, problems: Array<{batch: string[], error: string}> }>}
 */
async function settleBatch({ batch, staging, report, unreadable }) {
  const onDisk = await listFiles(staging);
  const none = (error) => ({ members: [], fileCount: 0, problems: [{ batch, error }] });

  if (report && (report.success === false || ['Failed', 'Canceled'].includes(report.status))) {
    const detail = report.errorMessage ? `: ${report.errorMessage}` : '';
    return none(`The retrieve ended with status ${report.status ?? 'unknown'}${detail}`);
  }

  const reported = unreadable ? [] : report.files;
  const failures = new Map();
  // GUARD(test: test/lib/parallel-retrieve.test.js::U115: its reasons are given for the components of the batch that have no file): an entry without a name belongs to the batch, not to a component
  const unnamed = [];
  for (const file of reported) {
    if (file?.state !== 'Failed' || !file.error) continue;
    const named = [file.type, file.fullName].every((part) => typeof part === 'string' && part.trim() !== '');
    if (named) failures.set(`${file.type}:${decoded(file.fullName)}`, file.error);
    else if (!unnamed.includes(String(file.error))) unnamed.push(String(file.error));
  }
  const unnamedReasons = () =>
    `${unnamed.slice(0, MAX_UNNAMED_REASONS).join('; ')}` +
    (unnamed.length > MAX_UNNAMED_REASONS ? ` (+${unnamed.length - MAX_UNNAMED_REASONS} more)` : '');

  if (unreadable) {
    const unconfirmed =
      `The report of the Salesforce CLI could not be read (${unreadable}), so none of the ` +
      `${batch.length} component(s) of this batch is confirmed`;
    if (onDisk.length === 0) return none(`${unconfirmed}, and it wrote no file. ${NOTHING_WRITTEN_HINT}`);
    return {
      members: [],
      fileCount: onDisk.length,
      problems: [{ batch, error: `${unconfirmed}. The ${onDisk.length} file(s) it wrote are kept.` }],
    };
  }

  if (onDisk.length === 0) {
    const returned = Array.isArray(report?.fileProperties)
      ? report.fileProperties.filter((p) => p?.type !== 'Package').length
      : 0;
    const cliReasons = [...new Set([...failures.values(), ...unnamed])];
    return none(
      cliReasons.length > 0
        ? `The Salesforce CLI wrote no file for this batch: ${cliReasons.slice(0, 3).join('; ')}`
        : `The Salesforce CLI reported success but wrote no file for this batch` +
            `${returned > 0 ? `, although the org returned ${returned} component(s)` : ''}. ${NOTHING_WRITTEN_HINT}`,
    );
  }

  const present = new Set();
  const sharedFiles = new Map();
  for (const file of reported) {
    if (file?.state === 'Failed' || typeof file?.filePath !== 'string') continue;
    const found = await writtenFile(staging, file.filePath);
    if (!found) continue;
    const name = decoded(String(file.fullName));
    const parent = sharedFileOf(String(file.type), name);
    const held = parent ? componentsInSharedFile(parent, await fs.readFile(found.real, 'utf8')) : null;
    if (held) {
      sharedFiles.set(parent, found.relative);
      for (const component of held) present.add(component);
    }
    // GUARD(test: test/lib/parallel-retrieve.test.js::a label the report names is not counted when the labels file does not hold it): the labels file decides, not the report
    if (!held || !hasNoFileOfItsOwn(file.type)) present.add(`${file.type}:${name}`);
  }
  const keyOf = (member) => {
    const [type, name] = splitMember(member);
    return `${type}:${decoded(name)}`;
  };
  const isPresent = (member) => present.has(keyOf(member));
  const reasonFor = (member) => failures.get(keyOf(member));
  const list = (some) => some.slice(0, 10).join(', ') + (some.length > 10 ? ` (+${some.length - 10} more)` : '');

  const members = batch.filter(isPresent);
  const absent = batch.filter((member) => !isPresent(member));
  const problems = absent
    .filter((member) => reasonFor(member))
    .map((member) => ({ batch: [member], error: `${member}: ${reasonFor(member)}` }));
  const notInFile = new Map();
  const unexplained = [];
  for (const member of absent.filter((m) => !reasonFor(m))) {
    const [type, name] = splitMember(member);
    const file = canBeFoundInSharedFile(type) ? sharedFiles.get(sharedFileOf(type, name)) : undefined;
    if (file === undefined) unexplained.push(member);
    else notInFile.set(file, [...(notInFile.get(file) ?? []), member]);
  }
  for (const [file, missing] of notInFile) {
    problems.push({
      batch: missing,
      error: `The file ${file} was written, but it does not hold ${missing.length} component(s) that belong in it: ${list(missing)}`,
    });
  }
  if (unexplained.length > 0) {
    problems.push({
      batch: unexplained,
      error:
        `The Salesforce CLI reported no file for ${unexplained.length} of ${batch.length} component(s) in this batch: ` +
        `${list(unexplained)}. ` +
        (unnamed.length > 0
          ? `It reported ${unnamed.length} failure(s) without naming a component: ${unnamedReasons()}`
          : 'A component that .forceignore excludes, or that the org lists but does not return, is not written.'),
    });
  } else if (unnamed.length > 0) {
    problems.push({
      batch: [],
      error: `The Salesforce CLI reported ${unnamed.length} failure(s) in a batch of ${batch.length} component(s) without naming a component: ${unnamedReasons()}`,
    });
  }
  return { members, fileCount: onDisk.length, problems };
}

/**
 * Retrieve metadata members in parallel batches of `sf project retrieve start`.
 *
 * `targetOrg` is required and goes to every batch as `--target-org`. Without the
 * flag the Salesforce CLI retrieves from its own default org (the `target-org`
 * config variable or `SF_TARGET_ORG`), which need not be the org the caller
 * built the member list from.
 *
 * With `outputDir`, the files go there instead of into the project's package
 * directories, and no `sf` process runs in the project: each batch retrieves in
 * a throwaway project of its own (src/lib/throwaway-project.js), into a folder
 * there, and what the batches really wrote is moved into `outputDir`
 * afterwards. In the project, the Salesforce CLI would record every component
 * as retrieved in the project's source-tracking store, although the project's
 * source never got it; and it would fail a batch that names a component whose
 * local source conflicts with a change in the org (`SourceConflictError`). A
 * throwaway project has no local source, so nothing can conflict there and no
 * batch needs `--ignore-conflicts`. Without `outputDir` the files go into the
 * project's source, so the retrieve runs in the project and a conflict the
 * Salesforce CLI reports fails the batch. It reports none for a label, and
 * none without source tracking: those local changes are overwritten.
 *
 * `outputDir` has to be inside the project `cwd`, which must then be the
 * project's root. It must also not be excluded by the project's `.forceignore`
 * (src/lib/forceignore.js), whose rules apply in the throwaway project as they
 * do in the project: the Salesforce CLI then normally writes nothing and reports
 * success.
 *
 * What counts as retrieved differs with `outputDir`. Without it the files go
 * into the working source tree, where a component that `.forceignore` excludes
 * is left out on purpose, so a batch that exits 0 counts in full. With it the
 * caller wants a copy of the org, so a member counts only on evidence
 * (`settleBatch`), every member that does not count has an entry in `errors`
 * that says why, and `files` is the number of files `outputDir` gained.
 *
 * A member named more than once is retrieved and counted once.
 *
 * Members that share one source file (labels, the alerts and rules of one
 * object's workflow, ...) are never in two batches, also when they are more than
 * `batchSize`: see src/lib/shared-metadata-files.js. Two batches side by side in
 * the project would each write that file, and one would undo the other; with
 * `outputDir` the file of the later batch would replace the earlier one. One
 * request can carry them however many they are, since they are one file of the
 * retrieve. Without `outputDir` the parent is requested instead of its parts
 * (labels excepted, which the Salesforce CLI merges); a batch that is larger than `batchSize` for this reason names its
 * members in a package.xml, because a command line has a limited length.
 *
 * The batches of one window run side by side, each as its own `sf` process.
 * Without `outputDir`, against a source-tracked org, those processes would share
 * the project's source-tracking store (`.sf/orgs/<org id>/localSourceTracking`)
 * and can damage it (Salesforce CLI 2.161.16), so the batches run one at a time
 * unless the org is known to have no source tracking. Every batch that
 * failed as a whole (the Salesforce CLI exited with an error, or printed an
 * error instead of a result) is run again after
 * the parallel pass, one at a time and once. A batch that then works counts like
 * any other. One that fails again is reported once, with the error of the second
 * attempt and the note that it was retried. A batch whose report only lists
 * some members as failed is not run again, and neither is one that timed out,
 * was cancelled or could not be started.
 *
 * A batch also fails as a whole when it names a metadata type the Salesforce
 * CLI's registry does not have ("Missing metadata type definition in registry
 * for id '...'": a batch of 100 was lost to three ContentWorkspacePermission
 * members). Such a batch is run again without the members of that type, for up
 * to three types per batch. Those members get an entry in `errors` with the
 * CLI's reason, and the rest of the batch counts like any other.
 *
 * @param {Map<string, Iterable<string>>} delta - metadata type → member names
 * @param {object} config - loaded sfdt config (`pullCache` tunables)
 * @param {object} options
 * @param {string} options.targetOrg - org alias or username to retrieve from
 * @param {boolean} [options.ignoreConflicts] - only for a copy of the project that is thrown away: its
 *   source-tracking store is new, so the Salesforce CLI would report every shared component as a conflict
 * @param {(args: string[], options: object) => Promise<object>} [options.sf] - runs `sf` in that copy, and ends
 *   it when the process is interrupted
 * @param {string} [options.cwd] - a directory inside the Salesforce DX project; with `outputDir` its root
 * @param {string} [options.outputDir] - absolute directory to retrieve into
 * @param {function} [options.onProgress]
 * @param {AbortSignal} [options.signal] - once it is aborted, no batch starts
 * @param {boolean} [options.endRunning=true] - whether `signal` also ends a batch that is running
 * @returns {Promise<{ retrieved: number, total: number, errors: Array<{batch: string[], error: string}>,
 *   successfulMembers?: string[], unknownTypes?: string[], files?: number, overwritten?: string[] }>}
 *   `unknownTypes`: the metadata types that were left out of a batch because the Salesforce CLI does
 *   not know them. `overwritten`: the files, relative to `outputDir`, that two batches wrote with
 *   different content.
 */
export async function parallelRetrieve(delta, config, { targetOrg, cwd, outputDir, ignoreConflicts = false, sf = null, onProgress, signal, endRunning = true } = {}) {
  if (!isNamedOrg(targetOrg)) {
    throw new Error(
      targetOrg
        ? `Cannot retrieve: "${targetOrg}" is not a valid target org alias or username.`
        : 'Cannot retrieve: no target org was given. Refusing to fall back to the Salesforce CLI default org.',
    );
  }

  const listed = [];
  for (const [type, names] of delta) {
    for (const name of names) listed.push(`${type}:${name}`);
  }
  const members = [...new Set(listed)];

  if (members.length === 0) return { retrieved: 0, total: 0, errors: [] };

  const batchSize = config.pullCache?.batchSize ?? 100;
  const parallelism = config.pullCache?.parallelism ?? 5;
  const timeout = (config.pullCache?.retrieveTimeoutSeconds ?? 360) * 1000;
  const batches = cutBatches(members, batchSize);
  const errors = [];
  const successfulMembers = [];
  const unknownTypes = new Set();
  const overwrittenFiles = [];
  let files = 0;

  /**
   * Run one batch. `number` (from 1) names its folder. With `outputDir` it runs
   * in a new throwaway project, also when it is run again.
   *
   * @returns {Promise<object>} `{ ok: true, report, unreadable }` when the Salesforce CLI
   *   exited 0 with no error in its output, else `{ ok: false, error, again }`:
   *   `again` says whether the batch failed in a way that running it again can help.
   */
  const runBatch = async (batch, number) => {
    const run = { batch, number };
    const options = { timeout, ...(signal && endRunning ? { cancelSignal: signal } : {}) };
    const cancelled = () => (signal?.aborted ? { ...run, ok: false, error: 'Cancelled before it was retrieved.', again: false } : null);
    let temp = null;
    const argsIn = async (folderForManifest) => {
      // GUARD(test: test/lib/parallel-retrieve.test.js::#126: a part of a shared file is retrieved with its whole file, so the other parts stay): sf rewrites the local file with only the parts it retrieved
      const asked = outputDir ? batch : [...new Set(batch.map(wholeFileOf))];
      let named = asked.flatMap((m) => ['--metadata', m]);
      if (asked.length > batchSize) {
        const manifest = path.join(await folderForManifest(), 'package.xml');
        await fs.writeFile(manifest, manifestOf(asked));
        named = ['--manifest', manifest];
      }
      return ['project', 'retrieve', 'start', ...named, '--target-org', targetOrg, ...(ignoreConflicts ? ['--ignore-conflicts'] : [])];
    };
    try {
      if (!outputDir) {
        const args = await argsIn(async () => (temp = await fs.mkdtemp(path.join(os.tmpdir(), 'sfdt-manifest-'))));
        const stopped = cancelled();
        if (stopped) return stopped;
        await (sf ? sf(args, options) : execa('sf', args, { cwd, ...options }));
        return { ...run, ok: true };
      }
      run.project = await createThrowawayProject(cwd ?? process.cwd(), path.join(outputDir, stagingDirName(number)));
      run.staging = run.project.outputDir;
      const args = await argsIn(() => run.project.folder);
      const stopped = cancelled();
      if (stopped) return stopped;
      const done = await run.project.sf([...args, '--output-dir', run.staging, '--json'], options);
      const read = readReport(done?.stdout);
      if (read.failure) return { ...run, ok: false, error: read.failure, again: true };
      return { ...run, ok: true, ...read };
    } catch (err) {
      return { ...run, ok: false, error: outputDir ? failureText(err) : withoutCommand(err), again: exitedWithError(err) };
    } finally {
      if (temp) await fs.rm(temp, { recursive: true, force: true }).catch(() => {});
    }
  };

  /**
   * Count a batch that ran to its end: its members, and with `outputDir` only
   * those its report and its folder confirm. Its files are moved into
   * `outputDir` and its throwaway project is deleted. One batch at a time,
   * after the batches that ran beside it have finished: nothing is still
   * writing, and two merges never race on the same directory.
   */
  const settle = async (run) => {
    if (!outputDir) {
      if (run.ok) successfulMembers.push(...run.batch);
      return;
    }
    try {
      if (run.ok) {
        const settled = await settleBatch(run);
        errors.push(...settled.problems);
        if (settled.fileCount > 0) files += await mergeInto(run.staging, outputDir, overwrittenFiles);
        // GUARD(test: test/lib/parallel-retrieve.test.js::components whose files could not be moved into the output are not counted): a component counts only once its file is in the output
        successfulMembers.push(...settled.members);
      }
    } catch (err) {
      errors.push({ batch: run.batch, error: `Could not move retrieved files into ${outputDir}: ${err.message}` });
    } finally {
      // GUARD(test: test/lib/parallel-retrieve.test.js::U116: gives each batch its own --output-dir, then moves the files into one tree): part of a failed batch must not stay on disk
      await run.project?.remove();
    }
  };

  const progress = () => onProgress?.({ retrieved: successfulMembers.length, total: members.length });

  const failed = [];

  // GUARD(test: test/lib/parallel-retrieve.test.js::#122: batches run one at a time unless the org is known to have no source tracking): sf processes side by side can damage the project's tracking store
  const oneAtATime = !outputDir && batches.length > 1 && parallelism > 1 && (await mayTrackSource(targetOrg, { cwd, timeout, ...(signal ? { cancelSignal: signal } : {}) }));
  const sideBySide = oneAtATime ? 1 : parallelism;
  for (let i = 0; i < batches.length; i += sideBySide) {
    const window = batches.slice(i, i + sideBySide);
    const runs = await Promise.all(window.map((batch, offset) => runBatch(batch, i + offset + 1)));
    for (const run of runs) {
      await settle(run);
      if (run.ok) continue;
      if (run.again) failed.push(run);
      else errors.push({ batch: run.batch, error: run.error });
    }
    progress();
  }

  for (const first of failed) {
    let run = first;
    let retried = false;
    let leftOut = 0;
    while (run && !run.ok) {
      // GUARD(test: test/lib/parallel-retrieve.test.js::U015: nothing is run again once the caller has cancelled): a cancelled run must not start another retrieve
      if (signal?.aborted) break;
      const unknown = unknownTypeIn(run.batch, run.error);
      let next;
      if (unknown && leftOut < MAX_UNKNOWN_TYPES_PER_BATCH) {
        // GUARD(test: test/lib/parallel-retrieve.test.js::U015: a batch that fails on a metadata type the Salesforce CLI does not know is): one unknown type must not cost the batch its other members
        leftOut += 1;
        unknown.types.forEach((type) => unknownTypes.add(type));
        next = run.batch.filter((member) => !unknown.members.includes(member));
        errors.push({
          batch: unknown.members,
          error:
            `Not retrievable with the Salesforce CLI: ${unknown.reason} The ${unknown.members.length} component(s) of the type ` +
            `${unknown.types.join(', ')} were left out` +
            (next.length > 0 ? ' and the rest of their batch was retrieved again.' : '.'),
        });
      } else if (!unknown && !retried && run.again) {
        retried = true;
        next = run.batch;
      } else {
        break;
      }
      run = next.length > 0 ? await runBatch(next, first.number) : null;
      if (run) await settle(run);
    }
    if (run && !run.ok) {
      const note = unknownTypeIn(run.batch, run.error)
        ? ` (${leftOut} other type(s) the Salesforce CLI cannot retrieve were already left out of this batch; no more are tried)`
        : '';
      errors.push({
        batch: run.batch,
        error: `${retried ? 'Retried once on its own and failed again: ' : ''}${run.error}${note}`,
      });
    }
    progress();
  }

  const overwritten = [...new Set(overwrittenFiles)].map((file) => path.relative(outputDir, file));
  if (overwritten.length > 0) {
    const shown = overwritten.slice(0, 10).join(', ') + (overwritten.length > 10 ? ` (+${overwritten.length - 10} more)` : '');
    errors.push({
      batch: [],
      error: `${overwritten.length} file(s) were written by two batches with different content, and only the later one is kept: ${shown}`,
    });
  }

  const damaged = outputDir ? undefined : errors.find(({ error }) => DAMAGED_TRACKING_STORE.test(error));
  if (damaged) {
    damaged.error +=
      `\nThe source tracking files of this project are damaged. To repair them, note your local changes that are not deployed yet, delete the folder ` +
      `.sf/orgs/<id of the org>/localSourceTracking in the project, then run "sf project reset tracking --no-prompt --target-org ${targetOrg}". ` +
      'Afterwards the Salesforce CLI takes the project and the org to be in sync.';
  }

  return {
    retrieved: successfulMembers.length,
    total: members.length,
    errors,
    successfulMembers,
    unknownTypes: [...unknownTypes],
    ...(outputDir ? { files } : {}),
    ...(overwritten.length > 0 ? { overwritten } : {}),
  };
}
