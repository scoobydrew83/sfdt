/**
 * Check an `sf` argv against the flags the installed Salesforce CLI defines.
 *
 * test/fixtures/sf-2.161.16/command-flags.json is CAPTURED from the installed CLI 2.161.16:
 * `sf commands --json`, reduced to the commands sfdt calls in these tests (id, plugin, flag
 * names, and the allowed values of every flag that has a fixed list). No org is involved.
 *
 * A test that hands `sfArgvProblem` the argv sfdt built gets back the reason the real CLI
 * would refuse it (a flag the command does not have, a value outside the flag's list), or
 * null when the CLI would accept it.
 */

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const FIXTURES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', 'sf-2.161.16');

export const SF_COMMAND_FLAGS = new Map(
  JSON.parse(fs.readFileSync(path.join(FIXTURES, 'command-flags.json'), 'utf8')).map((c) => [c.id, c]),
);

/** The line the installed CLI writes to stderr on every call, --json included (CAPTURED). */
export const SF_STDERR_WARNING = fs
  .readFileSync(path.join(FIXTURES, 'stderr-update-warning.txt'), 'utf8')
  .trimEnd();

/** Read a fixture of the installed CLI as text. */
export function sfFixture(name) {
  return fs.readFileSync(path.join(FIXTURES, name), 'utf8');
}

/**
 * Find the command id an argv names: the longest run of leading words that is a command
 * in the captured list (`['data', 'delete', 'bulk', '--sobject', …]` → `data:delete:bulk`).
 */
export function sfCommandId(args) {
  const words = [];
  for (const a of args) {
    if (a.startsWith('-')) break;
    words.push(a);
  }
  for (let n = words.length; n > 0; n--) {
    const id = words.slice(0, n).join(':');
    if (SF_COMMAND_FLAGS.has(id)) return id;
  }
  return null;
}

/**
 * Why the installed CLI would refuse this argv, or null when it would parse it.
 * Only `--long` flags are checked; sfdt never passes the one-letter forms.
 */
export function sfArgvProblem(args) {
  const id = sfCommandId(args);
  if (!id) return `not a command of the captured CLI: sf ${args.filter((a) => !a.startsWith('-')).slice(0, 3).join(' ')}`;
  const spec = SF_COMMAND_FLAGS.get(id);
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (!a.startsWith('--')) continue;
    const [name, inline] = a.slice(2).split(/=(.*)/s);
    if (!spec.flags.includes(name)) return `sf ${id.replace(/:/g, ' ')} has no --${name} flag`;
    const allowed = spec.options?.[name];
    if (allowed) {
      const value = inline ?? args[i + 1];
      if (!allowed.includes(value)) {
        return `sf ${id.replace(/:/g, ' ')} --${name} accepts ${allowed.join(', ')}, not ${value}`;
      }
    }
  }
  return null;
}
