import { randomUUID } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import fs from 'fs-extra';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Run `fn` while holding a lock file, for work that takes minutes. (The ledger
 * has its own lock for a single append; it needs no heartbeat.)
 *
 * The holder writes its process id and host into the file and refreshes the
 * file's time. A lock counts as abandoned, and is taken over, when its process
 * on this machine is gone, or when nobody has refreshed it for `staleMs`: so a
 * crash, or a lock restored with a CI cache, never blocks for ever. Whatever is
 * in the way, the wait ends with an error after `waitMs`.
 *
 * `fn` gets `assertHeld`: call it before writing. It throws when another process
 * took the lock over (after this machine slept, for example).
 *
 * @template T
 * @param {string} file - The lock file; its folder must exist.
 * @param {(assertHeld: () => Promise<void>) => Promise<T>} fn
 * @returns {Promise<T>}
 */
export async function withFileLock(file, fn, { staleMs = 60_000, beatMs = 10_000, waitMs = 90_000, pollMs = 200 } = {}) {
  const token = randomUUID();
  await acquire(file, token, { staleMs, waitMs, pollMs });
  const held = async () => (await readHolder(file))?.token === token;
  const beat = setInterval(async () => {
    const now = new Date();
    if (await held()) await fs.utimes(file, now, now).catch(() => {});
  }, beatMs);
  beat.unref?.();
  try {
    return await fn(async () => {
      if (!(await held())) throw new Error(`The lock ${file} was taken over by another run, so nothing more was written. Run again.`);
    });
  } finally {
    clearInterval(beat);
    if (await held()) await fs.remove(file).catch(() => {});
  }
}

async function readHolder(file) {
  try {
    return JSON.parse(await fs.readFile(file, 'utf8'));
  } catch {
    return null;
  }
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
  let seen = null; // the file's time when it last changed, and when that was noticed on our own clock
  let stuck = null; // why an old lock could not be moved away
  for (;;) {
    try {
      await fs.writeFile(file, JSON.stringify({ token, pid: process.pid, host: os.hostname() }), { flag: 'wx', mode: 0o600 });
      return;
    } catch (err) {
      if (err.code !== 'EEXIST') throw err;
    }
    const mtime = await fs.stat(file).then((s) => s.mtimeMs).catch(() => null);
    const holder = await readHolder(file);
    // Every way round this loop passes the limit here and the pause at its end.
    if (performance.now() - started > waitMs) throw new Error(await whyNotFree(file, holder, stuck));
    stuck = null;
    if (mtime !== null) { // null: released just now, or a link to nothing
      const now = performance.now();
      if (seen?.mtime !== mtime) seen = { mtime, at: now };
      if (processIsGone(holder) || Date.now() - mtime > staleMs || now - seen.at > staleMs) {
        // Moved, not deleted: of two processes that see the same old lock, one moves it.
        const old = path.join(path.dirname(file), `.${path.basename(file)}.${token}.old`);
        stuck = await fs.rename(file, old).then(() => null, (err) => (err.code === 'ENOENT' ? null : err));
        await fs.remove(old).catch(() => {});
        if (!stuck) seen = null;
      }
    }
    await sleep(pollMs);
  }
}

async function whyNotFree(file, holder, stuck) {
  if (stuck) return `The old lock ${file} could not be moved away (${stuck.message}). Remove it, then run again.`;
  const linkToNothing = await fs.lstat(file).then((s) => s.isSymbolicLink()).catch(() => false) && !(await fs.pathExists(file));
  if (linkToNothing) return `The lock ${file} is a link to nothing, not the lock of a run. Remove it, then run again.`;
  const who = holder ? ` by process ${holder.pid} on ${holder.host}` : '';
  return `Another run is at work: ${file} is held${who}. Wait for it to end, then run again.`;
}
