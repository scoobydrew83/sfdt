/**
 * A plain-data view of a Commander command tree. The command catalog
 * (`generated/commands.json`, written by tools/generate-catalogs.mjs) and the
 * shell completion scripts (`sfdt completion`) are both built from it, so the
 * two cannot describe different commands or flags.
 */

/**
 * @param {import('commander').Command} cmd
 * @param {string[]} [parentPath]
 */
export function walkCommand(cmd, parentPath = []) {
  const cmdPath = [...parentPath, cmd.name()];
  return {
    id: cmdPath.join(' '),
    path: cmdPath,
    description: cmd.description() || '',
    aliases: cmd.aliases(),
    hidden: !!cmd._hidden,
    arguments: cmd.registeredArguments.map((a) => ({
      name: a.name(),
      required: a.required,
      variadic: a.variadic,
      description: a.description || '',
    })),
    options: cmd.options.map((o) => ({
      flags: o.flags,
      name: o.attributeName(),
      required: !!o.mandatory,
      default: o.defaultValue ?? null,
      description: o.description || '',
    })),
    subcommands: cmd.commands.map((sub) => walkCommand(sub, cmdPath)),
  };
}
