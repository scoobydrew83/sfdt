import { describe, it, expect, vi, beforeEach } from 'vitest';
import path from 'node:path';
import { Command } from 'commander';

vi.mock('../../src/lib/config.js', () => ({
  loadConfig: vi.fn(),
}));

vi.mock('../../src/lib/script-runner.js', () => ({
  runScript: vi.fn(),
}));

vi.mock('../../src/lib/ai.js', () => ({
  isAiAvailable: vi.fn(),
  runAiPrompt: vi.fn(),
  getConfiguredProvider: (config) => config?.ai?.provider || 'claude',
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
  emitJson: vi.fn(),
  emitJsonError: vi.fn(),
}));

vi.mock('../../src/lib/api-readiness.js', async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, scanApexReadiness: vi.fn() };
});

vi.mock('../../src/lib/test-hints.js', () => ({
  runTestHintsCheck: vi.fn(),
}));

vi.mock('../../src/lib/log-writer.js', () => ({
  writeLog: vi.fn(),
}));

vi.mock('../../src/lib/apexguru-runner.js', () => ({
  runApexGuruCheck: vi.fn(),
  persistApexGuruSnapshot: vi.fn(),
}));

import { loadConfig } from '../../src/lib/config.js';
import { runScript } from '../../src/lib/script-runner.js';
import { isAiAvailable, runAiPrompt } from '../../src/lib/ai.js';
import { print, emitJson, emitJsonError } from '../../src/lib/output.js';
import { scanApexReadiness } from '../../src/lib/api-readiness.js';
import { runApexGuruCheck, persistApexGuruSnapshot } from '../../src/lib/apexguru-runner.js';
import { writeLog } from '../../src/lib/log-writer.js';
import { runTestHintsCheck } from '../../src/lib/test-hints.js';
import { registerQualityCommand } from '../../src/commands/quality.js';

function createProgram() {
  const program = new Command();
  program.exitOverride();
  registerQualityCommand(program);
  return program;
}

const apexGuruSkipped = {
  id: 'apexguru',
  title: 'ApexGuru org-side analysis',
  status: 'skipped',
  summary: 'ApexGuru unavailable for dev (license/edition-gated): NOT_FOUND',
  findings: [],
};

beforeEach(() => {
  vi.resetAllMocks();
  process.exitCode = undefined;
  loadConfig.mockResolvedValue({
    _projectRoot: '/project',
    defaultOrg: 'dev',
    features: { ai: true },
  });
  runApexGuruCheck.mockResolvedValue(apexGuruSkipped);
  persistApexGuruSnapshot.mockResolvedValue('/project/logs/apexguru-latest.json');
});

describe('quality command', () => {
  it('runs code-analyzer by default', async () => {
    runScript.mockResolvedValue({ exitCode: 0, stdout: 'ok' });

    await createProgram().parseAsync(['node', 'sfdt', 'quality']);

    expect(runScript).toHaveBeenCalledTimes(1);
    expect(runScript).toHaveBeenCalledWith(
      'quality/code-analyzer.sh',
      expect.any(Object),
      expect.objectContaining({ interactive: false }),
    );
    expect(runScript.mock.calls[0][2].env).toEqual({});
  });

  it('passes SFDT_ANALYZER_INCLUDE_FIXES with --include-fixes (code-analyzer only)', async () => {
    runScript.mockResolvedValue({ exitCode: 0, stdout: 'ok' });

    await createProgram().parseAsync(['node', 'sfdt', 'quality', '--include-fixes']);

    expect(runScript).toHaveBeenCalledWith(
      'quality/code-analyzer.sh',
      expect.any(Object),
      expect.objectContaining({ env: { SFDT_ANALYZER_INCLUDE_FIXES: 'true' } }),
    );
  });

  it('passes SFDT_ANALYZER_OUTPUT_FILE with --output-file (code-analyzer only)', async () => {
    runScript.mockResolvedValue({ exitCode: 0, stdout: 'ok' });

    await createProgram().parseAsync(['node', 'sfdt', 'quality', '--output-file', 'results.sarif']);

    expect(runScript).toHaveBeenCalledWith(
      'quality/code-analyzer.sh',
      expect.any(Object),
      expect.objectContaining({ env: { SFDT_ANALYZER_OUTPUT_FILE: 'results.sarif' } }),
    );
  });

  it('runs only the code analyzer with --all (the test analyzer was removed)', async () => {
    runScript.mockResolvedValue({ exitCode: 0, stdout: 'ok' });

    await createProgram().parseAsync(['node', 'sfdt', 'quality', '--all']);

    expect(runScript).toHaveBeenCalledTimes(1);
    expect(runScript).toHaveBeenCalledWith(
      'quality/code-analyzer.sh',
      expect.any(Object),
      expect.any(Object),
    );
  });

  it('generates AI fix plan with --fix-plan', async () => {
    runScript.mockResolvedValue({ exitCode: 0, stdout: 'issues found' });
    isAiAvailable.mockResolvedValue(true);
    runAiPrompt.mockResolvedValue({ stdout: 'fix plan', exitCode: 0 });

    await createProgram().parseAsync(['node', 'sfdt', 'quality', '--fix-plan']);

    expect(runAiPrompt).toHaveBeenCalledWith(
      expect.stringContaining('Quality Report'),
      expect.objectContaining({ aiEnabled: true }),
    );
  });

  it('U154: without a terminal the fix plan is one printed answer, never an AI session that waits for input', async () => {
    runScript.mockResolvedValue({ exitCode: 0, stdout: 'issues found' });
    isAiAvailable.mockResolvedValue(true);
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.stubEnv('SFDT_NON_INTERACTIVE', 'true');
    try {
      runAiPrompt.mockResolvedValue({ stdout: 'fix this first', exitCode: 0 });
      await createProgram().parseAsync(['node', 'sfdt', 'quality', '--fix-plan']);
      expect(runAiPrompt).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ interactive: false }));
      expect(log).toHaveBeenCalledWith('fix this first');

      runAiPrompt.mockResolvedValue({ stdout: 'half an', stderr: 'no session', exitCode: 1 });
      await createProgram().parseAsync(['node', 'sfdt', 'quality', '--fix-plan']);
      expect(print.warning).toHaveBeenCalledWith('The AI provider failed: no session.');
      expect(log).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllEnvs();
      log.mockRestore();
    }
  });

  it('warns when AI unavailable for --fix-plan', async () => {
    runScript.mockResolvedValue({ exitCode: 0, stdout: '' });
    isAiAvailable.mockResolvedValue(false);

    await createProgram().parseAsync(['node', 'sfdt', 'quality', '--fix-plan']);

    expect(print.warning).toHaveBeenCalledWith(expect.stringContaining('not available'));
  });

  it('handles analyzer errors gracefully', async () => {
    const err = new Error('analyzer crashed');
    err.stdout = 'partial output';
    runScript.mockRejectedValue(err);

    await createProgram().parseAsync(['node', 'sfdt', 'quality']);

    expect(print.warning).toHaveBeenCalledWith(expect.stringContaining('found issues'));
  });

  it('warns when the analyzer reports the scan as skipped (scanner not installed)', async () => {
    const stubLine = JSON.stringify({
      status: 'skipped',
      reason: 'sf code-analyzer not installed',
      result: [],
      _sfdt_unavailable: 'sf scanner plugin not installed. Run: sf plugins install @salesforce/sfdx-scanner',
    });
    runScript.mockResolvedValue({ exitCode: 0, stdout: `some log output\n${stubLine}` });

    await createProgram().parseAsync(['node', 'sfdt', 'quality']);

    expect(print.warning).toHaveBeenCalledWith(
      expect.stringContaining('sf code-analyzer not installed'),
    );
    expect(print.warning).toHaveBeenCalledWith(
      expect.stringContaining('sf plugins install code-analyzer'),
    );
    expect(process.exitCode).toBeUndefined();
    expect(print.error).not.toHaveBeenCalled();
  });

  it('warns via legacy _sfdt_unavailable marker without status field', async () => {
    const stubLine = JSON.stringify({
      status: 0,
      result: [],
      _sfdt_unavailable: 'sf scanner plugin not installed. Run: sf plugins install @salesforce/sfdx-scanner',
    });
    runScript.mockResolvedValue({ exitCode: 0, stdout: stubLine });

    await createProgram().parseAsync(['node', 'sfdt', 'quality']);

    expect(print.warning).toHaveBeenCalledWith(expect.stringContaining('SKIPPED'));
    expect(process.exitCode).toBeUndefined();
  });

  it('does not print the skipped warning for a real scan result', async () => {
    const scanLine = JSON.stringify({ status: 0, result: [{ fileName: 'A.cls', violations: [] }] });
    runScript.mockResolvedValue({ exitCode: 0, stdout: `log\n${scanLine}` });
    runApexGuruCheck.mockResolvedValue({ ...apexGuruSkipped, status: 'ok', summary: 'ApexGuru found no issues in 1/1 class(es)' });

    await createProgram().parseAsync(['node', 'sfdt', 'quality']);

    expect(print.warning).not.toHaveBeenCalled();
    expect(print.success).toHaveBeenCalledWith(expect.stringContaining('completed.'));
  });

  it('still warns about skipped scan when the analyzer exits non-zero', async () => {
    const stubLine = JSON.stringify({
      status: 'skipped',
      reason: 'sf code-analyzer not installed',
      result: [],
      _sfdt_unavailable: 'sf scanner plugin not installed. Run: sf plugins install @salesforce/sfdx-scanner',
    });
    const err = new Error('config issues found');
    err.stdout = `partial output\n${stubLine}`;
    runScript.mockRejectedValue(err);

    await createProgram().parseAsync(['node', 'sfdt', 'quality']);

    expect(print.warning).toHaveBeenCalledWith(
      expect.stringContaining('sf code-analyzer not installed'),
    );
    expect(print.warning).toHaveBeenCalledWith(expect.stringContaining('found issues'));
  });
});

describe('quality: the result of the plain run', () => {
  const RESULT = JSON.stringify({
    violationCounts: { total: 1 },
    versions: { 'code-analyzer': '0.54.0', pmd: '0.48.0' },
    violations: [{ rule: 'R', engine: 'pmd', severity: 2, primaryLocationIndex: 0, locations: [{ file: 'a.cls', startLine: 3 }], message: 'm' }],
  });

  it('U088: stores the parsed scan as the quality log of the project', async () => {
    runScript.mockResolvedValue({ exitCode: 0, stdout: `banner\n${RESULT}\n` });

    await createProgram().parseAsync(['node', 'sfdt', 'quality', '--skip-apexguru']);

    expect(writeLog).toHaveBeenCalledWith(
      '/project/logs',
      'quality',
      expect.objectContaining({ status: 'FAIL', summary: { critical: 0, high: 1, medium: 0, low: 0 } }),
      expect.objectContaining({ org: 'dev', exitCode: 0 }),
    );
    expect(print.info).toHaveBeenCalledWith('Code Analyzer found 1 violation(s): 0 critical, 1 high, 0 moderate, 0 low, 0 info.');
    expect(process.exitCode).toBeUndefined();
  });

  it('U088: a result that cannot be stored is a warning and does not fail the run', async () => {
    runScript.mockResolvedValue({ exitCode: 0, stdout: RESULT });
    writeLog.mockRejectedValue(new Error('read-only'));

    await createProgram().parseAsync(['node', 'sfdt', 'quality', '--skip-apexguru']);

    expect(print.warning).toHaveBeenCalledWith(expect.stringContaining('could not be stored'));
    expect(process.exitCode).toBeUndefined();
  });

  it('U088: the threshold of the config fails the run and is stored with exit code 1; the flag is handed to the script', async () => {
    loadConfig.mockResolvedValue({ _projectRoot: '/project', defaultOrg: 'dev', features: {}, quality: { severityThreshold: 2 } });
    runScript.mockRejectedValue(Object.assign(new Error('Script exited with code 1'), { exitCode: 1, stdout: RESULT }));

    await createProgram().parseAsync(['node', 'sfdt', 'quality', '--skip-apexguru']);

    expect(print.error).toHaveBeenCalledWith('Quality check failed: 1 violation(s) at severity 2 (High) or worse.');
    expect(writeLog.mock.calls[0][3]).toMatchObject({ exitCode: 1 });
    expect(process.exitCode).toBe(1);

    process.exitCode = undefined;
    await createProgram().parseAsync(['node', 'sfdt', 'quality', '--skip-apexguru', '--severity-threshold', '1']);
    expect(runScript.mock.calls.at(-1)[2].env).toEqual({ SFDT_ANALYZER_SEVERITY_THRESHOLD: '1' });
    expect(process.exitCode).toBeUndefined();
  });

  it('U091: the choices of the run reach the script as its environment', async () => {
    runScript.mockResolvedValue({ exitCode: 0, stdout: RESULT });

    await createProgram().parseAsync([
      'node', 'sfdt', 'quality', '--skip-apexguru',
      '--rule-selector', 'pmd:Security', '--rule-selector', 'sfge',
      '--target', 'a dir', '--target', 'b/**/*.cls',
      '--config-file', '/abs/ci.yml',
    ]);

    expect(runScript.mock.calls[0][2].env).toEqual({
      SFDT_ANALYZER_RULE_SELECTOR: 'pmd:Security\nsfge',
      SFDT_ANALYZER_TARGETS: `${path.resolve('a dir')}\n${path.resolve('b/**/*.cls')}`,
      SFDT_ANALYZER_CONFIG_FILE: '/abs/ci.yml',
    });
  });
});

describe('quality --test-hints', () => {
  const check = {
    id: 'test-for-hints',
    title: 'Test classes without testFor hints',
    status: 'warn',
    summary: "1 of 2 test class(es) lack @IsTest(testFor='...') hints",
    findings: [{ name: 'A_Test', detail: 'd' }],
    scanner: 'code-analyzer',
    scannerNote: 'Code Analyzer 5.17.0, rule ApexUnitTestClassShouldHaveRunRelevantTestsAnnotation (pmd 0.48.0)',
  };

  it('U090: says which scanner ran, lists the classes and keeps exit code 0', async () => {
    runTestHintsCheck.mockResolvedValue(check);
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});

    await createProgram().parseAsync(['node', 'sfdt', 'quality', '--test-hints']);

    expect(print.info).toHaveBeenCalledWith(`Checked with: ${check.scannerNote}`);
    expect(print.warning).toHaveBeenCalledWith(check.summary);
    expect(log.mock.calls.flat().join('\n')).toContain('A_Test');
    expect(runScript).not.toHaveBeenCalled();
    expect(process.exitCode).toBeUndefined();
    log.mockRestore();
  });

  it('U090: --json emits the check with id, title, status, summary, findings and the scanner that ran', async () => {
    runTestHintsCheck.mockResolvedValue({ ...check, scanner: 'sfdt', scannerNote: "sfdt's own scanner ran, because Code Analyzer did not: not installed" });

    await createProgram().parseAsync(['node', 'sfdt', 'quality', '--test-hints', '--json']);

    expect(emitJson).toHaveBeenCalledWith(expect.objectContaining({ id: 'test-for-hints', title: check.title, status: 'warn', summary: check.summary, findings: check.findings, scanner: 'sfdt' }));
    expect(print.info).not.toHaveBeenCalled();
  });
});

describe('quality — additive ApexGuru check', () => {
  it('runs the ApexGuru check after the default code-analyzer run, using defaultOrg', async () => {
    runScript.mockResolvedValue({ exitCode: 0, stdout: 'ok' });

    await createProgram().parseAsync(['node', 'sfdt', 'quality']);

    expect(runApexGuruCheck).toHaveBeenCalledTimes(1);
    expect(runApexGuruCheck).toHaveBeenCalledWith('dev', expect.objectContaining({ _projectRoot: '/project' }));
    expect(persistApexGuruSnapshot).toHaveBeenCalledWith(expect.any(Object), apexGuruSkipped);
  });

  it('a skipped ApexGuru is loud but does not change the exit code', async () => {
    runScript.mockResolvedValue({ exitCode: 0, stdout: 'ok' });

    await createProgram().parseAsync(['node', 'sfdt', 'quality']);

    expect(print.warning).toHaveBeenCalledWith(expect.stringContaining('ApexGuru: SKIPPED'));
    expect(process.exitCode).toBeUndefined();
    expect(print.error).not.toHaveBeenCalled();
  });

  it('ApexGuru findings (warn) are advisory — exit code stays what v5 produced', async () => {
    runScript.mockResolvedValue({ exitCode: 0, stdout: 'ok' });
    runApexGuruCheck.mockResolvedValue({
      ...apexGuruSkipped,
      status: 'warn',
      summary: 'ApexGuru reported 1 insight(s) across 1/1 class(es)',
      findings: [{ file: 'A.cls', line: 3, type: 'BestPractice', description: 'Avoid SOQL in loops' }],
    });

    await createProgram().parseAsync(['node', 'sfdt', 'quality']);

    expect(print.warning).toHaveBeenCalledWith(expect.stringContaining('1 insight(s)'));
    expect(process.exitCode).toBeUndefined();
  });

  it('passes --org through to the check', async () => {
    runScript.mockResolvedValue({ exitCode: 0, stdout: 'ok' });

    await createProgram().parseAsync(['node', 'sfdt', 'quality', '--org', 'staging']);

    expect(runApexGuruCheck).toHaveBeenCalledWith('staging', expect.any(Object));
  });

  it('also runs with --all', async () => {
    runScript.mockResolvedValue({ exitCode: 0, stdout: 'ok' });

    await createProgram().parseAsync(['node', 'sfdt', 'quality', '--all']);
    expect(runApexGuruCheck).toHaveBeenCalledTimes(1);
  });

  it('--skip-apexguru opts out of the org-side check', async () => {
    runScript.mockResolvedValue({ exitCode: 0, stdout: 'ok' });

    await createProgram().parseAsync(['node', 'sfdt', 'quality', '--skip-apexguru']);

    expect(runApexGuruCheck).not.toHaveBeenCalled();
    expect(persistApexGuruSnapshot).not.toHaveBeenCalled();
  });

  it('an unexpected ApexGuru crash degrades to a warning, never an error exit', async () => {
    runScript.mockResolvedValue({ exitCode: 0, stdout: 'ok' });
    runApexGuruCheck.mockRejectedValue(new Error('kaboom'));

    await createProgram().parseAsync(['node', 'sfdt', 'quality']);

    expect(print.warning).toHaveBeenCalledWith(expect.stringContaining('kaboom'));
    expect(print.error).not.toHaveBeenCalled();
    expect(process.exitCode).toBeUndefined();
  });
});

describe('quality --apexguru (run-only mode)', () => {
  it('runs ONLY the ApexGuru check (no analyzer scripts) and persists the snapshot', async () => {
    await createProgram().parseAsync(['node', 'sfdt', 'quality', '--apexguru']);

    expect(runApexGuruCheck).toHaveBeenCalledTimes(1);
    expect(runScript).not.toHaveBeenCalled();
    expect(persistApexGuruSnapshot).toHaveBeenCalledTimes(1);
    expect(print.header).toHaveBeenCalledWith(expect.stringContaining('ApexGuru'));
  });

  it('exits 0 even when the check is skipped (license/edition-gated policy)', async () => {
    await createProgram().parseAsync(['node', 'sfdt', 'quality', '--apexguru']);

    expect(process.exitCode).toBeUndefined();
    expect(print.error).not.toHaveBeenCalled();
  });

  it('exits 0 when findings exist — the check is advisory', async () => {
    runApexGuruCheck.mockResolvedValue({
      ...apexGuruSkipped,
      status: 'warn',
      summary: 'ApexGuru reported 2 insight(s) across 1/1 class(es)',
      findings: [
        { file: 'A.cls', line: 3, type: 'BestPractice', description: 'x' },
        { file: 'A.cls', line: null, type: 'CodeInfo', description: 'y' },
      ],
    });

    await createProgram().parseAsync(['node', 'sfdt', 'quality', '--apexguru']);

    expect(print.warning).toHaveBeenCalledWith(expect.stringContaining('2 insight(s)'));
    expect(process.exitCode).toBeUndefined();
  });

  it('--json emits the raw check in the sf envelope', async () => {
    await createProgram().parseAsync(['node', 'sfdt', 'quality', '--apexguru', '--json']);

    expect(emitJson).toHaveBeenCalledWith(apexGuruSkipped);
    expect(print.header).not.toHaveBeenCalled();
    expect(process.exitCode).toBeUndefined();
  });

  it('--json routes infrastructure failures (config load) through emitJsonError', async () => {
    loadConfig.mockRejectedValue(new Error('no .sfdt here'));

    await createProgram().parseAsync(['node', 'sfdt', 'quality', '--apexguru', '--json']);

    expect(emitJsonError).toHaveBeenCalledWith(expect.objectContaining({ message: 'no .sfdt here' }));
    expect(emitJson).not.toHaveBeenCalled();
  });

  it('uses --org over defaultOrg', async () => {
    await createProgram().parseAsync(['node', 'sfdt', 'quality', '--apexguru', '--org', 'uat']);

    expect(runApexGuruCheck).toHaveBeenCalledWith('uat', expect.any(Object));
  });
});

describe('quality --api67', () => {
  const cleanReport = {
    apiVersion: 67,
    findings: [],
    summary: { errors: 0, warnings: 0, info: 0 },
  };

  const failingReport = {
    apiVersion: 67,
    findings: [
      {
        type: 'security-enforced',
        file: 'force-app/main/default/classes/Svc.cls',
        line: 3,
        snippet: 'WITH SECURITY_ENFORCED];',
        severity: 'error',
      },
    ],
    summary: { errors: 1, warnings: 0, info: 0 },
  };

  it('runs ONLY the readiness scan (no analyzer scripts)', async () => {
    scanApexReadiness.mockResolvedValue(cleanReport);

    await createProgram().parseAsync(['node', 'sfdt', 'quality', '--api67']);

    expect(scanApexReadiness).toHaveBeenCalledTimes(1);
    expect(runScript).not.toHaveBeenCalled();
    expect(print.success).toHaveBeenCalledWith(expect.stringContaining('No API v67'));
    expect(process.exitCode).toBeUndefined();
  });

  it('sets exit code 1 when errors exist and sourceApiVersion >= 67', async () => {
    scanApexReadiness.mockResolvedValue(failingReport);

    await createProgram().parseAsync(['node', 'sfdt', 'quality', '--api67']);

    expect(process.exitCode).toBe(1);
    expect(print.error).toHaveBeenCalledWith(expect.stringContaining('failing'));
  });

  it('exits 0 with a warning when errors exist but sourceApiVersion < 67', async () => {
    scanApexReadiness.mockResolvedValue({ ...failingReport, apiVersion: 66 });

    await createProgram().parseAsync(['node', 'sfdt', 'quality', '--api67']);

    expect(process.exitCode).toBeUndefined();
    expect(print.error).not.toHaveBeenCalled();
    expect(print.warning).toHaveBeenCalledWith(expect.stringContaining('before upgrading'));
  });

  it('exits 0 with a warning when errors exist but sourceApiVersion is unknown', async () => {
    scanApexReadiness.mockResolvedValue({ ...failingReport, apiVersion: null });

    await createProgram().parseAsync(['node', 'sfdt', 'quality', '--api67']);

    expect(process.exitCode).toBeUndefined();
    expect(print.warning).toHaveBeenCalledWith(expect.stringContaining('unknown'));
  });

  it('--json emits the raw report in the sf envelope', async () => {
    scanApexReadiness.mockResolvedValue(cleanReport);

    await createProgram().parseAsync(['node', 'sfdt', 'quality', '--api67', '--json']);

    expect(emitJson).toHaveBeenCalledWith(cleanReport);
    expect(print.header).not.toHaveBeenCalled();
    expect(process.exitCode).toBeUndefined();
  });

  it('--json still sets exit code 1 for a failing report', async () => {
    scanApexReadiness.mockResolvedValue(failingReport);

    await createProgram().parseAsync(['node', 'sfdt', 'quality', '--api67', '--json']);

    expect(emitJson).toHaveBeenCalledWith(failingReport);
    expect(process.exitCode).toBe(1);
  });

  it('--json routes scan failures through emitJsonError', async () => {
    scanApexReadiness.mockRejectedValue(new Error('boom'));

    await createProgram().parseAsync(['node', 'sfdt', 'quality', '--api67', '--json']);

    expect(emitJsonError).toHaveBeenCalledWith(expect.objectContaining({ message: 'boom' }));
    expect(emitJson).not.toHaveBeenCalled();
  });

  it('reports scan failures with a non-zero exit code in text mode', async () => {
    scanApexReadiness.mockRejectedValue(new Error('boom'));

    await createProgram().parseAsync(['node', 'sfdt', 'quality', '--api67']);

    expect(print.error).toHaveBeenCalledWith(expect.stringContaining('boom'));
    expect(process.exitCode).toBe(1);
  });
});

describe('quality guards', () => {
  it('finds the skipped marker after a brace line that is not JSON', async () => {
    runScript.mockResolvedValue({ exitCode: 0, stdout: '{ not json\n{"status":"skipped","reason":"no analyzer"}' });
    await createProgram().parseAsync(['node', 'sfdt', 'quality']);
    expect(print.warning).toHaveBeenCalledWith(expect.stringContaining('SKIPPED — no analyzer'));
  });
});
