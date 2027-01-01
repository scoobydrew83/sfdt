import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Command } from 'commander';
import request from 'supertest';
import { createGuiApp } from '../../src/lib/gui-server/index.js';
import { registerSkillsCommand } from '../../src/commands/skills.js';
import { registerFeatureFlagsCommand } from '../../src/commands/feature-flags.js';
import { registerTestCommand } from '../../src/commands/test.js';
import { runCiInit } from '../../src/commands/ci.js';
import { gatherLatestTestResults, readDeployHistory, readLatestPreflight, readLatestTestRuns } from '../../src/lib/ai-context.js';
import { assertOwnFile } from '../../src/lib/safe-path.js';
import { archiveSnapshot, writeLog, writeRawLog } from '../../src/lib/log-writer.js';
import { saveSummarySnapshot } from '../../src/lib/pr-summary.js';
import { queryRuns, recordRun } from '../../src/lib/run-history.js';
import { recordIntent } from '../../src/lib/ledger.js';
import { writePool } from '../../src/lib/scratch-pool.js';
import { setPromptOverride } from '../../src/lib/prompts.js';
import { cleanupParkedResults, getParkedResult, parkIfNeeded } from '../../src/lib/mcp-parking.js';
import { assertScriptResults, runScript } from '../../src/lib/script-runner.js';
import { exportDataSet } from '../../src/lib/data-runner.js';
import { generateDocs } from '../../src/lib/doc-generator.js';
import { persistApexGuruSnapshot } from '../../src/lib/apexguru-runner.js';

vi.mock('../../src/lib/org-inventory.js', async (original) => ({
  ...(await original()),
  scanOrg: async (org) => ({ timestamp: '', org, inventory: { ApexClass: ['A'] }, summary: { totalTypes: 1, totalMembers: 1 }, notCovered: { failed: [], unlistable: [], folders: [] } }),
}));
vi.mock('../../src/lib/compare-run.js', async (original) => ({
  ...(await original()),
  runCompare: async (_config, { source, target }) => ({ date: '', source, target, contentCompared: false, items: [], notCompared: [] }),
}));

let top;
let project;
let outside;
const link = (at, to) => {
  fs.mkdirSync(path.dirname(path.join(project, at)), { recursive: true });
  fs.symlinkSync(to, path.join(project, at));
};
const logs = () => path.join(project, 'logs');

beforeEach(() => {
  top = fs.mkdtempSync(path.join(os.tmpdir(), 'sfdt-own-'));
  project = path.join(top, 'project');
  outside = path.join(top, 'outside');
  fs.mkdirSync(path.join(project, '.sfdt'), { recursive: true });
  fs.mkdirSync(outside);
  fs.writeFileSync(path.join(project, 'sfdx-project.json'), '{}');
  fs.writeFileSync(path.join(outside, 'keep'), 'KEEP');
});
afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(top, { recursive: true, force: true });
});

describe('assertOwnFile', () => {
  it('allows files in the project, new folders, and a log folder that is set outside every project', () => {
    for (const file of [path.join(logs(), 'a/b/c.json'), path.join(project, '.sfdt/config.json'), path.join(outside, 'logs/x.json')]) {
      expect(() => assertOwnFile(file)).not.toThrow();
    }
  });

  it('refuses a linked file, a linked folder and a link that leads nowhere', () => {
    link('logs/a.json', '../../outside/keep');
    link('linked', '../outside');
    link('dangling', '../outside/none');
    expect(() => assertOwnFile(path.join(logs(), 'a.json'))).toThrow(/a\.json: symlinks are not allowed/);
    expect(() => assertOwnFile(path.join(project, 'linked/new/a.json'))).toThrow(/outside the project/);
    expect(() => assertOwnFile(path.join(project, 'dangling/a.json'))).toThrow(/outside the project/);
  });

  it('refuses a linked folder that has project files of its own', () => {
    fs.writeFileSync(path.join(outside, 'sfdx-project.json'), '{}');
    link('logs', '../outside');
    expect(() => assertOwnFile(path.join(logs(), 'a.json'))).toThrow(/outside the project/);
  });

  it('works in a project that is itself opened through a link', () => {
    fs.symlinkSync(project, path.join(top, 'alias'));
    expect(() => assertOwnFile(path.join(top, 'alias/logs/a.json'))).not.toThrow();
  });
});

describe('a script does not start when its results would go through a link', () => {
  it.each([
    ['ops/drift.sh', 'logs/drift-latest.json', 'keep'],
    ['ops/rollback.sh', 'logs/rollback-backups', ''],
    ['core/enhanced-test-runner.sh', 'logs/test-results', ''],
  ])('%s', async (script, at, target) => {
    expect(() => assertScriptResults(script, { _projectRoot: project })).not.toThrow();
    link(at, path.join('../../outside', target));
    await expect(runScript(script, { _projectRoot: project, logDir: logs() })).rejects.toThrow(/outside the project|not allowed/);
  });
});

describe('sfdt writes none of its own files through a link in the repository', () => {
  const config = () => ({ _projectRoot: project, _configDir: path.join(project, '.sfdt'), logDir: logs() });
  const writers = {
    'a log': ['logs', () => writeLog(logs(), 'quality', {}, {})],
    'a raw log': ['logs/deploy-results', () => writeRawLog(logs(), 'deploy', 'x')],
    'a snapshot': ['logs/audit-results', () => archiveSnapshot(logs(), 'audit-results', {})],
    'a run': ['logs', () => recordRun(logs(), { type: 'audit' })],
    'the ledger': ['logs', () => recordIntent(logs(), { org: 'o', kind: 'k', target: 't', summary: 's' })],
    'the ApexGuru result': ['logs', () => persistApexGuruSnapshot(config(), { findings: [] })],
    'the scratch pool': ['.sfdt', () => writePool(config(), { members: [] })],
    'a prompt': ['.sfdt', () => setPromptOverride('review', 'x', config()._configDir)],
    'a parked result': ['.sfdt/cache', () => parkIfNeeded('x'.repeat(100), { ...config(), mcp: { parking: { enabled: true, thresholdBytes: 1 } } })],
  };

  it.each(Object.keys(writers))('%s', async (name) => {
    const [folder, write] = writers[name];
    if (folder === '.sfdt') fs.rmdirSync(path.join(project, '.sfdt'));
    link(folder, path.relative(path.dirname(path.join(project, folder)), outside));
    await Promise.resolve().then(write).catch((err) => expect(err.message).toMatch(/outside the project|not allowed/));
    expect(fs.readdirSync(outside)).toEqual(['keep']);
  });

  it.each(['history.db', 'history.db-journal'])('the run history, when %s is a link', async (name) => {
    link(`logs/${name}`, '../../outside/keep');
    await recordRun(logs(), { type: 'audit' });
    expect(queryRuns(logs())).toEqual([]);
    expect(fs.readFileSync(path.join(outside, 'keep'), 'utf8')).toBe('KEEP');
    expect(fs.existsSync(path.join(logs(), 'history.db')) && name !== 'history.db').toBe(false);
  });

  it('the generated docs', async () => {
    link('docs/index.md', '../../outside/keep');
    await expect(generateDocs(config())).rejects.toThrow(/not allowed/);
    expect(fs.readFileSync(path.join(outside, 'keep'), 'utf8')).toBe('KEEP');
  });

  it.each([['data', ''], ['data/Account.json', 'keep']])('an exported data set, when %s is a link', async (at, target) => {
    fs.mkdirSync(path.join(project, '.sfdt/data/qa'), { recursive: true });
    fs.writeFileSync(path.join(project, '.sfdt/data/qa/queries.json'), '["SELECT Id FROM Account"]');
    link(path.join('.sfdt/data/qa', at), path.join(outside, target));
    await expect(exportDataSet(config(), 'qa', 'no-such-org')).rejects.toThrow(/outside the project|not allowed/);
    expect(fs.readdirSync(outside)).toEqual(['keep']);
  });

  it('the results of the unified logic tests', async () => {
    fs.writeFileSync(path.join(project, '.sfdt/config.json'), JSON.stringify({ projectName: 'x', defaultOrg: 'no-such-org', features: {} }));
    link('logs/logic-results', outside);
    vi.spyOn(process, 'cwd').mockReturnValue(project);
    const err = vi.spyOn(console, 'error').mockReturnValue(undefined);
    const program = new Command().exitOverride();
    registerTestCommand(program);
    await program.parseAsync(['node', 'sfdt', 'test', '--logic']).catch((e) => console.error(e.message));
    expect(err.mock.calls.join('')).toMatch(/outside the project/);
    process.exitCode = undefined;
    expect(fs.readdirSync(outside)).toEqual(['keep']);
  });

  it('a CI template of its own', async () => {
    link('.sfdt/ci/gitlab-monitor.yml', path.join(outside, 'keep'));
    vi.spyOn(process, 'cwd').mockReturnValue(project);
    const out = vi.spyOn(process.stdout, 'write').mockReturnValue(true);
    await runCiInit({ provider: 'gitlab', type: 'monitor', org: 'dev', force: true, json: true });
    expect(out.mock.calls.join('')).toMatch(/symlinks are not allowed/);
    process.exitCode = undefined;
    expect(fs.readFileSync(path.join(outside, 'keep'), 'utf8')).toBe('KEEP');
  });

  it('and removes no old parked result through one', async () => {
    fs.writeFileSync(path.join(outside, 'old.json'), '{}');
    fs.utimesSync(path.join(outside, 'old.json'), 0, 0);
    link('.sfdt/cache/parked', '../../../outside');
    await expect(cleanupParkedResults(config())).rejects.toThrow(/outside the project/);
    expect(fs.existsSync(path.join(outside, 'old.json'))).toBe(true);
  });

  it('the result of the quality gate, which is a file of a fixed name', async () => {
    link('logs/quality-gate-latest.json', '../../outside/keep');
    expect(await saveSummarySnapshot(config(), 'quality', { passed: true })).toBeNull();
    expect(fs.readFileSync(path.join(outside, 'keep'), 'utf8')).toBe('KEEP');
  });

  it('and does not remove the feature flags through one', async () => {
    fs.rmdirSync(path.join(project, '.sfdt'));
    fs.writeFileSync(path.join(outside, 'feature-flags.json'), '{}');
    link('.sfdt', '../outside');
    vi.spyOn(process, 'cwd').mockReturnValue(project);
    vi.spyOn(console, 'error').mockReturnValue(undefined);
    vi.spyOn(process.stdout, 'write').mockReturnValue(true);
    const program = new Command().exitOverride();
    registerFeatureFlagsCommand(program);
    await program.parseAsync(['node', 'sfdt', 'feature-flags', 'clear', '--remove', '--json']);
    process.exitCode = undefined;
    expect(fs.readdirSync(outside).sort()).toEqual(['feature-flags.json', 'keep']);
  });

  it.each([
    ['logs/test-results/latest.json', gatherLatestTestResults, ''],
    ['logs/test-results/1.json', gatherLatestTestResults, ''],
    ['logs/test-results/1.json', readLatestTestRuns, []],
    ['logs/preflight-latest.json', readLatestPreflight, null],
    ['logs/preflight_1.json', readLatestPreflight, null],
    ['logs/deploy-history.json', readDeployHistory, []],
  ])('and gives an AI prompt nothing from a linked %s', async (at, read, nothing) => {
    const secret = JSON.stringify([{ secret: 1, result: { summary: { passing: 1 } } }]);
    const text = at.includes('history') ? secret : secret.slice(1, -1);
    fs.writeFileSync(path.join(outside, 'secret'), text);
    link(at, path.join(outside, 'secret'));
    expect(await read(config())).toEqual(nothing);
    fs.unlinkSync(path.join(project, at));
    fs.writeFileSync(path.join(project, at), text);
    expect(await read(config())).not.toEqual(nothing);
  });

  it('and gives a model no parked result from one', async () => {
    const id = '0'.repeat(8) + '-0000-0000-0000-' + '0'.repeat(12);
    link(`.sfdt/cache/parked/${id}.json`, path.join(outside, 'keep'));
    await expect(getParkedResult(`parked://${id}`, config())).rejects.toThrow(/not allowed/);
  });

  it('and still writes them in an ordinary project', async () => {
    for (const [, write] of Object.values(writers)) await write();
    expect(await saveSummarySnapshot(config(), 'quality', { passed: true })).toBe(path.join(logs(), 'quality-gate-latest.json'));
    expect(fs.readdirSync(logs()).length).toBeGreaterThan(4);
  });
});

describe('the dashboard', () => {
  const send = async (method, url, body) => {
    const app = createGuiApp({ _projectRoot: project, _configDir: path.join(project, '.sfdt'), logDir: logs(), features: {} }, '1.0.0', 7654);
    const res = await request(app)[method](url).set('Authorization', `Bearer ${app.launchToken}`).send(body);
    app.cleanup?.();
    return res;
  };
  const compare = () => send('post', '/api/compare', { source: 'a', target: 'b' });
  const remove = () => send('delete', '/api/test-runs/run.json');

  it('does not write the result of Compare through a link', async () => {
    link('logs/compare-latest.json', '../../outside/keep');
    expect((await compare()).status).toBe(500);
    expect(fs.readFileSync(path.join(outside, 'keep'), 'utf8')).toBe('KEEP');
  });

  it('does not delete a test run through a linked folder', async () => {
    fs.writeFileSync(path.join(outside, 'run.json'), '{}');
    link('logs/test-results', '../../outside');
    expect((await remove()).status).toBe(500);
    expect(fs.existsSync(path.join(outside, 'run.json'))).toBe(true);
  });

  it('still does both in an ordinary project', async () => {
    fs.mkdirSync(path.join(logs(), 'test-results'), { recursive: true });
    fs.writeFileSync(path.join(logs(), 'test-results/run.json'), '{}');
    expect((await compare()).status).toBe(200);
    expect((await remove()).status).toBe(200);
    expect(fs.readdirSync(path.join(logs(), 'test-results'))).toEqual([]);
    expect(fs.existsSync(path.join(logs(), 'compare-latest.json'))).toBe(true);
  });
});

describe('sfdt skills export', () => {
  const run = async (...args) => {
    vi.spyOn(process, 'cwd').mockReturnValue(project);
    vi.spyOn(console, 'log').mockReturnValue(undefined);
    const err = vi.spyOn(console, 'error').mockReturnValue(undefined);
    const program = new Command().exitOverride();
    registerSkillsCommand(program);
    await program.parseAsync(['node', 'sfdt', 'skills', 'export', ...args]);
    process.exitCode = undefined;
    return err.mock.calls.join('');
  };

  it.each([
    ['agents', 'AGENTS.md', 'keep'], ['agents', 'llms.txt', 'keep'], ['agents', '.agents', ''], ['agents', '.agents/skills/sf-deploy', ''],
    ['claude', '.claude/skills', ''], ['pack', 'sfdt-skills-pack', ''], ['pack', 'sfdt-skills-pack/skills', ''], ['pack', 'sfdt-skills-pack/manifest.json', 'keep'],
  ])('%s: writes and removes nothing through a linked %s', async (target, at, to) => {
    link(at, path.join(outside, to));
    expect(await run('--target', target)).toMatch(/outside the project|Cannot overwrite non-directory/);
    expect(fs.readdirSync(outside)).toEqual(['keep']);
    expect(fs.readFileSync(path.join(outside, 'keep'), 'utf8')).toBe('KEEP');
  });

  it('still follows links that stay in the project', async () => {
    fs.writeFileSync(path.join(project, 'CLAUDE.md'), '# Mine\n');
    link('AGENTS.md', 'CLAUDE.md');
    fs.mkdirSync(path.join(project, '.claude/skills'), { recursive: true });
    link('.agents/skills', '../.claude/skills');
    expect(await run('--target', 'agents')).toBe('');
    expect(fs.readFileSync(path.join(project, 'CLAUDE.md'), 'utf8')).toMatch(/^# Mine[\s\S]*sfdt agent skills/);
    expect(fs.readdirSync(path.join(project, '.claude/skills')).length).toBeGreaterThan(3);
  });
});

describe('functions and routes that write or remove without a link check', () => {
  const WRITES = /\b(?:fs|fsExtra|fsp)\.(?:outputJson|outputFile|writeJson|writeFile|appendFile|createWriteStream|copy|move|ensureFile|remove|unlink|rm|emptyDir)(?:Sync)?\((?!tmpDir)|new DatabaseSync\(/;
  const START = /^(?=(?:export |async |function | {2}app\.(?:get|post|put|patch|delete)\())/m;
  const WITHOUT_OWN_FILES = [
    'commands/deploy.js', 'commands/docs.js', 'commands/events.js', 'commands/ui.js',
    'lib/apex-runner.js', 'lib/api-callers.js', 'lib/automation-runner.js', 'lib/bridge/token.js', 'lib/ci-doctor.js', 'lib/code-analyzer-run.js', 'lib/file-lock.js', 'lib/git-objects.js',
    'lib/ledger.js', 'lib/mcp-server.js', 'lib/native-host.js', 'lib/parallel-retrieve.js', 'lib/pull-cache.js',
    'lib/retrofit-pull-request.js', 'lib/review-runner.js',
    'lib/smart-deploy.js', 'lib/soql-runner.js', 'lib/throwaway-project.js',
  ];

  it('are only in files that write none of the files of sfdt in a project, or whose callers check', () => {
    const src = path.resolve('src');
    const found = fs.readdirSync(src, { recursive: true }).filter((file) => file.endsWith('.js')).filter((file) => {
      const text = fs.readFileSync(path.join(src, file), 'utf8');
      return text.split(START).some((part) => WRITES.test(part) && !/assertOwnFile|assertNoLinkOut|Contained/.test(part));
    });
    expect(found.map((file) => file.split(path.sep).join('/')).sort()).toEqual(WITHOUT_OWN_FILES);
  });
});
