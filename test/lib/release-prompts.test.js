import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('inquirer', () => ({ default: { prompt: vi.fn() } }));
vi.mock('execa', () => ({ execa: vi.fn().mockResolvedValue({ exitCode: 0, stdout: '' }) }));
vi.mock('../../src/lib/ai.js', () => ({
  isAiAvailable: vi.fn(),
  aiUnavailableMessage: vi.fn().mockReturnValue('AI provider not available'),
  runAiPrompt: vi.fn(),
  getConfiguredProvider: (config) => config?.ai?.provider || 'claude',
  getHttpConfig: () => ({ apiKey: '', headers: {}, headersEnv: {} }),
}));
vi.mock('../../src/lib/output.js', () => ({
  print: { info: vi.fn(), success: vi.fn(), warning: vi.fn(), error: vi.fn(), step: vi.fn() },
}));

import inquirer from 'inquirer';
import { isAiAvailable, runAiPrompt } from '../../src/lib/ai.js';
import { print } from '../../src/lib/output.js';
import { createReleasePrompts, createUnattendedReleaseAnswers } from '../../src/lib/release-prompts.js';

const config = { _projectRoot: '/project', defaultSourcePath: 'force-app/main/default' };
const lastQuestion = () => inquirer.prompt.mock.calls.at(-1)[0][0];

let savedTty;
let savedFlag;
beforeEach(() => {
  vi.clearAllMocks();
  savedTty = process.stdin.isTTY;
  savedFlag = process.env.SFDT_NON_INTERACTIVE;
});
afterEach(() => {
  process.stdin.isTTY = savedTty;
  if (savedFlag === undefined) delete process.env.SFDT_NON_INTERACTIVE;
  else process.env.SFDT_NON_INTERACTIVE = savedFlag;
});

describe('createUnattendedReleaseAnswers', () => {
  it('answers every question it holds without asking', async () => {
    const answers = createUnattendedReleaseAnswers();
    expect(await answers.askVersion({ suggested: '1.0.1' })).toBe('1.0.1');
    expect(await answers.confirmDirtyTree()).toBe(true);
    expect(await answers.chooseBaseline({ branch: 'feature/x', latestTag: 'v1.0.0', options: ['divergence', 'tag', 'commit'] })).toEqual({ kind: 'divergence' });
    expect(await answers.chooseBaseline({ branch: 'main', latestTag: '', options: ['divergence', 'main', 'commit', 'all'] })).toEqual({ kind: 'all' });
    expect(await answers.confirmChangelogMove({ version: '1.0.1' })).toBe(true);
    expect(inquirer.prompt).not.toHaveBeenCalled();
  });

  it('stops when no version was given and none can be suggested', async () => {
    await expect(createUnattendedReleaseAnswers().askVersion({ suggested: '' })).rejects.toThrow(/sfdt release <version>/);
  });

  it('has no answer for a release with no changes, so the engine stops there', () => {
    const answers = createUnattendedReleaseAnswers();
    expect(answers.confirmNoChanges).toBeUndefined();
    expect(answers.confirmAiChangelogUpdate).toBeUndefined();
  });
});

describe('createReleasePrompts', () => {
  it('asks for the version with the suggestion as the default', async () => {
    inquirer.prompt.mockResolvedValue({ version: ' 1.2.0 ' });
    expect(await createReleasePrompts(config).askVersion({ suggested: '1.1.1' })).toBe('1.2.0');
    expect(lastQuestion()).toMatchObject({ type: 'input', default: '1.1.1' });

    inquirer.prompt.mockResolvedValue({ version: '' });
    expect(await createReleasePrompts(config).askVersion({ suggested: '' })).toBe('');
    expect(lastQuestion()).not.toHaveProperty('default');
  });

  it('offers the baselines the engine names, in the wording of the script', async () => {
    inquirer.prompt.mockResolvedValueOnce({ kind: 'divergence' });
    const prompts = createReleasePrompts(config);
    expect(await prompts.chooseBaseline({ branch: 'feature/x', latestTag: 'v1.0.0', options: ['divergence', 'tag', 'commit'] })).toEqual({ kind: 'divergence' });
    expect(lastQuestion().choices).toEqual([
      { name: 'Branch divergence from main (recommended)', value: 'divergence' },
      { name: 'Previous release tag (v1.0.0)', value: 'tag' },
      { name: 'Specific commit', value: 'commit' },
    ]);

    inquirer.prompt.mockResolvedValueOnce({ kind: 'commit' }).mockResolvedValueOnce({ commit: ' abc1234 ' });
    expect(await prompts.chooseBaseline({ branch: 'main', latestTag: '', options: ['divergence', 'main', 'commit', 'all'] })).toEqual({ kind: 'commit', commit: 'abc1234' });
    expect(inquirer.prompt.mock.calls.at(-2)[0][0].choices.at(-1)).toEqual({ name: 'Include all force-app/main/default/', value: 'all' });
  });

  it('defaults both "continue anyway?" questions to no', async () => {
    inquirer.prompt.mockResolvedValue({ proceed: false });
    const prompts = createReleasePrompts(config);
    expect(await prompts.confirmDirtyTree()).toBe(false);
    expect(lastQuestion()).toMatchObject({ type: 'confirm', default: false });
    expect(await prompts.confirmNoChanges({ baseline: 'v1.0.0' })).toBe(false);
    expect(lastQuestion()).toMatchObject({ type: 'confirm', default: false });
  });

  it('shows the changelog preview and asks again', async () => {
    inquirer.prompt.mockResolvedValueOnce({ choice: 'preview' }).mockResolvedValueOnce({ choice: 'yes' });
    expect(await createReleasePrompts(config).confirmChangelogMove({ version: '1.1.0', date: '2026-12-18' })).toBe(true);
    expect(inquirer.prompt).toHaveBeenCalledTimes(2);
    expect(print.step).toHaveBeenCalledWith('        ## [1.1.0] - 2026-12-18');

    inquirer.prompt.mockResolvedValueOnce({ choice: 'no' });
    expect(await createReleasePrompts(config).confirmChangelogMove({ version: '1.1.0', date: '2026-12-18' })).toBe(false);
  });

  it('runs the AI changelog update only when a provider is available', async () => {
    const prompts = createReleasePrompts(config);
    inquirer.prompt.mockResolvedValue({ update: true });
    expect(await prompts.confirmAiChangelogUpdate({ changelogFile: 'CHANGELOG.md' })).toBe(true);

    isAiAvailable.mockResolvedValue(false);
    await prompts.updateChangelogWithAi({ prompt: 'p' });
    expect(runAiPrompt).not.toHaveBeenCalled();
    expect(print.warning).toHaveBeenCalledWith('AI provider not available');

    isAiAvailable.mockResolvedValue(true);
    runAiPrompt.mockResolvedValue({ stdout: '', stderr: '', exitCode: 0 });
    print.warning.mockClear();
    await prompts.updateChangelogWithAi({ prompt: 'p' });
    expect(runAiPrompt).toHaveBeenCalledWith('p', { config, aiEnabled: true, interactive: true });
    expect(print.warning).not.toHaveBeenCalled();
  });

  it('shows the changelog text an http provider proposes, or why there is none', async () => {
    const httpConfig = { ...config, ai: { provider: 'http' } };
    const prompts = createReleasePrompts(httpConfig);
    isAiAvailable.mockResolvedValue(true);
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      runAiPrompt.mockResolvedValue({ stdout: '- Beta service', stderr: '', exitCode: 0 });
      await prompts.updateChangelogWithAi({ prompt: 'p' });
      expect(log.mock.calls).toEqual([['- Beta service']]);
      expect(print.warning).not.toHaveBeenCalled();

      runAiPrompt.mockResolvedValue({ stdout: '', stderr: 'HTTP 500 Internal Server Error: overloaded', exitCode: 1 });
      await prompts.updateChangelogWithAi({ prompt: 'p' });
      expect(log).toHaveBeenCalledTimes(1);
      expect(print.warning).toHaveBeenCalledWith('The AI provider failed: HTTP 500 Internal Server Error: overloaded.');
    } finally {
      log.mockRestore();
    }
  });
});
