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
      expect(analyzerTargets).toEqual([CLS]);
      expect(record.codeAnalyzer.newViolations.map((v) => `${v.rule}@${v.file}`)).toEqual([`ApexCRUDViolation@${CLS}`]);
      expect(exitCode).toBe(1);
    });
  }

  it('G17: a project in a subdirectory of the git repository: paths are read relative to the project, the change fails the gate', async () => {
    await setUp('sfdx');
    const { record, exitCode } = await runQualityGate(configFor('force-app'), { base: 'base-ref' });
    expect(record.changedFiles).toEqual([CLS]);
    expect(analyzerTargets).toEqual([CLS]);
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
