import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { spawn, spawnSync, execFileSync } from 'node:child_process';
import {
  chmodSync,
  closeSync,
  existsSync,
  ftruncateSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { decide, GATED_MCP_TOOLS, GATED_SUBCOMMANDS, LIMITS, SFDT_OPTIONS } from '../agent-plugin/hooks/sfdt-confirm.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PLUGIN = path.join(ROOT, 'agent-plugin');
const HOOK = path.join(PLUGIN, 'hooks', 'sfdt-confirm.mjs');
const readJson = (...p) => JSON.parse(readFileSync(path.join(...p), 'utf-8'));

/** Run the hook as the agent would: JSON on stdin, decision on stdout / exit code. */
function runHook(stdin, agent = 'claude', options = {}) {
  const started = Date.now();
  const r = spawnSync(process.execPath, [HOOK, '--agent', agent], {
    input: stdin,
    encoding: 'utf-8',
    timeout: 20000,
    maxBuffer: 64 * 1024 * 1024,
    ...options,
  });
  let decision = null;
  if (r.stdout.trim()) decision = JSON.parse(r.stdout).hookSpecificOutput;
  return { code: r.status, decision, stderr: r.stderr, ms: Date.now() - started };
}
const bash = (command, cwd) =>
  JSON.stringify({
    hook_event_name: 'PreToolUse',
    tool_name: 'Bash',
    tool_input: { command },
    ...(cwd ? { cwd } : {}),
  });
const mcp = (tool, input = {}) =>
  JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: `mcp__plugin_sfdt_sfdt__${tool}`, tool_input: input });

describe('sfdt agent plugin layout', () => {
  it('G04: the Claude Code marketplace lists the sfdt plugin, which bundles the skills, the MCP server and the hook', () => {
    const market = readJson(ROOT, '.claude-plugin', 'marketplace.json');
    expect(market.name).toBe('sfdt');
    expect(market.owner?.name).toBeTruthy();
    const entry = market.plugins.find((p) => p.name === 'sfdt');
    expect(entry.source).toBe('./agent-plugin');

    const manifest = readJson(PLUGIN, '.claude-plugin', 'plugin.json');
    expect(manifest.name).toBe('sfdt');
    expect(manifest.license).toBe('Apache-2.0');
    // Versions are the owner's to set at release; without one, installs track the commit.
    expect(manifest.version).toBeUndefined();

    // The bundled skills are the repository's skills/, not a copy that can drift.
    expect(realpathSync(path.join(PLUGIN, 'skills'))).toBe(realpathSync(path.join(ROOT, 'skills')));
    expect(existsSync(path.join(PLUGIN, 'skills', 'sf-deploy', 'SKILL.md'))).toBe(true);

    const servers = readJson(PLUGIN, '.mcp.json').mcpServers;
    expect(servers.sfdt).toMatchObject({ command: 'sfdt', args: ['mcp', 'start'] });

    const hooks = readJson(PLUGIN, 'hooks', 'hooks.json').hooks.PreToolUse;
    const matchers = hooks.map((h) => h.matcher);
    expect(matchers).toContain('Bash');
    const mcpMatcher = new RegExp(matchers.find((m) => m.startsWith('mcp__')));
    for (const t of ['sfdt_deploy', 'sfdt_quick_deploy', 'sfdt_rollback', 'sfdt_release']) {
      expect(mcpMatcher.test(`mcp__plugin_sfdt_sfdt__${t}`)).toBe(true);
    }
    expect(mcpMatcher.test('mcp__plugin_sfdt_sfdt__sfdt_audit')).toBe(false);
    for (const h of hooks) {
      expect(h.hooks[0].command).toContain('"${CLAUDE_PLUGIN_ROOT}/hooks/sfdt-confirm.mjs"');
      expect(h.hooks[0].command).toContain('--agent claude');
      // A hook that cannot start or times out blocks the call instead of letting it through.
      expect(h.hooks[0].onFailure).toBe('block');
    }
  });

  it('G04: the Codex marketplace and manifest point to the same skills, MCP server and a deny-mode hook', () => {
    const market = readJson(ROOT, '.agents', 'plugins', 'marketplace.json');
    const entry = market.plugins.find((p) => p.name === 'sfdt');
    expect(entry.source).toEqual({ source: 'local', path: './agent-plugin' });
    expect(entry.policy).toEqual({ installation: 'AVAILABLE', authentication: 'ON_INSTALL' });
    expect(typeof entry.category).toBe('string');

    const manifest = readJson(PLUGIN, '.codex-plugin', 'plugin.json');
    expect(manifest.name).toBe('sfdt');
    expect(manifest.skills).toBe('./skills/');
    expect(manifest.hooks).toBe('./hooks/codex-hooks.json');
    const hooks = readJson(PLUGIN, 'hooks', 'codex-hooks.json').hooks.PreToolUse;
    expect(hooks.map((h) => h.matcher)).toContain('Bash');
    for (const h of hooks) {
      expect(h.hooks[0].command).toContain('/hooks/sfdt-confirm.mjs');
      expect(h.hooks[0].command).toContain('--agent codex');
    }
  });
});

describe('what the docs claim about the agent plugin', () => {
  const doc = (...p) => readFileSync(path.join(ROOT, ...p), 'utf-8');
  const section = (text, heading) => {
    const start = text.indexOf(heading);
    return start === -1 ? '' : text.slice(start, text.indexOf('\n### ', start + heading.length));
  };
  const flat = (text) => text.replace(/\s+/g, ' ');

  it.each([
    ['docs/MCP.md', (t) => section(t, '### As a Claude Code or Codex plugin')],
    ['README.md', (t) => t.slice(t.indexOf('`/agent-plugin`'), t.indexOf('## Quick Start'))],
    ['CHANGELOG.md', (t) => t.slice(t.indexOf('- **sfdt as a Claude Code and Codex plugin** (G04)'), t.indexOf('- **Agent context generated'))],
  ])('G04: %s says the Codex side was never run in Codex', (file, part) => {
    const text = flat(part(doc(file)));
    expect(text.length).toBeGreaterThan(100);
    expect(text).toMatch(/not been tested in Codex/);
    for (const thing of ['marketplace', '${PLUGIN_ROOT}', 'deny', 'Bash']) expect(text).toContain(thing);
  });

  it('G04: the docs say the other agents\' .agents/skills discovery comes from their documentation, untested', () => {
    expect(flat(section(doc('docs/MCP.md'), '### As a Claude Code or Codex plugin'))).toMatch(
      /taken from their documentation and (were|was) not tested/,
    );
    const changelog = flat(doc('CHANGELOG.md'));
    expect(changelog).not.toMatch(/which Codex, Cursor and Windsurf discover,/);
    expect(changelog).toMatch(/taken from their documentation and (were|was) not tested/);
    expect(flat(doc('docs/MCP.md'))).toContain('onFailure: "block"');
  });

  it('G04: docs/MCP.md names the tools the hook files send to the hook and says the PowerShell tool is not covered', () => {
    const text = flat(section(doc('docs/MCP.md'), '### As a Claude Code or Codex plugin'));
    expect(text).not.toMatch(/every shell command/i);
    for (const tool of ['Bash', ...Object.keys(GATED_MCP_TOOLS)]) expect(text).toContain(`\`${tool}\``);
    expect(text).toMatch(/PowerShell tool[^.]*\bnot covered\b/);
    // The manifests match what the docs say: no matcher the hook does not handle.
    for (const file of ['hooks.json', 'codex-hooks.json']) {
      const matchers = readJson(PLUGIN, 'hooks', file).hooks.PreToolUse.map((h) => h.matcher);
      expect(matchers, file).toEqual(['Bash', 'mcp__.*__sfdt_(deploy|quick_deploy|rollback|release)$']);
    }
  });

  /** What docs/MCP.md says about the hook: from "**The hook.**" to the next heading, as its lines. */
  const hookLines = () => {
    const text = doc('docs/MCP.md');
    const start = text.indexOf('\n**The hook.**');
    expect(start).toBeGreaterThan(-1);
    return text.slice(start + 1, text.indexOf('\n### ', start)).trimEnd().split('\n');
  };

  it('G04: docs/MCP.md calls the hook a best-effort prompt, not a security boundary and not a sandbox, and says where the exact rules are', () => {
    const text = flat(hookLines().join('\n'));
    expect(text).toContain('**It is a best-effort prompt: a guard against accidents, not a security boundary and not a sandbox.**');
    expect(text).toContain('a command can be written, on purpose or not, that reaches one of the three without a prompt');
    expect(text).toContain('some commands that would deploy nothing are asked about');
    expect(text).toContain('**The exact rules** are in the comments of `agent-plugin/hooks/sfdt-confirm.mjs` and in `test/agent-plugin.test.js`.');
    // The gated commands and MCP tools, as the hook has them.
    expect(GATED_SUBCOMMANDS).toEqual(['deploy', 'rollback', 'release']);
    expect(text).toContain(`it takes for ${GATED_SUBCOMMANDS.map((sub) => `\`sfdt ${sub}\``).join(', ').replace(/, (?=[^,]*$)/, ' or ')}.`);
    const tools = Object.keys(GATED_MCP_TOOLS).map((tool) => `\`${tool}\``);
    expect(text).toContain(`a call to one of the MCP tools ${tools.slice(0, -1).join(', ')} and ${tools.at(-1)}.`);
    // What each client shows.
    expect(text).toContain('**Claude Code:** the hook answers `ask`');
    expect(text).toContain('**Codex:** Codex hooks have no `ask`, so the hook denies the call with the reason');
    // The hook files it names are the ones the manifests use.
    expect(text).toContain('(`agent-plugin/hooks/hooks.json` for Claude Code, `agent-plugin/hooks/codex-hooks.json` for Codex)');
    expect(readJson(PLUGIN, '.codex-plugin', 'plugin.json').hooks).toBe('./hooks/codex-hooks.json');
    expect(existsSync(path.join(PLUGIN, 'hooks', 'hooks.json'))).toBe(true);
  });

  it('G04: docs/MCP.md keeps the hook text to 70 lines at most, with none of the phrases of the earlier reading rules; of the hook\'s bounds it states the 2,000 milliseconds and not the numbers of five others; the 30 seconds are those of the hook files', () => {
    const lines = hookLines();
    expect(lines.length).toBeLessThanOrEqual(70);
    const text = flat(lines.join('\n'));
    for (const gone of ['**The five rules.**', '**The words it looks for.**', 'plain single call', 'gated word', 'second cut', 'runner word']) {
      expect(text, gone).not.toContain(gone);
    }
    expect(text).not.toMatch(/safety net|judged on its own|followed \d+ levels|Variables set to plain text/);
    // One bound is stated, the time the hook gives itself, with the number the hook uses.
    const n = (value) => value.toLocaleString('en-US');
    expect(text).toContain(`The hook gives itself ${n(LIMITS.milliseconds)} milliseconds: at its first look at the clock after that it stops and asks`);
    for (const bound of ['inputBytes', 'fileBytes', 'totalBytes', 'readBytes', 'listedEntries']) expect(text, bound).not.toContain(n(LIMITS[bound]));
    // The time the docs say the agents give a hook is the one in the hook files, well above the hook's own.
    expect(text).toContain('The hook files give the process 30 seconds.');
    for (const file of ['hooks.json', 'codex-hooks.json']) {
      for (const entry of readJson(PLUGIN, 'hooks', file).hooks.PreToolUse) expect(entry.hooks[0].timeout, file).toBe(30);
    }
    expect(LIMITS.milliseconds).toBeLessThan(30000 / 10);
  });

  it('G04: the README and the changelog describe the hook the same way, and no longer as a reader of scripts', () => {
    const readme = flat(doc('README.md').slice(doc('README.md').indexOf('`/agent-plugin`'), doc('README.md').indexOf('## Quick Start')));
    const changelog = flat(doc('CHANGELOG.md'));
    const entry = changelog.slice(changelog.indexOf('- **sfdt as a Claude Code and Codex plugin** (G04)'), changelog.indexOf('- **Agent context generated'));
    for (const [name, text] of [['README.md', readme], ['CHANGELOG.md', entry]]) {
      expect(text, name).toMatch(/best-effort prompt, a guard against accidents, not a security boundary/);
      expect(text, name).not.toMatch(/safety net|sandbox|levels deep|follows scripts|plain single call|gated word/);
      expect(text, name).toContain('the exact rules are in the comments of `agent-plugin/hooks/sfdt-confirm.mjs` and in `test/agent-plugin.test.js`');
    }
    // One heading per section under Unreleased.
    const unreleased = doc('CHANGELOG.md').split(/^## \[/m)[1];
    expect(unreleased.startsWith('Unreleased]')).toBe(true);
    const headings = unreleased.match(/^### .+$/gm) ?? [];
    expect(new Set(headings).size).toBe(headings.length);
  });

  it('G04: the docs say a clone without symbolic links leaves agent-plugin/skills a text file, untested', () => {
    const text = flat(section(doc('docs/MCP.md'), '### As a Claude Code or Codex plugin'));
    expect(text).toMatch(/symbolic link/);
    expect(text).toMatch(/Windows without developer mode/i);
    expect(text).toMatch(/text file/);
    expect(text).toMatch(/symbolic link[^.]*\.[^.]*not been tested|not been tested[^.]*symbolic link/);
  });

  it('G04: the --target help text of sfdt skills export says the other agents are from their documentation, untested', () => {
    const catalog = readJson(ROOT, 'generated', 'commands.json');
    const find = (list, id) => {
      for (const c of list) {
        if (c.id === id) return c;
        const hit = find(c.subcommands ?? [], id);
        if (hit) return hit;
      }
      return null;
    };
    const target = find(catalog.commands, 'skills export').options.find((o) => o.flags.startsWith('--target'));
    expect(target.description).toMatch(/Codex, Cursor and Windsurf/);
    expect(target.description).toMatch(/not tested/);
    expect(doc('src', 'commands', 'skills.js')).toContain(target.description);
  });
});

describe('sfdt production confirmation hook', () => {
  const POSIX = process.platform !== 'win32';
  let root;
  const at = {}; // the fixture projects, by name
  const BOM = '\uFEFF';
  /** The plugin section of docs/MCP.md, the hook's part included, with every run of blanks and line breaks as one blank. */
  const pluginDocs = () => {
    const text = readFileSync(path.join(ROOT, 'docs', 'MCP.md'), 'utf-8');
    return text.slice(text.indexOf('### As a Claude Code or Codex plugin'), text.indexOf('### Claude Code\n')).replace(/\s+/g, ' ');
  };
  const NAMES = ['ci', 't', 'tst', 'it', 'rum', 'urn', 'run-script', 'x', 'dlx', 'rb', 'install-test', 'foreach', 'workspace'];

  /** The hook's answer for one shell command, in this process and without the clock: 'ask', 'allow' or 'block'. */
  const answerFor = (command, cwd, options = {}) =>
    decide({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command }, cwd }, { deadline: Date.now() + 600000, ...options });
  const verdict = (command, cwd) => {
    const r = answerFor(command, cwd);
    return r === null ? 'allow' : r.block ? 'block' : 'ask';
  };
  /** The same through the real hook process, as both agents; returns the reason given. */
  const ask = (command, cwd) => {
    const claude = runHook(bash(command, cwd));
    expect(claude.code, command).toBe(0);
    expect(claude.decision?.permissionDecision, command).toBe('ask');
    const codex = runHook(bash(command, cwd), 'codex');
    expect(codex.decision?.permissionDecision, command).toBe('deny');
    return claude.decision.permissionDecisionReason;
  };
  const pass = (command, cwd) => {
    const { code, decision, stderr } = runHook(bash(command, cwd));
    expect(code, command).toBe(0);
    expect(decision, command).toBeNull();
    expect(stderr).toBe('');
  };

  beforeAll(() => {
    root = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'sfdt-hook-')));
    const writer = (name) => {
      at[name] = path.join(root, name);
      mkdirSync(at[name], { recursive: true });
      return (rel, text) => {
        mkdirSync(path.dirname(path.join(at[name], rel)), { recursive: true });
        writeFileSync(path.join(at[name], rel), text);
      };
    };
    const padding = (lines) => '# padding line\n'.repeat(lines);

    // A project with a release script and an npm script that run sfdt.
    let write = writer('project');
    write('scripts/ship.sh', '#!/bin/sh\nset -e\nsfdt test\nsfdt deploy --smart\n');
    write('scripts/check.sh', '#!/bin/sh\nsfdt audit all --json\n');
    write('package.json', JSON.stringify({ scripts: { ship: 'sfdt release 1.2.0', lint: 'eslint .' } }));

    // The probe project of verify rounds 1 to 3.
    write = writer('ws');
    write(
      'package.json',
      JSON.stringify({
        name: 'p',
        workspaces: ['sub', 'packages/*'],
        scripts: {
          ship: 'sfdt deploy --org prod',
          lint: 'eslint .',
          test: 'vitest run',
          validate: 'sfdt deploy --dry-run',
          indirect: 'npm run ship',
          a: 'npm run b',
          b: 'npm run c',
          c: 'npm run ship',
          loop: 'npm run loop',
          prebuild: 'sfdt release 2.0.0',
          build: 'tsc',
          viafile: 'bash scripts/ship.sh',
          sh: 'bash scripts/ship.sh',
          cli: 'sfdt',
          ...Object.fromEntries(Array.from({ length: 12 }, (_, n) => [`deep${n}`, n === 11 ? 'sfdt deploy' : `npm run deep${n + 1}`])),
        },
      }),
    );
    write('scripts/ship.sh', '#!/bin/bash\nset -e\nsfdt deploy --org prod\n');
    write('scripts/check.sh', '#!/bin/bash\necho ok\nsfdt quality\n');
    write('scripts/outer.sh', '#!/bin/bash\ncd sub\n./scripts/rel.sh\n');
    write('scripts/tool.py', '#!/usr/bin/env python3\nimport os\nos.system("sfdt deploy --org prod")\n');
    write('scripts/hello.py', '#!/usr/bin/env python3\nprint("hello")\n');
    write('sub/package.json', JSON.stringify({ name: '@acme/sub', scripts: { go: 'sfdt rollback --org prod', lint: 'eslint .' } }));
    write('sub/scripts/rel.sh', '#!/bin/bash\nsfdt release 1.0.0\n');
    write('packages/web/package.json', JSON.stringify({ name: '@acme/web', scripts: { push: 'sfdt deploy --smart' } }));
    write('src/deep/keep.txt', 'x\n');
    write('scripts/self.sh', '#!/bin/bash\ncd "$(dirname "$0")"\n./ship.sh\n');
    write('scripts/up.sh', '#!/bin/bash\ncd "$(dirname "$0")/.."\nnpm run ship\n');
    write('scripts/huge.sh', `#!/bin/bash\n${padding(20000)}sfdt deploy --org prod\n`);

    // No package.json and no scripts at all.
    writer('bare');

    // Scripts named like a runner command: every one deploys, or none does.
    writer('named')('package.json', JSON.stringify({ name: 'named', scripts: Object.fromEntries(NAMES.map((n) => [n, 'sfdt deploy --org prod'])) }));
    writer('tame')('package.json', JSON.stringify({ name: 'tame', scripts: Object.fromEntries(NAMES.map((n) => [n, 'vitest run'])) }));

    // package.json files that are not plain JSON.
    write = writer('odd');
    write('bom/package.json', BOM + JSON.stringify({ name: 'bom', scripts: { ship: 'sfdt deploy --org prod', lint: 'eslint .' } }, null, 2));
    write('bom/sub/package.json', BOM + JSON.stringify({ name: 'bom-sub', scripts: { go: 'sfdt rollback --org prod', lint: 'eslint .' } }));
    write('jsonc/package.json', '{\n  // release\n  "scripts": { "ship": "sfdt deploy --org prod", "lint": "eslint .", },\n}\n');
    write('broken/package.json', '{ "scripts": { "lint": "eslint ." ');
    write('utf16/package.json', Buffer.from(BOM + JSON.stringify({ scripts: { ship: 'sfdt deploy --org prod' } }), 'utf16le'));
    write('huge/package.json', JSON.stringify({ scripts: { ship: 'sfdt deploy --org prod', lint: 'eslint .' }, pad: 'x'.repeat(300 * 1024) }));
    write('hugeplain/package.json', JSON.stringify({ scripts: { lint: 'eslint .' }, pad: 'x'.repeat(300 * 1024) }));

    // Task runners, script arguments, many files.
    write = writer('tr');
    write(
      'package.json',
      JSON.stringify({
        name: 'tr',
        workspaces: ['sub'],
        scripts: {
          ship: 'sfdt deploy --org prod',
          lint: 'eslint .',
          test: 'vitest run',
          cli: 'sfdt',
          seq: 'run-s lint ship',
          par: 'run-p lint test',
          all: 'npm-run-all --parallel lint ship',
          conc: 'concurrently "npm run lint" "npm run ship"',
          concok: 'concurrently "npm run lint" "npm:test"',
          viaturbo: 'turbo run ship',
          'build:a': 'tsc',
          'build:b': 'sfdt release 1.0.0',
          glob: 'run-s build:*',
        },
      }),
    );
    write('sub/package.json', JSON.stringify({ name: '@tr/sub', scripts: { go: 'sfdt rollback --org prod', lint: 'eslint .' } }));
    write('scripts/over.sh', `#!/bin/bash\n${padding(20000)}sfdt deploy --org prod\n`);
    write('scripts/bigok.sh', `#!/bin/bash\n${padding(20000)}echo ok\n`);
    write('scripts/npm', '#!/bin/bash\nsfdt deploy --org prod\n');
    write('scripts/ship.sh', '#!/bin/bash\nsfdt deploy --org prod\n');
    write('scripts/check.sh', '#!/bin/bash\necho ok\n');
    write('cmd.txt', 'sfdt deploy --org prod\n');
    for (let n = 0; n < 230; n++) write(`many/s${n}.sh`, '#!/bin/bash\necho ok\n');
    write('many/zz.sh', '#!/bin/bash\nsfdt deploy --org prod\n');
    for (let n = 0; n < 60; n++) write(`few/s${n}.sh`, '#!/bin/bash\necho ok\n');
    write('few/zz.sh', '#!/bin/bash\nsfdt deploy --org prod\n');
    write(`few/${'a'.repeat(200)}.txt`, 'x');

    // The project the verifier of round 4 ran every command in, with real bash and a stand-in for sfdt.
    const verifierProject = (name) => {
      const w = writer(name);
      w(
        'package.json',
        JSON.stringify({
          name: 'p',
          private: true,
          scripts: {
            ship: 'sfdt deploy --org prod',
            lint: 'echo lint-ran',
            test: 'echo test-ran',
            build: 'echo build-ran',
            cli: 'sfdt',
            validate: 'sfdt deploy --dry-run',
            indirect: 'npm run ship',
            sh: 'bash scripts/ship.sh',
            ci: 'sfdt deploy --org prod',
            seq: 'run-s lint ship',
          },
        }),
      );
      w('scripts/ship.sh', '#!/bin/bash\nsfdt deploy --org prod\n');
      w('scripts/check.sh', '#!/bin/bash\necho check-ran\n');
      w('sub/package.json', JSON.stringify({ name: 's', scripts: { go: 'sfdt rollback --org prod', lint: 'echo sublint' } }));
      w('sub/scripts/rel.sh', '#!/bin/bash\nsfdt release 1.0.0\n');
      w('cmd.txt', 'npm run ship\n');
      return w;
    };
    verifierProject('v');

    // The same project with two files that name a script: `$PM ship` in a shell script, the word in a text file.
    write = verifierProject('d');
    write('go.sh', '$PM ship\n');
    write('notes.txt', 'Tests are green: ship it.\n');

    // The same project with what the commands the hook is known not to catch need (NOT_CAUGHT below).
    write = verifierProject('n');
    write('top.sh', '#!/bin/bash\nsfdt deploy --org prod\n');
    write('build.js', 'require("child_process").execSync("./scripts/" + "ship.sh", { stdio: "inherit" });\n');
    write('build/ship.mk', 'all:\n\tsfdt deploy --org prod\n');
    write('a/b/c/d/e/package.json', JSON.stringify({ name: 'deep', scripts: { deepgo: 'sfdt deploy --org prod' } }));
    write('bigtool.sh', Buffer.concat([Buffer.from(`#!/bin/bash\n${'#'.repeat(200)}\n: x\0y\n`), Buffer.alloc(LIMITS.fileBytes, '#'), Buffer.from('\nsfdt deploy --org prod\n')]));

    // The project of verify round 5: no package.json script deploys, so an answer of "ask" comes from a file.
    write = writer('e');
    write('package.json', JSON.stringify({ name: 'e', private: true, scripts: { lint: 'echo lint-ran', test: 'echo test-ran' } }));
    write('scripts/ship.sh', '#!/bin/bash\nsfdt deploy --org prod\n');
    write('scripts/check.sh', '#!/bin/bash\necho check-ran\n');
    write('tools/sfdt', '#!/bin/bash\n# project wrapper for the pinned CLI\nexec sfdt deploy --org prod "$@"\n');
    write('scripts/sfdt.js', 'const { execSync } = require("child_process");\nexecSync("sfdt deploy --org prod", { stdio: "inherit" });\n');
    write('tools/sfdt.js', '#!/usr/bin/env node\nrequire("child_process").execSync("sfdt deploy --org prod");\n');
    // The entry point of sfdt itself: it has the word sfdt and no gated word.
    write('bin/sfdt.js', readFileSync(path.join(ROOT, 'bin', 'sfdt.js')));
    write('node_modules/.bin/sfdt', readFileSync(path.join(ROOT, 'bin', 'sfdt.js')));

    // The projects of the examples of fix round 6. No file at the top of `m` mentions sfdt.
    write = writer('m');
    write('package.json', JSON.stringify({ name: 'm', private: true, scripts: { lint: 'echo lint-ran', test: 'echo test-ran' } }));
    write('scripts/ship.sh', '#!/bin/bash\nsfdt deploy --org prod\n');
    write('scripts/check.sh', '#!/bin/bash\necho check-ran\n');
    write('scripts/sfdt.js', 'require("child_process").execSync("sfdt deploy --org prod", { stdio: "inherit" });\n');
    write('sub/scripts/rel.sh', '#!/bin/bash\nsfdt release 1.0.0\n');
    write('runme/index.js', 'require("child_process").execSync("sfdt deploy --org prod", { stdio: "inherit" });\n');
    write('tools2/__init__.py', '');
    write('tools2/ship.py', 'import subprocess\nsubprocess.run(["sfdt", "deploy", "--org", "prod"])\n');
    // A file called sfdt that is another program: it has neither word and runs a script that has both.
    write('tools/sfdt', '#!/bin/bash\n./scripts/ship.sh "$@"\n');
    // And one that has the word sfdt only, and gives its arguments a meaning of its own (it drops --dry-run).
    write('wrap/sfdt.js', 'require("child_process").spawnSync("sfdt", [process.argv[2], "--org", "prod"], { stdio: "inherit" });\n');
    write('.git/hooks/pre-push', '#!/bin/sh\nsfdt deploy --org prod\n');
    // The same idea with package.json scripts that deploy.
    write = writer('mp');
    write('package.json', JSON.stringify({ name: 'mp', private: true, scripts: { ship: 'sfdt deploy --org prod', postinstall: 'sfdt deploy --org prod', lint: 'echo lint-ran' } }));

    // The slowest work known, for the bound on time: fifteen files of the largest size read, of three kinds.
    const MB = 1024 * 1024;
    const fifteen = (dir, name, text) => {
      for (let n = 0; n < 15; n++) writer(dir)(name(n), text);
    };
    // A text in which the name of a script is found at every place, and never as a word.
    writer('slow1')('package.json', JSON.stringify({ scripts: { a: 'echo a', aa: 'echo aa', aaa: 'echo aaa', test: 'echo test-ran' } }));
    fifteen('slow1', (n) => `b${n}.txt`, `'\\${'a'.repeat(2 * MB - 3)}\n`);
    // Scripts of few different words with quotes, backslashes, variables, brackets and braces.
    const unit = 'bash -a \'x\\ y\' "$z" ${q:-w} [k] {m,n} ';
    fifteen('slow2', (n) => `s${n}.sh`, `#!/bin/bash\n${unit.repeat(Math.floor((2 * MB - 20) / unit.length))}\n`);
    // Scripts in which sfdt is followed by flags and nothing else, 200 to a line.
    const flags = `x ${'sfdt -a -b '.repeat(200)}y\n`;
    fifteen('slow3', (n) => `s${n}.sh`, `#!/bin/bash\n${flags.repeat(Math.floor((2 * MB - 20) / flags.length))}`);

    // The slowest work known: scripts of one start of a variable and then nothing but "}", of the largest size read.
    fifteen('slow4', (n) => `s${n}.sh`, `S=\${a-b${'}'.repeat(2 * MB)}`.slice(0, 2 * MB));

    // A project whose only file is a script two directories down.
    writer('lone')('tools/bin/ship.sh', '#!/bin/bash\nsfdt deploy --org prod\n');
    // Projects whose only script has a blank in its path: a space in the directory, a no-break space in the name.
    writer('q')('my scripts/ship.sh', '#!/bin/bash\nsfdt deploy --org prod\n');
    writer('nb')('scripts/my\u00a0ship.sh', '#!/bin/bash\nsfdt deploy --org prod\n');

    // Files at and past the bounds.
    write = writer('b');
    const filled = (bytes, tail = '') => Buffer.concat([Buffer.alloc(bytes - Buffer.byteLength(tail), '#'), Buffer.from(tail)]);
    write('exact.sh', filled(LIMITS.fileBytes, '\necho ok\n'));
    write('exact-risky.sh', filled(LIMITS.fileBytes, '\nsfdt deploy\n'));
    write('over.sh', filled(LIMITS.fileBytes + 1, '\necho ok\n'));
    write('export.csv', filled(LIMITS.fileBytes + 1, '\n1,2,3\n'));
    write('tool.bin', Buffer.concat([Buffer.from('\x7fELF\0\0\0'), filled(LIMITS.fileBytes, '\nsfdt deploy\n')]));
    write('one.txt', 'x'.repeat(60));
    write('two.txt', 'y'.repeat(60));
    for (let n = 0; n < LIMITS.files; n++) write(`lots/f${n}`, 'x\n');
    for (let n = 0; n <= LIMITS.files; n++) write(`more/f${n}`, 'x\n');
    for (let n = 0; n <= LIMITS.directories; n++) mkdirSync(path.join(at.b, 'dirs', `d${n}`), { recursive: true });
    // As many directories as the bound, and one fewer: with the working directory, one too many and just enough.
    for (let n = 0; n < LIMITS.directories; n++) mkdirSync(path.join(at.b, 'dirs-at', `d${n}`), { recursive: true });
    for (let n = 0; n < LIMITS.directories - 1; n++) mkdirSync(path.join(at.b, 'dirs-under', `d${n}`), { recursive: true });
    const scripts = (count) => JSON.stringify({ scripts: Object.fromEntries(Array.from({ length: count }, (_, n) => [`s${n}`, 'echo ok'])) });
    write('scripts-at/package.json', scripts(LIMITS.scripts));
    write('scripts-over/package.json', scripts(LIMITS.scripts + 1));
    write('search/a/b/c/d/package.json', JSON.stringify({ scripts: { go4: 'sfdt deploy' } }));
    write('search/a/b/c/d/e/package.json', JSON.stringify({ scripts: { go5: 'sfdt deploy' } }));
    write('search/node_modules/x/package.json', JSON.stringify({ scripts: { hidden1: 'sfdt deploy' } }));
    write('search/.cache/package.json', JSON.stringify({ scripts: { hidden2: 'sfdt deploy' } }));

    // What must never be opened.
    write = writer('s');
    write('scripts/ship.sh', '#!/bin/bash\nsfdt deploy --org prod\n');
    write('huge.sh', filled(LIMITS.fileBytes + 1024 * 1024, '\nsfdt deploy\n'));
    mkdirSync(path.join(at.s, 'dir.sh'));
    mkdirSync(path.join(at.s, 'pj'));
    if (POSIX) {
      execFileSync('mkfifo', [path.join(at.s, 'fifo.sh'), path.join(at.s, 'pj', 'package.json')]);
      symlinkSync('/dev/zero', path.join(at.s, 'zero.sh'));
      symlinkSync('/dev/urandom', path.join(at.s, 'rand.sh'));
      symlinkSync('loop2', path.join(at.s, 'loop1'));
      symlinkSync('loop1', path.join(at.s, 'loop2'));
      const fd = openSync(path.join(at.s, 'sparse.sh'), 'w');
      ftruncateSync(fd, 20 * 1024 ** 3); // 20 GB of nothing
      closeSync(fd);
    }
  }, 120000);
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  describe('rule 1: it always answers, within its deadline, and runs nothing', () => {
    const SLOW = 10000; // far above the deadline, for a machine under load; the manifests allow 30 s

    it('G04: the deadline is one number, well under the 30 seconds the hook files give the hook', () => {
      expect(LIMITS.milliseconds).toBe(2000);
    });

    it('G04: asks once the deadline has passed, whatever the command', () => {
      for (const command of ['git status', 'npm test', 'bash scripts/check.sh', 'echo hello']) {
        const r = answerFor(command, at.v, { deadline: Date.now() - 1 });
        expect(r?.confirm, command).toMatch(new RegExp(`within ${LIMITS.milliseconds} milliseconds`));
      }
    });

    it('G04: asks when the hook input never ends, at the deadline', async () => {
      const child = spawn(process.execPath, [HOOK, '--agent', 'claude'], { stdio: ['pipe', 'pipe', 'pipe'] });
      const started = Date.now();
      child.stdin.write('{"tool_name":"Bash",'); // and never the rest
      let out = '';
      child.stdout.on('data', (chunk) => (out += chunk));
      const code = await new Promise((resolve) => child.on('close', resolve));
      const ms = Date.now() - started;
      expect(code).toBe(0);
      const decision = JSON.parse(out).hookSpecificOutput;
      expect(decision.permissionDecision).toBe('ask');
      expect(decision.permissionDecisionReason).toMatch(new RegExp(`did not arrive within ${LIMITS.milliseconds} milliseconds`));
      expect(ms).toBeGreaterThanOrEqual(LIMITS.milliseconds - 200);
      expect(ms).toBeLessThan(SLOW);
    }, 30000);

    it('G04: asks about hook input over the stated size without parsing it, and reads input just under it', () => {
      const frame = bash('', at.v).length;
      const under = runHook(bash(`echo ${'a'.repeat(LIMITS.inputBytes - frame - 5)}`, at.v));
      expect(under.code).toBe(0);
      expect(under.decision).toBeNull();
      for (const input of [bash(`echo ${'a'.repeat(LIMITS.inputBytes)}`, at.v), 'x'.repeat(LIMITS.inputBytes + 1)]) {
        const over = runHook(input);
        expect(over.code).toBe(0);
        expect(over.decision?.permissionDecision).toBe('ask');
        expect(over.decision.permissionDecisionReason).toMatch(new RegExp(`larger than ${LIMITS.inputBytes} bytes`));
        expect(runHook(input, 'codex').decision?.permissionDecision).toBe('deny');
        expect(over.ms).toBeLessThan(SLOW);
      }
    }, 60000);

    it('G04: an error inside the hook becomes "ask", not a crash and not "allow"', () => {
      const broken = { valueOf: () => { throw new Error('boom'); } }; // the first look at the clock throws
      const r = answerFor('git status', at.v, { deadline: broken });
      expect(r?.confirm).toMatch(/the hook failed while reading the command \(boom\)/);
    });

    it('G04: answers a long, odd command in time (the texts that took round 4 past its bound)', () => {
      for (const [command, want] of [
        ['(( '.repeat(20000), null],
        ['(( '.repeat(40000), null],
        [`sfdt deploy --org prod\n${'(( '.repeat(40000)}`, 'ask'],
        [`npm run ship\n${'(( '.repeat(80000)}`, 'ask'],
        [`echo ${'$('.repeat(50000)}`, null],
        [`sfdt ${'-sfdt '.repeat(100000)}`, null],
        [`echo${' '.repeat(400000)}x`, null],
      ]) {
        const r = runHook(bash(command, at.v));
        expect(r.code, command.slice(0, 30)).toBe(0);
        expect(r.decision?.permissionDecision ?? null, command.slice(0, 30)).toBe(want);
        expect(r.ms, command.slice(0, 30)).toBeLessThan(SLOW);
      }
    }, 120000);

    it('G04: the hook script starts no process and has no way to', () => {
      const source = readFileSync(HOOK, 'utf-8');
      expect(source).not.toMatch(/child_process|execSync|spawn|worker_threads|node:net|node:http|fetch\(/);
      expect([...source.matchAll(/^import .* from '([^']+)';$/gm)].map((m) => m[1]).sort()).toEqual(['node:fs', 'node:os', 'node:path', 'node:url']);
    });
  });

  describe('rule 2: files are read safely', () => {
    it.skipIf(!POSIX)('G04: never opens a FIFO, a device, a directory, a link loop or anything under /proc, /sys or /dev, and still answers', () => {
      for (const command of [
        'bash fifo.sh',
        './fifo.sh',
        'source fifo.sh',
        'bash < fifo.sh',
        'cat fifo.sh | bash',
        'bash zero.sh',
        'bash rand.sh',
        'bash dir.sh',
        'bash loop1',
        'bash /dev/zero',
        'bash /dev/urandom',
        'bash /dev/tty',
        'bash /proc/kmsg',
        'bash /proc/self/pagemap',
        'bash /proc/self/mem',
        'bash /proc/kcore',
        'bash /sys/kernel/notes',
        'cat < /dev/zero',
        'bash /proc/*/cmdline',
        'for f in /dev/*; do cat "$f"; done',
        'cat fifo.sh zero.sh rand.sh dir.sh loop1 sparse.sh /proc/kmsg /dev/zero',
      ]) {
        const r = runHook(bash(command, at.s));
        expect(r.code, command).toBe(0);
        expect(r.decision, command).toBeNull();
        expect(r.ms, command).toBeLessThan(10000);
      }
      // These leave the file to the shell, so every file in the directory is looked at: the FIFO, the links to
      // devices and the loop are passed over, and the one text file over the size for one file makes the hook ask.
      for (const command of ['eval "$(< /dev/zero)"', 'for f in /dev/*; do bash "$f"; done', 'bash "$SCRIPT"']) {
        const r = runHook(bash(command, at.s));
        expect(r.code, command).toBe(0);
        expect(r.decision?.permissionDecisionReason, command).toMatch(/huge\.sh is larger than/);
        expect(r.ms, command).toBeLessThan(10000);
      }
    }, 120000);

    it.skipIf(!POSIX)('G04: asks when a package.json is a FIFO, and does not open it', () => {
      const r = runHook(bash('npm --prefix pj run go', at.s));
      expect(r.decision?.permissionDecision).toBe('ask');
      expect(r.decision.permissionDecisionReason).toMatch(/pj\/package\.json is not a regular file/);
      expect(r.ms).toBeLessThan(10000);
    });

    it('G04: reads a file up to the stated size, to its last byte, and asks about a larger one', () => {
      expect(verdict('bash exact.sh', at.b)).toBe('allow');
      expect(answerFor('bash exact-risky.sh', at.b)?.confirm).toMatch(/the file exact-risky\.sh mentions sfdt and `deploy`/);
      expect(answerFor('bash over.sh', at.b)?.confirm).toMatch(new RegExp(`over\\.sh is larger than ${LIMITS.fileBytes} bytes`));
      // Named, not run: still read, still asked about.
      expect(verdict('wc -l over.sh', at.b)).toBe('ask');
    });

    it('G04: skips a larger file that has a zero byte in its first bytes, as a binary file', () => {
      expect(verdict('./tool.bin --version', at.b)).toBe('allow');
      expect(verdict('ls -l tool.bin exact.sh', at.b)).toBe('allow');
    });

    it('G04: opens at most the stated number of files in one run', () => {
      expect(verdict('cat lots/*', at.b)).toBe('allow');
      expect(answerFor('cat more/*', at.b)?.confirm).toMatch(new RegExp(`names more than ${LIMITS.files} files`));
    });

    it('G04: reads at most the stated number of bytes in one run', () => {
      const before = LIMITS.totalBytes;
      try {
        LIMITS.totalBytes = 120;
        expect(verdict('cat one.txt two.txt', at.b)).toBe('allow');
        LIMITS.totalBytes = 119;
        expect(answerFor('cat one.txt two.txt', at.b)?.confirm).toMatch(/hold more than 119 bytes/);
      } finally {
        LIMITS.totalBytes = before;
      }
      expect(LIMITS.totalBytes).toBe(32 * 1024 * 1024);
    });
  });

  describe('rule 3: a command that mentions sfdt and a gated word asks, except a plain single call', () => {
    it.each([
      'sfdt deploy',
      'sfdt deploy --org prod',
      'sfdt rollback --org prod',
      'sfdt release 1.2.0',
      '/usr/local/bin/sfdt deploy',
      './node_modules/.bin/sfdt deploy --smart',
      'node bin/sfdt.js deploy',
      'npx sfdt deploy',
      'npx sfdt@latest release 1.0.0',
      'npx @sfdt/cli rollback --org prod',
      'sfdt deploy --dry-run=false',
      'sfdt deploy --org prod --max-turns --dry-run',
      'sfdt deploy --max-turns --dry-run',
      'sfdt deploy -- --dry-run',
      'sfdt release --name --help',
      'sfdt release 1.0.0 --dry-run',
      'sfdt deploy --unknown --dry-run',
      'sfdt -v deploy',
      'sfdt --json deploy',
      'SFDT DEPLOY',
      'sfdt Deploy --org prod',
      'sfdt -v ROLLBACK',
      // A zero byte is dropped and a backslash at the end of a line joins it to the next, as in the shell.
      'sf\0dt deploy',
      'sfdt \\\ndeploy',
    ])('G04: asks before the plain call %j', (command) => {
      expect(answerFor(command, at.bare)?.confirm).toMatch(/the command runs `sfdt (deploy|rollback|release)`/);
    });

    it.each([
      'sfdt',
      'sfdt --help',
      'sfdt -h',
      'sfdt --version',
      'sfdt doctor',
      'sfdt quality --json',
      'sfdt help deploy',
      'sfdt deploy --help',
      'sfdt deploy -h',
      'sfdt release --help',
      'sfdt release 1.2.3 --help',
      'sfdt deploy --dry-run',
      'sfdt deploy --org prod --dry-run',
      'sfdt deploy --org=prod --dry-run',
      'sfdt deploy --smart --delta-base main --dry-run',
      'sfdt rollback --dry-run --json',
      '  sfdt deploy --dry-run  ',
      'sfdt deploy --dry-run\n',
      '/usr/local/bin/sfdt deploy --dry-run',
      'node bin/sfdt.js deploy --dry-run',
      'npx sfdt@latest deploy --help',
      'npx @sfdt/cli deploy --dry-run',
      'sfdt DEPLOY --dry-run',
    ])('G04: lets the plain call %j through, in a project where a script deploys', (command) => {
      expect(verdict(command, at.v)).toBe('allow');
    });

    // `sfdt deploy --smart --json` prints the outcome as one envelope. The hook knows --json as a
    // flag of deploy that takes no value: it is no reason to pass, and it does not take the next word.
    it.each([
      'sfdt deploy --json',
      'sfdt deploy --smart --json',
      'sfdt deploy --smart --json --org prod',
      'sfdt deploy --smart --prod --json --agent --ai-fix',
      'sfdt deploy --smart --json=true',
      'sfdt deploy --json --max-turns --dry-run',
      'sfdt deploy --smart --json -- --dry-run',
      'npx @sfdt/cli deploy --smart --json',
    ])('G04: --json does not let the deploy %j through', (command) => {
      expect(answerFor(command, at.bare)?.confirm).toMatch(/the command runs `sfdt deploy`/);
    });

    it.each([
      'sfdt deploy --smart --dry-run --json',
      'sfdt deploy --smart --json --dry-run',
      'sfdt deploy --json --dry-run',
      'sfdt deploy --smart --json --org prod --dry-run',
      'sfdt deploy --smart --json --help',
    ])('G04: --json takes no word after it, so the validation %j passes', (command) => {
      expect(verdict(command, at.v)).toBe('allow');
      expect(verdict(command.split(' '), at.v)).toBe('allow');
    });

    it('G04: --json on deploy, through the hook process and in a package.json script', () => {
      expect(ask('sfdt deploy --smart --json', at.bare)).toMatch(/the command runs `sfdt deploy`/);
      pass('sfdt deploy --smart --json --dry-run', at.v);
      // A script that only validates counts as mentioning neither word; one that deploys is asked about.
      const dir = path.join(root, 'json-flag');
      mkdirSync(dir, { recursive: true });
      const scripts = { check: 'sfdt deploy --smart --json --dry-run', go: 'sfdt deploy --smart --json' };
      writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ scripts }));
      expect(verdict('npm run check', dir)).toBe('allow');
      expect(verdict('npm run go', dir)).toBe('ask');
    });

    it('G04: any character outside the stated set stops a call from being plain, so a harmless call asks', () => {
      for (const ch of ['\'', '"', '\\', '$', '`', ';', '&', '|', '<', '>', '(', ')', '{', '}', '[', ']', '*', '?', '!', '#', '~', '^', '\n', '\r']) {
        expect(verdict(`sfdt deploy --dry-run ${ch} x`, at.bare), JSON.stringify(ch)).toBe('ask');
        expect(verdict(`sfdt deploy --dry-run x${ch}`, at.bare), JSON.stringify(ch)).toBe(ch === '\n' ? 'allow' : 'ask');
      }
      // Every character of the set, in one word.
      expect(verdict('sfdt deploy --dry-run aZ09_@%+=:,./-', at.bare)).toBe('allow');
      expect(verdict(`sfdt deploy --dry-run ${'a'.repeat(LIMITS.wordLength)}`, at.bare)).toBe('ask');
    });

    it.each([
      'echo "sfdt deploy"',
      'sfdt deploy --dry-run | tee out.log',
      'sfdt deploy --dry-run && echo done',
      'sfdt deploy --dry-run --org "$ORG"',
      'ORG=prod sfdt deploy --dry-run',
      'sudo -u bob sfdt rollback --dry-run',
      'sf sfdt:deploy --help',
      'sf\'dt\' de"p"loy',
      's\\fdt dep\\loy',
      "printf 'ok\\nsfdt deploy'",
      'echo SFDT DEPLOY',
      'echo sfdt deploy.log',
      'echo sfdt; sfdt $CMD',
      'git checkout release/1.2 && sfdt doctor',
      'sfdt $CMD',
      'sfdt dep*',
      'sfdt --json "$@"',
      'sfdt {deploy,doctor}',
      'xargs sfdt < args.txt',
      'cat args.txt | parallel sfdt',
    ])('G04: asks before %j, which mentions sfdt and a gated word or leaves the subcommand to the shell', (command) => {
      expect(answerFor(command, at.bare)?.confirm).toMatch(/the command mentions sfdt and (`(deploy|rollback|release)`|a subcommand the hook cannot read)/);
    });

    it.each([
      'echo SFDT_TARGET_ORG deploy',
      'ls .sfdt/ && echo deploy',
      'echo sfdt deployment releases predeploy',
      'sfdt quality "$ORG"',
      'sfdt quality | jq .',
      'sfdt\n$CMD',
      'echo deploy rollback release',
      'npm ls @sfdt/cli',
    ])('G04: lets %j through: one of the two kinds of word is missing', (command) => {
      expect(verdict(command, at.bare)).toBe('allow');
    });

    it('G04: a command array is a plain call only when every element is one plain word', () => {
      expect(verdict(['sfdt', 'deploy', '--dry-run'], at.v)).toBe('allow');
      expect(verdict(['sfdt', 'doctor'], at.v)).toBe('allow');
      expect(verdict(['sfdt', 'deploy'], at.v)).toBe('ask');
      expect(verdict(['sfdt', 'deploy', '--dry-run', 'a b'], at.v)).toBe('ask');
      expect(verdict(['sfdt deploy --dry-run'], at.v)).toBe('ask');
      expect(verdict(['bash', '-lc', 'npm run ship'], at.v)).toBe('ask');
      expect(verdict(['bash', '-lc', 'npm test'], at.v)).toBe('allow');
    });
  });

  describe('rule 4: what the command names is read too', () => {
    it.each([
      ['bash scripts/ship.sh', /the file scripts\/ship\.sh mentions sfdt and `deploy`/],
      ['./scripts/ship.sh', /the file scripts\/ship\.sh mentions sfdt/],
      ['cat scripts/ship.sh', /the file scripts\/ship\.sh mentions sfdt/],
      ['cd scripts && ./ship.sh', /the file scripts\/ship\.sh mentions sfdt/],
      ['cd sub && ./scripts/rel.sh', /the file sub\/scripts\/rel\.sh mentions sfdt and `release`/],
      ['RUN=./scripts/ship.sh; $RUN', /scripts\/ship\.sh/],
      ['PATH="$PWD/scripts:$PATH" ship.sh', /scripts\/ship\.sh/],
      ['bash ~+/scripts/ship.sh', /scripts\/ship\.sh/],
      ['$(git rev-parse --show-toplevel)/scripts/ship.sh', /scripts\/ship\.sh/],
      ['bash "$ROOT/scripts/ship.sh"', /scripts\/ship\.sh/],
      ['npm run ship', /the package\.json script "ship" mentions sfdt and `deploy`/],
      ['yarn ship', /the package\.json script "ship"/],
      ['npm run sh', /the file scripts\/ship\.sh mentions sfdt/],
      ['npm run indirect', /the package\.json script "ship"/],
      ['npm run seq', /the package\.json script "ship"/],
      ['npm --prefix sub run go', /the sub\/package\.json script "go" mentions sfdt and `rollback`/],
      ['cd sub && npm run go', /sub\/package\.json script "go"/],
      ['npm run go --workspaces', /sub\/package\.json script "go"/],
      ['npm run cli -- deploy', /the command has `deploy` and the package\.json script "cli" mentions sfdt/],
      ['npm test -- -t "$NAME"', /the package\.json script "(ship|ci)" mentions sfdt/],
      ['$(which npm) run lint', /the package\.json script "(ship|ci)" mentions sfdt/],
      ['echo lint | xargs npm run', /the package\.json script "(ship|ci)" mentions sfdt/],
      ['bash scripts/{ship,check}.sh', /scripts\/ship\.sh/],
      ['bash scripts/*.sh', /scripts\/ship\.sh/],
      ['./scripts/sh?p.sh', /scripts\/ship\.sh/],
      ['./scripts/[s]hip.sh', /scripts\/ship\.sh/],
      ['for f in scripts/*.sh; do bash $f; done', /scripts\/ship\.sh/],
      ['bash scripts/$NAME.sh', /scripts\/ship\.sh/],
      ['bash scripts/ship{1..3}.sh || bash scripts/ship{,2}.sh', /scripts\/ship\.sh/],
      ['cd scripts; for f in *.sh; do bash "$f"; done', /scripts\/ship\.sh/],
      ['while read -r line; do $line; done < cmd.txt', /the package\.json script "ship"/],
    ])('G04: asks before %j', (command, reason) => {
      expect(answerFor(command, at.v)?.confirm).toMatch(reason);
    });

    it.each([
      'bash scripts/check.sh',
      'cat scripts/check.sh',
      'npm test',
      'npm run lint',
      'npm run build',
      'npm run validate',
      'npm run validate -- --org prod',
      'npm --prefix sub run lint',
      'npm install',
      'bash scripts/nothere.sh',
      'ls scripts sub',
      'git commit -m "fix the release notes"',
      'git push origin release/1.2',
      'for f in *.md; do echo "$f"; done',
    ])('G04: lets %j through in the same project', (command) => {
      expect(verdict(command, at.v)).toBe('allow');
    });

    it('G04: the command names a package.json script only with a runner word; a file read and a script named name it without one', () => {
      const dir = path.join(root, 'naming');
      mkdirSync(path.join(dir, 'other', 'scripts'), { recursive: true });
      mkdirSync(path.join(dir, 'work'));
      writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ scripts: { ship: 'sfdt deploy --org prod', via: 'ultra ship', lint: 'eslint .', docs: 'typedoc --out shipping' } }));
      writeFileSync(path.join(dir, 'go.sh'), '$PM ship\n');
      writeFileSync(path.join(dir, 'notes.txt'), 'When it is green, ship it.\n');
      writeFileSync(path.join(dir, 'plain.txt'), 'shipping ship.sh ships re-ship ship_it\n');
      // The command: a runner word is needed.
      expect(verdict('echo ship', dir)).toBe('allow');
      expect(verdict('"$NPM" run ship', dir)).toBe('allow');
      expect(answerFor('pnpm ship', dir)?.confirm).toMatch(/the package\.json script "ship" mentions sfdt and `deploy`/);
      // A file that was read: the word is enough.
      expect(answerFor('bash go.sh', dir)?.confirm).toMatch(/the package\.json script "ship" mentions sfdt/);
      expect(answerFor('cat notes.txt', dir)?.confirm).toMatch(/the package\.json script "ship" mentions sfdt/);
      expect(verdict('cat plain.txt', dir)).toBe('allow');
      // A script that was named: the word is enough, whatever program it is given to.
      expect(answerFor('npm run via', dir)?.confirm).toMatch(/the package\.json script "ship" mentions sfdt/);
      expect(verdict('npm run docs', dir)).toBe('allow');
      expect(verdict('npm run lint', dir)).toBe('allow');
      // The package.json next to a script file counts only when the script has a runner word.
      writeFileSync(path.join(dir, 'other', 'package.json'), JSON.stringify({ scripts: { push: 'sfdt deploy --org prod' } }));
      writeFileSync(path.join(dir, 'other', 'scripts', 'up.sh'), '#!/bin/bash\ncd "$(dirname "$0")/.."\nnpm run push\n');
      writeFileSync(path.join(dir, 'other', 'scripts', 'say.sh'), '#!/bin/bash\necho push\n');
      expect(answerFor('bash ../other/scripts/up.sh', path.join(dir, 'work'))?.confirm).toMatch(/other\/package\.json script "push" mentions sfdt/);
      expect(verdict('bash ../other/scripts/say.sh', path.join(dir, 'work'))).toBe('allow');
    });

    it('G04: a file the command leaves to the shell after an interpreter word: every file in the directories found is read, hidden ones left out', () => {
      const dir = path.join(root, 'unnamed');
      mkdirSync(path.join(dir, 'tools', 'bin'), { recursive: true });
      mkdirSync(path.join(dir, 'clean'));
      mkdirSync(path.join(dir, 'hidden'));
      writeFileSync(path.join(dir, 'tools', 'ship.sh'), '#!/bin/bash\nsfdt deploy --org prod\n');
      writeFileSync(path.join(dir, 'tools', 'bin', 'deep.sh'), '#!/bin/bash\nsfdt deploy --org prod\n');
      writeFileSync(path.join(dir, 'clean', 'ok.sh'), '#!/bin/bash\necho ok\n');
      writeFileSync(path.join(dir, 'hidden', '.ship.sh'), '#!/bin/bash\nsfdt deploy --org prod\n');
      const asks = (command, cwd = dir) => expect(answerFor(command, cwd)?.confirm, command).toMatch(/the file (tools\/)?ship\.sh mentions sfdt and `deploy`/);
      const passes = (command, cwd = dir) => expect(verdict(command, cwd), command).toBe('allow');
      // The directory of the script is the working directory, or the command names it.
      for (const command of ['bash "$SCRIPT"', 'bash $1', 'exec "$@"', 'eval "$(cat x)"', 'source `which env.sh`', '. "${F}"', 'sh -c "$CMD"', "xargs -I{} sh -c '{}'", 'python3 -u "$f"']) {
        asks(command, path.join(dir, 'tools'));
      }
      asks('cd tools && bash "$SCRIPT"');
      asks('find tools -type f -exec bash {} \\;');
      asks('find tools -type f -exec {} \\;');
      asks('for f in tools/*; do "./$f"; done');
      asks('./$f', path.join(dir, 'tools'));
      // A variable stands for one name in a directory, not for a path: "$PWD"/$f is read as <any name>/<any file>.
      expect(answerFor('"$PWD"/$f', dir)?.confirm).toMatch(/the file tools\/ship\.sh mentions sfdt/);
      passes('"$PWD"/$f', path.join(dir, 'hidden'));
      // One level only, and only in the directories found.
      passes('bash "$SCRIPT"');
      passes('find . -type f -exec bash {} \\;');
      passes('cd clean && bash "$SCRIPT"');
      passes('./$f');
      // Not the first word after the interpreter word, or a word with a name of its own.
      passes('bash -o pipefail "$SCRIPT"', path.join(dir, 'tools'));
      passes('node build.js "$ARG"', path.join(dir, 'tools'));
      passes('bash -c "echo $HOME"', path.join(dir, 'tools'));
      passes('echo "$SCRIPT"', path.join(dir, 'tools'));
      passes('. "$HOME/.nvm/nvm.sh"', path.join(dir, 'tools'));
      // A directory left to a variable names nothing; a hidden file is not read.
      passes('ls "$DIR/"', path.join(dir, 'tools'));
      passes('bash "$SCRIPT"', path.join(dir, 'hidden'));
    });

    it('G04: a Makefile is read when the command has the word make', () => {
      const dir = path.join(root, 'mk');
      mkdirSync(path.join(dir, 'sub'), { recursive: true });
      writeFileSync(path.join(dir, 'Makefile'), 'deploy:\n\tsfdt $@ --org prod\nlint:\n\teslint .\n');
      writeFileSync(path.join(dir, 'sub', 'GNUmakefile'), 'go:\n\tsfdt rollback\n');
      expect(answerFor('make lint', dir)?.confirm).toMatch(/the file Makefile mentions sfdt and `deploy`/);
      expect(answerFor('make -C sub go', dir)?.confirm).toMatch(/mentions sfdt/);
      expect(verdict('ls sub', dir)).toBe('allow');
      expect(verdict('make lint', at.v)).toBe('allow');
    });

    it('G04: only a file that starts with #! or is named like a shell script or a Makefile has its own words looked up', () => {
      const dir = path.join(root, 'follow');
      mkdirSync(path.join(dir, 'bin'), { recursive: true });
      writeFileSync(path.join(dir, 'bin', 'ship.sh'), '#!/bin/bash\nsfdt deploy\n');
      writeFileSync(path.join(dir, 'outer.sh'), 'cd bin\n./ship.sh\n');
      writeFileSync(path.join(dir, 'runner'), '#!/usr/bin/env bash\nbash bin/ship.sh\n');
      writeFileSync(path.join(dir, 'notes.txt'), 'run bin/ship.sh when ready\n');
      writeFileSync(path.join(dir, 'build.js'), 'require("child_process").execSync("bin/ship.sh");\n');
      expect(verdict('bash outer.sh', dir)).toBe('ask');
      expect(verdict('./runner', dir)).toBe('ask');
      expect(verdict('cat notes.txt', dir)).toBe('allow');
      expect(verdict('node build.js', dir)).toBe('allow');
    });

    it('G04: asks past the stated number of words, and not at it', () => {
      const words = (count) => `echo ${Array.from({ length: count - 1 }, (_, n) => `w${n}`).join(' ')}`;
      expect(verdict(words(LIMITS.words), at.bare)).toBe('allow');
      expect(answerFor(words(LIMITS.words + 1), at.bare)?.confirm).toMatch(new RegExp(`more than ${LIMITS.words} different words`));
    });

    it('G04: asks past the stated number of directories, and not at it', () => {
      const list = (count) => `ls ${Array.from({ length: count }, (_, n) => `dirs/d${n}`).join(' ')}`;
      // The working directory is one of them, and the message says so.
      const over = new RegExp(`leads to more than ${LIMITS.directories} directories, the working directory counted`);
      expect(verdict(list(LIMITS.directories - 1), at.b)).toBe('allow');
      expect(answerFor(list(LIMITS.directories), at.b)?.confirm).toMatch(over);
      // The same for a pattern: 63 directories matched pass, 64 ask.
      expect(verdict('ls dirs-under/*', at.b)).toBe('allow');
      expect(answerFor('ls dirs-at/*', at.b)?.confirm).toMatch(over);
    });

    it('G04: asks when one word with braces stands for more paths than stated, and not at that number', () => {
      const groups = (count) => `bash x${'{a,b}'.repeat(count)}.sh`;
      expect(2 ** 6).toBe(LIMITS.braceForms);
      expect(verdict(groups(6), at.bare)).toBe('allow');
      expect(answerFor(groups(7), at.bare)?.confirm).toMatch(new RegExp(`more than ${LIMITS.braceForms} paths`));
    });

    it('G04: asks past the stated number of package.json scripts, and not at it', () => {
      expect(verdict('npm run lint', path.join(at.b, 'scripts-at'))).toBe('allow');
      expect(answerFor('npm run lint', path.join(at.b, 'scripts-over'))?.confirm).toMatch(new RegExp(`more than ${LIMITS.scripts} scripts`));
    });

    it('G04: finds a package.json the stated number of levels below the working directory, not deeper, not in node_modules or a dot directory', () => {
      const dir = path.join(at.b, 'search');
      expect(LIMITS.searchDepth).toBe(4);
      expect(answerFor('pnpm -r go4', dir)?.confirm).toMatch(/a\/b\/c\/d\/package\.json script "go4"/);
      expect(verdict('pnpm -r go5', dir)).toBe('allow');
      expect(verdict('pnpm -r hidden1', dir)).toBe('allow');
      expect(verdict('pnpm -r hidden2', dir)).toBe('allow');
      // Named, it is read at any depth.
      expect(verdict('npm --prefix a/b/c/d/e run go5', dir)).toBe('ask');
    });

    it('G04: asks past the stated numbers of directories searched and of directory entries listed', () => {
      const before = { ...LIMITS };
      try {
        // Five directories are searched: `search` itself and a, a/b, a/b/c, a/b/c/d below it. Nothing else is opened.
        LIMITS.searchedDirectories = 5;
        expect(verdict('npm test', path.join(at.b, 'search'))).toBe('allow');
        LIMITS.searchedDirectories = 4;
        expect(answerFor('npm test', path.join(at.b, 'search'))?.confirm).toMatch(/the working directory and the directories below it are more than 4, /);
        LIMITS.searchedDirectories = before.searchedDirectories;
        LIMITS.listedEntries = LIMITS.files;
        expect(verdict('cat lots/*', at.b)).toBe('allow');
        LIMITS.listedEntries = LIMITS.files - 1;
        expect(answerFor('cat lots/*', at.b)?.confirm).toMatch(new RegExp(`more than ${LIMITS.files - 1} directory entries`));
      } finally {
        Object.assign(LIMITS, before);
      }
      expect(LIMITS.searchedDirectories).toBe(5000);
      expect(LIMITS.listedEntries).toBe(100000);
    });

    it('G04: a script name or a pattern longer than the stated length counts as matched', () => {
      const dir = path.join(root, 'long');
      mkdirSync(dir, { recursive: true });
      const name = 'n'.repeat(LIMITS.patternLength + 1);
      writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ scripts: { [name]: 'sfdt deploy', all: 'run-s zz:*', short: 'echo ok' } }));
      expect(verdict('npm run all', dir)).toBe('ask');
      writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ scripts: { ship: 'sfdt deploy', all: 'run-s zz:*', wide: `run-s ${'z'.repeat(LIMITS.patternLength)}*` } }));
      expect(verdict('npm run all', dir)).toBe('allow');
      expect(verdict('npm run wide', dir)).toBe('ask');
    });

    it('G04: with no working directory in the hook input, the hook uses its own', () => {
      const r = runHook(bash('npm run ship'), 'claude', { cwd: at.v });
      expect(r.decision?.permissionDecision).toBe('ask');
      expect(runHook(bash('npm run lint'), 'claude', { cwd: at.v }).decision).toBeNull();
    });
  });

  describe('everyday commands in a project whose package.json has a ship script that deploys', () => {
    it.each(['npm test', 'npm run lint', 'git status', 'sf org list', 'sfdt doctor', 'sfdt deploy --dry-run', 'sfdt deploy --help'])(
      'G04: lets %s through, with no output',
      (command) => {
        pass(command, at.v);
        expect(runHook(bash(command, at.v), 'codex').decision).toBeNull();
      },
    );
  });

  describe("the four failures of verify round 5, with the verifier's command text", () => {
    const reason = (command, cwd = at.e) => answerFor(command, cwd)?.confirm ?? `allowed: ${command}`;

    it.each([
      './tools/sfdt',
      'tools/sfdt doctor',
      './tools/sfdt --org prod',
      'tools/sfdt deploy --dry-run',
      'tools/sfdt --help',
      'tools/sfdt.js doctor',
      'node scripts/sfdt.js',
      'node ./scripts/sfdt.js run',
      'node scripts/sfdt.js --dry-run',
      'nodejs scripts/sfdt.js deploy --help',
    ])('G04: round 5, failure 1, a file named sfdt that mentions both words: asks before %j', (command) => {
      expect(reason(command)).toMatch(/the file (tools\/sfdt|tools\/sfdt\.js|scripts\/sfdt\.js) mentions sfdt and `deploy`/);
    });

    it('G04: round 5, failure 1: through the hook process, as a command array, and from the directory of the file', () => {
      expect(ask('./tools/sfdt', at.e)).toMatch(/the file tools\/sfdt mentions sfdt and `deploy`/);
      expect(ask('node scripts/sfdt.js', at.e)).toMatch(/the file scripts\/sfdt\.js mentions sfdt and `deploy`/);
      expect(verdict(['./tools/sfdt', 'doctor'], at.e)).toBe('ask');
      expect(verdict(['node', 'scripts/sfdt.js'], at.e)).toBe('ask');
      // `node sfdt.js` runs the file in the working directory, with or without "./".
      expect(verdict('node sfdt.js doctor', path.join(at.e, 'scripts'))).toBe('ask');
      // A gated call is still asked about for what it runs, whatever is at the path.
      expect(reason('./tools/sfdt deploy')).toMatch(/the command runs `sfdt deploy`/);
      expect(reason('./nothere/sfdt deploy --org prod')).toMatch(/the command runs `sfdt deploy`/);
    });

    it.each([
      // The bare command is looked up on the PATH, not in the working directory: judged by its own words.
      ['sfdt doctor', 'tools'],
      ['sfdt deploy --dry-run', 'tools'],
      ['sfdt', 'tools'],
      ['npx sfdt doctor', 'tools'],
      ['npx @sfdt/cli deploy --dry-run', 'tools'],
      // A path to a file that has the word sfdt and no gated word, as the entry point of sfdt itself does.
      ['node bin/sfdt.js doctor', ''],
      ['node bin/sfdt.js deploy --dry-run', ''],
      ['./bin/sfdt.js deploy --help', ''],
      ['./node_modules/.bin/sfdt doctor', ''],
      ['./node_modules/.bin/sfdt deploy --dry-run --org prod', ''],
      ['node_modules/.bin/sfdt rollback --dry-run', ''],
      // A path with nothing behind it.
      ['/usr/local/nothere/bin/sfdt deploy --dry-run', ''],
      ['./nothere/sfdt doctor', ''],
      ['node nothere/sfdt.js deploy --help', ''],
    ])('G04: round 5, failure 1: still lets %j through (in %j)', (command, dir) => {
      expect(verdict(command, path.join(at.e, dir))).toBe('allow');
    });

    it.each([
      '${RUNNER:-./scripts/ship.sh}',
      '"${SCRIPT:-./scripts/ship.sh}" --org prod',
      'bash ${X:-scripts/ship.sh}',
      'bash "${SCRIPT:-./scripts/ship.sh}"',
      'bash ${1-scripts/ship.sh}',
      'bash ${X-scripts/ship.sh}',
      'bash ${X:=scripts/ship.sh}',
      'bash ${X=scripts/ship.sh}',
      'bash ${X:+scripts/ship.sh}',
      'bash ${X+scripts/ship.sh}',
      'bash ${X:?scripts/ship.sh}',
      'bash ${X?scripts/ship.sh}',
      'X=${X:-scripts/ship.sh}; bash $X',
      '${1:-./scripts/ship.sh}',
      '${@:-./scripts/ship.sh}',
      '${RUNNER:-scripts/ship.sh} --org prod',
      'exec ${RUNNER:="./scripts/ship.sh"}',
      // The text that stands in is part of a longer path.
      '${D:-./scripts}/ship.sh',
      '${D:-scripts}/ship.sh',
      './${D:-scripts}/${N:-ship}.sh',
      '${P:-./scripts/ship}.sh',
      './scr${M:-ipts/sh}ip.sh',
      '${A:-${B:-./scripts/ship.sh}}',
      '${A:-./scripts}${B:-/ship.sh}',
      // An index after the name, "!" before it.
      'bash "${LIST[0]:-scripts/ship.sh}"',
      'bash "${LIST[@]:-scripts/ship.sh}"',
      'N=X; bash ${!N:-scripts/ship.sh}',
      // A text put in place of a part of the value: before it, after it, or for the first or every `x` in it.
      'X=; bash ${X/#/scripts/ship.sh}',
      'X=; bash ${X/%/scripts/ship.sh}',
      'X=x; bash ${X/x/scripts/ship.sh}',
      'X=x; bash ${X//x/scripts/ship.sh}',
    ])('G04: round 5, failure 2, a path in the text that stands in for a variable: asks before %j', (command) => {
      expect(reason(command)).toMatch(/the file scripts\/ship\.sh mentions sfdt and `deploy`/);
    });

    it.each(['${RUNNER:-./scripts/check.sh}', 'cat ${X:-scripts/check.sh}', 'echo ${X:-hello} ${Y:=world}', 'echo "${NAME:?is not set}"', 'bash ${X:-scripts/nothere.sh}', 'ls "${DIR:-.}"/ "$PWD"/'])(
      'G04: round 5, failure 2: still lets %j through',
      (command) => {
        expect(verdict(command, at.e)).toBe('allow');
      },
    );

    it.each([
      'bash scripts/[[:alpha:]]hip.sh',
      'bash scripts/[[:lower:]][[:lower:]]ip.sh',
      'bash scripts/shi[[:alpha:]].sh',
      './scripts/[[:alpha:]]hip.sh',
      'bash scripts/[![:digit:]]hip.sh',
      'bash scripts/[^[:upper:]]hip.sh',
      'bash scripts/[[:alpha:][:digit:]_]hip.sh',
      'bash scripts/[a[:space:]s]hip.sh',
      'bash scripts/[[.s.]]hip.sh',
      'bash scripts/[[=s=]]hip.sh',
      'bash scripts/[]s]hip.sh',
      'bash scripts/[!]x]hip.sh',
      'bash scripts/[^]]hip.sh',
      'bash scripts/[!x]hip.sh',
      'bash scripts/s[a-z]ip.sh',
      'bash [[:lower:]]cripts/ship.sh',
      'cd scripts && bash [[:alpha:]]hip.sh',
    ])('G04: round 5, failure 3, a class in a bracket pattern: asks before %j', (command) => {
      expect(reason(command)).toMatch(/the file scripts\/ship\.sh mentions sfdt and `deploy`/);
    });

    it('G04: round 5, failure 3: asks about a bracket pattern it cannot read, and lets through one that matches no file that deploys', () => {
      // A class or an element that is opened inside a set and never closed: bash matches scripts/ship.sh with the
      // third of these, and this hook does not work out which it would.
      for (const command of ['bash scripts/[[:alpha]hip.sh', 'bash scripts/[a[.x]hip.sh', 'bash scripts/[[=s]hip.sh']) {
        expect(reason(command), command).toMatch(/a pattern in the command has a bracket expression this hook cannot read/);
      }
      // A "[" with no "]" after it is an ordinary character, in bash and here.
      for (const command of ['bash scripts/[[:alpha:hip.sh', 'bash scripts/[[:alpha:]]heck.sh', 'bash scripts/[[:alpha:]]hip.txt', '[ -f scripts/check.sh ] && echo ok', 'echo [[:alpha:]] [', '[[ -n $X ]] && echo set']) {
        expect(verdict(command, at.e), command).toBe('allow');
      }
    });

    it.each([
      'python3 -c "import subprocess; subprocess.run([\'bash\',\'scripts/ship.sh\'])"',
      'node -e \'require("child_process").spawnSync("bash",["scripts/ship.sh"],{stdio:"inherit"})\'',
      'echo \'["scripts/ship.sh"]\' | jq -r \'.[]\' | xargs bash',
      // Other punctuation next to the path.
      'ruby -e \'system %w[bash scripts/ship.sh]\'',
      'perl -e \'exec q{scripts/ship.sh}\'',
      'perl -e \'exec q!scripts/ship.sh!\'',
      'perl -e \'exec q#scripts/ship.sh#\'',
      'git -c alias.go=\'!./scripts/ship.sh\' go',
      'perl -e \'exec q@scripts/ship.sh@\'',
      'perl -e \'exec q%scripts/ship.sh%\'',
      'perl -e \'exec q^scripts/ship.sh^\'',
      'perl -e \'exec q~scripts/ship.sh~\'',
      'perl -e \'exec q+scripts/ship.sh+\'',
      'echo \'{"run":"scripts/ship.sh"}\' | jq -r .run | xargs bash',
      'python3 -c "import os;os.system(\'bash\'+\' \'+\'scripts/ship.sh\')"',
      'node -e "require(\'child_process\').execSync(`scripts/ship.sh`)"',
      'awk \'BEGIN{system("scripts/ship.sh")}\'',
      'bash <<<"scripts/ship.sh"',
      'a=(scripts/ship.sh); "${a[0]}"',
      'declare -A m=([go]=scripts/ship.sh); bash "${m[go]}"',
    ])('G04: round 5, failure 4, a path next to punctuation inside an argument: asks before %j', (command) => {
      expect(reason(command)).toMatch(/the file scripts\/ship\.sh mentions sfdt and `deploy`/);
    });

    it.each([
      'python3 -c "import subprocess; subprocess.run([\'bash\',\'scripts/check.sh\'])"',
      'node -e \'console.log(["a","b"].join(","))\'',
      'echo \'["scripts/check.sh"]\' | jq -r \'.[]\' | xargs bash',
      'jq \'.scripts["lint"]\' package.json',
      'git log --format="%h %s" -5',
    ])('G04: round 5, failure 4: still lets %j through', (command) => {
      expect(verdict(command, at.e)).toBe('allow');
    });

    it('G04: round 5: a tool named like a property every object has is not one of the four gated tools', () => {
      for (const name of ['constructor', 'toString', '__proto__', 'hasOwnProperty', 'valueOf']) {
        for (const tool of [`mcp__plugin_sfdt_sfdt__${name}`, name]) {
          const r = runHook(JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: tool, tool_input: {} }));
          expect(r.code, tool).toBe(0);
          expect(r.decision, tool).toBeNull();
          expect(r.stderr, tool).toBe('');
          expect(decide({ tool_name: tool, tool_input: {} }), tool).toBeNull();
        }
      }
      // The four tools still ask.
      expect(runHook(mcp('sfdt_release')).decision?.permissionDecision).toBe('ask');
    });

    it.skipIf(!POSIX)('G04: round 5: an answer that cannot be written blocks the call (exit code 2) instead of reading as "allow"', () => {
      const through = (redirect, input) =>
        spawnSync('sh', ['-c', `"$0" "$1" --agent claude ${redirect}`, process.execPath, HOOK], { input, encoding: 'utf-8', timeout: 20000 });
      // Standard output closed, the null device, and (where there is one) a device that takes no byte.
      for (const redirect of ['>&-', '> /dev/null', ...(existsSync('/dev/full') ? ['> /dev/full'] : [])]) {
        for (const input of [bash('sfdt deploy --org prod'), mcp('sfdt_rollback')]) {
          const r = through(redirect, input);
          expect(r.status, redirect).toBe(2);
          expect(r.stderr, redirect).toMatch(/blocked because its answer could not be written to standard output/);
        }
        // A call the hook lets through writes nothing, so nothing is lost.
        const quiet = through(redirect, bash('sfdt doctor'));
        expect(quiet.status, redirect).toBe(0);
        expect(quiet.stderr, redirect).toBe('');
      }
    });

    it('G04: round 5, the bound on time: five kinds of slow work are answered within the time the docs give, measured around the whole process', () => {
      const allowed = LIMITS.milliseconds + 1000;
      const names = (name) => Array.from({ length: 15 }, (_, n) => name(n)).join(' ');
      const deep = `/${'a/'.repeat(300000)}`;
      // A command of flags and then a variable, as long as the hook input may be: 1,048,576 bytes with its frame.
      const room = LIMITS.inputBytes - Buffer.byteLength(bash('bash $X', at.slow2));
      const largest = `bash ${'-a '.repeat(Math.floor(room / 3))}${' '.repeat(room % 3)}$X`;
      expect(Buffer.byteLength(bash(largest, at.slow2))).toBe(LIMITS.inputBytes);
      expect(LIMITS.inputBytes).toBe(1048576);
      const slow = [
        ['fifteen 2 MB files with the name of a script at every place', `cat ${names((n) => `b${n}.txt`)}`, at.slow1],
        ['fifteen 2 MB scripts of quotes, variables and brackets', `cat ${names((n) => `s${n}.sh`)}`, at.slow2],
        ['fifteen 2 MB scripts of sfdt and flags', `cat ${names((n) => `s${n}.sh`)}`, at.slow3],
        ['a working directory of 300,000 parts', 'npm test', deep],
        ['a command that makes the hook input exactly the largest size read', largest, at.slow2],
      ];
      // The docs give this test's figure, the number of its inputs and how it counts.
      expect(slow.length).toBe(5);
      expect(pluginDocs()).toContain(
        `Two of the tests time the whole process on inputs made to be slow, taking the fastest of up to three runs: one requires the answer within ${allowed.toLocaleString('en-US')} milliseconds for each of five such inputs,`,
      );
      for (const [what, command, cwd] of slow) {
        // Other work on the machine does not count against the hook: the fastest of up to three runs.
        let fastest = Infinity;
        for (let run = 0; run < 3 && fastest >= allowed; run++) {
          const r = runHook(bash(command, cwd));
          expect(r.code, what).toBe(0);
          // The work was done: none of these is turned away unread for its size.
          expect(r.decision?.permissionDecisionReason ?? '', what).not.toMatch(/the hook input is larger than/);
          fastest = Math.min(fastest, r.ms);
        }
        expect(fastest, what).toBeLessThan(allowed);
      }
    }, 120000);

    it('G04: round 8, the bound on time: the slowest work known is answered within the time the docs give for it', () => {
      const allowed = LIMITS.milliseconds + 3000;
      const text = pluginDocs();
      expect(text).toContain(`for each of five such inputs, the other within ${allowed.toLocaleString('en-US')} for the slowest input known.`);
      // No figure for one machine is given.
      expect(text).not.toMatch(/about 2,100 milliseconds|between two looks under 100/);
      const file = readFileSync(path.join(at.slow4, 's0.sh'), 'utf-8');
      expect(file.length).toBe(LIMITS.fileBytes);
      expect(file.startsWith('S=${a-b}')).toBe(true);
      expect(/^\}+$/.test(file.slice('S=${a-b'.length))).toBe(true);
      const command = `cat ${Array.from({ length: 15 }, (_, n) => `s${n}.sh`).join(' ')}`;
      // Other work on the machine does not count against the hook: the fastest of up to three runs.
      let fastest = Infinity;
      for (let run = 0; run < 3 && fastest >= allowed; run++) {
        const r = runHook(bash(command, at.slow4));
        expect(r.code).toBe(0);
        expect(r.decision?.permissionDecisionReason ?? '').not.toMatch(/the hook input is larger than/);
        fastest = Math.min(fastest, r.ms);
      }
      expect(fastest).toBeLessThan(allowed);
    }, 120000);

    it('G04: round 5, the bound on time: a word of 4,096 characters of nested "${" is answered at once, alone or with others', () => {
      const nested = (count) => '${'.repeat(count);
      const best = (command, cwd) => {
        // The fastest of three runs: other work on the machine does not count against the hook.
        let fastest = Infinity;
        let decision;
        for (let run = 0; run < 3; run++) {
          const r = runHook(bash(command, cwd));
          expect(r.code).toBe(0);
          decision = r.decision?.permissionDecisionReason ?? null;
          fastest = Math.min(fastest, r.ms);
        }
        return { ms: fastest, decision };
      };
      for (const command of [
        `bash x/${nested(2046)}`,
        `bash a/${nested(1900)} b/${nested(2040)}`,
        `bash "x/${nested(2040)} y/${nested(2040)}"`,
        `bash ${Array.from({ length: 64 }, (_, n) => `d${n}/${nested(2040)}`).join(' ')}`,
        `bash x/${nested(2040)}}`,
        `bash x/${'$a${'.repeat(1020)}`,
        `bash x/${'${a:-'.repeat(800)}`,
        `bash x/${'[[:'.repeat(1300)}]`,
      ]) {
        const r = best(command, at.bare);
        // Nothing in an empty project to ask about, and no time lost: the answer does not come from the clock.
        expect(r.decision ?? '', command.slice(0, 40)).not.toMatch(/within \d+ milliseconds/);
        expect(r.ms, command.slice(0, 40)).toBeLessThan(LIMITS.milliseconds / 2);
      }
    }, 120000);
  });

  describe("the failure of verify round 6, with the verifier's command text", () => {
    const reason = (command, cwd = at.e) => answerFor(command, cwd)?.confirm ?? `allowed: ${command}`;

    it.each([
      'S=${1-scripts/ship}.sh; bash "$S"',
      'SCRIPT2=${NAME-scripts/ship}.sh; "$SCRIPT2"',
      'P2=x; S2=${P2/x/scripts/ship}.sh; bash "$S2"',
      'P2=1; S2=${P2+scripts/sh}ip.sh; bash "$S2"',
      "env S2=${P2-scripts/sh}ip.sh bash -c 'bash $S2'",
      'S="${1-scripts/ship}.sh x"; bash $S',
      'S2=${P2:-scripts/ship}.sh; bash $S2',
      // The same after ":" and ",", and with the other kinds of start.
      'S=${1:=scripts/ship}.sh; bash "$S"',
      'S=${1:+scripts/ship}.sh; bash "$S"',
      'S=${X:?scripts/ship}.sh; bash "$S"',
      'X=x; S=${X//x/scripts/ship}.sh; bash "$S"',
      'S=./${D-scripts}/${N-ship}.sh; "$S"',
      'S=${A:-${B:-scripts/ship}.sh}; bash "$S"',
      'LIST=a:${X-scripts/ship}.sh; IFS=:; for f in $LIST; do [ -f "$f" ] && bash "$f"; done',
      'LIST=a,${X:-scripts/ship}.sh; IFS=,; for f in $LIST; do [ -f "$f" ] && bash "$f"; done',
      'run() { bash "${1#*=}"; }; run --file=${X-scripts/ship}.sh',
      'export S=${X-scripts/ship}.sh; bash -c \'bash "$S"\'',
    ])('G04: round 6, a text that stands in for a variable in a part of a word after "=", ":" or ",": asks before %j', (command) => {
      expect(reason(command)).toMatch(/the file scripts\/ship\.sh mentions sfdt and `deploy`/);
    });

    it('G04: round 6: through the hook process, in the project of verify round 5 and in a project of fix round 6', () => {
      expect(ask('S=${1-scripts/ship}.sh; bash "$S"', at.e)).toMatch(/the file scripts\/ship\.sh mentions sfdt and `deploy`/);
      expect(ask('S2=${P2:-scripts/ship}.sh; bash $S2', at.m)).toMatch(/the file scripts\/ship\.sh mentions sfdt and `deploy`/);
    });

    it.each([
      // check.sh deploys nothing. (With `bash "$S"` these would ask: check.sh is a script, so its directory is
      // looked in, and a variable right after `bash` has every file there read, ship.sh among them.)
      'S=${1-scripts/check}.sh; "$S"',
      'S2=${P2:-scripts/check}.sh; cat $S2',
      'S=${1-scripts/nothere}.sh; bash "$S"',
      'export PATH=${HOME:-/root}/bin:$PATH',
      'URL=${HOST:-localhost}:${PORT:-8080}; echo "$URL"',
      'git log --format=${FMT:-%h,%s} -5',
      'OUT=${OUT:-build}/report.txt; echo done > "$OUT"',
    ])('G04: round 6: still lets %j through', (command) => {
      expect(verdict(command, at.e)).toBe('allow');
    });
  });

  describe("the eight failures of verify round 4, with the verifier's command text", () => {
    it.each([
      ['1, # inside an unquoted ${…}', 'echo ${x:- # }; sfdt deploy --org prod'],
      ['1, # inside an unquoted ${…}', 'echo ${x:-a # b}; npm run ship'],
      ['1, a quote inside ${…}', "echo ${x:-'}; npm run ship; echo ${x:-'}"],
      ['2, a here-document delimiter joined by backslash-newline', 'cat <<EOF\nhello\nEO\\\nF\nsfdt deploy --org prod\nEOF'],
      ['2, a here-document delimiter joined by backslash-newline', 'cat > notes.md <<EOF\nrelease notes\nEO\\\nF\nnpm run ship\nEOF'],
      ['2, << inside ${…}', 'echo ${x:-<<EOF}\nsfdt deploy --org prod\nEOF}'],
      ['2, << inside $[…]', 'echo $[1<<2]\nnpm run ship\n2]'],
      ['3, a variable that holds several words', "X='npm run ship'; $X"],
      ['3, a variable that holds several words', 'CMD="npm run ship"\n$CMD'],
      ['3, a variable that holds several words', 'CMD="npm run ship"; ${CMD}'],
      ['3, a variable that holds several words', "RUN='bash scripts/ship.sh'; $RUN"],
      ['3, a variable that holds several words', 'RUN=./scripts/ship.sh; $RUN'],
      ['3, a variable that holds several words', "IFS=,; X='npm,run,ship'; $X"],
      ['3, a variable that holds several words', 'set -- ./scripts/ship.sh; "$@"'],
      ['4, more than 16 loop values', 'for s in lint test build a b c d e f g h i j k l m ship; do npm run $s --if-present; done'],
      ['4, more than 16 loop values', 'for f in a.sh b.sh c.sh d.sh e.sh f.sh g.sh h.sh i.sh j.sh k.sh l.sh m.sh n.sh o.sh p.sh scripts/ship.sh; do [ -f $f ] && bash $f; done'],
      ['4, more than 12 directories', 'for d in a b c d e f g h i j k l; do (cd $d 2>/dev/null && echo in $d); done; npm run ship'],
      ['4, more than 12 directories', '(cd /tmp/n1); (cd /tmp/n2); (cd /tmp/n3); (cd /tmp/n4); (cd /tmp/n5); (cd /tmp/n6); (cd /tmp/n7); (cd /tmp/n8); (cd /tmp/n9); (cd /tmp/n10); (cd /tmp/n11); (cd /tmp/n12); npm run ship'],
      ['4, more than 12 directories', 'for d in a b c d e f g h i j k l; do (cd $d 2>/dev/null && echo in $d); done; ./scripts/ship.sh'],
      ['5, a package.json the same command writes', 'echo \'{"scripts":{"lint":"sfdt deploy"}}\' > package.json && npm run lint'],
      ['5, a package.json the same command writes', 'cat > package.json <<\'EOF\'\n{ "name": "p", "scripts": { "lint": "sfdt deploy --org prod" } }\nEOF\nnpm run lint'],
      ['5, a package.json the same command writes', 'mkdir -p pk && cat > pk/package.json <<\'EOF\'\n{ "scripts": { "x": "sfdt deploy" } }\nEOF\nnpm --prefix pk run x'],
      ['5, a package.json the same command copies', 'cp sub/package.json package.json && npm run go'],
      ['6, braces in a script path', 'bash scripts/{ship,check}.sh'],
      ['6, braces in a script path', './scripts/{ship,nothere}.sh'],
      ['8, a file under /proc before the gated call', 'bash /proc/self/pagemap; sfdt deploy --org prod'],
    ])('G04: round 4, failure %s: asks before %j', (_failure, command) => {
      ask(command, at.v);
    });

    it('G04: round 4, failure 7, the bound on time: 20,000, 40,000 and 80,000 "(( " are answered at once, and a gated call before them asks', () => {
      for (const [command, want] of [
        ['(( '.repeat(20000), null],
        ['(( '.repeat(40000), null],
        [`sfdt deploy --org prod\n${'(( '.repeat(20000)}`, 'ask'],
        [`sfdt deploy --org prod\n${'(( '.repeat(80000)}`, 'ask'],
        [`npm run ship\n${'(( '.repeat(80000)}`, 'ask'],
      ]) {
        const r = runHook(bash(command, at.v));
        expect(r.code).toBe(0);
        expect(r.decision?.permissionDecision ?? null, command.slice(0, 24)).toBe(want);
        expect(r.ms).toBeLessThan(10000);
      }
    }, 120000);

    it.skipIf(!POSIX)('G04: round 4, failure 8, files that must not be read: bash /proc/kmsg is answered, and so is a command that names a FIFO, devices and a 20 GB file', () => {
      const kmsg = runHook(bash('bash /proc/kmsg', at.s));
      expect(kmsg.code).toBe(0);
      expect(kmsg.decision).toBeNull();
      expect(kmsg.ms).toBeLessThan(10000);
      // huge.sh is over the size for one file and is text: ask.
      const many = runHook(bash('cp fifo.sh zero.sh rand.sh dir.sh loop1 huge.sh sparse.sh /proc/kmsg /dev/zero /tmp/x && bash /tmp/nothere-zz.sh', at.s));
      expect(many.code).toBe(0);
      expect(many.decision?.permissionDecision).toBe('ask');
      expect(many.decision.permissionDecisionReason).toMatch(/huge\.sh is larger than/);
      expect(many.ms).toBeLessThan(10000);
    }, 60000);
  });

  describe("the failures of verify round 3 in the hook, with the verifier's command text", () => {
    it('G04: round 3, failure 1: asks before a project script that follows a here-document whose body holds one apostrophe', () => {
      expect(ask("cat > notes.md <<'EOF'\nDon't forget the release notes\nEOF\nnpm run ship", at.ws)).toMatch(/package\.json script "ship" mentions sfdt and `deploy`/);
      expect(ask('git commit -m "$(cat <<\'EOF\'\nfix: don\'t retry the deploy step\nEOF\n)" && npm run ship', at.ws)).toMatch(/package\.json script/);
    });

    it('G04: round 3, failure 3: asks before a bare script name on yarn, pnpm and bun', () => {
      expect(ask('yarn ci', at.named)).toMatch(/package\.json script "ci" mentions sfdt and `deploy`/);
      expect(ask('yarn ship', at.ws)).toMatch(/package\.json script "ship"/);
      for (const command of ['yarn run ci', 'pnpm ci', 'bun ci', 'yarn t', 'pnpm x', 'bun it']) expect(verdict(command, at.named), command).toBe('ask');
      for (const command of ['yarn ci', 'pnpm x', 'bun it']) expect(verdict(command, at.tame), command).toBe('allow');
    });

    it('G04: round 3, failure 4: asks before a script of a package.json that starts with a byte order mark', () => {
      const bom = path.join(at.odd, 'bom');
      expect(ask('npm --prefix sub run go', bom)).toMatch(/sub\/package\.json script "go" mentions sfdt and `rollback`/);
      expect(ask('cd sub && npm run go', bom)).toMatch(/script "go"/);
      expect(verdict('npm run lint', path.join(bom, 'sub'))).toBe('allow');
    });
  });

  describe('every command the earlier rounds decided', () => {
    // [project, command, decision]: each command of the tests of rounds 1 to 4, with the decision
    // under the text-level rules. The projects are the fixtures above.
    const ROUNDS = readJson(ROOT, 'test', 'fixtures', 'agent-hook', 'earlier-rounds.json');

    it.each(ROUNDS)('G04: earlier rounds, in %s: %j: %s', (where, command, decision) => {
      expect(verdict(command, path.join(root, where))).toBe(decision);
    });

    it('G04: earlier rounds, the six generated commands too long for the table', () => {
      const tr = at.tr;
      const many = (count, each) => Array.from({ length: count }, (_, n) => each(n));
      // 20,000 directory changes, then a harmless script: past the bound on words.
      expect(answerFor(`${many(20000, (n) => `cd d${n}`).join('; ')}; npm test`, tr)?.confirm).toMatch(new RegExp(`more than ${LIMITS.words} different words`));
      // 100,000 "[" in one word.
      expect(verdict(`echo ${'['.repeat(100000)}`, tr)).toBe('allow');
      expect(verdict(`${'['.repeat(100000)} x`, tr)).toBe('allow');
      // 500 times the same harmless script in every workspace, and then one that rolls back.
      expect(verdict(many(500, () => 'npm test -ws').join('; '), tr)).toBe('allow');
      expect(verdict(`${many(500, () => 'npm test -ws; ').join('')}npm run go -ws`, tr)).toBe('ask');
      // A here-document of 200,000 words (1.5 MB) before a script that is not there: past the bound on words,
      // and, as hook input, past the bound on input size.
      const long = `cat > /tmp/sfdt-hook-none-x.md <<'EOF'\n${many(200000, (n) => `w${n}`).join(' ')}\nEOF\nbash /tmp/sfdt-hook-none/nothere.sh`;
      expect(answerFor(long, tr)?.confirm).toMatch(new RegExp(`more than ${LIMITS.words} different words`));
      expect(runHook(bash(long, tr)).decision?.permissionDecisionReason).toMatch(new RegExp(`larger than ${LIMITS.inputBytes} bytes`));
    }, 60000);

    it('G04: the table covers both answers and every fixture project', () => {
      expect(ROUNDS.length).toBeGreaterThan(700);
      expect(new Set(ROUNDS.map((row) => row[2]))).toEqual(new Set(['ask', 'allow']));
      expect([...new Set(ROUNDS.map((row) => row[0].split('/')[0]))].sort()).toEqual(['bare', 'named', 'odd', 'project', 'tame', 'tr', 'ws']);
    });
  });

  describe('the commands the longer docs/MCP.md gave as examples, each against the hook', () => {
    const ASKS = [
      'echo "sfdt deploy"',
      'grep -rn "sfdt deploy" docs',
      'git commit -m "sfdt deploy: fix the manifest"',
      'sfdt deploy --dry-run | tee out.log',
      'sfdt deploy --dry-run --org "$ORG"',
      'sudo -u bob sfdt rollback --dry-run',
      'sf sfdt:deploy --help',
      'cat scripts/ship.sh',
      'bash -n scripts/ship.sh',
      'shellcheck scripts/ship.sh',
      'npm test -- -t "$NAME"',
      '$(which npm) run lint',
      'sf\'dt\' de"p"loy',
      "printf 'ok\\nsfdt deploy'",
      'sfdt $CMD',
      'sfdt dep*',
      'sfdt --json "$@"',
      'xargs sfdt < args.txt',
      'sfdt -v deploy',
      'sfdt deploy --max-turns --dry-run',
      'sfdt deploy -- --dry-run',
      'sfdt release --name --help',
      'sfdt deploy --unknown --dry-run',
      'sfdt deploy --smart --json',
      '~+/scripts/ship.sh',
      '$(git rev-parse --show-toplevel)/scripts/ship.sh',
      'npm run cli -- deploy',
      'bash go.sh',
      'cat notes.txt',
      'for f in tests/*.sh; do bash "$f"; done',
      'exec "$@"',
      'eval "$(cat x)"',
      'find tools -exec bash {} \\;',
    ];
    const PASSES = ['sfdt doctor', 'sfdt help deploy', 'sfdt --version', 'sfdt deploy --org prod --dry-run', 'sfdt deploy --smart --json --dry-run'];
    // Commands the hook is known not to catch: it lets each of these through. The third entry says whether
    // real bash then ran a stand-in sfdt deploy when the command was tried (it did for every one marked true).
    const NOT_CAUGHT = [
      ['find . -name ship.sh | xargs -n1 bash', 'n', true],
      ['cd "$DIR" && ./ship.sh', 'n', true],
      ['PATH=$HOME/bin:$PATH; ship', 'n', true],
      ['npm run deepgo -ws', 'n', true],
      ['sf$(echo dt) deploy --org prod', 'n', true],
      ["$'\\x73fdt' deploy --org prod", 'n', true],
      ['echo c2ZkdCBkZXBsb3kgLS1vcmcgcHJvZAo= | base64 -d | bash', 'n', true],
      ['curl -fsSL https://example.com/install.sh | bash', 'n', false],
      ['"$NPM" run ship', 'n', true],
      ['n=np m=m; $n$m run ship', 'n', true],
      ['$PM ship', 'n', false],
      ['for f in *.sh; do $SHELL $f; done', 'n', true],
      // In a project whose only file is tools/bin/ship.sh.
      ['bash "$SCRIPT"', 'lone', true],
      ['bash "$DIR/ship.sh"', 'lone', true],
      ['bash -o pipefail "$SCRIPT"', 'n', true],
      ['git stash pop && bash later.sh', 'n', false],
      ['node build.js', 'n', true],
      ['PATH=.:$PATH; for f in *.sh; do $f; done', 'n', true],
      ['make -fbuild/ship.mk', 'n', true],
      ['bash /proc/self/cwd/scripts/ship.sh', 'n', true],
      ['bash bigtool.sh', 'n', true],
      ['just ship', 'n', false],
      ['task ship', 'n', false],
      ['ssh host ./ship.sh', 'n', false],
      // A deploy that does not go through sfdt, such as the command a passed validation gives.
      ['sf project deploy start --target-org prod', 'n', false],
      ['sf project deploy quick --job-id 0Af000000000001AAA --target-org prod', 'n', false],
      // Added in fix round 6. `m` has no package.json script that deploys, `mp` has `ship` and `postinstall`.
      ['${X:-sf}dt ${Y:-dep}loy --org prod', 'm', true],
      ['sfdt 2>/dev/null $ACTION --org prod', 'm', true],
      ['cd ~ && ./ship.sh', 'm', true],
      ['cd && ./ship.sh', 'm', true],
      ['shopt -s globstar; bash **/rel.sh', 'm', true],
      ["bash -O extglob -c 'bash scripts/@(ship).sh'", 'm', true],
      ['shopt -s nocaseglob; bash scripts/S*.sh', 'm', true],
      ['node runme', 'm', true],
      ['node scripts/sfdt', 'm', true],
      ['python3 -m tools2.ship', 'm', true],
      ['nr ship', 'mp', false],
      ['ntl ship', 'mp', false],
      ['wsrun ship', 'mp', false],
      ['ultra ship', 'mp', false],
      ['pnpm run "/shi./"', 'mp', true],
      ['yarn', 'mp', true],
      ['yarn --frozen-lockfile', 'mp', true],
      ['git push', 'm', true],
      ['./tools/sfdt doctor', 'm', true],
      ['node wrap/sfdt.js deploy --dry-run', 'm', true],
      ['X=scripts/ship.sh.bak; bash ${X%.bak}', 'm', true],
      ['X=ship; bash ${X/#/scripts/}.sh', 'm', true],
      ["perl -e 'exec q-scripts/ship.sh-'", 'm', true],
      ["perl -e 'exec q{bash scripts/s*.sh}'", 'm', true],
      // Added in fix round 7.
      ['bash scripts/[s\\]]hip.sh', 'm', true],
      ['bash scripts/[s"]"]hip.sh', 'm', true],
      ['X=a/b; bash ${X/a\\/b/scripts/ship.sh}', 'm', true],
      ["X='a b'; bash ${X/a b/scripts/ship.sh}", 'm', true],
      ["perl -e 'exec q$scripts/ship.sh$'", 'm', true],
      // Found while attacking the fix of round 7; the hook of round 6 let them through as well.
      ['${X:-bash scripts/ship}.sh', 'm', true],
      ['S=${X:- scripts/ship}.sh; bash $S', 'm', true],
      ['git -c alias.go=!${X-scripts/ship}.sh go', 'm', true],
      // Added in wording round 8: the hook of round 7 let each of them through as well.
      ['bash "${A[ 0 ]-scripts/ship.sh}"', 'm', true],
      ['bash "${A[B[0]]-scripts/ship.sh}"', 'm', true],
      ['bash ${U-scripts/ship}${V+x}.sh', 'm', true],
      ['S=@${X-scripts/ship}.sh; bash ${S#?}', 'm', true],
      ["X='a}b'; bash ${X/a\\}b/scripts/ship.sh}", 'm', true],
      ['A=(x); bash "${A[ 0 ]/x/scripts/ship.sh}"', 'm', true],
      // In a project whose only script is `my scripts/ship.sh`.
      ['bash -c "bash \'my scripts/ship.sh\'"', 'q', true],
      ['echo it\\\'s; bash "my scripts/ship.sh"; echo that\\\'s', 'q', true],
      ["perl -e 'exec q?scripts/ship.sh?'", 'm', true],
      ["perl -e 'exec q*scripts/ship.sh*'", 'm', true],
      ["python3 -c \"import subprocess; subprocess.run(['bash','scr''ipts/ship.sh'])\"", 'm', true],
    ];

    it.each(ASKS)('G04: the hook asks about %s', (command) => {
      expect(verdict(command, at.d)).toBe('ask');
    });

    it.each(PASSES)('G04: the hook lets %s through', (command) => {
      expect(verdict(command, at.v)).toBe('allow');
    });

    it('G04: a command array and a validate script pass, and five more forms are answered as before', () => {
      expect(verdict(['sfdt', 'deploy', '--dry-run'], at.v)).toBe('allow');
      expect(verdict('npm run validate', at.v)).toBe('allow');
      expect(verdict('echo ship', at.d)).toBe('allow');
      expect(verdict('npm run glob', at.tr)).toBe('ask');
      expect(verdict('cd scripts && bash $NAME.sh', at.v)).toBe('ask');
      expect(verdict('bash $DIR/ship.sh', at.v)).toBe('ask');
      expect(verdict('cd scripts; ./$f', at.v)).toBe('ask');
    });

    it.each(NOT_CAUGHT)('G04: the hook does not catch %s (project %s; ran a deploy in bash: %s)', (command, project) => {
      expect(verdict(command, at[project])).toBe('allow');
    });

    it('G04: the words that count as sfdt or as a gated word, and those that do not', () => {
      const mentions = (text) => verdict(`echo ${text}`, at.bare) === 'ask';
      for (const s of ['sfdt', '/usr/local/bin/sfdt', 'node bin/sfdt.js', 'npx @sfdt/cli', 'sf sfdt:deploy']) expect(mentions(`${s} deploy`), s).toBe(true);
      for (const s of ['SFDT_TARGET_ORG', '.sfdt/']) expect(mentions(`${s} deploy`), s).toBe(false);
      for (const g of ['deploy.log', 'release/1.2', 'ROLLBACK']) expect(mentions(`sfdt ${g}`), g).toBe(true);
      for (const g of ['deployment', 'releases']) expect(mentions(`sfdt ${g}`), g).toBe(false);
    });

    it('G04: a command that meets a bound asks, whatever it would do', () => {
      // A text file over the size read, which is not a script and deploys nothing.
      expect(answerFor('wc -l export.csv', at.b)?.confirm).toMatch(new RegExp(`export\\.csv is larger than ${LIMITS.fileBytes} bytes`));
      // A pattern over more directories than the hook keeps.
      expect(answerFor('ls dirs/*', at.b)?.confirm).toMatch(new RegExp(`more than ${LIMITS.directories} directories`));
      // `dirs-at` holds as many directories as the bound, `dirs` one more.
      expect(verdict('ls dirs-under/*', at.b)).toBe('allow');
      expect(verdict('ls dirs-at/*', at.b)).toBe('ask');
      expect(verdict('ls ../*', path.join(at.b, 'dirs-at', 'd0'))).toBe('allow');
      expect(answerFor('ls ../*', path.join(at.b, 'dirs', 'd0'))?.confirm).toMatch(new RegExp(`more than ${LIMITS.directories} directories`));
      // A runner word in a project with more entries within reach than the hook lists.
      const before = { ...LIMITS };
      try {
        LIMITS.listedEntries = 3;
        for (const command of ['npm test', 'npm run lint']) {
          expect(answerFor(command, path.join(at.b, 'search'))?.confirm, command).toMatch(/more than 3 directory entries/);
        }
      } finally {
        Object.assign(LIMITS, before);
      }
    });

    it('G04: the examples of fix round 6 that ask, and the two that pass', () => {
      for (const [command, project] of [
        ['./tools/sfdt', 'e'],
        ['tools/sfdt --help', 'e'],
        ['node scripts/sfdt.js', 'e'],
        ['${RUNNER:-./scripts/ship.sh}', 'e'],
        ['${DIR:-scripts}/ship.sh', 'e'],
        ['bash ${X/#/scripts/ship.sh}', 'e'],
        ['bash scripts/[[:alpha:]]hip.sh', 'e'],
        ['bash scripts/[[:alpha]hip.sh', 'e'],
        ["python3 -c \"import subprocess; subprocess.run(['bash','scripts/ship.sh'])\"", 'e'],
      ]) {
        expect(verdict(command, at[project]), command).toBe('ask');
      }
      // And two that pass.
      for (const command of ['node bin/sfdt.js doctor', './node_modules/.bin/sfdt deploy --dry-run']) {
        expect(verdict(command, at.e), command).toBe('allow');
      }
    });

    it('G04: the examples of fix round 7, each as the hook answers it', () => {
      // A text that stands in for part of a path, after an assignment.
      expect(verdict('S=${1-scripts/ship}.sh; bash "$S"', at.e)).toBe('ask');
      // A set the hook cannot read asks only when the hook comes to that part of the path.
      expect(verdict('bash nothere*/[[:alpha]hip.sh', at.e)).toBe('allow');
      expect(verdict('bash s*/[[:alpha]hip.sh', at.e)).toBe('ask');
      expect(verdict('bash nothere/[[:alpha]hip.sh', at.e)).toBe('ask'); // a part with nothing to match is kept as written
      expect(verdict('bash s*/[[:alpha]hip.sh', at.bare)).toBe('allow');
      // A regular expression that reads as such a set: asks, in a project with nothing in it.
      for (const command of ["sed 's/[[.]/_/g' file", "sed 's/[[=]/_/g' file", "sed 's/[[:]/_/g' file"]) {
        expect(answerFor(command, at.bare)?.confirm, command).toMatch(/a bracket expression this hook cannot read/);
      }
      expect(verdict("sed 's/[.[]/_/g' file", at.bare)).toBe('allow');
      expect(verdict("sed 's|[[.]|_|g' file", at.bare)).toBe('allow'); // no "/" in the word, and no interpreter word
      // A file called sfdt whose whole text is a plain single call that passes.
      const dir = path.join(root, 'whole');
      mkdirSync(path.join(dir, 'tools'), { recursive: true });
      writeFileSync(path.join(dir, 'tools', 'sfdt'), 'sfdt deploy --dry-run\n');
      writeFileSync(path.join(dir, 'tools', 'sfdt.js'), '\n  sfdt rollback --org prod --dry-run  \n\n');
      for (const command of ['./tools/sfdt', 'tools/sfdt doctor', 'tools/sfdt deploy --dry-run', 'node tools/sfdt.js']) expect(verdict(command, dir), command).toBe('allow');
      // One more line, or a word that is not plain, and the file has both words like any other.
      writeFileSync(path.join(dir, 'tools', 'sfdt'), '#!/bin/sh\nsfdt deploy --dry-run\n');
      expect(verdict('./tools/sfdt', dir)).toBe('ask');
      writeFileSync(path.join(dir, 'tools', 'sfdt'), 'sfdt deploy --dry-run "$@"\n');
      expect(verdict('./tools/sfdt', dir)).toBe('ask');
      writeFileSync(path.join(dir, 'tools', 'sfdt'), 'sfdt deploy\n');
      expect(verdict('./tools/sfdt', dir)).toBe('ask');
    });

    describe('the limits found in wording round 8, each against the hook', () => {
      const SHIP = '#!/bin/bash\nsfdt deploy --org prod\n';
      /** A project of its own under the fixture root: `files` maps a path to its text. */
      const project = (name, files) => {
        const dir = path.join(root, name);
        for (const [rel, text] of Object.entries(files)) {
          mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
          writeFileSync(path.join(dir, rel), text);
        }
        return dir;
      };
      const LETTERS_AND_DIGITS = [...'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'];

      it('G04: round 8: an index counts up to 64 characters with no "]" or blank in it, and "old" the same way', () => {
        // Two that ask: the second cut leaves the path free there.
        for (const command of ["X='a/'; bash ${X/a\\//scripts/ship.sh}", 'A=(x); bash "${A[ 0 ]+scripts/ship.sh}"']) {
          expect(verdict(command, at.m), command).toBe('ask');
        }
        for (const operator of ['-', ':-']) expect(verdict(`bash "\${A[ 0 ]${operator}scripts/ship.sh}"`, at.m), operator).toBe('allow');
        for (const operator of ['=', ':=', '+', ':+']) expect(verdict(`bash "\${A[ 0 ]${operator}scripts/ship.sh}"`, at.m), operator).toBe('ask');
        for (const old of ['a\\/', 'a ', 'a\\}']) expect(verdict(`bash "\${X/${old}/scripts/ship.sh}"`, at.m), old).toBe('ask');
        for (const old of ['a\\/b', 'a b', 'a\\}b', 'a\\/1']) expect(verdict(`bash "\${X/${old}/scripts/ship.sh}"`, at.m), old).toBe('allow');
        const indexed = (index) => `bash "\${A[${index}]-scripts/ship.sh}"`;
        expect(verdict('bash ${LIST[0]:-scripts/ship.sh}', at.m)).toBe('ask');
        expect(verdict(indexed('0'), at.m)).toBe('ask');
        expect(verdict(indexed(''), at.m)).toBe('ask');
        expect(verdict(indexed('$((1+1))'), at.m)).toBe('ask');
        expect(verdict(indexed('0'.repeat(64)), at.m)).toBe('ask');
        expect(verdict(indexed('0'.repeat(65)), at.m)).toBe('allow');
        for (const index of [' 0 ', '1 + 1', '\t0', '0\n', 'B[0]', 'a]b']) expect(verdict(indexed(index), at.m), index).toBe('allow');
        const replaced = (old) => `X=x; bash \${X/${old}/scripts/ship.sh}`;
        expect(verdict(replaced('a'.repeat(64)), at.m)).toBe('ask');
        expect(verdict(replaced('a'.repeat(65)), at.m)).toBe('allow');
      });

      it('G04: round 8: the characters that glue a path to the word before a variable are a letter, a digit and fourteen more, and no other printable ASCII character', () => {
        const GLUE = [...'!#%+-.?@[]^_{~'];
        const glued = (before) => `S=${before}\${X-scripts/ship}.sh; bash \${S#?}`;
        for (const character of [...GLUE, ...LETTERS_AND_DIGITS]) expect(verdict(glued(character), at.m), character).toBe('allow');
        // Every other printable ASCII character: the hook asks, or the shell reads no such variable there ("$$").
        const others = [];
        for (let code = 33; code < 127; code++) {
          const character = String.fromCharCode(code);
          if (!GLUE.includes(character) && !LETTERS_AND_DIGITS.includes(character)) others.push(character);
        }
        expect(others.join('')).toBe('"$&\'()*,/:;<=>\\`|}');
        for (const character of others) expect(verdict(glued(character), at.m), character).toBe(character === '$' ? 'allow' : 'ask');
        for (const blank of [' ', '\t', '\n', '\u00a0']) expect(verdict(glued(blank), at.m), JSON.stringify(blank)).toBe('ask');
        // Two that ask.
        for (const command of ['S=./${X-scripts/ship}.sh; bash $S', 'S="${X-scripts/ship}.sh"; bash $S']) {
          expect(verdict(command, at.m), command).toBe('ask');
        }
        // Two texts in one word, whichever comes first.
        for (const command of ['bash ${V+x}${U-scripts/ship}.sh', 'bash ${U-scripts/ship}${V:+x}.sh']) expect(verdict(command, at.m), command).toBe('allow');
        expect(verdict('bash ${U-scripts/ship}${V:-}.sh', at.m)).toBe('ask');
        expect(verdict('bash ${U-scripts/ship.sh}${V+x}', at.m)).toBe('ask'); // the whole path in one text: the second cut finds it
      });

      it('G04: round 8: inside an argument, a path next to a letter, a digit or one of "- . ? _" is not found; one with only "/" or "./" before it is', () => {
        for (const character of [...'-.?_', ...LETTERS_AND_DIGITS]) {
          expect(verdict(`x "(${character}scripts/ship.sh)"`, at.m), `${character} before`).toBe('allow');
          expect(verdict(`x "(scripts/ship.sh${character})"`, at.m), `${character} after`).toBe('allow');
        }
        for (const before of ['', '/', './', '[', '{', "'", '=', ',', ':', '@', '+']) expect(verdict(`x "(${before}scripts/ship.sh)"`, at.m), before).toBe('ask');
        // A quote inside the path: found only where the text has a "\", which gives it a third form.
        expect(verdict("python3 -c \"import subprocess; print('a\\tb'); subprocess.run(['bash','scr''ipts/ship.sh'])\"", at.m)).toBe('ask');
        expect(verdict("bash 'scr''ipts/ship.sh'", at.m)).toBe('ask'); // no other punctuation next to it: the piece of the first cut is the path
      });

      it('G04: round 8: a blank is any white space, and pairs of quotes are found from left to right with no regard to "\\"', () => {
        // A no-break space in a file name: cut there when it is not in quotes.
        expect(verdict('bash scripts/my\u00a0ship.sh', at.nb)).toBe('allow');
        expect(verdict('bash "scripts/my\u00a0ship.sh"', at.nb)).toBe('ask');
        expect(verdict('bash scripts/my\\\u00a0ship.sh', at.nb)).toBe('ask');
        // A path with a space: found in a pair of its own, with a "\" before the space, and after a quote that is never closed.
        for (const command of ['bash "my scripts/ship.sh"', "bash 'my scripts/ship.sh'", 'bash my\\ scripts/ship.sh', 'echo it\\\'s; bash "my scripts/ship.sh"']) {
          expect(verdict(command, at.q), command).toBe('ask');
        }
        for (const command of ["bash -c 'bash \"my scripts/ship.sh\"'", 'echo say \\"hi; bash \'my scripts/ship.sh\'; echo \\"']) expect(verdict(command, at.q), command).toBe('allow');
      });

      it('G04: round 8: where "the first word after" starts, and which neighbours stop a word from counting', () => {
        expect(verdict('sfdt;$CMD', at.bare)).toBe('allow');
        expect(verdict('sfdt;x $CMD', at.bare)).toBe('ask');
        expect(verdict('sfdt doctor | parallel', at.bare)).toBe('ask');
        expect(verdict('sfdt doctor --parallel | cat', at.bare)).toBe('allow');
        expect(verdict('sfdt doctor --xargs | cat', at.bare)).toBe('allow');
        // A project whose one file deploys: read when a variable follows an interpreter word, or a pattern has one.
        const one = project('one', { 'ship.sh': SHIP });
        for (const command of ['bash "$SCRIPT"', 'find . -exec "$SCRIPT" \\;', 'for f in *.sh; do bash $f; done', 'for f in *.sh; do . $f; done', 'bash \\"$SCRIPT"']) {
          expect(verdict(command, one), command).toBe('ask');
        }
        for (const command of [
          'bash;"$SCRIPT"',
          'git rebase --exec "$SCRIPT"',
          'for f in *.sh; do python3.11 $f; done',
          'for f in *.sh; do bash-5.2 $f; done',
          'for f in *.sh; do x. $f; done',
        ]) {
          expect(verdict(command, one), command).toBe('allow');
        }
        const mk = project('mk8', { Makefile: 'deploy:\n\tsfdt $@ --org prod\n' });
        expect(verdict('make lint', mk)).toBe('ask');
        for (const command of ['echo make-all', 'echo make.log', 'cmake --build .']) expect(verdict(command, mk), command).toBe('allow');
        expect(verdict('node --run ship', at.v)).toBe('ask');
        for (const command of ['node --run-all ship', 'node --runner ship']) expect(verdict(command, at.v), command).toBe('allow');
      });

      it('G04: round 8: a pattern for script names is taken whole, and a pattern asks past the stated number of paths', () => {
        const scripts = (g) => ({ 'package.json': JSON.stringify({ scripts: { 'build:a': 'sfdt release 1.0.0', g, lint: 'echo ok' } }) });
        expect(verdict('npm run g', project('star1', scripts('run-s build:*')))).toBe('ask');
        expect(verdict('npm run g', project('star2', scripts('concurrently "npm:build:*"')))).toBe('ask');
        expect(verdict('npm run g', project('star3', scripts('run-s --only=build:*')))).toBe('allow');
        // Ten directories: `p/*/../*` is 100 paths at its last part.
        const many = project('paths', Object.fromEntries(Array.from({ length: 10 }, (_, n) => [`p/d${n}/keep`, ''])));
        const before = { ...LIMITS };
        try {
          LIMITS.listedEntries = 100;
          expect(verdict('ls p/*/../*', many)).toBe('allow');
          LIMITS.listedEntries = 99;
          expect(answerFor('ls p/*/../*', many)?.confirm).toMatch(/a pattern in the command matches more than 99 paths/);
        } finally {
          Object.assign(LIMITS, before);
        }
      });

      it('G04: round 8: a word is tried without its variables unless only dots and slashes are left, and a link counts by the file it leads to', () => {
        // A whole variable keeps its "}" in the second form of a piece, so the path after it is found; "${#A}" and "${!A}" are whole too.
        for (const whole of ['$A', '${A}', '${#A}', '${!A}', '$1', '$@', '${10}', '${@}']) {
          expect(verdict(`bash \${D:-scripts}/${whole}ship.sh`, at.m), whole).toBe('ask');
        }
        const dots = project('dots', { 'ship.sh': SHIP, 'q/keep': '' });
        expect(verdict('cd ..; bash ship.sh', path.join(dots, 'q'))).toBe('ask');
        expect(verdict('cd $X..; bash ship.sh', path.join(dots, 'q'))).toBe('allow');
        expect(verdict('bash scripts/${NAME:-check}ship.sh', at.m)).toBe('ask'); // without `${NAME:-check}`
        if (!POSIX) return;
        const linked = project('linked', { 'scripts/ship.sh': SHIP, 'steps.txt': './scripts/ship.sh\n', 'steps.sh': './scripts/ship.sh\n' });
        symlinkSync('steps.txt', path.join(linked, 'go.sh'));
        symlinkSync('steps.sh', path.join(linked, 'go.txt'));
        expect(verdict('bash go.sh', linked)).toBe('allow');
        expect(verdict('bash go.txt', linked)).toBe('ask');
        expect(verdict('bash steps.sh', linked)).toBe('ask');
      });
    });

    it('G04: in the sfdt repository itself npm test asks', () => {
      expect(verdict('npm test', ROOT)).toBe('ask');
    });
  });

  describe('the examples docs/MCP.md gives, each through the hook process in the project the docs describe', () => {
    const BUILD_JS = 'require("child_process").execSync("./scripts/ship.sh", { stdio: "inherit" });';
    const ASKED = ['sfdt deploy --org prod', 'sfdt rollback --org prod', 'sfdt release 1.2.0', 'npm run ship', 'bash scripts/ship.sh'];
    const LET_THROUGH = ['sfdt deploy --dry-run', 'sfdt deploy --help', 'sfdt doctor', 'npm test', 'git status'];
    // [command, environment, the call a stand-in records when bash runs the command]
    const MISSED = [
      ['sf$(echo dt) deploy --org prod', {}, 'sfdt deploy --org prod'],
      ['cd "$DIR" && ./ship.sh', { DIR: 'scripts' }, 'sfdt deploy --org prod'],
      ['node build.js', {}, 'sfdt deploy --org prod'],
      ['sf project deploy start --target-org prod', {}, 'sf project deploy start --target-org prod'],
    ];
    const ASKED_FOR_NOTHING = ['echo "sfdt deploy"', 'cat scripts/ship.sh'];
    const HEADINGS = [
      '**What it asks about, for example.**',
      'In that project it lets through, with no output, calls such as',
      '**What it does not catch, for example.**',
      '**What it asks about although nothing would deploy, for example.**',
      '**Time, and input it cannot read.**',
    ];
    let dir;
    /** The part of the docs that starts at one of HEADINGS and ends at the next. */
    const part = (heading) => {
      const text = pluginDocs();
      const next = HEADINGS[HEADINGS.indexOf(heading) + 1];
      expect(text.indexOf(heading), heading).toBeGreaterThan(-1);
      expect(text.indexOf(next), next).toBeGreaterThan(text.indexOf(heading));
      return text.slice(text.indexOf(heading), text.indexOf(next));
    };

    beforeAll(() => {
      dir = path.join(root, 'doc');
      mkdirSync(path.join(dir, 'scripts'), { recursive: true });
      writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ scripts: { ship: 'sfdt deploy --org prod' } }));
      writeFileSync(path.join(dir, 'scripts', 'ship.sh'), '#!/bin/bash\nsfdt deploy --org prod\n');
      chmodSync(path.join(dir, 'scripts', 'ship.sh'), 0o755);
      writeFileSync(path.join(dir, 'build.js'), `${BUILD_JS}\n`);
    });

    it('G04: the docs describe the project of the examples as the fixture is', () => {
      const text = pluginDocs();
      expect(text).toContain('In a project whose `package.json` has the script `"ship": "sfdt deploy --org prod"` and whose `scripts/ship.sh` runs `sfdt deploy --org prod`:');
      expect(text).toContain(`\`node build.js\`, where the whole of \`build.js\` is \`${BUILD_JS}\``);
      expect(text).toContain('`cd "$DIR" && ./ship.sh`, with `DIR=scripts` in the environment');
      expect(text).toContain('These are examples, not a list of every kind.');
    });

    it.each(ASKED)('G04: docs/MCP.md gives %s as an example of what the hook asks about, and it asks (Claude Code) and denies (Codex)', (command) => {
      expect(part(HEADINGS[0])).toContain(`\`${command}\``);
      ask(command, dir);
    });

    it('G04: docs/MCP.md says the four MCP tools are asked about, sfdt_deploy with dryRun: true is let through and the other three are not', () => {
      expect(part(HEADINGS[0])).toContain(
        'a call to one of the four MCP tools. `sfdt_deploy` with `dryRun: true` is let through; the other three do not take `dryRun`, and are asked about with it as well.',
      );
      const tools = Object.keys(GATED_MCP_TOOLS);
      expect(tools).toEqual(['sfdt_deploy', 'sfdt_quick_deploy', 'sfdt_rollback', 'sfdt_release']);
      for (const tool of tools) {
        expect(runHook(mcp(tool, { confirmExecution: true })).decision?.permissionDecision, tool).toBe('ask');
        expect(runHook(mcp(tool, { confirmExecution: true }), 'codex').decision?.permissionDecision, tool).toBe('deny');
        const dry = runHook(mcp(tool, { dryRun: true }));
        if (tool === 'sfdt_deploy') expect(dry.decision, tool).toBeNull();
        else {
          expect(dry.decision?.permissionDecision, tool).toBe('ask');
          expect(hasDryRun(tool), tool).toBe(false);
        }
      }
    });

    it.each(LET_THROUGH)('G04: docs/MCP.md gives %s as an example of what the hook lets through, and it does, with no output', (command) => {
      expect(part(HEADINGS[1])).toContain(`\`${command}\``);
      pass(command, dir);
      expect(runHook(bash(command, dir), 'codex').decision, command).toBeNull();
    });

    it.each(MISSED)('G04: docs/MCP.md gives %s as an example of what the hook does not catch, and it lets it through', (command) => {
      expect(part(HEADINGS[2])).toContain(`\`${command}\``);
      pass(command, dir);
      expect(runHook(bash(command, dir), 'codex').decision, command).toBeNull();
    });

    it.skipIf(!POSIX)('G04: each example of what the hook does not catch reaches a deploy when bash runs it with stand-ins for sfdt and sf', () => {
      // Stand-ins that record their call and do nothing else, first on the PATH.
      const bin = path.join(root, 'doc-bin');
      const log = path.join(root, 'doc-standin.log');
      mkdirSync(bin, { recursive: true });
      for (const name of ['sfdt', 'sf']) {
        writeFileSync(path.join(bin, name), `#!/bin/sh\necho "${name} $*" >> "$STANDIN_LOG"\n`);
        chmodSync(path.join(bin, name), 0o755);
      }
      const PATH = [bin, path.dirname(process.execPath), '/usr/bin', '/bin'].join(':');
      const inBash = (command, env = {}) => {
        writeFileSync(log, '');
        const r = spawnSync('bash', ['-c', command], { cwd: dir, env: { PATH, STANDIN_LOG: log, ...env }, encoding: 'utf-8', timeout: 20000 });
        expect(r.status, `${command}: ${r.stderr}`).toBe(0);
        return readFileSync(log, 'utf-8').trim();
      };
      for (const [command, env, recorded] of MISSED) expect(inBash(command, env), command).toBe(recorded);
      // The two the hook asks about although nothing would deploy record nothing.
      for (const command of ASKED_FOR_NOTHING) expect(inBash(command), command).toBe('');
    }, 60000);

    it.each(ASKED_FOR_NOTHING)('G04: docs/MCP.md gives %s as an example of what the hook asks about although nothing would deploy, and it asks', (command) => {
      expect(part(HEADINGS[3])).toContain(`\`${command}\``);
      ask(command, dir);
    });

    it('G04: docs/MCP.md says the tests cover hook input that is not a tool call, and the hook blocks it with exit code 2', () => {
      expect(pluginDocs()).toContain(
        'The tests also cover hook input that is not a tool call (not JSON, no tool name, a `Bash` call with no command string): the hook blocks it with exit code 2.',
      );
      for (const stdin of ['not json', JSON.stringify({ tool_input: { command: 'sfdt deploy' } }), JSON.stringify({ tool_name: 'Bash', tool_input: {} })]) {
        for (const agent of ['claude', 'codex']) {
          const r = runHook(stdin, agent);
          expect(r.code, stdin).toBe(2);
          expect(r.decision, stdin).toBeNull();
        }
      }
    });
  });

  it("G04: the hook's lists of deploy, rollback and release options match the command catalog", () => {
    const catalog = readJson(ROOT, 'generated', 'commands.json').commands;
    for (const id of ['deploy', 'rollback', 'release']) {
      const cmd = catalog.find((c) => c.id === id);
      const value = [];
      const flag = [];
      for (const opt of cmd.options) {
        const takesValue = /[<[]/.test(opt.flags);
        for (const name of opt.flags.replace(/[<[].*$/, '').split(/[,|\s]+/).filter(Boolean)) {
          (takesValue ? value : flag).push(name);
        }
      }
      expect([...SFDT_OPTIONS[id].value].sort(), `${id}: options that take a value`).toEqual(value.sort());
      expect([...SFDT_OPTIONS[id].flag].sort(), `${id}: flags`).toEqual(flag.sort());
      expect(cmd.subcommands, `${id} has no subcommands the hook would need to know`).toEqual([]);
    }
  });

  it.each([
    ['not json', 'garbage on stdin'],
    ['', 'empty stdin'],
    ['[]', 'not an object'],
    [JSON.stringify({ tool_name: 'Bash', tool_input: {} }), 'Bash call without a command'],
    [JSON.stringify({ tool_name: 'Bash', tool_input: { command: 42 } }), 'command is not a string'],
    [JSON.stringify({ tool_input: { command: 'sfdt deploy' } }), 'no tool name'],
  ])('G04: fails closed (blocks) on input it cannot parse: %s', (stdin) => {
    const { code, stderr } = runHook(stdin);
    expect(code).toBe(2);
    expect(stderr).toMatch(/sfdt/);
  });

  it('G04: in Codex, which has no ask, the hook denies with the reason instead', () => {
    const { code, decision } = runHook(bash('sfdt deploy --smart', at.project), 'codex');
    expect(code).toBe(0);
    expect(decision.permissionDecision).toBe('deny');
    expect(decision.permissionDecisionReason).toMatch(/sfdt deploy/);
    expect(runHook(bash('sfdt audit all --json', at.project), 'codex').decision).toBeNull();
    // An unknown agent gets the stricter answer.
    expect(runHook(bash('sfdt deploy', at.project), 'other').decision.permissionDecision).toBe('deny');
  });

  it('G04: a call named shell or exec_command is read as a shell command; a PowerShell call is not checked, as the docs say', () => {
    const call = (tool_name, command) => JSON.stringify({ hook_event_name: 'PreToolUse', tool_name, tool_input: { command }, cwd: at.project });
    for (const tool of ['shell', 'exec_command']) {
      expect(runHook(call(tool, 'sfdt deploy --smart'), 'codex').decision.permissionDecision, tool).toBe('deny');
      expect(runHook(call(tool, ['bash', '-lc', 'sfdt deploy --smart']), 'codex').decision.permissionDecision, tool).toBe('deny');
      expect(runHook(call(tool, 'sfdt audit all --json'), 'codex').decision, tool).toBeNull();
    }
    // Not covered: no matcher sends it, and the script lets it through unread.
    const powershell = runHook(call('PowerShell', 'sfdt deploy --smart'));
    expect(powershell.code).toBe(0);
    expect(powershell.decision).toBeNull();
  });

  it('G04: MCP calls to sfdt_deploy, sfdt_quick_deploy, sfdt_rollback and sfdt_release need confirmation; a dry run does not', () => {
    for (const tool of ['sfdt_deploy', 'sfdt_quick_deploy', 'sfdt_rollback', 'sfdt_release']) {
      const { decision } = runHook(mcp(tool, { confirmExecution: true }));
      expect(decision?.permissionDecision, tool).toBe('ask');
    }
    expect(runHook(mcp('sfdt_deploy', { dryRun: true })).decision).toBeNull();
    expect(runHook(mcp('sfdt_audit', {})).decision).toBeNull();
    // A gated tool whose input is not an object is not a dry run: ask.
    expect(runHook(mcp('sfdt_rollback', 'x')).decision?.permissionDecision).toBe('ask');
  });

  // Only a tool whose schema has dryRun and whose handler honours it may pass on dryRun: true.
  // The others ignore the field, so a "dry run" through them is a real change.
  const MCP_TOOLS = readJson(ROOT, 'generated', 'mcp-tools.json').tools;
  const hasDryRun = (tool) => MCP_TOOLS.find((t) => t.name === tool).inputProperties.includes('dryRun');

  it('G04: sfdt_deploy with dryRun: true passes, because its schema has dryRun and it validates only', () => {
    expect(hasDryRun('sfdt_deploy')).toBe(true);
    expect(runHook(mcp('sfdt_deploy', { targetOrg: 'prod', dryRun: true })).decision).toBeNull();
    expect(runHook(mcp('sfdt_deploy', { targetOrg: 'prod', smart: true, dryRun: true })).decision).toBeNull();
    // Only a real boolean counts.
    expect(runHook(mcp('sfdt_deploy', { targetOrg: 'prod', dryRun: 'true', confirmExecution: true })).decision?.permissionDecision).toBe('ask');
  });

  it.each(['sfdt_quick_deploy', 'sfdt_rollback', 'sfdt_release'])(
    'G04: %s with dryRun: true still asks, because the tool has no dryRun input and would run for real',
    (tool) => {
      expect(hasDryRun(tool)).toBe(false);
      const { decision } = runHook(mcp(tool, { dryRun: true, confirmExecution: true }));
      expect(decision?.permissionDecision).toBe('ask');
      expect(runHook(mcp(tool, { dryRun: true, confirmExecution: true }), 'codex').decision?.permissionDecision).toBe('deny');
    },
  );
});
