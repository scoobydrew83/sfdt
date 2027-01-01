import { describe, it, expect, vi } from 'vitest';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { awayFromTerminalSignals, endShieldedPrograms, startShielded } from '../../src/lib/terminal-shield.js';

const started = (pid = 4242) => {
  let settle;
  const child = new Promise((resolve) => { settle = resolve; });
  child.pid = pid;
  child.kill = vi.fn();
  return { child, settle };
};

const isRunning = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

describe('programs started away from the signals of the terminal', () => {
  it('G21: outside a capture a program is started exactly as it was asked for', () => {
    const start = vi.fn(() => 'child');
    expect(startShielded(start, ['sf', ['org', 'list']])).toBe('child');
    expect(start).toHaveBeenCalledWith('sf', ['org', 'list']);
  });

  it('G21: inside a capture a program gets a process group of its own, also after an await', async () => {
    const start = vi.fn(() => undefined);
    await awayFromTerminalSignals(async () => {
      await Promise.resolve();
      startShielded(start, ['sf', ['apex', 'trace', 'delete'], { timeout: 5 }]);
      startShielded(start, ['sf', { env: {} }]);
      startShielded(start, ['sf']);
    });
    expect(start.mock.calls).toEqual([
      ['sf', ['apex', 'trace', 'delete'], { detached: true, timeout: 5 }],
      ['sf', [], { detached: true, env: {} }],
      ['sf', [], { detached: true }],
    ]);
  });

  it('G21: the command of the user, which asks to stay in the group of the terminal, stays there and is not ended by sfdt', async () => {
    const { child } = started();
    const kill = vi.spyOn(process, 'kill').mockImplementation(() => true);
    try {
      await awayFromTerminalSignals(async () => {
        startShielded(() => child, ['node', ['x.js'], { detached: false }]);
      });
      endShieldedPrograms();
      expect(kill).not.toHaveBeenCalled();
    } finally {
      kill.mockRestore();
    }
  });

  it('G21: on Windows nothing changes: a detached program would open a console window', async () => {
    const start = vi.fn(() => undefined);
    await awayFromTerminalSignals(async () => startShielded(start, ['sf', ['org', 'list']], { platform: 'win32' }));
    expect(start).toHaveBeenCalledWith('sf', ['org', 'list']);
  });

  it('G21: a program that still runs is ended with its whole group, and one that ended is left alone', async () => {
    const one = started(4242);
    const two = started(4343);
    const kill = vi.spyOn(process, 'kill').mockImplementation(() => true);
    try {
      await awayFromTerminalSignals(async () => {
        startShielded(() => one.child, ['sf', ['a']]);
        startShielded(() => two.child, ['sf', ['b']]);
      });
      two.settle();
      await two.child;
      await Promise.resolve();
      endShieldedPrograms();
      expect(kill.mock.calls).toEqual([[-4242, 'SIGTERM']]);
      one.settle();
      await one.child;
    } finally {
      kill.mockRestore();
    }
  });

  it.skipIf(process.platform === 'win32')('G21: a program that still runs when sfdt exits is ended with it', async () => {
    const lib = (name) => JSON.stringify(fileURLToPath(new URL(`../../src/lib/${name}`, import.meta.url)));
    const script = `
      import { execa } from ${lib('exec.js')};
      import { awayFromTerminalSignals } from ${lib('terminal-shield.js')};
      const program = awayFromTerminalSignals(() => execa(process.execPath, ['-e', 'setInterval(() => {}, 1000)']));
      program.catch(() => {});
      console.log(program.pid);
      process.exit(0);
    `;
    const sfdt = spawnSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8' });
    const pid = Number(sfdt.stdout);
    expect(pid, sfdt.stderr).toBeGreaterThan(0);
    try {
      await vi.waitFor(() => expect(isRunning(pid)).toBe(false), { timeout: 10_000, interval: 100 });
    } finally {
      if (isRunning(pid)) process.kill(pid, 'SIGKILL');
    }
  }, 30_000);

  it.each([
    ['a closed terminal, where every write fails with EIO, keeps the 129 of SIGHUP', 'EIO', ['stdout', 'stderr'], 129, 129],
    ['a closed terminal does not turn 0 into 1 when only stderr was written to', 'EIO', ['stderr'], 0, 0],
    ['a stderr that cannot be written, whatever the error, leaves the exit code as it is', 'EPIPE', ['stderr', 'stderr'], 0, 0],
    ['a stdout that cannot be written turns 0 into 1', 'ENOSPC', ['stdout', 'stdout'], 0, 1],
    ['a stdout that cannot be written leaves another exit code as it is', 'EPIPE', ['stdout'], 3, 3],
  ])('G21: a write error does not end the process, and %s', (_, code, streams, exitCode, expected) => {
    const lib = (name) => JSON.stringify(fileURLToPath(new URL(`../../src/lib/${name}`, import.meta.url)));
    const script = `
      import { outliveWriteErrors } from ${lib('terminal-shield.js')};
      const [code, exitCode, ...streams] = process.argv.slice(1);
      outliveWriteErrors();
      for (const name of streams) process[name].emit('error', Object.assign(new Error('write ' + code), { code }));
      process.exitCode = Number(exitCode);
    `;
    const sfdt = spawnSync(process.execPath, ['--input-type=module', '-e', script, code, String(exitCode), ...streams], { encoding: 'utf8' });
    expect(sfdt.stderr).toBe(streams.filter((name) => name === 'stdout').map(() => `sfdt could not write to stdout: write ${code}\n`).join(''));
    expect(sfdt.status).toBe(expected);
  }, 30_000);
});
