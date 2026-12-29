import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import os from 'os';
import path from 'path';
import fs from 'fs-extra';
import { execa } from 'execa';
import { Command } from 'commander';

vi.mock('../../src/lib/config.js', () => ({ loadConfig: vi.fn() }));
vi.mock('../../src/lib/non-interactive.js', () => ({ isNonInteractive: () => false }));
vi.mock('inquirer', () => ({ default: { prompt: vi.fn() } }));
vi.mock('../../src/lib/ai.js', () => ({
  isAiAvailable: vi.fn(async () => true),
  aiUnavailableMessage: () => 'AI provider not available',
  runAiPrompt: vi.fn(),
  getConfiguredProvider: (config) => config?.ai?.provider || 'claude',
  providerSupportsAgenticTools: () => true,
}));
vi.mock('../../src/lib/output.js', () => ({
  print: { header: vi.fn(), success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn(), step: vi.fn() },
}));
vi.mock('../../src/lib/release-manifest.js', async (original) => ({
  ...(await original()),
  generateReleaseManifest: vi.fn(async () => ({ status: 'generated', version: '1.1.0', files: {}, additive: {}, destructive: {}, notDeleted: [] })),
}));

import inquirer from 'inquirer';
import { loadConfig } from '../../src/lib/config.js';
import { runAiPrompt } from '../../src/lib/ai.js';
import { print } from '../../src/lib/output.js';
import { registerChangelogCommand } from '../../src/commands/changelog.js';
import { registerManifestCommand } from '../../src/commands/manifest.js';
import { registerPrDescriptionCommand } from '../../src/commands/prDescription.js';
import { registerExplainCommand } from '../../src/commands/explain.js';
import { registerReleaseCommand } from '../../src/commands/release.js';

const PRIVATE = 'private text\n\n## [Unreleased]\n\n- entry\n';
const CHANGELOG = '# Changelog\n\n## [Unreleased]\n\n- entry\n';
let dir;
let project;
let secret;

async function run(...args) {
  const program = new Command();
  program.exitOverride();
  registerChangelogCommand(program);
  registerExplainCommand(program);
  registerManifestCommand(program);
  registerPrDescriptionCommand(program);
  registerReleaseCommand(program);
  await program.parseAsync(['node', 'sfdt', ...args]);
}

async function link(rel, target = secret) {
  const abs = path.join(project, rel);
  await fs.ensureDir(path.dirname(abs));
  await fs.symlink(target, abs);
}

beforeEach(async () => {
  vi.clearAllMocks();
  process.exitCode = undefined;
  dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'sfdt-links-')));
  project = path.join(dir, 'project');
  secret = path.join(dir, 'home', 'deploy-secret.log');
  await fs.outputFile(secret, PRIVATE);
  await fs.ensureDir(project);
  await execa('git', ['init', '-q'], { cwd: project });
  loadConfig.mockResolvedValue({ _projectRoot: project, _configDir: path.join(project, '.sfdt'), features: { ai: true } });
  runAiPrompt.mockResolvedValue({ stdout: '- Added `cmd` helper', stderr: '', exitCode: 0 });
  inquirer.prompt.mockImplementation(async ([question]) => ({
    [question.name]: ['create', 'apply', 'generateNotes'].includes(question.name),
  }));
});

afterEach(async () => {
  process.exitCode = undefined;
  await fs.remove(dir);
});

const secretIsUntouched = async () => expect(await fs.readFile(secret, 'utf8')).toBe(PRIVATE);

describe('files a repository commits as symlinks', () => {
  it('changelog generate does not write through a linked changelog', async () => {
    await link('CHANGELOG.md');
    await run('changelog', 'generate');
    await secretIsUntouched();
    expect(print.error).toHaveBeenCalledWith(expect.stringContaining('resolves outside the project'));
    expect(process.exitCode).toBeTruthy();
  });

  it('changelog generate does not create the target of a dangling link', async () => {
    const target = path.join(dir, 'home', 'new-file');
    await link('CHANGELOG.md', target);
    await run('changelog', 'generate');
    expect(await fs.pathExists(target)).toBe(false);
    expect(process.exitCode).toBeTruthy();
  });

  it('changelog generate still writes a normal changelog', async () => {
    await fs.writeFile(path.join(project, 'CHANGELOG.md'), CHANGELOG);
    await run('changelog', 'generate');
    expect(await fs.readFile(path.join(project, 'CHANGELOG.md'), 'utf8')).toContain('- Added `cmd` helper');
  });

  it.each(['CHANGELOG.md.backup', 'CHANGELOG.md.tmp'])('changelog release does not write through a linked %s', async (name) => {
    await fs.writeFile(path.join(project, 'CHANGELOG.md'), CHANGELOG);
    await link(name);
    await run('changelog', 'release', '1.1.0');
    await secretIsUntouched();
    expect(process.exitCode).toBe(1);
  });

  it('changelog release does not write through a linked changelogs folder', async () => {
    const outside = path.join(dir, 'home', 'core.md');
    await fs.writeFile(outside, CHANGELOG);
    await link('changelogs', path.dirname(outside));
    loadConfig.mockResolvedValue({ _projectRoot: project, packageDirectories: [{ name: 'core', path: 'force-app' }] });
    await run('changelog', 'release', '1.1.0', '--package', 'core');
    expect(await fs.readFile(outside, 'utf8')).toBe(CHANGELOG);
    expect(await fs.readdir(path.dirname(outside))).toEqual(['core.md', 'deploy-secret.log']);
    expect(print.error).toHaveBeenCalledWith(expect.stringContaining('resolves outside the project'));
  });

  it('release does not write AI release notes through a link', async () => {
    await link('release-notes/rl-1.1.0-RELEASE-NOTES.md');
    await run('release', '1.1.0', '--no-commit');
    expect(runAiPrompt).toHaveBeenCalled();
    await secretIsUntouched();
  });

  const commitClassChange = async () => {
    const git = (...args) => execa('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], { cwd: project });
    const classes = path.join(project, 'force-app/main/default/classes');
    for (const name of ['Changed', 'Gone']) {
      await fs.outputFile(path.join(classes, `${name}.cls`), `public class ${name} {}\n`);
      await fs.outputFile(path.join(classes, `${name}.cls-meta.xml`), '<ApexClass/>\n');
    }
    await git('init', '-q');
    await git('add', '-A');
    await git('commit', '-q', '-m', 'base');
    await fs.outputFile(path.join(classes, 'Changed.cls'), 'public class Changed { }\n');
    await fs.remove(path.join(classes, 'Gone.cls'));
    await fs.remove(path.join(classes, 'Gone.cls-meta.xml'));
    await git('add', '-A');
    await git('commit', '-q', '-m', 'change');
  };

  it.each([
    ['manifest/release/preview-package.xml', ['manifest', '--base', 'HEAD~1']],
    ['manifest/release/rl-1.1.0-package.xml', ['manifest', '--base', 'HEAD~1', '--name', '1.1.0']],
    ['out/package.xml', ['manifest', '--base', 'HEAD~1', '--output', 'out/package.xml']],
    ['out/destructive.xml', ['manifest', '--base', 'HEAD~1', '--destructive', 'out/destructive.xml']],
    ['out/pr.md', ['pr-description', '--base', 'HEAD~1', '--output', 'out/pr.md']],
  ])('%s is not written through a link, nor through a linked folder', async (file, args) => {
    await commitClassChange();
    await link(file);
    await run(...args);
    await secretIsUntouched();
    expect(print.error).toHaveBeenCalledWith(expect.stringMatching(/symlinks are not allowed|resolves outside the project/));
    expect(process.exitCode).toBeTruthy();

    const folder = file.split('/')[0];
    const home = path.join(dir, 'empty');
    await fs.remove(path.join(project, folder));
    await fs.ensureDir(home);
    await fs.symlink(home, path.join(project, folder));
    await run(...args);
    expect(await fs.readdir(home)).toEqual([]);

    await fs.remove(path.join(project, folder));
    process.exitCode = undefined;
    await run(...args);
    expect((await fs.lstat(path.join(project, file))).isFile()).toBe(true);
    expect(process.exitCode).toBeFalsy();
  });

  it('explain does not send a linked log to the AI provider', async () => {
    await link('logs/deploy.log');
    await run('explain');
    await run('explain', 'logs/deploy.log');
    expect(runAiPrompt).not.toHaveBeenCalled();
    expect(print.error).toHaveBeenCalledTimes(2);
  });

  it('explain does not accept a linked logs folder as permission to leave the project', async () => {
    await link('logs', path.dirname(secret));
    await run('explain');
    await run('explain', 'logs/deploy-secret.log');
    expect(runAiPrompt).not.toHaveBeenCalled();
    expect(print.error).toHaveBeenCalledWith(expect.stringContaining('resolves outside the project'));
  });

  it('explain reads the log folder the user configured outside the project', async () => {
    loadConfig.mockResolvedValue({ _projectRoot: project, logDir: path.dirname(secret), features: { ai: true } });
    await run('explain');
    expect(runAiPrompt).toHaveBeenCalledWith(expect.stringContaining('private text'), expect.anything());
  });
});
