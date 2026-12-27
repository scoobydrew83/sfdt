import { describe, it, expect, vi, beforeEach } from 'vitest';
import { Command } from 'commander';

vi.mock('../../src/lib/config.js', () => ({
  loadConfig: vi.fn(),
}));

vi.mock('execa', () => ({
  execa: vi.fn(),
}));

vi.mock('fs-extra', () => ({
  default: {
    pathExists: vi.fn(),
    readFile: vi.fn(),
    writeFile: vi.fn(),
    lstat: async () => ({}),
    mkdir: async () => {},
    realpath: async (p) => p,
  },
}));

vi.mock('inquirer', () => ({
  default: { prompt: vi.fn() },
}));

vi.mock('../../src/lib/ai.js', () => ({
  isAiAvailable: vi.fn(), aiUnavailableMessage: vi.fn().mockReturnValue("AI provider not available"),
  runAiPrompt: vi.fn(),
  providerSupportsAgenticTools: () => true,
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
import { execa } from 'execa';
import fs from 'fs-extra';
import inquirer from 'inquirer';
import { isAiAvailable, aiUnavailableMessage, runAiPrompt } from '../../src/lib/ai.js';
import { print } from '../../src/lib/output.js';
import { registerChangelogCommand } from '../../src/commands/changelog.js';

function createProgram() {
  const program = new Command();
  program.exitOverride();
  registerChangelogCommand(program);
  return program;
}

beforeEach(() => {
  vi.resetAllMocks();
  process.exitCode = undefined;
  loadConfig.mockResolvedValue({
    _projectRoot: '/project',
    defaultOrg: 'dev',
    features: { ai: true },
  });
});

describe('changelog release command', () => {
  it('sets exitCode 1 when --package refers to an unknown package', async () => {
    await createProgram().parseAsync([
      'node', 'sfdt', 'changelog', 'release', '1.0.0', '--package', 'unknown-pkg',
    ]);

    expect(print.error).toHaveBeenCalledWith(expect.stringContaining('Unknown package'));
    expect(process.exitCode).toBe(1);
  });

  it('calls bash with version passed as SFDT_VERSION env var', async () => {
    execa.mockResolvedValue({ stdout: '', exitCode: 0 });

    await createProgram().parseAsync(['node', 'sfdt', 'changelog', 'release', '1.2.3']);

    expect(execa).toHaveBeenCalledWith(
      'bash',
      [
        '-c',
        'source "$1" && move_unreleased_to_version "$SFDT_VERSION" "${SFDT_CHANGELOG_FILE:-CHANGELOG.md}"',
        'bash',
        expect.stringContaining('changelog-utils.sh'),
      ],
      expect.objectContaining({
        env: expect.objectContaining({
          SFDT_VERSION: '1.2.3',
          SFDT_CHANGELOG_FILE: expect.stringContaining('CHANGELOG.md'),
        }),
      }),
    );
    expect(print.success).toHaveBeenCalled();
  });

  it('rejects non-semver version strings before invoking the shell', async () => {
    const maliciousVersion = '1.0"; rm -rf /; echo "';
    execa.mockResolvedValue({ stdout: '', exitCode: 0 });

    await createProgram().parseAsync(['node', 'sfdt', 'changelog', 'release', maliciousVersion]);

    expect(execa).not.toHaveBeenCalled();
    expect(process.exitCode).toBe(1);
  });

  it('sets exitCode 1 on failure', async () => {
    execa.mockRejectedValue(new Error('script failed'));

    await createProgram().parseAsync(['node', 'sfdt', 'changelog', 'release', '1.0.0']);

    expect(print.error).toHaveBeenCalledWith(expect.stringContaining('script failed'));
    expect(process.exitCode).toBe(1);
  });

  it('rejects an invalid semver version before loading config', async () => {
    await createProgram().parseAsync(['node', 'sfdt', 'changelog', 'release', 'v1']);

    expect(print.error).toHaveBeenCalledWith(expect.stringContaining('Invalid version'));
    expect(process.exitCode).toBe(1);
    expect(loadConfig).not.toHaveBeenCalled();
  });

  it('targets the per-package changelog file when --package is valid', async () => {
    loadConfig.mockResolvedValue({
      _projectRoot: '/project',
      packageDirectories: [{ name: 'marketing', path: 'force-app/marketing' }],
    });
    execa.mockResolvedValue({ stdout: '', exitCode: 0 });

    await createProgram().parseAsync([
      'node', 'sfdt', 'changelog', 'release', '1.2.3', '--package', 'marketing',
    ]);

    expect(execa).toHaveBeenCalledWith(
      'bash',
      expect.any(Array),
      expect.objectContaining({
        env: expect.objectContaining({
          SFDT_CHANGELOG_FILE: expect.stringContaining('changelogs/marketing.md'),
        }),
      }),
    );
    expect(print.success).toHaveBeenCalledWith(
      expect.stringContaining('changelogs/marketing.md updated'),
    );
  });
});

describe('changelog check command', () => {
  it('sets exitCode 1 when --package refers to an unknown package', async () => {
    await createProgram().parseAsync([
      'node', 'sfdt', 'changelog', 'check', '--package', 'unknown-pkg',
    ]);

    expect(print.error).toHaveBeenCalledWith(expect.stringContaining('Unknown package'));
    expect(process.exitCode).toBe(1);
  });

  it('reports unreleased content when git is clean but changelog has content', async () => {
    execa
      .mockResolvedValueOnce({ stdout: '' })
      .mockResolvedValueOnce({ stdout: 'HAS_CONTENT' });

    await createProgram().parseAsync(['node', 'sfdt', 'changelog', 'check']);

    expect(print.info).toHaveBeenCalledWith(
      expect.stringContaining('has unreleased changes, but git is clean'),
    );
  });

  it('reports when git has changes but changelog is empty', async () => {
    execa
      .mockResolvedValueOnce({ stdout: 'M src/file.js' })
      .mockResolvedValueOnce({ stdout: 'EMPTY' });

    await createProgram().parseAsync(['node', 'sfdt', 'changelog', 'check']);

    expect(print.warning).toHaveBeenCalledWith(
      expect.stringContaining('[Unreleased] section in CHANGELOG.md is empty'),
    );
    expect(process.exitCode).toBe(1);
  });

  it('reports success when git has changes and changelog has content', async () => {
    execa
      .mockResolvedValueOnce({ stdout: 'M src/file.js' })
      .mockResolvedValueOnce({ stdout: 'HAS_CONTENT' });

    await createProgram().parseAsync(['node', 'sfdt', 'changelog', 'check']);

    expect(print.success).toHaveBeenCalledWith(expect.stringContaining('synced'));
  });

  it('reports no changes when git is clean and changelog is empty', async () => {
    execa
      .mockResolvedValueOnce({ stdout: '' })
      .mockResolvedValueOnce({ stdout: 'EMPTY' });

    await createProgram().parseAsync(['node', 'sfdt', 'changelog', 'check']);

    expect(print.info).toHaveBeenCalledWith(expect.stringContaining('No changes'));
  });

  it('sets exitCode 1 on failure', async () => {
    execa.mockRejectedValue(new Error('check failed'));

    await createProgram().parseAsync(['node', 'sfdt', 'changelog', 'check']);

    expect(print.error).toHaveBeenCalledWith(expect.stringContaining('check failed'));
    expect(process.exitCode).toBe(1);
  });
});

describe('changelog generate command', () => {
  it('errors when AI is disabled', async () => {
    loadConfig.mockResolvedValue({
      _projectRoot: '/project',
      features: { ai: false },
    });
    fs.pathExists.mockResolvedValue(true);
    isAiAvailable.mockResolvedValue(false);

    await createProgram().parseAsync(['node', 'sfdt', 'changelog', 'generate']);

    expect(print.error).toHaveBeenCalledWith(expect.stringContaining('AI features are disabled'));
    expect(runAiPrompt).not.toHaveBeenCalled();
  });

  it('offers to create CHANGELOG.md when missing', async () => {
    fs.pathExists.mockResolvedValue(false);
    inquirer.prompt.mockResolvedValueOnce({ create: false });

    await createProgram().parseAsync(['node', 'sfdt', 'changelog', 'generate']);

    expect(inquirer.prompt).toHaveBeenCalledWith(
      expect.arrayContaining([expect.objectContaining({ name: 'create' })]),
    );
    expect(runAiPrompt).not.toHaveBeenCalled();
  });

  it('appends AI response to [Unreleased] section when user approves', async () => {
    fs.pathExists.mockResolvedValue(true);
    isAiAvailable.mockResolvedValue(true);
    runAiPrompt.mockResolvedValue({ stdout: '### Added\n- New feature', stderr: '', exitCode: 0 });
    inquirer.prompt.mockResolvedValueOnce({ apply: true });
    fs.readFile.mockResolvedValue('# Changelog\n\n## [Unreleased]\n\n## [1.0.0]\n');
    fs.writeFile.mockResolvedValue();

    await createProgram().parseAsync(['node', 'sfdt', 'changelog', 'generate']);

    expect(fs.writeFile).toHaveBeenCalledWith(
      expect.stringContaining('CHANGELOG.md'),
      expect.stringContaining('### Added\n- New feature'),
      expect.anything(),
    );
    expect(print.success).toHaveBeenCalledWith('Updated CHANGELOG.md');
  });

  it('sets exitCode 1 on failure', async () => {
    loadConfig.mockRejectedValue(new Error('no config'));

    await createProgram().parseAsync(['node', 'sfdt', 'changelog', 'generate']);

    expect(print.error).toHaveBeenCalledWith(expect.stringContaining('no config'));
    expect(process.exitCode).toBe(1);
  });

  it('errors on an unknown --package', async () => {
    loadConfig.mockResolvedValue({
      _projectRoot: '/project',
      features: { ai: true },
      packageDirectories: [{ name: 'marketing', path: 'force-app/marketing' }],
    });

    await createProgram().parseAsync([
      'node', 'sfdt', 'changelog', 'generate', '--package', 'nope',
    ]);

    expect(print.error).toHaveBeenCalledWith(
      expect.stringContaining('Unknown package "nope". Valid options: marketing'),
    );
    expect(process.exitCode).toBe(1);
  });

  it('creates CHANGELOG.md from template when user approves', async () => {
    loadConfig.mockResolvedValue({ _projectRoot: '/project', features: { ai: false } });
    fs.pathExists.mockResolvedValue(false);
    inquirer.prompt.mockResolvedValueOnce({ create: true });
    isAiAvailable.mockResolvedValue(false);

    await createProgram().parseAsync(['node', 'sfdt', 'changelog', 'generate']);

    expect(fs.writeFile).toHaveBeenCalledWith(
      expect.stringContaining('CHANGELOG.md'),
      expect.stringContaining('## [Unreleased]'),
      expect.anything(),
    );
    expect(print.success).toHaveBeenCalledWith('Created CHANGELOG.md');
  });

  it('sets exitCode 1 when the AI provider returns a non-zero exit', async () => {
    fs.pathExists.mockResolvedValue(true);
    isAiAvailable.mockResolvedValue(true);
    runAiPrompt.mockResolvedValue({ stdout: '', stderr: 'boom', exitCode: 2 });

    await createProgram().parseAsync(['node', 'sfdt', 'changelog', 'generate']);

    expect(print.error).toHaveBeenCalledWith('boom');
    expect(process.exitCode).toBe(1);
  });

  it('reports when the AI returns no entries', async () => {
    fs.pathExists.mockResolvedValue(true);
    isAiAvailable.mockResolvedValue(true);
    runAiPrompt.mockResolvedValue({ stdout: '   ', stderr: '', exitCode: 0 });

    await createProgram().parseAsync(['node', 'sfdt', 'changelog', 'generate']);

    expect(print.info).toHaveBeenCalledWith('AI returned no changelog entries.');
    expect(inquirer.prompt).not.toHaveBeenCalled();
  });

  it('appends entries when no [Unreleased] section exists', async () => {
    fs.pathExists.mockResolvedValue(true);
    isAiAvailable.mockResolvedValue(true);
    runAiPrompt.mockResolvedValue({ stdout: '### Added\n- thing', stderr: '', exitCode: 0 });
    inquirer.prompt.mockResolvedValueOnce({ apply: true });
    fs.readFile.mockResolvedValue('# Changelog\n\n## [1.0.0]\n');

    await createProgram().parseAsync(['node', 'sfdt', 'changelog', 'generate']);

    expect(fs.writeFile).toHaveBeenCalledWith(
      expect.stringContaining('CHANGELOG.md'),
      '# Changelog\n\n## [1.0.0]\n\n\n### Added\n- thing\n',
      expect.anything(),
    );
  });
});

describe('changelog generate guards', () => {
  beforeEach(() => {
    fs.pathExists.mockResolvedValue(true);
    isAiAvailable.mockResolvedValue(true);
    execa.mockResolvedValue({ stdout: 'abc1234 Add billing' });
    runAiPrompt.mockResolvedValue({ stdout: '', stderr: '', exitCode: 0 });
  });

  it('passes the git history in the prompt and grants only Read', async () => {
    await createProgram().parseAsync(['node', 'sfdt', 'changelog', 'generate']);
    const [prompt, opts] = runAiPrompt.mock.calls[0];
    expect(prompt).toContain('abc1234 Add billing');
    expect(opts.allowedTools).toEqual(['Read']);
  });

  it('captures the AI answer instead of running interactively', async () => {
    await createProgram().parseAsync(['node', 'sfdt', 'changelog', 'generate']);
    expect(runAiPrompt.mock.calls[0][1].interactive).toBe(false);
  });
});
