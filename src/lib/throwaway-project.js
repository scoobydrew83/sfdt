import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import fsp from 'node:fs/promises';
import { execa } from './exec.js';
import { findForceIgnore } from './forceignore.js';

/**
 * Throwaway Salesforce DX projects for retrieves that must not touch the source
 * tracking of the user's project.
 *
 * In a project, `sf project retrieve start` records the org's version of every
 * component it retrieved as retrieved, also when `--output-dir` sent the files
 * somewhere else than the project's source. Seen against a scratch org with
 * Salesforce CLI 2.161.16: after such a retrieve `sf project retrieve preview`
 * no longer lists the org's change, although the source never got it, and with
 * `--ignore-conflicts` a conflict disappears the same way. The store is a folder
 * of the project the command runs in (`<project>/.sf/orgs/<org id>`; the bundled
 * @salesforce/source-tracking 8.1.16), and no flag turns it off. So such a
 * retrieve runs in a project made for it, which is deleted afterwards.
 *
 * The files cannot go straight to where the caller wants them: the Salesforce
 * CLI refuses an `--output-dir` outside the project it runs in
 * (`OutputDirOutsideProjectError`; @salesforce/plugin-deploy-retrieve 4.4.7,
 * lib/commands/project/retrieve/start.js). They are retrieved into a folder of
 * the throwaway project, and the caller moves them (`moveFile`).
 */

// GUARD(test: test/lib/throwaway-project.test.js::U115: keeps the project settings that decide how a retrieve is written, and no): these settings decide how sf writes the files
const PROJECT_SETTINGS = ['sourceApiVersion', 'registryCustomizations', 'registryPresets', 'sourceBehaviorOptions'];

// GUARD(test: test/lib/throwaway-project.test.js::U115: keeps the project's own API version and telemetry setting, never its): a call without an org must fail, not find the default one
const CONFIG_SETTINGS = { 'org-api-version': 'apiVersion', 'disable-telemetry': 'disableTelemetry' };

// GUARD(test: test/lib/throwaway-project.test.js::without a .forceignore in the project it writes one that excludes nothing): a file above the temporary folder would apply its rules
export const EXCLUDE_NOTHING = '!**\n';

const SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGQUIT'];
const RM = { recursive: true, force: true, maxRetries: 5, retryDelay: 50 };

/** The throwaway projects that are on disk: folder → the `sf` processes running in it. */
const live = new Map();
/** Whether the listeners below are set: as long as there is a throwaway project. */
let watching = false;

function removeAllNow() {
  for (const [folder, children] of live) {
    try {
      // GUARD(test: test/lib/throwaway-project.test.js::a signal stops sf, deletes the folder and still ends the process): sf would go on writing into the folder being deleted
      for (const child of children) child.kill?.('SIGKILL');
      rmSync(folder, RM);
    } catch {
    }
  }
  live.clear();
}
function onSignal(signal) {
  removeAllNow();
  unwatch();
  // GUARD(test: test/lib/throwaway-project.test.js::a signal stops sf, deletes the folder and still ends the process): a signal must still end the process
  process.kill(process.pid, signal);
}
function watch() {
  if (watching) return;
  watching = true;
  process.on('exit', removeAllNow);
  for (const signal of SIGNALS) process.on(signal, onSignal);
}
function unwatch() {
  if (live.size > 0) return;
  watching = false;
  process.off('exit', removeAllNow);
  for (const signal of SIGNALS) process.off(signal, onSignal);
}

const readJson = async (file) => {
  try {
    // GUARD(test: test/lib/throwaway-project.test.js::U115: a Salesforce CLI config that starts with a byte order mark still hands): sf accepts a byte order mark, which JSON.parse refuses
    return JSON.parse((await fsp.readFile(file, 'utf8')).trim());
  } catch (err) {
    if (err?.code === 'ENOENT') return {};
    throw new Error(`${file} could not be read: ${err.message}`, { cause: err });
  }
};

const pick = (from, keys) => Object.fromEntries(keys.filter((key) => from?.[key] !== undefined).map((key) => [key, from[key]]));

/** The settings of `CONFIG_SETTINGS` the project's local Salesforce CLI config has. */
export async function localConfig(projectRoot) {
  const [current, older] = await Promise.all(
    [path.join('.sf', 'config.json'), path.join('.sfdx', 'sfdx-config.json')].map((file) =>
      readJson(path.join(projectRoot, file)).catch(() => ({})),
    ),
  );
  const settings = {};
  for (const [name, olderName] of Object.entries(CONFIG_SETTINGS)) {
    const value = current?.[name] ?? older?.[olderName];
    if (value !== undefined) settings[name] = value;
  }
  return settings;
}

/** The rules of a `.forceignore`; one that cannot be read excludes nothing, as in the Salesforce CLI. */
const rulesOf = (file) => fsp.readFile(file, 'utf8').catch(() => EXCLUDE_NOTHING);

export async function createTemporaryFolder(prefix) {
  // GUARD(test: test/lib/throwaway-project.test.js::is made below the resolved temporary folder, which sf compares with its own): sf compares this path with its own resolved working directory
  const temp = await fsp.realpath(os.tmpdir());
  let folder;
  watch();
  try {
    // GUARD(test: test/lib/throwaway-project.test.js::is known to the clean-up at exit from the moment its folder exists): an exit before the folder is recorded would leave org metadata behind
    folder = mkdtempSync(path.join(temp, prefix));
    live.set(folder, new Set());
  } finally {
    unwatch();
  }

  const sfIn = async (cwd, args, options = {}) => {
    const child = execa('sf', args, { ...options, cwd });
    live.get(folder)?.add(child);
    try {
      return await child;
    } finally {
      live.get(folder)?.delete(child);
    }
  };

  const remove = async () => {
    try {
      await fsp.rm(folder, RM);
      live.delete(folder);
      unwatch();
    } catch (err) {
      // GUARD(test: test/lib/throwaway-project.test.js::U115: the warning about a file that cannot be deleted gives the reason of the): Node.js hides the real reason behind ENOTDIR
      const reason = err?.code === 'ENOTDIR' ? await fsp.unlink(err.path).then(() => err, (real) => real) : err;
      console.warn(`Warning: the temporary folder ${folder} could not be deleted (${reason?.code ?? reason?.message}). It can hold metadata of the org.`);
    }
  };
  return { folder, sfIn, remove };
}

/**
 * Make a throwaway project in which a retrieve gives what it would have given in
 * the project at `projectRoot` with `--output-dir <target>`.
 *
 * It is a new folder in the system's temporary folder, open to this user only
 * (mode 0700), and holds an `sfdx-project.json` with one empty package directory
 * and the settings above. With no local source there is nothing an org's change
 * can conflict with. Every call makes its own, so no two `sf` processes ever
 * share a source-tracking store.
 *
 * `.forceignore` keeps its effect. The Salesforce CLI applies the nearest one at
 * or above the folder it writes to, on the path relative to that file, and asks
 * the nearest one at or above the working directory about the paths inside the
 * downloaded zip. Both files are copied, and the project, the target and the
 * files keep their places relative to each other, so every rule matches exactly
 * what it matched in the project. When the project has none, one that excludes
 * nothing is written, so that a stray file above the temporary folder does not
 * count either.
 *
 * @param {string} projectRoot - absolute path of the project
 * @param {string} target - absolute path of a folder inside it
 * @returns {Promise<{ folder: string, cwd: string, outputDir: string,
 *   sf: (args: string[], options?: object) => Promise<object>, remove: () => Promise<void> }>}
 *   `folder` is what is deleted again, `cwd` the project in it, `outputDir` the
 *   place of `target` in that project (not created). `sf` runs the Salesforce
 *   CLI in the project. `remove` deletes everything and never throws; should the
 *   system refuse, it says so on stderr.
 */
export async function createThrowawayProject(projectRoot, target) {
  const relativeTarget = path.relative(projectRoot, target);
  if (relativeTarget === '' || relativeTarget.startsWith('..') || path.isAbsolute(relativeTarget)) {
    throw new Error(`Cannot retrieve into ${target}: it is not a folder inside the project ${projectRoot}.`);
  }
  const { folder, sfIn, remove } = await createTemporaryFolder('sfdt-retrieve-');

  try {
    const forProject = findForceIgnore(projectRoot);
    const forTarget = findForceIgnore(target);
    const top = forProject ? path.dirname(forProject) : projectRoot;
    const placeOf = (original) => path.join(folder, path.relative(top, original));
    const cwd = placeOf(projectRoot);
    const outputDir = placeOf(target);

    let packageDir = 'sfdt-no-source';
    while (relativeTarget.split(path.sep)[0].toLowerCase() === packageDir) packageDir += '-';
    await fsp.mkdir(path.join(cwd, packageDir), { recursive: true });

    await fsp.writeFile(path.join(folder, '.forceignore'), forProject ? await rulesOf(forProject) : EXCLUDE_NOTHING);
    if (forTarget && forTarget !== forProject) {
      await fsp.mkdir(path.dirname(placeOf(forTarget)), { recursive: true });
      await fsp.writeFile(placeOf(forTarget), await rulesOf(forTarget));
    }

    const settings = pick(await readJson(path.join(projectRoot, 'sfdx-project.json')), PROJECT_SETTINGS);
    await fsp.writeFile(
      path.join(cwd, 'sfdx-project.json'),
      JSON.stringify({ packageDirectories: [{ path: packageDir, default: true }], ...settings }, null, 2),
    );
    const config = await localConfig(projectRoot);
    if (Object.keys(config).length > 0) {
      await fsp.mkdir(path.join(cwd, '.sf'), { recursive: true });
      await fsp.writeFile(path.join(cwd, '.sf', 'config.json'), JSON.stringify(config, null, 2));
    }

    const sf = (args, options) => sfIn(cwd, args, options);
    return { folder, cwd, outputDir, sf, remove };
  } catch (err) {
    await remove();
    throw err;
  }
}

/**
 * Move a file to `to`, replacing what is there; the folder of `to` must exist.
 *
 * The temporary folder is often on another file system, where a file cannot be
 * renamed. It is then copied next to `to`, compared with the original, and put
 * in place in one step: `to` is always either as it was or the whole new file.
 */
export async function moveFile(from, to) {
  try {
    await fsp.rename(from, to);
    return;
  } catch (err) {
    if (err?.code !== 'EXDEV') throw err;
  }
  const copy = path.join(path.dirname(to), `.sfdt-copy-${randomUUID()}`);
  try {
    await fsp.copyFile(from, copy);
    const [original, copied] = await Promise.all([fsp.readFile(from), fsp.readFile(copy)]);
    if (!original.equals(copied)) throw new Error(`the copy of ${path.basename(to)} differs from the retrieved file`);
    await fsp.rename(copy, to);
  } catch (err) {
    await fsp.rm(copy, { force: true }).catch(() => {});
    throw err;
  }
  await fsp.rm(from, { force: true });
}
