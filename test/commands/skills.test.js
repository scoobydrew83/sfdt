import { describe, it, expect, vi, beforeEach } from 'vitest';
import { Command } from 'commander';
import path from 'path';
import { fileURLToPath } from 'url';

// Mirrors the SKILLS_DIR resolution in src/commands/skills.js (both are two dirs
// up from their own location → repo root → skills/).
const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const SKILLS_DIR = path.resolve(TEST_DIR, '..', '..', 'skills');

vi.mock('fs-extra', async (importActual) => {
  const actual = await importActual();
  return {
    ...actual,
    default: {
      ...actual.default,
      pathExists: vi.fn(),
      readFile: vi.fn(),
      writeFile: vi.fn(),
      writeJson: vi.fn(),
      copy: vi.fn(),
      emptyDir: vi.fn(),
      outputFile: vi.fn(),
    },
  };
});

vi.mock('glob', () => ({
  glob: vi.fn(),
}));

import fs from 'fs-extra';
import { glob } from 'glob';
import { registerSkillsCommand } from '../../src/commands/skills.js';

function createProgram() {
  const program = new Command();
  program.exitOverride();
  registerSkillsCommand(program);
  return program;
}

beforeEach(() => {
  vi.resetAllMocks();
  process.exitCode = undefined;

  fs.pathExists.mockResolvedValue(true);
  glob.mockResolvedValue([
    '/mock/skills/sf-apex-review/SKILL.md',
    '/mock/skills/sf-flow-review/SKILL.md',
  ]);

  fs.readFile.mockImplementation(async (file) => {
    if (file.includes('sf-apex-review')) {
      return `---
name: sf-apex-review
description: Production-grade Apex code review
triggers:
  - apex review
---
Some body text for Apex review.`;
    }
    return `---
name: sf-flow-review
description: Production-grade Flow review
triggers:
  - flow review
---
Some body text for Flow review.`;
  });

  fs.writeFile.mockResolvedValue();
  fs.writeJson.mockResolvedValue();
  fs.copy.mockResolvedValue();
  fs.emptyDir.mockResolvedValue();
  fs.outputFile.mockResolvedValue();
});

describe('skills export command', () => {
  it('throws an error for invalid targets', async () => {
    const program = createProgram();
    await program.parseAsync(['node', 'sfdt', 'skills', 'export', '--target', 'invalid-target']);
    expect(process.exitCode).toBe(1);
  });

  describe('U168 layouts', () => {
    // Real SKILLS_DIR-relative paths so folderRel resolves to clean skill names.
    beforeEach(() => {
      glob.mockResolvedValue([
        path.join(SKILLS_DIR, 'sf-apex-review', 'SKILL.md'),
        path.join(SKILLS_DIR, 'sf-flow-review', 'SKILL.md'),
      ]);
      // Nothing exists in the target project yet; the bundled skills dir does.
      fs.pathExists.mockImplementation(async (p) => String(p) === SKILLS_DIR);
    });

    const written = () => [
      ...fs.writeFile.mock.calls.map(([f]) => String(f)),
      ...fs.outputFile.mock.calls.map(([f]) => String(f)),
      ...fs.writeJson.mock.calls.map(([f]) => String(f)),
    ];
    const agentsMdWrite = () =>
      [...fs.writeFile.mock.calls, ...fs.outputFile.mock.calls].find(([f]) =>
        String(f).endsWith('AGENTS.md'),
      );

    it('U168: --target agents writes one folder per skill under .agents/skills and an AGENTS.md block, no flattened rules file', async () => {
      await createProgram().parseAsync(['node', 'sfdt', 'skills', 'export', '--target', 'agents']);
      expect(process.exitCode).toBeUndefined();

      expect(fs.copy).toHaveBeenCalledWith(
        path.join(SKILLS_DIR, 'sf-apex-review'),
        expect.stringContaining(path.join('.agents', 'skills', 'sf-apex-review')),
        expect.objectContaining({ filter: expect.any(Function) }),
      );
      expect(fs.copy).toHaveBeenCalledWith(
        path.join(SKILLS_DIR, 'sf-flow-review'),
        expect.stringContaining(path.join('.agents', 'skills', 'sf-flow-review')),
        expect.objectContaining({ filter: expect.any(Function) }),
      );
      const filter = fs.copy.mock.calls[0][2].filter;
      expect(filter(path.join(SKILLS_DIR, 'sf-apex-review', 'evals', 'evals.json'))).toBe(false);
      expect(filter(path.join(SKILLS_DIR, 'sf-apex-review', 'SKILL.md'))).toBe(true);

      const agentsMd = agentsMdWrite();
      expect(agentsMd, 'AGENTS.md should be written').toBeTruthy();
      expect(agentsMd[1]).toContain('<!-- sfdt:begin -->');
      expect(agentsMd[1]).toContain('<!-- sfdt:end -->');
      expect(agentsMd[1]).toContain('.agents/skills/sf-apex-review/SKILL.md');
      expect(agentsMd[1]).toContain('Production-grade Flow review');

      for (const legacy of ['.cursorrules', '.windsurfrules', '.codexrules', '.clauderules', '.claudecode.json']) {
        expect(written().some((f) => f.endsWith(legacy)), `${legacy} must not be written`).toBe(false);
      }
    });

    it.each(['cursor', 'codex', 'windsurf'])(
      'U168: --target %s still works as a deprecated alias of agents and prints one deprecation line on stderr',
      async (alias) => {
        const stderrSpy = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
        const stdoutSpy = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
        await createProgram().parseAsync([
          'node', 'sfdt', 'skills', 'export', '--target', alias, '--json',
        ]);
        const stderr = stderrSpy.mock.calls.map(([s]) => String(s)).join('');
        const output = JSON.parse(stdoutSpy.mock.calls.map(([s]) => String(s)).join(''));
        stderrSpy.mockRestore();
        stdoutSpy.mockRestore();

        expect(process.exitCode).toBeUndefined();
        const lines = stderr.split('\n').filter((l) => /deprecated/i.test(l));
        expect(lines).toHaveLength(1);
        expect(lines[0]).toContain(`--target ${alias}`);
        expect(lines[0]).toContain('--target agents');

        expect(output.status).toBe(0);
        expect(output.result.target).toBe('agents');
        expect(output.result.requestedTarget).toBe(alias);
        expect(output.warnings.some((w) => /deprecated/i.test(w))).toBe(true);
        expect(fs.copy).toHaveBeenCalledWith(
          expect.any(String),
          expect.stringContaining(path.join('.agents', 'skills')),
          expect.any(Object),
        );
        expect(written().some((f) => f.endsWith(`.${alias}rules`))).toBe(false);
      },
    );

    it('U168: --target claude writes only .claude/skills, not .clauderules or .claudecode.json', async () => {
      await createProgram().parseAsync(['node', 'sfdt', 'skills', 'export', '--target', 'claude']);
      expect(process.exitCode).toBeUndefined();

      expect(fs.copy).toHaveBeenCalledWith(
        path.join(SKILLS_DIR, 'sf-apex-review'),
        expect.stringContaining(path.join('.claude', 'skills', 'sf-apex-review')),
        expect.objectContaining({ filter: expect.any(Function) }),
      );
      const filter = fs.copy.mock.calls[0][2].filter;
      expect(filter(path.join(SKILLS_DIR, 'sf-apex-review', 'evals', 'evals.json'))).toBe(false);

      expect(written().some((f) => f.endsWith('.clauderules'))).toBe(false);
      expect(written().some((f) => f.endsWith('.claudecode.json'))).toBe(false);
    });

    it('U168: --target claude leaves an existing .clauderules in place and says it is no longer written', async () => {
      fs.pathExists.mockImplementation(
        async (p) => String(p) === SKILLS_DIR || String(p).endsWith('.clauderules'),
      );
      fs.remove = vi.fn();
      const stderrSpy = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
      const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
      await createProgram().parseAsync(['node', 'sfdt', 'skills', 'export', '--target', 'claude']);
      const stderr = stderrSpy.mock.calls.map(([s]) => String(s)).join('');
      stderrSpy.mockRestore();
      logSpy.mockRestore();

      expect(stderr).toContain('.clauderules');
      expect(stderr).toMatch(/no longer written/);
      expect(fs.remove).not.toHaveBeenCalled();
      expect(written().some((f) => f.endsWith('.clauderules'))).toBe(false);
    });

    it.each(['cursor', 'codex', 'windsurf'])(
      'U168: --target %s leaves an existing legacy rules file in place and says it is no longer written, on stderr and in --json warnings',
      async (alias) => {
        const legacy = `.${alias}rules`;
        fs.pathExists.mockImplementation(async (p) => String(p) === SKILLS_DIR || String(p).endsWith(legacy));
        fs.remove = vi.fn();
        const stderrSpy = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
        const stdoutSpy = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
        await createProgram().parseAsync(['node', 'sfdt', 'skills', 'export', '--target', alias, '--json']);
        const stderr = stderrSpy.mock.calls.map(([s]) => String(s)).join('');
        const output = JSON.parse(stdoutSpy.mock.calls.map(([s]) => String(s)).join(''));
        stderrSpy.mockRestore();
        stdoutSpy.mockRestore();

        expect(process.exitCode).toBeUndefined();
        const note = stderr.split('\n').find((l) => l.includes(legacy) && /no longer written/.test(l));
        expect(note, `a note about ${legacy} on stderr`).toBeTruthy();
        expect(note).toContain('.agents/skills');
        expect(output.warnings).toContain(note);
        expect(fs.remove).not.toHaveBeenCalled();
        expect(written().some((f) => f.endsWith(legacy))).toBe(false);
      },
    );

    it('U168: --target agents with no legacy rules file prints no legacy note', async () => {
      const stderrSpy = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
      const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
      await createProgram().parseAsync(['node', 'sfdt', 'skills', 'export', '--target', 'agents']);
      const stderr = stderrSpy.mock.calls.map(([s]) => String(s)).join('');
      stderrSpy.mockRestore();
      logSpy.mockRestore();
      expect(stderr).not.toMatch(/no longer written/);
    });

    it("U168: AGENTS.md keeps the user's own text and replaces only the sfdt block", async () => {
      const existing =
        '# My project\n\nHouse rules.\n\n<!-- sfdt:begin -->\nold sfdt text\n<!-- sfdt:end -->\n\nMore of my notes.\n';
      fs.pathExists.mockImplementation(
        async (p) => String(p) === SKILLS_DIR || String(p).endsWith('AGENTS.md'),
      );
      const baseRead = fs.readFile.getMockImplementation();
      fs.readFile.mockImplementation(async (file, ...rest) =>
        String(file).endsWith('AGENTS.md') ? existing : baseRead(file, ...rest),
      );

      await createProgram().parseAsync(['node', 'sfdt', 'skills', 'export', '--target', 'agents']);

      const out = agentsMdWrite()[1];
      expect(out.startsWith('# My project\n\nHouse rules.\n')).toBe(true);
      expect(out).toContain('More of my notes.');
      expect(out).not.toContain('old sfdt text');
      expect(out.match(/<!-- sfdt:begin -->/g)).toHaveLength(1);
      expect(out).toContain('.agents/skills/sf-apex-review/SKILL.md');
    });

    it('G14: --target agents also writes llms.txt, a command section in AGENTS.md and one skill per MCP toolset', async () => {
      await createProgram().parseAsync(['node', 'sfdt', 'skills', 'export', '--target', 'agents']);
      expect(process.exitCode).toBeUndefined();

      const toolsetWrites = fs.outputFile.mock.calls.filter(([f]) =>
        /[\\/]\.agents[\\/]skills[\\/]sfdt-toolset-[a-z-]+[\\/]SKILL\.md$/.test(String(f)),
      );
      expect(toolsetWrites.map(([f]) => path.basename(path.dirname(String(f)))).sort()).toEqual([
        'sfdt-toolset-config-utils',
        'sfdt-toolset-core',
        'sfdt-toolset-metadata',
        'sfdt-toolset-org-health',
        'sfdt-toolset-testing-quality',
      ]);
      expect(toolsetWrites[0][1]).toMatch(/^---\nname: sfdt-toolset-/);

      const llms = [...fs.writeFile.mock.calls, ...fs.outputFile.mock.calls].find(([f]) =>
        String(f).endsWith('llms.txt'),
      );
      expect(llms, 'llms.txt should be written').toBeTruthy();
      expect(llms[1]).toMatch(/^# /);
      expect(llms[1]).toContain('.agents/skills/sfdt-toolset-core/SKILL.md');

      const agentsMd = agentsMdWrite()[1];
      expect(agentsMd).toContain('| `sfdt deploy` |');
      expect(agentsMd).toContain('sfdt ci describe --json');
    });

    it('G14: --target claude also writes one skill per MCP toolset into .claude/skills', async () => {
      await createProgram().parseAsync(['node', 'sfdt', 'skills', 'export', '--target', 'claude']);
      const files = fs.outputFile.mock.calls.map(([f]) => String(f));
      expect(files.some((f) => f.endsWith(path.join('.claude', 'skills', 'sfdt-toolset-core', 'SKILL.md')))).toBe(true);
      expect(written().some((f) => f.endsWith('AGENTS.md') || f.endsWith('llms.txt'))).toBe(false);
    });
  });

  it('emits results as JSON when --json option is passed', async () => {
    glob.mockResolvedValue([
      path.join(SKILLS_DIR, 'sf-apex-review', 'SKILL.md'),
      path.join(SKILLS_DIR, 'sf-flow-review', 'SKILL.md'),
    ]);
    fs.pathExists.mockImplementation(async (p) => String(p) === SKILLS_DIR);
    const stdoutSpy = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);

    await createProgram().parseAsync([
      'node', 'sfdt', 'skills', 'export', '--target', 'agents', '--json',
    ]);

    expect(stdoutSpy).toHaveBeenCalled();
    const output = JSON.parse(stdoutSpy.mock.calls[0][0]);
    stdoutSpy.mockRestore();
    expect(output.status).toBe(0);
    expect(output.result.ok).toBe(true);
    expect(output.result.target).toBe('agents');
    expect(output.result.skillsCount).toBe(2);
    expect(output.result.files).toContain('AGENTS.md');
  });
});

describe('skills export --target pack', () => {
  beforeEach(() => {
    // Per-pattern glob: SKILL.md lookup returns absolute paths under the real
    // SKILLS_DIR (so folderRel resolves cleanly); the file sweep returns repo-
    // relative paths as glob(cwd: SKILLS_DIR) would.
    glob.mockImplementation(async (pattern) => {
      if (pattern === '**/SKILL.md') {
        return [
          path.join(SKILLS_DIR, 'sf-deploy', 'SKILL.md'),
          path.join(SKILLS_DIR, 'sfdt-cli', 'SKILL.md'),
        ];
      }
      // Includes an eval seed to prove it's filtered out of manifests/packs.
      return [
        'sf-deploy/SKILL.md',
        'sf-deploy/evals/evals.json',
        'sfdt-cli/SKILL.md',
        'sfdt-cli/references/commands.md',
      ];
    });

    fs.readFile.mockImplementation(async (file) => {
      if (file.includes('sfdt-cli')) {
        return `---\nname: sfdt-cli\ndescription: SFDT CLI usage\n---\nbody`;
      }
      return `---\nname: sf-deploy\ndescription: Deploy metadata\n---\nbody`;
    });
  });

  it('writes a manifest.json and copies each skill folder', async () => {
    await createProgram().parseAsync([
      'node', 'sfdt', 'skills', 'export', '--target', 'pack', '--out', 'out-pack',
    ]);

    expect(process.exitCode).toBeUndefined();

    // Output skills/ tree is emptied before copying so re-exports are reproducible.
    expect(fs.emptyDir).toHaveBeenCalledWith(expect.stringContaining(path.join('out-pack', 'skills')));

    // One copy per skill folder, from SKILLS_DIR/<name> → <out>/skills/<name>
    expect(fs.copy).toHaveBeenCalledTimes(2);
    expect(fs.copy).toHaveBeenCalledWith(
      path.join(SKILLS_DIR, 'sf-deploy'),
      expect.stringContaining(path.join('out-pack', 'skills', 'sf-deploy')),
      expect.objectContaining({ filter: expect.any(Function) }),
    );

    // Eval seeds are excluded from the pack copy
    const filter = fs.copy.mock.calls[0][2].filter;
    expect(filter(path.join(SKILLS_DIR, 'sf-deploy', 'evals', 'evals.json'))).toBe(false);
    expect(filter(path.join(SKILLS_DIR, 'sf-deploy', 'SKILL.md'))).toBe(true);

    expect(fs.writeJson).toHaveBeenCalledTimes(1);
    const [manifestPath, manifest] = fs.writeJson.mock.calls[0];
    expect(manifestPath).toContain(path.join('out-pack', 'manifest.json'));
    expect(manifest.version).toBe(1);
    expect(typeof manifest.generatedAt).toBe('string');
    expect(manifest.skills).toHaveLength(2);
  });

  it('produces npx-skills-compatible manifest entries', async () => {
    await createProgram().parseAsync([
      'node', 'sfdt', 'skills', 'export', '--target', 'pack', '--out', 'out-pack',
    ]);

    const manifest = fs.writeJson.mock.calls[0][1];
    const deploy = manifest.skills.find((s) => s.name === 'sf-deploy');
    expect(deploy).toEqual({
      name: 'sf-deploy',
      path: 'skills/sf-deploy/SKILL.md',
      folderPath: 'skills/sf-deploy',
      category: 'salesforce',
      files: ['SKILL.md'],
      description: 'Deploy metadata',
    });

    const cli = manifest.skills.find((s) => s.name === 'sfdt-cli');
    expect(cli.category).toBe('sfdt');
    // SKILL.md first, then remaining files alphabetically.
    expect(cli.files).toEqual(['SKILL.md', 'references/commands.md']);
  });

  it('orders manifest skills deterministically regardless of glob order', async () => {
    // glob() guarantees no ordering. Unsorted, every export reshuffles the
    // manifest and shows up as a spurious diff in the generated pack repo
    // (scoobydrew83/sfdt-skills), which the release job syncs.
    glob.mockImplementation(async (pattern) => {
      if (pattern === '**/SKILL.md') {
        // Reverse of sorted order — a passing assertion below means we sorted.
        return [
          path.join(SKILLS_DIR, 'sfdt-cli', 'SKILL.md'),
          path.join(SKILLS_DIR, 'sf-deploy', 'SKILL.md'),
        ];
      }
      return ['sf-deploy/SKILL.md', 'sfdt-cli/SKILL.md'];
    });

    await createProgram().parseAsync([
      'node', 'sfdt', 'skills', 'export', '--target', 'pack', '--out', 'out-pack',
    ]);

    const manifest = fs.writeJson.mock.calls[0][1];
    expect(manifest.skills.map((s) => s.name)).toEqual(['sf-deploy', 'sfdt-cli']);
  });

  it('bumps the mirror README "Synced from" footer from package.json', async () => {
    // The pack repo's README footer must track the shipped CLI version — the
    // export owns it so every sync (CI or manual) stays in step (harness H-014).
    fs.readFile.mockImplementation(async (file) => {
      if (String(file).endsWith('README.md')) {
        return '# SFDT Agent Skills\n\nSynced from `@sfdt/cli` v0.0.0.\n';
      }
      return `---\nname: sf-deploy\ndescription: Deploy metadata\n---\nbody`;
    });

    await createProgram().parseAsync([
      'node', 'sfdt', 'skills', 'export', '--target', 'pack', '--out', 'out-pack',
    ]);

    const readmeWrite = fs.writeFile.mock.calls.find(([f]) => String(f).endsWith('README.md'));
    expect(readmeWrite, 'README.md should be rewritten').toBeTruthy();
    const written = readmeWrite[1];
    expect(written).not.toContain('v0.0.0.');
    // Footer now carries the real package.json version — asserted structurally so
    // the test doesn't need bumping on every release.
    expect(written).toMatch(/Synced from `@sfdt\/cli` v\d+\.\d+\.\d+\./);
  });

  it('emits pack results as JSON', async () => {
    const stdoutSpy = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);

    await createProgram().parseAsync([
      'node', 'sfdt', 'skills', 'export', '--target', 'pack', '--out', 'out-pack', '--json',
    ]);

    const output = JSON.parse(stdoutSpy.mock.calls[0][0]);
    stdoutSpy.mockRestore();
    expect(output.status).toBe(0);
    expect(output.result.ok).toBe(true);
    expect(output.result.target).toBe('pack');
    expect(output.result.skillsCount).toBe(2);
    expect(output.result.skills).toContain('sf-deploy');
  });
});
