/**
 * Shell completion scripts generated from the sfdt command tree.
 *
 * The tree is read from the running program with the same walker that writes
 * `generated/commands.json` (src/lib/command-tree.js), so completion offers
 * exactly the commands, subcommands and flags the catalog lists. Nothing here
 * is hand-kept: a flag that is removed from a command disappears from
 * completion with it.
 */

import { walkCommand } from './command-tree.js';

/** Positional words a command accepts that Commander does not declare as choices. */
const ARGUMENT_WORDS = {
  completion: ['bash', 'zsh', 'fish'],
};

const LONG_FLAG_RE = /--[A-Za-z0-9][\w-]*/;
const SHORT_FLAG_RE = /(?:^|[\s,|])(-[A-Za-z0-9])(?=[\s,|]|$)/;

/**
 * Flatten a Commander program into completion nodes: one per command path
 * (the root is the empty path), each with the words that may follow it.
 *
 * @param {import('commander').Command} program
 * @returns {Array<{ path: string, subs: Array<{name: string, description: string}>, flags: Array<{long: string, short: string|null, description: string}>, args: string[] }>}
 */
export function completionNodes(program) {
  const flagsOf = (options) =>
    options
      .map((o) => ({
        long: o.flags.match(LONG_FLAG_RE)?.[0] ?? null,
        short: o.flags.match(SHORT_FLAG_RE)?.[1] ?? null,
        description: o.description,
      }))
      .filter((f) => f.long);
  const help = { long: '--help', short: '-h', description: 'Show help' };

  const nodes = [];
  const visit = (node, pathWords) => {
    const subs = node.subcommands
      .filter((s) => !s.hidden)
      .flatMap((s) => [s.path.at(-1), ...s.aliases].map((name) => ({ name, description: s.description })));
    nodes.push({
      path: pathWords.join(' '),
      subs,
      flags: [...flagsOf(node.options).filter((f) => f.long !== '--help'), help],
      args: ARGUMENT_WORDS[pathWords.join(' ')] ?? [],
    });
    for (const sub of node.subcommands) {
      if (!sub.hidden) visit(sub, [...pathWords, sub.path.at(-1)]);
    }
  };

  const root = walkCommand(program);
  // GUARD(test: test/commands/completion.test.js::U187: completion offers the help command, which Commander adds only when it runs): Commander adds the help command lazily, so the tree lacks it
  if (!root.subcommands.some((s) => s.path.at(-1) === 'help')) {
    root.subcommands.push({
      path: [root.path[0], 'help'], description: 'Display help for a command', aliases: [], hidden: false,
      options: [], subcommands: [],
    });
  }
  visit(root, []);
  return nodes;
}

const sq = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;
const oneLine = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
const wordsOf = (n) => [...n.subs.map((s) => s.name), ...n.args, ...n.flags.map((f) => f.long)];

export function generateBash(nodes) {
  const table = nodes.map((n) => `    "${n.path}") _sfdt_words="${wordsOf(n).join(' ')}" ;;`).join('\n');
  return `# sfdt bash completion (generated from the sfdt command tree)
# Add this to your ~/.bashrc or ~/.bash_profile:
#   source <(sfdt completion bash)
# Or save to a file and source it:
#   sfdt completion bash > ~/.sfdt-completion.bash
#   echo 'source ~/.sfdt-completion.bash' >> ~/.bashrc

# Sets _sfdt_words to what may follow a command path; fails for an unknown path.
_sfdt_node() {
  case "$1" in
${table}
    *) return 1 ;;
  esac
  return 0
}

_sfdt_completions() {
  local cur="\${COMP_WORDS[COMP_CWORD]}" node="" next w i
  COMPREPLY=()
  for ((i = 1; i < COMP_CWORD; i++)); do
    w="\${COMP_WORDS[i]}"
    [[ "$w" == -* ]] && continue
    next="\${node:+$node }$w"
    if _sfdt_node "$next"; then node="$next"; fi
  done
  _sfdt_node "$node"
  COMPREPLY=( $(compgen -W "\${_sfdt_words}" -- "$cur") )
  return 0
}

complete -F _sfdt_completions sfdt
`;
}

export function generateZsh(nodes) {
  const entry = (name, description) => sq(`${String(name).replace(/:/g, '\\:')}:${oneLine(description)}`);
  const table = nodes
    .map((n) => {
      const subs = [...n.subs.map((s) => entry(s.name, s.description)), ...n.args.map((a) => entry(a, a))];
      const flags = n.flags.map((f) => entry(f.long, f.description));
      return `    "${n.path}")\n      _sfdt_subs=(${subs.join(' ')})\n      _sfdt_flags=(${flags.join(' ')}) ;;`;
    })
    .join('\n');
  return `#compdef sfdt
# sfdt zsh completion (generated from the sfdt command tree)
# Add this to your ~/.zshrc (after compinit):
#   source <(sfdt completion zsh)
# Or save to a completions directory:
#   sfdt completion zsh > "\${fpath[1]}/_sfdt"

# Sets _sfdt_subs and _sfdt_flags for a command path; fails for an unknown path.
_sfdt_node() {
  case "$1" in
${table}
    *) return 1 ;;
  esac
  return 0
}

_sfdt() {
  local node="" next w i
  local -a _sfdt_subs _sfdt_flags
  for ((i = 2; i < CURRENT; i++)); do
    w="\${words[i]}"
    [[ "$w" == -* ]] && continue
    next="\${node:+$node }$w"
    _sfdt_node "$next" && node="$next"
  done
  _sfdt_node "$node"
  _describe -t commands 'sfdt commands' _sfdt_subs
  _describe -t options 'sfdt options' _sfdt_flags
}

if [[ "\${funcstack[1]}" == "_sfdt" ]]; then
  _sfdt "$@"
else
  compdef _sfdt sfdt
fi
`;
}

export function generateFish(nodes) {
  const fq = (s) => `'${String(s).replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
  const known = nodes.filter((n) => n.path).map((n) => fq(n.path)).join(' ');
  const lines = [];
  for (const n of nodes) {
    const at = `-n '__sfdt_at "${n.path}"'`;
    for (const s of n.subs) lines.push(`complete -c sfdt ${at} -a ${s.name} -d ${fq(oneLine(s.description))}`);
    for (const a of n.args) lines.push(`complete -c sfdt ${at} -a ${a}`);
    for (const f of n.flags) {
      if (f.long === '--help') continue;
      const short = f.short ? ` -s ${f.short.slice(1)}` : '';
      lines.push(`complete -c sfdt ${at}${short} -l ${f.long.slice(2)} -d ${fq(oneLine(f.description))}`);
    }
  }
  return `# sfdt fish completion (generated from the sfdt command tree)
# Add this to your fish config:
#   sfdt completion fish > ~/.config/fish/completions/sfdt.fish
# Or source it directly:
#   sfdt completion fish | source

# Disable default file completions for sfdt
complete -c sfdt -f

set -g __sfdt_nodes ${known}

# The deepest known command path on the command line so far.
function __sfdt_node
  set -l tokens (commandline -opc)
  set -e tokens[1]
  set -l node ''
  for t in $tokens
    string match -q -- '-*' $t; and continue
    set -l next (string trim -- "$node $t")
    if contains -- $next $__sfdt_nodes
      set node $next
    end
  end
  echo $node
end

function __sfdt_at
  set -l node (__sfdt_node)
  test "$node" = "$argv[1]"
end

${lines.join('\n')}

# Global flags (available for all subcommands)
complete -c sfdt -s h -l help -d 'Show help'
`;
}

const GENERATORS = { bash: generateBash, zsh: generateZsh, fish: generateFish };

export const SHELLS = Object.keys(GENERATORS);

/**
 * @param {'bash'|'zsh'|'fish'} shell
 * @param {import('commander').Command} program - the root program
 */
export function completionScript(shell, program) {
  return GENERATORS[shell](completionNodes(program));
}
