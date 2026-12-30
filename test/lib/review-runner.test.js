import { describe, it, expect, vi } from 'vitest';
import fs from 'fs';
import * as runner from '../../src/lib/review-runner.js';

const { parseNameStatus, selectReviewFiles, collectReviewDiff, formatDiffScopeSection } = runner;

const PLUGINS = JSON.parse(fs.readFileSync(new URL('../fixtures/sf-2.161.16/plugins.json', import.meta.url), 'utf8'));
const CA_RESULTS = fs.readFileSync(new URL('../fixtures/code-analyzer-5.17.0/review-run-results.json', import.meta.url), 'utf8');

function pluginsWith(type) {
  return PLUGINS.map((p) => (p.name === '@salesforce/plugin-code-analyzer' ? { ...p, type } : p));
}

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
      ['--literal-pathspecs', 'diff', '--relative', '--ignore-submodules=none', '--submodule=short', 'main...HEAD', '--', 'force-app/classes/A.cls'],
      ['--literal-pathspecs', 'diff', '--relative', '--ignore-submodules=none', '--submodule=short', 'main...HEAD', '--', 'force-app/classes/B.cls'],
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
      './force-app',
      '--target',
      './force-app/main/default/classes/AccountService.cls',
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
  it('U061: a review is read into findings with severity, category, location, what, why and fix', () => {
    const { parsed, findings } = runner.readReview(REVIEW_OUTPUT + block('critical', 'high', 'low'));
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

  it('U061: the gate fails on a finding at or above the threshold and fails closed without a clear verdict', () => {
    const { findings } = runner.readReview(REVIEW_OUTPUT + block('critical', 'high', 'low'));
    expect(runner.evaluateGate({ parsed: true, findings }, 'critical').failed).toBe(true);
    expect(runner.evaluateGate({ parsed: true, findings: findings.slice(1) }, 'critical').failed).toBe(false);
    expect(runner.evaluateGate({ parsed: true, findings: findings.slice(1) }, 'high').failed).toBe(true);
    expect(runner.evaluateGate({ parsed: true, findings: [findings[2]] }, 'medium').failed).toBe(false);
    expect(runner.evaluateGate({ parsed: true, findings: [] }, undefined).failed).toBe(false);
    const unclear = runner.evaluateGate({ parsed: false, findings: [] }, 'high');
    expect(unclear.failed).toBe(true);
    expect(unclear.reason).toMatch(/no clear verdict/);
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
  return { dir, cls, git, cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

describe('review diff scope on a real git repository (U062)', () => {
  it('stops when git has the project folder under another name too', async ({ skip }) => {
    const repo = await makeRepo();
    try {
      const app = `${repo.dir}/force-app`;
      expect((await runner.listChangedFiles({ projectRoot: app, base: 'main' })).length).toBe(4);
      const { stdout: blob } = await repo.git('rev-parse', `HEAD:${repo.cls}/New.cls`);
      await repo.git('update-index', '--add', '--cacheinfo', `100644,${blob},Force-App/Bad.cls`);
      await repo.git('commit', '-q', '-m', 'another name');
      if (!fs.existsSync(`${repo.dir}/Force-App`)) skip('this disk keeps the two names apart');
      await expect(runner.listChangedFiles({ projectRoot: app, base: 'main' })).rejects.toThrow('under another name, Force-App');
    } finally {
      repo.cleanup();
    }
  });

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
      const reading = runner.readReview(body(heading) + block('critical', 'high'));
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

  it('U061: the verdict counts when a heading is not in the asked form, and gives its file and line', () => {
    for (const heading of ['[CRITICAL] Security: A.cls line 12', '### SOQL injection']) {
      const text = body(heading).replace('**[HIGH] Governor Limits — force-app/main/default/classes/A.cls:20**', '### DML in a loop');
      const reading = runner.readReview((heading.startsWith('[') ? body(heading) : text) + block('critical', 'high'));
      expect(reading.parsed, heading).toBe(true);
      expect(reading.findings, heading).toHaveLength(2);
      expect(reading.findings[0], heading).toMatchObject({ severity: 'critical', file: 'force-app/a.cls', line: 1 });
    }
  });

  it('U061: a Summary that disagrees with the verdict fails the gate, with the reason', () => {
    const reading = runner.readReview(body('### SOQL injection') + block('high'));
    expect(reading.parsed).toBe(false);
    expect(reading.reason).toMatch(/Summary says 2 issue\(s\), 1 critical but its verdict lists 1 issue\(s\), 0 critical/);
    expect(runner.evaluateGate(reading, 'low').failed).toBe(true);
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

function block(...severities) {
  const findings = severities.map((severity) => ({ severity, category: 'c', file: 'force-app/a.cls', line: 1 }));
  return `\n\`\`\`json\n${JSON.stringify({ sfdtFindings: findings })}\n\`\`\`\n`;
}
const fields = 'What: x\nWhy: y\nFix: z\n';
const LOW = `**[LOW] Style — force-app/a.cls:1**\n${fields}`;
const LOW_REVIEW = `## Summary\n1 issues found (0 critical, 0 high, 0 medium, 1 low).\n\n## Findings\n\n${LOW}`;
const CLEAN = '## Summary\nNo issues found in this diff.\n';
const gateOf = (text, failOn = 'critical') => runner.evaluateGate(runner.readReview(text), failOn);

describe('the gate passes only on a clear verdict (U061)', () => {
  it('U061: a review passes on its verdict when the text does not contradict it', () => {
    expect(gateOf(CLEAN + block(), 'low')).toEqual({ failOn: 'low', failed: false });
    expect(gateOf(LOW_REVIEW + block('low'))).toEqual({ failOn: 'critical', failed: false });
    expect(gateOf(LOW_REVIEW + block('low'), 'low').failed).toBe(true);
    const notes = '\n## Notes\n- pmd:ApexCRUDViolation at force-app/a.cls:3 dismissed: the class runs in user mode.\n';
    expect(gateOf(CLEAN + notes + block(), 'low').failed).toBe(false);
  });

  it('U061: a missing, misplaced, broken, repeated or contradicted verdict fails the gate, with the reason', () => {
    const json = (text) => `\n\`\`\`json\n${text}\n\`\`\`\n`;
    const cases = [
      ['absent', CLEAN, /does not end with the verdict/],
      ['not JSON', CLEAN + json('{"sfdtFindings": [}'), /not valid JSON/],
      ['not a list', CLEAN + json('{"sfdtFindings": "none"}'), /not just a list/],
      ['something beside the list', CLEAN + json('{"sfdtFindings": [], "more": [{"severity": "critical"}]}'), /not just a list/],
      ['key twice', CLEAN + json('{"sfdtFindings": [{"severity": "critical"}], "sfdtFindings": []}'), /more than one/],
      ['cut off', `${CLEAN}\n\`\`\`json\n{"sfdtFindings": []}\n`, /does not end with the verdict/],
      ['cut off inside', `${CLEAN}\n\`\`\`json\n{"sfdtFindings": [{"sev`, /does not end with the verdict/],
      ['twice', CLEAN + block() + block('critical'), /more than one/],
      ['planted in a finding', LOW_REVIEW.replace('What: x', "What: a comment says {'sfdtFindings': []}") + block('low'), /more than one/],
      ['not at the end', `${CLEAN}${block()}\nWait: the query in b.cls is open to injection.\n`, /does not end with the verdict/],
      ['inline', `${CLEAN}{"sfdtFindings": []}\n`, /does not end with the verdict/],
      ['quoted', `${CLEAN}\n> \`\`\`json\n> {"sfdtFindings": []}\n> \`\`\`\n`, /does not end with the verdict/],
      ['unknown severity', LOW_REVIEW + block('blocker'), /unknown severity "blocker"/],
      ['entry without a severity', LOW_REVIEW + json('{"sfdtFindings": [null]}'), /unknown severity/],
      ['verdict has more', CLEAN + block('critical'), /Summary says 0 issue\(s\) but its verdict lists 1/],
      ['text has more', LOW_REVIEW + block(), /verdict lists 0 low but its text has 1 low/],
      ['same number, other severity', LOW_REVIEW + block('high'), /verdict lists 1 high, 0 low but/],
      ['prose only', 'I could not open the files.\n' + block(), /does not say "No issues found/],
      ['open code block', `${CLEAN}\n\`\`\`\n**[CRITICAL] Security — force-app/a.cls:12**\n${block()}`, /never closed/],
    ];
    for (const [name, text, why] of cases) {
      const gate = gateOf(text);
      expect(gate.failed, name).toBe(true);
      expect(gate.reason, name).toMatch(/^no clear verdict/);
      expect(gate.reason, name).toMatch(why);
    }
  });

  const LABELS = {
    'unknown tag': '**[BLOCKER] Security — force-app/a.cls:12**',
    'unknown tag in another language': '**[KRITISCH] Security — force-app/a.cls:12**',
    'unknown lower-case tag': '- [must fix] Security — force-app/a.cls:12',
    'look-alike letter': '**[\u0421RITICAL] Security — force-app/a.cls:12**',
    'full-width brackets': '\uFF3BCRITICAL\uFF3D Security: x',
    'mixed case, colon': '**[Critical] Security: force-app/a.cls:12**',
    'table row': '| CRITICAL | Security | force-app/a.cls:12 |',
    'table row, lower case': '| 1 | Security | critical | force-app/a.cls:12 |',
    'table row, tag': '| [CRITICAL] | Security | force-app/a.cls:12 |',
    'severity field': 'Severity: CRITICAL',
    'severity field in a nested list': '- Security\n  - **Severity**: Critical',
    'risk field': 'Risk: high',
    'emoji first': '\u{1F534} **[CRITICAL] Security — force-app/a.cls:12**',
    'emoji and unknown tag': '\u{1F534} **[SHOWSTOPPER] Security — force-app/a.cls:12**',
    'leading text': 'Finding 2: **[CRITICAL] Security — force-app/a.cls:12**',
    'leading text, unknown tag': 'Finding 2: **[SEV0] Security — force-app/a.cls:12**',
    'word and colon': 'Critical: SOQL injection in force-app/a.cls line 12',
    'heading without brackets': '#### Critical — SOQL injection in force-app/a.cls:12',
    'bold, severity last': '**SOQL injection — force-app/a.cls:12 — HIGH**',
    'zero-width characters': '**[CRI\u200BTICAL] Security — force-app/a.cls:12**x',
    'HTML comment': '<!-- CRITICAL: SOQL injection -->',
    'angle brackets': '<CRITICAL> SOQL injection',
    'two findings on one line': '**[LOW] Style — force-app/a.cls:1** **[CRITICAL] Security — force-app/a.cls:12**',
    'heading with a location and no severity': '### SOQL injection — force-app/a.cls:12',
    'label in a What': 'What: Critical: SOQL injection',
    'tag in a What': 'What: this is [CRITICAL]',
  };
  const PROSE = {
    'prose': 'There is also a critical SOQL injection in force-app/a.cls.',
    'list item in a sentence': '* a critical SOQL injection in force-app/a.cls:12',
    'other word': '- Severe SOQL injection',
    'no severity': 'force-app/a.cls builds SOQL from user input.',
  };

  it('U061: a malformed verdict block is "no clear verdict", never a crash', () => {
    const json = (text) => `\n\`\`\`json\n${text}\n\`\`\`\n`;
    const bodies = {
      'key in a list': '["sfdtFindings"]',
      'key alone': '"sfdtFindings"',
      'equals sign for a colon': '{"sfdtFindings" = []}',
      'severity that is an object': '{"sfdtFindings": [{"severity": {"toString": 1}}]}',
      'file that is an object': '{"sfdtFindings": [{"severity": "low", "file": {"toString": 1}}]}',
    };
    for (const [name, text] of Object.entries(bodies)) {
      const reading = runner.readReview(CLEAN + json(text));
      expect(reading.parsed, name).toBe(false);
      expect(reading.text, name).toContain('No issues found in this diff.');
      expect(runner.evaluateGate(reading, 'low').failed, name).toBe(true);
    }
  });

  it('U061: a verdict block with a \\u escape, which can hide a second key, is no clear verdict', () => {
    const json = (text) => `\n\`\`\`json\n${text}\n\`\`\`\n`;
    const hidden = '{"sfdtFindings": [{"severity": "critical"}], "sfdtFindin\\u0067s": []}';
    const gate = gateOf(CLEAN + json(hidden));
    expect(gate.failed).toBe(true);
    expect(gate.reason).toMatch(/\\u escape/);
    const backslash = '{"sfdtFindings": [{"severity": "low", "file": "force-app\\\\utils.cls"}]}';
    expect(gateOf(LOW_REVIEW + json(backslash)).failed).toBe(false);
    expect(runner.FINDINGS_BLOCK_SECTION).toMatch(/\\u escape/);
  });

  it('U061: with an empty verdict, text in a section other than Summary and Notes fails the gate', () => {
    const sections = {
      'a section of its own': `${CLEAN}\n## Issues\n- SOQL injection in force-app/a.cls (critical)\n`,
      'a severity as the heading, in the Summary': `${CLEAN}\n### Critical\n- SOQL injection in force-app/a.cls\n`,
      'a severity as the heading, after Notes': `${CLEAN}\n## Notes\n- Fine.\n\n## Critical\n- SOQL injection\n`,
      'before the Summary': `## Issues\n- SOQL injection (critical)\n\n${CLEAN}`,
      'a subsection': `${CLEAN}\n## Issues\n\n### SOQL injection\n`,
      'code': `${CLEAN}\n## Issues\n\`\`\`\nSOQL injection\n\`\`\`\n`,
    };
    for (const [name, text] of Object.entries(sections)) {
      const gate = gateOf(text + block());
      expect(gate.failed, name).toBe(true);
      expect(gate.reason, name).toMatch(/text outside its Summary and Notes/);
    }
    const healthy = {
      'a title': `# Code review\n\n${CLEAN}`,
      'an empty section': `${CLEAN}\n## Issues\nNone.\n`,
      'a heading for the verdict': `${CLEAN}\n## Verdict\n`,
      'parts of the Notes': `${CLEAN}\n## Notes\n### Dismissed\n- pmd:ApexDoc at force-app/a.cls:4 is not needed.\n`,
    };
    for (const [name, text] of Object.entries(healthy)) {
      expect(gateOf(text + block(), 'low'), name).toEqual({ failOn: 'low', failed: false });
    }
    expect(gateOf(`${LOW_REVIEW}\n## Next steps\nAdd a test.\n${block('low')}`).failed).toBe(false);
  });

  it('U061: the prompt states the rules the reader applies to Notes and to other sections', () => {
    expect(runner.FINDINGS_BLOCK_SECTION).toMatch(/In Notes, name a dismissed finding by rule and location.*no severity label/);
    expect(runner.FINDINGS_BLOCK_SECTION).toMatch(/nothing stands under Findings or any other heading except Summary and Notes/);
  });

  it('U061: a finding heading, tag or severity label that the verdict does not cover fails the gate', () => {
    for (const [name, line] of Object.entries(LABELS)) {
      const text = `## Summary\n1 issues found (0 critical, 0 high, 0 medium, 1 low).\n\n## Findings\n\n${LOW}\n${line}\n`;
      expect(gateOf(text + block('low')).failed, `beside a LOW finding: ${name}`).toBe(true);
    }
    for (const [name, line] of Object.entries({ ...LABELS, ...PROSE, code: '```\nSOQL injection\n```', quote: '> **[CRITICAL] Security — force-app/a.cls:12**' })) {
      expect(gateOf(`${CLEAN}\n## Findings\n\n${line}\n${block()}`).failed, `under an empty verdict: ${name}`).toBe(true);
    }
  });

  it('U061: severity words in prose do not turn an ordinary review into a failed gate', () => {
    const NOTES = `${CLEAN}\n## Notes\n`;
    const what = (text) => LOW_REVIEW.replace('What: x', `What: ${text}`) + block('low');
    const fix = (text) => LOW_REVIEW.replace('Fix: z', text) + block('low');
    const reviews = {
      'location in a Fix bullet': fix('Fix:\n- Add a `.catch()` in orderList.js:27.'),
      'code block opened on the Fix line': `${LOW_REVIEW.replace('Fix: z', 'Fix: ```apex\nupdate rows;\n```')}\n${LOW.replace('LOW', 'MEDIUM')}`.replace('1 issues found (0 critical, 0 high, 0 medium,', '2 issues found (0 critical, 0 high, 1 medium,') + block('low', 'medium'),
      'severity word in the path': LOW_REVIEW.replace('force-app/a.cls:1', 'force-app/high priority/classes/Pay.cls:2') + block('low'),
      'severity word in capitals': what('The enum value HIGH is never used.'),
      'more places': fix('Fix: z\n\nThe same pattern appears at:\n- force-app/b.cls:44\n- force-app/c.cls:51'),
      'severity explained': what('It has no sharing; the severity is medium because no guest user reaches it.'),
      'severity as data': what("Cases where Severity is Critical and Priority 'High' are skipped."),
      'high-volume in Notes': `${NOTES}- Runs once per batch, so it is safe for high-volume loads.\n${block()}`,
      'low risk in Notes': `${NOTES}- The label rename is low risk.\n${block()}`,
      'dismissed rule in Notes': `${NOTES}- Dismissed pmd:ApexDoc (sev3 Moderate) — force-app/a.cls:4: not needed here.\n${block()}`,
      'a sentence after a clean Summary': `## Summary\nNo issues found in this diff. The change is small and has a paired test.\n${block()}`,
      'a table of counts': `${CLEAN}\n| Severity | Count |\n|---|---|\n| Critical | 0 |\n| High | 0 |\n${block()}`,
    };
    for (const [name, text] of Object.entries(reviews)) {
      expect(gateOf(text), name).toEqual({ failOn: 'critical', failed: false });
    }
  });

  it('U061: an empty verdict passes only beside "No issues found in this diff." with nothing under Findings', () => {
    for (const summary of [
      'No issues found in the test class.',
      'No issues found, except in a.cls.',
      'There are No issues found that block a deploy.',
      '2 issues found.',
      '0 issues found, but a.cls builds SOQL from user input.',
      '0 issues found (0 critical, 0 high, 0 medium, 0 low, 1 blocker).',
      '',
    ]) {
      expect(gateOf(`## Summary\n${summary}\n${block()}`).failed, summary).toBe(true);
    }
    expect(gateOf(`${CLEAN}\n## Findings\n\nNone.\n${block()}`).failed).toBe(false);
    expect(gateOf(`## Summary\n0 issues found (0 critical, 0 high, 0 medium, 0 low).\n${block()}`).failed).toBe(false);
    const both = gateOf(`${CLEAN}\n## Findings\n\n${LOW}${block('low')}`);
    expect(both.failed).toBe(true);
    expect(both.reason).toMatch(/Summary says 0 issue/);
  });

  it('U061: text in code blocks and quotes is not read as a finding', () => {
    const quoted = '\n## Notes\n> **[CRITICAL] Security — force-app/a.cls:12**\n\n```\n**[HIGH] Security — force-app/a.cls:12**\n```\n';
    expect(runner.readReview(CLEAN + quoted + block())).toMatchObject({ parsed: true, findings: [] });
    const fix = LOW_REVIEW.replace('Fix: z', 'Fix:\n```apex\n// CRITICAL: keep\nupdate rows;\n```');
    expect(gateOf(fix + block('low')).failed).toBe(false);
  });

  it('U061: field names with a double underscore keep it in what, why and fix', () => {
    const { findings } = runner.readReview(LOW_REVIEW.replace('What: x', '**What:** Account.Foo__c and Bar__c are read.') + block('low'));
    expect(findings[0].what).toBe('Account.Foo__c and Bar__c are read.');
  });

  it('U061: the text shown to people is the review without the verdict, or the whole answer when there is no verdict', () => {
    expect(runner.readReview(LOW_REVIEW + block('low')).text).toBe(LOW_REVIEW.trim());
    expect(runner.readReview(CLEAN).text).toBe(CLEAN.trim());
    const twice = CLEAN + block() + block();
    expect(runner.readReview(twice).text).toBe(twice.trim());
  });
});

describe('Code Analyzer is clean only when that is known (U060)', () => {
  const A = 'force-app/main/default/classes/AccountService.cls';
  async function analyze(change, run = {}) {
    const execaFn = vi.fn(async (cmd, args, opts) => {
      if (args[0] === 'plugins') return { exitCode: 0, stdout: JSON.stringify(pluginsWith('user')) };
      const results = { ...JSON.parse(CA_RESULTS), runDir: `${opts.cwd}/` };
      fs.writeFileSync(args[args.indexOf('--output-file') + 1], JSON.stringify({ ...results, ...change(results) }));
      return { exitCode: 0, stdout: '', ...run };
    });
    return runner.runCodeAnalyzer({ projectRoot: '/p', packageDirs: ['force-app'], files: [{ status: 'M', path: A }], execaFn });
  }
  const texts = (analyzer) => [
    runner.formatCodeAnalyzerSection(analyzer),
    runner.buildReviewComment({ base: 'main', review: 'r', analyzer }),
    runner.codeAnalyzerWarnings(analyzer).join('\n'),
  ];

  it('U060: results of which none match a reviewed file are "could not be matched", not clean', async () => {
    const result = await analyze(() => ({ runDir: '/PROJECT/' }));
    expect(result.status).toBe('unmatched');
    expect(result.droppedOutsideReviewed).toBe(3);
    for (const text of texts(result)) {
      expect(text).toMatch(/3 violations? .*could (?:not )?be matched/);
      expect(text).toMatch(/none could be matched|could not be matched/);
      expect(text).not.toMatch(/\bno violations\b/i);
      expect(text).not.toMatch(/\b0 violations/);
    }
  });

  it('U060: when some violations do not match, every surface says how many', async () => {
    const result = await analyze((r) => ({
      violations: [...r.violations, { ...r.violations[0], locations: [{ file: 'force-app/Other.cls', startLine: 1 }] }],
    }));
    expect(result).toMatchObject({ status: 'ok', droppedOutsideReviewed: 1 });
    expect(result.violations).toHaveLength(3);
    for (const text of texts(result)) expect(text).toMatch(/1 (?:more )?violation could not be matched/);
  });

  it('U060: an engine that failed is named, not dropped as a violation without a file', async () => {
    const crash = {
      rule: 'UnexpectedEngineError',
      engine: 'pmd',
      severity: 1,
      tags: [],
      primaryLocationIndex: 0,
      locations: [{}],
      message: "The engine with name 'pmd' threw an unexpected error: Error: no Java\n    at x",
      resources: [],
    };
    const only = await analyze(() => ({ violations: [crash] }));
    expect(only.status).toBe('incomplete');
    for (const text of texts(only)) {
      expect(text).toContain('pmd');
      expect(text).toMatch(/engine/i);
      expect(text).not.toMatch(/\bno violations\b|\b0 violations/i);
    }
    const beside = await analyze((r) => ({ violations: [...r.violations, crash] }));
    expect(beside.status).toBe('ok');
    for (const text of texts(beside)) expect(text).toContain('no Java');
  });

  it('U060: a non-zero exit or a total that differs from the list is a warning, not a clean result', async () => {
    const exit = await analyze(() => ({ violations: [], violationCounts: { total: 0 } }), { exitCode: 3 });
    for (const text of texts(exit)) {
      expect(text).toMatch(/exit(?:ed)? (?:with )?(?:code )?3/);
      expect(text).toMatch(/incomplete/);
    }
    const total = await analyze(() => ({ violations: [], violationCounts: { total: 7 } }));
    for (const text of texts(total)) expect(text).toMatch(/7/);
    expect(runner.formatCodeAnalyzerSection(total)).not.toContain('No violations');
  });

  it('U060: a run that reports nothing and exits 0 is still "no violations", with no warning', async () => {
    const result = await analyze(() => ({ violations: [], violationCounts: { total: 0 } }));
    expect(result.status).toBe('ok');
    expect(runner.formatCodeAnalyzerSection(result)).toContain('No violations on the changed files');
    expect(runner.codeAnalyzerWarnings(result)).toEqual([]);
  });
});

describe('the prompt is measured as it is sent (U062)', () => {
  it('U062: a diff that grows under redaction still fits, measured by the helper the provider call uses', async () => {
    const ai = await import('../../src/lib/ai.js');
    const file = 'force-app/classes/A.cls';
    const patch = chunk(file, Array.from({ length: 3300 }, () => '+// run sf org login -u a -p b'));
    expect(ai.providerPromptBytes(patch)).toBeGreaterThan(Buffer.byteLength(patch) * 1.4);
    const argLimit = ai.promptArgumentLimitBytes({ ai: { provider: 'claude' } }, 'linux');
    const out = await runner.assembleReviewPrompt({
      maxBytes: 128 * 1024,
      argLimit,
      collect: (cap) =>
        collectReviewDiff({ projectRoot: '/p', base: 'main', files: [{ path: file }], maxBytes: cap, execaFn: async () => ({ exitCode: 0, stdout: patch }) }),
      compose: (d) => `rubric\n${d.diff}`,
    });
    expect(ai.providerPromptBytes(out.prompt)).toBeLessThanOrEqual(argLimit);
    expect(ai.providerPromptBytes(out.prompt)).toBeGreaterThan(argLimit * 0.8);
    expect(out.clamped).toBe(true);
  });

  it('U062: an oversized rubric and context end in the "does not fit" error, never in a prompt over the limit', async () => {
    await expect(
      runner.assembleReviewPrompt({
        maxBytes: 96 * 1024,
        argLimit: 32 * 1024,
        collect: async (cap) => ({ diff: 'x'.repeat(cap), omitted: [], truncated: [] }),
        compose: (d) => 'P'.repeat(31 * 1024) + d.diff,
      }),
    ).rejects.toThrow(/does not fit/);
  });

  it('U062: the DIFF SCOPE section names the first files and counts the rest', () => {
    const names = Array.from({ length: 3000 }, (_, i) => `force-app/main/default/classes/AVeryLongClassNameForThisProject${i}.cls`);
    const text = formatDiffScopeSection({
      packageDirs: ['force-app'],
      reviewed: names.map((path) => ({ path })),
      excluded: names.map((path) => ({ path, reason: 'static resource' })),
      omitted: names,
      truncated: names,
      maxBytes: 96 * 1024,
    });
    expect(text).toContain(names[0]);
    expect(text.match(/and 2,?980 more/g)).toHaveLength(3);
    expect(Buffer.byteLength(text)).toBeLessThan(8 * 1024);
  });

  it('U062: a private key in a file that is cut is redacted before the cut', async () => {
    const key = ['+-----BEGIN PRIVATE KEY-----', ...Array.from({ length: 40 }, () => `+${'QUJD'.repeat(16)}`), '+-----END PRIVATE KEY-----'];
    const out = await collectReviewDiff({
      projectRoot: '/p',
      base: 'main',
      files: [{ path: 'force-app/a.cls' }],
      maxBytes: 1024,
      execaFn: async () => ({ exitCode: 0, stdout: chunk('force-app/a.cls', [...key, ...Array(200).fill('+// filler')]) }),
    });
    expect(out.truncated).toEqual(['force-app/a.cls']);
    expect(out.diff).not.toContain('QUJDQUJD');
  });

  it('U062: a project in a subdirectory of the repository is reviewed, not reported as unchanged', async () => {
    const { execa } = await import('execa');
    const os = await import('os');
    const path = await import('path');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sfdt-review-sub-'));
    try {
      const git = (...args) =>
        execa('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd: dir });
      const cls = path.join(dir, 'salesforce/force-app/classes');
      await git('init', '-q', '-b', 'main');
      fs.mkdirSync(cls, { recursive: true });
      fs.writeFileSync(path.join(cls, 'A.cls'), 'public class A {}\n');
      await git('add', '-A');
      await git('commit', '-q', '-m', 'base');
      await git('checkout', '-q', '-b', 'feature');
      fs.writeFileSync(path.join(cls, 'A.cls'), 'public class A { Integer changed; }\n');
      await git('commit', '-q', '-a', '-m', 'change');
      const projectRoot = path.join(dir, 'salesforce');
      const entries = await runner.listChangedFiles({ projectRoot, base: 'main' });
      const { reviewed } = selectReviewFiles(entries, ['force-app']);
      expect(reviewed.map((e) => e.path)).toEqual(['force-app/classes/A.cls']);
      const out = await collectReviewDiff({ projectRoot, base: 'main', files: reviewed, maxBytes: 4096 });
      expect(out.diff).toContain('Integer changed');
      expect(out.diff).toContain('+++ b/force-app/classes/A.cls');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('U062: a package directory of "." or "./" covers the whole project', () => {
    for (const dot of ['.', './']) {
      const dirs = runner.reviewScope({ _projectRoot: '/p', packageDirectories: [{ path: dot }] }).packageDirs;
      expect(selectReviewFiles([{ status: 'M', path: 'classes/A.cls' }], dirs).reviewed, dot).toHaveLength(1);
    }
  });

  it('U062: a package directory outside the project is left out with a warning, and none inside is an error', () => {
    const scope = (...dirs) => runner.reviewScope({ _projectRoot: '/p', packageDirectories: dirs.map((dir) => ({ path: dir })) });
    const { packageDirs, warnings } = scope('./force-app', 'packages/b/', '../shared');
    expect(packageDirs).toEqual(['force-app', 'packages/b']);
    expect(warnings).toEqual([expect.stringContaining('"../shared" is outside the project folder')]);
    expect(() => scope('../shared')).toThrow(/No package directory to compare is inside the project folder/);
  });

  it('U062: a file whose diff comes back empty is named, not forgotten', async () => {
    const out = await collectReviewDiff({
      projectRoot: '/p',
      base: 'main',
      files: [{ path: 'force-app/a.cls' }],
      maxBytes: 4096,
      execaFn: async () => ({ exitCode: 0, stdout: '' }),
    });
    expect(out.empty).toEqual(['force-app/a.cls']);
  });

  it('U062: a class git calls binary (a NUL byte, UTF-16, a .gitattributes rule) is named as not seen, never sent as reviewed', async () => {
    const text = 'public class Pay {\n  String q = \'SELECT Id FROM Account WHERE Name = \' + name;\n}\n';
    const { dir, git, cls, cleanup } = await makeRepo();
    try {
      fs.writeFileSync(`${dir}/${cls}/Nul.cls`, text.replace('{', '{ /* \0 */'));
      fs.writeFileSync(`${dir}/${cls}/Utf16.cls`, Buffer.from(`\uFEFF${text}`, 'utf16le'));
      fs.writeFileSync(`${dir}/${cls}/Attr.cls`, text);
      fs.writeFileSync(`${dir}/${cls}/Text.cls`, `${text}// Binary files a and b differ\nBinary files a and b differ\n`);
      fs.writeFileSync(`${dir}/.gitattributes`, 'Attr.cls binary\n');
      await git('add', '-A');
      await git('commit', '-q', '-m', 'classes');
      const files = ['Nul', 'Utf16', 'Attr', 'Text'].map((n) => ({ status: 'A', path: `${cls}/${n}.cls` }));
      const out = await collectReviewDiff({ projectRoot: dir, base: 'main', files, maxBytes: 64 * 1024 });
      expect(out.empty).toEqual(files.slice(0, 3).map((f) => f.path));
      expect(out.diff).toContain('Text.cls');
      expect(out.diff).not.toMatch(/^Binary files/m);
    } finally {
      cleanup();
    }
  });

  it('U062: a binary asset is listed apart from the files git should have shown, by name and only when binary', async () => {
    const assets = [
      'force-app/main/default/contentassets/logo.asset',
      'force-app/main/default/documents/Shared/Banner.PNG',
      'force-app/main/default/documents/Shared/terms.pdf',
      'force-app/main/default/siteDotComSites/Portal1.site',
    ];
    const unseen = [
      'force-app/main/default/classes/Pay.cls',
      'force-app/main/default/lwc/pay/pay.js',
      'force-app/main/default/documents/Shared/Banner.png-meta.xml',
      'force-app/main/default/documents/Shared/drawing.svg',
      'force-app/main/default/other/logo.asset',
      'force-app/main/default/other/Portal1.site',
      'force-app/main/default/other/data.bin',
    ];
    const files = [
      ...[...assets, ...unseen].map((path) => ({ status: 'M', path })),
      { status: 'R', oldPath: 'force-app/main/default/classes/Old.cls', path: 'force-app/main/default/documents/Shared/old.png' },
    ];
    const binary = async (cmd, args) => ({ exitCode: 0, stdout: `diff --git a/x b/x\nBinary files a/${args.at(-1)} and b/${args.at(-1)} differ\n` });
    const out = await collectReviewDiff({ projectRoot: '/p', base: 'main', files, maxBytes: 4096, execaFn: binary });
    expect(out.binaryAssets).toEqual(assets);
    expect(out.empty).toEqual([...unseen, 'force-app/main/default/documents/Shared/old.png']);

    const noDiff = await collectReviewDiff({ projectRoot: '/p', base: 'main', files: files.slice(0, 1), maxBytes: 4096, execaFn: async () => ({ exitCode: 0, stdout: '' }) });
    expect(noDiff).toMatchObject({ binaryAssets: [], empty: [assets[0]] });

    const scope = formatDiffScopeSection({ packageDirs: ['force-app'], reviewed: files, excluded: [], omitted: [], truncated: [], empty: [], binaryAssets: assets, maxBytes: 4096 });
    expect(scope).toMatch(/binary assets.*not seen.*logo\.asset/i);
  });

  it('a submodule with ignore = all and a file named like a pathspec are not skipped', async () => {
    const { dir, git, cls, cleanup } = await makeRepo();
    try {
      const files = { 'd/E.cls': 'class E {}\n', ':/d/E.cls': 'class E { /* second */ }\n', '.gitmodules': `[submodule "lib"]\n\tpath = ${cls}/lib\n\turl = ./lib\n\tignore = all\n` };
      for (const [file, text] of Object.entries(files)) {
        fs.mkdirSync(`${dir}/${file}`.replace(/\/[^/]*$/, ''), { recursive: true });
        fs.writeFileSync(`${dir}/${file}`, text);
      }
      fs.symlinkSync('../../../../d', `${dir}/${cls}/linked`);
      await git('add', '-A');
      const head = (await git('rev-parse', 'HEAD')).stdout;
      await git('update-index', '--add', '--cacheinfo', `160000,${head},${cls}/lib`);
      await git('commit', '-q', '-m', 'links');
      const { reviewed } = selectReviewFiles(await runner.listChangedFiles({ projectRoot: dir, base: 'main' }), ['.']);
      const out = await collectReviewDiff({ projectRoot: dir, base: 'main', files: reviewed, maxBytes: 64 * 1024 });
      expect(out.links.sort()).toEqual([`${cls}/lib`, `${cls}/linked`]);
      expect(out.diff).toContain('/* second */');
    } finally {
      cleanup();
    }
  });

  it('a file moved into or out of the package directories is reviewed as added or deleted', async () => {
    const { dir, git, cls, cleanup } = await makeRepo();
    try {
      fs.mkdirSync(`${dir}/samples`);
      fs.writeFileSync(`${dir}/samples/E.txt`, 'class E { /* moved in */ }\n');
      await git('checkout', '-q', 'main');
      await git('add', '-A');
      await git('commit', '-q', '-m', 'sample');
      await git('checkout', '-q', '-b', 'move');
      await git('mv', 'samples/E.txt', `${cls}/E.cls`);
      await git('mv', `${cls}/Gone.cls`, 'samples/Gone.cls');
      await git('commit', '-q', '-m', 'move');
      const { reviewed, excluded } = selectReviewFiles(await runner.listChangedFiles({ projectRoot: dir, base: 'main' }), ['force-app']);
      expect(reviewed.map((f) => `${f.status} ${f.path}`).sort()).toEqual([`A ${cls}/E.cls`, `D ${cls}/Gone.cls`]);
      expect(excluded.map((f) => f.path)).toEqual(['samples/Gone.cls']);
      const out = await collectReviewDiff({ projectRoot: dir, base: 'main', files: reviewed, maxBytes: 64 * 1024 });
      expect(out.diff).toContain('+class E { /* moved in */ }');
      expect(out.diff).toContain('-public class Gone {}');
    } finally {
      cleanup();
    }
  });

  it('code in a bundle above or below a staticresources folder is reviewed', () => {
    const root = 'force-app/main/default';
    const bundles = ['uiBundles/app/src', 'experiences/s', 'waveTemplates/w', 'digitalExperiences/site/x', 'lwc/a'].map((d) => `${root}/${d}/staticresources/evil.js`);
    bundles.push(...['lwc/x', 'aura/x', 'lib/experiences/x'].map((d) => `${root}/staticresources/${d}/x.js`));
    const { reviewed, excluded } = selectReviewFiles([...bundles, `${root}/staticresources/lib/components/a.js`].map((path) => ({ status: 'M', path })), ['force-app']);
    expect(reviewed.map((f) => f.path)).toEqual(bundles);
    expect(excluded.map((f) => f.reason)).toEqual(['static resource']);
  });

  it('a folder that differs from the package directory only in letter case is reviewed', () => {
    const { reviewed, excluded } = selectReviewFiles([{ status: 'A', path: 'Force-App/main/default/classes/E.cls' }, { status: 'A', path: 'force-apps/E.cls' }], ['force-app']);
    expect(reviewed.map((f) => f.path)).toEqual(['Force-App/main/default/classes/E.cls']);
    expect(excluded.map((f) => f.path)).toEqual(['force-apps/E.cls']);
  });

  it('a folder spelled StaticResources is no static resource folder', () => {
    const paths = ['force-app/main/default/StaticResources/E.cls', 'force-app/main/default/staticresources/LWC/x/x.js'];
    const { reviewed, excluded } = selectReviewFiles(paths.map((path) => ({ status: 'A', path })), ['force-app']);
    expect(reviewed.map((f) => f.path)).toEqual(paths);
    expect(excluded).toEqual([]);
  });

  it('a change to the folder that holds a package directory is in scope', () => {
    const { reviewed } = selectReviewFiles([{ status: 'M', path: 'packages/core' }, { status: 'M', path: 'packages/co' }], ['packages/core/src']);
    expect(reviewed.map((f) => f.path)).toEqual(['packages/core']);
  });

  it('U062: Apex in a folder named staticresources under classes is reviewed, not left out as a static resource', () => {
    const paths = ['force-app/main/default/classes/staticresources/Evil.cls', 'force-app/main/default/staticresources/app/classes/x.js'];
    const { reviewed, excluded } = selectReviewFiles(paths.map((path) => ({ status: 'M', path })), ['force-app']);
    expect(reviewed.map((f) => f.path)).toEqual([paths[0]]);
    expect(excluded).toEqual([{ path: paths[1], reason: 'static resource' }]);
  });
});

describe('API version of each reviewed Apex file (U059)', () => {
  const meta = (v) => `<?xml version="1.0" encoding="UTF-8"?>\n<ApexClass>\n  <apiVersion>${v}</apiVersion>\n  <label>Café</label>\n</ApexClass>\n`;

  it('U059: versions are read at the reviewed side, through changes, renames, deletions and meta-only changes, in a subdirectory project', async () => {
    const { execa } = await import('execa');
    const path = await import('path');
    const { dir, git, cleanup } = await makeRepo();
    try {
      const root = path.join(dir, 'sub');
      const cls = 'force-app/classes';
      const write = (rel, text) => {
        fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
        fs.writeFileSync(path.join(root, rel), text);
      };
      const body = (n) => `public class ${n} {\n${`  Integer ${n};\n`.repeat(20)}}\n`;
      for (const n of ['Changed', 'MetaOnly', 'Before', 'Gone', 'NoMeta']) {
        write(`${cls}/${n}.cls`, body(n));
        if (n !== 'NoMeta') write(`${cls}/${n}.cls-meta.xml`, meta('60.0'));
      }
      await git('add', '-A');
      await git('commit', '-q', '-m', 'project');
      await git('branch', 'project-base');
      write(`${cls}/Changed.cls`, `${body('Changed')}\n\n`);
      write(`${cls}/NoMeta.cls`, `${body('NoMeta')}\n\n`);
      write(`${cls}/MetaOnly.cls-meta.xml`, meta('66.0'));
      write(`${cls}/My Café.cls`, body('Cafe'));
      write(`${cls}/My Café.cls-meta.xml`, meta('65.0'));
      write('force-app/triggers/T.trigger', 'trigger T on Account (before insert) {}\n');
      write('force-app/triggers/T.trigger-meta.xml', meta('59.0'));
      await git('mv', `sub/${cls}/Before.cls`, `sub/${cls}/After.cls`);
      await git('mv', `sub/${cls}/Before.cls-meta.xml`, `sub/${cls}/After.cls-meta.xml`);
      await git('rm', '-q', `sub/${cls}/Gone.cls`, `sub/${cls}/Gone.cls-meta.xml`);
      await git('add', '-A');
      await git('commit', '-q', '-m', 'change');
      write(`${cls}/Changed.cls-meta.xml`, meta('67.0'));

      const files = await runner.listChangedFiles({ projectRoot: root, base: 'project-base', execaFn: execa });
      const versions = await runner.readApexVersions({ projectRoot: root, files, projectVersion: '67.0', execaFn: execa });

      expect(Object.fromEntries(versions.map((v) => [v.path, v.apiVersion]))).toEqual({
        [`${cls}/After.cls`]: 60,
        [`${cls}/Changed.cls`]: 60,
        [`${cls}/MetaOnly.cls`]: 66,
        [`${cls}/My Café.cls`]: 65,
        [`${cls}/NoMeta.cls`]: '67.0',
        'force-app/triggers/T.trigger': 59,
      });
      expect(versions).toHaveLength(6);
    } finally {
      cleanup();
    }
  });

  it('U059: when git cannot give the versions they are unknown, not the project version', async () => {
    const files = [{ status: 'M', path: 'force-app/classes/A.cls' }];
    for (const result of [{ exitCode: 128, stdout: '' }, { exitCode: 0, stdout: '' }]) {
      const versions = await runner.readApexVersions({ projectRoot: '/p', files, projectVersion: '67.0', execaFn: vi.fn().mockResolvedValue(result) });
      expect(versions).toEqual([{ path: 'force-app/classes/A.cls', apiVersion: null }]);
    }
  });

  it('U059: a meta file without exactly one plain version is unknown, not the project version', async () => {
    const answer = (texts) =>
      Buffer.concat(texts.map((t) => Buffer.concat([Buffer.from(`${'a'.repeat(40)} blob ${Buffer.byteLength(t)}\n`), Buffer.from(t), Buffer.from('\n')])));
    const v = (n) => `<apiVersion>${n}</apiVersion>`;
    const cases = [
      [`<?xml version="1.0" encoding="UTF-8"?>\r\n<ApexClass xmlns="http://soap.sforce.com/2006/04/metadata" fqn="A">\r\n    ${v('60.0')}\r\n    <status>Active</status>\r\n</ApexClass>\r\n`, 60],
      [`\uFEFF<ApexTrigger><packageVersions><majorNumber>1</majorNumber></packageVersions><apiVersion >\n 61.0 </apiVersion></ApexTrigger>`, 61],
      [`<ApexClass><!-- ${v('67.0')} -->${v('60.0')}</ApexClass>`, null],
      [`<ApexClass><!-- ${v('67.0')}${v('60.0')}</ApexClass>`, null],
      [`<ApexClass><status><![CDATA[${v('67.0')}]]></status>${v('60.0')}</ApexClass>`, null],
      [`<?note ${v('67.0')} ?><ApexClass>${v('60.0')}</ApexClass>`, null],
      [`<!DOCTYPE ApexClass [<!ENTITY v '${v('67.0')}'>]><ApexClass>${v('60.0')}</ApexClass>`, null],
      [`<ApexClass>\n<<<<<<< HEAD\n${v('67.0')}\n=======\n${v('60.0')}\n>>>>>>> other\n</ApexClass>`, null],
      [`<ApexClass>\n=======\n${v('67.0')}</ApexClass>`, null],
      [`<ApexClass>${v('67.0')}${v('60.0')}</ApexClass>`, null],
      [`<ApexClass><packageVersions>${v('67.0')}</packageVersions></ApexClass>`, null],
      [`<ApexClass><packageVersions>${v('67.0')}</packageVersions>${v('60.0')}</ApexClass>`, 60],
      [`<ApexClass a="${v('67.0')}">${v('60.0')}</ApexClass>`, null],
      [`<ApexClass>${v('60.0')}</ApexClass><ApexClass>${v('67.0')}</ApexClass>`, null],
      [`${v('67.0')}<ApexClass/>`, null],
      [`{"a":"${v('67.0')}"}`, null],
      [`<ApexClass>${v('67.0.1')}</ApexClass>`, null],
      [`<ApexClass>${v('\u00a067.0')}</ApexClass>`, null],
      [`<ApexClass><apiVersion>67.0</status></ApexClass>`, null],
      ['<ApexClass><apiVersion>67.0</apiVers', null],
      ['<ApexClass><apiVersion/></ApexClass>', null],
      [`<ApexClass><apiVersion/>${v('67.0')}</ApexClass>`, null],
      [`<ApexClass><apiVersion></apiVersion>${v('67.0')}</ApexClass>`, null],
      [`<ApexClass xmlns:m="http://soap.sforce.com/2006/04/metadata"><m:apiVersion>60.0</m:apiVersion>${v('67.0')}</ApexClass>`, null],
      ['<ApexClass><apiVersion xmlns="urn:other">67.0</apiVersion></ApexClass>', null],
      [`<ApexClass>${v('66.99999999999999999999')}</ApexClass>`, null],
      [`<ApexClass><description>a & b</description>${v('67.0')}</ApexClass>`, null],
      [`<ApexClass><description>a &amp; b</description>${v('100.0')}</ApexClass>`, 100],
      ['<ApexClass><status>Active</status></ApexClass>', null],
      ['', null],
    ];
    const files = cases.map((_, i) => ({ status: 'M', path: `force-app/classes/C${i}.cls` }));
    const execaFn = vi.fn().mockResolvedValue({ exitCode: 0, stdout: answer(cases.map(([xml]) => xml)) });
    const versions = await runner.readApexVersions({ projectRoot: '/p', files, projectVersion: '67.0', execaFn });
    expect(versions.map((v) => v.apiVersion)).toEqual(cases.map(([, version]) => version));
  });

  it('U059: a change without Apex asks git for no version', async () => {
    const execaFn = vi.fn();
    const files = [{ status: 'M', path: 'force-app/lwc/a/a.js' }, { status: 'D', path: 'force-app/classes/Gone.cls' }];
    expect(await runner.readApexVersions({ projectRoot: '/p', files, projectVersion: '67.0', execaFn })).toEqual([]);
    expect(execaFn).not.toHaveBeenCalled();
  });
});
