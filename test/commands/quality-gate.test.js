import { describe, it, expect, vi, beforeEach } from 'vitest';
import { Command } from 'commander';

vi.mock('../../src/lib/config.js', () => ({ loadConfig: vi.fn() }));
vi.mock('../../src/lib/output.js', () => ({
  print: { header: vi.fn(), success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn(), step: vi.fn() },
  emitJson: vi.fn(),
  emitJsonError: vi.fn(),
}));
vi.mock('../../src/lib/quality-gate.js', async (orig) => ({ ...(await orig()), runQualityGate: vi.fn() }));
vi.mock('../../src/lib/pr-comment.js', () => ({ postHostComment: vi.fn() }));
vi.mock('../../src/lib/script-runner.js', () => ({ runScript: vi.fn() }));
vi.mock('../../src/lib/apexguru-runner.js', () => ({ runApexGuruCheck: vi.fn(), persistApexGuruSnapshot: vi.fn() }));

import { loadConfig } from '../../src/lib/config.js';
import { emitJson } from '../../src/lib/output.js';
import { runQualityGate } from '../../src/lib/quality-gate.js';
import { postHostComment } from '../../src/lib/pr-comment.js';
import { runScript } from '../../src/lib/script-runner.js';
import { registerQualityCommand } from '../../src/commands/quality.js';

const RECORD = {
  passed: false, threshold: 3, base: 'origin/main', changedFiles: ['force-app/a.cls'],
  baseline: { file: '.sfdt/quality-baseline.json', present: true },
  codeAnalyzer: {
    status: 'ok', total: 2, baselineMatched: 1, blocking: 1,
    newViolations: [{ engine: 'pmd', rule: 'ApexCRUDViolation', severity: 2, file: 'force-app/a.cls', line: 3, message: 'm' }],
  },
  flow: { status: 'ok', flows: 0, findings: 0 },
  coverage: { status: 'none' },
};

function run(args) {
  const program = new Command();
  program.exitOverride();
  registerQualityCommand(program);
  return program.parseAsync(['node', 'sfdt', 'quality', ...args]);
}

beforeEach(() => {
  vi.resetAllMocks();
  process.exitCode = undefined;
  loadConfig.mockResolvedValue({ _projectRoot: '/p', logDir: '/p/logs', defaultBranch: 'main' });
  runQualityGate.mockResolvedValue({ record: RECORD, exitCode: 1 });
  postHostComment.mockResolvedValue({ ok: true, host: 'azure', action: 'updated' });
});

describe('sfdt quality --gate', () => {
  it('G17: runs the delta gate with the flags, emits the record and fails on new violations', async () => {
    await run(['--gate', '--base', 'origin/develop', '--baseline', 'qa/baseline.json', '--severity-threshold', '2', '--json']);
    expect(runQualityGate).toHaveBeenCalledWith(
      expect.objectContaining({ _projectRoot: '/p' }),
      expect.objectContaining({ base: 'origin/develop', baseline: 'qa/baseline.json', severityThreshold: 2, updateBaseline: false, allowReplacements: false, allowRegistryCustomizations: false }),
    );
    expect(emitJson).toHaveBeenCalledWith(RECORD);
    expect(process.exitCode).toBe(1);
    expect(runScript).not.toHaveBeenCalled();
  });

  it('U088: the gate keeps its own default: quality.severityThreshold of the config belongs to the plain run', async () => {
    loadConfig.mockResolvedValue({ _projectRoot: '/p', logDir: '/p/logs', defaultBranch: 'main', quality: { severityThreshold: 5 } });

    await run(['--gate', '--json']);

    expect(runQualityGate.mock.calls[0][1].severityThreshold).toBeUndefined();
    expect(runScript).not.toHaveBeenCalled();
  });

  it('passes --allow-registry-customizations to the gate', async () => {
    await run(['--gate', '--allow-registry-customizations', '--json']);
    expect(runQualityGate.mock.calls[0][1]).toMatchObject({ allowRegistryCustomizations: true, allowReplacements: false });
  });

  it('passes --allow-analyzer-config to the gate', async () => {
    await run(['--gate', '--allow-analyzer-config', '--json']);
    expect(runQualityGate.mock.calls[0][1]).toMatchObject({ allowAnalyzerConfig: true, allowReplacements: false });
  });

  it('passes --allow-replacements to the gate', async () => {
    await run(['--gate', '--allow-replacements', '--json']);
    expect(runQualityGate.mock.calls[0][1]).toMatchObject({ allowReplacements: true });
  });

  it('G17: --pr-comment posts the quality summary as the sticky quality comment on the CI host', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    await run(['--gate', '--pr-comment']);
    log.mockRestore();
    const [body, opts] = postHostComment.mock.calls[0];
    expect(body).toMatch(/^### SFDT Quality Gate: failed/m);
    expect(body).toContain('ApexCRUDViolation');
    expect(opts).toMatchObject({ cwd: '/p', stickyKey: 'quality' });
    expect(process.exitCode).toBe(1);
  });

  it('G17: --update-baseline is passed through and a passing gate exits 0', async () => {
    runQualityGate.mockResolvedValue({ record: { ...RECORD, passed: true, codeAnalyzer: { ...RECORD.codeAnalyzer, blocking: 0, newViolations: [] } }, exitCode: 0 });
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    await run(['--gate', '--update-baseline']);
    log.mockRestore();
    expect(runQualityGate.mock.calls[0][1]).toMatchObject({ updateBaseline: true, base: undefined });
    expect(process.exitCode).toBeUndefined();
  });
});
