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
const CA_RESULTS = fs.readFileSync(new URL('../fixtures/code-analyzer-5.17.0/review-run-results.json', import.meta.url), 'utf8');

function pluginsWith(type) {
  return PLUGINS.map((p) => (p.name === '@salesforce/plugin-code-analyzer' ? { ...p, type } : p));
}

/**
 * execa stand-in: `sf plugins --json` returns `plugins`; `sf code-analyzer run` writes the
 * fixture, with `runDir` set to the working directory it was run in, as the real run does.
 */
function sfStub(plugins) {
  return vi.fn(async (cmd, args, opts) => {
    if (cmd === 'sf' && args[0] === 'plugins') return { exitCode: 0, stdout: JSON.stringify(plugins) };
    if (cmd === 'sf' && args[0] === 'code-analyzer') {
      const out = args[args.indexOf('--output-file') + 1];
      fs.writeFileSync(out, JSON.stringify({ ...JSON.parse(CA_RESULTS), runDir: `${opts.cwd}/` }));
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
    const execaFn = vi.fn(async (cmd, args) => ({ stdout: args.at(-1).endsWith('A.cls') ? small : big, exitCode: 0 }));
    const files = [{ path: 'force-app/classes/A.cls' }, { path: 'force-app/classes/B.cls' }];

    const out = await collectReviewDiff({ projectRoot: '/p', base: 'main', files, maxBytes: 4096, execaFn });

    expect(execaFn.mock.calls.map((c) => c[1])).toEqual([
      ['diff', 'main...HEAD', '--', 'force-app/classes/A.cls'],
      ['diff', 'main...HEAD', '--', 'force-app/classes/B.cls'],
    ]);
    expect(execaFn).toHaveBeenCalledWith('git', expect.any(Array), expect.objectContaining({ cwd: '/p' }));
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

// ─── Round 2: real git repository, prompt size, unchanged-file violations, fail-closed gate ──

/** A throwaway git repository: `main` holds the base, HEAD the change. */
async function makeRepo() {
  const { execa } = await import('execa');
  const os = await import('os');
  const path = await import('path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sfdt-review-u062-'));
  const git = (...args) =>
    execa('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', ...args], {
      cwd: dir,
    });
  const write = (rel, text) => {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), text);
  };
  const cls = 'force-app/main/default/classes';
  await git('init', '-q', '-b', 'main');
  write(`${cls}/Old.cls`, 'public class Old {\n  // body\n}\n');
  write(`${cls}/Gone.cls`, 'public class Gone {}\n');
  write('package-lock.json', '{}\n');
  await git('add', '-A');
  await git('commit', '-q', '-m', 'base');
  await git('checkout', '-q', '-b', 'feature');
  write(`${cls}/Café.cls`, `public class Café {\n${'  // café line\n'.repeat(40)}}\n`);
  write(`${cls}/My Class.cls`, `public class MyClass {\n${'  // spaced line\n'.repeat(40)}}\n`);
  await git('mv', `${cls}/Old.cls`, `${cls}/New.cls`);
  await git('rm', '-q', `${cls}/Gone.cls`);
  write('package-lock.json', '{"lockfileVersion": 3}\n');
  await git('add', '-A');
  await git('commit', '-q', '-m', 'change');
  return { dir, cls, cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

describe('review diff scope on a real git repository (U062)', () => {
  it('U062: a non-ASCII name, a name with spaces, a rename and a deletion are all reviewed and diffed', async () => {
    const repo = await makeRepo();
    try {
      const entries = await runner.listChangedFiles({ projectRoot: repo.dir, base: 'main' });
      const { reviewed, excluded } = selectReviewFiles(entries, ['force-app']);
      const byPath = Object.fromEntries(reviewed.map((e) => [e.path, e]));
      expect(Object.keys(byPath).sort()).toEqual(
        [`${repo.cls}/Café.cls`, `${repo.cls}/Gone.cls`, `${repo.cls}/My Class.cls`, `${repo.cls}/New.cls`].sort(),
      );
      expect(byPath[`${repo.cls}/New.cls`]).toMatchObject({ status: 'R', oldPath: `${repo.cls}/Old.cls` });
      expect(byPath[`${repo.cls}/Gone.cls`].status).toBe('D');
      expect(excluded.map((e) => e.path)).toEqual(['package-lock.json']);

      const out = await collectReviewDiff({ projectRoot: repo.dir, base: 'main', files: reviewed, maxBytes: 256 * 1024 });
      expect(out.diff).toContain('café line');
      expect(out.diff).toContain('spaced line');
      expect(out.diff).toContain('rename to force-app/main/default/classes/New.cls');
      expect(out.diff).toContain('-public class Gone {}');
      expect(out.diff).not.toContain('lockfileVersion');
      expect(out.omitted).toEqual([]);
    } finally {
      repo.cleanup();
    }
  });

  it('U062: files cut or left out by the cap are named by their real path, spaces and non-ASCII included', async () => {
    const repo = await makeRepo();
    try {
      const entries = await runner.listChangedFiles({ projectRoot: repo.dir, base: 'main' });
      const { reviewed } = selectReviewFiles(entries, ['force-app']);
      const out = await collectReviewDiff({ projectRoot: repo.dir, base: 'main', files: reviewed, maxBytes: 300 });
      const named = [...out.truncated, ...out.omitted];
      expect(named).not.toContain('(unknown file)');
      expect(named.sort()).toEqual(reviewed.map((e) => e.path).sort());
      expect(named).toContain(`${repo.cls}/My Class.cls`);
      expect(named).toContain(`${repo.cls}/Café.cls`);
    } finally {
      repo.cleanup();
    }
  });

  it('U062: a base git cannot resolve is an error carrying git\'s message, not an empty file list', async () => {
    const repo = await makeRepo();
    try {
      await expect(runner.listChangedFiles({ projectRoot: repo.dir, base: 'origin/does-not-exist' })).rejects.toThrow(
        /origin\/does-not-exist/,
      );
    } finally {
      repo.cleanup();
    }
  });

  it('U062: git -z output with a rename record carrying two paths is parsed', () => {
    const z = ['M', 'force-app/a b.cls', 'R087', 'force-app/Old.cls', 'force-app/New.cls', 'D', 'force-app/Café.cls', ''].join('\0');
    expect(parseNameStatus(z)).toEqual([
      { status: 'M', path: 'force-app/a b.cls' },
      { status: 'R', path: 'force-app/New.cls', oldPath: 'force-app/Old.cls' },
      { status: 'D', path: 'force-app/Café.cls' },
    ]);
  });
});

describe('review prompt size (U062)', () => {
  it('U062: the default cap is below what a provider that takes the prompt as one argument accepts', async () => {
    const ai = await import('../../src/lib/ai.js');
    const linux = ai.promptArgumentLimitBytes({ ai: { provider: 'claude' } }, 'linux');
    expect(linux).toBeLessThan(128 * 1024);
    expect(runner.DEFAULT_MAX_DIFF_KB * 1024).toBeLessThan(linux);
    expect(ai.promptArgumentLimitBytes({ ai: { provider: 'gemini' } }, 'linux')).toBe(linux);
    expect(ai.promptArgumentLimitBytes({ ai: { provider: 'openai' } }, 'linux')).toBe(linux);
    expect(ai.promptArgumentLimitBytes({ ai: { provider: 'http' } }, 'linux')).toBeNull();
  });

  it('U062: the whole prompt, not only the diff, is kept under the argument limit', async () => {
    const files = Array.from({ length: 5 }, (_, i) => ({ status: 'M', path: `force-app/classes/F${i}.cls` }));
    const execaFn = vi.fn(async (cmd, args) => {
      const file = args[args.length - 1];
      return { exitCode: 0, stdout: chunk(file, Array.from({ length: 300 }, (_, i) => `+${i} ${'x'.repeat(60)}`)) };
    });
    const prefix = 'P'.repeat(20 * 1024);
    const limit = 64 * 1024;
    const out = await runner.assembleReviewPrompt({
      maxBytes: 256 * 1024,
      argLimit: limit,
      collect: (cap) => collectReviewDiff({ projectRoot: '/p', base: 'main', files, maxBytes: cap, execaFn }),
      compose: (d) => prefix + d.diff,
    });
    expect(Buffer.byteLength(out.prompt)).toBeLessThanOrEqual(limit);
    expect(out.clamped).toBe(true);
    expect(out.diffResult.omitted.length).toBeGreaterThan(0);
    const noLimit = await runner.assembleReviewPrompt({
      maxBytes: 256 * 1024,
      argLimit: null,
      collect: (cap) => collectReviewDiff({ projectRoot: '/p', base: 'main', files, maxBytes: cap, execaFn }),
      compose: (d) => prefix + d.diff,
    });
    expect(noLimit.diffResult.omitted).toEqual([]);
    expect(noLimit.clamped).toBe(false);
  });

  it('U062: --max-diff-kb takes only a whole number of KB above 0', () => {
    expect(runner.parseMaxDiffKb(undefined)).toBe(runner.DEFAULT_MAX_DIFF_KB);
    expect(runner.parseMaxDiffKb('512')).toBe(512);
    for (const bad of ['0', '-5', 'abc', '1.5', '', '12kb']) {
      expect(() => runner.parseMaxDiffKb(bad)).toThrow(/--max-diff-kb/);
    }
  });
});

describe('Code Analyzer findings on the changed files only (U060)', () => {
  it('U060: violations whose primary file is not a reviewed file are dropped, and counts follow', async () => {
    const results = JSON.parse(CA_RESULTS);
    results.violations.push(
      {
        ...results.violations[0],
        locations: [{ file: 'force-app/main/default/classes/UNCHANGED_Other.cls', startLine: 3 }],
      },
      {
        ...results.violations[1],
        primaryLocationIndex: 1,
        locations: [
          { file: 'force-app/main/default/classes/AccountService.cls', startLine: 1 },
          { file: 'force-app/main/default/classes/UNCHANGED_Helper.cls', startLine: 9 },
        ],
      },
      { ...results.violations[2], locations: [{ file: '/p/force-app/main/default/classes/AccountService.cls', startLine: 30 }] },
    );
    const execaFn = vi.fn(async (cmd, args, opts) => {
      if (args[0] === 'plugins') return { exitCode: 0, stdout: JSON.stringify(pluginsWith('user')) };
      fs.writeFileSync(args[args.indexOf('--output-file') + 1], JSON.stringify({ ...results, runDir: `${opts.cwd}/` }));
      return { exitCode: 0, stdout: '' };
    });
    const result = await runner.runCodeAnalyzer({
      projectRoot: '/p',
      packageDirs: ['force-app'],
      files: [{ status: 'M', path: 'force-app/main/default/classes/AccountService.cls' }],
      execaFn,
    });
    expect(result.status).toBe('ok');
    expect(result.violations.map((v) => v.file)).toEqual(Array(4).fill('force-app/main/default/classes/AccountService.cls'));
    expect(result.violations.some((v) => /UNCHANGED/.test(JSON.stringify(v)))).toBe(false);
    expect(result.violationCounts).toMatchObject({ total: 4, sev2: 1, sev3: 1, sev4: 2 });
    expect(result.droppedOutsideReviewed).toBe(2);
  });
});

describe('the gate fails closed (U061)', () => {
  const body = (heading) =>
    [
      '## Summary',
      '2 issues found (1 critical, 1 high, 0 medium, 0 low).',
      '',
      '## Findings',
      '',
      heading,
      'What: SOQL built from a request parameter.',
      'Why: SOQL injection.',
      'Fix: Use a bind variable.',
      '',
      '**[HIGH] Governor Limits — force-app/main/default/classes/A.cls:20**',
      'What: DML in a loop.',
      'Why: DML limit.',
      'Fix: Update once.',
    ].join('\n');

  it('U061: findings written as ### [CRITICAL], - **[CRITICAL] and 1. **[CRITICAL] headings are read', () => {
    for (const heading of [
      '### [CRITICAL] Security — force-app/main/default/classes/A.cls:12',
      '- **[CRITICAL] Security — force-app/main/default/classes/A.cls:12**',
      '1. **[CRITICAL] Security — force-app/main/default/classes/A.cls:12**',
      '**[CRITICAL] Security** — `force-app/main/default/classes/A.cls:12`',
    ]) {
      const reading = runner.parseReviewFindings(body(heading));
      expect(reading.parsed, heading).toBe(true);
      expect(reading.findings[0], heading).toMatchObject({
        severity: 'critical',
        category: 'Security',
        file: 'force-app/main/default/classes/A.cls',
        line: 12,
        what: 'SOQL built from a request parameter.',
      });
      expect(runner.evaluateGate(reading, 'critical').failed).toBe(true);
    }
  });

  it('U061: a finding heading that cannot be read fails the gate, with the reason', () => {
    const reading = runner.parseReviewFindings(body('[CRITICAL] Security: A.cls line 12'));
    expect(reading.parsed).toBe(false);
    expect(reading.reason).toMatch(/could not be read/);
    const gate = runner.evaluateGate(reading, 'critical');
    expect(gate.failed).toBe(true);
    expect(gate.reason).toMatch(/could not read/i);
    expect(gate.reason).toMatch(/could not be read/);
  });

  it('U061: findings that disagree with the review\'s own Summary counts fail the gate, with the reason', () => {
    const text = body('**CRITICAL** Security — force-app/main/default/classes/A.cls:12');
    const reading = runner.parseReviewFindings(text);
    expect(reading.parsed).toBe(false);
    expect(reading.reason).toMatch(/Summary says 1 critical/);
    expect(runner.evaluateGate(reading, 'low').failed).toBe(true);
  });

  it('U061: "No issues found" is not a clean review when findings or Summary counts say otherwise', () => {
    const withCounts = runner.parseReviewFindings(
      '## Summary\n1 issues found (1 critical, 0 high, 0 medium, 0 low).\n\nNo issues found in the test class.\n',
    );
    expect(withCounts.parsed).toBe(false);
    expect(runner.evaluateGate(withCounts, 'critical').failed).toBe(true);

    const withFinding = runner.parseReviewFindings(
      '## Summary\nNo issues found in this diff.\n\n## Findings\n\n### [HIGH] Security — force-app/a.cls:3\nWhat: x\n',
    );
    expect(withFinding.findings).toHaveLength(1);
    expect(runner.evaluateGate(withFinding, 'high').failed).toBe(true);

    expect(runner.parseReviewFindings('## Summary\nNo issues found in this diff.\n')).toMatchObject({ parsed: true, findings: [] });
    expect(runner.parseReviewFindings(REVIEW_OUTPUT).parsed).toBe(true);
  });
});

describe('Code Analyzer run directory (U060)', () => {
  it('U060: a project reached through a symlink keeps its violations (runDir is the real path)', async () => {
    const os = await import('os');
    const path = await import('path');
    const real = fs.mkdtempSync(path.join(os.tmpdir(), 'sfdt-review-real-'));
    const link = `${real}-link`;
    fs.symlinkSync(real, link);
    try {
      const execaFn = vi.fn(async (cmd, args) => {
        if (args[0] === 'plugins') return { exitCode: 0, stdout: JSON.stringify(pluginsWith('user')) };
        // The core sets runDir to process.cwd() + sep, which is the resolved path.
        fs.writeFileSync(args[args.indexOf('--output-file') + 1], JSON.stringify({ ...JSON.parse(CA_RESULTS), runDir: `${fs.realpathSync(real)}/` }));
        return { exitCode: 0, stdout: '' };
      });
      const result = await runner.runCodeAnalyzer({
        projectRoot: link,
        packageDirs: ['force-app'],
        files: [{ status: 'M', path: 'force-app/main/default/classes/AccountService.cls' }],
        execaFn,
      });
      expect(result.violations).toHaveLength(3);
      expect(result.droppedOutsideReviewed).toBe(0);
    } finally {
      fs.rmSync(link, { force: true });
      fs.rmSync(real, { recursive: true, force: true });
    }
  });
});
