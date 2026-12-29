import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { EventEmitter } from 'node:events';
import { captureOutput } from '../src/lib/capture.js';

const SF_DIR = 'C:\\tools\\sf\\bin';

/** A Windows where `sf` is a batch file that is not an npm shim: planSpawn can only run it through cmd.exe. */
const windowsBatchSf = {
  platform: 'win32' as NodeJS.Platform,
  env: { Path: `C:\\Windows\\System32;${SF_DIR}`, PATHEXT: '.COM;.EXE;.BAT;.CMD', ComSpec: 'C:\\Windows\\System32\\cmd.exe' },
  exists: (f: string) => f.toLowerCase() === `${SF_DIR}\\sf.cmd`.toLowerCase(),
  readFile: () => '@echo off\r\nnode "%~dp0\\run.js" %*\r\n',
};

/** A child process that prints `stdout` and exits. */
function fakeSpawn(stdout: string, calls: unknown[][]) {
  return ((...args: unknown[]) => {
    calls.push(args);
    const child = new EventEmitter() as EventEmitter & { stdout: EventEmitter; kill: () => void };
    child.stdout = new EventEmitter();
    child.kill = () => {};
    setImmediate(() => {
      child.stdout.emit('data', Buffer.from(stdout));
      child.emit('close', 0);
    });
    return child;
  }) as never;
}

describe('captureOutput', () => {
  it('U171: a planSpawn refusal is reported, not returned as empty output', async () => {
    const refused: string[] = [];
    const calls: unknown[][] = [];
    const out = await captureOutput(
      'sf',
      ['org', 'display', '--json', '--target-org', 'my"org'],
      { onRefused: (message) => refused.push(message) },
      { spawn: fakeSpawn('{}', calls), spawnDeps: windowsBatchSf },
    );
    expect(out).toBe('');
    expect(calls).toHaveLength(0);
    expect(refused).toHaveLength(1);
    expect(refused[0]).toContain(JSON.stringify('my"org'));
    expect(refused[0]).toMatch(/cmd\.exe/);
  });

  it('returns the stdout of a command that runs, and reports nothing', async () => {
    const refused: string[] = [];
    const calls: unknown[][] = [];
    const out = await captureOutput(
      'git',
      ['rev-parse', '--abbrev-ref', 'HEAD'],
      { cwd: '/work', onRefused: (m) => refused.push(m) },
      { spawn: fakeSpawn('main\n', calls), spawnDeps: { platform: 'linux' } },
    );
    expect(out).toBe('main\n');
    expect(refused).toEqual([]);
    expect(calls[0].slice(0, 2)).toEqual(['git', ['rev-parse', '--abbrev-ref', 'HEAD']]);
    expect(calls[0][2]).toMatchObject({ cwd: '/work', shell: false, env: { SF_SKIP_NEW_VERSION_CHECK: 'true' } });
  });

  it('U171: the extension shows the refusal as an error message', () => {
    const source = readFileSync(new URL('../src/extension.ts', import.meta.url), 'utf8');
    expect(source).toMatch(/captureOutput\(cmd, args, \{[^}]*onRefused/);
    expect(source).toMatch(/showErrorMessage\(`SFDT: \$\{message\}`\)/);
  });
});
