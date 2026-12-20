import { describe, it, expect, vi, beforeEach } from 'vitest';
import { Command } from 'commander';
import fs from 'fs';

vi.mock('execa', () => ({
  execa: vi.fn(),
}));

vi.mock('../../src/lib/config.js', () => ({
  loadConfig: vi.fn(),
}));

vi.mock('../../src/lib/ai.js', () => ({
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
import { isAiAvailable, aiUnavailableMessage, runAiPrompt, promptArgumentLimitBytes } from '../../src/lib/ai.js';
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
      ['diff', 'main...HEAD', '--', 'force-app/main/default/classes/A.cls'],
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

    expect(execa).toHaveBeenCalledWith('git', ['diff', '--name-status', '-z', 'develop...HEAD'], expect.any(Object));
    expect(execa).toHaveBeenCalledWith(
      'git',
      ['diff', 'develop...HEAD', '--', 'force-app/main/default/classes/A.cls'],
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
    execa.mockResolvedValue({ stdout: 'M\tforce-app/main/default/classes/A.cls', stderr: '' });
    runAiPrompt.mockResolvedValue({ stdout: '', exitCode: 0 });

    await createProgram().parseAsync(['node', 'sfdt', 'review']);

    const prompt = runAiPrompt.mock.calls[0][0];
    expect(prompt).toContain('## API VERSION SECURITY (sourceApiVersion: API 67.0)');
    expect(prompt).toMatch(/user mode by default/);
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
      if (args[0] === 'diff') {
        return { stdout: 'diff --git a/force-app/main/default/classes/A.cls b/force-app/main/default/classes/A.cls\n+apex change' };
      }
      return { stdout: '' };
    });
    runAiPrompt.mockResolvedValue({ stdout: '', exitCode: 0 });

    await createProgram().parseAsync(['node', 'sfdt', 'review']);

    expect(execa).toHaveBeenCalledWith(
      'git',
      ['diff', 'main...HEAD', '--', 'force-app/main/default/classes/A.cls'],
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
      if (args[0] === 'diff') return { stdout: 'diff --git a/x b/x\n' + '+y\n'.repeat(2000) };
      return { stdout: '' };
    });
    runAiPrompt.mockResolvedValue({ stdout: '', exitCode: 0 });

    await createProgram().parseAsync(['node', 'sfdt', 'review', '--max-diff-kb', '1']);

    const prompt = runAiPrompt.mock.calls[0][0];
    expect(prompt).toContain('cut at the size cap');
    expect(prompt).toContain('1 KB');
  });

  describe('Code Analyzer grounding', () => {
    // Captured `sf plugins --json` (CLI 2.161.16), with Code Analyzer marked installed.
    const plugins = JSON.parse(
      fs.readFileSync(new URL('../fixtures/sf-2.161.16/plugins.json', import.meta.url), 'utf8'),
    ).map((p) => (p.name === '@salesforce/plugin-code-analyzer' ? { ...p, type: 'user' } : p));
    const results = fs.readFileSync(new URL('../fixtures/code-analyzer-5.17.0/review-run-results.json', import.meta.url), 'utf8');

    function stubGitAndSf() {
      execa.mockImplementation(async (cmd, args) => {
        if (cmd === 'sf' && args[0] === 'plugins') return { exitCode: 0, stdout: JSON.stringify(plugins) };
        if (cmd === 'sf' && args[0] === 'code-analyzer') {
          // runDir is the working directory of the run, as with the real plugin.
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
        expect.arrayContaining(['code-analyzer', 'run', '--target', 'force-app/main/default/classes/AccountService.cls']),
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
      runAiPrompt.mockResolvedValue({ stdout: review, exitCode: 0 });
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
      runAiPrompt.mockResolvedValue({ stdout: review, exitCode: 0 });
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
      runAiPrompt.mockResolvedValue({ stdout: review, exitCode: 0 });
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
      runAiPrompt.mockResolvedValue({ stdout: review, exitCode: 0 });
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
      runAiPrompt.mockResolvedValue({ stdout: review, exitCode: 0 });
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

    it('U061: --fail-on fails, with a warning saying why, when the review\'s Summary disagrees with what was read', async () => {
      isAiAvailable.mockResolvedValue(true);
      execa.mockImplementation(async (cmd, args) => {
        if (cmd === 'sf') return { exitCode: 0, stdout: '[]' };
        if (args.includes('--name-status')) return { stdout: 'M\tforce-app/main/default/classes/A.cls' };
        return { stdout: 'diff --git a/x b/x\n+change' };
      });
      runAiPrompt.mockResolvedValue({
        exitCode: 0,
        stdout: '## Summary\n1 issues found (1 critical, 0 high, 0 medium, 0 low).\n\n## Findings\n\nCRITICAL: Security in A.cls line 12\n',
      });
      await createProgram().parseAsync(['node', 'sfdt', 'review', '--fail-on', 'critical']);
      expect(print.warning).toHaveBeenCalledWith(expect.stringMatching(/Summary says 1 critical/));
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
      runAiPrompt.mockResolvedValue({ stdout: '## Summary\nNo issues found in this diff.', exitCode: 0 });
      await createProgram().parseAsync(['node', 'sfdt', 'review', '--fail-on', 'high']);
      const prompt = runAiPrompt.mock.calls[0][0];
      expect(Buffer.byteLength(prompt)).toBeLessThanOrEqual(48 * 1024);
      expect(prompt).toContain('Left out by the');
      expect(print.warning).toHaveBeenCalledWith(expect.stringMatching(/one command-line argument/));
      expect(process.exitCode).toBeUndefined();
    });
  });
});
