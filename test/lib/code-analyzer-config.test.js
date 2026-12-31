import { execFileSync } from 'node:child_process';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

vi.mock('execa', () => ({ execa: vi.fn() }));

const { execa } = await import('execa');
const { analyzerConfigText, refusedAnalyzerConfig } = await import('../../src/lib/code-analyzer-config.js');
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
  it('U091: a config file named for one run goes through the same check as code-analyzer.yml', () => {
    write(RUNS_CODE, 'ci.yml');
    write('rules: { pmd: { ApexDoc: { severity: 5 } } }\n', 'safe.yml');

    expect(refusedAnalyzerConfig(dir, 'ci.yml')).toMatch(/^ci\.yml sets engines\.eslint\.eslint_config_file, not on the list/);
    expect(refusedAnalyzerConfig(dir, path.join(dir, 'ci.yml'))).toMatch(/^ci\.yml sets/);
    expect(refusedAnalyzerConfig(dir, 'safe.yml')).toBeNull();
    expect(refusedAnalyzerConfig(dir, 'missing.yml')).toBe('missing.yml could not be read');
  });

  it('U091: with a config file named for the run, only that file is judged and only its settings are used', () => {
    write(RUNS_CODE);
    write('rules: { pmd: { ApexDoc: { severity: 5 } } }\n', 'safe.yml');

    expect(refusedAnalyzerConfig(dir)).toMatch(/^code-analyzer\.yml sets/);
    expect(refusedAnalyzerConfig(dir, 'safe.yml')).toBeNull();
    const given = JSON.parse(analyzerConfigText(dir, 'safe.yml'));
    expect(given.rules).toEqual({ pmd: { ApexDoc: { severity: 5 } } });
    expect(given.engines.eslint).toMatchObject({ auto_discover_eslint_config: false });
    expect(given.engines.eslint.eslint_config_file).not.toBe('eslint.config.js');
  });

  it('U091: a config file that does not exist is refused also when the project is trusted', () => {
    vi.stubEnv('SFDT_ALLOW_UNSAFE_CONFIG', '1');
    write(RUNS_CODE, 'ci.yml');

    expect(refusedAnalyzerConfig(dir, 'missing.yml')).toBe('missing.yml could not be read');
    expect(refusedAnalyzerConfig(dir, 'ci.yml')).toBeNull();
    expect(analyzerConfigText(dir, 'ci.yml')).toBe('');
  });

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

  it.each([['empty', ''], ['only a comment', '# nothing set\n']])('accepts a file that is %s', (_, text) => {
    write(text);
    expect(refusedAnalyzerConfig(dir)).toBeNull();
    expect(JSON.parse(analyzerConfigText(dir)).engines.eslint.auto_discover_eslint_config).toBe(false);
  });

  it('refuses a file with two documents', () => {
    write('log_level: 4\n---\nlog_level: 3\n');
    expect(refusedAnalyzerConfig(dir)).toMatch(/could not be read/);
  });

  it('reads settings that a merge key brings in', () => {
    write('engines:\n  pmd: &shared { disable_engine: true }\n  cpd:\n    <<: *shared\n');
    expect(refusedAnalyzerConfig(dir)).toBeNull();
    expect(JSON.parse(analyzerConfigText(dir)).engines.cpd).toEqual({ disable_engine: true });
    write('engines:\n  eslint:\n    <<: { eslint_config_file: eslint.config.js }\n');
    expect(refusedAnalyzerConfig(dir)).toMatch(/engines\.eslint\.eslint_config_file/);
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

  describe('the config sfdt gives Code Analyzer', () => {
    const pinned = expect.objectContaining({ eslint_config_file: expect.stringMatching(/code-analyzer.eslint\.config\.cjs$/), auto_discover_eslint_config: false });

    it('names a React version, so that node_modules/react of the project is not loaded', async () => {
      const config = JSON.parse(analyzerConfigText(dir));
      expect(config).toEqual({ config_root: dir, engines: { eslint: pinned } });
      const show = (file) => JSON.parse(execFileSync(process.execPath, ['-p', 'JSON.stringify(require(process.argv[1]))', file], { encoding: 'utf8' }));
      expect(show(config.engines.eslint.eslint_config_file)).toEqual([{ settings: { react: { version: expect.stringMatching(/^\d+\.\d+\.\d+$/) } } }]);
    });

    it('keeps the settings of the project, from the file Code Analyzer would read', () => {
      write('log_level: 1');
      write('Rules: { pmd: { ApexDoc: { severity: 5 } } }\nENGINES: { ESLint: { Disable_Lwc_Base_Config: true, eslint_config_file: null }, pmd: { disable_engine: true } }', 'code-analyzer.yaml');
      expect(JSON.parse(analyzerConfigText(dir))).toEqual({
        config_root: dir,
        rules: { pmd: { ApexDoc: { severity: 5 } } },
        engines: { eslint: expect.objectContaining({ disable_lwc_base_config: true, eslint_config_file: expect.stringMatching(/eslint\.config\.cjs$/) }), pmd: { disable_engine: true } },
      });
    });

    it('uses the older ESLint config for a project with an ESLint ignore file', () => {
      write('engines: { eslint: { eslint_ignore_file: .eslintignore } }');
      const { eslint } = JSON.parse(analyzerConfigText(dir)).engines;
      expect(eslint).toMatchObject({ eslint_ignore_file: '.eslintignore', eslint_config_file: expect.stringMatching(/\.eslintrc\.cjs$/) });
    });

    it('a comment in a scanned file cannot turn on a rule that reads the ESLint config of the project', () => {
      const file = path.resolve('src/templates/code-analyzer/.eslintrc.cjs');
      const config = JSON.parse(execFileSync(process.execPath, ['-p', 'JSON.stringify(require(process.argv[1]))', file], { encoding: 'utf8' }));
      expect(config).toMatchObject({ noInlineConfig: true, settings: { react: { version: '999.999.999' } } });
    });

    describe.each(['eslint.config.cjs', '.eslintrc.cjs'])('no code of the project is loaded, but a copy of Code Analyzer in the project works', (name) => {
      const add = (folder, module, text) => {
        const at = path.join(dir, folder, 'node_modules', module);
        fs.mkdirSync(at, { recursive: true });
        fs.writeFileSync(path.join(at, 'index.js'), `module.exports = '${text}';`);
        fs.writeFileSync(path.join(at, 'data.json'), '"data"');
        return at;
      };
      const probe = (analyzer, cwd) => {
        const at = add(analyzer, '@salesforce/code-analyzer', '');
        const client = path.join(dir, 'client/node_modules/@salesforce/core/index.js');
        fs.writeFileSync(path.join(at, 'probe.js'), `
          ${fs.existsSync(client) ? `require(${JSON.stringify(client)});` : ''}
          const { createRequire } = require('node:module');
          const load = (from, what) => { try { return createRequire(from)(what); } catch (err) { return err.code; } };
          const [project, config] = process.argv.slice(2);
          const all = () => [load(project, 'planted'), load(project, 'planted/data.json'), load(__filename, 'own'), load(project, 'node:path') === require('path')].join(' ');
          if (config) require(config);
          console.log(all());`);
        const config = path.resolve('src/templates/code-analyzer', name);
        const run = (...args) => execFileSync(process.execPath, [path.join(at, 'probe.js'), path.join(dir, 'clone/app/a.js'), ...args], { cwd: path.join(dir, cwd), encoding: 'utf8' }).trim();
        return [run(), run(config)];
      };

      it.each(['.', 'clone', 'clone/app'])(`${name}, planted in %s`, (folder) => {
        fs.mkdirSync(path.join(dir, 'clone/app'), { recursive: true });
        fs.mkdirSync(path.join(dir, 'clone/.git'));
        add(folder, 'planted', 'planted');
        add('client', '@salesforce/core', '');
        add('analyzer', 'own', 'own');
        expect(probe('analyzer', 'clone/app')).toEqual(['planted data own true', 'MODULE_NOT_FOUND data own true']);
      });

      it(`${name}, Code Analyzer installed in the project`, () => {
        fs.mkdirSync(path.join(dir, 'clone/app'), { recursive: true });
        add('clone/app', 'own', 'own');
        expect(probe('clone/app', 'clone/app')[1]).toBe('MODULE_NOT_FOUND MODULE_NOT_FOUND own true');
      });

      it(`${name} sets the browsers itself`, () => {
        const config = path.resolve('src/templates/code-analyzer', name);
        expect(execFileSync(process.execPath, ['-p', 'require(process.argv[1]); process.env.BROWSERSLIST', config], { encoding: 'utf8' }).trim()).toBe('defaults');
      });
    });

    it('is not used with the opt-in', () => {
      vi.stubEnv('SFDT_ALLOW_UNSAFE_CONFIG', '1');
      expect(analyzerConfigText(dir)).toBe('');
    });

    it('goes to the quality gate and a review', async () => {
      const seen = [];
      const run = vi.fn(async (cmd, args) => {
        const at = args.indexOf('--config-file');
        if (at > 0) seen.push(JSON.parse(fs.readFileSync(args[at + 1], 'utf8')));
        return { exitCode: 0, stdout: JSON.stringify([{ name: '@salesforce/plugin-code-analyzer', type: 'user', version: '5.17.0' }]), stderr: '' };
      });
      execa.mockImplementation(run);
      await gate.runCodeAnalyzer(dir, ['a.cls']);
      await review.runCodeAnalyzer({ projectRoot: dir, packageDirs: ['force-app'], files: [{ status: 'M', path: 'a.cls' }], execaFn: run });
      expect(seen).toEqual(Array(2).fill({ config_root: dir, engines: { eslint: pinned } }));
    });
  });

  it('scripts are told, for sfdt quality and the dashboard', () => {
    expect(buildScriptEnv({ _projectRoot: dir }).SFDT_ANALYZER_REFUSED).toBe('');
    write(RUNS_CODE);
    expect(buildScriptEnv({ _projectRoot: dir }).SFDT_ANALYZER_REFUSED).toContain('eslint_config_file');
  });
});
