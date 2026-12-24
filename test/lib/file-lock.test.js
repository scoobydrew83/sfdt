import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import fsExtra from 'fs-extra';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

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
const leave = (holder, ageMs = 0) => {
  fs.writeFileSync(file, typeof holder === 'string' ? holder : JSON.stringify(holder));
  const t = (Date.now() - ageMs) / 1000;
  fs.utimesSync(file, t, t);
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
    expect(JSON.parse(fs.readFileSync(file, 'utf8')).token).toBe('someone else');
  });

  it('G06: a lock that is a link to nothing ends the wait at its limit, with pauses, and says so', async () => {
    fs.symlinkSync(path.join(dir, 'not-there'), file);
    const tries = vi.spyOn(fsExtra, 'writeFile');
    await expect(withFileLock(file, async () => 'ran', { ...opts, waitMs: 300 })).rejects.toThrow(/\.lock is a link to nothing.*Remove it/);
    expect(tries.mock.calls.length).toBeLessThanOrEqual(40); // 300 ms at one try per 10 ms
    expect(fs.existsSync(path.join(dir, 'not-there'))).toBe(false);
  });

  it('G06: an old lock that cannot be moved away ends the wait at its limit, with pauses, and names the reason', async () => {
    leave({ token: 't', pid: deadPid(), host: os.hostname() });
    const moves = vi.spyOn(fsExtra, 'rename').mockRejectedValue(Object.assign(new Error('EPERM: operation not permitted'), { code: 'EPERM' }));
    await expect(withFileLock(file, async () => 'ran', { ...opts, waitMs: 300 })).rejects.toThrow(/\.lock .*could not be moved away \(EPERM/);
    expect(moves.mock.calls.length).toBeLessThanOrEqual(40);
  });
});
