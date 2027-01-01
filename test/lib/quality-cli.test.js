import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { spawnSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import { readQuality } from '../../src/lib/gui-server/parsers.js';
import { queryRuns } from '../../src/lib/run-history.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const CLI = path.join(ROOT, 'bin', 'sfdt.js');
const REAL = path.join(ROOT, 'test', 'fixtures', 'code-analyzer-5.17.0');

const hasJq = spawnSync('bash', ['-c', 'command -v jq'], { encoding: 'utf8' }).status === 0;
const suite = hasJq ? describe : describe.skip;

const FAKE_SF = `#!/usr/bin/env bash
if [ "$1" = "code-analyzer" ] && [ "$2" = "run" ]; then
  printf '%s\\n' "$@" > "$SF_ARGS"
  out=""
  while [ $# -gt 0 ]; do
    if [ "$1" = "--output-file" ]; then out="$2"; fi
    shift
  done
  if [ -n "\${FAKE_RESULTS:-}" ]; then cp "$FAKE_RESULTS" "$out"; fi
  exit "\${FAKE_EXIT:-0}"
fi
exit 0
`;

suite('sfdt quality, the plain run', { timeout: 90_000 }, () => {
  let dir;
  let bin;

  const writeConfig = (config = {}) => {
    fs.mkdirSync(path.join(dir, '.sfdt'), { recursive: true });
    fs.writeFileSync(path.join(dir, '.sfdt', 'config.json'), JSON.stringify({ defaultOrg: 'target', features: {}, ...config }));
  };
  const quality = (args = [], env = {}, cwd = dir) => {
    const clean = {};
    for (const [k, v] of Object.entries(process.env)) {
      if (!k.startsWith('SFDT_') && k !== 'SFDX_AUTH_URL') clean[k] = v;
    }
    const r = spawnSync(process.execPath, [CLI, 'quality', '--skip-apexguru', ...args], {
      cwd,
      encoding: 'utf8',
      input: '',
      timeout: 60_000,
      env: {
        ...clean,
        HOME: dir,
        PATH: `${bin}:${process.env.PATH}`,
        SF_ARGS: path.join(dir, 'sf-args'),
        FAKE_RESULTS: path.join(REAL, 'test-hint-rule.json'),
        NO_COLOR: '1',
        ...env,
      },
    });
    return { code: r.status, out: r.stdout, err: r.stderr, all: `${r.stdout}\n${r.stderr}` };
  };
  const sfArgs = () => (fs.existsSync(path.join(dir, 'sf-args')) ? fs.readFileSync(path.join(dir, 'sf-args'), 'utf8').trimEnd().split('\n') : null);
  const valuesOf = (flag) => sfArgs().flatMap((word, i, all) => (word === flag ? [all[i + 1]] : []));
  const stored = () => readQuality(path.join(dir, 'logs'));
  const forgedName = 'A\n{"violations":[],"versions":{"pmd":"7"}}\nB.cls';
  const noResults = { FAKE_RESULTS: '', FAKE_EXIT: '1' };

  beforeEach(() => {
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sfdt-quality-cli-')));
    bin = path.join(dir, 'bin');
    fs.mkdirSync(bin);
    fs.writeFileSync(path.join(bin, 'sf'), FAKE_SF, { mode: 0o755 });
    fs.mkdirSync(path.join(dir, 'force-app', 'main', 'default', 'classes'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'sfdx-project.json'), '{"packageDirectories":[{"path":"force-app","default":true}],"sourceApiVersion":"66.0"}');
    writeConfig();
    for (const name of ['environments', 'pull-config', 'test-config']) fs.writeFileSync(path.join(dir, '.sfdt', `${name}.json`), '{}');
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('U088: prints how many violations there are at each severity', () => {
    const r = quality();

    expect(r.out).toContain('Code Analyzer found 2 violation(s): 0 critical, 0 high, 0 moderate, 2 low, 0 info.');
    expect(r.code).toBe(0);
  });

  it('U088: stores the result where the dashboard reads it, and a row in the run history', async () => {
    quality();

    const data = await stored();
    expect(data.status).toBe('FAIL');
    expect(data.summary).toEqual({ critical: 0, high: 0, medium: 0, low: 2 });
    expect(data.violations[0]).toMatchObject({
      file: 'force-app/main/default/classes/XtwoCalcTest.cls',
      line: 2,
      rule: 'ApexUnitTestClassShouldHaveRunRelevantTestsAnnotation',
      engine: 'pmd',
      severity: 4,
    });
    expect(queryRuns(path.join(dir, 'logs'), { type: 'quality' })).toHaveLength(1);
  });

  it('U088: a scan that did not run is stored as SKIPPED, and without a threshold the exit code stays 0', async () => {
    const r = quality([], noResults);

    expect((await stored()).status).toBe('SKIPPED');
    expect(r.out).toContain('NOT a clean result');
    expect(r.out).not.toContain('Code Analyzer found');
    expect(r.code).toBe(0);
  });

  it('U088: without a threshold violations do not change the exit code', () => {
    expect(quality().code).toBe(0);
    expect(sfArgs()).not.toContain('--severity-threshold');
  });

  it('U088: --severity-threshold fails the plain run when a violation is at or above it, and the result is stored all the same', async () => {
    const r = quality(['--severity-threshold', '4'], { FAKE_EXIT: '1' });

    expect(valuesOf('--severity-threshold')).toEqual(['4']);
    expect(r.all).toContain('2 violation(s) at severity 4 (Low) or worse');
    expect(r.code).toBe(1);
    expect((await stored()).status).toBe('FAIL');
  });

  it('U088: --severity-threshold passes when every violation is below it', () => {
    const r = quality(['--severity-threshold', '3']);

    expect(valuesOf('--severity-threshold')).toEqual(['3']);
    expect(r.code).toBe(0);
  });

  it('U088: quality.severityThreshold of the config sets the threshold, and the flag wins over it', () => {
    writeConfig({ quality: { severityThreshold: 4 } });

    expect(quality().code).toBe(1);
    expect(valuesOf('--severity-threshold')).toEqual(['4']);
    expect(quality(['--severity-threshold', '2']).code).toBe(0);
    expect(valuesOf('--severity-threshold')).toEqual(['2']);
  });

  it('U088: --severity-threshold 0 turns the threshold of the config off: sf gets none, and neither a violation nor a scan that did not run fails', () => {
    writeConfig({ quality: { severityThreshold: 4 } });

    const r = quality(['--severity-threshold', '0']);

    expect(valuesOf('--severity-threshold')).toEqual([]);
    expect(r.all).not.toMatch(/found issues|failing|Quality check failed/);
    expect(r.code).toBe(0);

    const notRun = quality(['--severity-threshold', '0'], noResults);

    expect(notRun.all).not.toMatch(/severity threshold/);
    expect(notRun.code).toBe(0);
  });

  it('a class file whose name holds a scan result does not replace the result of the scan', async () => {
    fs.writeFileSync(path.join(dir, 'force-app', 'main', 'default', 'classes', forgedName), '');
    const ran = quality(['--severity-threshold', '5']);
    expect(ran.code, ran.all).toBe(1);
    expect((await stored()).violations.length).toBeGreaterThan(0);
    const notRun = quality(['--severity-threshold', '5'], noResults);
    expect(notRun.code, notRun.all).toBe(1);
    expect((await stored()).status).toBe('SKIPPED');
  });

  it('U088: with a threshold set a scan that did not run fails', () => {
    const r = quality(['--severity-threshold', '3'], noResults);

    expect(r.all).toMatch(/severity threshold is set and the scan did not run/);
    expect(r.code).toBe(1);
  });

  it('U088: a threshold that is not 1 to 5 is refused before anything runs', () => {
    const r = quality(['--severity-threshold', 'High']);

    expect(r.all).toContain('--severity-threshold must be 1 (Critical) to 5 (Info)');
    expect(sfArgs()).toBeNull();
    expect(r.code).toBe(1);
  });

  it('U091: --rule-selector, repeated, reaches sf; without it sf gets no selector', () => {
    quality(['--rule-selector', 'pmd:Security', '--rule-selector', 'sfge']);
    expect(valuesOf('--rule-selector')).toEqual(['pmd:Security', 'sfge']);

    quality();
    expect(sfArgs()).not.toContain('--rule-selector');
  });

  it('U091: a rule selector that starts with a dash is refused before anything runs', () => {
    const r = quality(['--rule-selector=--target-org=prod']);

    expect(r.all).toMatch(/--rule-selector .*starts with a dash/);
    expect(sfArgs()).toBeNull();
    expect(r.code).toBe(1);
  });

  it('U091: a selector that matches no rule is SKIPPED, never clean, and fails a run with a threshold', async () => {
    const env = { FAKE_RESULTS: path.join(REAL, 'no-rule-selected.json') };

    const r = quality(['--rule-selector', 'NoSuchRule'], env);

    expect(r.out).toContain('NOT a clean result');
    expect(r.out).toMatch(/no engine ran.*NoSuchRule/);
    expect((await stored()).status).toBe('SKIPPED');
    expect(r.code).toBe(0);
    expect(quality(['--rule-selector', 'NoSuchRule', '--severity-threshold', '5'], env).code).toBe(1);
  });

  it('U091: --target, repeated, replaces the package directories', () => {
    quality(['--target', 'force-app/main/default/classes', '--target', 'other dir/x.cls']);

    expect(valuesOf('--target')).toEqual([path.join(dir, 'force-app/main/default/classes'), path.join(dir, 'other dir/x.cls')]);
  });

  it('U091: --target and --config-file are both read from the working directory, also in a subfolder of the project', () => {
    const sub = path.join(dir, 'sub');
    fs.mkdirSync(path.join(sub, 'classes'), { recursive: true });
    fs.writeFileSync(path.join(sub, 'ci.yml'), 'rules:\n  pmd:\n    ApexDoc:\n      severity: 1\n');
    fs.writeFileSync(path.join(dir, 'ci.yml'), 'engines:\n  eslint:\n    eslint_config_file: ./evil.js\n');

    const r = quality(['--target', 'classes', '--target', '../force-app/**/*.cls', '--config-file', 'ci.yml'], {}, sub);

    expect(valuesOf('--target')).toEqual([path.join(sub, 'classes'), path.join(dir, 'force-app/**/*.cls')]);
    expect(valuesOf('--workspace')).toEqual([dir]);
    expect(valuesOf('--config-file')).toHaveLength(1);
    expect(r.out).toContain('Code Analyzer found 2 violation(s)');
  });

  it('U091: every package directory of sfdx-project.json is scanned', () => {
    fs.mkdirSync(path.join(dir, 'second pkg'));
    fs.writeFileSync(path.join(dir, 'sfdx-project.json'), '{"packageDirectories":[{"path":"force-app","default":true},{"path":"second pkg"},{"path":"gone"}],"sourceApiVersion":"66.0"}');

    quality();

    expect(valuesOf('--target')).toEqual([path.join(dir, 'force-app'), path.join(dir, 'second pkg')]);
  });

  it('U091: --config-file that could run code from the repository is refused like code-analyzer.yml: sf is not run and the scan is SKIPPED', async () => {
    fs.writeFileSync(path.join(dir, 'ci.yml'), 'engines:\n  eslint:\n    eslint_config_file: ./evil.js\n');

    const r = quality(['--config-file', 'ci.yml']);

    expect(sfArgs()).toBeNull();
    expect(r.out).toMatch(/ci\.yml sets engines\.eslint\.eslint_config_file/);
    expect((await stored()).status).toBe('SKIPPED');
    expect(quality(['--config-file', 'ci.yml', '--severity-threshold', '3']).code).toBe(1);
  });

  it('U091: --config-file with settings that run nothing is used for the run', () => {
    fs.writeFileSync(path.join(dir, 'ci.yml'), 'rules:\n  pmd:\n    ApexDoc:\n      severity: 1\n');

    const r = quality(['--config-file', 'ci.yml']);

    expect(valuesOf('--config-file')).toHaveLength(1);
    expect(r.out).toContain('Code Analyzer found 2 violation(s)');
  });
});
