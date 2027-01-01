import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as yaml from 'js-yaml';

import {
  loadCommandCatalog,
  buildToolsets,
  renderToolsetSkill,
  renderAgentsContext,
  renderLlmsTxt,
} from '../../src/lib/agent-context.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const CATALOG = JSON.parse(readFileSync(path.join(ROOT, 'generated', 'commands.json'), 'utf-8'));
const MCP_TOOLS = JSON.parse(readFileSync(path.join(ROOT, 'generated', 'mcp-tools.json'), 'utf-8'));

const frontmatter = (text) => {
  const m = text.match(/^---\n([\s\S]*?)\n---\n/);
  return m && yaml.load(m[1]);
};

describe('agent context from the command catalog', () => {
  it('G14: loads the packaged generated/commands.json', async () => {
    const catalog = await loadCommandCatalog();
    expect(catalog.commands.map((c) => c.id)).toEqual(CATALOG.commands.map((c) => c.id));
  });

  it('G14: groups the MCP tools into one toolset per category, covering every tool a command backs', () => {
    const toolsets = buildToolsets(CATALOG);
    const backed = CATALOG.commands.flatMap((c) => (c.mcpTools || []).map((t) => t.name)).sort();
    expect(toolsets.flatMap((t) => t.tools.map((x) => x.name)).sort()).toEqual(backed);
    const categories = [
      ...new Set(CATALOG.commands.filter((c) => c.mcpTools?.length).map((c) => c.docsCategory)),
    ];
    expect(toolsets.map((t) => t.id).sort()).toEqual(categories.sort());
    for (const t of toolsets) expect(t.name).toBe(`sfdt-toolset-${t.id}`);
    const internal = new Set(['sfdt_logs', 'sfdt_org_list', 'sfdt_get_parked_result']);
    const all = MCP_TOOLS.tools.map((t) => t.name).filter((n) => !internal.has(n));
    expect(all.filter((n) => !backed.includes(n))).toEqual([]);
  });

  it('titles the toolset of a category it does not know by its id', () => {
    const [known, added] = buildToolsets({
      commands: [
        { id: 'later', docsCategory: 'added-later', mcpTools: [{ name: 'sfdt_later' }] },
        { id: 'deploy', docsCategory: 'core', mcpTools: [{ name: 'sfdt_deploy' }] },
      ],
    });
    expect(known.id).toBe('core');
    expect(added).toMatchObject({ id: 'added-later', title: 'added-later' });
  });

  it('G14: each toolset skill has a name and description and drives sfdt --json through the shell', () => {
    for (const toolset of buildToolsets(CATALOG)) {
      const text = renderToolsetSkill(toolset);
      const fm = frontmatter(text);
      expect(fm?.name).toBe(toolset.name);
      expect(fm?.description?.length).toBeGreaterThan(40);
      expect(fm.description.length).toBeLessThanOrEqual(1024);
      expect(text).toContain('"status"');
      for (const cmd of toolset.commands) expect(text).toContain(`## sfdt ${cmd.id}`);
      for (const tool of toolset.tools) expect(text).toContain(`\`${tool.name}\``);
    }
    const byId = Object.fromEntries(buildToolsets(CATALOG).map((t) => [t.id, renderToolsetSkill(t)]));
    expect(byId['org-health']).toContain('sfdt audit mfa --json');
    expect(byId['org-health']).toContain('sfdt data export');
    const section = (id) => byId.core.slice(byId.core.indexOf(`## sfdt ${id}\n`)).split('\n## ')[0];
    expect(section('release')).toContain('```bash\nsfdt release [version] --json\n```');
    expect(section('deploy')).toContain('```bash\nsfdt deploy --json\n```');
    expect(section('rollback')).toContain('```bash\nsfdt rollback --json\n```');
    expect(section('rollback')).not.toMatch(/works with|exit code/);
    expect(byId.core).toMatch(/`sfdt_deploy` \(changes the org or project\)/);
    expect(byId.core).toMatch(/production/i);
  });

  it('G14: the AGENTS.md context lists every visible command and names the ones that change things', () => {
    const text = renderAgentsContext(CATALOG);
    for (const c of CATALOG.commands.filter((x) => !x.hidden)) {
      expect(text).toContain(`| \`sfdt ${c.id}\` |`);
    }
    expect(text).toContain('sfdt ci describe --json');
    for (const id of ['deploy', 'rollback', 'release']) {
      expect(text).toMatch(new RegExp(`\\| \`sfdt ${id}\` \\|[^\\n]*\\| yes \\|`));
    }
    const jsonCell = (id) => text.split('\n').find((l) => l.startsWith(`| \`sfdt ${id}\` |`)).split(' | ').at(-2);
    expect(jsonCell('deploy')).toBe('yes');
    expect(jsonCell('rollback')).toBe('yes');
    expect(jsonCell('release')).toBe('yes');
    expect(jsonCell('init')).toBe('no');
  });

  it('G14: a --json that needs another option is read from the start of its description', () => {
    const entry = (description) => ({
      commands: [
        {
          id: 'ship',
          description: 'Ship it',
          docsCategory: 'core',
          supportsJson: true,
          mutating: true,
          mcpTools: [{ name: 'sfdt_ship', mutating: true }],
          options: [
            { flags: '--fast', name: 'fast' },
            { flags: '--json', name: 'json', description },
          ],
        },
      ],
    });
    const skill = (description) => renderToolsetSkill(buildToolsets(entry(description))[0]);
    expect(skill('With --fast: print one envelope')).toContain('```bash\nsfdt ship --fast --json\n```');
    expect(skill('With --fast: print one envelope')).toContain('`--json` works with `--fast` only.');
    expect(renderAgentsContext(entry('With --fast: print one envelope'))).toContain('| with `--fast` | yes |');
    for (const description of ['Emit structured JSON to stdout', 'Emit JSON (only honoured with --fast)', undefined]) {
      expect(skill(description)).toContain('```bash\nsfdt ship --json\n```');
      expect(skill(description)).not.toMatch(/works with|exit code/);
      expect(renderAgentsContext(entry(description))).toContain('| Ship it | yes | yes |');
    }
  });

  it('G14: llms.txt starts with an H1 and links AGENTS.md, every skill and every toolset skill', () => {
    const toolsets = buildToolsets(CATALOG);
    const skills = [{ name: 'sf-deploy', description: 'Deploy metadata', folder: 'sf-deploy' }];
    const text = renderLlmsTxt({ projectName: 'my-project', skills, toolsets, skillsRoot: '.agents/skills' });
    expect(text.split('\n')[0]).toBe('# my-project');
    expect(text).toContain('[AGENTS.md](AGENTS.md)');
    expect(text).toContain('[sf-deploy](.agents/skills/sf-deploy/SKILL.md): Deploy metadata');
    for (const t of toolsets) expect(text).toContain(`(.agents/skills/${t.name}/SKILL.md)`);
  });
});

describe('command catalog guards', () => {
  it('finds its catalog when the CWD is outside the package', async () => {
    const cwd = vi.spyOn(process, 'cwd').mockReturnValue('/somewhere/else');
    vi.resetModules();
    try {
      const { loadCommandCatalog } = await import('../../src/lib/agent-context.js');
      await expect(loadCommandCatalog()).resolves.toBeTruthy();
    } finally {
      cwd.mockRestore();
    }
  });
});
