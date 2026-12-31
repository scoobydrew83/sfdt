import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ESLint } from 'eslint';
import { createGitRepo, gitEnv } from './helpers/git-repo.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');

let dir;
beforeEach(() => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sfdt-tools-')));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

/** Put files into a stand-in repository that holds a copy of one tool, and run that copy. */
function put(root, files) {
  for (const [file, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), content);
  }
}
function runTool(root, tool) {
  put(root, { [`tools/${tool}`]: read('tools', tool) });
  if (!fs.existsSync(path.join(root, 'node_modules'))) fs.symlinkSync(path.join(ROOT, 'node_modules'), path.join(root, 'node_modules'), 'dir');
  const r = spawnSync(process.execPath, [path.join(root, 'tools', tool)], { cwd: root, encoding: 'utf8' });
  return { code: r.status, text: r.stdout + r.stderr };
}

describe('check-features-edits', () => {
  const entry = (id) => ({ id, category: 'c', description: 'd', steps: ['s'], passes: false, evidence: null });
  const features = (...ids) => `${JSON.stringify({ features: ids.map(entry) }, null, 2)}\n`;

  it('compares with the closest branch, so entries added on develop are not this branch\'s edits', async () => {
    const repo = await createGitRepo();
    try {
      const root = repo.root;
      await repo.write('FEATURES.json', features('F1'));
      repo.commit('first');
      repo.git('branch', '-M', 'main');
      repo.git('checkout', '-q', '-b', 'develop');
      await repo.write('FEATURES.json', features('F1', 'F2'));
      spawnSync('git', ['commit', '-qam', 'second'], { cwd: root, env: gitEnv({ GIT_COMMITTER_DATE: '2040-01-01T00:00:00Z' }) });
      repo.git('checkout', '-q', '-b', 'feature');
      expect(runTool(root, 'check-features-edits.mjs')).toMatchObject({ code: 0 });
      await repo.write('FEATURES.json', features('F1', 'F2').replace('"category": "c"', '"category": "x"'));
      expect(runTool(root, 'check-features-edits.mjs').text).toContain('edited a locked field');
    } finally {
      await repo.cleanup();
    }
  });

  it('lets a line with only brackets change, since every real edit also changes a keyed line', async () => {
    const repo = await createGitRepo();
    try {
      const root = repo.root;
      await repo.write('FEATURES.json', features('F1'));
      repo.commit('first');
      repo.git('branch', '-M', 'main');
      await repo.write('FEATURES.json', features('F1').replace(/\}\n$/, ' }\n'));
      expect(runTool(root, 'check-features-edits.mjs')).toMatchObject({ code: 0 });
    } finally {
      await repo.cleanup();
    }
  });
});

it('check-node-version-consistency refuses a locked dependency that excludes our minimum, but not an optional one', () => {
  const lock = (extra) => JSON.stringify({ packages: { 'node_modules/strict': { version: '1.0.0', engines: { node: '>=99' }, ...extra } } });
  put(dir, {
    'package.json': '{"engines":{"node":">=22.15.0"}}',
    Dockerfile: 'FROM node:22-slim\n',
    'src/commands/ci.js': "options.node || '22'",
    'action.yml': "node-version:\n    default: '22'\n",
    'package-lock.json': lock({ optional: true }),
  });
  expect(runTool(dir, 'check-node-version-consistency.mjs')).toMatchObject({ code: 0 });
  put(dir, { 'package-lock.json': lock({}) });
  expect(runTool(dir, 'check-node-version-consistency.mjs').text).toContain('strict@1.0.0 requires node ">=99"');
});

it('check-package-internal-paths sees a bare projectRoot, and past the brackets of process.cwd()', () => {
  put(dir, {
    'src/a.js': "path.join(projectRoot, 'scripts/x.sh');\n",
    'src/b.js': "path.resolve(process.cwd(), 'scripts/x.sh');\n",
  });
  const { code, text } = runTool(dir, 'check-package-internal-paths.mjs');
  expect(code).toBe(1);
  expect(text).toContain('src/a.js:1');
  expect(text).toContain('src/b.js:1');
});

it('record-verdict escalates on the third failure in a row, counting the one being recorded', () => {
  const record = () => {
    const r = spawnSync(
      process.execPath,
      [path.join(ROOT, 'tools/record-verdict.mjs'), '--json', '--log-dir', path.join(dir, 'logs'), '--telemetry', path.join(dir, 't.jsonl'), '--private-telemetry', path.join(dir, 'none', 't.jsonl')],
      { cwd: dir, encoding: 'utf8', input: 'VERDICT: FAIL\nPHASE: 1\n' },
    );
    return JSON.parse(r.stdout).recorded.map((row) => row.type);
  };
  expect([record(), record(), record()]).toEqual([['verdict'], ['verdict'], ['verdict', 'escalation']]);
});

describe('surface parity workflow', () => {
  const workflow = () => read('.claude/workflows/sfdt-surface-parity.js');

  it('parity-args finds the catalog from any working directory, for surfaces the workflow knows', () => {
    const r = spawnSync(process.execPath, [path.join(ROOT, '.claude/workflows/parity-args.mjs')], { cwd: dir, encoding: 'utf8' });
    const table = workflow().match(/const SURFACE_DIR = \{([\s\S]*?)\n\}/)[1];
    const known = [...table.matchAll(/^ {2}(\w+):/gm)].map((m) => m[1]);
    const surfaces = JSON.parse(r.stdout).map((s) => s.surface);
    expect(surfaces.length).toBeGreaterThan(0);
    expect(known).toEqual(expect.arrayContaining(surfaces));
  });

  it('parity-args drops a surface without gaps, for which an agent could still invent verdicts', async () => {
    const { buildArgs } = await import('../.claude/workflows/parity-args.mjs');
    const commands = [{ id: 'deploy', surfaces: { cli: true, gui: true } }];
    expect(buildArgs(commands, ['gui', 'chrome']).map((s) => s.surface)).toEqual(['chrome']);
  });

  it('drops ids an agent made up, and reports undocumented gaps without a refutation', async () => {
    const claims = ['REAL_GAP', 'UNDOCUMENTED'].flatMap((verdict) =>
      ['known', 'invented'].map((name) => ({ id: `${name}-${verdict}`, verdict, reason: 'r', evidence: 'e' })));
    const refuted = [];
    const agent = async (prompt, { phase, label }) => {
      if (phase === 'Intent') return { inclusionRule: 'x', ruleEvidence: 'y', classified: claims };
      if (phase === 'Refute') return refuted.push(label), { refuted: true, argument: 'a', evidence: 'e' };
      return prompt;
    };
    const parallel = (jobs) => Promise.all(jobs.map((job) => job()));
    const pipeline = (items, first, second) => Promise.all(items.map(async (item) => second(await first(item), item)));
    const body = workflow().replace('export const meta', 'const meta');
    const run = new Function('args', 'agent', 'parallel', 'pipeline', 'log', 'phase', `return (async () => {${body}\n})()`);
    const args = [{ surface: 'gui', gaps: ['REAL_GAP', 'UNDOCUMENTED'].map((v) => ({ id: `known-${v}`, mcpTools: [] })) }];
    const result = await run(args, agent, parallel, pipeline, () => {}, () => {});
    expect(refuted).toEqual(['refute:gui/known-REAL_GAP']);
    expect(result.drift.map((c) => c.id)).toEqual(['known-UNDOCUMENTED']);
  });
});

describe('build and lint configuration', () => {
  it('the linter keeps session access out of feature and UI code', async () => {
    const eslint = new ESLint({ cwd: ROOT });
    for (const folder of ['features', 'ui']) {
      const code = 'export const a = () => [chrome.cookies, getSidForUrls(), getSessionDetails()];\n';
      const [result] = await eslint.lintText(code, { filePath: path.join(ROOT, 'extension', folder, 'guard-check.ts') });
      expect(result.messages.filter((m) => m.ruleId === 'no-restricted-syntax'), folder).toHaveLength(3);
    }
  });

  it('U147: the linter keeps the sign-in of the extension out of feature and UI code', async () => {
    const eslint = new ESLint({ cwd: ROOT });
    for (const folder of ['features', 'ui']) {
      const code = 'export const a = () => chrome.identity.launchWebAuthFlow({ url: "https://example.com", interactive: true });\n';
      const [result] = await eslint.lintText(code, { filePath: path.join(ROOT, 'extension', folder, 'guard-check.ts') });
      const messages = result.messages.filter((m) => m.ruleId === 'no-restricted-syntax');
      expect(messages, folder).toHaveLength(1);
      expect(messages[0].message).toMatch(/worker-only/);
    }
  });

  it('the dashboard bundle ships the licenses of what it bundles', async () => {
    const { default: config } = await import('../gui/vite.config.js');
    expect(config.build.license).toEqual({ fileName: 'THIRD_PARTY_LICENSES.md' });
  });

  it('jsdom is declared at the root as well, where vitest looks for it', () => {
    const range = (file) => JSON.parse(read(file)).devDependencies.jsdom;
    expect(range('package.json')).toBeDefined();
    expect(range('package.json')).toBe(range('gui/package.json'));
  });

  it('the VS Code bundle is a .cjs file, because its package is an ES module package', () => {
    const { main, type } = JSON.parse(read('vscode/package.json'));
    const outfile = read('vscode/esbuild.mjs').match(/outfile: '([^']+)'/)[1];
    expect(type).toBe('module');
    expect(outfile).toMatch(/\.cjs$/);
    expect(path.normalize(main)).toBe(outfile);
  });
});

it('the dashboard page list loads in plain Node, where the catalog generator reads it', () => {
  const file = new URL('../gui/src/routes.js', import.meta.url).href;
  const run = spawnSync(process.execPath, ['-e', `import(${JSON.stringify(file)}).then((m) => console.log(m.GUI_ROUTES.length > 0))`], { encoding: 'utf8' });
  expect(run.stdout.trim()).toBe('true');
});
