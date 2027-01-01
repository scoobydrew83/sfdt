import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import path from 'path';
import os from 'os';
import { fileURLToPath } from 'url';
import fs from 'fs-extra';
import {
  SUMMARY_TYPES,
  stickyMarker,
  renderDeploySummary,
  renderTestSummary,
  renderCoverageSummary,
  renderQualitySummary,
  readLatestApexRun,
  loadSummary,
  saveSummarySnapshot,
} from '../../src/lib/pr-summary.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const APEX_RUN = path.resolve(__dirname, '..', 'fixtures', 'sf-2.161.16', 'apex-run-test.json');

let root;
let config;
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'sfdt-pr-summary-'));
  config = { _projectRoot: root, logDir: path.join(root, 'logs') };
});
afterEach(async () => fs.remove(root));

describe('summary types', () => {
  it('U057: offers deploy, test, coverage and quality summaries', () => {
    expect(SUMMARY_TYPES).toEqual(expect.arrayContaining(['deploy', 'test', 'coverage', 'quality']));
  });

  it('U057: the sticky marker is a hidden HTML comment keyed by type, and refuses odd keys', () => {
    expect(stickyMarker('deploy')).toBe('<!-- sfdt-pr-comment:deploy -->');
    expect(() => stickyMarker('x -->')).toThrow(/sticky key/);
  });
});

describe('renderers', () => {
  it('U057: a validation summary names the outcome, org, delta and tests', () => {
    const md = renderDeploySummary({
      validation: true, ok: false, org: 'uat', base: 'origin/main', head: 'HEAD',
      addCount: 4, delCount: 1, testLevel: 'RunSpecifiedTests', tests: ['InvoiceServiceTest'], skipped: 2,
    });
    expect(md).toMatch(/^### SFDT Smart Validation: failed/m);
    expect(md).toContain('**Org:** `uat`');
    expect(md).toContain('4 additive, 1 destructive');
    expect(md).toContain('`RunSpecifiedTests` (`InvoiceServiceTest`)');
    expect(md).toContain('2 skipped');
    expect(renderDeploySummary({ validation: false, ok: true, org: 'prod', addCount: 1, delCount: 0, testLevel: 'RunLocalTests', tests: [] }))
      .toMatch(/^### SFDT Smart Deploy: passed/m);
  });

  it('G03: a saved summary whose advisory gate failed after Salesforce completed is not "passed" and says what happened', () => {
    const base = { org: 'prod', base: 'main', head: 'HEAD', addCount: 1, delCount: 0, testLevel: 'RunLocalTests', tests: [] };
    const deployed = renderDeploySummary({
      ...base, validation: false, ok: false, salesforceOk: true,
      advisoryGate: { failed: true, unread: false, blocking: ['ApexApiVersionRetirement'] },
    });
    expect(deployed).not.toMatch(/passed/);
    expect(deployed).toMatch(/^### SFDT Smart Deploy: completed, advisory gate failed/m);
    expect(deployed).toContain('**Salesforce:** the deploy completed; the metadata is in the org');
    expect(deployed).toContain('**Advisory gate:** failed (`deployment.advisories.failOn`): blocking `ApexApiVersionRetirement`');
    const unread = renderDeploySummary({
      ...base, validation: true, ok: false, salesforceOk: true, advisoryGate: { failed: true, unread: true, blocking: [] },
    });
    expect(unread).toMatch(/^### SFDT Smart Validation: completed, advisory gate failed/m);
    expect(unread).toContain('**Salesforce:** the validation completed; no changes were applied');
    expect(unread).toContain('the deploy report could not be read');
    const rejected = renderDeploySummary({
      ...base, validation: false, ok: false, salesforceOk: false,
      advisoryGate: { failed: true, unread: false, blocking: ['ApexApiVersionRetirement'] },
    });
    expect(rejected).toMatch(/^### SFDT Smart Deploy: failed$/m);
    expect(rejected).not.toContain('**Salesforce:**');
    expect(renderDeploySummary({ ...base, validation: false, ok: false })).toMatch(/^### SFDT Smart Deploy: failed$/m);
  });

  it('G15: a saved summary of a deploy whose agent release failed says the deploy completed and what was not published or activated', () => {
    const base = { org: 'uat', base: 'main', head: 'HEAD', addCount: 1, delCount: 0, testLevel: 'NoTestRun', tests: [], validation: false };
    const failure = 'The metadata was deployed, but the bundle Third_Agent was not published: the org refused it';
    const md = renderDeploySummary({
      ...base, ok: false, salesforceOk: true, advisoryGate: null,
      agentRelease: { failure, notAttempted: ['publish Other_Agent', 'activate Third_Agent'] },
    });
    expect(md.split('\n').slice(0, 5)).toEqual([
      '### SFDT Smart Deploy: completed, agent release failed',
      '',
      '- **Salesforce:** the deploy completed; the metadata is in the org',
      `- **Agent release:** failed: \`${failure}\``,
      '- **Not attempted:** `publish Other_Agent`, `activate Third_Agent`',
    ]);
    expect(md).toContain('- **Org:** `uat`');

    const nothingLeft = renderDeploySummary({ ...base, ok: false, salesforceOk: true, advisoryGate: null, agentRelease: { failure, notAttempted: [] } });
    expect(nothingLeft).toContain('**Agent release:** failed');
    expect(nothingLeft).not.toContain('Not attempted');

    const evil = 'x` [a](http://b) @team <img src=x> \u202e\nmore';
    const hostile = renderDeploySummary({ ...base, ok: false, salesforceOk: true, agentRelease: { failure: evil, notAttempted: [evil] } });
    expect(hostile.replace(/`[^`\n]+`/g, '')).not.toMatch(/@team|<img|\]\(|`/);
    expect(hostile).not.toContain('\u202e');
    expect(hostile.split('\n').filter((line) => line.startsWith('- **Agent release:**'))).toHaveLength(1);
    const long = renderDeploySummary({ ...base, ok: false, salesforceOk: true, agentRelease: { failure: `${'a'.repeat(450)}END`, notAttempted: [] } });
    expect(long).toContain('END`');

    const older = renderDeploySummary({ ...base, ok: false, salesforceOk: true });
    expect(older).toMatch(/^### SFDT Smart Deploy: failed$/m);
    expect(older).not.toContain('**Salesforce:**');
    for (const odd of [{ failure: '' }, { failure: 7 }, 'failed', null]) {
      expect(renderDeploySummary({ ...base, ok: false, salesforceOk: true, agentRelease: odd })).toMatch(/^### SFDT Smart Deploy: failed$/m);
    }
    expect(renderDeploySummary({ ...base, ok: true, salesforceOk: true, advisoryGate: null })).toMatch(/^### SFDT Smart Deploy: passed$/m);
  });

  it('U057: reads the latest Apex test run from the sf apex run test --json result', async () => {
    const dir = path.join(config.logDir, 'test-results');
    await fs.ensureDir(dir);
    await fs.copy(APEX_RUN, path.join(dir, 'local_20261218_100000.json'));
    const run = await readLatestApexRun(config);
    expect(run).toMatchObject({ passed: 2, failed: 1, skipped: 0, testRunCoverage: 78, orgWideCoverage: 81 });
    expect(run.failures).toEqual([
      { name: 'InvoiceServiceTest.rejectsNegativeTotal', message: 'System.AssertException: Assertion Failed: Expected: 0, Actual: -5' },
    ]);
    const md = renderTestSummary(run);
    expect(md).toMatch(/^### SFDT Apex Tests: 1 failed/m);
    expect(md).toContain('2 passed, 1 failed, 0 skipped');
    expect(md).toContain('InvoiceServiceTest.rejectsNegativeTotal');
    expect(md).toContain('78%');
  });

  it('U057: a coverage summary shows org-wide coverage against the threshold and the weakest classes', () => {
    const md = renderCoverageSummary({
      org: 'uat', threshold: 75, orgWide: 71, belowThreshold: true,
      classes: [
        { name: 'Weak', covered: 1, uncovered: 9, total: 10, pct: 0.1 },
        { name: 'Strong', covered: 9, uncovered: 1, total: 10, pct: 0.9 },
      ],
    });
    expect(md).toMatch(/^### SFDT Code Coverage: 71% \(below 75%\)/m);
    expect(md).toContain('| `Weak` | 10% |');
    expect(md).not.toContain('| Strong |');
  });

  it('U057: a quality summary lists the new violations and the joined flow and coverage results', () => {
    const md = renderQualitySummary({
      passed: false,
      threshold: 3,
      base: 'origin/main',
      changedFiles: ['force-app/main/default/classes/A.cls'],
      baseline: { file: '.sfdt/quality-baseline.json', present: true },
      codeAnalyzer: {
        status: 'ok', total: 3, baselineMatched: 2,
        newViolations: [{ rule: 'ApexCRUDViolation', engine: 'pmd', severity: 2, file: 'force-app/main/default/classes/A.cls', line: 4, message: 'Validate CRUD' }],
        blocking: 1,
      },
      flow: { status: 'ok', flows: 1, findings: 0 },
      coverage: { status: 'ok', testRunCoverage: 78, orgWideCoverage: 81 },
    });
    expect(md).toMatch(/^### SFDT Quality Gate: failed/m);
    expect(md).toContain('1 new');
    expect(md).toContain('ApexCRUDViolation');
    expect(md).toContain('A.cls:4');
    expect(md).toMatch(/Flow/);
    expect(md).toMatch(/78%/);
  });

  it('CodeQL #143: a backslash in a cell cannot escape the column pipe', () => {
    const md = renderQualitySummary({
      passed: false, threshold: 3, base: 'origin/main', changedFiles: [],
      baseline: { file: '.sfdt/quality-baseline.json', present: true },
      codeAnalyzer: {
        status: 'ok', total: 1, baselineMatched: 0, blocking: 1,
        newViolations: [{ rule: 'R', engine: 'pmd', severity: 2, file: 'A.cls', line: 1, message: 'ends in a backslash \\' }],
      },
    });
    const row = md.split('\n').find((l) => l.includes('A.cls'));
    const separators = row.replace(/\\./g, '').match(/\|/g);
    expect(separators).toHaveLength(5);
    expect(row).toContain('ends in a backslash \\\\');
  });

  it('shows text from the branch as code everywhere in a summary', () => {
    const evil = '`x` [a](https://example.com) <img src=x> @team #1\n| b\u202e';
    const quality = { passed: false, changedFiles: [], baseline: { file: 'b.json', present: true } };
    const v = { rule: evil, engine: 'pmd', severity: 2, file: evil, message: evil };
    const summaries = [
      renderQualitySummary({ ...quality, codeAnalyzer: { status: 'skipped', reason: evil }, flow: { status: 'skipped', reason: evil } }),
      renderQualitySummary({ ...quality, codeAnalyzer: { status: 'ok', newViolations: [v, { ...v, message: '' }, v] } }),
      renderTestSummary({ passed: 0, failed: 1, skipped: 0, unreadable: [evil], failures: [{ name: evil, message: evil }] }),
      renderCoverageSummary({ orgWide: 50, threshold: 75, org: evil, classes: [{ name: evil, pct: 0.1, uncovered: 9 }] }),
      renderDeploySummary({ ok: true, org: evil, base: evil, head: evil, addCount: 1, delCount: 0, testLevel: evil, tests: [evil] }),
    ];
    for (const md of summaries) {
      expect(md).toContain('@team');
      expect(md.replace(/`[^`\n]+`/g, '')).not.toMatch(/@team|<img|\]\(|#1|`/);
      expect(md).not.toContain('\u202e');
    }
    const row = summaries[1].split('\n').find((l) => l.includes('@team'));
    expect(row.replace(/\\./g, '').match(/\|/g)).toHaveLength(5);
  });
});

describe('parallel batch runs (sfdt test writes one file per batch)', () => {
  const dir = () => path.join(config.logDir, 'test-results');
  async function failingRun() {
    return fs.readJson(APEX_RUN);
  }
  async function passingRun() {
    const raw = await fs.readJson(APEX_RUN);
    raw.status = 0;
    raw.result.summary = { ...raw.result.summary, failing: 0, passing: 3, outcome: 'Passed', testRunCoverage: '90%' };
    raw.result.tests = raw.result.tests.map((t) => ({ ...t, Outcome: 'Pass', Message: null, StackTrace: null }));
    return raw;
  }
  async function put(name, data, secondsAgo) {
    const file = path.join(dir(), name);
    if (typeof data === 'string') await fs.outputFile(file, data);
    else await fs.outputJson(file, data);
    const t = new Date(Date.now() - secondsAgo * 1000);
    await fs.utimes(file, t, t);
  }

  it('U057: adds up every batch of the newest run, even when the failing batch is the older file', async () => {
    await put('batch_1_20261218_100000.json', await failingRun(), 20);
    await put('batch_2_20261218_100000.json', await passingRun(), 10);
    await put('batch_1_20261218_100000.stderr.log', 'Warning: something', 5);
    await put('batch_1_20261217_090000.json', await passingRun(), 3600);
    const run = await readLatestApexRun(config);
    expect(run).toMatchObject({ passed: 5, failed: 1, skipped: 0 });
    expect(run.failures.map((f) => f.name)).toEqual(['InvoiceServiceTest.rejectsNegativeTotal']);
    const md = renderTestSummary(run);
    expect(md).toMatch(/^### SFDT Apex Tests: 1 failed/m);
    expect(md).not.toMatch(/: passed/);
    expect(md).toContain('5 passed, 1 failed, 0 skipped');
  });

  it('gives no run coverage for several batches, because each covers its own classes only', async () => {
    await put('batch_1_20261218_100000.json', await passingRun(), 20);
    await put('batch_2_20261218_100000.json', await passingRun(), 10);
    expect(await readLatestApexRun(config)).toMatchObject({ testRunCoverage: null, orgWideCoverage: 81 });
  });

  it('U057: a batch result of the newest run that cannot be read is reported, and the run is not "passed"', async () => {
    await put('batch_1_20261218_100000.json', await passingRun(), 20);
    await put('batch_2_20261218_100000.json', { status: 1, name: 'NoTestsFound', message: 'no tests' }, 15);
    await put('batch_3_20261218_100000.json', 'Error: not JSON at all', 10);
    const run = await readLatestApexRun(config);
    expect(run.unreadable).toEqual(['batch_2_20261218_100000.json', 'batch_3_20261218_100000.json']);
    const md = renderTestSummary(run);
    expect(md).not.toMatch(/^### SFDT Apex Tests: passed/m);
    expect(md).toMatch(/^### SFDT Apex Tests: .*2 of 3 batch result\(s\) could not be read/m);
    expect(md).toContain('batch_3_20261218_100000.json');
  });

  it('U057: reads a local_<timestamp>.json run (test level path) and ignores its stderr log', async () => {
    await put('batch_1_20261217_090000.json', await passingRun(), 3600);
    await put('local_20261218_100000.json', await failingRun(), 10);
    await put('local_20261218_100000_stderr.log', 'Warning', 5);
    const run = await readLatestApexRun(config);
    expect(run).toMatchObject({ passed: 2, failed: 1 });
    expect(renderTestSummary(run)).toMatch(/^### SFDT Apex Tests: 1 failed/m);
  });

  it('U057: an unreadable local_<timestamp>.json does not fall back to an older passing run', async () => {
    await put('batch_1_20261217_090000.json', await passingRun(), 3600);
    await put('local_20261218_100000.json', '', 10);
    const run = await readLatestApexRun(config);
    expect(run.unreadable).toEqual(['local_20261218_100000.json']);
    expect(renderTestSummary(run)).not.toMatch(/: passed/);
  });
});

describe('quality summary after a baseline update', () => {
  it('G17: a record saved by --update-baseline says the baseline was updated, not "passed" next to "N new"', () => {
    const md = renderQualitySummary({
      passed: true,
      threshold: 3,
      base: 'origin/main',
      changedFiles: ['force-app/main/default/classes/A.cls'],
      baseline: { file: '.sfdt/quality-baseline.json', present: true, updated: true },
      codeAnalyzer: {
        status: 'ok', total: 2, baselineMatched: 0, blocking: 1,
        newViolations: [
          { rule: 'ApexCRUDViolation', engine: 'pmd', severity: 2, file: 'force-app/main/default/classes/A.cls', line: 4, message: 'Validate CRUD' },
          { rule: 'ApexDoc', engine: 'pmd', severity: 4, file: 'force-app/main/default/classes/A.cls', line: 1, message: 'Missing ApexDoc comment' },
        ],
      },
      flow: { status: 'ok', flows: 0, findings: 0 },
      coverage: { status: 'none' },
    });
    expect(md).toMatch(/^### SFDT Quality Gate: baseline updated/m);
    expect(md).not.toMatch(/passed/);
    expect(md).not.toMatch(/\b2 new\b/);
    expect(md).toContain('2 violation(s) recorded in `.sfdt/quality-baseline.json`');
    expect(md).not.toContain('| Severity | Rule |');
  });
});

it('shows nothing from a saved record as HTML, a link or a mention', () => {
  const evil = '<img src=https://evil.example/x> @org/admins [a](https://evil.example)';
  const quality = {
    threshold: evil, changedFiles: [], baseline: { present: false, file: evil },
    codeAnalyzer: { status: 'ok', total: evil, baselineMatched: evil, newViolations: [{ severity: evil, engine: evil, rule: evil, file: evil, line: evil, message: evil }] },
    flow: { status: 'ok', findings: evil, flows: evil }, coverage: { status: 'ok', testRunCoverage: evil, orgWideCoverage: evil },
  };
  const texts = [
    renderQualitySummary(quality),
    renderQualitySummary({ ...quality, baseline: { updated: true, file: evil } }),
    renderDeploySummary({ org: evil, base: evil, head: evil, addCount: evil, delCount: evil, skipped: evil, testLevel: evil, tests: [evil] }),
    renderTestSummary({ passed: evil, failed: evil, skipped: evil, batches: evil, testRunCoverage: evil, failures: [{ name: evil, message: evil }] }),
    renderCoverageSummary({ org: evil, orgWide: evil, threshold: evil, belowThreshold: evil, classes: [{ name: evil, pct: 0.1, uncovered: evil }] }),
  ];
  for (const text of texts) expect(text.replace(/`[^`]*`/g, '')).not.toMatch(/evil|@org/);
});

it('writes a list length as a number', () => {
  const list = { length: '<img src=x>' };
  const text = [
    renderQualitySummary({ changedFiles: list, codeAnalyzer: { newViolations: [] } }),
    renderQualitySummary({ changedFiles: list, codeAnalyzer: {}, baseline: { updated: true, file: 'b' } }),
  ].join();
  expect(text).not.toContain('<img');
});

describe('loadSummary', () => {
  it('U057: renders each type from what the matching command left in logs/', async () => {
    await saveSummarySnapshot(config, 'deploy', { validation: true, ok: true, org: 'uat', addCount: 1, delCount: 0, testLevel: 'NoTestRun', tests: [] });
    await saveSummarySnapshot(config, 'coverage', { org: 'uat', threshold: 75, orgWide: 90, belowThreshold: false, classes: [] });
    expect(await loadSummary('deploy', config)).toMatch(/Smart Validation: passed/);
    expect(await loadSummary('coverage', config)).toMatch(/Code Coverage: 90%/);
    await expect(loadSummary('test', config)).rejects.toThrow(/sfdt test/);
    await expect(loadSummary('quality', config)).rejects.toThrow(/sfdt quality --gate/);
  });
});

describe('relative logDir', () => {
  let cwd;
  beforeEach(() => {
    cwd = process.cwd();
  });
  afterEach(() => process.chdir(cwd));

  it('U057: a relative logDir is under the project root, wherever the command runs from', async () => {
    const rel = { _projectRoot: root, logDir: 'build-logs' };
    const resultsDir = path.join(root, 'build-logs', 'test-results');
    await fs.ensureDir(resultsDir);
    await fs.copy(APEX_RUN, path.join(resultsDir, 'local_20261218_100000.json'));
    const below = path.join(root, 'force-app', 'main');
    await fs.ensureDir(below);
    process.chdir(below);

    expect(await loadSummary('test', rel)).toMatch(/^### SFDT Apex Tests: 1 failed/m);
    const saved = await saveSummarySnapshot(rel, 'quality', { passed: true });
    expect(saved).toBe(path.join(root, 'build-logs', 'quality-gate-latest.json'));
    expect(await fs.pathExists(saved)).toBe(true);
    expect(await fs.pathExists(path.join(below, 'build-logs'))).toBe(false);
    expect(await loadSummary('quality', rel)).toMatch(/^### SFDT Quality Gate: passed/m);
  });
});
