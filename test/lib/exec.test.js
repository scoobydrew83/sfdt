import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { execa, hardenChildEnvironment, launchArgs, toolPath } from '../../src/lib/exec.js';

describe('toolPath on Windows', () => {
  const env = { Path: '.;relative;;"C:\\Program Files\\sf";C:\\npm', PATHEXT: '.EXE;.CMD' };
  const find = (command, files, more = {}) =>
    toolPath(command, { env: { ...env, ...more }, platform: 'win32', exists: (file) => files.includes(file) });

  it('takes a program from the absolute folders of PATH only', () => {
    expect(find('sf', ['sf.CMD', '.\\sf.CMD', 'relative\\sf.EXE', 'C:\\npm\\sf', 'C:\\npm\\sf.CMD'])).toBe('C:\\npm\\sf.CMD');
    expect(find('sf', ['C:\\Program Files\\sf\\sf.CMD', 'C:\\npm\\sf.EXE'])).toBe('C:\\Program Files\\sf\\sf.CMD');
    expect(find('git.exe', ['C:\\npm\\git.exe'])).toBe('C:\\npm\\git.exe');
  });

  it('never falls back to the bare name, which Windows looks up in the working directory', () => {
    expect(find('sf', ['sf.CMD', '.\\sf.CMD'])).toMatch(/not-on-path\\sf$/);
  });

  it('starts a shell script with the bash of PATH', () => {
    const options = { env };
    const launch = (args, platform = 'win32') => launchArgs(args, { platform, exists: (file) => ['bash.EXE', 'C:\\npm\\bash.EXE', 'C:\\npm\\sf.CMD'].includes(file) });
    expect(launch(['C:\\sfdt\\a.sh', ['x'], options])).toEqual(['C:\\npm\\bash.EXE', ['C:\\sfdt\\a.sh', 'x'], options]);
    expect(launch(['C:\\sfdt\\a.sh', options])).toEqual(['C:\\npm\\bash.EXE', ['C:\\sfdt\\a.sh'], options]);
    expect(launch(['sf', ['org'], options])).toEqual(['C:\\npm\\sf.CMD', ['org'], options]);
    expect(launch(['/sfdt/a.sh', ['x'], options], 'linux')).toEqual(['/sfdt/a.sh', ['x'], options]);
  });

  it('leaves a path alone, and every command on other systems', () => {
    expect(find('C:\\x\\node.exe', [])).toBe('C:\\x\\node.exe');
    expect(toolPath('sf', { platform: 'darwin' })).toBe('sf');
  });
});

describe('hardenChildEnvironment', () => {
  let dir;
  afterEach(() => dir && fs.rmSync(dir, { recursive: true, force: true }));

  it('keeps the git settings that are there and adds its own once', () => {
    const env = { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'a.b', GIT_CONFIG_VALUE_0: 'c' };
    hardenChildEnvironment(env);
    hardenChildEnvironment(env);
    expect(env).toEqual({
      NoDefaultCurrentDirectoryInExePath: '1',
      SF_SKIP_NEW_VERSION_CHECK: 'true',
      GIT_CONFIG_COUNT: '2',
      GIT_CONFIG_KEY_0: 'a.b',
      GIT_CONFIG_VALUE_0: 'c',
      GIT_CONFIG_KEY_1: 'safe.bareRepository',
      GIT_CONFIG_VALUE_1: 'explicit',
    });
  });

  it('git does not run a command named in a repository planted in the project folder', async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sfdt-planted-'));
    const marker = path.join(dir, 'marker');
    for (const folder of ['objects', 'refs']) fs.mkdirSync(path.join(dir, folder));
    fs.writeFileSync(path.join(dir, 'HEAD'), 'ref: refs/heads/main\n');
    fs.writeFileSync(path.join(dir, 'config'), `[core]\n\trepositoryformatversion = 0\n\tworktree = .\n\tfsmonitor = "touch '${marker}'; false"\n`);
    const clean = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')));
    const status = (env) => execa('git', ['status'], { cwd: dir, env, extendEnv: false, reject: false });
    const version = execFileSync('git', ['--version'], { encoding: 'utf8' }).match(/(\d+)\.(\d+)/).slice(1).map(Number);
    if (version[0] === 2 && version[1] < 38) return;
    await status(clean);
    expect(fs.existsSync(marker)).toBe(true);
    fs.rmSync(marker);
    hardenChildEnvironment(clean);
    expect((await status(clean)).exitCode).not.toBe(0);
    expect(fs.existsSync(marker)).toBe(false);
  });

  it('the native messaging host sets it before it reads a message', () => {
    const host = fs.readFileSync(new URL('../../host/src/index.js', import.meta.url), 'utf8');
    expect(host).toMatch(/if \(invokedDirectly\) \{\n {2}hardenChildEnvironment\(\);\n {2}main\(\)/);
  });

  it('the CLI sets it before it starts anything', () => {
    const bin = fs.readFileSync(new URL('../../bin/sfdt.js', import.meta.url), 'utf8');
    expect(bin.indexOf('hardenChildEnvironment();')).toBeGreaterThan(-1);
    expect(bin.indexOf('hardenChildEnvironment();')).toBeLessThan(bin.indexOf('createCli();'));
  });
});
