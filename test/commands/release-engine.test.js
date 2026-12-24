/**
 * `sfdt release` end to end on a real temporary git repository: the command,
 * the JS release engine and git are real; only the config loader, the
 * terminal and the AI provider are replaced.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { Command } from 'commander';
import path from 'path';
import fs from 'fs-extra';

vi.mock('../../src/lib/config.js', () => ({ loadConfig: vi.fn() }));
vi.mock('../../src/lib/script-runner.js', () => ({ runScript: vi.fn() }));
vi.mock('../../src/lib/ai.js', () => ({
  isAiAvailable: vi.fn().mockResolvedValue(false),
  aiUnavailableMessage: vi.fn().mockReturnValue('AI provider not available'),
  runAiPrompt: vi.fn(),
  providerSupportsAgenticTools: () => true,
}));
vi.mock('inquirer', () => ({ default: { prompt: vi.fn() } }));
vi.mock('../../src/lib/output.js', () => ({
  print: { header: vi.fn(), success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn(), step: vi.fn() },
}));

import { loadConfig } from '../../src/lib/config.js';
import { runScript } from '../../src/lib/script-runner.js';
import inquirer from 'inquirer';
import { print } from '../../src/lib/output.js';
import { registerReleaseCommand } from '../../src/commands/release.js';
import { createGitRepo, gitEnv, writeApexClass } from '../helpers/git-repo.js';

const SRC = 'force-app/main/default';

function run(args) {
  const program = new Command();
  program.exitOverride();
  registerReleaseCommand(program);
  return program.parseAsync(['node', 'sfdt', 'release', ...args]);
}

let repo;
let savedEnv;
let savedTty;

beforeEach(async () => {
  vi.clearAllMocks();
  process.exitCode = undefined;
  savedEnv = { ...process.env };
  Object.assign(process.env, gitEnv());
  // A terminal, whose questions go to the inquirer mock.
  savedTty = process.stdin.isTTY;
  process.stdin.isTTY = true;
  delete process.env.SFDT_NON_INTERACTIVE;

  repo = await createGitRepo('sfdt-release-cmd-');
  await writeApexClass(repo, SRC, 'Alpha');
  repo.commit('release 1.0.0');
  repo.git('tag', 'v1.0.0');

  loadConfig.mockResolvedValue({
    _projectRoot: repo.root,
    manifestDir: 'manifest/release',
    manifestLayout: 'flat',
    defaultSourcePath: SRC,
    sourceApiVersion: '68.0',
    packageDirectories: [{ name: 'force-app', path: 'force-app' }],
    features: { ai: false },
  });
  // The git workflow's first question: commit? No.
  inquirer.prompt.mockResolvedValue({ doCommit: false });
});

afterEach(async () => {
  process.stdin.isTTY = savedTty;
  for (const key of Object.keys(process.env)) if (!(key in savedEnv)) delete process.env[key];
  Object.assign(process.env, savedEnv);
  await repo.cleanup();
});

describe('sfdt release on a real repository', () => {
  it('U051: writes rl-<version> manifests with registry-resolved types, without the bash writer', async () => {
    await writeApexClass(repo, SRC, 'Beta');
    await repo.write(
      `${SRC}/objects/Invoice__c/listViews/Open.listView-meta.xml`,
      '<?xml version="1.0" encoding="UTF-8"?>\n<ListView xmlns="http://soap.sforce.com/2006/04/metadata"><fullName>Open</fullName></ListView>\n',
    );
    await repo.remove(`${SRC}/classes/Alpha.cls`);
    await repo.remove(`${SRC}/classes/Alpha.cls-meta.xml`);
    repo.commit('work');

    await run(['1.1.0']);

    expect(process.exitCode).toBeUndefined();
    expect(print.error).not.toHaveBeenCalled();
    expect(runScript).not.toHaveBeenCalled();

    const dir = path.join(repo.root, 'manifest', 'release');
    expect((await fs.readdir(dir)).sort()).toEqual(['rl-1.1.0-README.md', 'rl-1.1.0-destructiveChanges.xml', 'rl-1.1.0-package.xml']);
    const xml = await fs.readFile(path.join(dir, 'rl-1.1.0-package.xml'), 'utf-8');
    expect(xml).toContain('<members>Beta</members>');
    // ListView was not in the bash suffix table: the script asked y/n and dropped it.
    expect(xml).toContain('<members>Invoice__c.Open</members>\n        <name>ListView</name>');
    expect(await fs.readFile(path.join(dir, 'rl-1.1.0-destructiveChanges.xml'), 'utf-8')).toContain('<members>Alpha</members>');

    // The git workflow staged the generated files and stopped at the declined commit.
    expect(repo.git('diff', '--cached', '--name-only').split('\n').sort()).toEqual([
      'manifest/release/rl-1.1.0-README.md',
      'manifest/release/rl-1.1.0-destructiveChanges.xml',
      'manifest/release/rl-1.1.0-package.xml',
    ]);
    expect(repo.git('tag', '--list')).toBe('v1.0.0');
  });

  it('U053: a changed file with no metadata type fails the release: no question, no files, nothing staged', async () => {
    await writeApexClass(repo, SRC, 'Beta');
    await repo.write(`${SRC}/notes/design.txt`, 'not metadata\n');
    repo.commit('work');

    await run(['1.1.0']);

    expect(process.exitCode).toBe(1);
    expect(print.error).toHaveBeenCalledWith(expect.stringContaining(`${SRC}/notes/design.txt`));
    expect(print.error).toHaveBeenCalledWith(expect.stringContaining('.forceignore'));
    expect(inquirer.prompt).not.toHaveBeenCalled();
    expect(await fs.pathExists(path.join(repo.root, 'manifest'))).toBe(false);
    expect(repo.git('status', '--porcelain')).toBe('');
  });

  it('without a terminal and without a flag it stops before the engine and writes nothing', async () => {
    await writeApexClass(repo, SRC, 'Beta');
    repo.commit('work');
    process.stdin.isTTY = false;

    await run(['1.1.0']);

    expect(process.exitCode).toBe(1);
    expect(print.error).toHaveBeenCalledWith(expect.stringContaining('--no-commit'));
    expect(await fs.pathExists(path.join(repo.root, 'manifest'))).toBe(false);
  });

  it('without a terminal, --no-commit takes the next version and asks nothing', async () => {
    await writeApexClass(repo, SRC, 'Beta');
    repo.commit('work');
    process.stdin.isTTY = false;

    await run(['--no-commit']);

    expect(process.exitCode).toBeUndefined();
    expect(inquirer.prompt).not.toHaveBeenCalled();
    expect((await fs.readdir(path.join(repo.root, 'manifest', 'release'))).sort()).toEqual([
      'rl-1.0.1-README.md',
      'rl-1.0.1-package.xml',
    ]);
    expect(repo.git('diff', '--cached', '--name-only')).toBe('');
  });
});
