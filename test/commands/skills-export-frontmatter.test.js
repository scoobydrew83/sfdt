import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import { Command } from 'commander';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as yaml from 'js-yaml';

import { registerSkillsCommand } from '../../src/commands/skills.js';
import { buildToolsets, loadCommandCatalog, renderToolsetSkill } from '../../src/lib/agent-context.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SKILLS_DIR = path.join(ROOT, 'skills');
const SKILLS_ROOTS = { agents: '.agents/skills', claude: '.claude/skills' };

const readFrontmatter = (text) => yaml.load(/^---\n([\s\S]*?)\n---\n/.exec(text)[1]);
const readSkill = (...parts) => readFrontmatter(fs.readFileSync(path.join(...parts, 'SKILL.md'), 'utf-8'));

const bundled = fs
  .readdirSync(SKILLS_DIR, { withFileTypes: true })
  .filter((d) => d.isDirectory())
  .map((d) => d.name)
  .sort();

let tmp;
const out = (target) => path.join(tmp, target);

async function runExport(target, args = []) {
  fs.mkdirSync(out(target), { recursive: true });
  const cwd = vi.spyOn(process, 'cwd').mockReturnValue(out(target));
  const stdout = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
  try {
    const program = new Command();
    program.exitOverride();
    registerSkillsCommand(program);
    await program.parseAsync(['node', 'sfdt', 'skills', 'export', '--target', target, '--json', ...args]);
  } finally {
    stdout.mockRestore();
    cwd.mockRestore();
  }
}

beforeAll(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sfdt-skills-export-'));
  await runExport('agents');
  await runExport('claude');
  await runExport('pack', ['--out', out('pack')]);
});

afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

describe('exported SKILL.md frontmatter', () => {
  it.each(Object.entries(SKILLS_ROOTS))(
    'G14: every SKILL.md that --target %s writes has frontmatter a YAML parser accepts',
    async (target, skillsRoot) => {
      const toolsets = buildToolsets(await loadCommandCatalog());
      const root = path.join(out(target), skillsRoot);
      expect(fs.readdirSync(root).sort()).toEqual([...bundled, ...toolsets.map((t) => t.name)].sort());

      const failures = [];
      for (const name of fs.readdirSync(root).sort()) {
        try {
          const fm = readSkill(root, name);
          expect(fm.name).toBe(name);
          expect(fm.description).toEqual(expect.any(String));
          expect(fm.description.length).toBeGreaterThan(40);
          expect(fm.description.length).toBeLessThanOrEqual(1024);
          const toolset = toolsets.find((t) => t.name === name);
          expect(fm.description).toBe(
            toolset
              ? `${toolset.title} with sfdt from the shell: runs the commands behind the sfdt MCP tools ` +
                  `${toolset.tools.map((t) => t.name).join(', ')} with --json. ` +
                  'Use in an sfdt project when the sfdt MCP server is not connected.'
              : readSkill(SKILLS_DIR, name).description,
          );
        } catch (err) {
          failures.push(`${name}: ${err.message.split('\n')[0]}`);
        }
      }
      expect(failures).toEqual([]);
    },
  );

  it('G14: a toolset description keeps quotes and backslashes, and the 1024 limit counts the value, not its quoting', () => {
    const describeWith = (title) =>
      readFrontmatter(
        renderToolsetSkill({ name: 'sfdt-toolset-x', title, commands: [], tools: [{ name: 'sfdt_x', command: 'x' }] }),
      ).description;
    expect(describeWith('Say "yes": C:\\new # \'1\'')).toMatch(/^Say "yes": C:\\new # '1' with sfdt from the shell: runs/);
    const long = '"'.repeat(2000);
    expect(describeWith(long)).toBe(long.slice(0, 1024));
  });
});

describe('skill descriptions copied out of the frontmatter', () => {
  it('G14: AGENTS.md, llms.txt and the pack manifest hold each bundled description as YAML reads it', () => {
    const agentsMd = fs.readFileSync(path.join(out('agents'), 'AGENTS.md'), 'utf-8').split('\n');
    const llms = fs.readFileSync(path.join(out('agents'), 'llms.txt'), 'utf-8').split('\n');
    const manifest = JSON.parse(fs.readFileSync(path.join(out('pack'), 'manifest.json'), 'utf-8'));

    const wrong = [];
    for (const name of bundled) {
      const { description } = readSkill(SKILLS_DIR, name);
      const file = `.agents/skills/${name}/SKILL.md`;
      if (!agentsMd.includes(`- \`${name}\` (\`${file}\`) — ${description}`)) wrong.push(`AGENTS.md: ${name}`);
      if (!llms.includes(`- [${name}](${file}): ${description}`)) wrong.push(`llms.txt: ${name}`);
      if (manifest.skills.find((s) => s.name === name)?.description !== description) wrong.push(`manifest.json: ${name}`);
    }
    expect(wrong).toEqual([]);
  });
});

describe('removed skills in an export', () => {
  it.each(['agents', 'claude', 'pack'])('V12: --target %s writes neither sf-lwc nor sf-apex-review', (target) => {
    const removed = ['sf-lwc', 'sf-apex-review'];
    const entries = fs.readdirSync(out(target), { recursive: true, withFileTypes: true });
    expect(entries.map((e) => e.name)).toContain('sf-deploy');
    expect(entries.map((e) => e.name).filter((name) => removed.includes(name))).toEqual([]);
    const naming = entries
      .filter((e) => e.isFile())
      .map((e) => path.join(e.parentPath, e.name))
      .filter((f) => removed.some((name) => fs.readFileSync(f, 'utf-8').includes(name)))
      .map((f) => path.relative(out(target), f));
    expect(naming).toEqual([]);
  });
});
