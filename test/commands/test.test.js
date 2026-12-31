import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, it, expect, vi, beforeEach, afterAll } from 'vitest';
import { Command } from 'commander';

vi.mock('../../src/lib/config.js', () => ({
  loadConfig: vi.fn(),
}));

vi.mock('../../src/lib/script-runner.js', () => ({
  runScript: vi.fn(),
}));

vi.mock('execa', () => ({ execa: vi.fn() }));

vi.mock('../../src/lib/ai.js', () => ({
  isAiAvailable: vi.fn(),
  runAiPrompt: vi.fn(),
  providerSupportsAgenticTools: vi.fn(() => true),
}));

vi.mock('../../src/lib/ai-context.js', () => ({
  gatherLatestTestResults: vi.fn(),
  frameProvidedContext: vi.fn(() => '\n[context]'),
  resolveLogDir: vi.fn(() => '/project/logs'),
}));

vi.mock('inquirer', () => ({
  default: { prompt: vi.fn() },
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
import { runScript } from '../../src/lib/script-runner.js';
import { isAiAvailable, runAiPrompt, providerSupportsAgenticTools } from '../../src/lib/ai.js';
import { gatherLatestTestResults, resolveLogDir } from '../../src/lib/ai-context.js';
import inquirer from 'inquirer';
import { print } from '../../src/lib/output.js';
import { registerTestCommand } from '../../src/commands/test.js';
import { SF_COMMAND_FLAGS } from '../helpers/sf-flags.js';

afterAll(() => {
  process.stdin.isTTY = ORIGINAL_TTY;
  if (ORIGINAL_NON_INTERACTIVE === undefined) delete process.env.SFDT_NON_INTERACTIVE;
  else process.env.SFDT_NON_INTERACTIVE = ORIGINAL_NON_INTERACTIVE;
});

function createProgram() {
  const program = new Command();
  program.exitOverride();
  registerTestCommand(program);
  return program;
}

const ORIGINAL_TTY = process.stdin.isTTY;
const ORIGINAL_NON_INTERACTIVE = process.env.SFDT_NON_INTERACTIVE;

beforeEach(() => {
  vi.resetAllMocks();
  resolveLogDir.mockReturnValue('/project/logs');
  process.exitCode = undefined;
  process.stdin.isTTY = true;
  delete process.env.SFDT_NON_INTERACTIVE;
  loadConfig.mockResolvedValue({
    _projectRoot: '/project',
    defaultOrg: 'dev',
    features: { ai: true },
  });
  providerSupportsAgenticTools.mockReturnValue(true);
});

describe('test command', () => {
  it('runs enhanced-test-runner.sh by default', async () => {
    runScript.mockResolvedValue({ exitCode: 0 });

    await createProgram().parseAsync(['node', 'sfdt', 'test']);

    expect(runScript).toHaveBeenCalledWith(
      'core/enhanced-test-runner.sh',
      expect.any(Object),
      expect.objectContaining({ cwd: '/project' }),
    );
    expect(print.success).toHaveBeenCalled();
  });

  it('U076: --class-names runs only those classes and forces RunSpecifiedTests over the configured test level', async () => {
    loadConfig.mockResolvedValue({
      _projectRoot: '/project',
      defaultOrg: 'dev',
      features: { ai: true },
      testConfig: { testLevel: 'RunLocalTests' },
    });
    runScript.mockResolvedValue({ exitCode: 0 });

    await createProgram().parseAsync(['node', 'sfdt', 'test', '--class-names', ' A_Test, B_Test ,C_Test']);

    expect(runScript).toHaveBeenCalledWith(
      'core/enhanced-test-runner.sh',
      expect.any(Object),
      expect.objectContaining({
        env: { SFDT_TEST_CLASSES: 'A_Test,B_Test,C_Test', SFDT_TEST_SUITES: '', SFDT_TEST_METHODS: '', SFDT_TEST_LEVEL: 'RunSpecifiedTests' },
      }),
    );
  });

  const envOf = async (...flags) => {
    runScript.mockResolvedValue({ exitCode: 0 });
    await createProgram().parseAsync(['node', 'sfdt', 'test', ...flags]);
    return runScript.mock.calls[0]?.[2].env;
  };

  it('U078: --suite-names runs those suites in place of the configured classes', async () => {
    expect(await envOf('--suite-names', 'Smoke Suite, Nightly')).toEqual({
      SFDT_TEST_CLASSES: '',
      SFDT_TEST_SUITES: 'Smoke Suite,Nightly',
      SFDT_TEST_METHODS: '',
      SFDT_TEST_LEVEL: 'RunSpecifiedTests',
    });
  });

  it('U078: --tests without --logic runs those methods through the Apex runner', async () => {
    expect(await envOf('--tests', 'A_Test.one, A_Test.two')).toEqual({
      SFDT_TEST_CLASSES: '',
      SFDT_TEST_SUITES: '',
      SFDT_TEST_METHODS: 'A_Test.one,A_Test.two',
      SFDT_TEST_LEVEL: 'RunSpecifiedTests',
    });
    expect(execa).not.toHaveBeenCalled();
  });

  it.each(['RunLocalTests', 'RunAllTestsInOrg', 'RunSpecifiedTests'])('U078: --test-level %s without --logic sets the level of the Apex run', async (level) => {
    expect(await envOf('--test-level', level)).toEqual({ SFDT_TEST_LEVEL: level });
  });

  it('U078: --test-level RunSpecifiedTests with --class-names is the same run as --class-names alone', async () => {
    expect(await envOf('--test-level', 'RunSpecifiedTests', '--class-names', 'A_Test')).toMatchObject({
      SFDT_TEST_CLASSES: 'A_Test',
      SFDT_TEST_LEVEL: 'RunSpecifiedTests',
    });
  });

  it.each([
    [['--test-level', 'RunLocalTests', '--class-names', 'A_Test'], /--test-level RunLocalTests.*--class-names/],
    [['--test-level', 'RunAllTestsInOrg', '--tests', 'A_Test.one'], /--test-level RunAllTestsInOrg.*--tests/],
    [['--test-level', 'RunLocalTests', '--suite-names', 'Nightly'], /--test-level RunLocalTests.*--suite-names/],
    [['--class-names', 'A_Test', '--suite-names', 'Nightly'], /--class-names.*--suite-names/],
    [['--class-names', 'A_Test', '--tests', 'A_Test.one'], /--class-names.*--tests/],
    [['--test-level', 'NoTestRun'], /--test-level must be one of RunLocalTests, RunAllTestsInOrg, RunSpecifiedTests/],
    [['--class-names', 'A_Test,-x'], /starts with a dash/],
    [['--org', '--json', '--class-names', 'A_Test'], /starts with a dash/],
  ])('U078: %j is refused and nothing runs', async (flags, message) => {
    expect(await envOf(...flags)).toBeUndefined();
    expect(print.error).toHaveBeenCalledWith(expect.stringMatching(message));
    expect(process.exitCode).toBe(1);
  });

  it('does not set SFDT_TEST_CLASSES when --class-names is omitted', async () => {
    runScript.mockResolvedValue({ exitCode: 0 });

    await createProgram().parseAsync(['node', 'sfdt', 'test']);

    expect(runScript).toHaveBeenCalledWith(
      'core/enhanced-test-runner.sh',
      expect.any(Object),
      expect.objectContaining({ env: {} }),
    );
  });

  it('offers AI analysis on test failure when AI enabled', async () => {
    runScript.mockRejectedValueOnce(new Error('tests failed'));
    isAiAvailable.mockResolvedValue(true);
    inquirer.prompt.mockResolvedValue({ analyzeFailure: true });
    runAiPrompt.mockResolvedValue({ stdout: 'analysis', exitCode: 0 });

    await createProgram().parseAsync(['node', 'sfdt', 'test']);

    expect(inquirer.prompt).toHaveBeenCalled();
    expect(runAiPrompt).toHaveBeenCalledWith(
      expect.stringContaining('Apex test failures'),
      expect.any(Object),
    );
    expect(process.exitCode).toBe(1);
  });

  it('skips AI analysis when user declines', async () => {
    runScript.mockRejectedValueOnce(new Error('tests failed'));
    isAiAvailable.mockResolvedValue(true);
    inquirer.prompt.mockResolvedValue({ analyzeFailure: false });

    await createProgram().parseAsync(['node', 'sfdt', 'test']);

    expect(runAiPrompt).not.toHaveBeenCalled();
    expect(process.exitCode).toBe(1);
  });

  it('skips AI prompt when AI is disabled', async () => {
    loadConfig.mockResolvedValue({
      _projectRoot: '/project',
      defaultOrg: 'dev',
      features: { ai: false },
    });
    runScript.mockRejectedValueOnce(new Error('tests failed'));

    await createProgram().parseAsync(['node', 'sfdt', 'test']);

    expect(inquirer.prompt).not.toHaveBeenCalled();
    expect(process.exitCode).toBe(1);
  });

  it('skips AI analysis entirely in --dry-run even if the dry-run "fails"', async () => {
    runScript.mockRejectedValueOnce(new Error('tests failed'));
    isAiAvailable.mockResolvedValue(true);

    await createProgram().parseAsync(['node', 'sfdt', 'test', '--dry-run']);

    expect(inquirer.prompt).not.toHaveBeenCalled();
    expect(process.exitCode).toBeUndefined();
  });

  it('sets the error exit code when the top-level loadConfig throws', async () => {
    loadConfig.mockRejectedValue(new Error('no config'));

    await createProgram().parseAsync(['node', 'sfdt', 'test']);

    expect(print.error).toHaveBeenCalledWith(expect.stringContaining('no config'));
    expect(process.exitCode).toBe(1);
  });

  describe('--logic (unified Apex + Flow tests)', () => {
    it('runs `sf logic run test` and never touches the shell test runner', async () => {
      execa.mockResolvedValue({ exitCode: 0 });

      await createProgram().parseAsync([
        'node', 'sfdt', 'test', '--logic', '--org', 'qa', '--test-level', 'RunSpecifiedTests',
        '--tests', 'FooTest,FlowTesting.MyFlow', '--code-coverage',
      ]);

      expect(runScript).not.toHaveBeenCalled();
      expect(execa).toHaveBeenCalledWith(
        'sf',
        [
          'logic', 'run', 'test', '--target-org', 'qa', '--wait', '30',
          '--test-level', 'RunSpecifiedTests', '--tests', 'FooTest,FlowTesting.MyFlow', '--code-coverage',
          '--output-dir', expect.stringMatching(/logs.logic-results.[\dTZ-]+$/),
        ],
        { stdout: ['inherit', 'pipe'], stderr: ['inherit', 'pipe'], all: true },
      );
      expect(print.success).toHaveBeenCalled();
      expect(process.exitCode).toBeUndefined();
    });

    it('fails a "passing" run that executed zero tests', async () => {
      execa.mockResolvedValue({ exitCode: 0, all: 'Test Summary\nTests Ran        0' });

      await createProgram().parseAsync(['node', 'sfdt', 'test', '--logic', '--tests', 'NopeTest']);

      expect(print.error).toHaveBeenCalledWith(expect.stringContaining('Zero tests were run'));
      expect(print.error).toHaveBeenCalledWith(expect.stringContaining('NopeTest'));
      expect(print.success).not.toHaveBeenCalled();
      expect(process.exitCode).toBe(1);
    });

    it.each([
      [0, 'Tests Ran        12', 1],
      [12, 'Tests Ran        0', undefined],
    ])('takes the number of tests from the result file (%s), and not from the printed text', async (testsRan, all, exitCode) => {
      const logs = mkdtempSync(path.join(tmpdir(), 'sfdt-logic-'));
      resolveLogDir.mockReturnValue(logs);
      execa.mockImplementation(async (_cmd, args) => {
        const dir = args[args.indexOf('--output-dir') + 1];
        mkdirSync(dir, { recursive: true });
        writeFileSync(path.join(dir, 'test-result-707000000000001-codecoverage.json'), '[]');
        writeFileSync(path.join(dir, 'test-result-707000000000001.json'), JSON.stringify({ summary: { testsRan }, tests: [] }));
        return { exitCode: 0, all };
      });
      try {
        await createProgram().parseAsync(['node', 'sfdt', 'test', '--logic']);
        expect(process.exitCode).toBe(exitCode);
        expect(print.success).toHaveBeenCalledTimes(testsRan ? 1 : 0);
      } finally {
        rmSync(logs, { recursive: true, force: true });
      }
    });

    it('allows a zero-test run with --allow-zero-tests', async () => {
      execa.mockResolvedValue({ exitCode: 0, all: 'Tests Ran        0' });

      await createProgram().parseAsync(['node', 'sfdt', 'test', '--logic', '--allow-zero-tests']);

      expect(print.success).toHaveBeenCalled();
      expect(process.exitCode).toBeUndefined();
    });

    it('falls back to config.defaultOrg when --org is omitted', async () => {
      execa.mockResolvedValue({ exitCode: 0 });

      await createProgram().parseAsync(['node', 'sfdt', 'test', '--logic']);

      expect(execa).toHaveBeenCalledWith('sf', expect.arrayContaining(['--target-org', 'dev']), expect.any(Object));
    });

    it('prints the command and does not run it in --dry-run', async () => {
      await createProgram().parseAsync(['node', 'sfdt', 'test', '--logic', '--dry-run']);

      expect(execa).not.toHaveBeenCalled();
      expect(print.info).toHaveBeenCalledWith(expect.stringContaining('sf logic run test'));
    });

    it('sets the error exit code when logic tests fail', async () => {
      execa.mockRejectedValue(Object.assign(new Error('failing tests'), { exitCode: 1 }));

      await createProgram().parseAsync(['node', 'sfdt', 'test', '--logic']);

      expect(print.error).toHaveBeenCalledWith(expect.stringContaining('Logic tests failed'));
      expect(process.exitCode).toBe(1);
    });

    it('errors clearly on an invalid --test-level (no execa call)', async () => {
      await createProgram().parseAsync(['node', 'sfdt', 'test', '--logic', '--test-level', 'Bogus']);

      expect(execa).not.toHaveBeenCalled();
      expect(print.error).toHaveBeenCalledWith(expect.stringContaining('Invalid --test-level'));
      expect(process.exitCode).toBe(1);
    });

    it('captures output and offers AI analysis on failure, injecting the captured run output', async () => {
      execa.mockRejectedValue(Object.assign(new Error('failed'), { exitCode: 1, all: 'LOGIC RUN OUTPUT: 1 failure' }));
      isAiAvailable.mockResolvedValue(true);
      inquirer.prompt.mockResolvedValue({ analyzeFailure: true });
      runAiPrompt.mockResolvedValue({ stdout: '', exitCode: 0 });

      await createProgram().parseAsync(['node', 'sfdt', 'test', '--logic']);

      expect(execa).toHaveBeenCalledWith(
        'sf',
        expect.any(Array),
        expect.objectContaining({ all: true }),
      );
      expect(gatherLatestTestResults).not.toHaveBeenCalled();
      expect(runAiPrompt).toHaveBeenCalledWith(
        expect.stringContaining('[context]'),
        expect.any(Object),
      );
      expect(process.exitCode).toBe(1);
    });

    it('still captures output but skips AI when features.ai is off', async () => {
      loadConfig.mockResolvedValue({ _projectRoot: '/project', defaultOrg: 'dev', features: { ai: false } });
      execa.mockRejectedValue(Object.assign(new Error('failed'), { exitCode: 1 }));

      await createProgram().parseAsync(['node', 'sfdt', 'test', '--logic']);

      expect(execa).toHaveBeenCalledWith(
        'sf',
        expect.any(Array),
        expect.objectContaining({ stdout: ['inherit', 'pipe'], all: true }),
      );
      expect(inquirer.prompt).not.toHaveBeenCalled();
      expect(runAiPrompt).not.toHaveBeenCalled();
      expect(process.exitCode).toBe(1);
    });
  });

  describe('http AI provider (non-agentic)', () => {
    beforeEach(() => {
      providerSupportsAgenticTools.mockReturnValue(false);
      runScript.mockRejectedValueOnce(new Error('tests failed'));
      isAiAvailable.mockResolvedValue(true);
      inquirer.prompt.mockResolvedValue({ analyzeFailure: true });
    });

    it('injects gathered test results into the prompt and prints the analysis', async () => {
      gatherLatestTestResults.mockResolvedValue('RESULTS BLOB');
      runAiPrompt.mockResolvedValue({ stdout: 'the analysis', exitCode: 0 });
      const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

      await createProgram().parseAsync(['node', 'sfdt', 'test']);

      expect(gatherLatestTestResults).toHaveBeenCalled();
      expect(runAiPrompt).toHaveBeenCalledWith(
        expect.stringContaining('[context]'),
        expect.objectContaining({ interactive: false }),
      );
      expect(logSpy.mock.calls.map((c) => String(c[0])).join('\n')).toContain('the analysis');
      logSpy.mockRestore();
    });

    it('warns when there are no test-result files to inject', async () => {
      gatherLatestTestResults.mockResolvedValue(null);
      runAiPrompt.mockResolvedValue({ stdout: '', exitCode: 0 });

      await createProgram().parseAsync(['node', 'sfdt', 'test']);

      expect(print.warning).toHaveBeenCalledWith(expect.stringContaining('no test-result files'));
    });

    it('surfaces an AI error on a non-zero exit code', async () => {
      gatherLatestTestResults.mockResolvedValue('RESULTS');
      runAiPrompt.mockResolvedValue({ stdout: '', stderr: 'model down', exitCode: 1 });

      await createProgram().parseAsync(['node', 'sfdt', 'test']);

      expect(print.error).toHaveBeenCalledWith('model down');
    });
  });
});

describe('AI failure analysis after an Apex test failure', () => {
  beforeEach(() => {
    runScript.mockRejectedValueOnce(new Error('tests failed'));
    isAiAvailable.mockResolvedValue(true);
    inquirer.prompt.mockResolvedValue({ analyzeFailure: true });
    runAiPrompt.mockResolvedValue({ stdout: '', exitCode: 0 });
  });

  it('U079: grants the agent sf apex run test and sf apex get test, commands the installed CLI has', async () => {
    await createProgram().parseAsync(['node', 'sfdt', 'test']);

    const { allowedTools } = runAiPrompt.mock.calls[0][1];
    const bashGrants = allowedTools.filter((t) => t.startsWith('Bash('));
    expect(bashGrants).toEqual(['Bash(sf apex run test:*)', 'Bash(sf apex get test:*)']);
    for (const grant of bashGrants) {
      const words = grant.slice('Bash('.length, -':*)'.length).split(' ');
      expect(words[0]).toBe('sf');
      expect(SF_COMMAND_FLAGS.has(words.slice(1).join(':')), grant).toBe(true);
    }
  });

  it('U079: a run with no terminal skips the prompt and the analysis', async () => {
    process.stdin.isTTY = undefined;

    await createProgram().parseAsync(['node', 'sfdt', 'test']);

    expect(inquirer.prompt).not.toHaveBeenCalled();
    expect(runAiPrompt).not.toHaveBeenCalled();
    expect(print.info).toHaveBeenCalledWith(expect.stringMatching(/non-interactive/i));
    expect(process.exitCode).toBe(1);
  });

  it('U079: SFDT_NON_INTERACTIVE=true skips the prompt even at a terminal', async () => {
    process.env.SFDT_NON_INTERACTIVE = 'true';

    await createProgram().parseAsync(['node', 'sfdt', 'test']);

    expect(inquirer.prompt).not.toHaveBeenCalled();
    expect(runAiPrompt).not.toHaveBeenCalled();
    expect(process.exitCode).toBe(1);
  });

  it('U079: --logic follows the same rule when non-interactive', async () => {
    process.env.SFDT_NON_INTERACTIVE = 'true';
    execa.mockRejectedValue(Object.assign(new Error('failed'), { exitCode: 1, all: 'LOGIC RUN OUTPUT' }));

    await createProgram().parseAsync(['node', 'sfdt', 'test', '--logic']);

    expect(inquirer.prompt).not.toHaveBeenCalled();
    expect(runAiPrompt).not.toHaveBeenCalled();
  });
});
