import path from 'path';
import { execa } from './exec.js';
import { safeParse } from './org-query.js';
import { buildProjectInventory } from './source-inventory.js';
import { sharedFileOf } from './shared-metadata-files.js';
import { isNotTrackedError, orgTracksSource } from './source-tracking.js';
import { initCache, recordMembers, forgetMembers } from './pull-cache.js';

/**
 * Why a pull uses the sfdt cache and not the source tracking of the org, or
 * null when it uses the tracking. An org that sf has no record for is tried
 * with its tracking: `previewTrackedPull` and `trackedPull` answer
 * `{ tracked: false }` when the org turns out to have none.
 *
 * @param {object} config - loaded sfdt config
 * @param {string} org
 * @param {{ full?: boolean }} [options]
 * @returns {Promise<string|null>}
 */
export async function whyCache(config, org, { full = false } = {}) {
  if (full) return '--full retrieves everything the org lists';
  if (Array.isArray(config.pullConfig?.metadataTypes) && config.pullConfig.metadataTypes.length > 0) {
    return 'pullConfig.metadataTypes names the metadata types to pull';
  }
  if ((await orgTracksSource(org)) === false) return `${org} has no source tracking`;
  return null;
}

async function sfJson(args, cwd, what) {
  const res = await execa('sf', [...args, '--json'], { cwd, reject: false });
  if (!Number.isInteger(res.exitCode)) throw new Error(`sf could not be run: ${res.shortMessage ?? res.message ?? 'unknown error'}`);
  const reply = safeParse(res.stdout);
  if (!reply || typeof reply !== 'object') throw new Error(`The answer of ${what} could not be read, so it is unknown what the org changed.`);
  return { reply, failed: res.exitCode !== 0 || (reply.status ?? 0) !== 0 };
}

const inProject = (cwd, file) => (file ? path.relative(cwd, path.resolve(cwd, file)) : null);

/**
 * What a pull with the org's source tracking would do (`sf project retrieve
 * preview`): nothing is retrieved.
 *
 * @returns {Promise<{ tracked: false } | { tracked: true,
 *   changes: Array<{ type: string, fullName: string, state: 'New'|'Changed'|'Deleted' }>,
 *   conflicts: Array<{ type: string, fullName: string, filePath: string|null }> }>}
 *   `Deleted`: deleted in the org, so the pull deletes its local files.
 */
export async function previewTrackedPull(org, { cwd }) {
  const { reply, failed } = await sfJson(['project', 'retrieve', 'preview', '--target-org', org], cwd, 'sf project retrieve preview');
  if (failed && isNotTrackedError(reply.name)) return { tracked: false };
  const result = reply.result;
  if (failed || ![result?.toRetrieve, result?.toDelete, result?.conflicts].every(Array.isArray)) {
    throw new Error(`sf project retrieve preview failed: ${reply.message ?? 'it gave no list of changes'}`);
  }
  const named = ({ type, fullName }) => ({ type: type ?? 'Unknown', fullName });
  return {
    tracked: true,
    changes: [
      ...result.toRetrieve.map((c) => ({ ...named(c), state: c.path ? 'Changed' : 'New' })),
      ...result.toDelete.map((c) => ({ ...named(c), state: 'Deleted' })),
    ],
    conflicts: result.conflicts.map((c) => ({ ...named(c), filePath: inProject(cwd, c.projectRelativePath ?? c.path) })),
  };
}

/**
 * Pull with the org's source tracking: `sf project retrieve start` without a
 * selection and without `--ignore-conflicts`, in the project. When a component
 * changed both in the org and in the local source the Salesforce CLI retrieves
 * nothing and names the components (`SourceConflictError`): they come back as
 * `conflicts` and no file is touched. In a project that never retrieved from
 * or deployed to the org, that is every component both sides hold.
 *
 * @returns {Promise<{ tracked: false } | { tracked: true,
 *   files: Array<{ type: string, fullName: string, state: string, filePath: string|null }>,
 *   conflicts: Array<{ type: string, fullName: string, filePath: string|null }> }>}
 * @throws when sf fails another way or the org could not give a component
 */
export async function trackedPull(org, { cwd }) {
  const { reply, failed } = await sfJson(['project', 'retrieve', 'start', '--target-org', org], cwd, 'sf project retrieve start');
  if (failed && isNotTrackedError(reply.name)) return { tracked: false };
  if (failed && reply.name === 'SourceConflictError' && Array.isArray(reply.data)) {
    return {
      tracked: true,
      files: [],
      conflicts: reply.data.map(({ type, fullName, filePath }) => ({ type: type ?? 'Unknown', fullName, filePath: inProject(cwd, filePath) })),
    };
  }
  if (failed) throw new Error(`sf project retrieve start failed: ${reply.message ?? 'no reason was given'}`);

  const rows = Array.isArray(reply.result?.files) ? reply.result.files : [];
  const lost = rows.filter((f) => f?.state === 'Failed');
  if (lost.length > 0 || reply.result?.success === false) {
    const reasons = lost.map((f) => `${[f.type, f.fullName].filter(Boolean).join(' ') || 'metadata'}: ${f.error}`);
    throw new Error(`The retrieve failed: ${reasons.join('; ') || reply.result?.errorMessage || 'the org reported no success'}`);
  }
  const kept = new Set(rows.filter((f) => f.state !== 'Deleted').map((f) => `${f.type}:${f.fullName}`));
  const properties = Array.isArray(reply.result?.fileProperties) ? reply.result.fileProperties : [];
  return {
    tracked: true,
    conflicts: [],
    synced: properties
      .filter((p) => p?.lastModifiedDate && kept.has(`${p.type}:${p.fullName}`))
      .map((p) => ({
        type: p.type,
        name: p.fullName,
        lastModified: p.lastModifiedDate,
        lastModifiedById: p.lastModifiedById || null,
        lastModifiedByName: p.lastModifiedByName || null,
      })),
    files: rows.map(({ type, fullName, state, filePath }) => ({ type, fullName, state, filePath: inProject(cwd, filePath) })),
  };
}

/**
 * Keep the record of the last sync (the per-org pull cache, which the overwrite
 * guard of a smart deploy reads) true after a pull with the org's tracking: a
 * retrieved component gets the date and user the org reported for it, and one
 * the org deleted, or reported no date for, loses its record, so the guard
 * calls it unverified and not "changed since the last sync". Never throws: the
 * pull already happened, and a record that is missing or old only makes the
 * guard more careful.
 *
 * @param {string} cacheDir
 * @param {string} org
 * @param {{ synced: object[], files: Array<{ type: string, fullName: string }> }} pulled - from `trackedPull`
 */
export function recordTrackedPull(cacheDir, org, { synced, files }) {
  let db = null;
  try {
    db = initCache(cacheDir, org);
    const dated = new Set(synced.map((row) => `${row.type}:${row.name}`));
    recordMembers(db, synced);
    forgetMembers(db, files.filter((f) => !dated.has(`${f.type}:${f.fullName}`)).map((f) => ({ type: f.type, name: f.fullName })));
  } catch {
    return;
  } finally {
    db?.close();
  }
}

export const trackedWayLine = (org) => `Pulling with the source tracking of ${org}: what changed there since the last retrieve or deploy of this project.`;

export const cacheWayLine = (reason) => `Pulling with the sfdt cache, because ${reason}.`;

/**
 * What to say about the conflicts of a pull with the org's tracking.
 *
 * @param {string} org
 * @param {Array<{ type: string, fullName: string, filePath: string|null }>} conflicts - one per file
 * @param {{ preview?: boolean }} [options] - `preview`: nothing was tried yet
 * @returns {string[]}
 */
export function conflictLines(org, conflicts, { preview = false } = {}) {
  const filesOf = new Map();
  for (const { type, fullName, filePath } of conflicts) {
    const key = `${type} ${fullName}`;
    filesOf.set(key, [...(filesOf.get(key) ?? []), ...(filePath ? [filePath] : [])]);
  }
  return [
    `${filesOf.size} component(s) changed both in ${org} and in the local source. ${preview ? 'A pull stops on them and retrieves nothing' : 'Nothing was retrieved'}:`,
    ...[...filesOf].map(([component, files]) => `  ${component}${files.length > 0 ? `: ${files.join(', ')}` : ''}`),
    'Commit your local work first, so that git keeps it. Then take the version of the org, which overwrites these files:',
    `  sf project retrieve start --ignore-conflicts --target-org ${org}`,
    'or keep your version, which overwrites the one in the org:',
    `  sf project deploy start --ignore-conflicts --target-org ${org}`,
    'In a project that never retrieved from or deployed to this org, every component that both sides hold is a conflict.',
  ];
}

/**
 * What to say after a pull with the org's tracking that met no conflict: the
 * result in the first line, then one line per file.
 *
 * @param {string} org
 * @param {Array<{ type: string, fullName: string, state: string, filePath: string|null }>} files
 * @returns {{ components: number, lines: string[] }}
 */
export function pulledLines(org, files) {
  if (files.length === 0) return { components: 0, lines: [`Nothing to pull: ${org} has no changes since the last retrieve or deploy of this project.`] };
  const count = (deleted) => new Set(files.filter((f) => (f.state === 'Deleted') === deleted).map((f) => `${f.type}:${f.fullName}`)).size;
  const components = count(false) + count(true);
  return {
    components,
    lines: [
      `Retrieved ${components} component(s) from ${org}: ${count(false)} changed or new, ${count(true)} deleted.`,
      ...files.map((f) => `  ${f.state} ${f.type} ${f.fullName}${f.filePath ? ` (${f.filePath})` : ''}`),
    ],
  };
}

/** What to say when the files a pull would overwrite or delete hold uncommitted changes. */
export const uncommittedLines = (files) => [
  `${files.length} file(s) that the pull would overwrite or delete hold uncommitted changes. Nothing was retrieved:`,
  ...files.map((file) => `  ${file}`),
  'Commit or stash them, then pull again.',
];

const nothingCameLines = (org, expected) => [
  `The preview listed ${expected} component(s) to retrieve from ${org}, but the Salesforce CLI retrieved none. Its record of what changed there is not complete.`,
  'Retrieve everything the org lists instead:',
  '  sfdt pull --full',
];

export function unguardedDeletionLines(org, files) {
  const named = [...new Set(files)].sort();
  return [
    `${named.length} file(s) belong to components that were deleted in ${org}, and the project's git repository holds no copy to compare them with (there is none, it ignores them, or they are outside it or in a submodule). Nothing was retrieved:`,
    ...named.map((file) => `  ${file}`),
    'Commit them there (git add -f for ignored files) and pull again. Or save what you want to keep, and let the Salesforce CLI delete the components without a check:',
    `  sf project retrieve start --target-org ${org}`,
  ];
}

/**
 * The local files of each component in `delta`, as `Type:name` → paths from the
 * project root. A component kept inside the file of a parent has that file.
 */
async function localFilesOf(config, delta) {
  const { files } = await buildProjectInventory(config);
  const found = new Map();
  for (const [type, names] of delta) {
    for (const name of names) {
      const own = files.get(`${type}:${name}`) ?? files.get(sharedFileOf(type, name)) ?? [];
      if (own.length > 0) found.set(`${type}:${name}`, own);
    }
  }
  return found;
}

const asDelta = (components) => {
  const delta = new Map();
  for (const { type, fullName } of components) delta.set(type, (delta.get(type) ?? new Set()).add(fullName));
  return delta;
};

export async function withEveryFile(config, conflicts) {
  const files = await localFilesOf(config, asDelta(conflicts));
  return conflicts.flatMap((conflict) =>
    (files.get(`${conflict.type}:${conflict.fullName}`) ?? [conflict.filePath]).map((filePath) => ({ ...conflict, filePath })));
}

async function readGitState(root) {
  const git = (...args) => execa('git', args, { cwd: root, reject: false });
  // GUARD(test: test/lib/tracked-pull.test.js::U019: a project in a subfolder of its repository is guarded too): git status --porcelain names files from the root of the repository
  const answers = await Promise.all([
    git('status', '--porcelain', '--untracked-files=all', '-z'),
    git('ls-files', '--full-name', '-z', '--', ':/'),
    git('rev-parse', '--show-prefix'),
  ]);
  if (answers.some((answer) => answer.failed || answer.exitCode !== 0)) return null;
  const [status, listed, place] = answers.map((answer) => String(answer.stdout ?? ''));
  const changed = new Set(status.split('\0').filter((entry) => entry.length > 3).map((entry) => entry.slice(3)));
  const known = new Set(listed.split('\0'));
  const inRepository = (file) => path.posix.join(place.replace(/\r?\n$/, ''), file);
  return { isChanged: (file) => changed.has(inRepository(file)), isKnown: (file) => known.has(inRepository(file)) };
}

const filesIn = async (config, delta) => [...new Set([...(await localFilesOf(config, delta)).values()].flat())].sort();

/**
 * The files of the components in `delta` that git reports as changed, staged
 * or untracked: a retrieve of these components would overwrite them. A
 * component kept inside the file of a parent counts with that file. A file
 * that git ignores is not among them.
 *
 * @param {object} config - loaded sfdt config
 * @param {Map<string, Iterable<string>>} delta - metadata type → member names
 * @returns {Promise<string[]|null>} paths from the project root, sorted; null
 *   when git cannot say (the project is no git repository)
 */
export async function uncommittedFilesOf(config, delta) {
  const state = await readGitState(config._projectRoot ?? process.cwd());
  return state && (await filesIn(config, delta)).filter(state.isChanged);
}

async function filesWithoutCopyInGit(config, delta) {
  const state = await readGitState(config._projectRoot ?? process.cwd());
  return (await filesIn(config, delta)).filter((file) => !state?.isKnown(file));
}

/**
 * Pull with the org's source tracking, as `sfdt pull` and the dashboard do it.
 *
 * The preview comes first, and the retrieve runs only when the preview names
 * no conflict and git reports no uncommitted change in a file of a component
 * the pull would touch. Two things the Salesforce CLI (2.161.16) does make
 * that necessary: a retrieve that ends with a conflict has already deleted the
 * local files of the components the org deleted, and a component that the org
 * deleted is no conflict for it even when its local file was changed, so the
 * retrieve deletes that file with the changes in it.
 *
 * @param {object} config - loaded sfdt config
 * @param {string} org
 * @param {{ cwd: string, cacheDir: string, signal?: AbortSignal }} options - once `signal` is aborted no retrieve starts; a running sf command ends by itself
 * @returns {Promise<{ tracked: false } | { tracked: true, ok: boolean, components: number, lines: string[] }>}
 *   `tracked: false`: the org has no source tracking and nothing was done.
 *   `ok: false`: the pull stopped and retrieved nothing; `lines` say why and how to go on.
 */
export async function runTrackedPull(config, org, { cwd, cacheDir, signal }) {
  const stopWhenCancelled = () => {
    if (signal?.aborted) throw new Error('The pull was cancelled; nothing was retrieved.');
  };
  stopWhenCancelled();
  const preview = await previewTrackedPull(org, { cwd });
  if (!preview.tracked) return { tracked: false };
  const stopped = (lines) => ({ tracked: true, ok: false, components: 0, lines: [trackedWayLine(org), ...lines] });
  if (preview.conflicts.length > 0) return stopped(conflictLines(org, await withEveryFile(config, preview.conflicts)));

  const touched = asDelta(preview.changes);
  const uncommitted = await uncommittedFilesOf(config, touched);
  if (uncommitted?.length > 0) return stopped(uncommittedLines(uncommitted));
  const deleted = preview.changes.filter((change) => change.state === 'Deleted');
  const unguarded = deleted.length > 0 ? await filesWithoutCopyInGit(config, asDelta(deleted)) : [];
  if (unguarded.length > 0) return stopped(unguardedDeletionLines(org, unguarded));

  // GUARD(test: test/lib/tracked-pull.test.js::U019: a pull that is cancelled during the preview does not retrieve, and lets the preview end): ending the Salesforce CLI while it writes its tracking store leaves a store that says the org has no changes
  stopWhenCancelled();
  const pulled = preview.changes.length > 0 ? await trackedPull(org, { cwd }) : { tracked: true, conflicts: [], synced: [], files: [] };
  if (!pulled.tracked) return { tracked: false };
  if (pulled.conflicts.length > 0) return stopped(conflictLines(org, pulled.conflicts));
  const expected = preview.changes.filter((change) => change.state !== 'Deleted').length;
  if (expected > 0 && pulled.files.length === 0) return stopped(nothingCameLines(org, expected));
  if (pulled.files.length > 0) recordTrackedPull(cacheDir, org, pulled);
  const { components, lines } = pulledLines(org, pulled.files);
  return { tracked: true, ok: true, components, lines: [trackedWayLine(org), ...lines] };
}
