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
    readJson: vi.fn(),
    stat: vi.fn(),
    realpath: async (p) => p,
  },
}));

vi.mock('glob', () => ({
  glob: vi.fn(),
}));

vi.mock('../../src/lib/ai.js', async (importActual) => {
  const { getConfiguredProvider, getHttpConfig, promptArgumentLimitBytes, providerPromptBytes } = await importActual();
  return {
    isAiAvailable: vi.fn(),
    aiUnavailableMessage: vi.fn().mockReturnValue('AI provider not available'),
    runAiPrompt: vi.fn(),
    getConfiguredProvider,
    getHttpConfig,
    promptArgumentLimitBytes,
    providerPromptBytes,
  };
});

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
import { isAiAvailable, aiUnavailableMessage, runAiPrompt, promptArgumentLimitBytes, providerPromptBytes } from '../../src/lib/ai.js';
import { print } from '../../src/lib/output.js';
import { TRUST_ENV_VAR } from '../../src/lib/config-trust.js';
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

    const read = fs.readFile.mock.calls.map(([file]) => file);
    expect(read).toContain('/project/logs/deploy-latest.log');
    expect(read).not.toContain('/project/logs/notes.txt');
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

describe('a structured result larger than the AI provider takes (U063)', () => {
  const failure = (i, problem = 'Invalid type: Missing') => ({
    componentType: 'ApexClass',
    fullName: `Class${i}`,
    fileName: `classes/Class${i}.cls`,
    lineNumber: i,
    problem,
  });
  const failedTest = { name: 'BillingTest', methodName: 'pays', message: 'Assertion Failed', stackTrace: 'line 1' };

  async function explain(componentFailures, config = {}) {
    const conf = { ...defaultConfig, ...config };
    loadConfig.mockResolvedValue(conf);
    fs.pathExists.mockResolvedValue(true);
    fs.readFile.mockResolvedValue(
      JSON.stringify({ status: 1, result: { status: 'Failed', details: { componentFailures, runTestResult: { failures: [failedTest] } } } }),
    );
    isAiAvailable.mockResolvedValue(true);
    runAiPrompt.mockResolvedValue({ stdout: 'analysis', exitCode: 0 });
    await createProgram().parseAsync(['node', 'sfdt', 'explain', 'logs/deploy.json']);
    expect(print.error).not.toHaveBeenCalled();
    const prompt = runAiPrompt.mock.calls[0][0];
    return { prompt, bytes: providerPromptBytes(prompt), limit: promptArgumentLimitBytes(conf) };
  }

  it('U063: 1,000 failures are cut to what the provider takes, and the command says how many are left out', async () => {
    const { prompt, bytes, limit } = await explain(Array.from({ length: 1000 }, (_, i) => failure(i)));

    expect(bytes).toBeLessThanOrEqual(limit);
    expect(bytes).toBeGreaterThan(limit * 0.95);
    expect(prompt).toContain('"Class0"');
    expect(prompt).toContain('BillingTest');
    const omitted = Number(prompt.match(/"omittedToFit": \{\s*"componentFailures": (\d+)/)[1]);
    expect(prompt.match(/"name": "Class\d+"/g)).toHaveLength(1000 - omitted);
    expect(print.warning).toHaveBeenCalledWith(
      `The deploy result is too large for the AI provider: ${omitted} component failures left out of the AI analysis.`,
    );
  });

  it('U063: one very long message is cut, not dropped', async () => {
    const { prompt, bytes, limit } = await explain([failure(1, `Start ${'x'.repeat(200 * 1024)}`)]);

    expect(bytes).toBeLessThanOrEqual(limit);
    expect(prompt).toContain('"problem": "Start xxx');
    expect(prompt).toContain('… (cut)');
    expect(print.warning).toHaveBeenCalledWith(expect.stringContaining('long messages were cut'));
  });

  it('U063: a project context over the limit is left out, and the failures still reach the AI', async () => {
    const testClasses = Array.from({ length: 7000 }, (_, i) => `SomeLongNamedTest${i}`);
    const { prompt, bytes, limit } = await explain([failure(1)], { testConfig: { testClasses } });

    expect(bytes).toBeLessThanOrEqual(limit);
    expect(prompt).toContain('"Class1"');
    expect(prompt).toContain('## STRUCTURED DEPLOY RESULT');
    expect(prompt).not.toContain('SomeLongNamedTest1');
    expect(prompt).not.toContain('omittedToFit');
    expect(print.warning.mock.calls).toEqual([
      ['The project context is too large for the AI provider and was left out of the AI analysis.'],
    ]);
    expect(process.exitCode).toBeUndefined();
  });

  it('U063: a project context of any size never pushes every failure out', async () => {
    const all = Array.from({ length: 3 }, (_, i) => failure(i));
    for (let size = 122000; size <= 131000; size += 100) {
      vi.clearAllMocks();
      const { prompt, bytes, limit } = await explain(all, { testConfig: { testClasses: ['T'.repeat(size)] } });
      expect(bytes).toBeLessThanOrEqual(limit);
      expect(prompt.match(/"name": "Class\d+"/g), `${size} characters of context`).toHaveLength(3);
      expect(prompt).not.toContain('omittedToFit');
    }
  });

  it('U063: a large project context stays when leaving it out sends no more of the failures', async () => {
    const huge = [failure(1, `Start ${'x'.repeat(200 * 1024)}`)];
    for (let size = 0; size <= 124000; size += 2000) {
      vi.clearAllMocks();
      const { prompt, bytes, limit } = await explain(huge, { testConfig: { testClasses: ['T'.repeat(size)] } });
      expect(bytes).toBeLessThanOrEqual(limit);
      expect(prompt).toContain('T'.repeat(size));
      expect(prompt).toContain('"problem": "Start xxx');
      expect(print.warning.mock.calls, `${size} characters of context`).toEqual([[expect.stringContaining('long messages were cut')]]);
    }
  });

  it('U063: a small project context stays when failures are cut', async () => {
    const { prompt } = await explain(Array.from({ length: 1000 }, (_, i) => failure(i)));
    expect(prompt).toContain('Org: dev');
    expect(prompt).toContain('omittedToFit');
  });

  it('U063: an explain prompt that is itself over the limit skips the AI, says so and does not fail', async () => {
    fs.pathExists.mockResolvedValue(true);
    loadConfig.mockResolvedValue({ ...defaultConfig, _configDir: '/project/.sfdt' });
    const result = JSON.stringify({ status: 1, result: { status: 'Failed', details: { componentFailures: [failure(1)] } } });
    fs.readFile.mockResolvedValue(result);
    fs.readJson.mockResolvedValue({ explain: 'long prompt '.repeat(20000) });
    vi.stubEnv(TRUST_ENV_VAR, '1');
    isAiAvailable.mockResolvedValue(true);

    await createProgram().parseAsync(['node', 'sfdt', 'explain', 'logs/deploy.json']);

    expect(runAiPrompt).not.toHaveBeenCalled();
    expect(print.step).toHaveBeenCalledWith(expect.stringContaining('ApexClass Class1'));
    expect(print.warning).toHaveBeenCalledWith(expect.stringMatching(/^The explain prompt does not fit in the 127 KB .* heuristic analysis only\.$/));
    expect(process.exitCode).toBeUndefined();
    vi.unstubAllEnvs();
  });

  it('U063: on Windows every quote and backslash counts twice, as the command line escapes them', () => {
    const plain = providerPromptBytes('abcd', 'linux');
    expect(providerPromptBytes('abcd', 'win32')).toBe(plain);
    expect(providerPromptBytes('a"\\"', 'win32')).toBe(plain + 3);
  });

  it('U063: a result that fits, or a provider without a limit, gets every failure', async () => {
    const small = await explain([failure(1), failure(2)]);
    expect(small.prompt).not.toContain('omittedToFit');
    runAiPrompt.mockClear();
    const http = await explain(Array.from({ length: 1000 }, (_, i) => failure(i)), { ai: { provider: 'http' } });
    expect(http.limit).toBeNull();
    expect(http.prompt.match(/"name": "Class\d+"/g)).toHaveLength(1000);
    expect(print.warning).not.toHaveBeenCalled();
  });
});

describe('explain guards', () => {
  it('keeps the tail of a log over the size cap', async () => {
    fs.pathExists.mockResolvedValue(true);
    fs.readFile.mockResolvedValue(`HEAD_MARKER${'x'.repeat(512 * 1024)}TAIL_MARKER`);
    isAiAvailable.mockResolvedValue(true);
    runAiPrompt.mockResolvedValue({ stdout: 'analysis', exitCode: 0 });
    await createProgram().parseAsync(['node', 'sfdt', 'explain', 'logs/deploy.log']);
    const prompt = runAiPrompt.mock.calls[0][0];
    expect(prompt).toContain('TAIL_MARKER');
    expect(prompt).not.toContain('HEAD_MARKER');
  });
});
