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
    ensureDir: vi.fn(),
    writeFile: vi.fn(),
    lstat: async () => ({}),
    mkdir: async () => {},
    realpath: async (p) => p,
  },
}));

vi.mock('../../src/lib/ai.js', () => ({
  isAiAvailable: vi.fn(), aiUnavailableMessage: vi.fn().mockReturnValue("AI provider not available"),
  runAiPrompt: vi.fn(),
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

import { execa } from 'execa';
import fs from 'fs-extra';
import { loadConfig } from '../../src/lib/config.js';
import { isAiAvailable, aiUnavailableMessage, runAiPrompt } from '../../src/lib/ai.js';
import { print } from '../../src/lib/output.js';
import { registerPrDescriptionCommand } from '../../src/commands/prDescription.js';
import { refFilesOfDiff } from '../helpers/git-stub.js';

function createProgram() {
  const program = new Command();
  program.exitOverride();
  registerPrDescriptionCommand(program);
  return program;
}

function mockGit({ log = '', diff = '', headFiles = null } = {}) {
  execa.mockImplementation((_cmd, args) => {
    const sub = args?.[0];
    if (sub === 'merge-base') return Promise.resolve({ exitCode: 0, stdout: 'base000sha', stderr: '' });
    if (sub === 'log') return Promise.resolve({ exitCode: 0, stdout: log, stderr: '' });
    if (sub === 'diff') return Promise.resolve({ exitCode: 0, stdout: diff, stderr: '' });
    if (args?.includes('ls-tree')) {
      const lists = refFilesOfDiff(diff);
      const ref = args[args.indexOf('--') - 1];
      const files = ref === 'base000sha' ? lists.base : (headFiles ?? lists.head);
      return Promise.resolve({ exitCode: 0, stdout: files.join('\0'), stderr: '' });
    }
    if (sub === 'show') return Promise.resolve({ exitCode: 1, stdout: '', stderr: 'not stubbed' });
    return Promise.resolve({ exitCode: 0, stdout: '', stderr: '' });
  });
}

const defaultConfig = {
  _projectRoot: '/project',
  defaultOrg: 'dev',
  defaultSourcePath: 'force-app/main/default',
  features: { ai: true },
};

beforeEach(() => {
  vi.resetAllMocks();
  process.exitCode = undefined;
  aiUnavailableMessage.mockReturnValue('AI provider not available');
  loadConfig.mockResolvedValue(defaultConfig);
  fs.ensureDir.mockResolvedValue();
  fs.writeFile.mockResolvedValue();
});

describe('pr-description command', () => {
  it('U055: the component breakdown comes from the registry and unmapped changed files are listed in the prompt', async () => {
    isAiAvailable.mockResolvedValue(true);
    mockGit({
      log: 'abc1234 Add compact layout and agent',
      diff: [
        'A\tforce-app/main/default/objects/Account/compactLayouts/Summary.compactLayout-meta.xml',
        'A\tforce-app/main/default/aiAgents/Concierge.aiAgentDefinition-meta.xml',
        'M\tforce-app/main/default/email/Support/Welcome.email-meta.xml',
        'A\tforce-app/main/default/brandNewThings/Thing.brandNewThing-meta.xml',
        'A\tforce-app/main/default/notes/todo.txt',
      ].join('\n'),
      headFiles: [
        'force-app/main/default/objects/Account/compactLayouts/Summary.compactLayout-meta.xml',
        'force-app/main/default/aiAgents/Concierge.aiAgentDefinition-meta.xml',
        'force-app/main/default/email/Support/Welcome.email-meta.xml',
        'force-app/main/default/email/Support/Welcome.email',
        'force-app/main/default/brandNewThings/Thing.brandNewThing-meta.xml',
        'force-app/main/default/notes/todo.txt',
      ],
    });
    runAiPrompt.mockResolvedValue({ stdout: '## Summary', exitCode: 0 });

    await createProgram().parseAsync(['node', 'sfdt', 'pr-description']);

    const prompt = runAiPrompt.mock.calls[0][0];
    expect(prompt).toContain('--- METADATA CHANGES (3 additive, 0 destructive) ---');
    expect(prompt).toContain('- CompactLayout (1): Account.Summary');
    expect(prompt).toContain('- AiAgentDefinition (1): Concierge');
    expect(prompt).toContain('- EmailTemplate (1): Support/Welcome');
    expect(prompt).toContain('--- UNMAPPED CHANGED FILES (2) ---');
    expect(prompt).toContain('- force-app/main/default/brandNewThings/Thing.brandNewThing-meta.xml');
    expect(prompt).toContain('- force-app/main/default/notes/todo.txt');
  });

  it('U055: a diff of only unmapped files still reaches the AI instead of "no changes"', async () => {
    isAiAvailable.mockResolvedValue(true);
    mockGit({ log: '', diff: 'A\tforce-app/main/default/brandNewThings/Thing.brandNewThing-meta.xml' });
    runAiPrompt.mockResolvedValue({ stdout: '## Summary', exitCode: 0 });

    await createProgram().parseAsync(['node', 'sfdt', 'pr-description']);

    expect(runAiPrompt).toHaveBeenCalledTimes(1);
    expect(runAiPrompt.mock.calls[0][0]).toContain('--- UNMAPPED CHANGED FILES (1) ---');
  });

  it('U011: a removed component that is not deleted is named in the prompt with its reason, also when nothing else changed', async () => {
    isAiAvailable.mockResolvedValue(true);
    mockGit({
      log: '',
      diff: 'D\tforce-app/main/default/classes/Parked.cls',
      headFiles: ['force-app/main/default/classes/archive/Parked.cls'],
    });
    runAiPrompt.mockResolvedValue({ stdout: '## Summary', exitCode: 0 });

    await createProgram().parseAsync(['node', 'sfdt', 'pr-description']);

    expect(runAiPrompt).toHaveBeenCalledTimes(1);
    const prompt = runAiPrompt.mock.calls[0][0];
    expect(prompt).toContain('--- METADATA CHANGES (0 additive, 0 destructive) ---');
    expect(prompt).toContain('--- REMOVED COMPONENTS NOT DELETED (1) ---');
    expect(prompt).toContain('- ApexClass:Parked: still in the source at force-app/main/default/classes/archive/Parked.cls');
  });

  it('U009: a changed Data Cloud file is named in the prompt as a file no manifest can list, not as an unmapped one', async () => {
    isAiAvailable.mockResolvedValue(true);
    const dmo = 'force-app/main/default/d360/dataspace/default/dataspaceMembers/Orders.json';
    mockGit({ log: '', diff: `A\t${dmo}` });
    runAiPrompt.mockResolvedValue({ stdout: '## Summary', exitCode: 0 });

    await createProgram().parseAsync(['node', 'sfdt', 'pr-description']);

    expect(runAiPrompt).toHaveBeenCalledTimes(1);
    const prompt = runAiPrompt.mock.calls[0][0];
    expect(prompt).toContain('--- CHANGED FILES NO MANIFEST CAN LIST (1) ---');
    expect(prompt).toContain(`- ${dmo} (DataspaceMember)`);
    expect(prompt).not.toContain('UNMAPPED CHANGED FILES');
  });

  it('U055: no unmapped section when every changed file is mapped', async () => {
    isAiAvailable.mockResolvedValue(true);
    mockGit({ log: 'abc1234 Add class', diff: 'A\tforce-app/main/default/classes/AccountHelper.cls' });
    runAiPrompt.mockResolvedValue({ stdout: '## Summary', exitCode: 0 });

    await createProgram().parseAsync(['node', 'sfdt', 'pr-description']);

    expect(runAiPrompt.mock.calls[0][0]).not.toContain('UNMAPPED CHANGED FILES');
  });

  it('errors when AI features disabled', async () => {
    loadConfig.mockResolvedValue({
      _projectRoot: '/project',
      features: { ai: false },
    });

    await createProgram().parseAsync(['node', 'sfdt', 'pr-description']);

    expect(print.error).toHaveBeenCalledWith(expect.stringContaining('AI features are disabled'));
    expect(process.exitCode).toBe(1);
  });

  it('errors when AI provider not available', async () => {
    isAiAvailable.mockResolvedValue(false);

    await createProgram().parseAsync(['node', 'sfdt', 'pr-description']);

    expect(print.error).toHaveBeenCalledWith(expect.stringContaining('not available'));
    expect(process.exitCode).toBe(1);
  });

  it('generates github-format description and prints to stdout', async () => {
    isAiAvailable.mockResolvedValue(true);
    mockGit({
      log: 'abc1234 Add AccountHelper',
      diff: 'A\tforce-app/main/default/classes/AccountHelper.cls',
    });

    runAiPrompt.mockResolvedValue({
      stdout: '## Summary\nAdded AccountHelper class.',
      exitCode: 0,
    });

    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});

    await createProgram().parseAsync(['node', 'sfdt', 'pr-description']);

    expect(runAiPrompt).toHaveBeenCalledWith(
      expect.stringContaining('pull request description'),
      expect.objectContaining({ interactive: false }),
    );

    expect(spy).toHaveBeenCalledWith(expect.stringContaining('AccountHelper'));
    spy.mockRestore();
  });

  it('writes output to file with --output', async () => {
    isAiAvailable.mockResolvedValue(true);
    mockGit({ log: 'abc1234 Commit msg', diff: 'A\tforce-app/main/default/classes/Foo.cls' });

    runAiPrompt.mockResolvedValue({ stdout: '## Summary\nPR body', exitCode: 0 });

    await createProgram().parseAsync([
      'node',
      'sfdt',
      'pr-description',
      '--output',
      'pr-body.md',
    ]);

    expect(fs.writeFile).toHaveBeenCalledWith(
      expect.stringContaining('pr-body.md'),
      expect.stringContaining('## Summary'),
      expect.anything(),
    );
    expect(print.success).toHaveBeenCalled();
  });

  it('supports slack format', async () => {
    isAiAvailable.mockResolvedValue(true);
    mockGit({ log: 'abc1234 Commit', diff: 'A\tforce-app/main/default/classes/Foo.cls' });

    runAiPrompt.mockResolvedValue({
      stdout: ':rocket: *feature/new* is ready for deploy',
      exitCode: 0,
    });

    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});

    await createProgram().parseAsync([
      'node',
      'sfdt',
      'pr-description',
      '--format',
      'slack',
    ]);

    expect(runAiPrompt).toHaveBeenCalledWith(
      expect.stringContaining('Slack deployment announcement'),
      expect.any(Object),
    );

    spy.mockRestore();
  });

  it('rejects unknown format', async () => {
    await createProgram().parseAsync([
      'node',
      'sfdt',
      'pr-description',
      '--format',
      'xml',
    ]);

    expect(print.error).toHaveBeenCalledWith(expect.stringContaining('Unknown format'));
    expect(process.exitCode).toBe(1);
  });

  it('warns when no changes between refs', async () => {
    isAiAvailable.mockResolvedValue(true);
    mockGit({ log: '', diff: '' });

    await createProgram().parseAsync(['node', 'sfdt', 'pr-description']);

    expect(print.warning).toHaveBeenCalledWith(expect.stringContaining('No commits'));
  });

  it('handles AI returning empty output', async () => {
    isAiAvailable.mockResolvedValue(true);
    mockGit({ log: 'abc1234 Commit', diff: 'A\tforce-app/main/default/classes/Foo.cls' });
    runAiPrompt.mockResolvedValue({ stdout: '', exitCode: 0 });

    await createProgram().parseAsync(['node', 'sfdt', 'pr-description']);

    expect(print.error).toHaveBeenCalledWith(expect.stringContaining('empty output'));
    expect(process.exitCode).toBe(1);
  });

  it('sets exitCode 1 on failure', async () => {
    loadConfig.mockRejectedValue(new Error('no config'));

    await createProgram().parseAsync(['node', 'sfdt', 'pr-description']);

    expect(print.error).toHaveBeenCalledWith(expect.stringContaining('no config'));
    expect(process.exitCode).toBe(1);
  });

  it('rejects an unsafe git ref before loading config', async () => {
    await createProgram().parseAsync([
      'node',
      'sfdt',
      'pr-description',
      '--base',
      '--evil',
    ]);

    expect(print.error).toHaveBeenCalledWith(expect.stringContaining('Invalid git ref'));
    expect(process.exitCode).toBe(1);
    expect(loadConfig).not.toHaveBeenCalled();
  });

  it('errors when AI response has a non-zero exit code', async () => {
    isAiAvailable.mockResolvedValue(true);
    mockGit({ log: 'abc1234 Commit', diff: 'A\tforce-app/main/default/classes/Foo.cls' });
    runAiPrompt.mockResolvedValue({ stdout: 'partial', exitCode: 2 });

    await createProgram().parseAsync(['node', 'sfdt', 'pr-description']);

    expect(print.error).toHaveBeenCalledWith(expect.stringContaining('AI call failed'));
    expect(process.exitCode).toBe(1);
  });

  it('errors when AI returns a null response', async () => {
    isAiAvailable.mockResolvedValue(true);
    mockGit({ log: 'abc1234 Commit', diff: 'A\tforce-app/main/default/classes/Foo.cls' });
    runAiPrompt.mockResolvedValue(null);

    await createProgram().parseAsync(['node', 'sfdt', 'pr-description']);

    expect(print.error).toHaveBeenCalledWith(expect.stringContaining('AI call failed'));
    expect(process.exitCode).toBe(1);
  });

  it('formats destructive changes and truncates large member lists in the prompt', async () => {
    isAiAvailable.mockResolvedValue(true);
    const added = Array.from({ length: 12 }, (_, i) =>
      `A\tforce-app/main/default/classes/Cls${i}.cls`,
    );
    const removed = 'D\tforce-app/main/default/classes/OldThing.cls';
    mockGit({
      log: 'abc1234 Big change',
      diff: [...added, removed].join('\n'),
    });
    runAiPrompt.mockResolvedValue({ stdout: '## Summary', exitCode: 0 });

    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    await createProgram().parseAsync(['node', 'sfdt', 'pr-description']);

    const prompt = runAiPrompt.mock.calls[0][0];
    expect(prompt).toContain('Additive:');
    expect(prompt).toContain('Destructive:');
    expect(prompt).toContain('OldThing');
    expect(prompt).toContain('more');
    spy.mockRestore();
  });

  it('uses the working-tree-only note when metadata changed but no commits exist', async () => {
    isAiAvailable.mockResolvedValue(true);
    mockGit({ log: '', diff: 'A\tforce-app/main/default/classes/Foo.cls' });
    runAiPrompt.mockResolvedValue({ stdout: '## Summary', exitCode: 0 });

    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    await createProgram().parseAsync([
      'node', 'sfdt', 'pr-description', '--commit-limit', 'abc',
    ]);

    const prompt = runAiPrompt.mock.calls[0][0];
    expect(prompt).toContain('no commits');
    spy.mockRestore();
  });

  it('emits a no-metadata placeholder when only commits changed', async () => {
    isAiAvailable.mockResolvedValue(true);
    mockGit({ log: 'abc1234 Docs only', diff: '' });
    runAiPrompt.mockResolvedValue({ stdout: '## Summary', exitCode: 0 });

    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    await createProgram().parseAsync(['node', 'sfdt', 'pr-description']);

    const prompt = runAiPrompt.mock.calls[0][0];
    expect(prompt).toContain('no metadata changes detected');
    spy.mockRestore();
  });
});

describe('pr-description guards', () => {
  it('still describes the commits when git cannot produce the diff', async () => {
    isAiAvailable.mockResolvedValue(true);
    mockGit({ log: 'abc1234 Add billing' });
    const git = execa.getMockImplementation();
    execa.mockImplementation((cmd, args) =>
      args?.includes('diff') ? Promise.resolve({ exitCode: 128, stdout: '', stderr: 'fatal: bad object' }) : git(cmd, args),
    );
    runAiPrompt.mockResolvedValue({ stdout: '## Summary', exitCode: 0 });
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    await createProgram().parseAsync(['node', 'sfdt', 'pr-description']);
    log.mockRestore();
    expect(print.error).not.toHaveBeenCalled();
    expect(runAiPrompt.mock.calls[0][0]).toContain('abc1234 Add billing');
  });
});
