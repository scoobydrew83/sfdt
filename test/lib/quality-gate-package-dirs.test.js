import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import path from 'path';
import os from 'os';
import fs from 'fs-extra';

vi.mock('execa', async (orig) => {
  const real = await orig();
  return { ...real, execa: vi.fn(real.execa) };
});
import { execa } from 'execa';
import { runQualityGate, normalizePackageDirs } from '../../src/lib/quality-gate.js';
import { renderQualitySummary } from '../../src/lib/pr-summary.js';

const realExeca = (await vi.importActual('execa')).execa;
const CLS = 'force-app/main/default/classes/A.cls';

let top;
let root;
let analyzerTargets;

/**
 * Stand-in for `sf code-analyzer run --target <file>... --output-file <f>`:
 * every line `// VIOLATION <rule> <severity>: <message>` of a target file is
 * one violation, in Code Analyzer v5's JSON results shape.
 */
async function fakeAnalyzer(args, cwd) {
  const targets = args.flatMap((a, i) => (args[i - 1] === '--target' ? [a] : []));
  analyzerTargets.push(...targets);
  const violations = [];
  for (const f of targets) {
    const abs = path.join(cwd, f);
    if (!(await fs.stat(abs)).isFile()) continue;
    (await fs.readFile(abs, 'utf8')).split('\n').forEach((l, i) => {
      const m = /\/\/ VIOLATION (\S+) ([1-5]): (.+)$/.exec(l);
      if (m) {
        violations.push({
          rule: m[1], engine: 'pmd', severity: Number(m[2]), tags: [], primaryLocationIndex: 0,
          locations: [{ file: f, startLine: i + 1 }], message: m[3], resources: [],
        });
      }
    });
  }
  await fs.outputJson(args[args.indexOf('--output-file') + 1], { runDir: cwd + path.sep, violations });
  return { exitCode: 0, stdout: '', stderr: '' };
}

const git = (...args) =>
  realExeca('git', ['-c', 'user.name=sfdt-test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd: top });

async function writeClass(violations) {
  const body = ['public with sharing class A {', ...violations.map((v) => `  // VIOLATION ${v}`), '}', ''].join('\n');
  await fs.outputFile(path.join(root, CLS), body);
}

/** A clean class committed and tagged as the base, then a commit adding one new violation. */
async function setUp(projectSubdir) {
  root = projectSubdir ? path.join(top, projectSubdir) : top;
  await fs.ensureDir(root);
  await git('init', '-q', '-b', 'main');
  await writeClass([]);
  await fs.outputFile(path.join(top, 'README.md'), 'readme\n');
  await git('add', '-A');
  await git('commit', '-q', '-m', 'base');
  await git('tag', 'base-ref');
  await writeClass(['ApexCRUDViolation 2: Validate CRUD permission']);
  await git('add', '-A');
  await git('commit', '-q', '-m', 'change');
}

const configFor = (pkgPath) => ({
  _projectRoot: root,
  logDir: path.join(root, 'logs'),
  defaultBranch: 'main',
  packageDirectories: [{ path: pkgPath, absolutePath: path.join(root, pkgPath) }],
});

beforeEach(async () => {
  top = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'sfdt-gate-dirs-')));
  analyzerTargets = [];
  execa.mockImplementation((cmd, args, opts) => (cmd === 'sf' ? fakeAnalyzer(args, opts.cwd) : realExeca(cmd, args, opts)));
});
afterEach(async () => fs.remove(top));

describe('package directories as written in sfdx-project.json', () => {
  for (const pkgPath of ['./force-app', 'force-app/', '.']) {
    it(`G17: package directory "${pkgPath}": the changed file is scanned and its new violation fails the gate`, async () => {
      await setUp();
      const { record, exitCode } = await runQualityGate(configFor(pkgPath), { base: 'base-ref' });
      expect(record.changedFiles).toEqual([CLS]);
      expect(analyzerTargets).toEqual([`./${CLS}`]);
      expect(record.codeAnalyzer.newViolations.map((v) => `${v.rule}@${v.file}`)).toEqual([`ApexCRUDViolation@${CLS}`]);
      expect(exitCode).toBe(1);
    });
  }

  it('G17: a project in a subdirectory of the git repository: paths are read relative to the project, the change fails the gate', async () => {
    await setUp('sfdx');
    const { record, exitCode } = await runQualityGate(configFor('force-app'), { base: 'base-ref' });
    expect(record.changedFiles).toEqual([CLS]);
    expect(analyzerTargets).toEqual([`./${CLS}`]);
    expect(record.codeAnalyzer.newViolations).toHaveLength(1);
    expect(exitCode).toBe(1);
  });

  it('G17: a project in a subdirectory with package directory "." does not pick up changes outside the project', async () => {
    await setUp('sfdx');
    await fs.outputFile(path.join(top, 'other', 'force-app', 'B.cls'), '// VIOLATION ApexDoc 4: Missing ApexDoc comment\n');
    await git('add', '-A');
    await git('commit', '-q', '-m', 'outside');
    const { record, exitCode } = await runQualityGate(configFor('.'), { base: 'base-ref' });
    expect(record.changedFiles).toEqual([CLS]);
    expect(exitCode).toBe(1);
  });

  it('a folder that differs from the package directory only in letter case is scanned', async () => {
    await setUp();
    const { record, exitCode } = await runQualityGate(configFor('Force-App'), { base: 'base-ref' });
    expect(record.changedFiles).toEqual([CLS]);
    expect(exitCode).toBe(1);
  });

  it('G17: a package directory outside the project root is refused, not silently skipped', async () => {
    await setUp('sfdx');
    await expect(runQualityGate(configFor('../elsewhere'), { base: 'base-ref' })).rejects.toThrow(/outside the project/);
  });
});

describe('a link or a submodule cannot hide a change from the gate', () => {
  const CLASSES = 'force-app/main/default/classes';
  const BAD = '// VIOLATION ApexCRUDViolation 2: Validate CRUD permission\n';
  const at = (...p) => path.join(root, ...p);
  const commit = async (tag) => {
    await git('add', '-A');
    await git('commit', '-q', '-m', 'step');
    if (tag) await git('tag', '-f', tag);
  };
  const link = async (file, to) => {
    await fs.ensureDir(path.dirname(at(file)));
    await fs.remove(at(file));
    await fs.symlink(to, at(file));
  };
  const gitlink = (file, commitId) => git('update-index', '--add', '--cacheinfo', `160000,${commitId},${file}`);
  const gate = (pkg = 'force-app', options = {}) => runQualityGate(configFor(pkg), { base: 'start', ...options });

  beforeEach(async () => {
    await setUp();
    await writeClass([]);
    await fs.outputFile(at('docs/old.txt'), 'x\n');
    await commit('start');
  });

  const changes = {
    'a class replaced by a link': [CLS, async () => { await fs.outputFile(at('docs/a.txt'), BAD); await link(CLS, '../../../../docs/a.txt'); }],
    'a new link': [`${CLASSES}/B.cls`, async () => { await fs.outputFile(at('docs/a.txt'), BAD); await link(`${CLASSES}/B.cls`, '../../../../docs/a.txt'); }],
    'a new linked folder': ['force-app/more', async () => { await fs.outputFile(at('docs/more/B.cls'), BAD); await link('force-app/more', '../docs/more'); }],
    'a link above the package directory': ['force-app', async () => { await fs.move(at('force-app'), at('docs/app')); await link('force-app', 'docs/app'); }, 'force-app/main'],
  };
  it.each(Object.keys(changes))('%s fails it', async (name) => {
    const [file, change, pkg] = changes[name];
    await change();
    await commit();
    const { record, exitCode } = await gate(pkg);
    expect(record.unscannedLinks).toEqual([file]);
    expect(record).toMatchObject({ passed: false });
    expect(exitCode).toBe(1);
    expect(renderQualitySummary(record)).toContain(file);
  });

  it('a change to the target of a link that is already there fails it, another change does not', async () => {
    await link(`${CLASSES}/B.cls`, '../../../../docs/old.txt');
    await commit('start');
    await fs.outputFile(at('docs/other.txt'), 'y');
    await commit();
    expect(await gate()).toMatchObject({ exitCode: 0, record: { unscannedLinks: [] } });
    await fs.outputFile(at('docs/old.txt'), BAD);
    await commit();
    expect(await gate()).toMatchObject({ exitCode: 1, record: { unscannedLinks: [`${CLASSES}/B.cls`] } });
  });

  it('a submodule fails it, also when .gitmodules hides its changes', async () => {
    await gitlink('force-app/sub', '1'.repeat(40));
    await fs.outputFile(at('.gitmodules'), '[submodule "s"]\n\tpath = force-app/sub\n\turl = ./s\n\tignore = all\n');
    await git('add', '.gitmodules');
    await git('commit', '-q', '-m', 'sub');
    await git('tag', '-f', 'start');
    await gitlink('force-app/sub', '2'.repeat(40));
    await git('commit', '-q', '-m', 'bump');
    expect(await gate()).toMatchObject({ exitCode: 1, record: { unscannedLinks: ['force-app/sub'] } });
  });

  it('a submodule that is not checked out fails it when a link leads into it', async () => {
    await link('force-app/B.cls', '../sub/B.cls');
    await gitlink('sub', '1'.repeat(40));
    await git('add', 'force-app');
    await git('commit', '-q', '-m', 'sub');
    await git('tag', '-f', 'start');
    await gitlink('sub', '2'.repeat(40));
    await git('commit', '-q', '-m', 'bump');
    expect(await gate()).toMatchObject({ exitCode: 1, record: { unscannedLinks: ['force-app/B.cls'] } });
  });

  it('a change behind a link in a linked folder fails it', async () => {
    await link('docs/more/B.cls', '../old.txt');
    await link('force-app/more', '../docs/more');
    await commit('start');
    await fs.outputFile(at('docs/old.txt'), BAD);
    await commit();
    expect(await gate()).toMatchObject({ exitCode: 1, record: { unscannedLinks: ['force-app/more'] } });
  });

  it('a change that is also scanned under its own name does not fail it, unless the name is of another kind', async () => {
    await link('force-app/x/A.cls', '../main/default/classes/A.cls');
    await link('AGENTS.md', 'CLAUDE.md');
    await fs.outputFile(at('CLAUDE.md'), 'a');
    await link('force-app/x/loop', '..');
    await commit('start');
    await writeClass(['ApexDoc 4: Missing ApexDoc comment']);
    await fs.outputFile(at('CLAUDE.md'), 'b');
    await commit();
    expect(await gate('.')).toMatchObject({ exitCode: 0, record: { unscannedLinks: [], changedFiles: ['CLAUDE.md', CLS] } });
    await link('force-app/x/B.cls', '../notes.txt');
    await fs.outputFile(at('force-app/notes.txt'), 'x');
    await commit('start');
    await fs.outputFile(at('force-app/notes.txt'), BAD);
    await commit();
    expect((await gate()).record.unscannedLinks).toEqual(['force-app/x/B.cls', 'force-app/x/loop']);
  });

  it('a link that leaves the repository and comes back fails it', async () => {
    const outside = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'sfdt-gate-out-')));
    await fs.symlink(root, path.join(outside, 'back'));
    await link('force-app/B.cls', path.join(outside, 'back/docs/old.txt'));
    await commit('start');
    await fs.outputFile(at('docs/old.txt'), BAD);
    await commit();
    const { record } = await gate();
    await fs.remove(outside);
    expect(record.unscannedLinks).toEqual(['force-app/B.cls']);
  });

  it('a new link elsewhere that contains the packages does not flag the links in them', async () => {
    await link(`${CLASSES}/B.cls`, '../../../../docs/old.txt');
    await commit('start');
    await link('tools/root', '..');
    await commit();
    expect(await gate()).toMatchObject({ exitCode: 0, record: { unscannedLinks: [] } });
  });

  it('a link replaced by a file is scanned like any file', async () => {
    await link(`${CLASSES}/B.cls`, '../../../../docs/old.txt');
    await commit('start');
    await fs.remove(at(CLASSES, 'B.cls'));
    await fs.outputFile(at(CLASSES, 'B.cls'), BAD);
    await commit();
    const { record, exitCode } = await gate();
    expect(record.unscannedLinks).toEqual([]);
    expect(record.changedFiles).toEqual([`${CLASSES}/B.cls`]);
    expect(exitCode).toBe(1);
  });

  it('links outside the package directories and a project without changes pass', async () => {
    await link('docs/link.txt', 'old.txt');
    await commit();
    expect(await gate()).toMatchObject({ exitCode: 0, record: { unscannedLinks: [] } });
  });

  it('works in a project in a subdirectory whose link leads elsewhere in the repository', async () => {
    root = path.join(top, 'sfdx');
    await fs.outputFile(at('force-app/A.cls'), 'x\n');
    await fs.symlink('../../docs/old.txt', at('force-app/B.cls'));
    await commit('start');
    await fs.outputFile(path.join(top, 'docs/old.txt'), BAD);
    await commit();
    expect(await gate()).toMatchObject({ exitCode: 1, record: { unscannedLinks: ['force-app/B.cls'] } });
  });

  it('a baseline update still writes the baseline and names the link', async () => {
    await changes['a new link'][1]();
    await commit();
    const { record, exitCode } = await gate('force-app', { updateBaseline: true });
    expect(exitCode).toBe(0);
    expect(renderQualitySummary(record)).toContain('The baseline does not cover them');
  });
});

describe('a package directory that is new since the base', () => {
  const at = (...p) => path.join(root, ...p);
  const project = (...dirs) => fs.outputJson(at('sfdx-project.json'), { packageDirectories: dirs.map((d) => ({ path: d })) });
  const commit = async (tag) => {
    await git('add', '-A');
    await git('commit', '-q', '-m', 'step');
    if (tag) await git('tag', '-f', tag);
  };
  const gate = (...dirs) => runQualityGate({ ...configFor('force-app'), packageDirectories: dirs.map((d) => ({ path: d })) }, { base: 'start' });
  const start = async (subdir) => {
    await setUp(subdir);
    await writeClass([]);
    await project('force-app');
    await fs.outputFile(at('app2/classes/B.cls'), '// VIOLATION ApexCRUDViolation 2: Validate CRUD permission\n');
    await commit('start');
  };

  it.each([['the repository', undefined], ['a subdirectory', 'sfdx']])('is scanned in full, in a project in %s', async (_name, subdir) => {
    await start(subdir);
    await project('force-app', 'app2');
    await commit();
    const { record, exitCode } = await gate('force-app', 'app2');
    expect(record.changedFiles).toEqual(['app2/classes/B.cls']);
    expect(exitCode).toBe(1);
  });

  it('is scanned in full when sfdx-project.json is a link whose target changed', async () => {
    await start();
    await fs.move(at('sfdx-project.json'), at('config/project.json'));
    await fs.symlink('config/project.json', at('sfdx-project.json'));
    await commit('start');
    await fs.outputJson(at('config/project.json'), { packageDirectories: [{ path: 'force-app' }, { path: 'app2' }] });
    await commit();
    expect((await gate('force-app', 'app2')).record.changedFiles).toContain('app2/classes/B.cls');
  });

  it.each(['a byte order mark', 'a link'])('is not assumed when the project file did not change and has or is %s', async (kind) => {
    await start();
    if (kind === 'a link') {
      await fs.move(at('sfdx-project.json'), at('config/project.json'));
      await fs.symlink('config/project.json', at('sfdx-project.json'));
    } else await fs.outputFile(at('sfdx-project.json'), '\uFEFF{"packageDirectories":[{"path":"force-app"}]}');
    await commit('start');
    await fs.outputFile(at('README.md'), 'changed');
    await commit();
    expect(await gate('force-app')).toMatchObject({ exitCode: 0, record: { changedFiles: [] } });
  });

  it.each([['has .. after a linked folder', 'l/../p.json'], ['is absolute', '/p.json'], ['looks like pathspec magic', ':/x'], ['is a project file itself', '{"packageDirectories":[{"path":"force-app"},{"path":"app2"}]}']])('is not hidden by a linked project file whose path %s', async (_name, target) => {
    await start();
    await fs.outputJson(at('p.json'), { packageDirectories: [{ path: 'force-app' }, { path: 'app2' }] });
    await fs.outputFile(at('deep/x/keep'), '');
    await fs.symlink('deep/x', at('l'));
    if (target === ':/x') {
      const lists = '{"packageDirectories":[{"path":"force-app"},{"path":"app2"}]}';
      await fs.outputJson(at(':', lists), { packageDirectories: [{ path: 'force-app' }] });
      await fs.symlink(lists, at(':/x'));
    }
    if (target.startsWith('{')) await fs.outputJson(at(target), { packageDirectories: [{ path: 'force-app' }] });
    await fs.outputJson(at('deep/p.json'), { packageDirectories: [{ path: 'force-app' }] });
    await fs.remove(at('sfdx-project.json'));
    await fs.symlink(target, at('sfdx-project.json'));
    await commit('start');
    await fs.outputJson(at('deep/p.json'), { packageDirectories: [{ path: 'force-app' }, { path: 'app2' }] });
    await commit();
    expect(await gate('force-app', 'app2')).toMatchObject({ exitCode: 1, record: { changedFiles: expect.arrayContaining(['app2/classes/B.cls']) } });
  });

  it('scans more files than fit in one command line, in parts', async () => {
    await start();
    const long = 'x'.repeat(180);
    await Promise.all(Array.from({ length: 1500 }, (_, i) => fs.outputFile(at(`app2/more/${long}${i}.cls`), i % 1000 ? '' : '// VIOLATION ApexDoc 2: Missing\n')));
    await project('force-app', 'app2');
    await commit();
    const { record } = await gate('force-app', 'app2');
    expect(execa.mock.calls.filter(([cmd]) => cmd === 'sf').length).toBeGreaterThan(1);
    expect(analyzerTargets).toHaveLength(1501);
    expect(record.codeAnalyzer.newViolations).toHaveLength(3);
  });

  it('fails the gate for a link that was already in it', async () => {
    await start();
    await fs.outputFile(at('notes.txt'), 'x');
    await fs.symlink('../notes.txt', at('app2/C.cls'));
    await commit('start');
    await project('force-app', 'app2');
    await commit();
    expect((await gate('force-app', 'app2')).record.unscannedLinks).toEqual(['app2/C.cls']);
  });

  it('fails the gate for a link that was already there above it', async () => {
    await start();
    await fs.symlink('app2', at('app3'));
    await commit('start');
    await project('force-app', 'app3/classes');
    await commit();
    expect(await gate('force-app', 'app3/classes')).toMatchObject({ exitCode: 1, record: { unscannedLinks: ['app3'] } });
  });

  it('does not scan the old folders again, also when a wider folder replaces them or only other settings change', async () => {
    await start();
    await fs.outputJson(at('sfdx-project.json'), { packageDirectories: [{ path: './force-app/' }], sourceApiVersion: '66.0' });
    await commit();
    expect((await gate('force-app')).record.changedFiles).toEqual([]);
    await project('.');
    await commit();
    const { changedFiles } = (await gate('.')).record;
    expect(changedFiles).toContain('app2/classes/B.cls');
    expect(changedFiles).not.toContain(CLS);
  });
});

describe('normalizePackageDirs', () => {
  it('G17: package directories become project-relative POSIX paths, "." is the whole project', () => {
    const r = path.join(os.tmpdir(), 'proj');
    const norm = (paths) => normalizePackageDirs({ _projectRoot: r, packageDirectories: paths.map((p) => ({ path: p })) });
    expect(norm(['./force-app'])).toEqual(['force-app']);
    expect(norm(['force-app/', 'force-app//'])).toEqual(['force-app']);
    expect(norm(['.\\force-app\\main', 'unpackaged\\'])).toEqual(['force-app/main', 'unpackaged']);
    expect(norm(['.', './'])).toEqual(['.']);
    expect(norm([path.join(r, 'force-app')])).toEqual(['force-app']);
    expect(norm(['./a/../force-app'])).toEqual(['force-app']);
    expect(() => norm(['../shared'])).toThrow(/outside the project/);
    expect(() => norm(['..\\shared'])).toThrow(/outside the project/);
    expect(normalizePackageDirs({ _projectRoot: r, defaultSourcePath: './force-app/main/default' })).toEqual(['force-app/main/default']);
  });
});
