import path from 'path';
import { lstat, mkdir, readdir, writeFile } from 'fs/promises';
import { failureText, readReport, unknownTypeNamed, writtenFile } from './parallel-retrieve.js';
import { buildManifest } from './package-xml.js';
import { createThrowawayProject, moveFile } from './throwaway-project.js';

/**
 * The metadata types whose files describe access to OTHER components.
 *
 * The Metadata API fills such a file only with the access for the components
 * named in the same retrieve request. Checked against a Developer Edition
 * scratch org at API 68.0: a Profile retrieved in a batch of 100 components
 * held 397 lines, the same Profile retrieved together with the org's whole
 * inventory 7487. PermissionSet, MutingPermissionSet and PermissionSetGroup are
 * treated the same way for the access they hold.
 */
export const ACCESS_TYPES = ['Profile', 'PermissionSet', 'MutingPermissionSet', 'PermissionSetGroup'];

/**
 * The folder the one request retrieves into: its place below the output
 * directory, in the request's throwaway project. No leading dot (see `stagingDirName`).
 */
export const ACCESS_STAGING_DIR = 'sfdt-access-pass';

/**
 * What one Metadata API retrieve can return: 10,000 files, and 600 MB
 * (629,145,600 bytes) uncompressed. From Salesforce's "Metadata Limits" page
 * (Salesforce Developer Limits and Allocations Quick Reference), read
 * 2026-12-22. The page also limits the compressed .zip to 39 MB, which cannot
 * be known before the request; a request over that limit fails and is reported.
 */
export const ONE_RETRIEVE_LIMITS = Object.freeze({ files: 10_000, bytes: 600 * 1024 * 1024 });

// GUARD(test: test/lib/access-retrieve.test.js::U115: asks for the whole inventory in one request, from the named org, in a): a shorter wait would stop slow retrieves
const MIN_TIMEOUT_SECONDS = 30 * 60;

const MAX_UNKNOWN_TYPES = 3;

const isAccessMember = (member) => ACCESS_TYPES.includes(member.split(':')[0]);

// GUARD(test: test/lib/access-retrieve.test.js::U115: a name the request reports decoded matches the component the org listed): percent-encoded names may come back decoded
const decoded = (name) => {
  try {
    return decodeURIComponent(name);
  } catch {
    return name;
  }
};
const keyOf = (type, fullName) => `${type}:${decoded(String(fullName))}`;
const keyOfMember = (member) => {
  const [type, ...name] = member.split(':');
  return keyOf(type, name.join(':'));
};

/** How many ordinary files are below `dir`, and how many bytes they hold. */
async function measure(dir) {
  let files = 0;
  let bytes = 0;
  const entries = await readdir(dir, { recursive: true, withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    files += 1;
    bytes += (await lstat(path.join(entry.parentPath ?? entry.path, entry.name)).catch(() => ({ size: 0 }))).size;
  }
  return { files, bytes };
}

/**
 * Replace the Profile, PermissionSet, MutingPermissionSet and
 * PermissionSetGroup files of a batched backup with the ones a single request
 * for the whole inventory returns.
 *
 * A backup retrieves in batches, and a file of one of these types then holds
 * only the access for the components of its own batch (`ACCESS_TYPES`). So,
 * after the batches, the whole inventory is retrieved once more, in ONE `sf
 * project retrieve start --manifest` request. Like a batch, it runs in a
 * throwaway project of its own (src/lib/throwaway-project.js), so the project's
 * source tracking is neither read nor written. Of what that request writes, only
 * the files of these types are kept: each replaces the batch copy at the same
 * place in `outputDir`. Everything else goes with the throwaway project.
 *
 * The files of two requests are never merged. When the one request cannot be
 * made (the batches already wrote more than one retrieve can return), fails, or
 * does not return a component, the batch copy stays as it is and `problems`
 * says, for exactly those components, that their file holds only part of the
 * access. A caller must not report such a backup as complete.
 *
 * Only components the batches confirmed (`confirmed`) are looked at: one that
 * is not in the backup has its own reason already, and is not added here.
 *
 * @param {Map<string, Iterable<string>>} inventory - metadata type → member names
 * @param {object} config - loaded sfdt config
 * @param {object} options
 * @param {string} options.targetOrg - org alias or username; goes to the request as `--target-org`
 * @param {string} options.cwd - the root of the Salesforce DX project
 * @param {string} options.outputDir - absolute directory inside it that holds what the batches retrieved
 * @param {string[]} options.confirmed - `Type:Name` of the components the batches confirmed
 * @param {string[]} [options.unknownTypes] - metadata types the Salesforce CLI could not retrieve in the batches
 * @param {{files: number, bytes: number}} [options.limits] - what one request can return
 * @returns {Promise<{ complete: string[], problems: Array<{batch: string[], error: string}> }>}
 *   `complete`: the components whose file now comes from the one request.
 */
export async function completeAccessFiles(
  inventory,
  config,
  { targetOrg, cwd, outputDir, confirmed = [], unknownTypes = [], limits = ONE_RETRIEVE_LIMITS } = {},
) {
  const wanted = confirmed.filter(isAccessMember);
  if (wanted.length === 0) return { complete: [], problems: [] };
  if (typeof targetOrg !== 'string' || targetOrg.trim() === '' || targetOrg.startsWith('-')) {
    throw new Error('Cannot retrieve: no valid target org was given. Refusing to fall back to the Salesforce CLI default org.');
  }

  const partial = (members, why) => ({
    batch: members,
    error:
      `Only part of the access is in the backup for ${members.length} component(s) (Profile, PermissionSet and similar): ` +
      `each file holds the access for the components of its own batch only. ${why}`,
  });

  const have = await measure(outputDir);
  if (have.files > limits.files || have.bytes > limits.bytes) {
    return {
      complete: [],
      problems: [
        partial(
          wanted,
          `Complete files need one request for the whole inventory, and the batches already wrote ${have.files} file(s) ` +
            `(${Math.ceil(have.bytes / (1024 * 1024))} MB): more than one Metadata API retrieve returns ` +
            `(${limits.files} files, ${Math.floor(limits.bytes / (1024 * 1024))} MB). The request was not made.`,
        ),
      ],
    };
  }

  const timeout = Math.max(config.pullCache?.retrieveTimeoutSeconds ?? 360, MIN_TIMEOUT_SECONDS) * 1000;
  const left = new Set(unknownTypes.map((type) => type.toLowerCase()));
  let project = null;

  try {
    let report = null;
    let failure = null;
    for (let attempt = 0; ; attempt++) {
      const named = new Map([...inventory].filter(([type]) => !left.has(type.toLowerCase())));
      // GUARD(test: test/lib/access-retrieve.test.js::U115: a request that fails on such a type is made again without it, from the): files of an earlier attempt must not count for this one
      await project?.remove();
      project = await createThrowawayProject(cwd, path.join(outputDir, ACCESS_STAGING_DIR));
      const manifest = path.join(project.folder, 'package.xml');
      await writeFile(manifest, buildManifest(named, config.sourceApiVersion));
      failure = null;
      try {
        const done = await project.sf(
          ['project', 'retrieve', 'start', '--manifest', manifest, '--target-org', targetOrg, '--output-dir', project.outputDir, '--json'],
          { timeout },
        );
        const read = readReport(done?.stdout);
        if (read.failure) failure = read.failure;
        else if (read.unreadable) failure = `its report could not be read (${read.unreadable})`;
        else report = read.report;
      } catch (err) {
        failure = failureText(err);
      }
      // GUARD(test: test/lib/access-retrieve.test.js::U115: a request that fails on such a type is made again without it, from the): one unknown metadata type fails the whole retrieve
      const unknown = failure ? unknownTypeNamed(failure) : null;
      const inRequest = unknown && [...named.keys()].some((type) => type.toLowerCase() === unknown.type.toLowerCase());
      if (!inRequest || attempt >= MAX_UNKNOWN_TYPES) break;
      left.add(unknown.type.toLowerCase());
    }

    if (failure) {
      return { complete: [], problems: [partial(wanted, `The one request for the whole inventory failed: ${failure}`)] };
    }
    if (report.success === false || ['Failed', 'Canceled'].includes(report.status)) {
      const detail = report.errorMessage ? `: ${report.errorMessage}` : '';
      return {
        complete: [],
        problems: [partial(wanted, `The one request for the whole inventory ended with status ${report.status ?? 'unknown'}${detail}`)],
      };
    }

    // GUARD(test: test/lib/access-retrieve.test.js::U115: only the Profile and PermissionSet files of that request replace the): only ordinary files inside the request's folder count as retrieved
    const written = new Map();
    const reasons = new Map();
    // GUARD(test: test/lib/access-retrieve.test.js::U115: a failure the request reports without naming a component is given as the): a nameless Failed entry is a reason for the request
    const unnamed = [];
    for (const file of report.files) {
      if (!file || typeof file !== 'object') continue;
      if (file.state === 'Failed' && file.error && !String(file.type ?? '').trim() && !String(file.fullName ?? '').trim()) {
        if (!unnamed.includes(String(file.error))) unnamed.push(String(file.error));
        continue;
      }
      if (!ACCESS_TYPES.includes(file.type)) continue;
      const key = keyOf(file.type, file.fullName);
      if (file.state === 'Failed') {
        if (file.error) reasons.set(key, String(file.error));
        continue;
      }
      if (typeof file.filePath !== 'string') continue;
      const found = await writtenFile(project.outputDir, file.filePath);
      if (found) written.set(key, new Map([...(written.get(key) ?? []), [found.relative, found.real]]));
    }

    const complete = [];
    const problems = [];
    const missing = [];
    for (const member of wanted) {
      const key = keyOfMember(member);
      const files = [...(written.get(key) ?? [])];
      if (files.length === 0) {
        if (reasons.has(key)) problems.push(partial([member], `The one request for the whole inventory did not return it: ${reasons.get(key)}`));
        else missing.push(member);
        continue;
      }
      try {
        for (const [relative, from] of files) {
          const to = path.join(outputDir, relative);
          await mkdir(path.dirname(to), { recursive: true });
          await moveFile(from, to);
        }
        complete.push(member);
      } catch (err) {
        problems.push(partial([member], `Its file from the one request for the whole inventory could not be put in place: ${err.message}`));
      }
    }
    if (missing.length > 0) {
      const shown = unnamed.slice(0, 5).join('; ') + (unnamed.length > 5 ? ` (+${unnamed.length - 5} more)` : '');
      problems.push(
        partial(
          missing,
          'The one request for the whole inventory reported no file for them.' +
            (unnamed.length > 0 ? ` It reported ${unnamed.length} failure(s) without naming a component: ${shown}` : ''),
        ),
      );
    }
    return { complete, problems };
  } finally {
    await project?.remove();
  }
}
