import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import fsExtra from 'fs-extra';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { withFileLock } from '../../src/lib/file-lock.js';

let dir;
let file;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lock-'));
  file = path.join(dir, '.lock');
});
afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(dir, { recursive: true, force: true });
});

const opts = { staleMs: 300, beatMs: 50, waitMs: 1000, pollMs: 10 };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const deadPid = () => spawnSync(process.execPath, ['-e', '']).pid;
/** Put a lock in place as another holder would have left it: a folder with one file, named after the holder. */
const leave = (holder, ageMs = 0) => {
  const name = path.join(file, holder.token ?? 'unreadable');
  fs.rmSync(file, { recursive: true, force: true });
  fs.mkdirSync(file);
  fs.writeFileSync(name, typeof holder === 'string' ? holder : JSON.stringify(holder));
  const t = (Date.now() - ageMs) / 1000;
  fs.utimesSync(name, t, t);
};

describe('withFileLock', () => {
  it('G06: runs one holder at a time and removes the lock, also after an error', async () => {
    const seen = [];
    const job = (name, ms) => withFileLock(file, async () => { seen.push(`${name}+`); await sleep(ms); seen.push(`${name}-`); }, opts);
    await Promise.all([job('a', 60), job('b', 1)]);
    expect(seen).toHaveLength(4);
    expect(seen[1]).toBe(seen[0].replace('+', '-'));
    await expect(withFileLock(file, async () => { throw new Error('x'); }, opts)).rejects.toThrow('x');
    expect(fs.readdirSync(dir)).toEqual([]);
  });

  it('G06: takes over at once when the process that held it on this machine is gone', async () => {
    leave({ token: 't', pid: deadPid(), host: os.hostname() });
    const t = Date.now();
    expect(await withFileLock(file, async () => 'ran', { ...opts, staleMs: 60_000 })).toBe('ran');
    expect(Date.now() - t).toBeLessThan(1000);
  });

  it('G06: takes over a lock of another machine, or an unreadable one, that nobody refreshes', async () => {
    leave({ token: 't', pid: 1, host: 'another-machine' }, 60_000);
    expect(await withFileLock(file, async () => 'ran', opts)).toBe('ran');
    leave('', 0);
    expect(await withFileLock(file, async () => 'ran', opts)).toBe('ran');
    // A time stamp in the future (a clock that is off) does not block for ever.
    leave({ token: 't', pid: 1, host: 'another-machine' }, -3_600_000);
    expect(await withFileLock(file, async () => 'ran', opts)).toBe('ran');
  });

  it('G06: a holder that works longer than the stale limit keeps its lock, and the other one says who holds it', async () => {
    let free;
    const held = withFileLock(file, () => new Promise((r) => { free = r; }), opts);
    await sleep(20);
    await expect(withFileLock(file, async () => 'ran', { ...opts, waitMs: 700 })).rejects.toThrow(new RegExp(`${path.basename(file)}.*process ${process.pid}`));
    free();
    await held;
  });

  it('G06: a holder whose lock was taken over notices it before it writes, and leaves the new lock alone', async () => {
    await withFileLock(file, async (assertHeld) => {
      await assertHeld();
      leave({ token: 'someone else', pid: 1, host: 'another-machine' });
      await expect(assertHeld()).rejects.toThrow(/taken over/);
    }, opts);
    expect(fs.readdirSync(file)).toEqual(['someone else']);
    expect(JSON.parse(fs.readFileSync(path.join(file, 'someone else'), 'utf8')).token).toBe('someone else');
  });

  it('G06: a lock that is a link to nothing ends the wait at its limit, with pauses, and says so', async () => {
    fs.symlinkSync(path.join(dir, 'not-there'), file);
    const tries = vi.spyOn(fsExtra, 'writeFile');
    await expect(withFileLock(file, async () => 'ran', { ...opts, waitMs: 300 })).rejects.toThrow(/\.lock is a link to nothing.*Remove it/);
    expect(tries.mock.calls.length).toBeLessThanOrEqual(40); // 300 ms at one try per 10 ms
    expect(fs.existsSync(path.join(dir, 'not-there'))).toBe(false);
    expect(fs.readdirSync(dir)).toEqual(['.lock']);
  });

  it('G06: a file, or a link to a folder, at the place of the lock is left alone, and the wait ends with the reason', async () => {
    const other = path.join(dir, 'other');
    fs.mkdirSync(other);
    fs.writeFileSync(path.join(other, 'old-file'), '');
    fs.utimesSync(path.join(other, 'old-file'), 1, 1);
    fs.symlinkSync(other, file);
    await expect(withFileLock(file, async () => 'ran', { ...opts, waitMs: 500 })).rejects.toThrow(/\.lock could not be taken \(.*not the lock of a run.*remove it/);
    expect(fs.readdirSync(other)).toEqual(['old-file']);
    fs.rmSync(file);
    fs.writeFileSync(file, '{}');
    fs.utimesSync(file, 1, 1);
    await expect(withFileLock(file, async () => 'ran', { ...opts, waitMs: 500 })).rejects.toThrow(/\.lock could not be taken \(/);
    expect(fs.readFileSync(file, 'utf8')).toBe('{}');
    expect(fs.readdirSync(dir).sort()).toEqual(['.lock', 'other']);
  });

  /** How the wait for the lock ended, or that it did not end in time. */
  const ending = (over = {}) => Promise.race([
    withFileLock(file, async () => 'ran', { ...opts, waitMs: 300, ...over }).catch((err) => err.message),
    sleep(3300).then(() => 'the wait did not end'),
  ]);

  it.skipIf(process.platform === 'win32')('G06: a FIFO in the lock folder is never opened, and the wait ends at its limit with the reason', async () => {
    fs.mkdirSync(file);
    const fifo = path.join(file, 'fifo');
    expect(spawnSync('mkfifo', [fifo]).status).toBe(0);
    const reads = vi.spyOn(fsExtra, 'readFile');
    try {
      expect(await ending()).toMatch(/\.lock could not be taken \(.*not the lock of a run.*remove it/);
    } finally {
      // Whoever opened the FIFO to read it waits for a writer: let it go.
      try { fs.closeSync(fs.openSync(fifo, fs.constants.O_WRONLY | fs.constants.O_NONBLOCK)); } catch { /* nobody reads it */ }
    }
    expect(reads).not.toHaveBeenCalled();
    expect(fs.lstatSync(fifo).isFIFO()).toBe(true);
    expect(fs.readdirSync(dir)).toEqual(['.lock']);
  });

  it('G06: a link in the lock folder is not followed, whatever it leads to, and the wait ends at its limit with the reason', async () => {
    // What it leads to reads like the lock of a process that is gone, or is a device.
    const target = path.join(dir, 'target');
    fs.writeFileSync(target, JSON.stringify({ token: 'link', pid: deadPid(), host: os.hostname() }));
    fs.mkdirSync(file);
    fs.symlinkSync(target, path.join(file, 'link'));
    if (process.platform !== 'win32') fs.symlinkSync('/dev/null', path.join(file, 'device'));
    const names = fs.readdirSync(file).sort();
    const reads = vi.spyOn(fsExtra, 'readFile');
    expect(await ending()).toMatch(/\.lock could not be taken \(.*not the lock of a run.*remove it/);
    expect(reads).not.toHaveBeenCalled();
    expect(fs.readdirSync(file).sort()).toEqual(names);
    expect(fs.lstatSync(path.join(file, 'link')).isSymbolicLink()).toBe(true);
    expect(fs.existsSync(target)).toBe(true);
    // A holder's own file beside them is still read: the lock is held, and the message names the holder.
    fs.writeFileSync(path.join(file, 'held'), JSON.stringify({ token: 'held', pid: process.pid, host: os.hostname() }));
    expect(await ending({ staleMs: 60_000 })).toMatch(new RegExp(`Another run is at work.*process ${process.pid}\\b`));
    expect(fs.readdirSync(dir).sort()).toEqual(['.lock', 'target']);
  });

  it('G06: whoever takes the lock removes the folders that killed waiters left beside it, and nothing else', async () => {
    // As a waiter leaves it that is killed while it makes its lock: a folder beside the lock, with its file in it.
    const beside = (name, ageMs) => {
      fs.mkdirSync(path.join(dir, name));
      fs.writeFileSync(path.join(dir, name, 'holder'), '{}');
      const t = (Date.now() - ageMs) / 1000;
      fs.utimesSync(path.join(dir, name), t, t);
      return name;
    };
    beside(`..lock.${randomUUID()}.new`, 60_000);
    beside(`..lock.${randomUUID()}.new`, 60_000);
    const kept = [
      beside(`..lock.${randomUUID()}.new`, 0), // of a waiter that is at work
      beside('..lock.notes.new', 60_000), // not a name this lock gives
      beside(`..other.lock.${randomUUID()}.new`, 60_000), // of another lock
      beside('elsewhere', 60_000),
      `..lock.${randomUUID()}.new`, // a link is not a waiter's folder
    ];
    fs.symlinkSync(path.join(dir, 'elsewhere'), path.join(dir, kept.at(-1)));
    expect(await withFileLock(file, async () => fs.readdirSync(dir).sort(), opts)).toEqual([...kept, '.lock'].sort());
    expect(fs.readdirSync(dir).sort()).toEqual([...kept].sort());
    expect(fs.readdirSync(path.join(dir, 'elsewhere'))).toEqual(['holder']);
  });

  it('G06: a waiter whose new lock was taken for one left behind makes it again', async () => {
    const write = fsExtra.writeFile.bind(fsExtra);
    let tries = 0;
    vi.spyOn(fsExtra, 'writeFile').mockImplementation(async (at, ...rest) => {
      if (!tries++) fs.rmSync(path.dirname(at), { recursive: true });
      return write(at, ...rest);
    });
    expect(await withFileLock(file, async () => 'ran', opts)).toBe('ran');
    expect(tries).toBe(2);
    expect(fs.readdirSync(dir)).toEqual([]);
  });

  it('G06: an old lock that cannot be removed ends the wait at its limit, with pauses, and names the reason', async () => {
    leave({ token: 't', pid: deadPid(), host: os.hostname() });
    const refused = () => Object.assign(new Error('EPERM: operation not permitted'), { code: 'EPERM' });
    const removals = vi.spyOn(fsExtra, 'unlink').mockImplementation(async () => { throw refused(); });
    await expect(withFileLock(file, async () => 'ran', { ...opts, waitMs: 300 })).rejects.toThrow(/old lock .*\.lock could not be removed \(EPERM/);
    expect(removals.mock.calls.length).toBeLessThanOrEqual(40);
    expect(fs.readdirSync(file)).toEqual(['t']);
    // The same when the new lock cannot be moved into place.
    removals.mockRestore();
    const moves = vi.spyOn(fsExtra, 'rename').mockImplementation(async () => { throw refused(); });
    await expect(withFileLock(file, async () => 'ran', { ...opts, waitMs: 300 })).rejects.toThrow(/\.lock could not be taken \(EPERM/);
    expect(moves.mock.calls.length).toBeLessThanOrEqual(40);
    expect(fs.readdirSync(dir)).toEqual([]);
  });
});

/**
 * Another process that takes the lock, as JSON options in its first argument:
 * `startFile` (wait until it exists), `startAt` (a time to start at), `leave`
 * (die while holding the lock), `holdUntil` (hold until that file exists) or
 * `holdMs`. It writes `+pid` and `-pid` to `journal` when it starts and ends
 * its work, `!pid` and the reason when it fails, and `CLASH` when it finds
 * another holder's `witness`.
 */
const CONTENDER = `
import fs from 'node:fs';
const o = JSON.parse(process.argv[1]);
const { withFileLock } = await import(o.module);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (test) => { while (!test()) await sleep(2); };
const note = (text) => fs.appendFileSync(o.journal, text + '\\n');
if (o.startFile) await until(() => fs.existsSync(o.startFile));
if (o.startAt) await sleep(Math.max(0, o.startAt - Date.now()));
try {
  await withFileLock(o.file, async (assertHeld) => {
    if (o.leave) process.exit(0);
    note('+' + process.pid);
    try { fs.writeFileSync(o.witness, String(process.pid), { flag: 'wx' }); } catch { note('CLASH'); }
    if (o.holdUntil) await until(() => fs.existsSync(o.holdUntil));
    else await sleep(o.holdMs);
    await assertHeld();
    fs.rmSync(o.witness, { force: true });
    note('-' + process.pid);
  }, o.opts);
} catch (err) {
  note('!' + process.pid + ' ' + err.message);
  process.exit(1);
}
`;

describe('withFileLock, between processes', () => {
  const module = pathToFileURL(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'src', 'lib', 'file-lock.js')).href;
  const journal = () => path.join(dir, 'journal');
  const lines = () => (fs.existsSync(journal()) ? fs.readFileSync(journal(), 'utf8').split('\n').filter(Boolean) : []);
  const contender = (o) => {
    const child = spawn(process.execPath, ['--input-type=module', '-e', CONTENDER, JSON.stringify({ module, file, journal: journal(), witness: path.join(dir, 'witness'), holdMs: 1, ...o })], { stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = '';
    child.stderr.on('data', (d) => { stderr += d; });
    return { pid: child.pid, done: once(child, 'exit').then(([code]) => ({ code, stderr })) };
  };
  /** A lock whose holder died: taken by a real process, which then exits without releasing it. */
  const abandon = async () => {
    const { pid, done } = contender({ leave: true });
    expect(await done).toMatchObject({ code: 0 });
    expect(fs.existsSync(file)).toBe(true);
    return pid;
  };
  const pauseSync = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

  it('G06: a contender that judged the old lock abandoned does not remove the lock another one took meanwhile', async () => {
    const gone = await abandon();
    // A is ready to take the abandoned lock over, and holds it until it is told to stop.
    const go = path.join(dir, 'go');
    const stop = path.join(dir, 'stop');
    const a = contender({ startFile: go, holdUntil: stop, opts: { staleMs: 60_000, waitMs: 20_000, pollMs: 5 } });
    // B has read the old lock and asks whether its process is gone: the last thing before it acts.
    // At that moment A takes the lock over, start to end, while B stands still.
    const kill = process.kill.bind(process);
    let interleaved = false;
    vi.spyOn(process, 'kill').mockImplementation((pid, signal) => {
      if (pid === gone && signal === 0 && !interleaved) {
        interleaved = true;
        fs.writeFileSync(go, '');
        for (const until = Date.now() + 20_000; Date.now() < until && !lines().includes(`+${a.pid}`);) pauseSync(5);
      }
      return kill(pid, signal);
    });
    let ran = false;
    const b = withFileLock(file, async () => { ran = true; }, { staleMs: 60_000, waitMs: 1500, pollMs: 5 });
    await expect(b).rejects.toThrow(new RegExp(`Another run is at work.*process ${a.pid}\\b`));
    expect(interleaved).toBe(true);
    expect(ran).toBe(false);
    // A still holds its lock, and ends in the usual way.
    fs.writeFileSync(stop, '');
    expect(await a.done).toEqual({ code: 0, stderr: '' });
    expect(lines()).toEqual([`+${a.pid}`, `-${a.pid}`]);
    expect(fs.readdirSync(dir).sort()).toEqual(['go', 'journal', 'stop']);
  }, 60_000);

  it('G06: of many processes that find one abandoned lock, never more than one holds it at a time', async () => {
    const count = 16;
    await abandon();
    const startAt = Date.now() + 1500; // all of them are up by then, and judge the old lock together
    const all = Array.from({ length: count }, (_, i) => contender({ startAt, holdMs: 1 + (i % 4), opts: { staleMs: 60_000, waitMs: 60_000, pollMs: 1 + (i % 3) } }));
    const ends = await Promise.all(all.map((c) => c.done));
    expect(ends).toEqual(Array(count).fill({ code: 0, stderr: '' }));
    const seen = lines();
    expect(seen).not.toContain('CLASH');
    expect(seen).toHaveLength(2 * count);
    // Each start is followed by the end of the same process: nobody started in between.
    for (let i = 0; i < seen.length; i += 2) expect([seen[i][0], seen[i + 1]]).toEqual(['+', `-${seen[i].slice(1)}`]);
    expect(new Set(seen.filter((l) => l[0] === '+')).size).toBe(count);
    expect(fs.readdirSync(dir)).toEqual(['journal']);
  }, 120_000);
});
