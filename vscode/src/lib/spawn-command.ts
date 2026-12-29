/**
 * How the extension starts a CLI (sfdt, sf, git, npm) without a shell.
 *
 * On Windows, npm installs `sfdt` (and npm-installed `sf`) as a `.cmd` shim,
 * which Node refuses to spawn without a shell. Passing `shell: true` sent the
 * whole argv through cmd.exe unescaped, so an org alias or class name holding
 * `&`, `|` or `>` ran as a second command. Salesforce's own extensions stopped
 * using a shell for the same reason (Extension Pack 67.20.0).
 *
 * This module turns a command and argv into a spawn plan that never sets
 * `shell`:
 *
 *  - POSIX: the command as given.
 *  - Windows, a `.js`/`.cjs`/`.mjs` path (for example `sfdt.cliPath` set to the
 *    CLI's `bin/sfdt.js`): the `node` on PATH with `<path> …args`.
 *  - Windows, an `.exe`/`.com` on PATH: that file, spawned directly.
 *  - Windows, an npm `.cmd` shim: the JavaScript entry point the shim names,
 *    run by the `node.exe` beside the shim when there is one, else the one on PATH.
 *  - Windows, any other `.cmd`/`.bat` (the Salesforce CLI installer's `sf.cmd`):
 *    cmd.exe with every argument in double quotes, and arguments that cmd.exe
 *    could still expand (`"`, `%`, `!`, line breaks) refused.
 *  - Windows, a command that is not on PATH: a path that cannot exist. Windows
 *    would look for the bare name in the workspace folder first.
 *
 * Pure apart from the injected file-system probes, so it is tested with a fake
 * Windows file system on any platform.
 */

import { existsSync, readFileSync } from 'node:fs';
import * as path from 'node:path';

export interface SpawnPlan {
  command: string;
  args: string[];
  /** Always false: no plan runs through a shell. */
  shell: false;
  /** Set only for the cmd.exe plan, whose command line is already quoted. */
  windowsVerbatimArguments?: boolean;
  /** Set only for the cmd.exe plan: the batch file it runs. */
  batchFile?: string;
}

export interface SpawnDeps {
  platform: NodeJS.Platform;
  env: NodeJS.ProcessEnv;
  exists: (file: string) => boolean;
  readFile: (file: string) => string;
}

const defaultDeps = (): SpawnDeps => ({
  platform: process.platform,
  env: process.env,
  exists: (file) => {
    try {
      return existsSync(file);
    } catch {
      return false;
    }
  },
  readFile: (file) => readFileSync(file, 'utf8'),
});

/** An argument cmd.exe would expand or split even inside double quotes. */
const CMD_UNSAFE = /["%!\r\n\0]/;

/** Thrown when an argument cannot be passed to a batch file safely. */
export class UnsafeArgumentError extends Error {
  constructor(arg: string) {
    super(
      `Refusing to pass ${JSON.stringify(arg)} through cmd.exe: it contains a character cmd.exe would expand (" % ! or a line break).`,
    );
    this.name = 'UnsafeArgumentError';
  }
}

function envValue(env: NodeJS.ProcessEnv, name: string): string | undefined {
  const key = Object.keys(env).find((k) => k.toUpperCase() === name);
  return key ? env[key] : undefined;
}

/** Find `command` as given, or in the absolute folders of PATH, trying each PATHEXT extension. */
function whichWindows(command: string, deps: SpawnDeps): string | null {
  const exts = (envValue(deps.env, 'PATHEXT') || '.COM;.EXE;.BAT;.CMD')
    .split(';')
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);
  const hasExt = /\.[^\\/.]+$/.test(command);
  const names = hasExt ? [command] : exts.map((e) => command + e);
  const hasDir = /[\\/]/.test(command) || path.win32.isAbsolute(command);
  const dirs = hasDir ? [''] : (envValue(deps.env, 'PATH') || '')
    .split(';')
    .map((dir) => dir.trim().replace(/^"(.*)"$/, '$1'))
    .filter((dir) => /^(?:[a-z]:[\\/]|[\\/]{2})/i.test(dir));
  for (const dir of dirs) {
    for (const name of names) {
      const candidate = dir ? path.win32.join(dir, name) : name;
      if (deps.exists(candidate)) return candidate;
    }
  }
  return null;
}

/**
 * The JavaScript entry point an npm `.cmd` shim runs, or null. npm's shim
 * names it as `"%dp0%\node_modules\…\bin\x.js"` (older shims: `"%~dp0\…"`).
 */
export function shimEntryPoint(shimPath: string, shimText: string): string | null {
  const m = shimText.match(/"%(?:~dp0|dp0%)\\?([^"%]+?\.[cm]?js)"/i);
  if (!m) return null;
  return path.win32.join(path.win32.dirname(shimPath), m[1]);
}

const NOT_ON_PATH = 'C:\\<not on PATH>';

const findOnPath = (command: string, deps: SpawnDeps): string =>
  whichWindows(command, deps) ?? path.win32.join(NOT_ON_PATH, path.win32.basename(command));

/** Double-quote one argument for cmd.exe; refuse what quotes cannot protect. */
export function quoteForCmd(arg: string): string {
  if (CMD_UNSAFE.test(arg)) throw new UnsafeArgumentError(arg);
  // GUARD(test: vscode/test/spawn-command.test.ts::doubles a trailing backslash so it cannot escape the closing quote): the backslash would escape the closing quote
  return `"${arg.replace(/(\\+)$/, '$1$1')}"`;
}

/**
 * Plan a shell-free spawn of `command` with `args`. Throws
 * UnsafeArgumentError only on the cmd.exe path, when an argument cannot be
 * quoted safely; callers report it like any other spawn failure.
 */
export function planSpawn(command: string, args: string[], overrides: Partial<SpawnDeps> = {}): SpawnPlan {
  const deps: SpawnDeps = { ...defaultDeps(), ...overrides };
  if (deps.platform !== 'win32') return { command, args, shell: false };

  if (/\.[cm]?js$/i.test(command)) return { command: findOnPath('node', deps), args: [command, ...args], shell: false };

  const found = whichWindows(command, deps);
  if (!found) return { command: findOnPath(command, deps), args, shell: false };
  if (/\.(exe|com)$/i.test(found)) return { command: found, args, shell: false };

  if (/\.(cmd|bat)$/i.test(found)) {
    let text = '';
    try {
      text = deps.readFile(found);
    } catch {
    }
    const entry = shimEntryPoint(found, text);
    if (entry && deps.exists(entry)) {
      const localNode = path.win32.join(path.win32.dirname(found), 'node.exe');
      return { command: deps.exists(localNode) ? localNode : findOnPath('node', deps), args: [entry, ...args], shell: false };
    }
    const line = [found, ...args].map(quoteForCmd).join(' ');
    return {
      command: envValue(deps.env, 'COMSPEC') || 'cmd.exe',
      args: ['/d', '/s', '/c', `"${line}"`],
      shell: false,
      windowsVerbatimArguments: true,
      batchFile: found,
    };
  }

  return { command: found, args, shell: false };
}
