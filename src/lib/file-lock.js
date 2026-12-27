import { randomUUID } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import fs from 'fs-extra';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Run `fn` while holding a lock, for work that takes minutes. (The ledger
 * has its own lock for a single append; it needs no heartbeat.)
 *
 * The lock is a folder at `file` with one file in it, named after its holder.
 * The holder writes its process id and host into that file and refreshes the
 * file's time. A lock counts as abandoned, and is taken over, when its process
 * on this machine is gone, or when nobody has refreshed it for `staleMs`: so a
 * crash, or a lock restored with a CI cache, never blocks for ever. Whatever is
 * in the way, the wait ends with an error after `waitMs`.
 *
 * A takeover cannot hit a lock that is in use, because nothing here removes
 * "whatever is at `file`": a holder's file is removed by its own name, the
 * folder only when it is empty, and a new lock is moved into place whole, which
 * works only when no lock is there. A process that judged an old lock abandoned
 * and acts late finds no file of that name, and changes nothing.
 *
 * A waiter that is killed while it makes its lock leaves that folder beside
 * `file`. Whoever takes the lock removes the ones nobody touched for `staleMs`.
 *
 * `fn` gets `assertHeld`: call it before writing. It throws when another process
 * took the lock over (after this machine slept, for example).
 *
 * @template T
 * @param {string} file - The place of the lock; its folder must exist.
 * @param {(assertHeld: () => Promise<void>) => Promise<T>} fn
 * @returns {Promise<T>}
 */
export async function withFileLock(file, fn, { staleMs = 60_000, beatMs = 10_000, waitMs = 90_000, pollMs = 200 } = {}) {
  const token = randomUUID();
  const mine = path.join(file, token);
  await acquire(file, token, { staleMs, waitMs, pollMs });
  const beat = setInterval(() => {
    const now = new Date();
    // GUARD(test: test/lib/file-lock.test.js::G06: a heartbeat that finds its file gone does not end the process): the file is gone after a takeover; that must not crash
    fs.utimes(mine, now, now).catch(() => {});
  }, beatMs);
  beat.unref?.();
  try {
    await sweep(file, token, staleMs);
    return await fn(async () => {
      if (!(await fs.pathExists(mine))) throw new Error(`The lock ${file} was taken over by another run, so nothing more was written. Run again.`);
    });
  } finally {
    clearInterval(beat);
    await removeHolder(file, token);
  }
}

/** Where a lock is made before it is moved into place: beside it, under the name of its maker. */
const BESIDE = { after: '.new', token: /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/ };
const besidePath = (file, token) => path.join(path.dirname(file), `.${path.basename(file)}.${token}${BESIDE.after}`);

/**
 * Make a whole lock beside its place and move it there. The move works only
 * when no lock is there. Returns null when it worked, else why it did not.
 */
async function moveIn(file, token) {
  const fresh = besidePath(file, token);
  try {
    await fs.mkdir(fresh, { mode: 0o700 });
    // GUARD(test: test/lib/file-lock.test.js::G06: a waiter whose new lock was taken for one left behind makes it again): a holder may have swept the new folder; try again
    const gone = await fs.writeFile(path.join(fresh, token), JSON.stringify({ token, pid: process.pid, host: os.hostname() }), { mode: 0o600 })
      .then(() => null, (err) => (err.code === 'ENOENT' ? err : Promise.reject(err)));
    return gone ?? await fs.rename(fresh, file).then(() => null, (err) => err);
  } finally {
    // GUARD(test: test/lib/file-lock.test.js::G06: runs one holder at a time and removes the lock, also after an error): a waiter that gives up must leave no folder
    await fs.remove(fresh).catch(() => {});
  }
}

/**
 * Remove the folders that waiters left beside the lock when they were killed
 * while they made theirs: the ones named as `moveIn` names them that nobody
 * touched for `staleMs`. Called by the holder, whose own name beside the lock is
 * free by then. Each folder is first moved to that name, in one step, and removed
 * there. So a waiter that lives after all, and was only slow, has either moved
 * its folder in before, or finds it gone and makes it anew: it can never move in
 * a folder that is half removed. Never throws; what cannot be removed stays.
 */
async function sweep(file, token, staleMs) {
  const dir = path.dirname(file);
  const before = `.${path.basename(file)}.`;
  const mine = besidePath(file, token);
  for (const name of await fs.readdir(dir).catch(() => [])) {
    if (!name.startsWith(before) || !name.endsWith(BESIDE.after) || !BESIDE.token.test(name.slice(before.length, -BESIDE.after.length))) continue;
    const left = path.join(dir, name);
    const old = await fs.lstat(left).then((s) => s.isDirectory() && Date.now() - s.mtimeMs > staleMs, () => false);
    if (old) await fs.rename(left, mine).then(() => fs.remove(mine)).catch(() => {});
  }
}

/**
 * Remove one holder's file, by its name, and the folder when that leaves it
 * empty. Neither step can remove the lock of another holder. Returns why the
 * file could not be removed, or null (also when it was gone already).
 */
async function removeHolder(file, name) {
  const failed = await fs.unlink(path.join(file, name)).then(() => null, (err) => (err.code === 'ENOENT' ? null : err));
  await fs.rmdir(file).catch(() => {});
  return failed;
}

/**
 * Who holds the lock: per file in the folder its name, its time and what it
 * says. Null when `file` is no folder: free, or something else is in the way
 * (a link is never followed).
 *
 * Only a regular file is a holder's, and only that is opened: reading a FIFO
 * would never end, and a link may lead to a device. Anything else in the folder
 * is left out and left alone, so the lock cannot be taken until it is removed.
 */
async function readHolders(file) {
  if (!(await fs.lstat(file).then((s) => s.isDirectory(), () => false))) return null;
  const names = await fs.readdir(file).catch(() => null);
  if (!names) return null;
  const holders = await Promise.all(names.map(async (name) => {
    const stat = await fs.lstat(path.join(file, name)).catch(() => null);
    if (!stat) return { name, mtime: null, said: null };
    if (!stat.isFile()) return null;
    return { name, mtime: stat.mtimeMs, said: await fs.readFile(path.join(file, name), 'utf8').then(JSON.parse).catch(() => null) };
  }));
  return holders.filter(Boolean);
}

/** True only when the lock was written on this machine by a process that no longer runs. */
function processIsGone(holder) {
  if (holder?.host !== os.hostname() || !Number.isInteger(holder.pid) || holder.pid < 1) return false;
  try {
    process.kill(holder.pid, 0);
    return false;
  } catch (err) {
    return err.code === 'ESRCH';
  }
}

async function acquire(file, token, { staleMs, waitMs, pollMs }) {
  const started = performance.now();
  // GUARD(test: test/lib/file-lock.test.js::G06: takes over a lock of another machine, or an unreadable one, that nobody): a clock that is off must not block for ever
  const seen = new Map();
  let stuck = null;
  for (;;) {
    const inTheWay = await moveIn(file, token);
    if (!inTheWay) return;
    const holders = await readHolders(file);
    // GUARD(test: test/lib/file-lock.test.js::G06: a lock that is a link to nothing ends the wait at its limit, with pauses): without the pause a blocked wait spins the CPU
    if (performance.now() - started > waitMs) throw new Error(await whyNotFree(file, holders, stuck, inTheWay));
    stuck = null;
    for (const { name, mtime, said } of holders ?? []) {
      if (mtime === null) continue;
      const now = performance.now();
      if (seen.get(name)?.mtime !== mtime) seen.set(name, { mtime, at: now });
      if (processIsGone(said) || Date.now() - mtime > staleMs || now - seen.get(name).at > staleMs) {
        stuck = (await removeHolder(file, name)) ?? stuck;
      }
    }
    // GUARD(test: test/lib/file-lock.test.js::G06: an empty lock folder blocks nobody where a rename does not replace a folder): a crashed holder can leave an empty folder
    if (holders?.length === 0) await fs.rmdir(file).catch(() => {});
    await sleep(pollMs);
  }
}

async function whyNotFree(file, holders, stuck, inTheWay) {
  if (stuck) return `The old lock ${file} could not be removed (${stuck.message}). Remove it, then run again.`;
  if (holders?.length) {
    const holder = holders.find((h) => h.said)?.said;
    const who = holder ? ` by process ${holder.pid} on ${holder.host}` : '';
    return `Another run is at work: ${file} is held${who}. Wait for it to end, then run again.`;
  }
  const linkToNothing = await fs.lstat(file).then((s) => s.isSymbolicLink()).catch(() => false) && !(await fs.pathExists(file));
  if (linkToNothing) return `The lock ${file} is a link to nothing, not the lock of a run. Remove it, then run again.`;
  return `The lock ${file} could not be taken (${inTheWay.message}). If something that is not the lock of a run is at that place, remove it, then run again.`;
}
