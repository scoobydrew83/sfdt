import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import path from 'path';
import os from 'os';
import fs from 'fs-extra';

// git runs for real in a throwaway repository; only `sf code-analyzer run` is
// stood in for (no Salesforce CLI plugin is needed or called).
vi.mock('execa', async (orig) => {
  const real = await orig();
  return { ...real, execa: vi.fn(real.execa) };
});
import { execa } from 'execa';
import { runQualityGate } from '../../src/lib/quality-gate.js';

const realExeca = (await vi.importActual('execa')).execa;
const CLASSES = 'force-app/main/default/classes';

let root;
let config;

/**
 * Stand-in for `sf code-analyzer run --target <path>... --output-file <f>`:
 * every line `// VIOLATION <rule> <severity>: <message>` of a target file is
 * one violation, written in Code Analyzer v5's JSON results shape.
 */
async function fakeAnalyzer(args, cwd) {
  const targets = args.flatMap((a, i) => (args[i - 1] === '--target' ? [a] : []));
  const files = [];
  for (const t of targets) {
    const abs = path.join(cwd, t);
    if ((await fs.stat(abs)).isDirectory()) {
      const walk = async (d) => {
        for (const e of await fs.readdir(d, { withFileTypes: true })) {
          const p = path.join(d, e.name);
          if (e.isDirectory()) await walk(p);
          else files.push(path.relative(cwd, p));
        }
      };
      await walk(abs);
    } else {
      files.push(t);
    }
  }
  const violations = [];
  for (const f of files) {
    const lines = (await fs.readFile(path.join(cwd, f), 'utf8')).split('\n');
    lines.forEach((l, i) => {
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

const git = (...args) => realExeca('git', ['-c', 'user.name=sfdt-test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd: root });

async function writeClass(name, violations) {
  const body = ['public with sharing class X {', ...violations.map((v) => `  // VIOLATION ${v}`), '}', ''].join('\n');
  await fs.outputFile(path.join(root, CLASSES, name), body);
}

async function readBaseline() {
  return fs.readJson(path.join(root, '.sfdt', 'quality-baseline.json'));
}

beforeEach(async () => {
  root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'sfdt-gate-rename-')));
  config = {
    _projectRoot: root,
    logDir: path.join(root, 'logs'),
    defaultBranch: 'main',
    packageDirectories: [{ path: 'force-app', absolutePath: path.join(root, 'force-app') }],
  };
  execa.mockImplementation((cmd, args, opts) => (cmd === 'sf' ? fakeAnalyzer(args, opts.cwd) : realExeca(cmd, args, opts)));
  await git('init', '-q', '-b', 'main');
  await writeClass('A.cls', ['ApexCRUDViolation 2: Validate CRUD permission', 'ApexDoc 4: Missing ApexDoc comment']);
  await writeClass('B.cls', ['ApexSOQLInjection 1: Avoid SOQL injection']);
  // The first baseline: a full scan, committed with the code.
  const first = await runQualityGate(config, { updateBaseline: true });
  expect(first.exitCode).toBe(0);
  expect((await readBaseline()).violations).toHaveLength(3);
  await git('add', '-A');
  await git('commit', '-q', '-m', 'base');
  await git('tag', 'base-ref');
});
afterEach(async () => fs.remove(root));

describe('renamed files and the baseline', () => {
  it('G17: a pure rename is not new: the baseline entries follow the file', async () => {
    await git('mv', `${CLASSES}/A.cls`, `${CLASSES}/Accounts.cls`);
    await git('commit', '-q', '-m', 'rename');
    const { record, exitCode } = await runQualityGate(config, { base: 'base-ref' });
    expect(record.changedFiles).toEqual([`${CLASSES}/Accounts.cls`]);
    expect(record.codeAnalyzer.newViolations).toEqual([]);
    expect(record.codeAnalyzer.baselineMatched).toBe(2);
    expect(exitCode).toBe(0);
  });

  it('G17: a rename to a path with spaces and non-ASCII characters is matched too', async () => {
    const odd = `${CLASSES}/Comptes clients é.cls`;
    await git('mv', `${CLASSES}/A.cls`, odd);
    await git('commit', '-q', '-m', 'rename');
    const { record, exitCode } = await runQualityGate(config, { base: 'base-ref' });
    expect(record.changedFiles).toEqual([odd]);
    expect(record.codeAnalyzer.newViolations).toEqual([]);
    expect(exitCode).toBe(0);
  });

  it('G17: a rename plus a genuinely new violation still fails, on the new one only', async () => {
    await git('mv', `${CLASSES}/A.cls`, `${CLASSES}/Accounts.cls`);
    await writeClass('Accounts.cls', [
      'ApexCRUDViolation 2: Validate CRUD permission',
      'ApexDoc 4: Missing ApexDoc comment',
      'ApexSharingViolations 2: Apex classes should declare a sharing model',
    ]);
    await git('add', '-A');
    await git('commit', '-q', '-m', 'rename and change');
    const { record, exitCode } = await runQualityGate(config, { base: 'base-ref' });
    expect(record.codeAnalyzer.newViolations.map((v) => `${v.rule}@${v.file}`)).toEqual([
      `ApexSharingViolations@${CLASSES}/Accounts.cls`,
    ]);
    expect(record.codeAnalyzer.baselineMatched).toBe(2);
    expect(exitCode).toBe(1);
  });

  it('G17: --update-baseline after a rename moves the entries and leaves none under the old path', async () => {
    await git('mv', `${CLASSES}/A.cls`, `${CLASSES}/Accounts.cls`);
    await git('mv', `${CLASSES}/B.cls`, `${CLASSES}/Billing.cls`);
    await git('commit', '-q', '-m', 'renames');
    const { exitCode } = await runQualityGate(config, { base: 'base-ref', updateBaseline: true });
    expect(exitCode).toBe(0);
    const files = (await readBaseline()).violations.map((v) => v.file);
    expect(files.sort()).toEqual([`${CLASSES}/Accounts.cls`, `${CLASSES}/Accounts.cls`, `${CLASSES}/Billing.cls`]);
  });
});
