import { describe, it, expect, vi } from 'vitest';
import fs from 'fs';
import * as runner from '../../src/lib/review-runner.js';

const { parseNameStatus, selectReviewFiles, collectReviewDiff, formatDiffScopeSection } = runner;

// `sf plugins --json` captured from the installed Salesforce CLI 2.161.16: Code Analyzer is a
// just-in-time plugin there (listed, `type: "jit"`, installed on first use).
const PLUGINS = JSON.parse(fs.readFileSync(new URL('../fixtures/sf-2.161.16/plugins.json', import.meta.url), 'utf8'));
// Code Analyzer v5 JSON results (`--output-file x.json`), in the JsonResultsOutput shape of
// @salesforce/code-analyzer-core 0.54.0, the core of plugin-code-analyzer 5.17.0. Written from
// the package's published type, not run: the plugin is installed on first use and is not run here.
const CA_RESULTS = fs.readFileSync(new URL('../fixtures/code-analyzer-5.17.0/run-results.json', import.meta.url), 'utf8');

function pluginsWith(type) {
  return PLUGINS.map((p) => (p.name === '@salesforce/plugin-code-analyzer' ? { ...p, type } : p));
}

/** execa stand-in: `sf plugins --json` returns `plugins`; `sf code-analyzer run` writes the fixture. */
function sfStub(plugins) {
  return vi.fn(async (cmd, args) => {
    if (cmd === 'sf' && args[0] === 'plugins') return { exitCode: 0, stdout: JSON.stringify(plugins) };
    if (cmd === 'sf' && args[0] === 'code-analyzer') {
      const out = args[args.indexOf('--output-file') + 1];
      fs.writeFileSync(out, CA_RESULTS);
      return { exitCode: 0, stdout: '' };
    }
    throw new Error(`unexpected call ${cmd} ${args.join(' ')}`);
  });
}

const NAME_STATUS = [
  'M\tforce-app/main/default/classes/AccountService.cls',
  'A\tforce-app/main/default/classes/AccountServiceTest.cls',
  'M\tforce-app/main/default/staticresources/vendor.resource',
  'A\tforce-app/main/default/staticresources/vendor.resource-meta.xml',
  'M\tpackage-lock.json',
  'M\t.github/workflows/ci.yml',
  'R100\told-app/classes/Legacy.cls\tunpackaged-app/classes/Legacy.cls',
  'D\tforce-app/main/default/classes/Gone.cls',
].join('\n');

function chunk(file, lines) {
  return [`diff --git a/${file} b/${file}`, `--- a/${file}`, `+++ b/${file}`, '@@ -1 +1 @@', ...lines].join('\n');
}

describe('review diff scope (U062)', () => {
  it('U062: only files under package directories are reviewed; lockfiles, CI files and static resources are not', () => {
    const entries = parseNameStatus(NAME_STATUS);
    const { reviewed, excluded } = selectReviewFiles(entries, ['force-app', 'unpackaged-app']);
    expect(reviewed.map((e) => e.path)).toEqual([
      'force-app/main/default/classes/AccountService.cls',
      'force-app/main/default/classes/AccountServiceTest.cls',
      'unpackaged-app/classes/Legacy.cls',
      'force-app/main/default/classes/Gone.cls',
    ]);
    const why = Object.fromEntries(excluded.map((e) => [e.path, e.reason]));
    expect(why['package-lock.json']).toBe('outside package directories');
    expect(why['.github/workflows/ci.yml']).toBe('outside package directories');
    expect(why['force-app/main/default/staticresources/vendor.resource']).toBe('static resource');
    expect(why['force-app/main/default/staticresources/vendor.resource-meta.xml']).toBe('static resource');
  });

  it('U062: a package directory given as ./force-app/ matches, and a sibling force-app-old does not', () => {
    const entries = parseNameStatus('M\tforce-app-old/classes/A.cls\nM\tforce-app/classes/B.cls');
    const { reviewed } = selectReviewFiles(entries, ['./force-app/']);
    expect(reviewed.map((e) => e.path)).toEqual(['force-app/classes/B.cls']);
  });

  it('U062: the diff is asked for the reviewed paths only and capped by size, naming what was left out', async () => {
    const big = chunk('force-app/classes/B.cls', Array.from({ length: 400 }, (_, i) => `+line ${i} ${'x'.repeat(40)}`));
    const small = chunk('force-app/classes/A.cls', ['+small change']);
    const execaFn = vi.fn().mockResolvedValue({ stdout: `${small}\n${big}`, exitCode: 0 });
    const files = [{ path: 'force-app/classes/A.cls' }, { path: 'force-app/classes/B.cls' }];

    const out = await collectReviewDiff({ projectRoot: '/p', base: 'main', files, maxBytes: 4096, execaFn });

    expect(execaFn).toHaveBeenCalledWith(
      'git',
      ['diff', 'main...HEAD', '--', 'force-app/classes/A.cls', 'force-app/classes/B.cls'],
      expect.objectContaining({ cwd: '/p' }),
    );
    expect(out.diff).toContain('+small change');
    expect(out.diff).not.toContain('line 399');
    expect(out.omitted).toEqual(['force-app/classes/B.cls']);
    expect(Buffer.byteLength(out.diff)).toBeLessThanOrEqual(4096);
  });

  it('U062: a single file larger than the cap is cut, not dropped', async () => {
    const big = chunk('force-app/classes/B.cls', Array.from({ length: 400 }, (_, i) => `+line ${i} ${'x'.repeat(40)}`));
    const execaFn = vi.fn().mockResolvedValue({ stdout: big, exitCode: 0 });
    const out = await collectReviewDiff({
      projectRoot: '/p',
      base: 'main',
      files: [{ path: 'force-app/classes/B.cls' }],
      maxBytes: 2048,
      execaFn,
    });
    expect(out.truncated).toEqual(['force-app/classes/B.cls']);
    expect(out.diff).toContain('+line 0');
    expect(out.diff).toContain('[sfdt: diff of this file cut at the size cap]');
    expect(Buffer.byteLength(out.diff)).toBeLessThanOrEqual(2048 + 100);
  });

  it('U062: the scope section tells the model what it did not get', () => {
    const text = formatDiffScopeSection({
      packageDirs: ['force-app'],
      reviewed: [{ path: 'a' }, { path: 'b' }],
      excluded: [
        { path: 'package-lock.json', reason: 'outside package directories' },
        { path: 'force-app/main/default/staticresources/x.resource', reason: 'static resource' },
      ],
      omitted: ['force-app/classes/B.cls'],
      truncated: [],
      maxBytes: 256 * 1024,
    });
    expect(text).toContain('## DIFF SCOPE');
    expect(text).toContain('2 changed files under force-app');
    expect(text).toContain('1 outside package directories');
    expect(text).toContain('1 static resource');
    expect(text).toContain('force-app/classes/B.cls');
    expect(text).toContain('256 KB');
  });
});

describe('Code Analyzer grounding (U060)', () => {
  const files = [
    { status: 'M', path: 'force-app/main/default/classes/AccountService.cls' },
    { status: 'D', path: 'force-app/main/default/classes/Gone.cls' },
  ];

  it('U060: a just-in-time Code Analyzer (not installed) is not run, so review never installs it', async () => {
    const execaFn = sfStub(PLUGINS);
    const result = await runner.runCodeAnalyzer({ projectRoot: '/p', packageDirs: ['force-app'], files, execaFn });
    expect(result.status).toBe('skipped');
    expect(result.reason).toMatch(/not installed/);
    expect(result.reason).toContain('sf plugins install code-analyzer');
    expect(execaFn).toHaveBeenCalledTimes(1);
    expect(execaFn.mock.calls[0][1]).toEqual(['plugins', '--json']);
  });

  it('U060: an installed Code Analyzer v5 runs on the changed files only and its findings are parsed', async () => {
    const execaFn = sfStub(pluginsWith('user'));
    const result = await runner.runCodeAnalyzer({ projectRoot: '/p', packageDirs: ['force-app'], files, execaFn });
    const run = execaFn.mock.calls.find((c) => c[1][0] === 'code-analyzer');
    expect(run[1].slice(0, 6)).toEqual([
      'code-analyzer',
      'run',
      '--workspace',
      'force-app',
      '--target',
      'force-app/main/default/classes/AccountService.cls',
    ]);
    expect(run[1]).not.toContain('force-app/main/default/classes/Gone.cls');
    expect(run[1]).toContain('--output-file');
    expect(run[2]).toMatchObject({ cwd: '/p' });
    expect(result.status).toBe('ok');
    expect(result.violationCounts.total).toBe(3);
    expect(result.violations[0]).toEqual({
      rule: 'ApexCRUDViolation',
      engine: 'pmd',
      severity: 2,
      file: 'force-app/main/default/classes/AccountService.cls',
      line: 12,
      message: 'Validate CRUD permission before SOQL/DML operation or enforce user mode',
    });
  });

  it('U060: a run that writes no results is reported as skipped, never as clean', async () => {
    const execaFn = vi.fn(async (cmd, args) =>
      args[0] === 'plugins' ? { exitCode: 0, stdout: JSON.stringify(pluginsWith('user')) } : { exitCode: 1, stdout: '', stderr: 'boom' },
    );
    const result = await runner.runCodeAnalyzer({ projectRoot: '/p', packageDirs: ['force-app'], files, execaFn });
    expect(result.status).toBe('skipped');
    expect(result.reason).toMatch(/failed/);
  });

  it('U060: the findings section lists each violation and tells the model to triage, not re-hunt', () => {
    const section = runner.formatCodeAnalyzerSection({
      status: 'ok',
      violationCounts: { total: 1, sev1: 0, sev2: 1, sev3: 0, sev4: 0, sev5: 0 },
      violations: [{ rule: 'ApexCRUDViolation', engine: 'pmd', severity: 2, file: 'a.cls', line: 12, message: 'm' }],
    });
    expect(section).toContain('## CODE ANALYZER FINDINGS');
    expect(section).toContain('[sev2 High] pmd:ApexCRUDViolation a.cls:12 — m');
    const skipped = runner.formatCodeAnalyzerSection({ status: 'skipped', reason: 'Code Analyzer v5 is not installed' });
    expect(skipped).toContain('Not run: Code Analyzer v5 is not installed');
  });
});

const REVIEW_OUTPUT = `## Summary
3 issues found (1 critical, 1 high, 0 medium, 1 low).

## Findings

**[CRITICAL] Security — force-app/main/default/classes/AccountService.cls:12**
What: SOQL built by string concatenation from a request parameter.
Why: SOQL injection lets a caller read any record.
Fix: Use a bind variable: \`WHERE Name = :name\`.

**[HIGH] Governor Limits — force-app/main/default/classes/AccountService.cls:20**
What: DML inside a for loop.
Why: Hits the 150 DML limit at 200 records.
Fix: Collect records and update once after the loop.

**[LOW] Test Coverage - force-app/main/default/classes/AccountServiceTest.cls:5**
What: No assertion message.
Why: Failures are harder to read.
Fix: Add a message to Assert.areEqual.
`;

describe('machine output and severity gate (U061)', () => {
  it('U061: the review text is read into findings with severity, category, location, what, why and fix', () => {
    const { parsed, findings } = runner.parseReviewFindings(REVIEW_OUTPUT);
    expect(parsed).toBe(true);
    expect(findings).toHaveLength(3);
    expect(findings[0]).toEqual({
      severity: 'critical',
      category: 'Security',
      location: 'force-app/main/default/classes/AccountService.cls:12',
      file: 'force-app/main/default/classes/AccountService.cls',
      line: 12,
      what: 'SOQL built by string concatenation from a request parameter.',
      why: 'SOQL injection lets a caller read any record.',
      fix: 'Use a bind variable: `WHERE Name = :name`.',
    });
    expect(findings[2]).toMatchObject({ severity: 'low', category: 'Test Coverage', line: 5 });
  });

  it('U061: "No issues found" is a parsed, empty review; free text is not parsed', () => {
    expect(runner.parseReviewFindings('## Summary\nNo issues found in this diff.\n')).toEqual({ parsed: true, findings: [] });
    expect(runner.parseReviewFindings('I could not review this.').parsed).toBe(false);
  });

  it('U061: the gate fails on a finding at or above the threshold and fails closed on an unreadable review', () => {
    const { findings } = runner.parseReviewFindings(REVIEW_OUTPUT);
    expect(runner.evaluateGate({ parsed: true, findings }, 'critical').failed).toBe(true);
    expect(runner.evaluateGate({ parsed: true, findings: findings.slice(1) }, 'critical').failed).toBe(false);
    expect(runner.evaluateGate({ parsed: true, findings: findings.slice(1) }, 'high').failed).toBe(true);
    expect(runner.evaluateGate({ parsed: true, findings: [findings[2]] }, 'medium').failed).toBe(false);
    expect(runner.evaluateGate({ parsed: true, findings: [] }, undefined).failed).toBe(false);
    const unreadable = runner.evaluateGate({ parsed: false, findings: [] }, 'high');
    expect(unreadable.failed).toBe(true);
    expect(unreadable.reason).toMatch(/could not read/i);
    expect(() => runner.evaluateGate({ parsed: true, findings: [] }, 'severe')).toThrow(/--fail-on/);
  });

  it('U061: the PR comment carries the review and the Code Analyzer counts', () => {
    const body = runner.buildReviewComment({
      base: 'main',
      review: REVIEW_OUTPUT,
      analyzer: { status: 'ok', violations: [{}, {}], violationCounts: { total: 2 } },
    });
    expect(body).toMatch(/^## sfdt review \(vs main\)/);
    expect(body).toContain('**[CRITICAL] Security');
    expect(body).toContain('Code Analyzer: 2 violations on the changed files');
  });
});
