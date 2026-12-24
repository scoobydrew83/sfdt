import { describe, it, expect, vi, beforeEach, afterAll } from 'vitest';
import { Command } from 'commander';

vi.mock('../../src/lib/config.js', () => ({
  loadConfig: vi.fn(),
}));

vi.mock('../../src/lib/script-runner.js', () => ({
  runScript: vi.fn(),
}));

// The release engine and its terminal prompts have their own suites
// (test/lib/release-manifest*.test.js, test/commands/release-engine.test.js);
// here the command's wiring around them is under test.
vi.mock('../../src/lib/release-manifest.js', () => ({
  generateReleaseManifest: vi.fn(),
}));

vi.mock('../../src/lib/release-prompts.js', () => ({
  createReleasePrompts: vi.fn(),
  createUnattendedReleaseAnswers: vi.fn(),
}));

vi.mock('../../src/lib/ai.js', () => ({
  isAiAvailable: vi.fn(), aiUnavailableMessage: vi.fn().mockReturnValue("AI provider not available"),
  runAiPrompt: vi.fn(),
  providerSupportsAgenticTools: () => true,
}));

vi.mock('inquirer', () => ({
  default: { prompt: vi.fn() },
}));

vi.mock('fs-extra', () => ({
  default: {
    ensureDir: vi.fn(),
    pathExists: vi.fn().mockResolvedValue(false),
    // The command now persists the notes itself instead of granting the model Write.
    writeFile: vi.fn().mockResolvedValue(undefined),
  },
}));

vi.mock('execa', () => ({
  execa: vi.fn().mockResolvedValue({ exitCode: 0, stdout: '' }),
}));

vi.mock('../../src/lib/output.js', () => ({
  print: {
    header: vi.fn(),
    success: vi.fn(),
    error: vi.fn(),
    warning: vi.fn(),
    info: vi.fn(),
    step: vi.fn(),
  },
}));

import { loadConfig } from '../../src/lib/config.js';
import { runScript } from '../../src/lib/script-runner.js';
import { generateReleaseManifest } from '../../src/lib/release-manifest.js';
import { createReleasePrompts, createUnattendedReleaseAnswers } from '../../src/lib/release-prompts.js';
import { isAiAvailable, runAiPrompt } from '../../src/lib/ai.js';
import inquirer from 'inquirer';
import { execa } from 'execa';
import { print } from '../../src/lib/output.js';
import { registerReleaseCommand } from '../../src/commands/release.js';

function createProgram() {
  const program = new Command();
  program.exitOverride();
  registerReleaseCommand(program);
  return program;
}

// Helper: mock prompt responses for the full git workflow
// generateNotes prompt (if AI available), then doCommit, doTag, proceedToDeploy, doPush
function mockPromptFlow({
  generateNotes,
  doCommit = false,
  doTag = false,
  proceedToDeploy = false,
  doPush = false,
} = {}) {
  const responses = [];
  if (generateNotes !== undefined) {
    responses.push({ generateNotes });
  }
  responses.push({ doCommit });
  if (doCommit) {
    responses.push({ doTag });
    responses.push({ proceedToDeploy });
    if (doTag) {
      responses.push({ doPush });
    }
  }
  let mock = inquirer.prompt;
  for (const response of responses) {
    mock = mock.mockResolvedValueOnce(response);
  }
}

const stdinWasTTY = process.stdin.isTTY;
const nonInteractiveWas = process.env.SFDT_NON_INTERACTIVE;
afterAll(() => {
  process.stdin.isTTY = stdinWasTTY;
  if (nonInteractiveWas === undefined) delete process.env.SFDT_NON_INTERACTIVE;
  else process.env.SFDT_NON_INTERACTIVE = nonInteractiveWas;
});

// What the engine is handed: the questions of a terminal, or the fixed answers.
const terminalPrompts = { askVersion: () => {} };
const unattendedAnswers = { askVersion: () => {} };

beforeEach(() => {
  vi.resetAllMocks();
  process.stdin.isTTY = true;
  delete process.env.SFDT_NON_INTERACTIVE;
  process.exitCode = undefined;
  // Default: the engine generates the version it was given (1.0.0 when it had
  // to work one out), the command runs at a terminal, git status returns no staged files
  generateReleaseManifest.mockImplementation(async (_config, options) => ({
    status: 'generated',
    version: options.version ?? '1.0.0',
  }));
  createReleasePrompts.mockReturnValue(terminalPrompts);
  createUnattendedReleaseAnswers.mockReturnValue(unattendedAnswers);
  runScript.mockResolvedValue({ exitCode: 0, stdout: '' });
  execa.mockResolvedValue({ exitCode: 0, stdout: '' });
  loadConfig.mockResolvedValue({
    _projectRoot: '/project',
    defaultOrg: 'dev',
    features: { ai: true },
  });
});

describe('release command', () => {
  it('U051: generates through the JS release engine and never runs the bash writer', async () => {
    isAiAvailable.mockResolvedValue(false);
    mockPromptFlow();
    const config = { _projectRoot: '/project', defaultOrg: 'dev', features: { ai: true } };
    loadConfig.mockResolvedValue(config);

    await createProgram().parseAsync(['node', 'sfdt', 'release']);

    expect(generateReleaseManifest).toHaveBeenCalledOnce();
    expect(generateReleaseManifest).toHaveBeenCalledWith(config, {
      version: undefined,
      packageTarget: 'all',
      changelogFile: 'CHANGELOG.md',
      prompts: terminalPrompts,
      log: print,
    });
    expect(runScript).not.toHaveBeenCalled();
    expect(print.success).toHaveBeenCalledWith('Release manifest generated.');
  });

  it('U051: passes the version argument, the package and its changelog to the engine', async () => {
    isAiAvailable.mockResolvedValue(false);
    mockPromptFlow();
    loadConfig.mockResolvedValue({
      _projectRoot: '/project',
      features: { ai: false },
      packageDirectories: [{ name: 'marketing', path: 'packages/marketing' }],
    });

    await createProgram().parseAsync(['node', 'sfdt', 'release', '2.0.0', '--package', 'marketing']);

    expect(generateReleaseManifest).toHaveBeenCalledWith(
      expect.any(Object),
      expect.objectContaining({ version: '2.0.0', packageTarget: 'marketing', changelogFile: 'changelogs/marketing.md' }),
    );
  });

  it('U051: at a terminal the engine gets the prompts; a run that cannot ask gets the fixed answers', async () => {
    isAiAvailable.mockResolvedValue(false);
    mockPromptFlow();

    await createProgram().parseAsync(['node', 'sfdt', 'release']);
    expect(generateReleaseManifest.mock.calls[0][1].prompts).toBe(terminalPrompts);

    process.stdin.isTTY = false;
    await createProgram().parseAsync(['node', 'sfdt', 'release', '--no-commit']);
    expect(generateReleaseManifest.mock.calls[1][1].prompts).toBe(unattendedAnswers);
    expect(process.exitCode).toBeUndefined();
  });

  it('U051: the version the engine resolved names the release notes and the tag', async () => {
    isAiAvailable.mockResolvedValue(false);
    generateReleaseManifest.mockResolvedValue({ status: 'generated', version: '3.4.5' });
    execa.mockImplementation((cmd, args) =>
      Promise.resolve({ exitCode: 0, stdout: cmd === 'git' && args[0] === 'status' ? 'A  manifest/release/rl-3.4.5-package.xml' : '' }),
    );
    mockPromptFlow({ doCommit: true, doTag: true });

    await createProgram().parseAsync(['node', 'sfdt', 'release']);

    expect(execa).toHaveBeenCalledWith('git', ['add', '-f', 'manifest/release/rl-3.4.5-*'], expect.any(Object));
    expect(execa).toHaveBeenCalledWith('git', ['tag', '-a', 'v3.4.5', '-m', 'Release 3.4.5'], expect.any(Object));
  });

  it('U051: a cancelled release stops before the git workflow', async () => {
    generateReleaseManifest.mockResolvedValue({ status: 'cancelled', version: '1.0.0' });

    await createProgram().parseAsync(['node', 'sfdt', 'release', '1.0.0']);

    expect(print.info).toHaveBeenCalledWith('No release generated.');
    expect(inquirer.prompt).not.toHaveBeenCalled();
    expect(execa).not.toHaveBeenCalled();
    expect(process.exitCode).toBeUndefined();
  });

  it('U053: files with no metadata type fail the command, and nothing is staged or committed', async () => {
    const unmapped = Object.assign(new Error('1 changed file could not be mapped to a metadata type'), {
      code: 'UNMAPPED_FILES',
      files: ['force-app/main/default/notes/design.txt'],
    });
    generateReleaseManifest.mockRejectedValue(unmapped);

    await createProgram().parseAsync(['node', 'sfdt', 'release', '1.0.0']);

    expect(print.error).toHaveBeenCalledWith(expect.stringContaining('could not be mapped to a metadata type'));
    expect(process.exitCode).toBe(1);
    expect(inquirer.prompt).not.toHaveBeenCalled();
    expect(execa).not.toHaveBeenCalled();
  });

  it('offers AI release notes when AI available', async () => {
    isAiAvailable.mockResolvedValue(true);
    runAiPrompt.mockResolvedValue({ stdout: 'notes', exitCode: 0 });
    mockPromptFlow({ generateNotes: true });

    await createProgram().parseAsync(['node', 'sfdt', 'release', '1.0.0']);

    expect(runAiPrompt).toHaveBeenCalledWith(
      expect.stringContaining('release notes'),
      // Captured, not streamed: the notes come back on stdout so this command writes the
      // file. The model is no longer granted Write. (sfdt-private#23, H-3)
      expect.objectContaining({
        aiEnabled: true,
        interactive: false,
        // The security property itself: asserting only on "interactive" would pass
        // unchanged if someone put 'Write' back. (sfdt-private#23, H-3)
        allowedTools: expect.not.arrayContaining(['Write', 'Edit']),
      }),
    );
  });

  it('skips AI notes when user declines', async () => {
    isAiAvailable.mockResolvedValue(true);
    mockPromptFlow({ generateNotes: false });

    await createProgram().parseAsync(['node', 'sfdt', 'release']);

    expect(runAiPrompt).not.toHaveBeenCalled();
  });

  it('sets exitCode 1 on failure', async () => {
    generateReleaseManifest.mockRejectedValue(new Error('release failed'));

    await createProgram().parseAsync(['node', 'sfdt', 'release']);

    expect(print.error).toHaveBeenCalledWith(expect.stringContaining('release failed'));
    expect(process.exitCode).toBe(1);
  });

  it('stages release notes and CHANGELOG in git workflow', async () => {
    const fse = (await import('fs-extra')).default;
    fse.pathExists.mockResolvedValue(true); // release notes file exists
    isAiAvailable.mockResolvedValue(false);
    // CHANGELOG has changes (exitCode 1 = diff detected)
    execa
      .mockResolvedValueOnce({ exitCode: 0, stdout: '' }) // git add manifests (flat)
      .mockResolvedValueOnce({ exitCode: 0, stdout: '' }) // git add manifests (subpath)
      .mockResolvedValueOnce({ exitCode: 1, stdout: '' }) // git diff CHANGELOG (modified)
      .mockResolvedValueOnce({ exitCode: 0, stdout: '' }) // git add CHANGELOG
      .mockResolvedValueOnce({ exitCode: 0, stdout: '' }) // git add release notes
      .mockResolvedValueOnce({
        exitCode: 0,
        stdout:
          'A  release-notes/rl-1.0.0-RELEASE-NOTES.md\nA  manifest/release/rl-1.0.0-package.xml\nM  CHANGELOG.md',
      }); // git status

    mockPromptFlow({ doCommit: true, doTag: false });

    await createProgram().parseAsync(['node', 'sfdt', 'release', '1.0.0']);

    // Verify CHANGELOG was staged
    const addCalls = execa.mock.calls.filter(
      (c) => c[0] === 'git' && c[1][0] === 'add' && c[1].includes('CHANGELOG.md'),
    );
    expect(addCalls.length).toBe(1);
  });

  it('runs deployment script when user confirms deploy', async () => {
    isAiAvailable.mockResolvedValue(false);
    execa.mockImplementation((cmd, args) => {
      if (cmd === 'git' && args[0] === 'status') {
        return Promise.resolve({ exitCode: 0, stdout: 'A  manifest/release/rl-1.0.0-package.xml' });
      }
      return Promise.resolve({ exitCode: 0, stdout: '' });
    });

    mockPromptFlow({ doCommit: true, doTag: false, proceedToDeploy: true });

    await createProgram().parseAsync(['node', 'sfdt', 'release', '1.0.0']);

    expect(runScript).toHaveBeenCalledWith(
      'core/deployment-assistant.sh',
      expect.any(Object),
      expect.any(Object),
    );
    expect(print.success).toHaveBeenCalledWith('Deployment completed successfully.');
  });

  it('pushes tag to remote when user confirms push', async () => {
    isAiAvailable.mockResolvedValue(false);
    execa.mockImplementation((cmd, args) => {
      if (cmd === 'git' && args[0] === 'status') {
        return Promise.resolve({ exitCode: 0, stdout: 'A  manifest/release/rl-1.0.0-package.xml' });
      }
      return Promise.resolve({ exitCode: 0, stdout: '' });
    });

    mockPromptFlow({ doCommit: true, doTag: true, proceedToDeploy: false, doPush: true });

    await createProgram().parseAsync(['node', 'sfdt', 'release', '1.0.0']);

    const pushCall = execa.mock.calls.find(
      (c) => c[0] === 'git' && c[1][0] === 'push' && c[1].includes('v1.0.0'),
    );
    expect(pushCall).toBeDefined();
    expect(print.success).toHaveBeenCalledWith('Tag pushed to remote');
  });

  it('rejects an invalid release name', async () => {
    await createProgram().parseAsync(['node', 'sfdt', 'release', '--name', 'bad name!']);

    expect(print.error).toHaveBeenCalledWith(expect.stringContaining('letters, numbers'));
    expect(process.exitCode).toBe(1);
    expect(generateReleaseManifest).not.toHaveBeenCalled();
  });

  it('rejects an unknown package target', async () => {
    loadConfig.mockResolvedValue({
      _projectRoot: '/project',
      features: { ai: false },
      packageDirectories: [{ name: 'marketing' }],
    });

    await createProgram().parseAsync(['node', 'sfdt', 'release', '--package', 'nope']);

    expect(print.error).toHaveBeenCalledWith(
      expect.stringContaining('Unknown package "nope". Valid options: all, marketing'),
    );
    expect(process.exitCode).toBe(1);
    expect(generateReleaseManifest).not.toHaveBeenCalled();
  });

  it('resolves --name today to an ISO date and passes it to the engine', async () => {
    isAiAvailable.mockResolvedValue(false);
    mockPromptFlow();
    const today = new Date().toISOString().slice(0, 10);

    await createProgram().parseAsync(['node', 'sfdt', 'release', '--name', 'today']);

    expect(generateReleaseManifest).toHaveBeenCalledWith(
      expect.any(Object),
      expect.objectContaining({ version: today }),
    );
  });

  it('aborts the git workflow when commit is declined', async () => {
    isAiAvailable.mockResolvedValue(false);
    execa.mockImplementation((cmd, args) => {
      if (cmd === 'git' && args[0] === 'status') {
        return Promise.resolve({ exitCode: 0, stdout: 'A  manifest/release/rl-1.0.0-package.xml' });
      }
      return Promise.resolve({ exitCode: 0, stdout: '' });
    });
    mockPromptFlow({ doCommit: false });

    await createProgram().parseAsync(['node', 'sfdt', 'release', '1.0.0']);

    expect(print.warning).toHaveBeenCalledWith('Changes not committed');
    const commitCall = execa.mock.calls.find((c) => c[0] === 'git' && c[1][0] === 'commit');
    expect(commitCall).toBeUndefined();
  });

  it('confirms release notes saved when the file exists after generation', async () => {
    const fse = (await import('fs-extra')).default;
    fse.pathExists.mockResolvedValue(true);
    isAiAvailable.mockResolvedValue(true);
    runAiPrompt.mockResolvedValue({ stdout: 'notes', exitCode: 0 });
    mockPromptFlow({ generateNotes: true });

    await createProgram().parseAsync(['node', 'sfdt', 'release', '1.0.0']);

    expect(print.success).toHaveBeenCalledWith(
      expect.stringContaining('Release notes saved to'),
    );
  });

  it('uses subpath layout for per-package release-note paths', async () => {
    loadConfig.mockResolvedValue({
      _projectRoot: '/project',
      features: { ai: false },
      manifestLayout: 'subpath',
      packageDirectories: [{ name: 'marketing' }],
    });
    isAiAvailable.mockResolvedValue(false);
    // notes file exists so gitWorkflow stages it via the resolved subpath path
    const fse = (await import('fs-extra')).default;
    fse.pathExists.mockResolvedValue(true);
    execa.mockImplementation((cmd, args) => {
      if (cmd === 'git' && args[0] === 'status') {
        return Promise.resolve({ exitCode: 0, stdout: 'A  manifest/release/marketing/rl-1.0.0-package.xml' });
      }
      return Promise.resolve({ exitCode: 0, stdout: '' });
    });
    mockPromptFlow({ doCommit: false });

    await createProgram().parseAsync(['node', 'sfdt', 'release', '1.0.0', '--package', 'marketing']);

    // subpath layout stages release-notes/marketing/rl-1.0.0-RELEASE-NOTES.md
    const addNotes = execa.mock.calls.find(
      (c) => c[0] === 'git' && c[1][0] === 'add' &&
        c[1].includes('release-notes/marketing/rl-1.0.0-RELEASE-NOTES.md'),
    );
    expect(addNotes).toBeDefined();
  });

  it('uses flat layout for per-package release-note paths', async () => {
    loadConfig.mockResolvedValue({
      _projectRoot: '/project',
      features: { ai: false },
      manifestLayout: 'flat',
      packageDirectories: [{ name: 'marketing' }],
    });
    isAiAvailable.mockResolvedValue(false);
    const fse = (await import('fs-extra')).default;
    fse.pathExists.mockResolvedValue(true);
    execa.mockImplementation((cmd, args) => {
      if (cmd === 'git' && args[0] === 'status') {
        return Promise.resolve({ exitCode: 0, stdout: 'A  manifest/release/rl-1.0.0-marketing-package.xml' });
      }
      return Promise.resolve({ exitCode: 0, stdout: '' });
    });
    mockPromptFlow({ doCommit: false });

    await createProgram().parseAsync(['node', 'sfdt', 'release', '1.0.0', '--package', 'marketing']);

    const addNotes = execa.mock.calls.find(
      (c) => c[0] === 'git' && c[1][0] === 'add' &&
        c[1].includes('release-notes/rl-1.0.0-marketing-RELEASE-NOTES.md'),
    );
    expect(addNotes).toBeDefined();
  });

  it('asks about deployment before push', async () => {
    isAiAvailable.mockResolvedValue(false);
    // git status shows staged files
    execa.mockImplementation((cmd, args) => {
      if (cmd === 'git' && args[0] === 'status') {
        return Promise.resolve({ exitCode: 0, stdout: 'A  manifest/release/rl-1.0.0-package.xml' });
      }
      return Promise.resolve({ exitCode: 0, stdout: '' });
    });

    mockPromptFlow({ doCommit: true, doTag: true, proceedToDeploy: false, doPush: false });

    await createProgram().parseAsync(['node', 'sfdt', 'release', '1.0.0']);

    // Verify prompt order: doCommit, doTag, proceedToDeploy, doPush
    const promptCalls = inquirer.prompt.mock.calls;
    const promptMessages = promptCalls.map((c) => c[0][0].message);
    const deployIdx = promptMessages.indexOf('Proceed to deployment?');
    const pushIdx = promptMessages.findIndex((m) => m && m.includes('Push tag'));
    expect(deployIdx).toBeLessThan(pushIdx);
  });
});
