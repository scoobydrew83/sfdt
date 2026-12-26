import { describe, it, expect, vi } from 'vitest';
import { createCli } from '../src/cli.js';

describe('createCli', () => {
  it('creates a Commander program with correct name', () => {
    const program = createCli();
    expect(program.name()).toBe('sfdt');
  });

  it('has a version set', () => {
    const program = createCli();
    expect(program.version()).toBeDefined();
    expect(program.version()).toMatch(/^\d+\.\d+\.\d+/);
  });

  it('registers exactly the expected commands', () => {
    const program = createCli();
    const commandNames = program.commands.map((cmd) => cmd.name());

    const expected = [
      'init',
      'deploy',
      'release',
      'test',
      'agent-test',
      'apex',
      'pull',
      'quality',
      'record',
      'preflight',
      'rollback',
      'smoke',
      'review',
      'notify',
      'drift',
      'changelog',
      'manifest',
      'explain',
      'pr-description',
      'ui',
      'compare',
      'completion',
      'update',
      'config',
      'ai',
      'scan',
      'dependencies',
      'coverage',
      'audit',
      'monitor',
      'docs',
      'data',
      'scratch',
      'flow',
      'extension',
      'feature-flags',
      'field',
      'events',
      'packages',
      'permissions',
      'automation',
      'ledger',
      'doctor',
      'mcp',
      'skills',
      'ci',
      'pr',
      'retrofit',
      'history',
      'versions',
      'soql',
      'version',
    ];

    expect([...commandNames].sort()).toEqual([...expected].sort());
  });

  it('does not register duplicate commands', () => {
    const program = createCli();
    const commandNames = program.commands.map((cmd) => cmd.name());
    const unique = new Set(commandNames);
    expect(unique.size).toBe(commandNames.length);
  });

  it('version command prints sfdt vX.Y.Z', async () => {
    const program = createCli();
    program.exitOverride();

    const lines = [];
    const spy = vi.spyOn(console, 'log').mockImplementation((...args) => lines.push(args.join(' ')));

    await program.parseAsync(['node', 'sfdt', 'version']);

    spy.mockRestore();
    expect(lines.some((l) => /sfdt v\d+\.\d+\.\d+/.test(l))).toBe(true);
  });
});

describe('cli guards', () => {
  it('prints no banner above --help when stdout is not a terminal', () => {
    const isTTY = process.stdout.isTTY;
    process.stdout.isTTY = false;
    try {
      const program = createCli();
      let out = '';
      program.configureOutput({ writeOut: (s) => { out += s; } });
      program.outputHelp();
      expect(out).toMatch(/^Usage: sfdt/);
    } finally {
      process.stdout.isTTY = isTTY;
    }
  });
});
