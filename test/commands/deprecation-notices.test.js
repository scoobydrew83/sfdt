import { describe, it, expect, vi, beforeEach } from 'vitest';
import { Command } from 'commander';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

vi.mock('../../src/lib/config.js', () => ({ loadConfig: vi.fn() }));
vi.mock('../../src/lib/script-runner.js', () => ({ runScript: vi.fn() }));
vi.mock('execa', () => ({ execa: vi.fn() }));
vi.mock('../../src/lib/ai.js', () => ({
  isAiAvailable: vi.fn(),
  runAiPrompt: vi.fn(),
  providerSupportsAgenticTools: vi.fn(() => true),
}));
vi.mock('../../src/lib/apexguru-runner.js', () => ({
  runApexGuruCheck: vi.fn(),
  persistApexGuruSnapshot: vi.fn(),
}));
vi.mock('../../src/lib/log-writer.js', () => ({ writeRawLog: vi.fn().mockResolvedValue({}) }));
vi.mock('../../src/lib/smart-deploy.js', () => ({ prepareSmartDeploy: vi.fn() }));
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

import { loadConfig } from '../../src/lib/config.js';
import { runScript } from '../../src/lib/script-runner.js';
import { runApexGuruCheck } from '../../src/lib/apexguru-runner.js';
import { print } from '../../src/lib/output.js';
import { registerDeployCommand } from '../../src/commands/deploy.js';
import { registerTestCommand } from '../../src/commands/test.js';
import { registerQualityCommand } from '../../src/commands/quality.js';
import { TOOLS } from '../../src/lib/mcp-server.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

function program(...registrars) {
  const p = new Command();
  p.exitOverride();
  for (const r of registrars) r(p);
  return p;
}

function warnings() {
  return print.warning.mock.calls.map((c) => String(c[0]));
}

beforeEach(() => {
  vi.resetAllMocks();
  process.exitCode = undefined;
  loadConfig.mockResolvedValue({ _projectRoot: '/project', defaultOrg: 'dev', features: {} });
  runScript.mockResolvedValue({ exitCode: 0, stdout: '' });
  runApexGuruCheck.mockResolvedValue({ status: 'skipped', summary: 'x', findings: [] });
});

describe('deprecation notices', () => {
  it('V01: deploy --managed prints a removal notice naming sfdt deploy and sfdt deploy --smart, and still runs', async () => {
    await program(registerDeployCommand).parseAsync(['node', 'sfdt', 'deploy', '--managed', '--skip-preflight']);
    const w = warnings().join('\n');
    expect(w).toContain('--managed');
    expect(w).toContain('a future release');
    expect(w).toContain('sfdt deploy --smart');
    expect(runScript).toHaveBeenCalledWith('core/deploy-manager.sh', expect.any(Object), expect.any(Object));
  });

  it('V01: deploy --managed prints the notice even when preflight fails', async () => {
    runScript.mockImplementation(async (script) => {
      if (script === 'ops/preflight.sh') throw new Error('preflight boom');
      return { exitCode: 0, stdout: '' };
    });
    await program(registerDeployCommand).parseAsync(['node', 'sfdt', 'deploy', '--managed']);
    expect(warnings().join('\n')).toContain('--managed is deprecated');
    expect(runScript).not.toHaveBeenCalledWith('core/deploy-manager.sh', expect.any(Object), expect.any(Object));
  });

  it('V01: deploy without --managed prints no removal notice', async () => {
    await program(registerDeployCommand).parseAsync(['node', 'sfdt', 'deploy', '--skip-preflight']);
    expect(warnings().join('\n')).not.toContain('a future release');
  });

  it('V08: test --legacy prints a notice naming sfdt test and still runs', async () => {
    await program(registerTestCommand).parseAsync(['node', 'sfdt', 'test', '--legacy']);
    const w = warnings().join('\n');
    expect(w).toContain('--legacy');
    expect(w).toContain('sfdt test');
    expect(w).toContain('a future release');
    expect(runScript).toHaveBeenCalledWith('core/run-tests.sh', expect.any(Object), expect.any(Object));
  });

  it('V08: test --analyze prints a notice naming sfdt quality and sfdt coverage and still runs the analyzer', async () => {
    await program(registerTestCommand).parseAsync(['node', 'sfdt', 'test', '--analyze']);
    const w = warnings().join('\n');
    expect(w).toContain('--analyze');
    expect(w).toContain('sfdt quality');
    expect(w).toContain('sfdt coverage');
    expect(w).toContain('a future release');
    expect(runScript.mock.calls.map((c) => c[0])).toContain('quality/test-analyzer.sh');
  });

  it('V08: quality --tests prints a notice and still runs the analyzer', async () => {
    await program(registerQualityCommand).parseAsync(['node', 'sfdt', 'quality', '--tests']);
    const w = warnings().join('\n');
    expect(w).toContain('--tests');
    expect(w).toContain('sfdt coverage');
    expect(w).toContain('a future release');
    expect(runScript.mock.calls.map((c) => c[0])).toContain('quality/test-analyzer.sh');
  });

  it('V08: quality --generate-stubs prints a notice naming sf template generate apex class and still runs', async () => {
    await program(registerQualityCommand).parseAsync(['node', 'sfdt', 'quality', '--generate-stubs', '--skip-apexguru']);
    const w = warnings().join('\n');
    expect(w).toContain('--generate-stubs');
    expect(w).toContain('sf template generate apex class');
    expect(w).toContain('a future release');
    expect(runScript.mock.calls.map((c) => c[0])).toContain('quality/generate-test-stubs.sh');
  });

  it('V08: quality --all no longer calls the test analyzer', async () => {
    await program(registerQualityCommand).parseAsync(['node', 'sfdt', 'quality', '--all', '--skip-apexguru']);
    const scripts = runScript.mock.calls.map((c) => c[0]);
    expect(scripts).toContain('quality/code-analyzer.sh');
    expect(scripts).not.toContain('quality/test-analyzer.sh');
  });

  it('V08: the enhanced runner menu no longer calls the test analyzer', () => {
    const src = fs.readFileSync(path.join(root, 'scripts/core/enhanced-test-runner.sh'), 'utf8');
    expect(src).not.toMatch(/test-analyzer\.sh/);
    expect(src).toContain('sfdt quality');
  });

  it('V08: the sfdt_quality generateStubs input is marked deprecated', () => {
    const tool = TOOLS.find((t) => t.name === 'sfdt_quality');
    expect(tool.inputSchema.properties.generateStubs.description).toMatch(/deprecated/i);
    expect(tool.inputSchema.properties.generateStubs.description).toContain('sf template generate apex class');
  });
});
