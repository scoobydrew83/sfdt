import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { spawnSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import { Command } from 'commander';
import { registerCompletionCommand } from '../../src/commands/completion.js';
import { createCli } from '../../src/cli.js';

vi.mock('../../src/lib/output.js', async (importActual) => ({
  ...(await importActual()),
  print: {
    error: vi.fn(),
    info: vi.fn(),
    step: vi.fn(),
    success: vi.fn(),
    warning: vi.fn(),
    header: vi.fn(),
  },
}));

import { print } from '../../src/lib/output.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const CATALOG = JSON.parse(fs.readFileSync(path.join(ROOT, 'generated', 'commands.json'), 'utf8'));

/** The full sfdt command tree, as `sfdt` itself builds it. */
function createProgram() {
  const program = createCli();
  program.exitOverride();
  return program;
}

/** Every visible catalog node with its path, subcommand names and long flags. */
function catalogNodes() {
  const out = [];
  const walk = (n) => {
    if (n.hidden) return;
    out.push({
      path: n.path.join(' '),
      subs: n.subcommands.filter((s) => !s.hidden).map((s) => s.path.at(-1)),
      flags: n.options.map((o) => o.flags.match(/--[A-Za-z0-9][\w-]*/)?.[0]).filter(Boolean),
    });
    n.subcommands.forEach(walk);
  };
  CATALOG.commands.forEach(walk);
  return out;
}

describe('completion command', () => {
  let stdoutWrite;
  let captured;

  beforeEach(() => {
    vi.clearAllMocks();
    process.exitCode = undefined;
    captured = '';
    stdoutWrite = vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
      captured += chunk;
      return true;
    });
  });

  afterEach(() => {
    stdoutWrite.mockRestore();
  });

  async function script(shell) {
    captured = '';
    await createProgram().parseAsync(['node', 'sfdt', 'completion', shell]);
    return captured;
  }

  it('U187: bash completion offers every command, subcommand and flag in generated/commands.json, at its own level', async () => {
    const bash = await script('bash');
    const table = new Map(
      [...bash.matchAll(/^\s+"([^"]*)"\) _sfdt_words="([^"]*)" ;;$/gm)].map((m) => [m[1], m[2].split(' ')]),
    );
    const nodes = catalogNodes();
    expect(nodes.length).toBeGreaterThan(100);
    for (const top of CATALOG.commands.filter((c) => !c.hidden)) {
      expect(table.get(''), `top-level ${top.id}`).toContain(top.id);
    }
    for (const node of nodes) {
      const words = table.get(node.path);
      expect(words, `no completion entry for "sfdt ${node.path}"`).toBeDefined();
      for (const sub of node.subs) expect(words, `sfdt ${node.path} → ${sub}`).toContain(sub);
      for (const flag of node.flags) expect(words, `sfdt ${node.path} ${flag}`).toContain(flag);
    }
  });

  it('U187: completion offers the help command, which Commander adds only when it runs', async () => {
    const top = (await script('bash')).match(/^\s+""\) _sfdt_words="([^"]*)" ;;$/m)[1].split(' ');
    expect(top).toContain('help');
  });

  it('U187: zsh and fish completion cover the same nodes as the catalog', async () => {
    const zsh = await script('zsh');
    const fish = await script('fish');
    for (const node of catalogNodes()) {
      expect(zsh, `zsh: sfdt ${node.path}`).toContain(`"${node.path}")`);
      expect(fish, `fish: sfdt ${node.path}`).toContain(`'${node.path}'`);
      for (const flag of node.flags) {
        const line = `complete -c sfdt -n '__sfdt_at "${node.path}"'`;
        expect(
          fish.split('\n').some((l) => l.startsWith(line) && l.includes(` -l ${flag.slice(2)} `)),
          `fish: sfdt ${node.path} ${flag}`,
        ).toBe(true);
      }
    }
  });

  it.skipIf(spawnSync('bash', ['--version']).status !== 0)(
    'U187: the bash script completes nested subcommands and their flags when sourced in bash',
    async () => {
      const bash = await script('bash');
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sfdt-compl-'));
      const file = path.join(dir, 'sfdt.bash');
      fs.writeFileSync(file, bash);
      const complete = (...words) => {
        const quoted = words.map((w) => `'${w}'`).join(' ');
        const res = spawnSync(
          'bash',
          ['-c', `source "${file}"; COMP_WORDS=(sfdt ${quoted}); COMP_CWORD=${words.length}; _sfdt_completions; echo "\${COMPREPLY[*]}"`],
          { encoding: 'utf8' },
        );
        return res.stdout.trim().split(/\s+/);
      };
      try {
        expect(complete('au')).toContain('audit');
        expect(complete('apex', 'trace', 'st')).toEqual(expect.arrayContaining(['start', 'stop']));
        expect(complete('apex', 'trace', 'start', '--org', 'myorg', '--u')).toContain('--user');
        expect(complete('record', 'edit', '--sk')).toContain('--skip-assignment-rules');
        expect(complete('completion', '')).toEqual(expect.arrayContaining(['bash', 'zsh', 'fish']));
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    },
  );

  it('generates bash completion script', async () => {
    const out = await script('bash');
    expect(out).toContain('_sfdt_completions');
    expect(out).toContain('complete -F _sfdt_completions sfdt');
    expect(out).toContain('deploy');
    expect(out).toContain('--dry-run');
  });

  it('generates zsh completion script', async () => {
    const out = await script('zsh');
    expect(out).toContain('#compdef sfdt');
    expect(out).toContain('_sfdt_node');
    expect(out).toContain('compdef _sfdt sfdt');
  });

  it('generates fish completion script', async () => {
    const out = await script('fish');
    expect(out).toContain('sfdt fish completion');
    expect(out).toContain('complete -c sfdt');
    expect(out).toContain('function __sfdt_node');
  });

  it('zsh script includes command descriptions', async () => {
    const out = await script('zsh');
    expect(out).toContain('Deploy to a Salesforce org');
  });

  it('works on a program that registers only the completion command', async () => {
    const program = new Command();
    program.exitOverride();
    registerCompletionCommand(program);
    captured = '';
    await program.parseAsync(['node', 'sfdt', 'completion', 'bash']);
    expect(captured).toContain('"completion") _sfdt_words="bash zsh fish --help" ;;');
  });

  it('prints error and sets exitCode 1 when no shell specified', async () => {
    await createProgram().parseAsync(['node', 'sfdt', 'completion']);

    expect(print.error).toHaveBeenCalledWith(expect.stringContaining('bash|zsh|fish'));
    expect(process.exitCode).toBe(1);
  });

  it('prints error for unknown shell', async () => {
    await createProgram().parseAsync(['node', 'sfdt', 'completion', 'powershell']);

    expect(print.error).toHaveBeenCalledWith(expect.stringContaining('bash|zsh|fish'));
    expect(process.exitCode).toBe(1);
  });

  it('is case-insensitive for shell argument', async () => {
    const out = await script('BASH');
    expect(out).toContain('_sfdt_completions');
  });
});
