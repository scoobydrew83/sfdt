import fs from 'node:fs';
import path from 'node:path';
import { execa as runExeca } from 'execa';

const NOT_ON_PATH = path.join(import.meta.dirname, 'not-on-path');

function envValue(env, name) {
  const key = Object.keys(env ?? {}).find((k) => k.toUpperCase() === name);
  return key && env[key];
}

const isFile = (file) => fs.statSync(file, { throwIfNoEntry: false })?.isFile() ?? false;

/**
 * The program a bare command name stands for. Windows looks in the working directory before PATH, so
 * a `sf.cmd` committed in a project would run instead of the Salesforce CLI. There the name is looked
 * up in the absolute folders of PATH only, and a name found in none of them becomes a path that does
 * not exist. Elsewhere, and for anything that is already a path, the command is returned as it is.
 */
export function toolPath(command, { env, platform = process.platform, exists = isFile } = {}) {
  if (platform !== 'win32' || /[\\/]/.test(command)) return command;
  const setting = (name) => envValue(env, name) ?? envValue(process.env, name) ?? '';
  const split = (text) => text.split(';').map((part) => part.trim().replace(/^"(.*)"$/, '$1')).filter(Boolean);
  const extensions = split(setting('PATHEXT') || '.COM;.EXE;.BAT;.CMD');
  const names = [...(path.win32.extname(command) ? [command] : []), ...extensions.map((ext) => command + ext)];
  const isFixedFolder = (folder) => /^(?:[a-z]:[\\/]|[\\/]{2})/i.test(folder);
  for (const folder of split(setting('PATH')).filter(isFixedFolder)) {
    const found = names.map((name) => path.win32.join(folder, name)).find((file) => exists(file));
    if (found) return found;
  }
  return path.win32.join(NOT_ON_PATH, command);
}

/** `execa`, with the program looked up by `toolPath`. */
export function execa(command, ...rest) {
  const options = Array.isArray(rest[0]) ? rest[1] : rest[0];
  return runExeca(toolPath(command, { env: options?.env }), ...rest);
}

/**
 * Settings every program sfdt starts inherits: git does not take a folder with the files of a bare
 * repository for one (its config can name commands to run), and cmd.exe does not look for programs in
 * the working directory.
 */
export function hardenChildEnvironment(env = process.env) {
  env.NoDefaultCurrentDirectoryInExePath = '1';
  const count = Number.parseInt(env.GIT_CONFIG_COUNT, 10) || 0;
  const last = count - 1;
  if (env[`GIT_CONFIG_KEY_${last}`] === 'safe.bareRepository' && env[`GIT_CONFIG_VALUE_${last}`] === 'explicit') return;
  env[`GIT_CONFIG_KEY_${count}`] = 'safe.bareRepository';
  env[`GIT_CONFIG_VALUE_${count}`] = 'explicit';
  env.GIT_CONFIG_COUNT = String(count + 1);
}
