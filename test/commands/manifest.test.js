import { describe, it, expect, vi, beforeEach, afterAll } from 'vitest';
import { Command } from 'commander';
import path from 'path';

vi.mock('../../src/lib/config.js', () => ({
  loadConfig: vi.fn(),
}));

vi.mock('execa', () => ({
  execa: vi.fn(),
}));

vi.mock('fs-extra', () => ({
  default: {
    ensureDir: vi.fn(),
    writeFile: vi.fn(),
    lstat: async () => ({}),
    mkdir: async () => {},
    realpath: async (p) => p,
    pathExists: vi.fn(),
  },
}));

vi.mock('../../src/lib/ai.js', () => ({
  isAiAvailable: vi.fn(), aiUnavailableMessage: vi.fn().mockReturnValue("AI provider not available"),
  runAiPrompt: vi.fn(),
  getConfiguredProvider: (config) => config?.ai?.provider || 'claude',
}));

vi.mock('../../src/lib/output.js', () => ({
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
import fs from 'fs-extra';
import { loadConfig } from '../../src/lib/config.js';
import { isAiAvailable, runAiPrompt } from '../../src/lib/ai.js';
import { print } from '../../src/lib/output.js';
import { registerManifestCommand } from '../../src/commands/manifest.js';
import { gitAnswersFromStubbedDiff } from '../helpers/git-stub.js';

function createProgram() {
  const program = new Command();
  program.exitOverride();
  registerManifestCommand(program);
  return program;
}

const defaultConfig = {
  _projectRoot: '/project',
  defaultOrg: 'dev',
  defaultSourcePath: 'force-app/main/default',
  sourceApiVersion: '63.0',
  manifestDir: 'manifest/release',
  features: { ai: false },
};

const multiPkgConfig = {
  ...defaultConfig,
  packageDirectories: [
    { name: 'core', path: 'force-app/main/default' },
    { name: 'marketing', path: 'force-app/marketing' },
  ],
};

const NO_BRANCH = { exitCode: 1, stdout: '' };

const stdinWasTTY = process.stdin.isTTY;
afterAll(() => {
  process.stdin.isTTY = stdinWasTTY;
});

beforeEach(() => {
  vi.resetAllMocks();
  process.exitCode = undefined;
  process.stdin.isTTY = true;
  loadConfig.mockResolvedValue(defaultConfig);
  fs.ensureDir.mockResolvedValue();
  fs.writeFile.mockResolvedValue();
  execa.mockImplementation(gitAnswersFromStubbedDiff(execa));
});

describe('manifest command', () => {
  it('generates package.xml from git diff', async () => {
    const diffOutput = [
      'A\tforce-app/main/default/classes/AccountHelper.cls',
      'A\tforce-app/main/default/classes/AccountHelper.cls-meta.xml',
    ].join('\n');

    execa
      .mockResolvedValueOnce(NO_BRANCH)
      .mockResolvedValueOnce(NO_BRANCH)
      .mockResolvedValueOnce({ exitCode: 0, stdout: 'abc1234' })
      .mockResolvedValueOnce({ exitCode: 0, stdout: diffOutput });

    await createProgram().parseAsync(['node', 'sfdt', 'manifest']);

    expect(fs.writeFile).toHaveBeenCalledWith(
      expect.stringContaining('preview-package.xml'),
      expect.stringContaining('<name>ApexClass</name>'),
      expect.anything(),
    );
    expect(print.success).toHaveBeenCalledWith(
      expect.stringContaining('preview-package.xml'),
    );
  });

  it('U012: a project without sourceApiVersion gets the api-version registry value, not 63.0', async () => {
    const { CURRENT_API_VERSION } = await import('../helpers/current-api-version.js');
    const { sourceApiVersion: _omit, ...noVersion } = defaultConfig;
    loadConfig.mockResolvedValue(noVersion);
    execa
      .mockResolvedValueOnce(NO_BRANCH)
      .mockResolvedValueOnce(NO_BRANCH)
      .mockResolvedValueOnce({ exitCode: 0, stdout: 'abc1234' })
      .mockResolvedValueOnce({ exitCode: 0, stdout: 'A\tforce-app/main/default/classes/Foo.cls' });

    await createProgram().parseAsync(['node', 'sfdt', 'manifest']);

    const [, xml] = fs.writeFile.mock.calls.find(([p]) => String(p).endsWith('preview-package.xml'));
    expect(xml).toContain(`<version>${CURRENT_API_VERSION}</version>`);
    expect(xml).not.toContain('<version>63.0</version>');
  });

  it('warns when no metadata changes detected', async () => {
    execa
      .mockResolvedValueOnce(NO_BRANCH)
      .mockResolvedValueOnce(NO_BRANCH)
      .mockResolvedValueOnce({ exitCode: 0, stdout: 'abc1234' })
      .mockResolvedValueOnce({ exitCode: 0, stdout: '' });

    await createProgram().parseAsync(['node', 'sfdt', 'manifest']);

    expect(print.warning).toHaveBeenCalledWith(
      expect.stringContaining('No metadata changes'),
    );
  });

  it('prints package.xml to stdout with --print', async () => {
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const diffOutput = 'A\tforce-app/main/default/classes/Foo.cls';

    execa
      .mockResolvedValueOnce(NO_BRANCH)
      .mockResolvedValueOnce(NO_BRANCH)
      .mockResolvedValueOnce({ exitCode: 0, stdout: 'abc1234' })
      .mockResolvedValueOnce({ exitCode: 0, stdout: diffOutput });

    await createProgram().parseAsync(['node', 'sfdt', 'manifest', '--print']);

    expect(spy).toHaveBeenCalledWith(expect.stringContaining('<name>ApexClass</name>'));
    expect(fs.writeFile).not.toHaveBeenCalled();
    spy.mockRestore();
  });

  it('reports git diff failure', async () => {
    execa
      .mockResolvedValueOnce(NO_BRANCH)
      .mockResolvedValueOnce(NO_BRANCH)
      .mockResolvedValueOnce({ exitCode: 0, stdout: 'abc1234' })
      .mockResolvedValueOnce({ exitCode: 128, stderr: 'bad ref', stdout: '' });

    await createProgram().parseAsync(['node', 'sfdt', 'manifest']);

    expect(print.error).toHaveBeenCalledWith(expect.stringContaining('git diff failed'));
    expect(process.exitCode).toBe(1);
  });

  it('writes destructive changes when --destructive is given', async () => {
    const diffOutput = [
      'D\tforce-app/main/default/classes/Deleted.cls',
      'D\tforce-app/main/default/classes/Deleted.cls-meta.xml',
    ].join('\n');

    execa
      .mockResolvedValueOnce(NO_BRANCH)
      .mockResolvedValueOnce(NO_BRANCH)
      .mockResolvedValueOnce({ exitCode: 0, stdout: 'abc1234' })
      .mockResolvedValueOnce({ exitCode: 0, stdout: diffOutput });

    await createProgram().parseAsync([
      'node',
      'sfdt',
      'manifest',
      '--destructive',
      'manifest/destructive.xml',
    ]);

    expect(fs.writeFile).toHaveBeenCalledWith(
      expect.stringContaining('destructive.xml'),
      expect.stringContaining('<name>ApexClass</name>'),
      expect.anything(),
    );
  });

  it('warns about destructive components when deletions found but --destructive not given', async () => {
    const diffOutput = 'D\tforce-app/main/default/classes/OldClass.cls\nD\tforce-app/main/default/classes/OldClass.cls-meta.xml';
    execa
      .mockResolvedValueOnce(NO_BRANCH)
      .mockResolvedValueOnce(NO_BRANCH)
      .mockResolvedValueOnce({ exitCode: 0, stdout: 'abc1234' })
      .mockResolvedValueOnce({ exitCode: 0, stdout: diffOutput });

    await createProgram().parseAsync(['node', 'sfdt', 'manifest']);

    expect(print.warning).toHaveBeenCalledWith(
      expect.stringContaining('destructive components detected'),
    );
  });

  it('reports AI disabled when --ai-cleanup is set but features.ai is false', async () => {
    const diffOutput = 'A\tforce-app/main/default/classes/Foo.cls';
    execa
      .mockResolvedValueOnce(NO_BRANCH)
      .mockResolvedValueOnce(NO_BRANCH)
      .mockResolvedValueOnce({ exitCode: 0, stdout: 'abc1234' })
      .mockResolvedValueOnce({ exitCode: 0, stdout: diffOutput });

    await createProgram().parseAsync(['node', 'sfdt', 'manifest', '--ai-cleanup']);

    expect(print.info).toHaveBeenCalledWith(
      expect.stringContaining('AI features are disabled'),
    );
  });

  it('reports AI unavailable when features.ai is true but provider not available', async () => {
    const aiConfig = { ...defaultConfig, features: { ai: true } };
    loadConfig.mockResolvedValue(aiConfig);
    isAiAvailable.mockResolvedValue(false);

    const diffOutput = 'A\tforce-app/main/default/classes/Foo.cls';
    execa
      .mockResolvedValueOnce(NO_BRANCH)
      .mockResolvedValueOnce(NO_BRANCH)
      .mockResolvedValueOnce({ exitCode: 0, stdout: 'abc1234' })
      .mockResolvedValueOnce({ exitCode: 0, stdout: diffOutput });

    await createProgram().parseAsync(['node', 'sfdt', 'manifest', '--ai-cleanup']);

    expect(print.info).toHaveBeenCalledWith(
      expect.stringContaining('AI provider not available'),
    );
  });

  it('runs AI cleanup when AI is enabled and --ai-cleanup is set', async () => {
    const aiConfig = { ...defaultConfig, features: { ai: true } };
    loadConfig.mockResolvedValue(aiConfig);
    isAiAvailable.mockResolvedValue(true);

    const diffOutput = 'A\tforce-app/main/default/classes/Foo.cls';
    execa
      .mockResolvedValueOnce(NO_BRANCH)
      .mockResolvedValueOnce(NO_BRANCH)
      .mockResolvedValueOnce({ exitCode: 0, stdout: 'abc1234' })
      .mockResolvedValueOnce({ exitCode: 0, stdout: diffOutput });

    await createProgram().parseAsync(['node', 'sfdt', 'manifest', '--ai-cleanup']);

    expect(runAiPrompt).toHaveBeenCalledWith(
      expect.stringContaining('DRAFT MANIFEST'),
      expect.objectContaining({ interactive: true }),
    );
  });

  describe('without a terminal', () => {
    const DIFF = 'A\tforce-app/main/default/classes/Foo.cls';
    beforeEach(() => {
      process.stdin.isTTY = false;
      loadConfig.mockResolvedValue({ ...defaultConfig, features: { ai: true } });
      isAiAvailable.mockResolvedValue(true);
      execa
        .mockResolvedValueOnce(NO_BRANCH)
      .mockResolvedValueOnce(NO_BRANCH)
      .mockResolvedValueOnce({ exitCode: 0, stdout: 'abc1234' })
        .mockResolvedValueOnce({ exitCode: 0, stdout: DIFF });
    });

    it('U013: does not start the AI session when --ai-cleanup was not given', async () => {
      await createProgram().parseAsync(['node', 'sfdt', 'manifest']);

      expect(runAiPrompt).not.toHaveBeenCalled();
      expect(print.info).toHaveBeenCalledWith(expect.stringContaining('--ai-cleanup'));
    });

    it('U013: SFDT_NON_INTERACTIVE=true counts as no terminal even when stdin is one', async () => {
      process.stdin.isTTY = true;
      vi.stubEnv('SFDT_NON_INTERACTIVE', 'true');
      await createProgram().parseAsync(['node', 'sfdt', 'manifest']);
      vi.unstubAllEnvs();

      expect(runAiPrompt).not.toHaveBeenCalled();
    });

    it('U013: --ai-cleanup asks once, without an interactive session, and prints the answer', async () => {
      runAiPrompt.mockResolvedValue({ stdout: 'Nothing is missing.', exitCode: 0 });
      const log = vi.spyOn(console, 'log').mockImplementation(() => {});
      await createProgram().parseAsync(['node', 'sfdt', 'manifest', '--ai-cleanup']);

      expect(runAiPrompt).toHaveBeenCalledTimes(1);
      expect(runAiPrompt).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ interactive: false }));
      expect(log).toHaveBeenCalledWith('Nothing is missing.');
      log.mockRestore();
    });
  });

  it('U013: at a terminal the AI session still starts on its own when features.ai is on', async () => {
    loadConfig.mockResolvedValue({ ...defaultConfig, features: { ai: true } });
    isAiAvailable.mockResolvedValue(true);
    execa
      .mockResolvedValueOnce(NO_BRANCH)
      .mockResolvedValueOnce(NO_BRANCH)
      .mockResolvedValueOnce({ exitCode: 0, stdout: 'abc1234' })
      .mockResolvedValueOnce({ exitCode: 0, stdout: 'A\tforce-app/main/default/classes/Foo.cls' });

    await createProgram().parseAsync(['node', 'sfdt', 'manifest']);

    expect(runAiPrompt).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ interactive: true }));
  });

  it('sets exitCode 1 on failure', async () => {
    loadConfig.mockRejectedValue(new Error('no config'));

    await createProgram().parseAsync(['node', 'sfdt', 'manifest']);

    expect(print.error).toHaveBeenCalledWith(expect.stringContaining('no config'));
    expect(process.exitCode).toBe(1);
  });

  it('uses release name in filename when --name is given', async () => {
    const diffOutput = 'A\tforce-app/main/default/classes/AccountHelper.cls';

    execa
      .mockResolvedValueOnce(NO_BRANCH)
      .mockResolvedValueOnce(NO_BRANCH)
      .mockResolvedValueOnce({ exitCode: 0, stdout: 'abc1234' })
      .mockResolvedValueOnce({ exitCode: 0, stdout: diffOutput });

    await createProgram().parseAsync(['node', 'sfdt', 'manifest', '--name', '1.2.3']);

    expect(fs.writeFile).toHaveBeenCalledWith(
      expect.stringContaining('rl-1.2.3-package.xml'),
      expect.any(String),
      expect.anything(),
    );
  });

  it('uses release name from --version alias', async () => {
    const diffOutput = 'A\tforce-app/main/default/classes/AccountHelper.cls';

    execa
      .mockResolvedValueOnce(NO_BRANCH)
      .mockResolvedValueOnce(NO_BRANCH)
      .mockResolvedValueOnce({ exitCode: 0, stdout: 'abc1234' })
      .mockResolvedValueOnce({ exitCode: 0, stdout: diffOutput });

    await createProgram().parseAsync(['node', 'sfdt', 'manifest', '--version', 'sprint-42']);

    expect(fs.writeFile).toHaveBeenCalledWith(
      expect.stringContaining('rl-sprint-42-package.xml'),
      expect.any(String),
      expect.anything(),
    );
  });

  it('resolves "today" to current ISO date in --name', async () => {
    const diffOutput = 'A\tforce-app/main/default/classes/AccountHelper.cls';

    execa
      .mockResolvedValueOnce(NO_BRANCH)
      .mockResolvedValueOnce(NO_BRANCH)
      .mockResolvedValueOnce({ exitCode: 0, stdout: 'abc1234' })
      .mockResolvedValueOnce({ exitCode: 0, stdout: diffOutput });

    const today = new Date().toISOString().slice(0, 10);
    await createProgram().parseAsync(['node', 'sfdt', 'manifest', '--name', 'today']);

    expect(fs.writeFile).toHaveBeenCalledWith(
      expect.stringContaining(`rl-${today}-package.xml`),
      expect.any(String),
      expect.anything(),
    );
  });

  it('diffs only the specified package when --package is given', async () => {
    loadConfig.mockResolvedValue(multiPkgConfig);
    const diffOutput = 'A\tforce-app/marketing/classes/LeadHelper.cls';

    execa
      .mockResolvedValueOnce(NO_BRANCH)
      .mockResolvedValueOnce(NO_BRANCH)
      .mockResolvedValueOnce({ exitCode: 0, stdout: 'abc1234' })
      .mockResolvedValueOnce({ exitCode: 0, stdout: diffOutput });

    await createProgram().parseAsync(['node', 'sfdt', 'manifest', '--package', 'marketing']);

    const diffCall = execa.mock.calls.find((c) => c[1]?.includes('--name-status'));
    expect(diffCall[1]).toContain('force-app/marketing/');

    expect(fs.writeFile).toHaveBeenCalledWith(
      expect.stringContaining('preview-package.xml'),
      expect.any(String),
      expect.anything(),
    );
  });

  it('includes package name in filename when --package and --name are both given', async () => {
    loadConfig.mockResolvedValue(multiPkgConfig);
    const diffOutput = 'A\tforce-app/marketing/classes/LeadHelper.cls';

    execa
      .mockResolvedValueOnce(NO_BRANCH)
      .mockResolvedValueOnce(NO_BRANCH)
      .mockResolvedValueOnce({ exitCode: 0, stdout: 'abc1234' })
      .mockResolvedValueOnce({ exitCode: 0, stdout: diffOutput });

    await createProgram().parseAsync([
      'node', 'sfdt', 'manifest', '--package', 'marketing', '--name', '2.0.0',
    ]);

    expect(fs.writeFile).toHaveBeenCalledWith(
      expect.stringContaining('rl-2.0.0-marketing-package.xml'),
      expect.any(String),
      expect.anything(),
    );
  });

  it('errors when --package names an unknown package', async () => {
    loadConfig.mockResolvedValue(multiPkgConfig);

    execa.mockResolvedValueOnce(NO_BRANCH)
      .mockResolvedValueOnce(NO_BRANCH)
      .mockResolvedValueOnce({ exitCode: 0, stdout: 'abc1234' });

    await createProgram().parseAsync(['node', 'sfdt', 'manifest', '--package', 'unknown-pkg']);

    expect(print.error).toHaveBeenCalledWith(expect.stringContaining('Unknown package "unknown-pkg"'));
    expect(process.exitCode).toBe(1);
  });

  it('uses subpath layout when manifestLayout is "subpath" and --name is given', async () => {
    const subpathConfig = { ...defaultConfig, manifestLayout: 'subpath' };
    loadConfig.mockResolvedValue(subpathConfig);
    const diffOutput = 'A\tforce-app/main/default/classes/AccountHelper.cls';

    execa
      .mockResolvedValueOnce(NO_BRANCH)
      .mockResolvedValueOnce(NO_BRANCH)
      .mockResolvedValueOnce({ exitCode: 0, stdout: 'abc1234' })
      .mockResolvedValueOnce({ exitCode: 0, stdout: diffOutput });

    await createProgram().parseAsync(['node', 'sfdt', 'manifest', '--name', '3.0.0']);

    expect(fs.writeFile).toHaveBeenCalledWith(
      expect.stringContaining(path.join('all', 'rl-3.0.0-package.xml')),
      expect.any(String),
      expect.anything(),
    );
  });

  it('rejects an unsafe git ref', async () => {
    await createProgram().parseAsync(['node', 'sfdt', 'manifest', '--base', '-x']);

    expect(print.error).toHaveBeenCalledWith(expect.stringContaining('Invalid git ref'));
    expect(process.exitCode).toBe(1);
    expect(execa).not.toHaveBeenCalled();
  });

  it('rejects a release name that does not start alphanumeric', async () => {
    await createProgram().parseAsync(['node', 'sfdt', 'manifest', '--name', '-bad']);

    expect(print.error).toHaveBeenCalledWith(
      expect.stringContaining('--name must start with an alphanumeric'),
    );
    expect(process.exitCode).toBe(1);
    expect(execa).not.toHaveBeenCalled();
  });

  it('errors when --package is used but no packageDirectories configured', async () => {
    await createProgram().parseAsync(['node', 'sfdt', 'manifest', '--package', 'core']);

    expect(print.error).toHaveBeenCalledWith(
      expect.stringContaining('--package requires packageDirectories'),
    );
    expect(process.exitCode).toBe(1);
  });

  it('I153: diffs each package directory, whole, when --package=all with multiple packages', async () => {
    loadConfig.mockResolvedValue(multiPkgConfig);
    const diffOutput = 'A\tforce-app/marketing/classes/LeadHelper.cls';
    execa
      .mockResolvedValueOnce(NO_BRANCH)
      .mockResolvedValueOnce(NO_BRANCH)
      .mockResolvedValueOnce({ exitCode: 0, stdout: 'abc1234' })
      .mockResolvedValueOnce({ exitCode: 0, stdout: diffOutput });

    await createProgram().parseAsync(['node', 'sfdt', 'manifest']);

    const diffCall = execa.mock.calls.find((c) => c[1]?.includes('--name-status'));
    expect(diffCall[1].slice(diffCall[1].indexOf('--') + 1)).toEqual(['force-app/main/default/', 'force-app/marketing/']);
    expect(fs.writeFile).toHaveBeenCalled();
  });

  it('writes to an explicit --output path', async () => {
    const diffOutput = 'A\tforce-app/main/default/classes/Foo.cls';
    execa
      .mockResolvedValueOnce(NO_BRANCH)
      .mockResolvedValueOnce(NO_BRANCH)
      .mockResolvedValueOnce({ exitCode: 0, stdout: 'abc1234' })
      .mockResolvedValueOnce({ exitCode: 0, stdout: diffOutput });

    await createProgram().parseAsync([
      'node', 'sfdt', 'manifest', '--output', 'manifest/custom.xml',
    ]);

    expect(fs.writeFile).toHaveBeenCalledWith(
      expect.stringContaining('custom.xml'),
      expect.stringContaining('<name>ApexClass</name>'),
      expect.anything(),
    );
  });

  it('U009: fails with exit code 1 and writes nothing when a changed file maps to no metadata type', async () => {
    const lines = ['A\tforce-app/main/default/classes/Foo.cls'];
    for (let i = 0; i < 3; i++) {
      lines.push(`A\tforce-app/main/default/notes/file${i}.txt`);
    }
    execa
      .mockResolvedValueOnce(NO_BRANCH)
      .mockResolvedValueOnce(NO_BRANCH)
      .mockResolvedValueOnce({ exitCode: 0, stdout: 'abc1234' })
      .mockResolvedValueOnce({ exitCode: 0, stdout: lines.join('\n') });

    await createProgram().parseAsync(['node', 'sfdt', 'manifest', '--destructive', 'manifest/d.xml']);

    expect(process.exitCode).toBe(1);
    expect(fs.writeFile).not.toHaveBeenCalled();
    const message = print.error.mock.calls.map((c) => c[0]).join('\n');
    expect(message).toContain('3 changed file(s) map to no metadata type');
    expect(message).toContain('force-app/main/default/notes/file0.txt');
    expect(message).toContain('force-app/main/default/notes/file2.txt');
    expect(message).toContain('.forceignore');
  });

  it('U009: --print does not print a manifest that leaves unmapped files out', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    execa
      .mockResolvedValueOnce(NO_BRANCH)
      .mockResolvedValueOnce(NO_BRANCH)
      .mockResolvedValueOnce({ exitCode: 0, stdout: 'abc1234' })
      .mockResolvedValueOnce({
        exitCode: 0,
        stdout: 'A\tforce-app/main/default/classes/Foo.cls\nA\tforce-app/main/default/notes/readme.txt',
      });

    await createProgram().parseAsync(['node', 'sfdt', 'manifest', '--print']);

    expect(process.exitCode).toBe(1);
    expect(logSpy).not.toHaveBeenCalled();
    logSpy.mockRestore();
  });

  it('U009: writes members for types the old suffix table skipped, resolved next to the head tree', async () => {
    execa.mockImplementation(async (cmd, args) => {
      if (args.includes('merge-base')) return { exitCode: 0, stdout: 'abc1234' };
      if (args.includes('diff')) {
        return {
          exitCode: 0,
          stdout: [
            'M\tforce-app/main/default/objects/Account/compactLayouts/Summary.compactLayout-meta.xml',
            'M\tforce-app/main/default/staticresources/charts/js/chart.js',
            'M\tforce-app/main/default/classes/Foo.cls-meta.xml',
          ].join('\n'),
        };
      }
      if (args.includes('ls-tree')) {
        return {
          exitCode: 0,
          stdout: [
            'force-app/main/default/objects/Account/compactLayouts/Summary.compactLayout-meta.xml',
            'force-app/main/default/staticresources/charts.resource-meta.xml',
            'force-app/main/default/staticresources/charts/js/chart.js',
            'force-app/main/default/classes/Foo.cls',
            'force-app/main/default/classes/Foo.cls-meta.xml',
          ].join('\0'),
        };
      }
      return { exitCode: 1, stdout: '', stderr: 'not stubbed' };
    });

    await createProgram().parseAsync(['node', 'sfdt', 'manifest']);

    expect(process.exitCode).toBeUndefined();
    const [, xml] = fs.writeFile.mock.calls.find(([p]) => String(p).endsWith('preview-package.xml'));
    expect(xml).toContain('<members>Account.Summary</members>\n        <name>CompactLayout</name>');
    expect(xml).toContain('<members>charts</members>\n        <name>StaticResource</name>');
    expect(xml).toContain('<members>Foo</members>\n        <name>ApexClass</name>');
  });

  it('U011: a changed path the file list of its ref does not hold fails the command and writes nothing', async () => {
    execa.mockImplementation(async (cmd, args) => {
      if (args.includes('merge-base')) return { exitCode: 0, stdout: 'abc1234' };
      if (args.includes('diff')) {
        return { exitCode: 0, stdout: 'D\0force-app/main/default/lwc/card/aper\\303\\247u.html\0' };
      }
      if (args.includes('ls-tree')) {
        const atHead = [
          'force-app/main/default/lwc/card/card.js',
          'force-app/main/default/lwc/card/card.js-meta.xml',
        ];
        const files = args.includes('abc1234') ? [...atHead, 'force-app/main/default/lwc/card/aperçu.html'] : atHead;
        return { exitCode: 0, stdout: files.join('\0') };
      }
      return { exitCode: 1, stdout: '', stderr: 'not stubbed' };
    });

    await createProgram().parseAsync(['node', 'sfdt', 'manifest', '--destructive', 'manifest/destructiveChanges.xml']);

    expect(process.exitCode).toBe(1);
    expect(print.error).toHaveBeenCalledWith(expect.stringMatching(/file list of the base ref does not hold[\s\S]*Nothing was written/));
    expect(fs.writeFile).not.toHaveBeenCalled();
  });

  it('U011: fails and writes nothing when git cannot list the files of a ref, instead of judging deletions from the changed paths', async () => {
    execa.mockImplementation(async (cmd, args) => {
      if (args.includes('merge-base')) return { exitCode: 0, stdout: 'abc1234' };
      if (args.includes('diff')) return { exitCode: 0, stdout: 'D\0force-app/main/default/classes/Gone.cls\0' };
      return { exitCode: 128, stdout: '', stderr: 'fatal: not a tree object' };
    });

    await createProgram().parseAsync(['node', 'sfdt', 'manifest', '--destructive', 'manifest/destructiveChanges.xml']);

    expect(process.exitCode).toBe(1);
    expect(print.error).toHaveBeenCalledWith(expect.stringMatching(/git could not list the files of HEAD/));
    expect(fs.writeFile).not.toHaveBeenCalled();
  });

  it('includes [pkgTarget] in print.header when --package is given', async () => {
    loadConfig.mockResolvedValue(multiPkgConfig);
    const diffOutput = 'A\tforce-app/main/default/classes/AccountHelper.cls';

    execa
      .mockResolvedValueOnce(NO_BRANCH)
      .mockResolvedValueOnce(NO_BRANCH)
      .mockResolvedValueOnce({ exitCode: 0, stdout: 'abc1234' })
      .mockResolvedValueOnce({ exitCode: 0, stdout: diffOutput });

    await createProgram().parseAsync(['node', 'sfdt', 'manifest', '--package', 'core']);

    expect(print.header).toHaveBeenCalledWith(expect.stringContaining('[core]'));
  });
});
