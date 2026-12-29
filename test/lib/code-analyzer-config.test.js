import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

vi.mock('execa', () => ({ execa: vi.fn() }));

const { execa } = await import('execa');
const { refusedAnalyzerConfig } = await import('../../src/lib/code-analyzer-config.js');
const gate = await import('../../src/lib/quality-gate.js');
const review = await import('../../src/lib/review-runner.js');
const { buildScriptEnv } = await import('../../src/lib/script-runner.js');

let dir;
const write = (text, name = 'code-analyzer.yml') => fs.writeFileSync(path.join(dir, name), text);
const RUNS_CODE = 'engines:\n  eslint:\n    eslint_config_file: eslint.config.js\n';

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sfdt-ca-config-'));
  vi.stubEnv('SFDT_ALLOW_UNSAFE_CONFIG', '');
  execa.mockReset();
});

afterEach(() => {
  vi.unstubAllEnvs();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('Code Analyzer config of the repository', () => {
  it('accepts no file, a generated file and settings that run nothing', () => {
    expect(refusedAnalyzerConfig(dir)).toBeNull();
    write(`config_root: null
log_folder: null
log_level: 4
ignores: { files: ["**/x/**"] }
suppressions: { disable_suppressions: false }
rules: { pmd: { ApexDoc: { severity: 5 } } }
engines:
  regex: { custom_rules: { NoX: { regex: /x/g, description: d } } }
  pmd: { java_command: null, custom_rulesets: [], java_classpath_entries: [] }
  eslint: { eslint_config_file: null, auto_discover_eslint_config: false }
  flow: { disable_engine: true, python_command: null }
`);
    expect(refusedAnalyzerConfig(dir)).toBeNull();
  });

  it.each([
    ['engines.eslint.eslint_config_file', RUNS_CODE],
    ['engines.eslint.auto_discover_eslint_config', 'engines: { eslint: { auto_discover_eslint_config: true } }'],
    ['engines.flow.python_command', 'engines: { flow: { python_command: ./py } }'],
    ['engines.pmd.java_command', 'engines: { pmd: { java_command: /repo/java } }'],
    ['engines.pmd.java_classpath_entries', 'engines: { pmd: { java_classpath_entries: [evil.jar] } }'],
    ['engines.flow.Python_Command', 'ENGINES: { flow: { Python_Command: ./py } }'],
    ['engines.flow.python_command', 'x: &a { python_command: ./py }\nengines: { flow: { <<: *a } }'],
    ['engines.new.unknown_setting', 'engines: { new: { unknown_setting: 1 } }'],
    ['engines.pmd.custom_rulesets', 'engines: { pmd: { custom_rulesets: [rules.xml] } }'],
    ['log_folder', 'log_folder: /repo'],
  ])('refuses %s', (setting, text) => {
    write(text);
    expect(refusedAnalyzerConfig(dir)).toContain(setting);
    expect(refusedAnalyzerConfig(dir)).toContain('SFDT_ALLOW_UNSAFE_CONFIG=1');
  });

  it('checks both file names, refuses a file it cannot read, and honours the opt-in', () => {
    write('log_level: 4');
    write(RUNS_CODE, 'code-analyzer.yaml');
    expect(refusedAnalyzerConfig(dir)).toContain('code-analyzer.yaml sets');
    vi.stubEnv('SFDT_ALLOW_UNSAFE_CONFIG', '1');
    expect(refusedAnalyzerConfig(dir)).toBeNull();
    vi.stubEnv('SFDT_ALLOW_UNSAFE_CONFIG', 'true');
    write('a: [', 'code-analyzer.yaml');
    expect(refusedAnalyzerConfig(dir)).toBe('code-analyzer.yaml could not be read');
  });

  it('the quality gate does not start Code Analyzer and fails', async () => {
    write(RUNS_CODE);
    expect(await gate.runCodeAnalyzer(dir, ['a.cls'])).toMatchObject({ status: 'skipped', reason: expect.stringContaining('eslint_config_file') });
    expect(execa).not.toHaveBeenCalled();
  });

  it('a review does not start Code Analyzer and says why', async () => {
    write(RUNS_CODE);
    const execaFn = vi.fn();
    const result = await review.runCodeAnalyzer({ projectRoot: dir, packageDirs: ['force-app'], files: [{ status: 'M', path: 'a.cls' }], execaFn });
    expect(result).toMatchObject({ status: 'skipped', reason: expect.stringContaining('eslint_config_file') });
    expect(execaFn).not.toHaveBeenCalled();
  });

  it('scripts are told, for sfdt quality and the dashboard', () => {
    expect(buildScriptEnv({ _projectRoot: dir }).SFDT_ANALYZER_REFUSED).toBe('');
    write(RUNS_CODE);
    expect(buildScriptEnv({ _projectRoot: dir }).SFDT_ANALYZER_REFUSED).toContain('eslint_config_file');
  });
});
