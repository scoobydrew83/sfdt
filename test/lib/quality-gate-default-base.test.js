import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import path from 'node:path';
import os from 'node:os';
import fs from 'fs-extra';

vi.mock('execa', async (orig) => {
  const real = await orig();
  return { ...real, execa: vi.fn(real.execa) };
});
import { execa } from 'execa';
import { runQualityGate } from '../../src/lib/quality-gate.js';
import { loadSummary, renderQualitySummary } from '../../src/lib/pr-summary.js';

const realExeca = (await vi.importActual('execa')).execa;
let top;
let root;

const git = async (...args) =>
  (await realExeca('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd: root })).stdout;
const write = (name, value) => fs.outputFile(path.join(root, name), typeof value === 'string' ? value : JSON.stringify(value));
const commit = async (files) => {
  for (const [name, value] of Object.entries(files)) await write(name, value);
  await git('add', '-A');
  await git('commit', '-q', '--allow-empty', '-m', 'change');
};
const project = (replacements) => ({ packageDirectories: [{ path: 'force-app', default: true }], ...(replacements && { replacements }) });
const pushed = async (branch) => git('update-ref', `refs/remotes/origin/${branch}`, 'HEAD');
const gate = (options = {}, config = {}) =>
  runQualityGate({ _projectRoot: root, logDir: path.join(root, 'logs'), packageDirectories: [{ path: 'force-app' }], ...config }, options);

const ENTRY = { filename: 'force-app/A.cls', stringToReplace: 'x', replaceWithFile: 'text/code.txt' };
const OTHER = { glob: '**/*.xml', stringToReplace: 'y', replaceWithEnv: 'Y' };

beforeEach(async () => {
  top = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'sfdt-gate-base-')));
  root = top;
  execa.mockImplementation(async (cmd, args, options) => {
    if (cmd !== 'sf') return realExeca(cmd, args, options);
    await fs.outputJson(args[args.indexOf('--output-file') + 1], { runDir: `${root}/`, violations: [] });
    return { exitCode: 0, stdout: '', stderr: '' };
  });
  await git('init', '-q', '-b', 'main');
  await commit({ 'sfdx-project.json': project([ENTRY, OTHER]), 'force-app/A.cls': 'class A {}', 'text/code.txt': 'safe', '.gitignore': 'logs\n' });
});

afterEach(() => fs.remove(top));

async function onABranch(files) {
  await git('tag', 'base');
  await commit(files);
}

it.each([
  ['a new entry', { 'sfdx-project.json': project([ENTRY, OTHER, { ...ENTRY, filename: 'B.cls' }]) }, ['B.cls (text/code.txt)']],
  ['a changed entry', { 'sfdx-project.json': project([ENTRY, { ...OTHER, stringToReplace: 'z' }]) }, ['**/*.xml (Y)']],
  ['another order', { 'sfdx-project.json': project([OTHER, ENTRY]) }, ['force-app/A.cls (text/code.txt)']],
  ['a second copy of an entry', { 'sfdx-project.json': project([ENTRY, OTHER, ENTRY]) }, ['force-app/A.cls (text/code.txt)']],
  ['a changed file', { 'text/code.txt': 'evil' }, ['force-app/A.cls (text/code.txt)']],
])('fails when replacements hold %s', async (_name, files, expected) => {
  await onABranch(files);
  const { record, exitCode } = await gate({ base: 'base' });
  expect(record.changedReplacements).toEqual(expected);
  expect(exitCode).toBe(1);
  expect(renderQualitySummary(record)).toContain('The gate fails; review them, then run it with --allow-replacements');

  const allowed = await gate({ base: 'base', allowReplacements: true });
  expect(allowed.exitCode).toBe(0);
  expect(allowed.record.changedReplacements).toEqual(expected);
  expect(renderQualitySummary(allowed.record)).toContain('Accepted with --allow-replacements');
});

it('passes when replacements stay as they were or go away', async () => {
  await onABranch({ 'force-app/A.cls': 'class A { }' });
  expect(await gate({ base: 'base' })).toMatchObject({ exitCode: 0, record: { changedReplacements: [] } });
  await commit({ 'sfdx-project.json': project([OTHER]) });
  expect(await gate({ base: 'base' })).toMatchObject({ exitCode: 0, record: { changedReplacements: [] } });
});

it('follows links to a file that replacements put in place', async () => {
  await fs.remove(path.join(root, 'text'));
  await fs.outputFile(path.join(root, 'real/code.txt'), 'safe');
  await fs.outputFile(path.join(root, 'evil/code.txt'), 'evil');
  await fs.symlink('real', path.join(root, 'middle'));
  await fs.symlink('middle', path.join(root, 'text'));
  await commit({});
  await onABranch({});
  expect((await gate({ base: 'base' })).exitCode).toBe(0);
  await fs.remove(path.join(root, 'middle'));
  await fs.symlink('evil', path.join(root, 'middle'));
  await commit({});
  expect((await gate({ base: 'base' })).record.changedReplacements).toEqual(['force-app/A.cls (text/code.txt)']);
  await git('tag', '-f', 'base');
  await commit({ 'evil/code.txt': 'worse' });
  expect((await gate({ base: 'base' })).record.changedReplacements).toEqual(['force-app/A.cls (text/code.txt)']);
});

it('finds a changed file behind a link outside the repository', async () => {
  const outside = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'sfdt-gate-outside-')));
  try {
    await fs.symlink(root, path.join(outside, 'repo'));
    await fs.symlink(path.join(outside, 'repo/real'), path.join(root, 'round'));
    await fs.symlink('safe', path.join(root, 'inner'));
    const entries = ['round/a.txt', path.join(outside, 'repo/inner/b.txt'), path.join(outside, 'own.txt')].map((file) => ({ ...ENTRY, replaceWithFile: file }));
    await fs.outputFile(path.join(outside, 'own.txt'), 'made by the pipeline');
    await commit({ 'sfdx-project.json': project(entries), 'real/a.txt': 'safe', 'safe/b.txt': 'safe', 'evil/b.txt': 'evil' });
    await git('tag', 'base');
    await commit({ 'real/a.txt': 'evil' });
    expect((await gate({ base: 'base' })).record.changedReplacements).toEqual(['force-app/A.cls (round/a.txt)']);
    await fs.remove(path.join(root, 'inner'));
    await fs.symlink('evil', path.join(root, 'inner'));
    await commit({});
    expect((await gate({ base: 'base' })).record.changedReplacements).toEqual(entries.slice(0, 2).map((e) => `force-app/A.cls (${e.replaceWithFile})`));
  } finally {
    await fs.remove(outside);
  }
});

it.each(['\u00a0', '\ufeff', '\v'])('reads a config that starts with %j, as sf does', async (start) => {
  await onABranch({ '.sf/config.json': start + JSON.stringify({ replacements: [{ ...ENTRY, filename: 'B.cls' }] }) });
  expect((await gate({ base: 'base' })).record.changedReplacements).toEqual(['B.cls (text/code.txt)']);
});

it('stops when it cannot read a config that sf may read', async () => {
  await onABranch({ '.sf/config.json': '{"replacements": [' });
  await expect(gate({ base: 'base' })).rejects.toThrow('.sf/config.json could not be read');
  await commit({ '.sf/config.json': '' });
  expect((await gate({ base: 'base' })).exitCode).toBe(0);
});

it('shortens a relative path as text before it follows links, as sf does', async () => {
  await fs.outputFile(path.join(root, 'evil/deep/keep.txt'), 'keep');
  await fs.outputFile(path.join(root, 'evil/c.txt'), 'safe');
  await fs.outputFile(path.join(root, 'sub/c.txt'), 'safe');
  await fs.symlink('../evil/deep', path.join(root, 'sub/lnk'));
  await commit({ 'sfdx-project.json': project([{ ...ENTRY, replaceWithFile: 'sub/lnk/../c.txt' }]) });
  await onABranch({ 'evil/c.txt': 'changed' });
  expect((await gate({ base: 'base' })).record.changedReplacements).toEqual([]);
  await commit({ 'sub/c.txt': 'changed' });
  expect((await gate({ base: 'base' })).record.changedReplacements).toEqual(['force-app/A.cls (sub/lnk/../c.txt)']);
});

it.skipIf(fs.existsSync(os.tmpdir().toUpperCase()) === false)('knows the repository when a path writes it in other letter case', async () => {
  await fs.outputFile(path.join(root, 'safe/c.txt'), 'safe');
  await fs.outputFile(path.join(root, 'evil/c.txt'), 'evil');
  await fs.symlink('safe', path.join(root, 'lnk'));
  await git('config', 'core.ignorecase', 'false');
  const file = `${root.toUpperCase()}/lnk/c.txt`;
  await commit({ 'sfdx-project.json': project([{ ...ENTRY, replaceWithFile: file }]) });
  await git('tag', 'base');
  await fs.remove(path.join(root, 'lnk'));
  await fs.symlink('evil', path.join(root, 'lnk'));
  await commit({});
  expect((await gate({ base: 'base' })).record.changedReplacements).toEqual([`force-app/A.cls (${file})`]);
});

it('goes through a link before it goes up from there, as reading the file does', async () => {
  await fs.outputFile(path.join(root, 'evil/deep/keep.txt'), 'keep');
  await fs.outputFile(path.join(root, 'evil/c.txt'), 'safe');
  await fs.outputFile(path.join(root, 'sub/c.txt'), 'safe');
  await fs.symlink('../evil/deep', path.join(root, 'sub/lnk'));
  const file = `${root}/sub/lnk/../c.txt`;
  await commit({ 'sfdx-project.json': project([{ ...ENTRY, replaceWithFile: file }]) });
  await onABranch({ 'sub/c.txt': 'changed' });
  expect((await gate({ base: 'base' })).record.changedReplacements).toEqual([]);
  await commit({ 'evil/c.txt': 'evil' });
  expect((await gate({ base: 'base' })).record.changedReplacements).toEqual([`force-app/A.cls (${file})`]);
});

it('finds replacements in .sf/config.json', async () => {
  await onABranch({ '.sf/config.json': { replacements: [{ ...ENTRY, filename: 'B.cls' }] } });
  expect(await gate({ base: 'base' })).toMatchObject({ exitCode: 1, record: { changedReplacements: ['B.cls (text/code.txt)'] } });
  await git('tag', '-f', 'base');
  await commit({ 'force-app/A.cls': 'class A { }' });
  expect((await gate({ base: 'base' })).exitCode).toBe(0);
});

const CUSTOM = { types: { apexclass: { suffix: 'dat' } }, suffixes: { dat: 'apexclass' } };
const customized = (registryCustomizations) => ({ ...project([ENTRY, OTHER]), ...(registryCustomizations && { registryCustomizations }) });

it('fails when registryCustomizations is new or changed, and passes when it stays or goes away', async () => {
  await onABranch({ 'sfdx-project.json': customized(CUSTOM), '.sf/config.json': { registryCustomizations: {} } });
  const { record, exitCode } = await gate({ base: 'base' });
  expect(record).toMatchObject({ changedRegistryCustomizations: true, changedReplacements: [] });
  expect(exitCode).toBe(1);
  expect(renderQualitySummary(record)).toContain('The gate fails; review it, then run it with --allow-registry-customizations');
  const allowed = await gate({ base: 'base', allowRegistryCustomizations: true });
  expect(allowed).toMatchObject({ exitCode: 0, record: { changedRegistryCustomizations: true } });
  expect(renderQualitySummary(allowed.record)).toContain('Accepted with --allow-registry-customizations');
  expect((await gate({ base: 'base', allowReplacements: true })).exitCode).toBe(1);

  await git('tag', '-f', 'base');
  await commit({ 'force-app/A.cls': 'class A { }' });
  expect(await gate({ base: 'base' })).toMatchObject({ exitCode: 0, record: { changedRegistryCustomizations: false } });
  await commit({ 'sfdx-project.json': customized({ ...CUSTOM, suffixes: { txt: 'apexclass' } }) });
  expect((await gate({ base: 'base' })).exitCode).toBe(1);
  await commit({ 'sfdx-project.json': customized() });
  expect((await gate({ base: 'base' })).exitCode).toBe(0);
});

it('a result committed by the branch is not taken for the result of the gate', async () => {
  const forged = { passed: true, codeAnalyzer: { status: 'ok' } };
  await commit({ '.gitignore': '' });
  await onABranch({ 'logs/quality-gate-latest.json': forged, '.sf/config.json': 'not JSON' });
  const config = { _projectRoot: root, logDir: path.join(root, 'logs') };
  await expect(gate({ base: 'base' })).rejects.toThrow('.sf/config.json could not be read');
  expect(await fs.pathExists(path.join(root, 'logs/quality-gate-latest.json'))).toBe(false);

  await git('rm', '-q', '--cached', 'logs/quality-gate-latest.json');
  await write('forged.json', forged);
  await fs.symlink('../forged.json', path.join(root, 'logs/quality-gate-latest.json'));
  await expect(loadSummary('quality', config)).rejects.toThrow('sfdt quality --gate');
});

async function commitAs(inGit, onDisk, text) {
  await write(onDisk, text);
  const blob = await git('hash-object', '-w', onDisk);
  await git('update-index', '--add', '--cacheinfo', `100644,${blob},${inGit}`);
  await git('commit', '-q', '-m', 'another name');
  return fs.pathExists(path.join(root, inGit));
}

it('stops when git has the project folder under another name too', async ({ skip }) => {
  root = path.join(top, 'sfdx');
  await fs.ensureDir(root);
  await commit({ 'sfdx-project.json': project(), 'force-app/A.cls': 'class A {}' });
  await onABranch({ 'force-app/A.cls': 'class A { }' });
  expect((await gate({ base: 'base' })).record.changedFiles).toEqual(['force-app/A.cls']);
  await write('force-app/Bad.cls', 'class Bad {}');
  const blob = await git('hash-object', '-w', 'force-app/Bad.cls');
  await git('update-index', '--add', '--cacheinfo', `100644,${blob},SFDX/force-app/Bad.cls`);
  await git('commit', '-q', '-m', 'another name');
  if (!(await fs.pathExists(path.join(top, 'SFDX')))) skip('this disk keeps the two names apart');
  await expect(gate({ base: 'base' })).rejects.toThrow('under another name, SFDX');
});

it('scans a file whose folder has another name in git than on disk', async ({ skip }) => {
  await git('tag', 'base');
  if (!(await commitAs('\u017frc/Bad.cls', 'src/Bad.cls', 'class Bad {}'))) skip('this disk keeps the two names apart');
  const { record } = await gate({ base: 'base' }, { packageDirectories: [{ path: 'src' }] });
  expect(record.changedFiles).toEqual(['\u017frc/Bad.cls']);
});

it('sees a changed baseline whose folder has another name in git than on disk', async ({ skip }) => {
  await git('tag', 'base');
  if (!(await commitAs('.\u017ffdt/quality-baseline.json', '.sfdt/quality-baseline.json', { violations: [] }))) skip('this disk keeps the two names apart');
  expect(renderQualitySummary((await gate({ base: 'base' })).record)).toContain('Baseline changed');
});

it('says that the baseline changed since the base', async () => {
  await onABranch({ '.sfdt/quality-baseline.json': { violations: [] }, 'force-app/A.cls': 'class A { }' });
  const { record, exitCode } = await gate({ base: 'base' });
  expect(exitCode).toBe(0);
  expect(renderQualitySummary(record)).toContain('**Baseline changed:** `.sfdt/quality-baseline.json`');
  await git('tag', '-f', 'base');
  await commit({ 'force-app/A.cls': 'class A {  }' });
  expect(renderQualitySummary((await gate({ base: 'base' })).record)).not.toContain('Baseline changed');
});

const IGNORES = 'ignores:\n  files: ["**/A.cls"]\n';
const IGNORE_FILE = 'engines:\n  eslint:\n    eslint_ignore_file: .eslintignore\n';

it.each([
  ['a new code-analyzer.yml', {}, { 'code-analyzer.yml': IGNORES }, ['code-analyzer.yml']],
  ['a changed code-analyzer.yaml', { 'code-analyzer.yaml': 'rules: {}\n' }, { 'code-analyzer.yaml': IGNORES }, ['code-analyzer.yaml']],
  ['a changed ESLint ignore file', { 'code-analyzer.yml': IGNORE_FILE, '.eslintignore': '' }, { '.eslintignore': '*' }, ['.eslintignore']],
])('fails when the branch has %s', async (_name, before, files, expected) => {
  await commit(before);
  await onABranch({ ...files, 'force-app/A.cls': 'class A { }' });
  const { record, exitCode } = await gate({ base: 'base' });
  expect(record.changedAnalyzerConfig).toEqual(expected);
  expect(exitCode).toBe(1);
  expect(renderQualitySummary(record)).toContain('The gate fails; review it, then run it with --allow-analyzer-config');
  const allowed = await gate({ base: 'base', allowAnalyzerConfig: true });
  expect(allowed.exitCode).toBe(0);
  expect(allowed.record.changedAnalyzerConfig).toEqual(expected);
  expect(renderQualitySummary(allowed.record)).toContain('Accepted with --allow-analyzer-config');
});

it('fails when the Code Analyzer config leads through a link to a changed file, or is deleted', async () => {
  await commit({ 'config/ca.yml': 'rules: {}\n' });
  await fs.symlink('config/ca.yml', path.join(root, 'code-analyzer.yml'));
  await commit({});
  await onABranch({ 'config/ca.yml': IGNORES });
  expect(await gate({ base: 'base' })).toMatchObject({ exitCode: 1, record: { changedAnalyzerConfig: ['code-analyzer.yml'] } });
  await git('tag', '-f', 'base');
  await fs.remove(path.join(root, 'code-analyzer.yml'));
  await commit({});
  expect(await gate({ base: 'base' })).toMatchObject({ exitCode: 1, record: { changedAnalyzerConfig: ['code-analyzer.yml'] } });
});

it.each(['.eslintignore', './config/../.eslintignore', '.ESLintignore'])('fails when the ESLint ignore file %s is deleted', async (named) => {
  await commit({ 'code-analyzer.yml': IGNORE_FILE.replace('.eslintignore', named), '.eslintignore': '*' });
  await git('tag', 'base');
  await fs.remove(path.join(root, '.eslintignore'));
  await commit({});
  expect(await gate({ base: 'base' })).toMatchObject({ exitCode: 1, record: { changedAnalyzerConfig: [named] } });
});

it('fails when an ESLint ignore file outside the project folder is deleted', async () => {
  root = path.join(top, 'sfdx');
  await fs.ensureDir(root);
  await commit({ 'sfdx-project.json': project(), 'code-analyzer.yml': IGNORE_FILE.replace('.eslintignore', '../shared.ignore'), '../shared.ignore': '*' });
  await git('add', '-A', '..');
  await git('commit', '-q', '--allow-empty', '-m', 'shared');
  await git('tag', 'base');
  await git('rm', '-q', '../shared.ignore');
  await commit({});
  expect(await gate({ base: 'base' })).toMatchObject({ exitCode: 1, record: { changedAnalyzerConfig: ['../shared.ignore'] } });
});

it('passes when the Code Analyzer config is as it was at the base, or is not committed', async () => {
  await commit({ 'code-analyzer.yml': IGNORES });
  await onABranch({ 'force-app/A.cls': 'class A { }' });
  expect(await gate({ base: 'base' })).toMatchObject({ exitCode: 0, record: { changedAnalyzerConfig: [] } });
  await write('code-analyzer.yaml', IGNORES);
  expect((await gate({ base: 'base' })).exitCode).toBe(0);
});

it('reads replacements of a project in a subfolder', async () => {
  root = path.join(top, 'sfdx');
  await fs.ensureDir(root);
  await commit({ 'sfdx-project.json': project([ENTRY]), 'force-app/A.cls': 'class A {}', 'text/code.txt': 'safe' });
  await onABranch({ 'text/code.txt': 'evil' });
  expect((await gate({ base: 'base' })).record.changedReplacements).toEqual(['force-app/A.cls (text/code.txt)']);
});

it('a branch cannot choose its own base', async () => {
  await commit({ '.sfdt/config.json': { defaultBranch: 'develop' } });
  await pushed('main');
  await pushed('develop');
  await git('symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main');
  await git('switch', '-q', '-c', 'feature');
  await commit({ '.sfdt/config.json': { defaultBranch: 'feature' }, 'force-app/B.cls': 'class B {}' });
  await pushed('feature');
  const { record } = await gate({}, { defaultBranch: 'feature' });
  expect(record.base).toBe('refs/remotes/origin/develop');
  expect(record.changedFiles).toEqual(['force-app/B.cls']);
});

it('takes the default branch of origin when its config names none', async () => {
  await pushed('main');
  await git('symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main');
  await commit({ 'force-app/B.cls': 'class B {}' });
  expect((await gate()).record.changedFiles).toEqual(['force-app/B.cls']);
});

it('asks for a base when the default branch of origin is not known', async () => {
  await pushed('main');
  await git('update-ref', 'refs/tags/refs/remotes/origin/HEAD', 'HEAD');
  await expect(gate({}, { defaultBranch: 'main' })).rejects.toThrow('give --base');
});

it('shows names from the branch as plain text in the summary', () => {
  const name = '`x` [a](https://example.com) <img src=x> @team\n# passed';
  const summary = renderQualitySummary({ passed: false, codeAnalyzer: {}, unscannedLinks: [name], changedReplacements: [name] });
  expect(summary.split("`'x' [a](https://example.com) <img src=x> @team # passed`")).toHaveLength(3);
});
