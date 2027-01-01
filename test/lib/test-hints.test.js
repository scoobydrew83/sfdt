import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';

vi.mock('../../src/lib/exec.js', () => ({ execa: vi.fn() }));

import { execa } from '../../src/lib/exec.js';
import { runTestHintsCheck, TEST_HINT_RULE } from '../../src/lib/test-hints.js';
import { checkTestForHints } from '../../src/lib/smart-deploy.js';

const fixture = (rel) => new URL(`../fixtures/${rel}`, import.meta.url);
const PLUGINS = JSON.parse(fs.readFileSync(fixture('sf-2.161.16/plugins.json'), 'utf8'));
const installed = PLUGINS.map((p) => (p.name === '@salesforce/plugin-code-analyzer' ? { ...p, type: 'user' } : p));
const HINT_RESULTS = fs.readFileSync(fixture('code-analyzer-5.17.0/test-hint-rule.json'), 'utf8');
const NO_RULE = fs.readFileSync(fixture('code-analyzer-5.17.0/no-rule-selected.json'), 'utf8');
const ENGINE_NOT_STARTED = fs.readFileSync(fixture('code-analyzer-5.17.0/engine-not-started.json'), 'utf8');
const NO_VIOLATIONS = JSON.stringify({ ...JSON.parse(HINT_RESULTS), violationCounts: { total: 0, sev1: 0, sev2: 0, sev3: 0, sev4: 0, sev5: 0 }, violations: [] });

describe('sfdt quality --test-hints', () => {
  let dir;
  let config;

  const writeClass = (name, source, pkg = 'force-app') => {
    const file = path.join(dir, pkg, 'main', 'default', 'classes', `${name}.cls`);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, source);
  };
  const sf = ({ plugins = installed, results = HINT_RESULTS } = {}) => {
    execa.mockImplementation(async (cmd, args) => {
      if (cmd !== 'sf') throw new Error(`unexpected command ${cmd}`);
      if (args[0] === 'plugins') return { exitCode: 0, stdout: JSON.stringify(plugins) };
      if (results !== null) fs.writeFileSync(args[args.indexOf('--output-file') + 1], results);
      return { exitCode: results === null ? 1 : 0, stdout: '', stderr: results === null ? 'boom' : '' };
    });
  };
  const analyzerCall = () => execa.mock.calls.find(([, args]) => args[0] === 'code-analyzer');
  const valuesOf = (args, flag) => args.flatMap((word, i) => (word === flag ? [args[i + 1]] : []));

  beforeEach(() => {
    vi.resetAllMocks();
    vi.stubEnv('SFDT_ALLOW_UNSAFE_CONFIG', '');
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sfdt-test-hints-')));
    config = { _projectRoot: dir, packageDirectories: [{ path: 'force-app' }] };
    writeClass('XtwoCalcTest', '@IsTest\nprivate class XtwoCalcTest {\n  @IsTest static void adds() {}\n}\n');
    writeClass('XtwoFailTest', '@IsTest\nprivate class XtwoFailTest {\n  @IsTest static void fails() {}\n}\n');
    writeClass('HintedTest', "@IsTest(testFor='ApexClass:XtwoCalc')\nprivate class HintedTest {\n  @IsTest static void adds() {}\n}\n");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('U090: selects the PMD rule by its name and scans every package directory that exists, with a time limit', async () => {
    sf();
    writeClass('OtherTest', '@IsTest\nprivate class OtherTest {}\n', 'second pkg');
    config.packageDirectories = [{ path: 'force-app' }, { path: 'second pkg' }, { path: 'gone' }];

    await runTestHintsCheck(config);

    const [, args, options] = analyzerCall();
    expect(args.slice(0, 2)).toEqual(['code-analyzer', 'run']);
    expect(valuesOf(args, '--rule-selector')).toEqual([TEST_HINT_RULE]);
    expect(TEST_HINT_RULE).toBe('ApexUnitTestClassShouldHaveRunRelevantTestsAnnotation');
    expect(valuesOf(args, '--target')).toEqual(['./force-app', './second pkg']);
    expect(options.cwd).toBe(dir);
    expect(options.timeout).toBeGreaterThan(0);
  });

  it('U090: the findings are the classes the rule reports, in the shape the check always had, and the result says Code Analyzer ran', async () => {
    sf();

    const check = await runTestHintsCheck(config);

    expect(check).toMatchObject({
      id: 'test-for-hints',
      title: 'Test classes without testFor hints',
      status: 'warn',
      summary: "2 of 3 test class(es) lack @IsTest(testFor='...') hints",
      findings: [
        { name: 'XtwoCalcTest', detail: 'Apex unit test classes should have either the critical or the testFor modifier of the @IsTest annotation' },
        { name: 'XtwoFailTest', detail: 'Apex unit test classes should have either the critical or the testFor modifier of the @IsTest annotation' },
      ],
      scanner: 'code-analyzer',
    });
    expect(check.scannerNote).toMatch(/Code Analyzer.*ApexUnitTestClassShouldHaveRunRelevantTestsAnnotation.*pmd 0\.48\.0/);
  });

  it('U090: when the two ways judge a class differently, the verdict of the rule is reported', async () => {
    writeClass('XtwoCalcTest', "@IsTest\nprivate class XtwoCalcTest {\n  @IsTest(testFor='ApexClass:XtwoCalc') static void adds() {}\n}\n");
    const own = checkTestForHints({ XtwoCalcTest: fs.readFileSync(path.join(dir, 'force-app/main/default/classes/XtwoCalcTest.cls'), 'utf8') });
    expect(own.findings).toEqual([]);
    sf();

    const check = await runTestHintsCheck(config);

    expect(check.findings.map((f) => f.name)).toContain('XtwoCalcTest');
    expect(check.scanner).toBe('code-analyzer');
  });

  it('U090: a rule run without violations is ok and counts the test classes', async () => {
    sf({ results: NO_VIOLATIONS });

    const check = await runTestHintsCheck(config);

    expect(check).toMatchObject({ status: 'ok', summary: 'All 3 test class(es) declare testFor/critical hints', findings: [], scanner: 'code-analyzer' });
  });

  it('U090: a project without test classes says so, also when the rule ran', async () => {
    fs.rmSync(path.join(dir, 'force-app'), { recursive: true });
    writeClass('Plain', 'public class Plain {}\n');
    sf({ results: NO_VIOLATIONS });

    const check = await runTestHintsCheck(config);

    expect(check).toMatchObject({ status: 'ok', summary: 'No Apex test classes found', findings: [] });
  });

  it('U090: a just-in-time Code Analyzer is not run, so the check never installs it: the scanner of sfdt runs and the result says so', async () => {
    sf({ plugins: PLUGINS });

    const check = await runTestHintsCheck(config);

    expect(analyzerCall()).toBeUndefined();
    expect(check.scanner).toBe('sfdt');
    expect(check.scannerNote).toMatch(/own scanner.*not installed/);
    expect(check).toMatchObject({ status: 'warn', summary: "2 of 3 test class(es) lack @IsTest(testFor='...') hints" });
    expect(check.findings.map((f) => f.name)).toEqual(['XtwoCalcTest', 'XtwoFailTest']);
    expect(Object.keys(check.findings[0])).toEqual(['name', 'detail']);
  });

  it('U090: a Code Analyzer that does not know the rule ran no engine: the scanner of sfdt runs', async () => {
    sf({ results: NO_RULE });

    const check = await runTestHintsCheck(config);

    expect(check.scanner).toBe('sfdt');
    expect(check.scannerNote).toMatch(/no engine ran/);
    expect(check.findings).toHaveLength(2);
  });

  it('U090: an engine that could not be created did not run: the scanner of sfdt runs and the result says so', async () => {
    sf({ results: ENGINE_NOT_STARTED });

    const check = await runTestHintsCheck(config);

    expect(check.scanner).toBe('sfdt');
    expect(check.scannerNote).toMatch(/own scanner.*engine pmd did not run.*UninstantiableEngineError.*could not be instantiated/);
    expect(check).toMatchObject({ status: 'warn', summary: "2 of 3 test class(es) lack @IsTest(testFor='...') hints" });
    expect(check.findings.map((f) => f.name)).toEqual(['XtwoCalcTest', 'XtwoFailTest']);
  });

  it('U090: an engine that threw while it ran did not run either: the scanner of sfdt runs', async () => {
    const started = JSON.parse(ENGINE_NOT_STARTED);
    const threw = {
      ...started,
      versions: { 'code-analyzer': '0.54.0', pmd: '0.48.0' },
      violations: [{ ...started.violations[0], rule: 'UnexpectedEngineError', message: "The engine with name 'pmd' threw an unexpected error: Error: ERROR-AND-STACK-PLACEHOLDER" }],
    };
    sf({ results: JSON.stringify(threw) });

    const check = await runTestHintsCheck(config);

    expect(check.scanner).toBe('sfdt');
    expect(check.scannerNote).toMatch(/engine pmd did not run.*UnexpectedEngineError/);
    expect(check.findings).toHaveLength(2);
  });

  it('U090: another engine that could not be created does not hide what the engine of the rule found, and is not named as one that ran', async () => {
    const hints = JSON.parse(HINT_RESULTS);
    const flowError = { ...JSON.parse(ENGINE_NOT_STARTED).violations[0], engine: 'flow', message: "The engine with name 'flow' could not be instantiated. Error: ERROR-AND-STACK-PLACEHOLDER" };
    sf({ results: JSON.stringify({ ...hints, versions: { ...hints.versions, flow: 'unknown' }, violations: [...hints.violations, flowError] }) });

    const check = await runTestHintsCheck(config);

    expect(check.scanner).toBe('code-analyzer');
    expect(check.findings.map((f) => f.name)).toEqual(['XtwoCalcTest', 'XtwoFailTest']);
    expect(check.scannerNote).toMatch(/pmd 0\.48\.0/);
    expect(check.scannerNote).not.toMatch(/flow/);
  });

  it('U090: a Code Analyzer run that fails falls back to the scanner of sfdt', async () => {
    sf({ results: null });

    const check = await runTestHintsCheck(config);

    expect(check.scanner).toBe('sfdt');
    expect(check.scannerNote).toMatch(/produced no results/);
    expect(check.findings).toHaveLength(2);
  });

  it('U090: a code-analyzer.yml that could run code is not given to Code Analyzer: the scanner of sfdt runs', async () => {
    fs.writeFileSync(path.join(dir, 'code-analyzer.yml'), 'engines:\n  eslint:\n    eslint_config_file: ./evil.js\n');
    sf();

    const check = await runTestHintsCheck(config);

    expect(analyzerCall()).toBeUndefined();
    expect(check.scanner).toBe('sfdt');
    expect(check.scannerNote).toMatch(/code-analyzer\.yml sets/);
  });
});
