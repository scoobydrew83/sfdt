import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import path from 'path';
import os from 'os';
import fs from 'fs-extra';

vi.mock('execa', () => ({ execa: vi.fn() }));

import { execa } from 'execa';
import { APEXGURU_DEFAULTS, findApexClasses, runApexGuruCheck, persistApexGuruSnapshot } from '../../src/lib/apexguru-runner.js';

const fixture = (rel) => fs.readFileSync(new URL(`../fixtures/${rel}`, import.meta.url), 'utf8');
const PLUGINS = JSON.parse(fixture('sf-2.161.16/plugins.json'));
const installed = PLUGINS.map((p) => (p.name === '@salesforce/plugin-code-analyzer' ? { ...p, type: 'user' } : p));
const FINDINGS = fixture('code-analyzer-5.17.0/apexguru-findings.json');
const CLEAN = fixture('code-analyzer-5.17.0/apexguru-clean.json');
const ORG_NOT_FOUND = fixture('code-analyzer-5.17.0/apexguru-org-not-found.json');
const NO_ORG = fixture('code-analyzer-5.17.0/apexguru-no-org.json');
const NO_RULE = fixture('code-analyzer-5.17.0/no-rule-selected.json');

let tmpDir;

beforeEach(async () => {
  vi.resetAllMocks();
  vi.stubEnv('SFDT_ALLOW_UNSAFE_CONFIG', '');
  tmpDir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'sfdt-apexguru-')));
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await fs.remove(tmpDir);
});

function sf({ plugins = installed, results = CLEAN, exitCode = 0, timedOut = false } = {}) {
  execa.mockImplementation(async (cmd, args) => {
    if (cmd !== 'sf') throw new Error(`unexpected command ${cmd}`);
    if (args[0] === 'plugins') return { exitCode: 0, stdout: JSON.stringify(plugins) };
    if (results !== null) await fs.writeFile(args[args.indexOf('--output-file') + 1], results);
    return { exitCode, timedOut, stdout: '', stderr: results === null ? 'boom' : '' };
  });
}
const analyzerCall = () => execa.mock.calls.find(([, args]) => args[0] === 'code-analyzer');
const valuesOf = (args, flag) => args.flatMap((word, i) => (word === flag ? [args[i + 1]] : []));

async function project(classes = { Loopy: 300, Small: 10 }) {
  for (const [name, size] of Object.entries(classes)) {
    await fs.outputFile(path.join(tmpDir, 'force-app/main/default/classes', `${name}.cls`), 'x'.repeat(size));
  }
  return { _projectRoot: tmpDir };
}

describe('findApexClasses', () => {
  it('finds non-test classes under the default source path, largest first', async () => {
    const src = path.join(tmpDir, 'force-app/main/default/classes');
    await fs.outputFile(path.join(src, 'Big.cls'), 'x'.repeat(500));
    await fs.outputFile(path.join(src, 'Small.cls'), 'x'.repeat(10));
    await fs.outputFile(path.join(src, 'BigTest.cls'), 'x'.repeat(900));
    await fs.outputFile(path.join(src, 'Big_Test.cls'), 'x'.repeat(900));
    await fs.outputFile(path.join(src, 'BigTests.cls'), 'x'.repeat(900));

    const files = await findApexClasses({ _projectRoot: tmpDir });
    expect(files.map((f) => path.basename(f))).toEqual(['Big.cls', 'Small.cls']);
  });

  it('honors config.defaultSourcePath', async () => {
    await fs.outputFile(path.join(tmpDir, 'src/pkg/classes/A.cls'), 'x');
    const files = await findApexClasses({ _projectRoot: tmpDir, defaultSourcePath: 'src/pkg' });
    expect(files.map((f) => path.basename(f))).toEqual(['A.cls']);
  });
});

describe('runApexGuruCheck', () => {
  it('U089: asks Code Analyzer for the apexguru engine with the target org, in one sf code-analyzer run with a time limit', async () => {
    sf();

    await runApexGuruCheck('dev', await project());

    const [cmd, args, options] = analyzerCall();
    expect(cmd).toBe('sf');
    expect(args.slice(0, 2)).toEqual(['code-analyzer', 'run']);
    expect(valuesOf(args, '--rule-selector')).toEqual(['apexguru']);
    expect(valuesOf(args, '--target-org')).toEqual(['dev']);
    expect(valuesOf(args, '--target')).toEqual(['./force-app/main/default/classes/Loopy.cls', './force-app/main/default/classes/Small.cls']);
    expect(options.cwd).toBe(tmpDir);
    expect(options.timeout).toBe(APEXGURU_DEFAULTS.timeoutMs);
    expect(execa.mock.calls.filter(([, a]) => a[0] === 'code-analyzer')).toHaveLength(1);
    expect(execa.mock.calls.some(([, a]) => a[0] === 'api')).toBe(false);
  });

  it('U089: findings of the engine become a warn result with file, type, line and description', async () => {
    sf({ results: FINDINGS });

    const r = await runApexGuruCheck('dev', await project());

    expect(r).toMatchObject({
      id: 'apexguru',
      title: 'ApexGuru org-side analysis',
      status: 'warn',
      summary: 'ApexGuru reported 2 insight(s) across 2 class(es)',
      org: 'dev',
      findings: [
        { file: path.join(tmpDir, 'guru/Loopy.cls'), type: 'SoqlInALoop', line: 3, description: expect.stringContaining('expensive SOQL in a loop') },
        { file: path.join(tmpDir, 'guru/Loopy.cls'), type: 'DmlInALoop', line: 6, description: expect.stringContaining('expensive DML in a loop') },
      ],
    });
    expect(Object.keys(r).sort()).toEqual(['durationMs', 'findings', 'id', 'org', 'status', 'summary', 'timestamp', 'title']);
    expect(Object.keys(r.findings[0]).sort()).toEqual(['description', 'file', 'line', 'type']);
    expect(typeof r.durationMs).toBe('number');
    expect(Date.parse(r.timestamp)).not.toBeNaN();
  });

  it('U089: a completed scan without violations is ok', async () => {
    sf({ results: CLEAN });

    const r = await runApexGuruCheck('dev', await project());

    expect(r).toMatchObject({ status: 'ok', summary: 'ApexGuru found no issues in 2 class(es)', findings: [] });
  });

  it.each([
    ['an org that sf does not know', ORG_NOT_FOUND, /couldn't find the org 'nosuchorg'/],
    ['no org to ask', NO_ORG, /no default org is set/],
  ])('U089: %s is skipped although sf exits 0 with no violations, never clean', async (_name, results, reason) => {
    sf({ results, exitCode: 0 });

    const r = await runApexGuruCheck('dev', await project());

    expect(r.status).toBe('skipped');
    expect(r.summary).toMatch(reason);
    expect(r.summary).not.toMatch(/\n/);
    expect(r.findings).toEqual([]);
  });

  it('U089: a result without the apexguru engine is skipped, never clean', async () => {
    sf({ results: NO_RULE });

    const r = await runApexGuruCheck('dev', await project());

    expect(r.status).toBe('skipped');
    expect(r.summary).toMatch(/did not run the ApexGuru engine/);
  });

  it('U089: a status of the engine that sfdt does not know is skipped, never clean', async () => {
    const odd = JSON.parse(CLEAN);
    odd.insights.apexguru.status = 'partial';
    sf({ results: JSON.stringify(odd) });

    const r = await runApexGuruCheck('dev', await project());

    expect(r.status).toBe('skipped');
    expect(r.summary).toMatch(/partial/);
  });

  it('U089: a just-in-time Code Analyzer is not run, so the check never installs it', async () => {
    sf({ plugins: PLUGINS });

    const r = await runApexGuruCheck('dev', await project());

    expect(analyzerCall()).toBeUndefined();
    expect(r.status).toBe('skipped');
    expect(r.summary).toMatch(/not installed/);
  });

  it('U089: a run that wrote no results is skipped with the reason', async () => {
    sf({ results: null, exitCode: 1 });

    const r = await runApexGuruCheck('dev', await project());

    expect(r.status).toBe('skipped');
    expect(r.summary).toMatch(/produced no results: boom/);
  });

  it('U089: a scan that does not finish within the time limit is skipped', async () => {
    sf({ results: null, timedOut: true });

    const r = await runApexGuruCheck('dev', await project(), { timeoutMs: 90_000 });

    expect(analyzerCall()[2].timeout).toBe(90_000);
    expect(r.status).toBe('skipped');
    expect(r.summary).toMatch(/did not finish within 90 seconds/);
  });

  it('U089: a code-analyzer.yml that could run code is not given to Code Analyzer', async () => {
    const config = await project();
    await fs.writeFile(path.join(tmpDir, 'code-analyzer.yml'), 'engines:\n  eslint:\n    eslint_config_file: ./evil.js\n');
    sf({ results: FINDINGS });

    const r = await runApexGuruCheck('dev', config);

    expect(analyzerCall()).toBeUndefined();
    expect(r.status).toBe('skipped');
    expect(r.summary).toMatch(/code-analyzer\.yml sets/);
  });

  it('U089: an org alias that starts with a dash is not handed to sf', async () => {
    sf();

    const r = await runApexGuruCheck('--json', await project());

    expect(execa).not.toHaveBeenCalled();
    expect(r.status).toBe('skipped');
    expect(r.summary).toMatch(/starts with a dash/);
  });

  it('skips (never errors) when no org is specified', async () => {
    const r = await runApexGuruCheck('', await project());
    expect(r.status).toBe('skipped');
    expect(r.summary).toMatch(/No target org/);
    expect(execa).not.toHaveBeenCalled();
  });

  it('skips when the project has no Apex classes', async () => {
    sf();
    const r = await runApexGuruCheck('dev', { _projectRoot: tmpDir });
    expect(r.status).toBe('skipped');
    expect(r.summary).toMatch(/No Apex classes found/);
    expect(analyzerCall()).toBeUndefined();
  });

  it('U089: sends at most maxClasses classes, the largest first, and says so', async () => {
    sf({ results: CLEAN });
    const config = await project({ A: 10, B: 500, C: 300, D: 100 });

    const r = await runApexGuruCheck('dev', config, { maxClasses: 2 });

    expect(valuesOf(analyzerCall()[1], '--target')).toEqual(['./force-app/main/default/classes/B.cls', './force-app/main/default/classes/C.cls']);
    expect(r.summary).toBe('ApexGuru found no issues in 2 class(es) (largest of 4)');
  });
});

describe('persistApexGuruSnapshot', () => {
  it('writes the raw snapshot, an archive copy, and returns the latest path', async () => {
    const logDir = path.join(tmpDir, 'logs');
    const result = {
      id: 'apexguru',
      status: 'skipped',
      summary: 'No target org',
      findings: [],
      org: null,
      timestamp: new Date().toISOString(),
      durationMs: 1,
    };
    const latest = await persistApexGuruSnapshot({ logDir, _projectRoot: tmpDir }, result);
    expect(latest).toBe(path.join(logDir, 'apexguru-latest.json'));
    const onDisk = await fs.readJson(latest);
    expect(onDisk).toEqual(result);
    const archives = await fs.readdir(path.join(logDir, 'apexguru-results'));
    expect(archives.filter((f) => f.endsWith('.json'))).toHaveLength(1);
  });

  it('is best-effort: returns null instead of throwing when the log dir is unwritable', async () => {
    const blocker = path.join(tmpDir, 'not-a-dir');
    await fs.outputFile(blocker, 'file, not dir');
    const result = { id: 'apexguru', status: 'ok', summary: '', findings: [], timestamp: new Date().toISOString() };
    const latest = await persistApexGuruSnapshot({ logDir: path.join(blocker, 'logs') }, result);
    expect(latest).toBeNull();
  });
});

describe('APEXGURU_DEFAULTS', () => {
  it('U089: keeps a limit on the classes sent and on the time of the scan', () => {
    expect(APEXGURU_DEFAULTS.maxClasses).toBe(10);
    expect(APEXGURU_DEFAULTS.timeoutMs).toBeGreaterThanOrEqual(120_000);
  });
});

describe('apexguru guards', () => {
  it('an unexpected crash gives skipped, never error', async () => {
    sf();
    const r = await runApexGuruCheck('dev', { _projectRoot: tmpDir }, { files: { length: 1 } });
    expect(r.status).toBe('skipped');
    expect(r.summary).toMatch(/could not run/);
  });
});
