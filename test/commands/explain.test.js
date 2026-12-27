import { describe, it, expect, vi, beforeEach } from 'vitest';
import { Command } from 'commander';
import realFs from 'node:fs';

vi.mock('../../src/lib/config.js', () => ({
  loadConfig: vi.fn(),
}));

vi.mock('fs-extra', () => ({
  default: {
    pathExists: vi.fn(),
    readFile: vi.fn(),
    stat: vi.fn(),
  },
}));

vi.mock('glob', () => ({
  glob: vi.fn(),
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

import fs from 'fs-extra';
import { glob } from 'glob';
import { loadConfig } from '../../src/lib/config.js';
import { isAiAvailable, aiUnavailableMessage, runAiPrompt } from '../../src/lib/ai.js';
import { print } from '../../src/lib/output.js';
import { registerExplainCommand } from '../../src/commands/explain.js';

function createProgram() {
  const program = new Command();
  program.exitOverride();
  registerExplainCommand(program);
  return program;
}

const defaultConfig = {
  _projectRoot: '/project',
  defaultOrg: 'dev',
  features: { ai: true },
};

beforeEach(() => {
  vi.resetAllMocks();
  process.exitCode = undefined;
  aiUnavailableMessage.mockReturnValue('AI provider not available');
  loadConfig.mockResolvedValue(defaultConfig);
});

describe('explain command', () => {
  it('reads an explicit log file and runs AI analysis', async () => {
    fs.pathExists.mockResolvedValue(true);
    fs.readFile.mockResolvedValue(
      "Error: No such column 'MissingField__c' on entity 'Account'\nDEPLOYMENT FAILED",
    );
    isAiAvailable.mockResolvedValue(true);
    runAiPrompt.mockResolvedValue({ stdout: 'analysis', exitCode: 0 });

    await createProgram().parseAsync(['node', 'sfdt', 'explain', 'logs/deploy.log']);

    expect(runAiPrompt).toHaveBeenCalledWith(
      expect.stringContaining('DEPLOYMENT LOG'),
      expect.objectContaining({ interactive: true }),
    );
  });

  it('prints heuristic matches when AI is disabled', async () => {
    loadConfig.mockResolvedValue({ ...defaultConfig, features: { ai: false } });
    fs.pathExists.mockResolvedValue(true);
    fs.readFile.mockResolvedValue(
      "Error: No such column 'Custom__c' on entity 'Account'\n",
    );

    await createProgram().parseAsync(['node', 'sfdt', 'explain', 'logs/deploy.log']);

    expect(print.step).toHaveBeenCalledWith(expect.stringContaining('Missing field `Custom__c`'));
    expect(runAiPrompt).not.toHaveBeenCalled();
  });

  it('reports info when AI provider is not available', async () => {
    fs.pathExists.mockResolvedValue(true);
    fs.readFile.mockResolvedValue('Some error log content');
    isAiAvailable.mockResolvedValue(false);

    await createProgram().parseAsync(['node', 'sfdt', 'explain', 'logs/deploy.log']);

    expect(print.info).toHaveBeenCalledWith(expect.stringContaining('not available'));
    expect(runAiPrompt).not.toHaveBeenCalled();
  });

  it('errors when file is not found', async () => {
    fs.pathExists.mockResolvedValue(false);

    await createProgram().parseAsync(['node', 'sfdt', 'explain', 'nonexistent.log']);

    expect(print.error).toHaveBeenCalledWith(expect.stringContaining('Log file not found'));
    expect(process.exitCode).toBe(1);
  });

  it('finds latest log when no file arg is given', async () => {
    fs.pathExists.mockResolvedValue(true);
    glob.mockResolvedValue(['/project/logs/deploy-old.log', '/project/logs/deploy-new.log']);
    fs.stat
      .mockResolvedValueOnce({ mtimeMs: 1000 })
      .mockResolvedValueOnce({ mtimeMs: 2000 });
    fs.readFile.mockResolvedValue('Latest log content');
    isAiAvailable.mockResolvedValue(true);
    runAiPrompt.mockResolvedValue({ stdout: 'result', exitCode: 0 });

    await createProgram().parseAsync(['node', 'sfdt', 'explain', '--latest']);

    expect(print.info).toHaveBeenCalledWith(expect.stringContaining('latest deploy log: logs/deploy-new.log'));
    expect(runAiPrompt).toHaveBeenCalled();
  });

  it('warns when log directory has no files', async () => {
    fs.pathExists.mockResolvedValue(true);
    glob.mockResolvedValue([]);

    await createProgram().parseAsync(['node', 'sfdt', 'explain']);

    expect(print.warning).toHaveBeenCalledWith(expect.stringContaining('No deploy log'));
    expect(process.exitCode).toBe(1);
  });

  it('sets exitCode 1 on failure', async () => {
    loadConfig.mockRejectedValue(new Error('no config'));

    await createProgram().parseAsync(['node', 'sfdt', 'explain', 'file.log']);

    expect(print.error).toHaveBeenCalledWith(expect.stringContaining('no config'));
    expect(process.exitCode).toBe(1);
  });

  it('U063: a --json deploy result is read structurally and the AI gets its failures, not the raw JSON', async () => {
    const json = realFs.readFileSync(new URL('../fixtures/sf-2.161.16/deploy-start-failed.json', import.meta.url), 'utf8');
    fs.pathExists.mockResolvedValue(true);
    fs.readFile.mockResolvedValue(json);
    isAiAvailable.mockResolvedValue(true);
    runAiPrompt.mockResolvedValue({ stdout: 'analysis', exitCode: 0 });

    await createProgram().parseAsync(['node', 'sfdt', 'explain', 'logs/deploy.json']);

    expect(print.header).toHaveBeenCalledWith('Deploy Result (structured)');
    expect(print.step).toHaveBeenCalledWith(
      expect.stringContaining('ApexClass AccountService (classes/AccountService.cls:12:9): Variable does not exist: accountRepo'),
    );
    const prompt = runAiPrompt.mock.calls[0][0];
    expect(prompt).toContain('## STRUCTURED DEPLOY RESULT');
    expect(prompt).toContain('"methodName": "createsInvoice"');
    expect(prompt).not.toContain('componentSuccesses');
  });

  it('U065: with no file, explain picks the newest deploy log, not a newer log of another kind', async () => {
    fs.pathExists.mockResolvedValue(true);
    glob.mockResolvedValue(['/project/logs/deploy-latest.log', '/project/logs/notes.txt']);
    fs.stat.mockImplementation(async (p) => ({ mtimeMs: p.endsWith('notes.txt') ? 9000 : 1000 }));
    fs.readFile.mockResolvedValue('deploy output');
    isAiAvailable.mockResolvedValue(false);

    await createProgram().parseAsync(['node', 'sfdt', 'explain']);

    expect(fs.readFile).toHaveBeenCalledWith('/project/logs/deploy-latest.log', 'utf8');
    expect(fs.readFile).not.toHaveBeenCalledWith('/project/logs/notes.txt', 'utf8');
    expect(print.info).toHaveBeenCalledWith(expect.stringContaining('latest deploy log: logs/deploy-latest.log'));
  });

  it('U065: with no deploy log, explain says so and how to get one instead of reading another log', async () => {
    fs.pathExists.mockResolvedValue(true);
    glob.mockResolvedValue(['/project/logs/notes.txt']);
    fs.stat.mockResolvedValue({ mtimeMs: 1000 });

    await createProgram().parseAsync(['node', 'sfdt', 'explain']);

    expect(fs.readFile).not.toHaveBeenCalled();
    expect(print.warning).toHaveBeenCalledWith(expect.stringContaining('No deploy log'));
    expect(print.info).toHaveBeenCalledWith(expect.stringContaining('sf project deploy report --use-most-recent --json'));
    expect(process.exitCode).toBe(1);
  });
});

describe('explain on a large log', () => {
  it('U065: 20 old errors at the start of a large plain-text log do not hide the coverage failure at its end', async () => {
    loadConfig.mockResolvedValue({ ...defaultConfig, features: { ai: false } });
    fs.pathExists.mockResolvedValue(true);
    const old = Array.from({ length: 20 }, (_, i) => `Invalid type: Old${i}\n`).join('');
    const filler = 'deploying...\n'.repeat(45 * 1024);
    fs.readFile.mockResolvedValue(
      `${old}${filler}Average test coverage across all Apex Classes and Triggers is 61%\n`,
    );

    await createProgram().parseAsync(['node', 'sfdt', 'explain', 'logs/deploy.log']);

    const steps = print.step.mock.calls.map((c) => c[0]);
    expect(steps).toEqual(['• Overall coverage is 61% — below the 75% org requirement.']);
    expect(print.warning).toHaveBeenCalledWith(expect.stringContaining('only the tail will be analyzed'));
  });

  it('U063: a structured result over the plain-text size cap is still read whole', async () => {
    loadConfig.mockResolvedValue({ ...defaultConfig, features: { ai: false } });
    fs.pathExists.mockResolvedValue(true);
    const failure = { componentType: 'ApexClass', fullName: 'First', problem: 'Invalid type: Missing' };
    fs.readFile.mockResolvedValue(
      JSON.stringify({ status: 1, result: { status: 'Failed', details: { componentFailures: [failure], pad: 'x'.repeat(600 * 1024) } } }),
    );

    await createProgram().parseAsync(['node', 'sfdt', 'explain', 'logs/deploy.json']);

    expect(print.step).toHaveBeenCalledWith(expect.stringContaining('ApexClass First: Invalid type: Missing'));
    expect(print.warning).not.toHaveBeenCalled();
  });
});

describe('explain guards', () => {
  it('keeps the tail of a log over the size cap', async () => {
    fs.pathExists.mockResolvedValue(true);
    fs.readFile.mockResolvedValue(`HEAD_MARKER${'x'.repeat(512 * 1024)}TAIL_MARKER`);
    isAiAvailable.mockResolvedValue(true);
    runAiPrompt.mockResolvedValue({ stdout: '', exitCode: 0 });
    await createProgram().parseAsync(['node', 'sfdt', 'explain', 'logs/deploy.log']);
    const prompt = runAiPrompt.mock.calls[0][0];
    expect(prompt).toContain('TAIL_MARKER');
    expect(prompt).not.toContain('HEAD_MARKER');
  });
});
