import { describe, it, expect, vi, beforeEach } from 'vitest';
import { Command } from 'commander';
import fs from 'fs';

vi.mock('execa', () => ({
  execa: vi.fn(),
}));

vi.mock('../../src/lib/config.js', () => ({
  loadConfig: vi.fn(),
}));

vi.mock('../../src/lib/ai.js', async (importOriginal) => ({
  providerPromptBytes: (await importOriginal()).providerPromptBytes,
  getConfiguredProvider: (await importOriginal()).getConfiguredProvider,
  isAiAvailable: vi.fn(),
  aiUnavailableMessage: vi.fn().mockReturnValue('AI provider not available'),
  runAiPrompt: vi.fn(),
  promptArgumentLimitBytes: vi.fn(),
}));

vi.mock('../../src/lib/github-pr.js', () => ({
  postPrComment: vi.fn(),
}));

vi.mock('../../src/lib/output.js', async (importOriginal) => ({
  ...(await importOriginal()),
  print: {
    header: vi.fn(),
    success: vi.fn(),
    error: vi.fn(),
    warning: vi.fn(),
    info: vi.fn(),
    step: vi.fn(),
  },
}));

import { execa } from 'execa';
import { loadConfig } from '../../src/lib/config.js';
import { isAiAvailable, aiUnavailableMessage, runAiPrompt, promptArgumentLimitBytes, providerPromptBytes } from '../../src/lib/ai.js';
import { print } from '../../src/lib/output.js';
import { postPrComment } from '../../src/lib/github-pr.js';
import { registerReviewCommand } from '../../src/commands/review.js';

function createProgram() {
  const program = new Command();
  program.exitOverride();
  registerReviewCommand(program);
  return program;
}

beforeEach(() => {
  vi.resetAllMocks();
  process.exitCode = undefined;
  aiUnavailableMessage.mockReturnValue('AI provider not available');
  loadConfig.mockResolvedValue({
    _projectRoot: '/project',
    defaultOrg: 'dev',
    features: { ai: true },
  });
});

function block(...severities) {
  return `\n\n\`\`\`json\n${JSON.stringify({ sfdtFindings: severities.map((severity) => ({ severity })) })}\n\`\`\``;
}

describe('review command', () => {
  it('errors when AI features disabled', async () => {
    loadConfig.mockResolvedValue({
      _projectRoot: '/project',
      features: { ai: false },
    });

    await createProgram().parseAsync(['node', 'sfdt', 'review']);

    expect(print.error).toHaveBeenCalledWith(expect.stringContaining('AI features are disabled'));
    expect(process.exitCode).toBe(1);
  });

  it('errors when Claude CLI not available', async () => {
    isAiAvailable.mockResolvedValue(false);

    await createProgram().parseAsync(['node', 'sfdt', 'review']);

    expect(print.error).toHaveBeenCalledWith(expect.stringContaining('not available'));
    expect(process.exitCode).toBe(1);
  });

  it('warns when no diff found', async () => {
    isAiAvailable.mockResolvedValue(true);
    execa.mockResolvedValue({ stdout: '', stderr: '' });

    await createProgram().parseAsync(['node', 'sfdt', 'review']);

    expect(print.warning).toHaveBeenCalledWith(expect.stringContaining('No changes found'));
  });

  it('sends diff to AI for review', async () => {
    isAiAvailable.mockResolvedValue(true);
    execa.mockImplementation(async (cmd, args) =>
      args.includes('--name-status')
        ? { stdout: 'M\tforce-app/main/default/classes/A.cls', stderr: '' }
        : { stdout: '+ added line\n- removed line', stderr: '' },
    );
    runAiPrompt.mockResolvedValue({ stdout: 'review', exitCode: 0 });

    await createProgram().parseAsync(['node', 'sfdt', 'review']);

    expect(execa).toHaveBeenCalledWith(
      'git',
      ['--literal-pathspecs', 'diff', '--relative', '--ignore-submodules=none', '--submodule=short', 'main...HEAD', '--', 'force-app/main/default/classes/A.cls'],
      expect.objectContaining({ cwd: '/project' }),
    );
    expect(runAiPrompt).toHaveBeenCalledWith(
      expect.stringContaining('+ added line'),
      expect.objectContaining({ interactive: true }),
    );
  });

  it('uses custom base branch with --base', async () => {
    isAiAvailable.mockResolvedValue(true);
    execa.mockImplementation(async (cmd, args) =>
      args.includes('--name-status')
        ? { stdout: 'M\tforce-app/main/default/classes/A.cls', stderr: '' }
        : { stdout: 'diff content', stderr: '' },
    );
    runAiPrompt.mockResolvedValue({ stdout: '', exitCode: 0 });

    await createProgram().parseAsync(['node', 'sfdt', 'review', '--base', 'develop']);

    expect(execa).toHaveBeenCalledWith('git', ['--literal-pathspecs', 'diff', '--relative', '--ignore-submodules=none', '--submodule=short', '--name-status', '-z', 'develop...HEAD'], expect.any(Object));
    expect(execa).toHaveBeenCalledWith(
      'git',
      ['--literal-pathspecs', 'diff', '--relative', '--ignore-submodules=none', '--submodule=short', 'develop...HEAD', '--', 'force-app/main/default/classes/A.cls'],
      expect.any(Object),
    );
  });

  it('sets exitCode 1 on failure', async () => {
    isAiAvailable.mockResolvedValue(true);
    execa.mockRejectedValue(new Error('git error'));

    await createProgram().parseAsync(['node', 'sfdt', 'review']);

    expect(print.error).toHaveBeenCalledWith(expect.stringContaining('git error'));
    expect(process.exitCode).toBe(1);
  });

  it("U059: review sends the security guidance for the project's sourceApiVersion", async () => {
    loadConfig.mockResolvedValue({
      _projectRoot: '/project',
      features: { ai: true },
      sourceApiVersion: '67.0',
    });
    isAiAvailable.mockResolvedValue(true);
    execa.mockImplementation(async (cmd, args) =>
      args[0] === 'cat-file'
        ? { stdout: 'HEAD:./force-app/main/default/classes/A.cls-meta.xml missing' }
        : { stdout: 'M\tforce-app/main/default/classes/A.cls', stderr: '' },
    );
    runAiPrompt.mockResolvedValue({ stdout: '', exitCode: 0 });

    await createProgram().parseAsync(['node', 'sfdt', 'review']);

    const prompt = runAiPrompt.mock.calls[0][0];
    expect(prompt).toContain('## API VERSION SECURITY (sourceApiVersion: API 67.0)');
    expect(prompt).toMatch(/user mode by default/);
  });

  it('U059: in a project at 67.0, review names a class saved at 66.0 and gives it the system-mode guidance', async () => {
    loadConfig.mockResolvedValue({ _projectRoot: '/project', features: { ai: true }, sourceApiVersion: '67.0' });
    isAiAvailable.mockResolvedValue(true);
    const xml = (v) => `<ApexClass><apiVersion>${v}</apiVersion></ApexClass>`;
    const record = (text) => `${'a'.repeat(40)} blob ${Buffer.byteLength(text)}\n${text}\n`;
    execa.mockImplementation(async (cmd, args) => {
      if (args.includes('--name-status')) return { stdout: 'M\tforce-app/classes/Old.cls\nM\tforce-app/classes/New.cls' };
      if (args[0] === 'cat-file') return { stdout: record(xml('66.0')) + record(xml('67.0')) };
      if (args.includes('diff')) return { stdout: '+change' };
      return { stdout: '' };
    });
    runAiPrompt.mockResolvedValue({ stdout: '', exitCode: 0 });

    await createProgram().parseAsync(['node', 'sfdt', 'review']);

    const prompt = runAiPrompt.mock.calls[0][0];
    const below = prompt.split('### ').find((part) => part.startsWith('Below API 67.0'));
    expect(below).toContain('force-app/classes/Old.cls (API 66.0)');
    expect(below).toMatch(/system mode by default/);
    expect(below).not.toContain('New.cls');
  });

  it('U062: review sends only the package-directory diff, not lockfiles or static resources', async () => {
    loadConfig.mockResolvedValue({
      _projectRoot: '/project',
      features: { ai: true },
      packageDirectories: [{ path: 'force-app' }],
    });
    isAiAvailable.mockResolvedValue(true);
    execa.mockImplementation(async (cmd, args) => {
      if (args.includes('--name-status')) {
        return {
          stdout: [
            'M\tforce-app/main/default/classes/A.cls',
            'M\tforce-app/main/default/staticresources/lib.resource',
            'M\tpackage-lock.json',
          ].join('\n'),
        };
      }
      if (args.includes('diff')) {
        return { stdout: 'diff --git a/force-app/main/default/classes/A.cls b/force-app/main/default/classes/A.cls\n+apex change' };
      }
      return { stdout: '' };
    });
    runAiPrompt.mockResolvedValue({ stdout: '', exitCode: 0 });

    await createProgram().parseAsync(['node', 'sfdt', 'review']);

    expect(execa).toHaveBeenCalledWith(
      'git',
      ['--literal-pathspecs', 'diff', '--relative', '--ignore-submodules=none', '--submodule=short', 'main...HEAD', '--', 'force-app/main/default/classes/A.cls'],
      expect.objectContaining({ cwd: '/project' }),
    );
    const prompt = runAiPrompt.mock.calls[0][0];
    expect(prompt).toContain('+apex change');
    expect(prompt).toContain('## DIFF SCOPE');
    expect(prompt).toContain('package-lock.json');
  });

  it('U062: --max-diff-kb sets the size cap', async () => {
    loadConfig.mockResolvedValue({ _projectRoot: '/project', features: { ai: true } });
    isAiAvailable.mockResolvedValue(true);
    execa.mockImplementation(async (cmd, args) => {
      if (args.includes('--name-status')) return { stdout: 'M\tforce-app/main/default/classes/A.cls' };
      if (args.includes('diff')) return { stdout: 'diff --git a/x b/x\n' + '+y\n'.repeat(2000) };
      return { stdout: '' };
    });
    runAiPrompt.mockResolvedValue({ stdout: '', exitCode: 0 });

    await createProgram().parseAsync(['node', 'sfdt', 'review', '--max-diff-kb', '1']);

    const prompt = runAiPrompt.mock.calls[0][0];
    expect(prompt).toContain('cut at the size cap');
    expect(prompt).toContain('1 KB');
  });

  describe('Code Analyzer grounding', () => {
    const plugins = JSON.parse(
      fs.readFileSync(new URL('../fixtures/sf-2.161.16/plugins.json', import.meta.url), 'utf8'),
    ).map((p) => (p.name === '@salesforce/plugin-code-analyzer' ? { ...p, type: 'user' } : p));
    const results = fs.readFileSync(new URL('../fixtures/code-analyzer-5.17.0/review-run-results.json', import.meta.url), 'utf8');

    function stubGitAndSf() {
      execa.mockImplementation(async (cmd, args) => {
        if (cmd === 'sf' && args[0] === 'plugins') return { exitCode: 0, stdout: JSON.stringify(plugins) };
        if (cmd === 'sf' && args[0] === 'code-analyzer') {
          fs.writeFileSync(args[args.indexOf('--output-file') + 1], JSON.stringify({ ...JSON.parse(results), runDir: '/project/' }));
          return { exitCode: 0, stdout: '' };
        }
        if (args.includes('--name-status')) return { stdout: 'M\tforce-app/main/default/classes/AccountService.cls' };
        return { stdout: 'diff --git a/x b/x\n+change' };
      });
    }

    it('U060: review runs Code Analyzer on the changed files and passes its findings to the model', async () => {
      isAiAvailable.mockResolvedValue(true);
      stubGitAndSf();
      runAiPrompt.mockResolvedValue({ stdout: '', exitCode: 0 });

      await createProgram().parseAsync(['node', 'sfdt', 'review']);

      expect(execa).toHaveBeenCalledWith(
        'sf',
        expect.arrayContaining(['code-analyzer', 'run', '--target', './force-app/main/default/classes/AccountService.cls']),
        expect.objectContaining({ cwd: '/project' }),
      );
      const prompt = runAiPrompt.mock.calls[0][0];
      expect(prompt).toContain('## CODE ANALYZER FINDINGS');
      expect(prompt).toContain('pmd:ApexCRUDViolation force-app/main/default/classes/AccountService.cls:12');
    });

    it('U060: --no-code-analyzer skips the run', async () => {
      isAiAvailable.mockResolvedValue(true);
      stubGitAndSf();
      runAiPrompt.mockResolvedValue({ stdout: '', exitCode: 0 });

      await createProgram().parseAsync(['node', 'sfdt', 'review', '--no-code-analyzer']);

      expect(execa.mock.calls.some(([cmd]) => cmd === 'sf')).toBe(false);
      expect(runAiPrompt.mock.calls[0][0]).not.toContain('## CODE ANALYZER FINDINGS');
    });
  });

  describe('machine output, exit code and PR comment', () => {
    const review = [
      '## Summary',
      '1 issues found (0 critical, 1 high, 0 medium, 0 low).',
      '',
      '## Findings',
      '',
      '**[HIGH] Governor Limits — force-app/main/default/classes/A.cls:20**',
      'What: DML inside a loop.',
      'Why: Hits the DML limit.',
      'Fix: Update once after the loop.',
    ].join('\n');

    function stubGit() {
      execa.mockImplementation(async (cmd, args) => {
        if (cmd === 'sf') return { exitCode: 0, stdout: '[]' };
        if (args.includes('--name-status')) return { stdout: 'M\tforce-app/main/default/classes/A.cls' };
        return { stdout: 'diff --git a/x b/x\n+change' };
      });
    }

    function captureStdout() {
      const chunks = [];
      const spy = vi.spyOn(process.stdout, 'write').mockImplementation((c) => {
        chunks.push(String(c));
        return true;
      });
      return { text: () => chunks.join(''), restore: () => spy.mockRestore() };
    }

    it('U061: --json prints one envelope with the findings and runs the AI without blocking', async () => {
      isAiAvailable.mockResolvedValue(true);
      stubGit();
      runAiPrompt.mockResolvedValue({ stdout: review + block('high'), exitCode: 0 });
      const out = captureStdout();
      try {
        await createProgram().parseAsync(['node', 'sfdt', 'review', '--json']);
      } finally {
        out.restore();
      }
      expect(runAiPrompt).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ interactive: false }));
      const env = JSON.parse(out.text());
      expect(env.status).toBe(0);
      expect(env.result.findings).toHaveLength(1);
      expect(env.result.findings[0]).toMatchObject({ severity: 'high', file: 'force-app/main/default/classes/A.cls', line: 20 });
      expect(env.result.counts).toEqual({ critical: 0, high: 1, medium: 0, low: 0 });
      expect(env.result.reviewed).toEqual(['force-app/main/default/classes/A.cls']);
      expect(env.result.codeAnalyzer.status).toBe('skipped');
      expect(env.result.review).toBe(review);
      expect(print.header).not.toHaveBeenCalled();
      expect(process.exitCode).toBeUndefined();
    });

    it('U061: --fail-on high exits 1 on a HIGH finding, and the envelope says so', async () => {
      isAiAvailable.mockResolvedValue(true);
      stubGit();
      runAiPrompt.mockResolvedValue({ stdout: review + block('high'), exitCode: 0 });
      const out = captureStdout();
      try {
        await createProgram().parseAsync(['node', 'sfdt', 'review', '--json', '--fail-on', 'high']);
      } finally {
        out.restore();
      }
      const env = JSON.parse(out.text());
      expect(env.status).toBe(1);
      expect(env.result.gate).toMatchObject({ failOn: 'high', failed: true });
      expect(process.exitCode).toBe(1);
    });

    it('U061: --fail-on critical passes a review whose worst finding is HIGH', async () => {
      isAiAvailable.mockResolvedValue(true);
      stubGit();
      runAiPrompt.mockResolvedValue({ stdout: review + block('high'), exitCode: 0 });
      await createProgram().parseAsync(['node', 'sfdt', 'review', '--fail-on', 'critical']);
      expect(process.exitCode).toBeUndefined();
    });

    it('U061: an AI run that returns nothing fails the command instead of passing the gate', async () => {
      isAiAvailable.mockResolvedValue(true);
      stubGit();
      runAiPrompt.mockResolvedValue({ stdout: '', stderr: 'quota', exitCode: 1 });
      await createProgram().parseAsync(['node', 'sfdt', 'review', '--fail-on', 'critical']);
      expect(print.error).toHaveBeenCalledWith(expect.stringContaining('no review'));
      expect(process.exitCode).toBe(1);
    });

    it('U061: --comment posts the review through the sfdt pr comment sink', async () => {
      isAiAvailable.mockResolvedValue(true);
      stubGit();
      runAiPrompt.mockResolvedValue({ stdout: review + block('high'), exitCode: 0 });
      postPrComment.mockResolvedValue({ ok: true });
      await createProgram().parseAsync(['node', 'sfdt', 'review', '--comment', '--pr', '42']);
      expect(postPrComment).toHaveBeenCalledWith(
        expect.stringContaining('**[HIGH] Governor Limits'),
        expect.objectContaining({ pr: '42', cwd: '/project' }),
      );
      expect(print.success).toHaveBeenCalledWith(expect.stringContaining('Posted'));
      expect(process.exitCode).toBeUndefined();
    });

    it('U061: a comment that cannot be posted sets exit code 1', async () => {
      isAiAvailable.mockResolvedValue(true);
      stubGit();
      runAiPrompt.mockResolvedValue({ stdout: review + block('high'), exitCode: 0 });
      postPrComment.mockResolvedValue({ ok: false, error: 'gh CLI not found' });
      await createProgram().parseAsync(['node', 'sfdt', 'review', '--comment']);
      expect(print.error).toHaveBeenCalledWith(expect.stringContaining('gh CLI not found'));
      expect(process.exitCode).toBe(1);
    });

    it('U061: --json with AI disabled prints an error envelope', async () => {
      loadConfig.mockResolvedValue({ _projectRoot: '/project', features: { ai: false } });
      const out = captureStdout();
      try {
        await createProgram().parseAsync(['node', 'sfdt', 'review', '--json']);
      } finally {
        out.restore();
      }
      const env = JSON.parse(out.text());
      expect(env.status).toBe(1);
      expect(env.message).toContain('AI features are disabled');
      expect(process.exitCode).toBe(1);
    });
  });

  describe('round 2: git errors, size limits and the fail-closed gate', () => {
    function captureStdout() {
      const chunks = [];
      const spy = vi.spyOn(process.stdout, 'write').mockImplementation((c) => {
        chunks.push(String(c));
        return true;
      });
      return { text: () => chunks.join(''), restore: () => spy.mockRestore() };
    }

    const unknownBase = {
      exitCode: 128,
      failed: true,
      stdout: '',
      stderr: "fatal: ambiguous argument 'origin/does-not-exist...HEAD': unknown revision or path not in the working tree.",
    };

    it('U061: an unknown base branch reports git\'s error and exits 1, never "No changes found"', async () => {
      isAiAvailable.mockResolvedValue(true);
      execa.mockResolvedValue(unknownBase);
      await createProgram().parseAsync(['node', 'sfdt', 'review', '--base', 'origin/does-not-exist', '--fail-on', 'low']);
      expect(print.warning).not.toHaveBeenCalledWith(expect.stringContaining('No changes found'));
      expect(print.error).toHaveBeenCalledWith(expect.stringContaining('unknown revision'));
      expect(runAiPrompt).not.toHaveBeenCalled();
      expect(process.exitCode).toBe(1);
    });

    it('U061: with --json an unknown base branch is an error envelope with status 1', async () => {
      isAiAvailable.mockResolvedValue(true);
      execa.mockResolvedValue(unknownBase);
      const out = captureStdout();
      try {
        await createProgram().parseAsync(['node', 'sfdt', 'review', '--base', 'origin/does-not-exist', '--json']);
      } finally {
        out.restore();
      }
      const env = JSON.parse(out.text());
      expect(env.status).toBe(1);
      expect(env.message).toContain('unknown revision');
      expect(process.exitCode).toBe(1);
    });

    it('U061: --fail-on fails, with a warning saying why, when the review has no verdict at its end, and prints the review', async () => {
      isAiAvailable.mockResolvedValue(true);
      execa.mockImplementation(async (cmd, args) => {
        if (cmd === 'sf') return { exitCode: 0, stdout: '[]' };
        if (args.includes('--name-status')) return { stdout: 'M\tforce-app/main/default/classes/A.cls' };
        return { stdout: 'diff --git a/x b/x\n+change' };
      });
      const log = vi.spyOn(console, 'log').mockImplementation(() => {});
      runAiPrompt.mockResolvedValue({
        exitCode: 0,
        stdout: '## Summary\n1 issues found (1 critical, 0 high, 0 medium, 0 low).\n\n## Findings\n\nCRITICAL: Security in A.cls line 12\n',
      });
      await createProgram().parseAsync(['node', 'sfdt', 'review', '--fail-on', 'critical']);
      expect(print.warning).toHaveBeenCalledWith(expect.stringMatching(/no clear verdict: it does not end with the verdict/));
      expect(log.mock.calls.flat().join('\n')).toContain('CRITICAL: Security in A.cls line 12');
      log.mockRestore();
      expect(print.error).toHaveBeenCalledWith(expect.stringContaining('Review gate (--fail-on critical) failed'));
      expect(process.exitCode).toBe(1);
    });

    it('U062: --max-diff-kb rejects 0, negatives, non-numbers and fractions before any work', async () => {
      for (const bad of ['0', '-5', 'abc', '1.5']) {
        vi.clearAllMocks();
        process.exitCode = undefined;
        await createProgram().parseAsync(['node', 'sfdt', 'review', `--max-diff-kb=${bad}`]);
        expect(print.error, bad).toHaveBeenCalledWith(expect.stringContaining('--max-diff-kb'));
        expect(loadConfig, bad).not.toHaveBeenCalled();
        expect(execa, bad).not.toHaveBeenCalled();
        expect(process.exitCode, bad).toBe(1);
      }
    });

    it('U062: with a provider that takes the prompt as one argument, the whole prompt stays under its limit', async () => {
      isAiAvailable.mockResolvedValue(true);
      promptArgumentLimitBytes.mockReturnValue(48 * 1024);
      const files = ['A', 'B', 'C', 'D'].map((n) => `force-app/main/default/classes/${n}.cls`);
      execa.mockImplementation(async (cmd, args) => {
        if (cmd === 'sf') return { exitCode: 0, stdout: '[]' };
        if (args.includes('--name-status')) return { exitCode: 0, stdout: files.map((f) => `M\0${f}\0`).join('') };
        const f = args[args.length - 1];
        return { exitCode: 0, stdout: `diff --git a/${f} b/${f}\n--- a/${f}\n+++ b/${f}\n${'+'.repeat(20 * 1024)}\n` };
      });
      runAiPrompt.mockResolvedValue({ stdout: `## Summary\nNo issues found in this diff.${block()}`, exitCode: 0 });
      await createProgram().parseAsync(['node', 'sfdt', 'review', '--fail-on', 'high']);
      const prompt = runAiPrompt.mock.calls[0][0];
      expect(providerPromptBytes(prompt)).toBeLessThanOrEqual(48 * 1024);
      expect(prompt).toContain('Left out by the');
      expect(print.warning).toHaveBeenCalledWith(expect.stringMatching(/one command-line argument/));
      expect(print.error).toHaveBeenCalledWith(expect.stringMatching(/gate .*failed: .*did not fit.*http provider/));
      expect(process.exitCode).toBe(1);
    });
  });

  describe('round 3: success is reported only when it is known', () => {
    const A = 'force-app/main/default/classes/A.cls';
    const clean = '## Summary\nNo issues found in this diff.';
    const plugins = JSON.parse(
      fs.readFileSync(new URL('../fixtures/sf-2.161.16/plugins.json', import.meta.url), 'utf8'),
    ).map((p) => (p.name === '@salesforce/plugin-code-analyzer' ? { ...p, type: 'user' } : p));

    function stub({ names = `M\0${A}\0`, patch = `diff --git a/x b/x\n+change`, results } = {}) {
      isAiAvailable.mockResolvedValue(true);
      execa.mockImplementation(async (cmd, args) => {
        if (cmd === 'sf' && args[0] === 'plugins') return { exitCode: 0, stdout: results ? JSON.stringify(plugins) : '[]' };
        if (cmd === 'sf') {
          fs.writeFileSync(args[args.indexOf('--output-file') + 1], JSON.stringify(results));
          return { exitCode: 0, stdout: '' };
        }
        if (args.includes('--name-status')) return { exitCode: 0, stdout: names };
        return { exitCode: 0, stdout: patch };
      });
    }

    async function run(...args) {
      const chunks = [];
      const spies = [
        vi.spyOn(process.stdout, 'write').mockImplementation((c) => chunks.push(String(c)) > 0),
        vi.spyOn(console, 'log').mockImplementation((c) => chunks.push(`${c}\n`)),
      ];
      try {
        await createProgram().parseAsync(['node', 'sfdt', 'review', ...args]);
      } finally {
        for (const s of spies) s.mockRestore();
      }
      return chunks.join('');
    }
    const said = () => ['success', 'error', 'warning', 'info'].flatMap((k) => print[k].mock.calls.map((c) => `${k}: ${c[0]}`)).join('\n');

    it('U061: the verdict is asked for when the answer is read, and only then', async () => {
      stub();
      runAiPrompt.mockResolvedValue({ stdout: clean + block(), exitCode: 0 });
      await run('--fail-on', 'low');
      expect(runAiPrompt.mock.calls[0][0]).toContain('"sfdtFindings"');
      await run();
      expect(runAiPrompt.mock.calls[1][0]).not.toContain('sfdtFindings');
    });

    it('U061: the verdict is not shown, posted or put in the review text', async () => {
      stub();
      runAiPrompt.mockResolvedValue({ stdout: clean + block(), exitCode: 0 });
      postPrComment.mockResolvedValue({ ok: true });
      expect(await run('--comment', '--fail-on', 'low')).not.toContain('sfdtFindings');
      expect(postPrComment.mock.calls[0][0]).not.toContain('sfdtFindings');
      expect(process.exitCode).toBeUndefined();
      const env = JSON.parse(await run('--json'));
      expect(env.result.review).toBe(clean);
      expect(env.result.findingsReliable).toBe(true);
    });

    it('U061: a clean-looking review without the verdict fails --fail-on and is marked unreliable in --json', async () => {
      stub();
      runAiPrompt.mockResolvedValue({ stdout: clean, exitCode: 0 });
      const env = JSON.parse(await run('--json', '--fail-on', 'critical'));
      expect(env.status).toBe(1);
      expect(env.result.findingsReliable).toBe(false);
      expect(env.warnings.join('\n')).toMatch(/no clear verdict: it does not end with the verdict/);
      expect(process.exitCode).toBe(1);
      postPrComment.mockResolvedValue({ ok: true });
      await run('--comment');
      expect(postPrComment.mock.calls[0][0]).toMatch(/has no clear verdict/);
    });

    it('U061: an empty --fail-on (an unset CI variable) is refused, not read as "no gate"', async () => {
      stub();
      await run('--fail-on', '');
      expect(said()).toMatch(/error: .*--fail-on must be one of/);
      expect(runAiPrompt).not.toHaveBeenCalled();
      expect(process.exitCode).toBe(1);
    });

    it('U061: an empty --base or one git would read as an option is refused, not reported as "No changes found"', async () => {
      for (const args of [['--base', ''], ['--base', '  '], ['--base=--quiet']]) {
        vi.clearAllMocks();
        process.exitCode = undefined;
        stub({ names: '' });
        await run(...args, '--fail-on', 'low');
        expect(said(), args.join(' ')).toMatch(/error: .*--base/);
        expect(said(), args.join(' ')).not.toContain('No changes found');
        expect(process.exitCode, args.join(' ')).toBe(1);
      }
    });

    it('U061: changed files with no diff text are an error, not "No changes found"', async () => {
      stub({ patch: '' });
      await run('--fail-on', 'low');
      expect(said()).not.toContain('No changes found');
      expect(said()).toMatch(/error: .*no diff/);
      expect(process.exitCode).toBe(1);
    });

    it('U061: changes that are all left out are said to be left out, not absent', async () => {
      stub({ names: 'M\0package-lock.json\0M\0force-app/main/default/staticresources/a.js\0' });
      await run('--fail-on', 'low');
      expect(said()).toMatch(/warning: Nothing to review.*2 changed files/);
      expect(said()).not.toContain('No changes found');
      const env = JSON.parse(await run('--json'));
      expect(env.warnings[0]).toMatch(/Nothing to review/);
    });

    it('U061: a gate fails on files the size cap left out and names them, in the text, the envelope and the comment', async () => {
      stub({ names: `M\0${A}\0M\0force-app/B.cls\0`, patch: `diff --git a/x b/x\n${'+y\n'.repeat(300)}` });
      runAiPrompt.mockResolvedValue({ stdout: clean + block(), exitCode: 0 });
      postPrComment.mockResolvedValue({ ok: true });
      await run('--fail-on', 'low', '--comment', '--max-diff-kb', '1');
      expect(said()).toMatch(/error: Review gate \(--fail-on low\) failed: force-app\/B\.cls did not fit in 1 KB.*--max-diff-kb/);
      expect(process.exitCode).toBe(1);
      expect(postPrComment.mock.calls[0][0]).toMatch(/Not reviewed in full.*force-app\/B\.cls/);
      const env = JSON.parse(await run('--json', '--fail-on', 'low', '--max-diff-kb', '1'));
      expect(env.result.gate).toMatchObject({ failed: true, notReviewed: ['force-app/B.cls'] });
    });

    it('U061: a provider run that fails or is cut off is an error in every mode, even with output', async () => {
      for (const result of [null, { stdout: clean + block(), exitCode: 1 }, { stdout: clean + block(), exitCode: undefined }]) {
        for (const args of [[], ['--agent'], ['--fail-on', 'low'], ['--comment']]) {
          vi.clearAllMocks();
          process.exitCode = undefined;
          stub();
          runAiPrompt.mockResolvedValue(result);
          await run(...args);
          const label = `${JSON.stringify(result)} ${args.join(' ')}`;
          expect(process.exitCode, label).toBe(1);
          expect(postPrComment, label).not.toHaveBeenCalled();
        }
      }
    });

    it('U062: a changed class git calls binary is named, and no gate passes on it', async () => {
      const B = 'force-app/B.cls';
      stub({ names: `M\0${A}\0M\0${B}\0` });
      const git = execa.getMockImplementation();
      execa.mockImplementation(async (cmd, args) =>
        args.at(-1) === B ? { exitCode: 0, stdout: `diff --git a/${B} b/${B}\nindex 1..2 100644\nBinary files a/${B} and b/${B} differ\n` } : git(cmd, args),
      );
      runAiPrompt.mockResolvedValue({ stdout: clean + block(), exitCode: 0 });
      postPrComment.mockResolvedValue({ ok: true });
      await run('--fail-on', 'critical', '--comment');
      expect(process.exitCode).toBe(1);
      expect(said()).toMatch(/warning: git gave no diff text for 1 changed file .*force-app\/B\.cls/);
      expect(said()).toMatch(/error: Review gate \(--fail-on critical\) failed: .*force-app\/B\.cls.*did not see it/);
      expect(postPrComment.mock.calls[0][0]).toMatch(/Not reviewed in full.*force-app\/B\.cls/);
      const env = JSON.parse(await run('--json', '--fail-on', 'critical'));
      expect(env.status).toBe(1);
      expect(env.result).toMatchObject({ empty: [B], findingsReliable: true, gate: { failed: true, notReviewed: [B] } });
      process.exitCode = undefined;
      expect(JSON.parse(await run('--json')).status).toBe(0);
    });

    it('a gate fails on a link, and on text that may be code and was redacted', async () => {
      const B = 'force-app/B.cls';
      const cases = [
        { patch: `diff --git a/${B} b/${B}\nnew file mode 120000\nindex 0000000..1234567\n+../../elsewhere\n`, field: 'links', reason: /cannot see what the link or submodule force-app\/B\.cls/ },
        { patch: `diff --git a/${B} b/${B}\n+// <token>\n+ delete accounts;\n+// </token>\n`, field: 'redacted', reason: /may be code was redacted in force-app\/B\.cls/ },
      ];
      for (const { patch, field, reason } of cases) {
        process.exitCode = undefined;
        stub({ names: `M\0${A}\0M\0${B}\0` });
        const git = execa.getMockImplementation();
        execa.mockImplementation(async (cmd, args) => (args.at(-1) === B ? { exitCode: 0, stdout: patch } : git(cmd, args)));
        runAiPrompt.mockResolvedValue({ stdout: clean + block(), exitCode: 0 });
        const env = JSON.parse(await run('--json', '--fail-on', 'low'));
        expect(env.status, field).toBe(1);
        expect(env.result).toMatchObject({ [field]: [B], gate: { failed: true, notReviewed: [B] } });
        expect(env.result.gate.reason).toMatch(reason);
      }
      stub({ names: `M\0${B}\0`, patch: cases[0].patch });
      process.exitCode = undefined;
      await run('--fail-on', 'low');
      expect(said()).toMatch(/error: Review failed: the only changes to review are symbolic links/);
      expect(process.exitCode).toBe(1);
    });

    it('text redacted across two files fails the gate', async () => {
      const B = 'force-app/B.cls';
      stub({ names: `M\0${A}\0M\0${B}\0` });
      const git = execa.getMockImplementation();
      execa.mockImplementation(async (cmd, args) => {
        if (args.at(-1) === A) return { exitCode: 0, stdout: 'diff --git a/x b/x\n+// <token>\n+ delete accounts;\n' };
        if (args.at(-1) === B) return { exitCode: 0, stdout: 'diff --git a/y b/y\n+// </token>\n' };
        return git(cmd, args);
      });
      runAiPrompt.mockResolvedValue({ stdout: clean + block(), exitCode: 0 });
      const env = JSON.parse(await run('--json', '--fail-on', 'low'));
      expect(env.result).toMatchObject({ redacted: [A, B], gate: { failed: true } });
    });

    it.each([['a reviewed change', `M\0${'force-app/A.cls'}\0`], ['nothing to review', 'M\0README.md\0']])('a package directory outside the project fails the gate, also with %s', async (_, names) => {
      stub({ names });
      loadConfig.mockResolvedValue({ _projectRoot: '/project', features: { ai: true }, packageDirectories: [{ path: 'force-app' }, { path: '../extra' }] });
      runAiPrompt.mockResolvedValue({ stdout: clean + block(), exitCode: 0 });
      const env = JSON.parse(await run('--json', '--fail-on', 'low'));
      expect(env.status).toBe(1);
      expect(env.result.gate).toMatchObject({ failed: true, reason: expect.stringContaining('../extra') });
      expect(process.exitCode).toBe(1);
      await run('--fail-on', 'low');
      expect(said()).toMatch(/error: .*failed: .*\.\.\/extra/);
      process.exitCode = undefined;
      expect(JSON.parse(await run('--json')).status).toBe(0);
    });

    it('control characters in the review do not reach the terminal', async () => {
      stub({ names: `M\0${A}\0` });
      runAiPrompt.mockResolvedValue({ stdout: `\u001b]52;c;ZXZpbA==\u0007\u001b[2J${clean}${block()}`, exitCode: 0 });
      for (const flags of [['--agent'], ['--fail-on', 'low']]) {
        const out = await run(...flags);
        expect(out).toContain('ZXZpbA');
        expect(out).not.toMatch(/[\u0007\u001b]/);
      }
    });

    const LOGO = 'force-app/main/default/contentassets/logo.asset';
    const binaryPatch = (f) => `diff --git a/${f} b/${f}\nindex 1..2 100644\nBinary files a/${f} and b/${f} differ\n`;

    it('U062: a changed image is named as not reviewed everywhere, and the gate still passes', async () => {
      stub({ names: `M\0${A}\0M\0${LOGO}\0` });
      const git = execa.getMockImplementation();
      execa.mockImplementation(async (cmd, args) => (args.at(-1) === LOGO ? { exitCode: 0, stdout: binaryPatch(LOGO) } : git(cmd, args)));
      runAiPrompt.mockResolvedValue({ stdout: clean + block(), exitCode: 0 });
      postPrComment.mockResolvedValue({ ok: true });
      await run('--fail-on', 'low', '--comment');
      expect(process.exitCode).toBeUndefined();
      expect(runAiPrompt.mock.calls[0][0]).toMatch(/binary assets.*logo\.asset/i);
      expect(said()).toMatch(/warning: .*1 binary asset.*not reviewed.*logo\.asset/i);
      expect(said()).toMatch(/success: .*passed.*1 file not reviewed in full/);
      expect(postPrComment.mock.calls[0][0]).toMatch(/Not reviewed in full.*logo\.asset/);
      const env = JSON.parse(await run('--json', '--fail-on', 'low'));
      expect(env.status).toBe(0);
      expect(env.warnings.join('\n')).toContain(LOGO);
      expect(env.result).toMatchObject({ reviewed: [A], binaryAssets: [LOGO], empty: [], gate: { failed: false, notReviewed: [LOGO] } });
    });

    it('U062: when only binary assets changed there is nothing to review, in every mode, with exit 0', async () => {
      stub({ names: `M\0${LOGO}\0M\0package-lock.json\0`, patch: binaryPatch(LOGO) });
      for (const args of [[], ['--agent'], ['--fail-on', 'low'], ['--comment']]) {
        print.warning.mockClear();
        await run(...args);
        expect(said(), args.join(' ')).toMatch(/warning: Nothing to review.*logo\.asset/);
        expect(process.exitCode, args.join(' ')).toBeUndefined();
      }
      const env = JSON.parse(await run('--json', '--fail-on', 'low'));
      expect(env.status).toBe(0);
      expect(env.warnings[0]).toMatch(/Nothing to review/);
      expect(env.result).toMatchObject({ reviewed: [], binaryAssets: [LOGO], empty: [], gate: { failed: false, notReviewed: [LOGO] } });
      expect(runAiPrompt).not.toHaveBeenCalled();
      expect(said()).not.toContain('error:');
    });

    it('U062: an image beside a class git calls binary does not turn the class into "nothing to review"', async () => {
      stub({ names: `M\0${LOGO}\0M\0${A}\0`, patch: binaryPatch('x') });
      await run();
      expect(said()).toMatch(/error: .*1 changed file .*no diff text.*A\.cls/);
      expect(process.exitCode).toBe(1);
    });

    it('U061: a malformed verdict still prints and posts the review', async () => {
      stub();
      runAiPrompt.mockResolvedValue({ stdout: `${clean}\n\n\`\`\`json\n["sfdtFindings"]\n\`\`\``, exitCode: 0 });
      postPrComment.mockResolvedValue({ ok: true });
      expect(await run('--fail-on', 'low', '--comment')).toContain('No issues found in this diff.');
      expect(postPrComment.mock.calls[0][0]).toMatch(/has no clear verdict/);
      expect(process.exitCode).toBe(1);
      process.exitCode = undefined;
      const env = JSON.parse(await run('--json'));
      expect(env).toMatchObject({ status: 0, result: { findingsReliable: false } });
    });

    it('U061: an answer the provider says was cut off is an error in every mode, whatever it says', async () => {
      for (const args of [[], ['--agent'], ['--json'], ['--fail-on', 'low'], ['--comment']]) {
        vi.clearAllMocks();
        process.exitCode = undefined;
        stub();
        runAiPrompt.mockResolvedValue({ stdout: clean + block(), stderr: '', exitCode: 0, cutOff: 'the endpoint ended the answer early (finish_reason: length)' });
        const out = await run(...args);
        expect(process.exitCode, args.join(' ')).toBe(1);
        expect(out + said(), args.join(' ')).toMatch(/did not finish the review: .*finish_reason: length/);
        expect(postPrComment, args.join(' ')).not.toHaveBeenCalled();
      }
    });

    it('U061: with the http provider, which does not stream, the plain review is printed, and no answer is an error', async () => {
      loadConfig.mockResolvedValue({ _projectRoot: '/project', features: { ai: true }, ai: { provider: 'http' } });
      stub();
      runAiPrompt.mockResolvedValue({ stdout: clean, stderr: '', exitCode: 0 });
      expect(await run()).toContain('No issues found in this diff.');
      expect(process.exitCode).toBeUndefined();
      runAiPrompt.mockResolvedValue({ stdout: '', stderr: '', exitCode: 0 });
      await run();
      expect(said()).toMatch(/error: .*returned no review/);
      expect(process.exitCode).toBe(1);
    });

    it('U061: --agent prints the review it ran', async () => {
      stub();
      runAiPrompt.mockResolvedValue({ stdout: clean, exitCode: 0 });
      expect(await run('--agent')).toContain('No issues found in this diff.');
      expect(process.exitCode).toBeUndefined();
    });

    it('U060: violations that match no reviewed file are said on the console, in the prompt, the comment and the --json warnings', async () => {
      const results = JSON.parse(
        fs.readFileSync(new URL('../fixtures/code-analyzer-5.17.0/review-run-results.json', import.meta.url), 'utf8'),
      );
      stub({ results });
      runAiPrompt.mockResolvedValue({ stdout: clean + block(), exitCode: 0 });
      postPrComment.mockResolvedValue({ ok: true });
      await run('--comment');
      expect(said()).toMatch(/warning: Code Analyzer.*3 violations.*none could be matched/);
      expect(said()).not.toMatch(/0 violation/);
      expect(runAiPrompt.mock.calls[0][0]).not.toContain('No violations on the changed files');
      expect(postPrComment.mock.calls[0][0]).toMatch(/none could be matched/);
      const env = JSON.parse(await run('--json'));
      expect(env.warnings.join('\n')).toMatch(/none could be matched/);
      expect(env.result.codeAnalyzer.status).toBe('unmatched');
    });

    it('U062: a change of 3,000 files fits: the lists in the prompt are bounded', async () => {
      const names = Array.from({ length: 3000 }, (_, i) => `force-app/main/default/classes/AVeryLongClassNameForThisProject${i}.cls`);
      stub({ names: names.map((n) => `M\0${n}\0`).join(''), patch: `diff --git a/x b/x\n${'+y\n'.repeat(2000)}` });
      promptArgumentLimitBytes.mockReturnValue(128 * 1024 - 1);
      runAiPrompt.mockResolvedValue({ stdout: clean + block(), exitCode: 0 });
      await run('--fail-on', 'low');
      expect(said()).not.toMatch(/does not fit/);
      const prompt = runAiPrompt.mock.calls[0][0];
      expect(providerPromptBytes(prompt)).toBeLessThanOrEqual(128 * 1024 - 1);
      expect(prompt).toContain('- ApexClass: AVeryLongClassNameForThisProject0');
      expect(prompt).toMatch(/and [\d,]+ more/);
    });
  });
});

describe('review guards', () => {
  it('reads the changed file names with -z', async () => {
    isAiAvailable.mockResolvedValue(true);
    execa.mockResolvedValue({ stdout: '+ added line', stderr: '' });
    runAiPrompt.mockResolvedValue({ stdout: 'review', exitCode: 0 });
    await createProgram().parseAsync(['node', 'sfdt', 'review']);
    const nameStatus = execa.mock.calls.map(([, args]) => args).find((args) => args.includes('--name-status'));
    expect(nameStatus).toContain('-z');
  });
});
