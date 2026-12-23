import { print } from '../lib/output.js';
import { completionScript, SHELLS } from '../lib/completion.js';

export function registerCompletionCommand(program) {
  program
    .command('completion [shell]')
    .description('Output shell completion script (bash, zsh, or fish)')
    .addHelpText(
      'after',
      `
Examples:
  # Bash — add to ~/.bashrc:
  source <(sfdt completion bash)

  # Zsh — add to ~/.zshrc:
  source <(sfdt completion zsh)

  # Fish — save to completions dir:
  sfdt completion fish > ~/.config/fish/completions/sfdt.fish`,
    )
    .action((shell, _options, command) => {
      const target = (shell || '').toLowerCase();

      if (!target || !SHELLS.includes(target)) {
        print.error(`Specify a shell: sfdt completion <bash|zsh|fish>`);
        print.info('');
        print.info('Examples:');
        print.step('  source <(sfdt completion bash)');
        print.step('  source <(sfdt completion zsh)');
        print.step('  sfdt completion fish > ~/.config/fish/completions/sfdt.fish');
        process.exitCode = 1;
        return;
      }

      // Generated from the live command tree (root program), the same tree
      // generated/commands.json is written from — never a hand-kept list.
      let root = command;
      while (root.parent) root = root.parent;
      process.stdout.write(completionScript(target, root));
    });
}
