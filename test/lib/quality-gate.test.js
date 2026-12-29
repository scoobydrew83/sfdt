import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import path from 'path';
import os from 'os';
import { fileURLToPath } from 'url';
import fs from 'fs-extra';

vi.mock('execa', () => ({ execa: vi.fn() }));
import { execa } from 'execa';
import {
  normalizeViolations,
  diffAgainstBaseline,
  mergeBaseline,
  changedSourceFiles,
  runQualityGate,
} from '../../src/lib/quality-gate.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FIXTURES = path.resolve(__dirname, '..', 'fixtures');
const CA_RESULTS = path.join(FIXTURES, 'code-analyzer-5.17.0', 'run-results.json');
const APEX_RUN = path.join(FIXTURES, 'sf-2.161.16', 'apex-run-test.json');

const CLS = 'force-app/main/default/classes/InvoiceService.cls';
const FLOW = 'force-app/main/default/flows/Invoice_Created.flow-meta.xml';

let root;
let config;
let caResults;

/** Wire execa: git diff returns `changed`; sf code-analyzer writes the fixture (runDir rebased onto root). */
function wire({ changed = [CLS, FLOW, 'README.md'], analyzer = 'ok' } = {}) {
  execa.mockImplementation(async (cmd, args) => {
    if (cmd === 'git' && args[0] === 'diff') return { exitCode: 0, stdout: changed.map((f) => `M\0${f}\0`).join(''), stderr: '' };
    if (cmd === 'git' && args[0] === 'show') return { exitCode: 128, stdout: '', stderr: 'does not exist' };
    if (cmd === 'git' && args[0] === 'config') return { exitCode: 1, stdout: '', stderr: '' };
    if (cmd === 'git' && args[0] === 'rev-parse') return { exitCode: 0, stdout: `${root}\n\n`, stderr: '' };
    if (cmd === 'git' && args[0] === 'ls-tree') return { exitCode: 0, stdout: '', stderr: '' };
    if (cmd === 'git' && args[0] === 'for-each-ref') return { exitCode: 0, stdout: '', stderr: '' };
    if (cmd === 'git' && args[0] === 'merge-base') return { exitCode: 0, stdout: 'abc1234', stderr: '' };
    if (cmd === 'sf' && args[0] === 'code-analyzer') {
      if (analyzer === 'missing') return { exitCode: 1, stdout: '', stderr: 'command code-analyzer not found' };
      const out = args[args.indexOf('--output-file') + 1];
      await fs.outputJson(out, { ...caResults, runDir: root + path.sep });
      return { exitCode: 0, stdout: '', stderr: '' };
    }
    throw new Error(`unexpected ${cmd} ${args.join(' ')}`);
  });
}

beforeEach(async () => {
  vi.resetAllMocks();
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'sfdt-gate-'));
  config = {
    _projectRoot: root,
    logDir: path.join(root, 'logs'),
    defaultBranch: 'main',
    packageDirectories: [{ path: 'force-app', absolutePath: path.join(root, 'force-app') }],
  };
  for (const f of [CLS, FLOW, 'README.md']) await fs.outputFile(path.join(root, f), 'x');
  caResults = await fs.readJson(CA_RESULTS);
});
afterEach(async () => fs.remove(root));

describe('violations and the baseline', () => {
  it('G17: reads Code Analyzer JSON results into project-relative violations', () => {
    const v = normalizeViolations({ ...caResults, runDir: root + path.sep }, root);
    expect(v).toHaveLength(4);
    expect(v[0]).toEqual({
      engine: 'pmd', rule: 'ApexCRUDViolation', severity: 2, file: CLS, line: 12,
      message: 'Validate CRUD permission before SOQL/DML operation or use user mode',
    });
    expect(v[3]).toMatchObject({ engine: 'flow', rule: 'MissingFaultHandler', file: FLOW, line: 40 });
  });

  it('G17: a violation already in the baseline is not new, even when its line moved', () => {
    const current = normalizeViolations({ ...caResults, runDir: root + path.sep }, root);
    const baseline = {
      violations: [
        { engine: 'pmd', rule: 'ApexCRUDViolation', severity: 2, file: CLS, line: 10, message: current[0].message },
        { engine: 'pmd', rule: 'ApexDoc', severity: 4, file: CLS, line: 1, message: 'Missing ApexDoc comment' },
      ],
    };
    const { newViolations, matched } = diffAgainstBaseline(current, baseline);
    expect(matched).toBe(2);
    expect(newViolations.map((v) => `${v.rule}@${v.line}`)).toEqual(['ApexDoc@30', 'MissingFaultHandler@40']);
  });

  it('G17: updating the baseline replaces the scanned files and keeps every other file', () => {
    const merged = mergeBaseline(
      { violations: [{ engine: 'pmd', rule: 'Old', severity: 3, file: CLS, line: 1, message: 'gone' }, { engine: 'pmd', rule: 'Keep', severity: 3, file: 'force-app/x/Other.cls', line: 2, message: 'kept' }] },
      [{ engine: 'pmd', rule: 'Now', severity: 3, file: CLS, line: 5, message: 'now' }],
      [CLS],
    );
    expect(merged.violations.map((v) => v.rule).sort()).toEqual(['Keep', 'Now']);
  });
});

describe('changed files', () => {
  it('G17: takes the files changed against the base inside package directories only', async () => {
    wire();
    const files = await changedSourceFiles(config, 'origin/main');
    expect(files).toEqual([CLS, FLOW]);
    const diff = execa.mock.calls.find(([c, a]) => c === 'git' && a[0] === 'diff')[1];
    expect(diff).toEqual(['diff', '--name-status', '-M', '-z', '--relative', '--ignore-submodules=none', '--diff-filter=ACMRT', 'abc1234', 'HEAD', '--', ':(icase)force-app']);
  });

  it('G17: refuses a base that is not a plain git ref', async () => {
    await expect(changedSourceFiles(config, '--output=/tmp/x')).rejects.toThrow(/base/);
  });
});

describe('runQualityGate', () => {
  it('G17: fails only on new violations at or above the severity threshold', async () => {
    wire();
    await fs.outputJson(path.join(root, '.sfdt', 'quality-baseline.json'), {
      violations: [{ engine: 'pmd', rule: 'ApexCRUDViolation', severity: 2, file: CLS, line: 12, message: 'Validate CRUD permission before SOQL/DML operation or use user mode' }],
    });
    const { record, exitCode } = await runQualityGate(config, { base: 'origin/main', severityThreshold: 3 });
    expect(record.codeAnalyzer.newViolations).toHaveLength(3);
    expect(record.codeAnalyzer.blocking).toBe(1);
    expect(record.codeAnalyzer.baselineMatched).toBe(1);
    expect(record.passed).toBe(false);
    expect(exitCode).toBe(1);
    const sf = execa.mock.calls.find(([c]) => c === 'sf')[1];
    expect(sf.slice(0, 4)).toEqual(['code-analyzer', 'run', '--workspace', '.']);
    expect(sf.filter((a, i) => sf[i - 1] === '--target')).toEqual([`./${CLS}`, `./${FLOW}`]);

    const lenient = await runQualityGate(config, { base: 'origin/main', severityThreshold: 1 });
    expect(lenient.record.passed).toBe(true);
    expect(lenient.exitCode).toBe(0);
  });

  it('G17: joins the flow findings and the latest coverage into the one record it saves', async () => {
    wire();
    await fs.copy(APEX_RUN, path.join(root, 'logs', 'test-results', 'local_1.json'));
    const { record } = await runQualityGate(config, { base: 'origin/main' });
    expect(record.flow).toMatchObject({ status: 'ok', flows: 1, findings: 1 });
    expect(record.coverage).toMatchObject({ status: 'ok', testRunCoverage: 78, orgWideCoverage: 81 });
    const saved = await fs.readJson(path.join(root, 'logs', 'quality-gate-latest.json'));
    expect(saved.passed).toBe(record.passed);
    expect(saved.changedFiles).toEqual([CLS, FLOW]);
  });

  it('G17: with no baseline every violation is new, and the record says so', async () => {
    wire();
    const { record } = await runQualityGate(config, { base: 'origin/main' });
    expect(record.baseline).toEqual({ file: '.sfdt/quality-baseline.json', present: false });
    expect(record.codeAnalyzer.newViolations).toHaveLength(4);
  });

  it('G17: --update-baseline records the current violations and passes', async () => {
    wire();
    const { record, exitCode } = await runQualityGate(config, { base: 'origin/main', updateBaseline: true });
    expect(exitCode).toBe(0);
    expect(record.baseline.updated).toBe(true);
    const saved = await fs.readJson(path.join(root, '.sfdt', 'quality-baseline.json'));
    expect(saved.violations).toHaveLength(4);
    const next = await runQualityGate(config, { base: 'origin/main' });
    expect(next.record.codeAnalyzer.newViolations).toHaveLength(0);
    expect(next.exitCode).toBe(0);
  });

  it('G17: a scan that could not run fails the gate instead of passing it', async () => {
    wire({ analyzer: 'missing' });
    const { record, exitCode } = await runQualityGate(config, { base: 'origin/main' });
    expect(record.codeAnalyzer.status).toBe('skipped');
    expect(record.passed).toBe(false);
    expect(exitCode).toBe(1);
  });

  it('G17: no changed source files means nothing to scan and a pass', async () => {
    wire({ changed: ['README.md'] });
    const { record, exitCode } = await runQualityGate(config, { base: 'origin/main' });
    expect(execa.mock.calls.some(([c]) => c === 'sf')).toBe(false);
    expect(record.passed).toBe(true);
    expect(exitCode).toBe(0);
  });
});
