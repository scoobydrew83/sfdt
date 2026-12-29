import { describe, it, expect } from 'vitest';
import { planSpawn, shimEntryPoint, quoteForCmd, UnsafeArgumentError } from '../src/lib/spawn-command.js';

/** npm's cmd-shim output for `npm i -g @sfdt/cli` (cmd-shim 6/7). */
const NPM_SHIM = [
  '@ECHO off',
  'GOTO start',
  ':find_dp0',
  'SET dp0=%~dp0',
  'EXIT /b',
  ':start',
  'SETLOCAL',
  'CALL :find_dp0',
  '',
  'IF EXIST "%dp0%\\node.exe" (',
  '  SET "_prog=%dp0%\\node.exe"',
  ') ELSE (',
  '  SET "_prog=node"',
  '  SET PATHEXT=%PATHEXT:;.JS;=;%',
  ')',
  '',
  'endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\node_modules\\@sfdt\\cli\\bin\\sfdt.js" %*',
  '',
].join('\r\n');

const NPM_DIR = 'C:\\Users\\dev\\AppData\\Roaming\\npm';
const NODE = 'C:\\Program Files\\nodejs\\node.exe';
const SHIM = `${NPM_DIR}\\sfdt.cmd`;
const ENTRY = `${NPM_DIR}\\node_modules\\@sfdt\\cli\\bin\\sfdt.js`;

function fakeWindows(files: Record<string, string>, env: NodeJS.ProcessEnv = {}) {
  const lower = new Map(Object.entries(files).map(([k, v]) => [k.toLowerCase(), v]));
  return {
    platform: 'win32' as NodeJS.Platform,
    env: { Path: `C:\\Windows\\System32;C:\\Program Files\\nodejs;${NPM_DIR}`, PATHEXT: '.COM;.EXE;.BAT;.CMD', ComSpec: 'C:\\Windows\\System32\\cmd.exe', ...env },
    exists: (f: string) => lower.has(f.toLowerCase()),
    readFile: (f: string) => {
      const v = lower.get(f.toLowerCase());
      if (v === undefined) throw new Error('ENOENT');
      return v;
    },
  };
}

describe('planSpawn', () => {
  it('U171: runs the npm sfdt.cmd shim as node + the CLI entry point, with no shell', () => {
    const deps = fakeWindows({ [SHIM]: NPM_SHIM, [ENTRY]: '', [NODE]: '' });
    const plan = planSpawn('sfdt', ['test', '--class-names', 'A&calc', '--org', 'dev|x'], deps);
    expect(plan).toEqual({
      command: NODE,
      args: [ENTRY, 'test', '--class-names', 'A&calc', '--org', 'dev|x'],
      shell: false,
    });
  });

  it('U171: prefers the node.exe that sits beside the shim', () => {
    const deps = fakeWindows({ [SHIM]: NPM_SHIM, [ENTRY]: '', [`${NPM_DIR}\\node.exe`]: '' });
    expect(planSpawn('sfdt', ['doctor'], deps).command).toBe(`${NPM_DIR}\\node.exe`);
  });

  it('U171: runs a .js cliPath with node and spawns an .exe directly', () => {
    const deps = fakeWindows({ 'C:\\Program Files\\Git\\cmd\\git.exe': '', [NODE]: '' }, { Path: '"C:\\Program Files\\nodejs";C:\\Program Files\\Git\\cmd' });
    expect(planSpawn('D:\\sfdt\\bin\\sfdt.js', ['ui'], deps)).toEqual({
      command: NODE,
      args: ['D:\\sfdt\\bin\\sfdt.js', 'ui'],
      shell: false,
    });
    expect(planSpawn('git', ['rev-parse', 'HEAD'], deps)).toEqual({
      command: 'C:\\Program Files\\Git\\cmd\\git.exe',
      args: ['rev-parse', 'HEAD'],
      shell: false,
    });
  });

  it('U171: quotes every argument when a batch file is not an npm shim, and refuses what cmd.exe would expand', () => {
    const sfCmd = 'C:\\Program Files\\sf\\bin\\sf.cmd';
    const deps = fakeWindows({ [sfCmd]: '@echo off\r\n"%~dp0..\\client\\bin\\node.exe" "%~dp0..\\client\\bin\\run" %*\r\n' }, {
      Path: 'C:\\Program Files\\sf\\bin',
    });
    const plan = planSpawn('sf', ['org', 'display', '--target-org', 'a&b|c'], deps);
    expect(plan.shell).toBe(false);
    expect(plan.windowsVerbatimArguments).toBe(true);
    expect(plan.command).toBe('C:\\Windows\\System32\\cmd.exe');
    expect(plan.args).toEqual([
      '/d',
      '/s',
      '/c',
      '""C:\\Program Files\\sf\\bin\\sf.cmd" "org" "display" "--target-org" "a&b|c""',
    ]);
    expect(() => planSpawn('sf', ['org', 'display', '--target-org', '%PATH%'], deps)).toThrow(UnsafeArgumentError);
    expect(() => planSpawn('sf', ['--target-org', 'x" & calc & "'], deps)).toThrow(UnsafeArgumentError);
  });

  it('leaves POSIX spawns untouched', () => {
    expect(planSpawn('sfdt', ['audit', '--org', 'a&b'], { platform: 'linux' })).toEqual({
      command: 'sfdt',
      args: ['audit', '--org', 'a&b'],
      shell: false,
    });
  });

  it('never leaves a bare name or a relative PATH folder to Windows, which would look in the workspace folder', () => {
    const planted = { 'node.exe': '', 'sfdt.exe': '', '.\\node.exe': '', 'bin\\node.exe': '', 'bin\\sfdt.exe': '' };
    const deps = fakeWindows({ ...planted, [ENTRY]: '' }, { Path: `.;bin;${NPM_DIR}` });
    expect(planSpawn('sfdt', ['x'], deps)).toEqual({ command: 'C:\\<not on PATH>\\sfdt', args: ['x'], shell: false });
    expect(planSpawn(ENTRY, ['x'], deps).command).toBe('C:\\<not on PATH>\\node');
    expect(planSpawn('sfdt', ['x'], fakeWindows({ ...planted, [SHIM]: NPM_SHIM, [ENTRY]: '' }, { Path: `.;bin;${NPM_DIR}` })).command).toBe('C:\\<not on PATH>\\node');
  });
});

describe('shimEntryPoint / quoteForCmd', () => {
  it('reads both npm shim spellings', () => {
    expect(shimEntryPoint(SHIM, NPM_SHIM)).toBe(ENTRY);
    expect(shimEntryPoint(SHIM, '"%~dp0\\node_modules\\@sfdt\\cli\\bin\\sfdt.js" %*')).toBe(ENTRY);
    expect(shimEntryPoint(SHIM, '@echo off')).toBeNull();
  });

  it('doubles a trailing backslash so it cannot escape the closing quote', () => {
    expect(quoteForCmd('C:\\dir\\')).toBe('"C:\\dir\\\\"');
  });
});
